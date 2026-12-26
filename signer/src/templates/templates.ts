// One template per listed router (ADR-003 section 7): the configuration names
// each router's template, and this picks the decoder.

import type { Address, Hex } from "viem";
import type { Refusal } from "../refusal.js";
import type { RouterConfig } from "../trade-config.js";
import { readAerodromeRouter, SWAP_SIGNATURE } from "./aerodrome-router.js";
import type { RouterCall, SwapReading } from "./swap-reading.js";
import { EXECUTE_SIGNATURE, readUniversalRouter } from "./universal-router.js";
import { toFunctionSelector } from "viem";

export function readSwap(call: RouterCall, wallet: Address, router: RouterConfig): SwapReading | Refusal {
  switch (router.template) {
    case "universal-router-2.1.2":
      return readUniversalRouter(call, wallet);
    case "aerodrome-router":
      return readAerodromeRouter(call, wallet, router);
  }
}

/** The selectors of the swaps the templates read: a call with one to an unlisted target is a router not listed. */
export const SWAP_SELECTORS: readonly Hex[] = [toFunctionSelector(EXECUTE_SIGNATURE), toFunctionSelector(SWAP_SIGNATURE)];
