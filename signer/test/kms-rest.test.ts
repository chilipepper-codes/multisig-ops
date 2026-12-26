// The KMS REST client against fixtures written from the documented shapes
// (test/fixtures/kms.ts): not a live call.

import { hexToBytes, keccak256, toHex } from "viem";
import { describe, expect, it } from "vitest";
import { crc32c } from "../src/google/crc32c.js";
import { KmsResponseRejected, KmsRestKey, KMS_BASE_URL } from "../src/kms/kms-rest.js";
import { ANVIL_KEY_0 } from "./support/anvil.js";
import { FakeKey } from "./support/fake-key.js";
import { FakeFetch, googleError, json, staticToken } from "./support/fake-fetch.js";
import { asymmetricSignResponse, getPublicKeyResponse, KEY_VERSION } from "./fixtures/kms.js";

const digest = hexToBytes(keccak256(toHex("an unsigned transaction")));

async function documentedSignature(): Promise<{ der: Uint8Array; base64: string; crc: string }> {
  const der = await new FakeKey(ANVIL_KEY_0).signDigest(digest);
  return { der, base64: Buffer.from(der).toString("base64"), crc: String(crc32c(der)) };
}

describe("KmsRestKey.signDigest", () => {
  it("sends the documented request: keccak256 in digest.sha256 with its CRC32C, as the service account", async () => {
    const { der, base64, crc } = await documentedSignature();
    const fetch = new FakeFetch().answer(json(200, asymmetricSignResponse(base64, crc)));
    const key = new KmsRestKey(KEY_VERSION, staticToken, fetch.fetch);

    expect(await key.signDigest(digest)).toEqual(der);
    expect(fetch.requests).toEqual([
      {
        url: `${KMS_BASE_URL}/${KEY_VERSION}:asymmetricSign`,
        method: "POST",
        headers: { Authorization: "Bearer ya29.test-token", "Content-Type": "application/json" },
        body: { digest: { sha256: Buffer.from(digest).toString("base64") }, digestCrc32c: String(crc32c(digest)) },
      },
    ]);
  });

  it("accepts a CRC32C given as a JSON number", async () => {
    const { der, base64 } = await documentedSignature();
    const fetch = new FakeFetch().answer(json(200, asymmetricSignResponse(base64, crc32c(der) as unknown as string)));
    expect(await new KmsRestKey(KEY_VERSION, staticToken, fetch.fetch).signDigest(digest)).toEqual(der);
  });

  it("refuses a digest that is not 32 bytes, without calling KMS", async () => {
    const fetch = new FakeFetch();
    await expect(new KmsRestKey(KEY_VERSION, staticToken, fetch.fetch).signDigest(new Uint8Array(31))).rejects.toThrow(
      KmsResponseRejected,
    );
    expect(fetch.requests).toHaveLength(0);
  });

  it.each([
    ["the digest's checksum not verified", (r: Record<string, unknown>) => ({ ...r, verifiedDigestCrc32c: false })],
    ["a signature checksum that does not match", (r: Record<string, unknown>) => ({ ...r, signatureCrc32c: "1" })],
    ["a signature checksum that is not a number", (r: Record<string, unknown>) => ({ ...r, signatureCrc32c: "x1" })],
    ["no signature checksum", (r: Record<string, unknown>) => ({ ...r, signatureCrc32c: undefined })],
    ["no signature", (r: Record<string, unknown>) => ({ ...r, signature: undefined })],
    ["a signature that is not base64", (r: Record<string, unknown>) => ({ ...r, signature: "%%%" })],
    ["another key version", (r: Record<string, unknown>) => ({ ...r, name: `${KEY_VERSION}0` })],
    ["a software key", (r: Record<string, unknown>) => ({ ...r, protectionLevel: "SOFTWARE" })],
  ])("refuses an answer with %s", async (_name, change) => {
    const { base64, crc } = await documentedSignature();
    const fetch = new FakeFetch().answer(json(200, change(asymmetricSignResponse(base64, crc))));
    await expect(new KmsRestKey(KEY_VERSION, staticToken, fetch.fetch).signDigest(digest)).rejects.toThrow(
      KmsResponseRejected,
    );
  });

  it("fails on a Google error, a body that is not JSON, or a body that is not an object", async () => {
    const fetch = new FakeFetch().answer(
      googleError(403, "PERMISSION_DENIED"),
      new Response("<html>", { status: 502 }),
      json(200, [1, 2]),
    );
    const key = new KmsRestKey(KEY_VERSION, staticToken, fetch.fetch);
    await expect(key.signDigest(digest)).rejects.toThrow(/HTTP 403, PERMISSION_DENIED/);
    await expect(key.signDigest(digest)).rejects.toThrow(/not JSON/);
    await expect(key.signDigest(digest)).rejects.toThrow(/not a JSON object/);
  });
});

describe("KmsRestKey.publicKeyPem", () => {
  it("sends the documented request and returns the PEM after checking its CRC32C", async () => {
    const pem = await new FakeKey(ANVIL_KEY_0).publicKeyPem();
    const fetch = new FakeFetch().answer(json(200, getPublicKeyResponse(pem, String(crc32c(Buffer.from(pem))))));
    expect(await new KmsRestKey(KEY_VERSION, staticToken, fetch.fetch).publicKeyPem()).toBe(pem);
    expect(fetch.requests).toEqual([
      {
        url: `${KMS_BASE_URL}/${KEY_VERSION}/publicKey`,
        method: "GET",
        headers: { Authorization: "Bearer ya29.test-token" },
        body: undefined,
      },
    ]);
  });

  it.each([
    ["another algorithm", { algorithm: "EC_SIGN_P256_SHA256" }],
    ["a checksum that does not match", { pemCrc32c: "1" }],
    ["no pem", { pem: undefined }],
    ["another key version", { name: "projects/x/locations/y/keyRings/z/cryptoKeys/k/cryptoKeyVersions/2" }],
  ])("refuses %s", async (_name, change) => {
    const pem = await new FakeKey(ANVIL_KEY_0).publicKeyPem();
    const response = { ...getPublicKeyResponse(pem, String(crc32c(Buffer.from(pem)))), ...change };
    const fetch = new FakeFetch().answer(json(200, response));
    await expect(new KmsRestKey(KEY_VERSION, staticToken, fetch.fetch).publicKeyPem()).rejects.toThrow(
      KmsResponseRejected,
    );
  });
});
