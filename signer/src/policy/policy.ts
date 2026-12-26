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
// are in trading-wallet.ts.

import type { AccountConfig, ChainConfig } from "../config.js";
import type { Intent } from "../intent.js";
import type { Refusal } from "../refusal.js";
import type { BudgetDebit } from "../rules/budget.js";

export const WAY_OUT_KINDS = ["native-transfer", "token-transfer", "approval-to-zero", "cancel"] as const;
export type WayOutKind = (typeof WAY_OUT_KINDS)[number];

export interface TradesAllowed {
  readonly result: "allowed";
  /**
   * The swap's deadline, in seconds, as its template read it. The ledger
   * writes it on the bundle's approvals' records: an approval is replaced on
   * its own only while its swap can still execute (rules/never-send-twice.ts).
   */
  readonly swapDeadline: bigint;
  /** A buy of an unlisted token: what it charges to the budget, debited with the claim. */
  readonly budgetDebit?: BudgetDebit;
}

export interface AccountPolicy {
  /**
   * Section 6's first table, or undefined when the intent is not a way out.
   * A refusal when it has a way out's shape that the table refuses (an
   * approval reset for a spender the signer does not know): it is decided
   * from the configuration alone, and never goes on to the trade rules.
   */
  recogniseWayOut(intent: Intent, account: AccountConfig, chain: ChainConfig): WayOutKind | Refusal | undefined;

  /**
   * An approval the ledger holds for an attempt, asked for again on its own
   * (the same intent, or with higher fees): undefined when its spender is
   * still one this configuration approves, a refusal when it has been taken
   * off the list since the approval was validated with its swap. Like a way
   * out's recognition it reads the intent and the configuration only.
   */
  checkHeldApproval(intent: Intent, chain: ChainConfig): Refusal | undefined;

  /**
   * One trade, or a bundle (an approval with the swap it serves), none of
   * them a way out. A check that cannot run refuses the trade, never throws
   * past it.
   */
  classifyTrades(intents: readonly Intent[], account: AccountConfig, chain: ChainConfig): Promise<TradesAllowed | Refusal>;
}
