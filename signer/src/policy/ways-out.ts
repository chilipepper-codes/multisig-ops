// The ways out of the trading wallet (ADR-003 section 6, first table; ADR-002
// D26). Always signed: they depend only on the caller check, the configuration
// loaded at start, and the key.
//
// | Intent                                | Recognised by                                         |
// |---------------------------------------|-------------------------------------------------------|
// | Native coin to a destination          | empty calldata, target on the destination list        |
// | Any token to a destination            | transfer(to, amount), `to` on the list, no value      |
// | An approval set back to zero          | approve(spender, 0), no value                         |
// | Cancelling a stuck transaction        | target is the wallet itself, no value, empty calldata |
//
// The calldata is read strictly: the selector, then exactly two 32-byte words
// in their canonical encoding (an address word's upper twelve bytes zero), and
// nothing after. Anything else is not a way out, and goes to the trade rules.

import type { Address } from "viem";
import type { AccountConfig, ChainConfig } from "../config.js";
import type { Intent } from "../intent.js";
import type { WayOutKind } from "./policy.js";

/** transfer(address,uint256) */
const TRANSFER_SELECTOR = "a9059cbb";
/** approve(address,uint256) */
const APPROVE_SELECTOR = "095ea7b3";

const WORD = 64; // hex characters in 32 bytes
const SELECTOR_AND_TWO_WORDS = 8 + 2 * WORD;
const ZERO_WORD = "0".repeat(WORD);

export function recogniseWayOut(intent: Intent, account: AccountConfig, chain: ChainConfig): WayOutKind | undefined {
  const calldata = intent.data.slice(2).toLowerCase();

  if (calldata.length === 0) {
    if (sameAddress(intent.to, account.address)) {
      return intent.value === 0n ? "cancel" : undefined;
    }
    return isDestination(intent.to, chain) ? "native-transfer" : undefined;
  }

  if (intent.value !== 0n || calldata.length !== SELECTOR_AND_TWO_WORDS) return undefined;
  const selector = calldata.slice(0, 8);
  const firstWord = calldata.slice(8, 8 + WORD);
  const secondWord = calldata.slice(8 + WORD);
  const firstAddress = addressFromWord(firstWord);
  if (firstAddress === undefined) return undefined;

  if (selector === TRANSFER_SELECTOR) {
    return isDestination(firstAddress, chain) ? "token-transfer" : undefined;
  }
  if (selector === APPROVE_SELECTOR) {
    // SEAM, pending the owner (2026-12-10): which spenders an approval reset is
    // signed for. Today any spender, as section 6's table reads; a proposal
    // (listed routers, Permit2 and a revoke-only list) is with the owner.
    // Nothing is built for it yet: a decision lands here, on `firstAddress`.
    return secondWord === ZERO_WORD ? "approval-to-zero" : undefined;
  }
  return undefined;
}

function addressFromWord(word: string): Address | undefined {
  return word.startsWith("0".repeat(24)) ? `0x${word.slice(24)}` : undefined;
}

function isDestination(candidate: Address, chain: ChainConfig): boolean {
  return chain.destinations.some((destination) => sameAddress(destination, candidate));
}

function sameAddress(a: Address, b: Address): boolean {
  return a.toLowerCase() === b.toLowerCase();
}
