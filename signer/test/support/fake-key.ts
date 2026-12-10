// The fake key: holds an anvil test key and answers as KMS does, with a PEM
// public key and a DER signature (ADR-003, "Tests"). Signing is RFC 6979
// (deterministic) through viem, so a signature can be compared byte for byte
// with viem's own account signing.

import { bytesToHex, hexToBigInt, hexToBytes, type Hex } from "viem";
import { privateKeyToAccount, sign } from "viem/accounts";
import { SECP256K1_N } from "../../src/kms/der.js";
import { secp256k1PublicKeyToPem } from "../../src/kms/public-key.js";
import type { SigningKey } from "../../src/kms/signing-key.js";
import { encodeDerSignature } from "./der-encode.js";

export type FakeKeyMode =
  | "low-s" // as KMS documents
  | "high-s" // n - s: valid ECDSA the signer must normalise
  | "fails" // the key cannot be reached
  | "malformed" // not DER
  | "another-key"; // a valid signature by a different key: recovers to neither

export class FakeKey implements SigningKey {
  signCalls = 0;
  mode: FakeKeyMode = "low-s";

  constructor(
    private readonly privateKey: Hex,
    private readonly otherKey?: Hex,
  ) {}

  publicKeyPem(): Promise<string> {
    return Promise.resolve(secp256k1PublicKeyToPem(hexToBytes(privateKeyToAccount(this.privateKey).publicKey)));
  }

  async signDigest(digest: Uint8Array): Promise<Uint8Array> {
    this.signCalls += 1;
    if (this.mode === "fails") throw new Error("fake KMS: unavailable");
    if (this.mode === "malformed") return new Uint8Array([0x30, 0x02, 0x02, 0x00]);
    const key = this.mode === "another-key" && this.otherKey !== undefined ? this.otherKey : this.privateKey;
    const signature = await sign({ hash: bytesToHex(digest), privateKey: key, to: "object" });
    const r = hexToBigInt(signature.r);
    const s = hexToBigInt(signature.s);
    return encodeDerSignature(r, this.mode === "high-s" ? SECP256K1_N - s : s);
  }
}
