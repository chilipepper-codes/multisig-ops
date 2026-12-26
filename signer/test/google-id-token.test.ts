// The identity token check, on tokens signed here with a test RSA key in the
// documented shape of Google's identity tokens (not a live token), and
// Google's key set in its documented JWK shape (test/fixtures, not a live call).

import { generateKeyPairSync, sign as rsaSign } from "node:crypto";
import { describe, expect, it } from "vitest";
import { GoogleCertsFetcher, GoogleIdTokenCheck, GOOGLE_CERTS_URL, type GoogleRsaKey } from "../src/auth/google-id-token.js";
import { FakeFetch, json } from "./support/fake-fetch.js";

const AUDIENCE = "https://signer-test.example.run.app";
const ENGINE = "engine@test-project.iam.gserviceaccount.com";
const NOW = 1_800_000_000;

const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = publicKey.export({ format: "jwk" });
const rsaKey: GoogleRsaKey = { n: jwk.n as string, e: jwk.e as string };
const other = generateKeyPairSync("rsa", { modulusLength: 2048 });

const b64 = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");

function token(claims: Record<string, unknown> = {}, header: Record<string, unknown> = {}, signer = privateKey): string {
  const head = b64({ alg: "RS256", kid: "key-1", typ: "JWT", ...header });
  const body = b64({
    iss: "https://accounts.google.com",
    aud: AUDIENCE,
    azp: "1234567890",
    sub: "1234567890",
    email: ENGINE,
    email_verified: true,
    iat: NOW - 10,
    exp: NOW + 3590,
    ...claims,
  });
  const signature = rsaSign("RSA-SHA256", Buffer.from(`${head}.${body}`), signer).toString("base64url");
  return `Bearer ${head}.${body}.${signature}`;
}

const keys = { key: (kid: string) => Promise.resolve(kid === "key-1" ? rsaKey : undefined) };
const check = new GoogleIdTokenCheck(AUDIENCE, [ENGINE], keys, () => NOW);

describe("GoogleIdTokenCheck", () => {
  it("allows a valid token from a listed caller, either issuer form, any letter case of the email", async () => {
    expect(await check.check(token())).toEqual({ result: "allowed", caller: ENGINE });
    expect(await check.check(token({ iss: "accounts.google.com", email: ENGINE.toUpperCase() }))).toMatchObject({
      result: "allowed",
    });
  });

  it.each([
    ["no header", undefined],
    ["a header that is not Bearer", "Basic abc"],
    ["a token that is not a JWT", "Bearer abc.def"],
    ["a header that is not JSON", `Bearer ${Buffer.from("x").toString("base64url")}.e30.c2ln`],
    ["a payload that is not an object", `Bearer ${b64({ alg: "RS256", kid: "key-1" })}.${b64([1])}.c2ln`],
    ["alg none", token({}, { alg: "none" })],
    ["HS256", token({}, { alg: "HS256" })],
    ["no kid", token({}, { kid: undefined })],
    ["an unknown kid", token({}, { kid: "key-2" })],
    ["a signature by another key", token({}, {}, other.privateKey)],
    ["a payload changed after signing", token().replace(/\.([^.]+)\./, `.${b64({ email: ENGINE })}.`)],
    ["another issuer", token({ iss: "https://evil.example" })],
    ["another audience", token({ aud: "https://other.run.app" })],
    ["an expired token", token({ exp: NOW - 61 })],
    ["a token issued in the future", token({ iat: NOW + 61 })],
    ["no exp", token({ exp: undefined })],
    ["no iat", token({ iat: undefined })],
  ])("refuses %s as unauthenticated", async (_name, authorization) => {
    expect(await check.check(authorization)).toMatchObject({ result: "refused", rule: "caller-unauthenticated" });
  });

  it.each([
    ["a caller not on the list", token({ email: "someone@test-project.iam.gserviceaccount.com" })],
    ["an unverified email", token({ email_verified: false })],
    ["no email (a token asked for without format=full)", token({ email: undefined })],
  ])("refuses %s as not allowed", async (_name, authorization) => {
    expect(await check.check(authorization)).toMatchObject({ result: "refused", rule: "caller-not-allowed" });
  });

  it("refuses when Google's keys cannot be read, or the key is not a usable RSA key", async () => {
    const failing = new GoogleIdTokenCheck(AUDIENCE, [ENGINE], { key: () => Promise.reject(new Error("down")) }, () => NOW);
    expect(await failing.check(token())).toMatchObject({ rule: "caller-unauthenticated" });
    const broken = new GoogleIdTokenCheck(AUDIENCE, [ENGINE], { key: () => Promise.resolve({ n: "", e: "" }) }, () => NOW);
    expect(await broken.check(token())).toMatchObject({ rule: "caller-unauthenticated" });
  });
});

describe("GoogleCertsFetcher", () => {
  // Google's key set in its documented JWK shape (written from the
  // documentation, not captured from a live call).
  const documentedCerts = (n: string) =>
    json(200, { keys: [{ kty: "RSA", alg: "RS256", use: "sig", kid: "key-1", n, e: "AQAB" }, { kty: "EC", kid: "ec" }, null] }, {
      "Cache-Control": "public, max-age=100, must-revalidate, no-transform",
    });

  it("fetches the key set, keeps it for its max-age, and fetches again after", async () => {
    let now = 0;
    const fetch = new FakeFetch().answer(documentedCerts("first"), documentedCerts("second"));
    const certs = new GoogleCertsFetcher(fetch.fetch, () => now);
    expect(await certs.key("key-1")).toEqual({ n: "first", e: "AQAB" });
    expect(fetch.requests[0]?.url).toBe(GOOGLE_CERTS_URL);
    now = 99_000;
    expect(await certs.key("key-1")).toEqual({ n: "first", e: "AQAB" });
    expect(await certs.key("ec")).toBeUndefined(); // only RSA keys are kept; a refetch waits a minute
    now = 100_000;
    expect(await certs.key("key-1")).toEqual({ n: "second", e: "AQAB" });
    expect(fetch.requests).toHaveLength(2);
  });

  it("fetches again for an unknown key id once the set is a minute old, and keeps an hour without max-age", async () => {
    let now = 0;
    const plain = json(200, { keys: [{ kty: "RSA", kid: "key-1", n: "a", e: "AQAB" }] });
    const rotated = json(200, { keys: [{ kty: "RSA", kid: "key-2", n: "b", e: "AQAB" }] });
    const fetch = new FakeFetch().answer(plain, rotated);
    const certs = new GoogleCertsFetcher(fetch.fetch, () => now);
    expect(await certs.key("key-2")).toBeUndefined();
    now = 61_000;
    expect(await certs.key("key-2")).toEqual({ n: "b", e: "AQAB" });
    now = 3_000_000;
    expect(await certs.key("key-2")).toEqual({ n: "b", e: "AQAB" });
    expect(fetch.requests).toHaveLength(2);
  });

  it("fails on a key set without keys", async () => {
    await expect(new GoogleCertsFetcher(new FakeFetch().answer(json(200, {})).fetch).key("k")).rejects.toThrow(/no keys/);
  });
});
