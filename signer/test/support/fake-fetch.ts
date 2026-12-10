// A fetch that answers from a script and records what it was asked, so that
// a REST client's requests can be compared with the documented shapes.

import type { Fetch } from "../../src/google/http.js";

export interface RecordedRequest {
  readonly url: string;
  readonly method: string;
  readonly headers: Record<string, string>;
  readonly body: unknown;
}

export type Answer = Response | Error | ((request: RecordedRequest) => Response);

export class FakeFetch {
  readonly requests: RecordedRequest[] = [];
  private readonly answers: Answer[] = [];

  answer(...answers: Answer[]): this {
    this.answers.push(...answers);
    return this;
  }

  readonly fetch: Fetch = (url, init) => {
    const request: RecordedRequest = {
      url,
      method: init.method ?? "GET",
      headers: { ...(init.headers as Record<string, string> | undefined) },
      body: typeof init.body === "string" ? (JSON.parse(init.body) as unknown) : undefined,
    };
    this.requests.push(request);
    const answer = this.answers.shift();
    if (answer === undefined) return Promise.reject(new Error(`unexpected request to ${url}`));
    if (answer instanceof Error) return Promise.reject(answer);
    return Promise.resolve(typeof answer === "function" ? answer(request) : answer);
  };
}

export function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...headers } });
}

/** Google's error body: { "error": { "code", "message", "status" } }. */
export function googleError(code: number, status: string): Response {
  return json(code, { error: { code, message: `${status} (fixture)`, status } });
}

export const staticToken = { token: () => Promise.resolve("ya29.test-token") };
