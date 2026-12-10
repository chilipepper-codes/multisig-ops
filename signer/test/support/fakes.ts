// Small fakes for the chain's nonce read and the caller check.

import type { CallerAllowed, CallerCheck } from "../../src/auth/caller-check.js";
import type { ChainNonceReader } from "../../src/chain/nonce-reader.js";
import { refuse, type Refusal } from "../../src/refusal.js";

export class FakeChain implements ChainNonceReader {
  reads = 0;
  /** The account's transaction count, or "fails" when the read cannot be made. */
  count: bigint | "fails" = 0n;

  transactionCount(): Promise<bigint> {
    this.reads += 1;
    return this.count === "fails" ? Promise.reject(new Error("fake chain: unreachable")) : Promise.resolve(this.count);
  }
}

export const ENGINE = "engine@test-project.iam.gserviceaccount.com";

/** Allows "Bearer engine", refuses anything else as Cloud Run and the check would. */
export const fakeCallers: CallerCheck = {
  check(authorization: string | undefined): Promise<CallerAllowed | Refusal> {
    if (authorization === "Bearer engine") return Promise.resolve({ result: "allowed", caller: ENGINE });
    if (authorization === "Bearer stranger") return Promise.resolve(refuse("caller-not-allowed"));
    return Promise.resolve(refuse("caller-unauthenticated"));
  },
};
