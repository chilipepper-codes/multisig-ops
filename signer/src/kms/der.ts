// The ECDSA signature Cloud KMS returns is DER-encoded (ADR-003 section 4):
//   SEQUENCE { INTEGER r, INTEGER s }
// This reads it strictly: short-form lengths only, minimal positive integers,
// no trailing bytes, and r and s inside [1, n - 1]. Anything else is refused.

/** The order of the secp256k1 group. */
export const SECP256K1_N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
const HALF_N = SECP256K1_N >> 1n;

export interface Signature {
  readonly r: bigint;
  readonly s: bigint;
}

export class MalformedSignature extends Error {}

export function parseDerSignature(der: Uint8Array): Signature {
  if (der.length < 8 || der[0] !== 0x30 || der[1] !== der.length - 2 || der.length - 2 >= 0x80) {
    throw new MalformedSignature("not a DER SEQUENCE of the expected length");
  }
  const first = readInteger(der, 2);
  const second = readInteger(der, first.next);
  if (second.next !== der.length) {
    throw new MalformedSignature("trailing bytes after the signature");
  }
  return { r: first.value, s: second.value };
}

function readInteger(der: Uint8Array, at: number): { value: bigint; next: number } {
  const tag = der[at];
  const length = der[at + 1];
  if (tag !== 0x02 || length === undefined || length === 0 || length > 33) {
    throw new MalformedSignature("expected an INTEGER of 1 to 33 bytes");
  }
  const start = at + 2;
  const end = start + length;
  if (end > der.length) {
    throw new MalformedSignature("INTEGER runs past the end");
  }
  const bytes = der.subarray(start, end);
  const leading = bytes[0] as number;
  if (leading & 0x80) {
    throw new MalformedSignature("negative INTEGER");
  }
  if (leading === 0 && bytes.length > 1 && !((bytes[1] as number) & 0x80)) {
    throw new MalformedSignature("INTEGER not minimally encoded");
  }
  let value = 0n;
  for (const byte of bytes) {
    value = (value << 8n) | BigInt(byte);
  }
  if (value < 1n || value >= SECP256K1_N) {
    throw new MalformedSignature("INTEGER outside [1, n - 1]");
  }
  return { value, next: end };
}

/**
 * A signature with s above n/2 is valid ECDSA but cannot be broadcast
 * (EIP-2). KMS documents low-S output; the signer does not rely on that
 * and normalises here (ADR-003 section 4).
 */
export function normaliseLowS(signature: Signature): Signature {
  return signature.s > HALF_N ? { r: signature.r, s: SECP256K1_N - signature.s } : signature;
}
