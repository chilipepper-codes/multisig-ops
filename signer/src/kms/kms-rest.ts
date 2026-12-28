// A key version in Cloud KMS, over its REST API with Node's own fetch
// (ADR-003 sections 1 and 4).
//
// FROM THE DOCUMENTATION, NOT YET FROM A LIVE CALL (ADR-003, "To verify at
// build"; proved on the test instance with the test key):
//   GET  {version}/publicKey
//        -> { "pem", "pemCrc32c", "algorithm", "name", "protectionLevel" }
//   POST {version}:asymmetricSign
//        body { "digest": { "sha256": base64 }, "digestCrc32c": int64 }
//        -> { "signature": base64, "signatureCrc32c": int64,
//             "verifiedDigestCrc32c": bool, "name", "protectionLevel" }
// int64 fields travel as decimal strings in Google's JSON mapping; a number is
// accepted too. Keccak-256 goes in `digest.sha256`: KMS accepts a Keccak
// digest "with the SHA digest algorithm with the same length".

import type { AccessTokenSource } from "../google/access-token.js";
import { crc32c } from "../google/crc32c.js";
import { GOOGLE_TIMEOUT_MS, readJsonObject, type Fetch } from "../google/http.js";
import type { SigningKey } from "./signing-key.js";

export const KMS_BASE_URL = "https://cloudkms.googleapis.com/v1";
export const ALGORITHM = "EC_SIGN_SECP256K1_SHA256";
export const PROTECTION_LEVEL = "HSM";

export class KmsResponseRejected extends Error {}

export class KmsRestKey implements SigningKey {
  constructor(
    private readonly keyVersionName: string,
    private readonly tokens: AccessTokenSource,
    private readonly fetchFn: Fetch,
    private readonly baseUrl: string = KMS_BASE_URL,
  ) {}

  async publicKeyPem(): Promise<string> {
    const response = await this.fetchFn(`${this.baseUrl}/${this.keyVersionName}/publicKey`, {
      method: "GET",
      headers: await this.headers(),
      signal: AbortSignal.timeout(GOOGLE_TIMEOUT_MS),
    });
    const body = await readJsonObject(response, "KMS getPublicKey");
    this.checkVersion(body);
    if (body.algorithm !== ALGORITHM) {
      throw new KmsResponseRejected(`KMS getPublicKey: algorithm is not ${ALGORITHM}`);
    }
    const pem = body.pem;
    if (typeof pem !== "string") {
      throw new KmsResponseRejected("KMS getPublicKey: no pem");
    }
    if (!checksumMatches(body.pemCrc32c, Buffer.from(pem, "utf8"))) {
      throw new KmsResponseRejected("KMS getPublicKey: pemCrc32c does not match the pem");
    }
    return pem;
  }

  async signDigest(digest: Uint8Array): Promise<Uint8Array> {
    if (digest.length !== 32) {
      throw new KmsResponseRejected("a digest is 32 bytes");
    }
    const requestBody = {
      digest: { sha256: Buffer.from(digest).toString("base64") },
      digestCrc32c: String(crc32c(digest)),
    };
    const response = await this.fetchFn(`${this.baseUrl}/${this.keyVersionName}:asymmetricSign`, {
      method: "POST",
      headers: { ...(await this.headers()), "Content-Type": "application/json" },
      body: JSON.stringify(requestBody),
      signal: AbortSignal.timeout(GOOGLE_TIMEOUT_MS),
    });
    const body = await readJsonObject(response, "KMS asymmetricSign");
    this.checkVersion(body);
    if (body.verifiedDigestCrc32c !== true) {
      throw new KmsResponseRejected("KMS asymmetricSign: the digest's checksum was not verified");
    }
    const signatureBase64 = body.signature;
    if (typeof signatureBase64 !== "string" || !/^[A-Za-z0-9+/]+={0,2}$/.test(signatureBase64)) {
      throw new KmsResponseRejected("KMS asymmetricSign: no signature");
    }
    const signature = Buffer.from(signatureBase64, "base64");
    if (!checksumMatches(body.signatureCrc32c, signature)) {
      throw new KmsResponseRejected("KMS asymmetricSign: signatureCrc32c does not match the signature");
    }
    return new Uint8Array(signature);
  }

  private async headers(): Promise<Record<string, string>> {
    return { Authorization: `Bearer ${await this.tokens.token()}` };
  }

  /** The answer must be from the key version asked, at the HSM level. */
  private checkVersion(body: Record<string, unknown>): void {
    if (body.name !== this.keyVersionName) {
      throw new KmsResponseRejected("KMS: the response names another key version");
    }
    if (body.protectionLevel !== PROTECTION_LEVEL) {
      throw new KmsResponseRejected(`KMS: the key version is not at the ${PROTECTION_LEVEL} protection level`);
    }
  }
}

function checksumMatches(claimed: unknown, bytes: Uint8Array): boolean {
  const expected = crc32c(bytes);
  if (typeof claimed === "string") return /^\d+$/.test(claimed) && Number(claimed) === expected;
  if (typeof claimed === "number") return claimed === expected;
  return false;
}
