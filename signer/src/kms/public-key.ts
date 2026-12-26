// Cloud KMS returns the public key of an EC_SIGN_SECP256K1_SHA256 key version
// as a PEM-encoded SubjectPublicKeyInfo (ADR-003 section 4). For secp256k1 with
// an uncompressed point that structure has a fixed 23-byte prefix:
//   SEQUENCE { SEQUENCE { OID id-ecPublicKey, OID secp256k1 }, BIT STRING 00 || 04 X Y }
// so it is read by comparing that prefix byte for byte. Anything else is refused.

import { bytesToHex, type Address, type Hex } from "viem";
import { publicKeyToAddress } from "viem/accounts";

const SPKI_PREFIX = Buffer.from("3056301006072a8648ce3d020106052b8104000a034200", "hex");
const PEM_HEADER = "-----BEGIN PUBLIC KEY-----";
const PEM_FOOTER = "-----END PUBLIC KEY-----";

export class MalformedPublicKey extends Error {}

/** Returns the 65-byte uncompressed point (0x04 || X || Y). */
export function parseSecp256k1Pem(pem: string): Uint8Array {
  const lines = pem.trim().split(/\r?\n/);
  if (lines.length < 3 || lines[0] !== PEM_HEADER || lines[lines.length - 1] !== PEM_FOOTER) {
    throw new MalformedPublicKey("not a PEM public key");
  }
  const body = lines.slice(1, -1).join("");
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(body)) {
    throw new MalformedPublicKey("PEM body is not base64");
  }
  const der = Buffer.from(body, "base64");
  if (der.length !== SPKI_PREFIX.length + 65 || !der.subarray(0, SPKI_PREFIX.length).equals(SPKI_PREFIX)) {
    throw new MalformedPublicKey("not an uncompressed secp256k1 public key");
  }
  const point = der.subarray(SPKI_PREFIX.length);
  if (point[0] !== 0x04) {
    throw new MalformedPublicKey("not an uncompressed point");
  }
  return new Uint8Array(point);
}

/** The inverse, used by the fake key so that it answers in KMS's own form. */
export function secp256k1PublicKeyToPem(uncompressedPoint: Uint8Array): string {
  const der = Buffer.concat([SPKI_PREFIX, Buffer.from(uncompressedPoint)]);
  const base64 = der.toString("base64");
  const lines = base64.match(/.{1,64}/g) ?? [];
  return [PEM_HEADER, ...lines, PEM_FOOTER].join("\n") + "\n";
}

export function addressOfPublicKey(uncompressedPoint: Uint8Array): Address {
  const hex: Hex = bytesToHex(uncompressedPoint);
  return publicKeyToAddress(hex);
}
