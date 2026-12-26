// The access token for Google's APIs comes from the metadata server of the
// Cloud Run instance, as the service's own service account (ADR-003 section 1).
//
// FROM THE DOCUMENTATION, NOT YET FROM A LIVE CALL: the endpoint, the
// `Metadata-Flavor: Google` header and the response
// { "access_token", "expires_in", "token_type": "Bearer" }.

import { GOOGLE_TIMEOUT_MS, readJsonObject, type Fetch } from "./http.js";

export interface AccessTokenSource {
  token(): Promise<string>;
}

const METADATA_TOKEN_URL =
  "http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token";

/** A token is used until a minute before it expires, then fetched again. */
const EARLY_REFRESH_MS = 60_000;

export class MetadataServerToken implements AccessTokenSource {
  private cached: { value: string; expiresAtMs: number } | undefined;

  constructor(
    private readonly fetchFn: Fetch,
    private readonly nowMs: () => number = Date.now,
  ) {}

  async token(): Promise<string> {
    const now = this.nowMs();
    if (this.cached !== undefined && now < this.cached.expiresAtMs - EARLY_REFRESH_MS) {
      return this.cached.value;
    }
    const response = await this.fetchFn(METADATA_TOKEN_URL, {
      method: "GET",
      headers: { "Metadata-Flavor": "Google" },
      signal: AbortSignal.timeout(GOOGLE_TIMEOUT_MS),
    });
    const body = await readJsonObject(response, "metadata server token");
    const value = body.access_token;
    const expiresIn = body.expires_in;
    if (typeof value !== "string" || value.length === 0 || typeof expiresIn !== "number" || body.token_type !== "Bearer") {
      throw new Error("metadata server token: unexpected response shape");
    }
    this.cached = { value, expiresAtMs: now + expiresIn * 1000 };
    return value;
  }
}
