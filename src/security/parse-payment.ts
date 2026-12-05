import { isValidSolanaAddress } from './base58';

export type ParsedInputKind =
  | 'solana_pay_sol'
  | 'solana_pay_spl'
  | 'bare_address'
  | 'blocked_transaction_request'
  | 'invalid';

export interface ParsedPaymentIntent {
  kind: ParsedInputKind;
  rawInput: string;
  recipient?: string;
  amountDecimal?: string;
  /** Exact integer atomic units (lamports for SOL, base units for SPL). */
  amountAtomic?: bigint;
  decimals?: number;
  splTokenMint?: string;
  references: string[];
  label?: string;
  message?: string;
  memo?: string;
  blockReason?: string;
}

const MAX_U64 = (1n << 64n) - 1n;
const CRITICAL_PARAMS = new Set(['amount', 'spl-token', 'label', 'message', 'memo']);

/**
 * Parse a decimal amount string into exact BigInt atomic units.
 * Rejects scientific notation, negative values, leading/trailing spaces,
 * non-digits, excessive fractional precision, or u64 overflow.
 */
export function parseDecimalToAtomic(amountStr: string, decimals: number): bigint | null {
  if (typeof amountStr !== 'string' || amountStr.length === 0) return null;
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 18) return null;
  // Strict positive decimal regex: digits with optional fractional part, no e/E, no +/-, no spaces
  if (!/^\d+(\.\d+)?$/.test(amountStr)) return null;

  const [intPart, fracPart = ''] = amountStr.split('.');
  if (fracPart.length > decimals) return null;

  const paddedFrac = fracPart.padEnd(decimals, '0');
  const combined = `${intPart}${paddedFrac}`.replace(/^0+/, '') || '0';
  const atomic = BigInt(combined);

  if (atomic <= 0n || atomic > MAX_U64) return null;
  return atomic;
}

/**
 * Parse raw query string while explicitly detecting duplicate critical parameters.
 */
function parseQueryStrict(query: string): { params: Map<string, string[]>; error?: string } {
  const params = new Map<string, string[]>();
  if (!query) return { params };

  const pairs = query.split('&');
  for (const pair of pairs) {
    if (!pair) continue;
    const eqIdx = pair.indexOf('=');
    const rawKey = eqIdx >= 0 ? pair.slice(0, eqIdx) : pair;
    const rawVal = eqIdx >= 0 ? pair.slice(eqIdx + 1) : '';
    let key: string;
    let val: string;
    try {
      key = decodeURIComponent(rawKey);
      val = decodeURIComponent(rawVal.replace(/\+/g, ' '));
    } catch {
      return { params, error: 'Malformed percent-encoding in Solana Pay URI' };
    }

    const existing = params.get(key) ?? [];
    if (CRITICAL_PARAMS.has(key) && existing.length > 0) {
      return { params, error: `Duplicate critical parameter "${key}" rejected` };
    }
    existing.push(val);
    params.set(key, existing);
  }
  return { params };
}

/**
 * Strict Solana Pay v1 transfer request & bare address parser.
 * Rejects interactive transaction-request URLs (solana:https://...) in v1.0.
 */
export function parseScanInput(raw: string, splDecimals = 6): ParsedPaymentIntent {
  const input = (raw ?? '').trim();
  if (!input) {
    return { kind: 'invalid', rawInput: raw ?? '', references: [], blockReason: 'Empty scan input' };
  }

  // Case 1: Bare Solana address (could be wallet or SPL mint — classified via RPC)
  if (!input.includes(':') && isValidSolanaAddress(input)) {
    return {
      kind: 'bare_address',
      rawInput: input,
      recipient: input,
      references: [],
    };
  }

  // Case 2: Solana Pay URI scheme
  if (!input.toLowerCase().startsWith('solana:')) {
    return {
      kind: 'invalid',
      rawInput: input,
      references: [],
      blockReason: 'Unsupported URI scheme (expected Solana address or solana: URI)',
    };
  }

  const body = input.slice('solana:'.length);

  // Reject Solana Pay Transaction Requests (solana:https://...) in v1.0
  if (/^https?:\/\//i.test(body)) {
    return {
      kind: 'blocked_transaction_request',
      rawInput: input,
      references: [],
      blockReason:
        'Interactive Solana Pay transaction-request URLs are blocked in ScanGuard v1.0 (untrusted remote instruction fetching is disabled)',
    };
  }

  const qIdx = body.indexOf('?');
  const recipient = qIdx >= 0 ? body.slice(0, qIdx) : body;
  const query = qIdx >= 0 ? body.slice(qIdx + 1) : '';

  if (!isValidSolanaAddress(recipient)) {
    return {
      kind: 'invalid',
      rawInput: input,
      references: [],
      blockReason: 'Malformed Solana recipient address in payment URI',
    };
  }

  const { params, error } = parseQueryStrict(query);
  if (error) {
    return { kind: 'invalid', rawInput: input, references: [], blockReason: error };
  }

  const splTokenMint = params.get('spl-token')?.[0];
  if (splTokenMint !== undefined && !isValidSolanaAddress(splTokenMint)) {
    return {
      kind: 'invalid',
      rawInput: input,
      references: [],
      blockReason: 'Malformed spl-token mint address in payment URI',
    };
  }

  const references = params.get('reference') ?? [];
  for (const ref of references) {
    if (!isValidSolanaAddress(ref)) {
      return {
        kind: 'invalid',
        rawInput: input,
        references: [],
        blockReason: 'Malformed reference public key in payment URI',
      };
    }
  }

  const isSpl = splTokenMint !== undefined;
  const decimals = isSpl ? splDecimals : 9;
  const amountStr = params.get('amount')?.[0];
  let amountAtomic: bigint | undefined;

  if (amountStr !== undefined) {
    const parsed = parseDecimalToAtomic(amountStr, decimals);
    if (parsed === null) {
      return {
        kind: 'invalid',
        rawInput: input,
        references: [],
        blockReason: `Invalid payment amount "${amountStr}" (must be positive decimal with <= ${decimals} fractional digits)`,
      };
    }
    amountAtomic = parsed;
  }

  return {
    kind: isSpl ? 'solana_pay_spl' : 'solana_pay_sol',
    rawInput: input,
    recipient,
    amountDecimal: amountStr,
    amountAtomic,
    decimals,
    splTokenMint,
    references,
    label: params.get('label')?.[0],
    message: params.get('message')?.[0],
    memo: params.get('memo')?.[0],
  };
}
