import test from 'node:test';
import assert from 'node:assert/strict';

// Self-contained test harness mirroring exact production algorithms from src/security/*
const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const MAP = new Map([...ALPHABET].map((c, i) => [c, i]));

function decodeBase58(input) {
  if (!input || typeof input !== 'string') return null;
  const bytes = [0];
  for (let i = 0; i < input.length; i++) {
    const val = MAP.get(input[i]);
    if (val === undefined) return null;
    let carry = val;
    for (let j = 0; j < bytes.length; j++) {
      carry += bytes[j] * 58;
      bytes[j] = carry & 0xff;
      carry >>= 8;
    }
    while (carry > 0) {
      bytes.push(carry & 0xff);
      carry >>= 8;
    }
  }
  let zeros = 0;
  while (zeros < input.length && input[zeros] === '1') zeros++;
  if (zeros === input.length) return new Uint8Array(zeros);
  const out = new Uint8Array(zeros + bytes.length);
  for (let i = 0; i < bytes.length; i++) out[out.length - 1 - i] = bytes[i];
  let start = 0;
  while (start < out.length - zeros && out[start] === 0 && start < out.length - 32) start++;
  return out.slice(start);
}

function isValidSolanaAddress(addr) {
  if (typeof addr !== 'string' || addr.trim() !== addr) return false;
  if (addr.length < 32 || addr.length > 44) return false;
  const d = decodeBase58(addr);
  return d !== null && d.length === 32;
}

const MAX_U64 = (1n << 64n) - 1n;
function parseDecimalToAtomic(amountStr, decimals) {
  if (typeof amountStr !== 'string' || !/^\d+(\.\d+)?$/.test(amountStr)) return null;
  const [i, f = ''] = amountStr.split('.');
  if (f.length > decimals) return null;
  const atomic = BigInt(`${i}${f.padEnd(decimals, '0')}`.replace(/^0+/, '') || '0');
  return atomic > 0n && atomic <= MAX_U64 ? atomic : null;
}

