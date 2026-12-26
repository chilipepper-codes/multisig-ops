// The creation's REST client against the documented shapes (REST reference,
// read 2026-12-26; not a live call). The flow itself runs on it in
// wallet-creation.test.ts; here are the exact requests, and the answers it refuses.

import { generateKeyPairSync } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { KmsRestCreation } from "../src/kms/kms-rest-creation.js";
import { KMS_BASE_URL, KmsResponseRejected } from "../src/kms/kms-rest.js";
import { CRYPTO_KEY } from "./support/fake-kms.js";
import { FakeFetch, googleError, json, staticToken } from "./support/fake-fetch.js";

const KEY_RING = CRYPTO_KEY.split("/cryptoKeys/")[0] as string;
const JOB = `${KEY_RING}/importJobs/job-1`;
const client = (fetch: FakeFetch, token = staticToken) => new KmsRestCreation(CRYPTO_KEY, token, fetch.fetch);
const pem = (bits: number) => generateKeyPairSync("rsa", { modulusLength: bits }).publicKey.export({ type: "spki", format: "pem" }) as string;

let job: Record<string, unknown>;
beforeAll(() => {
  job = {
    name: JOB,
    importMethod: "RSA_OAEP_4096_SHA256",
    protectionLevel: "HSM",
    state: "ACTIVE",
    expireTime: "2026-12-29T12:00:00.123456Z",
    publicKey: { pem: pem(4096) },
  };
}, 60_000);

describe("KmsRestCreation", () => {
  it("creates an import job as documented: the method, the HSM level, the id in the query", async () => {
    const fetch = new FakeFetch().answer(json(200, { ...job, state: "PENDING_GENERATION", publicKey: undefined, expireTime: undefined }));
    expect(await client(fetch).createImportJob("job-1")).toEqual({ name: JOB, state: "PENDING_GENERATION", publicKeyPem: undefined, expireTime: undefined });
    expect(fetch.requests).toMatchObject([
      {
        url: `${KMS_BASE_URL}/${KEY_RING}/importJobs?importJobId=job-1`,
        method: "POST",
        body: { importMethod: "RSA_OAEP_4096_SHA256", protectionLevel: "HSM" },
      },
    ]);
  });

  it("imports with the key in `wrappedKey`, the full job name and the algorithm, and names no version to import into", async () => {
    const fetch = new FakeFetch().answer(json(200, { name: `${CRYPTO_KEY}/cryptoKeyVersions/1`, state: "PENDING_IMPORT" }));
    expect(await client(fetch).importWrappedKey(JOB, new Uint8Array([1, 2, 3]))).toMatchObject({ result: "created", version: { number: 1 } });
    expect(fetch.requests).toEqual([
      {
        url: `${KMS_BASE_URL}/${CRYPTO_KEY}/cryptoKeyVersions:import`,
        method: "POST",
        headers: { Authorization: "Bearer ya29.test-token", "Content-Type": "application/json" },
        body: { importJob: JOB, algorithm: "EC_SIGN_SECP256K1_SHA256", wrappedKey: "AQID" },
      },
    ]);
  });

  it("knows nothing was imported only when KMS refused the request or it was never sent", async () => {
    const run = (fetch: FakeFetch, token = staticToken) => client(fetch, token).importWrappedKey(JOB, new Uint8Array(1));
    expect(await run(new FakeFetch().answer(googleError(400, "INVALID_ARGUMENT")))).toMatchObject({ result: "rejected" });
    expect(await run(new FakeFetch(), { token: () => Promise.reject(new Error("no metadata server")) })).toMatchObject({ result: "rejected" });
    const unknown = [
      googleError(500, "INTERNAL"),
      googleError(503, "UNAVAILABLE"),
      googleError(504, "DEADLINE_EXCEEDED"),
      googleError(409, "ABORTED"),
      new Response("<html>", { status: 400 }),
      json(200, { name: `${CRYPTO_KEY}/cryptoKeyVersions/1` }),
      new Error("connection reset"),
    ];
    for (const answer of unknown) await expect(run(new FakeFetch().answer(answer))).rejects.toThrow();
  });

  it.each([
    ["another job", { name: `${KEY_RING}/importJobs/job-2` }],
    ["another method", { importMethod: "RSA_OAEP_4096_SHA256_AES_256" }],
    ["a software job", { protectionLevel: "SOFTWARE" }],
    ["an unknown state", { state: "IMPORT_JOB_STATE_UNSPECIFIED" }],
    ["an expiry that is not a time", { expireTime: "soon" }],
    ["no expiry on an active job", { expireTime: undefined }],
    ["no public key on an active job", { publicKey: undefined }],
    ["a public key that is not one", { publicKey: { pem: "-----BEGIN PUBLIC KEY-----\nAAAA\n-----END PUBLIC KEY-----\n" } }],
    ["a private key's PEM", { publicKey: { pem: "-----BEGIN PRIVATE KEY-----" } }],
  ])("refuses an import job with %s", async (_name, change) => {
    await expect(client(new FakeFetch().answer(json(200, { ...job, ...change }))).importJob("job-1")).rejects.toThrow(KmsResponseRejected);
  });

  it("refuses a wrapping key of 3072 bits", async () => {
    const answer = json(200, { ...job, publicKey: { pem: pem(3072) } });
    await expect(client(new FakeFetch().answer(answer)).importJob("job-1")).rejects.toThrow(/4096-bit/);
  });

  it("fails on an error that is not the one it knows, for a job read or created", async () => {
    const fetch = new FakeFetch().answer(googleError(403, "PERMISSION_DENIED"), googleError(403, "PERMISSION_DENIED"));
    await expect(client(fetch).importJob("job-1")).rejects.toThrow(/PERMISSION_DENIED/);
    await expect(client(fetch).createImportJob("job-1")).rejects.toThrow(/PERMISSION_DENIED/);
  });

  it.each([
    ["a version of another key", { cryptoKeyVersions: [{ name: `${CRYPTO_KEY}2/cryptoKeyVersions/1`, state: "ENABLED" }] }],
    ["a version without a state", { cryptoKeyVersions: [{ name: `${CRYPTO_KEY}/cryptoKeyVersions/1` }] }],
    ["an entry that is not an object", { cryptoKeyVersions: [null] }],
    ["versions that are not a list", { cryptoKeyVersions: {} }],
    ["a page token that is not text", { nextPageToken: 2 }],
  ])("refuses a listing with %s", async (_name, body) => {
    await expect(client(new FakeFetch().answer(json(200, body))).versions()).rejects.toThrow(KmsResponseRejected);
  });

  it("refuses a listing that never ends, rather than read part of it", async () => {
    const fetch = new FakeFetch().answer(...Array.from({ length: 20 }, () => json(200, { nextPageToken: "more" })));
    await expect(client(fetch).versions()).rejects.toThrow(/too many pages/);
  });

  it("refuses another crypto key's description", async () => {
    await expect(client(new FakeFetch().answer(json(200, { name: `${CRYPTO_KEY}2` }))).isKeyForImport()).rejects.toThrow(/another key/);
  });
});
