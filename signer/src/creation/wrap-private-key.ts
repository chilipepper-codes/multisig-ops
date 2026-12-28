// What the owner's browser does with the wallet's key (ADR-003 section 8):
// encode it in PKCS #8 DER, by hand since browsers do not handle secp256k1,
// and wrap it with RSA-OAEP and SHA-256 to the import job's public key.
//
// THE SIGNER NEVER CALLS THIS. It is here so that the tests import a key
// wrapped by the very code the app runs. For that it uses WebCrypto (the
// global `crypto`), `atob` and `btoa` only, and imports nothing.
//
// The encoding (RFC 5208, RFC 5915), every length fixed:
//   SEQUENCE {                                    PrivateKeyInfo
//     INTEGER 0,
//     SEQUENCE { OID id-ecPublicKey, OID secp256k1 },
//     OCTET STRING { SEQUENCE {                   ECPrivateKey
//       INTEGER 1,
//       OCTET STRING (the 32 bytes of the key),
//       [1] { BIT STRING 00 || 04 X Y } } } }
// The public key is optional in RFC 5915. It is included as OpenSSL writes
// it. Whether Cloud KMS needs it was not read from Google's pages.
//
// The public key is derived here from the private key, so that no caller can
// pass one that belongs to another key. The arithmetic is plain BigInt and
// not constant-time: it runs once, in the owner's browser, on the page that
// already holds the seed.

const BEFORE_PRIVATE_KEY = "308184020100301006072a8648ce3d020106052b8104000a046d306b0201010420";
const BEFORE_PUBLIC_KEY = "a144034200";

const FIELD_PRIME = 0xfffffffffffffffffffffffffffffffffffffffffffffffffffffffefffffc2fn;
const GROUP_ORDER = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
const GENERATOR: CurvePoint = {
  x: 0x79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798n,
  y: 0x483ada7726a3c4655da4fbfc0e1108a8fd17b448a68554199c47d08ffb10d4b8n,
};

/** A point of y² = x³ + 7 over the field; null is the point at infinity. */
type CurvePoint = { readonly x: bigint; readonly y: bigint } | null;

/** The wrapped key in base64, as POST /v1/accounts/{account}/import takes it. */
export async function wrapPrivateKey(privateKey: Uint8Array, importJobPublicKeyPem: string): Promise<string> {
  const wrappingKey = await crypto.subtle.importKey(
    "spki",
    pemBytes(importJobPublicKeyPem),
    { name: "RSA-OAEP", hash: "SHA-256" }, // MGF1 with the same hash, and an empty label
    false,
    ["encrypt"],
  );
  if ((wrappingKey.algorithm as { modulusLength?: number }).modulusLength !== 4096) {
    throw new Error("the import job's public key is not a 4096-bit RSA key");
  }
  const pkcs8 = encodePkcs8(privateKey);
  try {
    const wrapped = new Uint8Array(await crypto.subtle.encrypt({ name: "RSA-OAEP" }, wrappingKey, pkcs8));
    return btoa(String.fromCharCode(...wrapped));
  } finally {
    pkcs8.fill(0);
  }
}

/** Errors here never quote the key. */
export function encodePkcs8(privateKey: Uint8Array): Uint8Array<ArrayBuffer> {
  return Uint8Array.from([
    ...hexBytes(BEFORE_PRIVATE_KEY),
    ...privateKey,
    ...hexBytes(BEFORE_PUBLIC_KEY),
    ...secp256k1PublicKey(privateKey), // first: it refuses what is not a key
  ]);
}

/** The uncompressed point (04 || X || Y) of a private key: the key times the generator. */
export function secp256k1PublicKey(privateKey: Uint8Array): Uint8Array {
  const scalar = privateKey.length === 32 ? toBigInt(privateKey) : 0n;
  if (scalar === 0n || scalar >= GROUP_ORDER) throw new Error("not a secp256k1 private key");
  let sum: CurvePoint = null;
  let doubled: CurvePoint = GENERATOR;
  for (let bits = scalar; bits > 0n; bits >>= 1n) {
    if ((bits & 1n) === 1n) sum = addPoints(sum, doubled);
    doubled = addPoints(doubled, doubled);
  }
  // Never infinity: the scalar is below the group's order.
  const { x, y } = sum as { x: bigint; y: bigint };
  return Uint8Array.from([0x04, ...toBytes32(x), ...toBytes32(y)]);
}

function addPoints(p: CurvePoint, q: CurvePoint): CurvePoint {
  if (p === null) return q;
  if (q === null) return p;
  if (p.x === q.x && inField(p.y + q.y) === 0n) return null;
  // The tangent's slope when the points are the same, the chord's otherwise.
  const slope =
    p.x === q.x ? inField(3n * p.x * p.x * inverseInField(2n * p.y)) : inField((q.y - p.y) * inverseInField(q.x - p.x));
  const x = inField(slope * slope - p.x - q.x);
  return { x, y: inField(slope * (p.x - x) - p.y) };
}

function inField(value: bigint): bigint {
  const remainder = value % FIELD_PRIME;
  return remainder < 0n ? remainder + FIELD_PRIME : remainder;
}

/** By the extended Euclidean algorithm; `value` is never a multiple of the prime here. */
function inverseInField(value: bigint): bigint {
  let [previous, current] = [inField(value), FIELD_PRIME];
  let [previousCoefficient, coefficient] = [1n, 0n];
  while (current !== 0n) {
    const quotient = previous / current;
    [previous, current] = [current, previous - quotient * current];
    [previousCoefficient, coefficient] = [coefficient, previousCoefficient - quotient * coefficient];
  }
  return inField(previousCoefficient);
}

function toBytes32(value: bigint): number[] {
  return hexBytes(value.toString(16).padStart(64, "0"));
}

function toBigInt(bytes: Uint8Array): bigint {
  return bytes.reduce((value, byte) => (value << 8n) | BigInt(byte), 0n);
}

function hexBytes(hex: string): number[] {
  return (hex.match(/../g) ?? []).map((pair) => parseInt(pair, 16));
}

function pemBytes(pem: string): Uint8Array<ArrayBuffer> {
  const body = /^-----BEGIN PUBLIC KEY-----([A-Za-z0-9+/=\s]+)-----END PUBLIC KEY-----\s*$/.exec(pem)?.[1];
  if (body === undefined) throw new Error("the import job's public key is not a PEM public key");
  return Uint8Array.from(atob(body.replace(/\s/g, "")), (character) => character.charCodeAt(0));
}