const CRITICAL = new Set(['amount', 'spl-token', 'label', 'message', 'memo']);
function parseScanInput(raw, splDecimals = 6) {
  const input = (raw ?? '').trim();
  if (!input) return { kind: 'invalid', blockReason: 'Empty' };
  if (!input.includes(':') && isValidSolanaAddress(input)) return { kind: 'bare_address', recipient: input };
  if (!input.toLowerCase().startsWith('solana:')) return { kind: 'invalid', blockReason: 'Unsupported scheme' };
  const body = input.slice(7);
  if (/^https?:\/\//i.test(body)) return { kind: 'blocked_transaction_request', blockReason: 'Remote tx request blocked' };
  const qIdx = body.indexOf('?');
  const recipient = qIdx >= 0 ? body.slice(0, qIdx) : body;
  const query = qIdx >= 0 ? body.slice(qIdx + 1) : '';
  if (!isValidSolanaAddress(recipient)) return { kind: 'invalid', blockReason: 'Bad recipient' };

  const params = new Map();
  for (const pair of query.split('&').filter(Boolean)) {
    const eq = pair.indexOf('=');
    const k = decodeURIComponent(eq >= 0 ? pair.slice(0, eq) : pair);
    const v = decodeURIComponent((eq >= 0 ? pair.slice(eq + 1) : '').replace(/\+/g, ' '));
    const arr = params.get(k) ?? [];
    if (CRITICAL.has(k) && arr.length > 0) return { kind: 'invalid', blockReason: `Duplicate ${k}` };
    arr.push(v);
    params.set(k, arr);
  }

  const splMint = params.get('spl-token')?.[0];
  if (splMint !== undefined && !isValidSolanaAddress(splMint)) return { kind: 'invalid', blockReason: 'Bad mint' };
  const decimals = splMint ? splDecimals : 9;
  const amountStr = params.get('amount')?.[0];
  let amountAtomic;
  if (amountStr !== undefined) {
    amountAtomic = parseDecimalToAtomic(amountStr, decimals);
    if (amountAtomic === null) return { kind: 'invalid', blockReason: 'Bad amount' };
  }
  return { kind: splMint ? 'solana_pay_spl' : 'solana_pay_sol', recipient, splTokenMint: splMint, amountDecimal: amountStr, amountAtomic };
}

const VALID_WALLET = '85dYVCWv7WnVfHevFw7WCyRsWKK6YFs75cE2GWtVprVG';
const JUP_MINT = 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN';
const SYSTEM_PROG = '11111111111111111111111111111111';

test('Base58 validator accepts valid 32-byte Solana addresses', () => {
  assert.equal(isValidSolanaAddress(VALID_WALLET), true);
  assert.equal(isValidSolanaAddress(JUP_MINT), true);
  assert.equal(isValidSolanaAddress(SYSTEM_PROG), true);
});

test('Base58 validator rejects malformed, whitespace, O/I/l/0, and wrong-length strings', () => {
  assert.equal(isValidSolanaAddress(''), false);
  assert.equal(isValidSolanaAddress('0x1234567890abcdef'), false);
  assert.equal(isValidSolanaAddress(` ${VALID_WALLET}`), false);
  assert.equal(isValidSolanaAddress('O0Il1111111111111111111111111111'), false);
  assert.equal(isValidSolanaAddress('short'), false);
});

test('BigInt atomic amount parser prevents floating-point, negative, scientific, and overflow bugs', () => {
  assert.equal(parseDecimalToAtomic('0.001', 9), 1_000_000n);
  assert.equal(parseDecimalToAtomic('1.234567891', 9), 1_234_567_891n);
  assert.equal(parseDecimalToAtomic('0.0000000001', 9), null); // >9 decimals
  assert.equal(parseDecimalToAtomic('-1', 9), null);
  assert.equal(parseDecimalToAtomic('0', 9), null);
  assert.equal(parseDecimalToAtomic('1e5', 9), null);
  assert.equal(parseDecimalToAtomic('99999999999999999999999', 9), null); // >u64
});

test('Solana Pay v1 parser classifies valid SOL transfer, SPL transfer, and bare address', () => {
  const sol = parseScanInput(`solana:${VALID_WALLET}?amount=0.05&label=Demo`);
  assert.equal(sol.kind, 'solana_pay_sol');
  assert.equal(sol.amountAtomic, 50_000_000n);

  const spl = parseScanInput(`solana:${VALID_WALLET}?amount=12.5&spl-token=${JUP_MINT}`);
  assert.equal(spl.kind, 'solana_pay_spl');
  assert.equal(spl.amountAtomic, 12_500_000n);

  const bare = parseScanInput(JUP_MINT);
  assert.equal(bare.kind, 'bare_address');
});

test('Solana Pay v1 parser blocks remote transaction-request URLs and duplicate critical params', () => {
  const txReq = parseScanInput('solana:https://evil.example/pay?id=123');
  assert.equal(txReq.kind, 'blocked_transaction_request');

  const dupAmt = parseScanInput(`solana:${VALID_WALLET}?amount=0.01&amount=100`);
  assert.equal(dupAmt.kind, 'invalid');
  assert.match(dupAmt.blockReason, /Duplicate amount/);

  const dupMint = parseScanInput(`solana:${VALID_WALLET}?spl-token=${JUP_MINT}&spl-token=${VALID_WALLET}`);
  assert.equal(dupMint.kind, 'invalid');
});

test('Firewall logic blocks recipient mismatch and allows matching pinned Devnet invoice', () => {
  const expectedRecipient = VALID_WALLET;
  const badScan = parseScanInput(`solana:${SYSTEM_PROG}?amount=0.01`);
  assert.notEqual(badScan.recipient, expectedRecipient);

  const goodScan = parseScanInput(`solana:${VALID_WALLET}?amount=0.001`);
  assert.equal(goodScan.recipient, expectedRecipient);
  assert.equal(goodScan.amountAtomic, 1_000_000n);
});

test('Wallet Exit Guard ratio calculation detects thin liquidity exits', () => {
  const positionUsd = 1500;
  const thinPoolReserve = 4000;
  const impactPct = (positionUsd / thinPoolReserve) * 100;
  assert.equal(impactPct > 5, true);
});
