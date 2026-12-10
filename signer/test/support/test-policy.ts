// A policy for tests: the real ways out, and every trade allowed (or refused
// with a given rule), so that the never-send-twice rules can be exercised
// before the trading policy exists.

import type { AccountPolicy } from "../../src/policy/policy.js";
import { recogniseWayOut } from "../../src/policy/ways-out.js";
import type { Refusal } from "../../src/refusal.js";

export function testPolicy(refusal?: Refusal): AccountPolicy {
  return {
    recogniseWayOut,
    classifyTrades: () => Promise.resolve(refusal ?? { result: "allowed" }),
  };
}

/** A policy whose trade rules cannot run at all: every call throws. */
export const brokenTradePolicy: AccountPolicy = {
  recogniseWayOut,
  classifyTrades: () => Promise.reject(new Error("the trade rules cannot run")),
};
