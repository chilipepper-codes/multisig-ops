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

const BEFORE_PRIVATE_KEY = "308184020100301006072a8648ce3d020106052b8104000a046d306b0201010420";
const BEFORE_PUBLIC_KEY = "a144034200";

const FIELD_PRIME = 0xfffffffffffffffffffffffffffffffffffffffffffffffffffffffefffffc2fn;
const GROUP_ORDER = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;

/**
 * The wrapped key in base64, as POST /v1/accounts/{account}/import takes it.
 * `publicKey` is the uncompressed point (04 || X || Y) of `privateKey`; the
 * caller derives both from the seed.
 */
export async function wrapPrivateKey(privateKey: Uint8Array, publicKey: Uint8Array, importJobPublicKeyPem: string): Promise<string> {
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
  const pkcs8 = encodePkcs8(privateKey, publicKey);
  try {
    const wrapped = new Uint8Array(await crypto.subtle.encrypt({ name: "RSA-OAEP" }, wrappingKey, pkcs8));
    return btoa(String.fromCharCode(...wrapped));
  } finally {
    pkcs8.fill(0);
  }
}

/** Errors here never quote the key. */
export function encodePkcs8(privateKey: Uint8Array, publicKey: Uint8Array): Uint8Array<ArrayBuffer> {
  const scalar = privateKey.length === 32 ? toBigInt(privateKey) : 0n;
  if (scalar === 0n || scalar >= GROUP_ORDER) throw new Error("not a secp256k1 private key");
  if (!isOnCurve(publicKey)) throw new Error("not an uncompressed secp256k1 public key");
  return Uint8Array.from([...hexBytes(BEFORE_PRIVATE_KEY), ...privateKey, ...hexBytes(BEFORE_PUBLIC_KEY), ...publicKey]);
}

/** y² = x³ + 7, for a point written 04 || X || Y. */
function isOnCurve(point: Uint8Array): boolean {
  if (point.length !== 65 || point[0] !== 0x04) return false;
  const x = toBigInt(point.subarray(1, 33));
  const y = toBigInt(point.subarray(33));
  return x < FIELD_PRIME && y < FIELD_PRIME && (y * y - x * x * x - 7n) % FIELD_PRIME === 0n;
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
