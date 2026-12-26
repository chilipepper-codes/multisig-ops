// The one `fetch` signature the Google clients take, so that tests can inject
// a fake and nothing in a test reaches the network.

export type Fetch = (url: string, init: RequestInit) => Promise<Response>;

/** Every call to a Google API gives up after this long. */
export const GOOGLE_TIMEOUT_MS = 10_000;

/** Reads a JSON object body, or throws with the status and Google's error status name. */
export async function readJsonObject(response: Response, what: string): Promise<Record<string, unknown>> {
  const text = await response.text();
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    throw new GoogleApiError(what, response.status, undefined, "response is not JSON");
  }
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    throw new GoogleApiError(what, response.status, undefined, "response is not a JSON object");
  }
  const record = body as Record<string, unknown>;
  if (!response.ok) {
    throw new GoogleApiError(what, response.status, errorStatus(record), "request failed");
  }
  return record;
}

/** Google's error body is { "error": { "code", "message", "status" } }. */
function errorStatus(body: Record<string, unknown>): string | undefined {
  const error = body.error;
  if (typeof error === "object" && error !== null) {
    const status = (error as Record<string, unknown>).status;
    if (typeof status === "string") return status;
  }
  return undefined;
}

export class GoogleApiError extends Error {
  constructor(
    readonly what: string,
    readonly httpStatus: number,
    readonly googleStatus: string | undefined,
    detail: string,
  ) {
    super(`${what}: ${detail} (HTTP ${httpStatus}${googleStatus === undefined ? "" : `, ${googleStatus}`})`);
  }
}
