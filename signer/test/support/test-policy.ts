// A policy for tests: the real ways out, and every trade allowed (or refused
// with a given rule), so that the never-send-twice rules can be exercised
// before the trading policy exists.

import type { AccountPolicy } from "../../src/policy/policy.js";
import { recogniseWayOut } from "../../src/policy/ways-out.js";
import type { Refusal } from "../../src/refusal.js";
import { NOW_SECONDS } from "./intents.js";

/** The swap deadline the test policy reports: ten minutes after the harness's clock. */
export const TEST_SWAP_DEADLINE = NOW_SECONDS + 600n;

export function testPolicy(refusal?: Refusal): AccountPolicy {
  return {
    recogniseWayOut,
    checkHeldApproval: () => undefined,
    classifyTrades: () => Promise.resolve(refusal ?? { result: "allowed", swapDeadline: TEST_SWAP_DEADLINE }),
  };
}

/** A policy whose trade rules cannot run at all: every call throws. */
export const brokenTradePolicy: AccountPolicy = {
  recogniseWayOut,
  checkHeldApproval: () => undefined,
  classifyTrades: () => Promise.reject(new Error("the trade rules cannot run")),
};
