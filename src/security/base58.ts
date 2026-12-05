const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const ALPHABET_MAP = new Map<string, number>();
for (let i = 0; i < ALPHABET.length; i++) {
  ALPHABET_MAP.set(ALPHABET[i], i);
}

/**
 * Decode a Base58 string into raw bytes.
 * Returns null if the string is empty or contains non-Base58 characters.
 * Preserves exact case sensitivity required for Solana public keys.
 */
export function decodeBase58(input: string): Uint8Array | null {
  if (!input || typeof input !== 'string') return null;

  const bytes: number[] = [0];
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    const value = ALPHABET_MAP.get(ch);
    if (value === undefined) return null;

    let carry = value;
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

  let leadingZeros = 0;
  for (let i = 0; i < input.length && input[i] === '1'; i++) {
    leadingZeros++;
  }

  const out = new Uint8Array(leadingZeros + bytes.length);
  for (let i = 0; i < bytes.length; i++) {
    out[out.length - 1 - i] = bytes[i];
  }
  // Remove redundant leading zero byte if all-zeros had an extra [0]
  if (leadingZeros === input.length) {
    return new Uint8Array(leadingZeros);
  }
  // Trim the initial 0 byte if bytes ended with 0 and input wasn't '1'
  let start = 0;
  while (start < out.length - leadingZeros && out[start] === 0 && start < out.length - 32) {
    start++;
  }
  return out.slice(start);
}

/**
 * Strict 32-byte Solana public key / mint address validator.
 */
export function isValidSolanaAddress(address: string): boolean {
  if (typeof address !== 'string') return false;
  const trimmed = address.trim();
  if (trimmed !== address) return false;
  if (trimmed.length < 32 || trimmed.length > 44) return false;
  const decoded = decodeBase58(trimmed);
  return decoded !== null && decoded.length === 32;
}
