// The wallet's creation in Cloud KMS, over its REST API (ADR-003 section 8).
//
// FROM THE DOCUMENTATION (REST reference, read 2026-12-26), NOT YET FROM A
// LIVE CALL (ADR-003, "To verify at build"):
//   GET  {cryptoKey} -> { "purpose", "importOnly", "versionTemplate": { "protectionLevel" } }
//   GET  {cryptoKey}/cryptoKeyVersions?pageSize&pageToken
//        -> { "cryptoKeyVersions": [ { "name", "state", "importFailureReason" } ], "nextPageToken" }
//   GET  {keyRing}/importJobs/{id}
//        -> { "name", "importMethod", "protectionLevel", "state", "expireTime",
//             "publicKey": { "pem" } }, the public key only while ACTIVE
//   POST {keyRing}/importJobs?importJobId={id}
//        body { "importMethod", "protectionLevel" } -> the job
//   POST {cryptoKey}/cryptoKeyVersions:import
//        body { "importJob", "algorithm", "wrappedKey": base64 } -> the version
//        `wrappedKey` is the field for a key wrapped directly with RSA-OAEP;
//        `rsaAesWrappedKey` is its legacy name and is not used.
// None of these requests or responses carries a checksum field. A wrapped key
// damaged on the way does not unwrap, and the import fails.
//
// Nothing here puts the wrapped key in an error or a log line.

import { createPublicKey } from "node:crypto";
import {
  IMPORT_METHOD,
  type CreationKms,
  type ImportJob,
  type ImportOutcome,
  type KeyVersion,
} from "../creation/creation-kms.js";
import type { AccessTokenSource } from "../google/access-token.js";
import { GoogleApiError, GOOGLE_TIMEOUT_MS, readJsonObject, type Fetch } from "../google/http.js";
import { ALGORITHM, KMS_BASE_URL, KmsResponseRejected, KmsRestKey, PROTECTION_LEVEL } from "./kms-rest.js";

/** Longer than the other calls: giving up on an import leaves its outcome unknown. */
const IMPORT_TIMEOUT_MS = 60_000;

/** The errors that say the request was refused, so that nothing was imported. Any other failure leaves the outcome unknown. */
const REFUSED_STATUSES = [
  "INVALID_ARGUMENT",
  "FAILED_PRECONDITION",
  "UNAUTHENTICATED",
  "PERMISSION_DENIED",
  "NOT_FOUND",
  "RESOURCE_EXHAUSTED",
];

const MAX_VERSION_PAGES = 20;

export class KmsRestCreation implements CreationKms {
  private readonly keyRingName: string;

  constructor(
    private readonly cryptoKeyName: string,
    private readonly tokens: AccessTokenSource,
    private readonly fetchFn: Fetch,
    private readonly baseUrl: string = KMS_BASE_URL,
  ) {
    this.keyRingName = cryptoKeyName.split("/cryptoKeys/")[0] as string;
  }

  async isKeyForImport(): Promise<boolean> {
    const body = await this.get(this.cryptoKeyName, "KMS cryptoKeys.get");
    if (body.name !== this.cryptoKeyName) {
      throw new KmsResponseRejected("KMS cryptoKeys.get: the response names another key");
    }
    const template = asRecord(body.versionTemplate);
    return body.purpose === "ASYMMETRIC_SIGN" && body.importOnly === true && template.protectionLevel === PROTECTION_LEVEL;
  }

  async versions(): Promise<readonly KeyVersion[]> {
    const what = "KMS cryptoKeyVersions.list";
    const versions: KeyVersion[] = [];
    let pageToken = "";
    for (let page = 0; page < MAX_VERSION_PAGES; page += 1) {
      const query = `pageSize=100${pageToken === "" ? "" : `&pageToken=${encodeURIComponent(pageToken)}`}`;
      const body = await this.get(`${this.cryptoKeyName}/cryptoKeyVersions?${query}`, what);
      const listed = body.cryptoKeyVersions ?? []; // an empty list may be left out of the JSON
      if (!Array.isArray(listed)) throw new KmsResponseRejected(`${what}: cryptoKeyVersions is not a list`);
      versions.push(...listed.map((version: unknown) => this.readVersion(asRecord(version), what)));
      const next = body.nextPageToken ?? "";
      if (typeof next !== "string") throw new KmsResponseRejected(`${what}: nextPageToken is not a string`);
      if (next === "") return versions;
      pageToken = next;
    }
    throw new KmsResponseRejected(`${what}: too many pages`);
  }

  async importJob(id: string): Promise<ImportJob | undefined> {
    const name = this.importJobName(id);
    try {
      return readImportJob(await this.get(name, "KMS importJobs.get"), name);
    } catch (error) {
      if (error instanceof GoogleApiError && error.googleStatus === "NOT_FOUND") return undefined;
      throw error;
    }
  }

