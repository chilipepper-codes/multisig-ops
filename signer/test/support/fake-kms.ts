// Cloud KMS for the wallet's creation, played over HTTP so that the REST
// clients are tested with it. It accepts nothing on trust:
//   - an import job holds a real RSA-4096 private key; what is imported is
//     unwrapped with it and read by OpenSSL (Node's createPrivateKey), which
//     the browser's hand-made encoding is thereby checked against;
//   - a wrong length is refused at once; a job that is not active is refused;
//     what does not unwrap, or is not a secp256k1 key whose public key is its
//     own, becomes a version in IMPORT_FAILED (the documented outcomes);
//   - each call needs the IAM permission its reference page names, so a test
//     proves the list the README gives.
// The shapes are the documented ones, not captured from a live call.

import { constants, createPrivateKey, generateKeyPair, privateDecrypt, type KeyObject } from "node:crypto";
import { bytesToHex, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { crc32c } from "../../src/google/crc32c.js";
import type { Fetch } from "../../src/google/http.js";
import { KMS_BASE_URL } from "../../src/kms/kms-rest.js";
import { FakeKey } from "./fake-key.js";
import { googleError, json } from "./fake-fetch.js";
import { NOW } from "./intents.js";

const KEY_RING = "projects/signer-test-project/locations/europe-west1/keyRings/signer";
export const CRYPTO_KEY = `${KEY_RING}/cryptoKeys/new-wallet`;
export const THREE_DAYS_MS = 3 * 24 * 3600 * 1000;

/** What the service account needs while a wallet is created (README, "Creating the wallet"). */
export const CREATION_PERMISSIONS = [
  "cloudkms.cryptoKeys.get",
  "cloudkms.cryptoKeyVersions.list",
  "cloudkms.cryptoKeyVersions.create",
  "cloudkms.importJobs.create",
  "cloudkms.importJobs.get",
  "cloudkms.importJobs.useToImport",
];
/** What it needs always. */
export const SIGNING_PERMISSIONS = ["cloudkms.cryptoKeyVersions.useToSign", "cloudkms.cryptoKeyVersions.viewPublicKey"];

let wrappingKeys: { publicPem: string; privateKey: KeyObject }[] = [];

/** Two RSA-4096 pairs, made once per test file: consecutive jobs get different ones. */
export async function makeWrappingKeys(): Promise<void> {
  const make = () =>
    new Promise<{ publicPem: string; privateKey: KeyObject }>((resolve, reject) => {
      generateKeyPair("rsa", { modulusLength: 4096 }, (error, publicKey, privateKey) => {
        if (error !== null) reject(error);
        else resolve({ publicPem: publicKey.export({ type: "spki", format: "pem" }) as string, privateKey });
      });
    });
  wrappingKeys = await Promise.all([make(), make()]);
}

interface FakeJob {
  state: "PENDING_GENERATION" | "ACTIVE";
  readonly expiresAtMs: number;
  readonly pair: { publicPem: string; privateKey: KeyObject };
}

interface FakeVersion {
  state: string;
  key: Hex | undefined;
  failure: string | undefined;
}

export class FakeKms {
  readonly clock = { now: NOW };
  readonly permissions = new Set([...CREATION_PERMISSIONS, ...SIGNING_PERMISSIONS]);
  readonly jobs = new Map<string, FakeJob>();
  readonly versions: FakeVersion[] = [];
  readonly key = { purpose: "ASYMMETRIC_SIGN", importOnly: true, protectionLevel: "HSM" };
  readonly requests: string[] = [];
  imports = 0;
  /** The next import is carried out, or not, and its answer never arrives. */
  loseImport: "after" | "before" | undefined;
  /** The listing does not show the versions yet. */
  hidesVersions = false;
  /** A job past its expiry is still shown as active. */
  lagsOnExpiry = false;
  /** Runs when an import arrives. */
  onImport: (() => Promise<void>) | undefined;

  readonly fetch: Fetch = async (url, init) => {
    const { pathname, searchParams } = new URL(url);
    const path = decodeURIComponent(pathname).replace(new URL(KMS_BASE_URL).pathname + "/", "");
    const method = init.method ?? "GET";
    this.requests.push(`${method} ${path}`);
    if ((init.headers as Record<string, string>).Authorization !== "Bearer ya29.test-token") return googleError(401, "UNAUTHENTICATED");
    const body = typeof init.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : {};

    if (method === "GET" && path === CRYPTO_KEY) return this.needing(["cloudkms.cryptoKeys.get"], () => this.cryptoKey());
    if (method === "GET" && path === `${CRYPTO_KEY}/cryptoKeyVersions`) {
      return this.needing(["cloudkms.cryptoKeyVersions.list"], () => this.list(searchParams.get("pageToken")));
    }
    if (method === "POST" && path === `${KEY_RING}/importJobs`) {
      return this.needing(["cloudkms.importJobs.create"], () => this.createJob(searchParams.get("importJobId") ?? "", body));
    }
    if (method === "GET" && path.startsWith(`${KEY_RING}/importJobs/`)) {
      return this.needing(["cloudkms.importJobs.get"], () => {
        const job = this.jobs.get(path);
        return job === undefined ? googleError(404, "NOT_FOUND") : json(200, this.jobJson(path, job));
      });
    }
    if (method === "POST" && path === `${CRYPTO_KEY}/cryptoKeyVersions:import`) {
      await this.onImport?.();
      const lost = this.loseImport;
      this.loseImport = undefined;
      if (lost === "before") throw new Error("connection reset");
      const answer = this.needing(["cloudkms.cryptoKeyVersions.create", "cloudkms.importJobs.useToImport"], () => this.import(body));
      if (lost === "after") throw new Error("connection reset");
      return answer;
    }
    const version = /\/cryptoKeyVersions\/([0-9]+)(\/publicKey|:asymmetricSign)$/.exec(path);
    const held = this.versions[Number(version?.[1]) - 1];
    if (version === null || held?.state !== "ENABLED" || held.key === undefined) return googleError(400, "FAILED_PRECONDITION");
    const name = `${CRYPTO_KEY}/cryptoKeyVersions/${version[1] as string}`;
    const key = new FakeKey(held.key);
    if (version[2] === "/publicKey") {
      const pem = await key.publicKeyPem();
      return this.needing(["cloudkms.cryptoKeyVersions.viewPublicKey"], () =>
        json(200, { pem, pemCrc32c: String(crc32c(Buffer.from(pem))), algorithm: "EC_SIGN_SECP256K1_SHA256", name, protectionLevel: "HSM" }),
      );
    }
    const signature = await key.signDigest(Buffer.from((body.digest as { sha256: string }).sha256, "base64"));
    return this.needing(["cloudkms.cryptoKeyVersions.useToSign"], () =>
      json(200, {
        signature: Buffer.from(signature).toString("base64"),
        signatureCrc32c: String(crc32c(signature)),
        verifiedDigestCrc32c: true,
        name,
        protectionLevel: "HSM",
      }),
    );
  };

  /** KMS finishes what is pending: jobs become active; versions are enabled, or failed. */
  settle(): void {
    for (const job of this.jobs.values()) job.state = "ACTIVE";
    for (const version of this.versions) {
      if (version.state === "PENDING_IMPORT") version.state = version.key === undefined ? "IMPORT_FAILED" : "ENABLED";
    }
  }

  private needing(permissions: readonly string[], run: () => Response): Response {
    return permissions.every((permission) => this.permissions.has(permission)) ? run() : googleError(403, "PERMISSION_DENIED");
  }

  private cryptoKey(): Response {
    const { purpose, importOnly, protectionLevel } = this.key;
    return json(200, {
      name: CRYPTO_KEY,
      purpose,
      versionTemplate: { protectionLevel, algorithm: "EC_SIGN_SECP256K1_SHA256" },
      ...(importOnly ? { importOnly } : {}), // a false field is left out of Google's JSON
    });
  }

  /** One version per page, so that the paging is used. */
  private list(pageToken: string | null): Response {
    const i = Number(pageToken ?? "0");
    const version = this.hidesVersions ? undefined : this.versions[i];
    if (version === undefined) return json(200, {});
    return json(200, {
      cryptoKeyVersions: [this.versionJson(i, version)],
      nextPageToken: i + 1 < this.versions.length ? String(i + 1) : "",
    });
  }

  private versionJson(i: number, version: FakeVersion): Record<string, unknown> {
    return {
      name: `${CRYPTO_KEY}/cryptoKeyVersions/${i + 1}`,
      state: version.state,
      protectionLevel: "HSM",
      algorithm: "EC_SIGN_SECP256K1_SHA256",
      ...(version.state === "IMPORT_FAILED" ? { importFailureReason: version.failure } : {}),
    };
  }

  private createJob(id: string, body: Record<string, unknown>): Response {
    const name = `${KEY_RING}/importJobs/${id}`;
    if (!/^[a-zA-Z0-9_-]{1,63}$/.test(id) || body.importMethod !== "RSA_OAEP_4096_SHA256" || body.protectionLevel !== "HSM") {
      return googleError(400, "INVALID_ARGUMENT");
    }
    if (this.jobs.has(name)) return googleError(409, "ALREADY_EXISTS");
    const pair = wrappingKeys[this.jobs.size % wrappingKeys.length];
    if (pair === undefined) throw new Error("call makeWrappingKeys() first");
    const job: FakeJob = { state: "PENDING_GENERATION", expiresAtMs: this.clock.now.getTime() + THREE_DAYS_MS, pair };
    this.jobs.set(name, job);
    return json(200, this.jobJson(name, job));
  }

  private jobState(job: FakeJob): string {
    return !this.lagsOnExpiry && this.clock.now.getTime() >= job.expiresAtMs ? "EXPIRED" : job.state;
  }

  private jobJson(name: string, job: FakeJob): Record<string, unknown> {
    const state = this.jobState(job);
    return {
      name,
      importMethod: "RSA_OAEP_4096_SHA256",
      protectionLevel: "HSM",
      state,
      expireTime: new Date(job.expiresAtMs).toISOString(),
      ...(state === "ACTIVE" ? { publicKey: { pem: job.pair.publicPem } } : {}),
    };
  }

  private import(body: Record<string, unknown>): Response {
    this.imports += 1;
    const job = this.jobs.get(String(body.importJob));
    if (job === undefined) return googleError(404, "NOT_FOUND");
    if (this.jobState(job) !== "ACTIVE") return googleError(400, "FAILED_PRECONDITION");
    const wrapped = Buffer.from(String(body.wrappedKey), "base64");
    if (body.algorithm !== "EC_SIGN_SECP256K1_SHA256" || wrapped.length !== 512) return googleError(400, "INVALID_ARGUMENT");
    const version: FakeVersion = { state: "PENDING_IMPORT", key: undefined, failure: undefined };
    try {
      version.key = unwrap(job.pair.privateKey, wrapped);
    } catch {
      version.failure = "The key material in the import request couldn't be unwrapped or wasn't formatted correctly";
    }
    this.versions.push(version);
    return json(200, this.versionJson(this.versions.length - 1, version));
  }
}

/** Throws for anything but a secp256k1 private key in PKCS #8 DER with its own public key, wrapped to this job. */
function unwrap(privateKey: KeyObject, wrapped: Buffer): Hex {
  const der = privateDecrypt({ key: privateKey, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha256" }, wrapped);
  const key = createPrivateKey({ key: der, format: "der", type: "pkcs8" });
  if (key.asymmetricKeyDetails?.namedCurve !== "secp256k1") throw new Error("another curve");
  const { d, x, y } = key.export({ format: "jwk" });
  const scalar = bytesToHex(Buffer.from(d as string, "base64url"));
  const point = Buffer.concat([Buffer.from([4]), Buffer.from(x as string, "base64url"), Buffer.from(y as string, "base64url")]);
  if (privateKeyToAccount(scalar).publicKey !== bytesToHex(point)) throw new Error("the public key is not the private key's");
  return scalar;
}
