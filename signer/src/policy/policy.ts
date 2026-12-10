// The seam an account's policy plugs into (ADR-003 section 6).
//
// The signer classifies an intent from its target, calldata and value alone.
// A way out is recognised first, and recognising one reads nothing but the
// intent and the configuration loaded at start: no price, no list beyond the
// destinations, no budget, no chain state and no ledger. That is why
// recogniseWayOut is synchronous and is handed nothing it could read from.
//
// Everything that is not a way out is a trade, which the policy allows or
// refuses with a rule's name and a sentence for the owner. The trading
// wallet's trade rules (approvals, router templates, the quote, the budget)
// are the next slice; this release refuses every trade (trading-wallet.ts).

import type { AccountConfig, ChainConfig } from "../config.js";
import type { Intent } from "../intent.js";
import type { Refusal } from "../refusal.js";

export type WayOutKind = "native-transfer" | "token-transfer" | "approval-to-zero" | "cancel";

export interface TradesAllowed {
  readonly result: "allowed";
}

export interface AccountPolicy {
  /** Section 6's first table, or undefined when the intent is not a way out. */
  recogniseWayOut(intent: Intent, account: AccountConfig, chain: ChainConfig): WayOutKind | undefined;

  /**
   * One trade, or a bundle (an approval with the swap it serves), none of
   * them a way out. A check that cannot run refuses the trade, never throws
   * past it.
   */
  classifyTrades(intents: readonly Intent[], account: AccountConfig, chain: ChainConfig): Promise<TradesAllowed | Refusal>;
}