  async createImportJob(id: string): Promise<ImportJob | undefined> {
    const response = await this.post(
      `${this.keyRingName}/importJobs?importJobId=${id}`,
      { importMethod: IMPORT_METHOD, protectionLevel: PROTECTION_LEVEL },
      await this.tokens.token(),
      GOOGLE_TIMEOUT_MS,
    );
    try {
      return readImportJob(await readJsonObject(response, "KMS importJobs.create"), this.importJobName(id));
    } catch (error) {
      if (error instanceof GoogleApiError && error.googleStatus === "ALREADY_EXISTS") return undefined;
      throw error;
    }
  }

  async importWrappedKey(importJobName: string, wrappedKey: Uint8Array): Promise<ImportOutcome> {
    const what = "KMS cryptoKeyVersions.import";
    let token: string;
    try {
      token = await this.tokens.token();
    } catch {
      return { result: "rejected", reason: "No access token could be had, so the request was not sent." };
    }
    const response = await this.post(
      `${this.cryptoKeyName}/cryptoKeyVersions:import`,
      { importJob: importJobName, algorithm: ALGORITHM, wrappedKey: Buffer.from(wrappedKey).toString("base64") },
      token,
      IMPORT_TIMEOUT_MS,
    );
    try {
      return { result: "created", version: this.readVersion(await readJsonObject(response, what), what) };
    } catch (error) {
      if (error instanceof GoogleApiError && REFUSED_STATUSES.includes(error.googleStatus ?? "")) {
        return { result: "rejected", reason: `${error.message}.` };
      }
      throw error;
    }
  }

  publicKeyPem(versionName: string): Promise<string> {
    return new KmsRestKey(versionName, this.tokens, this.fetchFn, this.baseUrl).publicKeyPem();
  }

  private importJobName(id: string): string {
    return `${this.keyRingName}/importJobs/${id}`;
  }

  private async get(path: string, what: string): Promise<Record<string, unknown>> {
    const response = await this.fetchFn(`${this.baseUrl}/${path}`, {
      method: "GET",
      headers: { Authorization: `Bearer ${await this.tokens.token()}` },
      signal: AbortSignal.timeout(GOOGLE_TIMEOUT_MS),
    });
    return readJsonObject(response, what);
  }

  private post(path: string, body: Record<string, string>, token: string, timeoutMs: number): Promise<Response> {
    return this.fetchFn(`${this.baseUrl}/${path}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
  }

  /** A version must be one of this crypto key's, by its full name. */
  private readVersion(body: Record<string, unknown>, what: string): KeyVersion {
    const { name, state, importFailureReason } = body;
    const prefix = `${this.cryptoKeyName}/cryptoKeyVersions/`;
    const number = typeof name === "string" && name.startsWith(prefix) ? name.slice(prefix.length) : "";
    if (typeof name !== "string" || !/^[1-9][0-9]{0,8}$/.test(number)) {
      throw new KmsResponseRejected(`${what}: not a version of this key`);
    }
    if (typeof state !== "string") throw new KmsResponseRejected(`${what}: a version without a state`);
    return {
      name,
      number: Number(number),
      state,
      importFailureReason: typeof importFailureReason === "string" ? importFailureReason : undefined,
    };
  }
}

function readImportJob(body: Record<string, unknown>, name: string): ImportJob {
  const refuse = (detail: string) => new KmsResponseRejected(`KMS import job: ${detail}`);
  if (body.name !== name) throw refuse("the response names another job");
  if (body.importMethod !== IMPORT_METHOD) throw refuse(`its method is not ${IMPORT_METHOD}`);
  if (body.protectionLevel !== PROTECTION_LEVEL) throw refuse(`it is not at the ${PROTECTION_LEVEL} protection level`);
  const { state, expireTime } = body;
  if (state !== "PENDING_GENERATION" && state !== "ACTIVE" && state !== "EXPIRED") throw refuse("its state is not a known one");
  if (expireTime !== undefined && (typeof expireTime !== "string" || Number.isNaN(Date.parse(expireTime)))) {
    throw refuse("its expiry is not a time");
  }
  if (state !== "ACTIVE") return { name, state, publicKeyPem: undefined, expireTime };
  const { pem } = asRecord(body.publicKey);
  if (expireTime === undefined) throw refuse("it is active and has no expiry");
  if (typeof pem !== "string" || !isRsa4096(pem)) throw refuse("its public key is not a 4096-bit RSA key");
  return { name, state, publicKeyPem: pem, expireTime };
}

function isRsa4096(pem: string): boolean {
  if (!pem.startsWith("-----BEGIN PUBLIC KEY-----")) return false;
  try {
    const key = createPublicKey(pem);
    return key.asymmetricKeyType === "rsa" && key.asymmetricKeyDetails?.modulusLength === 4096;
  } catch {
    return false;
  }
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
}
