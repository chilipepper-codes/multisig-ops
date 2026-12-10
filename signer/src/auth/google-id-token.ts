// Verifies a Google-signed identity token with Node's own crypto, and checks
// its service account against the configuration's list of callers.
//
// FROM THE DOCUMENTATION, NOT YET FROM A LIVE CALL:
//   - the token is a JWT signed RS256 by Google, its key named by `kid`;
//   - Google's public keys are a JWK set at GOOGLE_CERTS_URL
//     { "keys": [ { "kid", "kty": "RSA", "alg": "RS256", "n", "e", "use" } ] };
//   - the claims: `iss` is https://accounts.google.com (or accounts.google.com),
//     `aud` is the audience the caller asked for (the service's URL),
//     `exp` and `iat` in seconds, `email` and `email_verified` for a service
//     account's token;
//   - Cloud Run passes the Authorization header on to the container after
//     checking it.

import { createPublicKey, verify } from "node:crypto";
import { refuse, type Refusal } from "../refusal.js";
import { GOOGLE_TIMEOUT_MS, readJsonObject, type Fetch } from "../google/http.js";
import type { CallerAllowed, CallerCheck } from "./caller-check.js";

export const GOOGLE_CERTS_URL = "https://www.googleapis.com/oauth2/v3/certs";
const ISSUERS = ["https://accounts.google.com", "accounts.google.com"];
/** Clock skew tolerated on `exp` and `iat`. */
const SKEW_SECONDS = 60;

/** One of Google's RS256 token-signing keys: the modulus and exponent, base64url. */
export interface GoogleRsaKey {
  readonly n: string;
  readonly e: string;
}

/** Google's token-signing keys, by key id. */
export interface GoogleSigningKeys {
  key(kid: string): Promise<GoogleRsaKey | undefined>;
}

export class GoogleIdTokenCheck implements CallerCheck {
  private readonly callers: ReadonlySet<string>;

  constructor(
    private readonly audience: string,
    callers: readonly string[],
    private readonly keys: GoogleSigningKeys,
    private readonly nowSeconds: () => number = () => Math.floor(Date.now() / 1000),
  ) {
    this.callers = new Set(callers.map((caller) => caller.toLowerCase()));
  }

  async check(authorization: string | undefined): Promise<CallerAllowed | Refusal> {
    const match = /^Bearer ([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)$/.exec(authorization ?? "");
    if (match === null) return refuse("caller-unauthenticated");
    const [, headerPart, payloadPart, signaturePart] = match as unknown as [string, string, string, string];

    const header = decodeJsonPart(headerPart);
    const payload = decodeJsonPart(payloadPart);
    if (header === undefined || payload === undefined) return refuse("caller-unauthenticated");
    if (header.alg !== "RS256" || typeof header.kid !== "string") return refuse("caller-unauthenticated");

    let rsaKey: GoogleRsaKey | undefined;
    try {
      rsaKey = await this.keys.key(header.kid);
    } catch {
      return refuse("caller-unauthenticated", "Google's signing keys could not be read.");
    }
    if (rsaKey === undefined) return refuse("caller-unauthenticated");

    let signatureValid: boolean;
    try {
      signatureValid = verify(
        "RSA-SHA256",
        Buffer.from(`${headerPart}.${payloadPart}`, "ascii"),
        createPublicKey({ key: { kty: "RSA", n: rsaKey.n, e: rsaKey.e }, format: "jwk" }),
        Buffer.from(signaturePart, "base64url"),
      );
    } catch {
      return refuse("caller-unauthenticated");
    }
    if (!signatureValid) return refuse("caller-unauthenticated");

    const now = this.nowSeconds();
    if (
      typeof payload.iss !== "string" ||
      !ISSUERS.includes(payload.iss) ||
      payload.aud !== this.audience ||
      typeof payload.exp !== "number" ||
      payload.exp + SKEW_SECONDS < now ||
      typeof payload.iat !== "number" ||
      payload.iat - SKEW_SECONDS > now
    ) {
      return refuse("caller-unauthenticated");
    }

    if (typeof payload.email !== "string" || payload.email_verified !== true) {
      return refuse("caller-not-allowed");
    }
    const caller = payload.email.toLowerCase();
    if (!this.callers.has(caller)) return refuse("caller-not-allowed");
    return { result: "allowed", caller };
  }
}

function decodeJsonPart(part: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
    return typeof value === "object" && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Google's keys, fetched from GOOGLE_CERTS_URL and kept for the response's
 * max-age (an hour when it gives none). An unknown key id fetches again, at
 * most once a minute, since Google rotates its keys.
 */
export class GoogleCertsFetcher implements GoogleSigningKeys {
  private cached: { keys: Map<string, GoogleRsaKey>; expiresAtMs: number; fetchedAtMs: number } | undefined;

  constructor(
    private readonly fetchFn: Fetch,
    private readonly nowMs: () => number = Date.now,
  ) {}

  async key(kid: string): Promise<GoogleRsaKey | undefined> {
    const now = this.nowMs();
    const cached = this.cached;
    const fresh = cached !== undefined && now < cached.expiresAtMs;
    if (fresh && (cached.keys.has(kid) || now - cached.fetchedAtMs < 60_000)) {
      return cached.keys.get(kid);
    }
    return (await this.refresh(now)).get(kid);
  }

  private async refresh(now: number): Promise<Map<string, GoogleRsaKey>> {
    const response = await this.fetchFn(GOOGLE_CERTS_URL, {
      method: "GET",
      signal: AbortSignal.timeout(GOOGLE_TIMEOUT_MS),
    });
    const body = await readJsonObject(response, "Google certs");
    if (!Array.isArray(body.keys)) throw new Error("Google certs: no keys");
    const keys = new Map<string, GoogleRsaKey>();
    for (const entry of body.keys as unknown[]) {
      if (typeof entry !== "object" || entry === null) continue;
      const jwk = entry as Record<string, unknown>;
      if (jwk.kty === "RSA" && typeof jwk.kid === "string" && typeof jwk.n === "string" && typeof jwk.e === "string") {
        keys.set(jwk.kid, { n: jwk.n, e: jwk.e });
      }
    }
    const maxAge = /max-age=(\d+)/.exec(response.headers.get("cache-control") ?? "");
    const lifetimeMs = maxAge === null ? 3_600_000 : Number(maxAge[1]) * 1000;
    this.cached = { keys, expiresAtMs: now + lifetimeMs, fetchedAtMs: now };
    return keys;
  }
}
