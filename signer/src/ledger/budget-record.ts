// The budget for unlisted tokens, as the ledger holds it (ADR-003 section 6;
// README, "The budget").
//
//   budgets/{address}-{chain}
//       one per (account, chain): the debits still inside the rolling window,
//       each the buy's attempt id, when it was first signed, the dollars it
//       spent, in micro-dollars, and what is known of its outcome (section 5,
//       2026-12-15):
//         - open: neither known to have landed nor credited; looked up
//           before the next buy is checked;
//         - landed: a receipt for one of its transactions said success; closed
//           for good, never looked up again, and it counts;
//         - credited: a receipt for one of its transactions said reverted; it
//           stays, with the hash that proved it, and no longer counts.
//       Written in the same commit as a buy's nonce claims, on the version read
//       (or "must not exist"), so that two buys cannot both pass a budget that
//       fits one, nor both spend one credit.
//
// A debit written before 2026-12-15 has no outcome: it is read as open.

import type { Address, Hex } from "viem";
import { MalformedRecord } from "./records.js";
import type { DocumentData } from "./store.js";

export const BUDGETS = "budgets";

export type DebitOutcome =
  | { readonly state: "open" }
  | { readonly state: "landed"; readonly hash: Hex }
  | { readonly state: "credited"; readonly hash: Hex };

export interface Debit {
  readonly attemptId: string;
  /** ISO time the buy was first claimed. */
  readonly at: string;
  readonly microDollars: bigint;
  readonly outcome: DebitOutcome;
}

export const OPEN: DebitOutcome = { state: "open" };

export function budgetId(address: Address, chainId: number): string {
  return `${address.toLowerCase()}-${chainId}`;
}

export function encodeBudget(debits: readonly Debit[]): DocumentData {
  return {
    debits: JSON.stringify(
      debits.map((d) => ({
        attemptId: d.attemptId,
        at: d.at,
        microDollars: d.microDollars.toString(),
        outcome: d.outcome.state,
        ...(d.outcome.state === "open" ? {} : { hash: d.outcome.hash }),
      })),
    ),
  };
}

export function decodeBudget(data: DocumentData): Debit[] {
  const text = data.debits;
  if (typeof text !== "string") throw new MalformedRecord("budget debits are missing");
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new MalformedRecord("budget debits are not JSON");
  }
  if (!Array.isArray(parsed)) throw new MalformedRecord("budget debits are not a list");
  return parsed.map((entry: unknown) => {
    const d = (typeof entry === "object" && entry !== null ? entry : {}) as Record<string, unknown>;
    const { attemptId, at, microDollars } = d;
    if (
      typeof attemptId !== "string" ||
      typeof at !== "string" ||
      Number.isNaN(Date.parse(at)) ||
      typeof microDollars !== "string" ||
      !/^(?:0|[1-9][0-9]*)$/.test(microDollars)
    ) {
      throw new MalformedRecord("a budget debit is malformed");
    }
    return { attemptId, at, microDollars: BigInt(microDollars), outcome: decodeOutcome(d) };
  });
}

function decodeOutcome(d: Record<string, unknown>): DebitOutcome {
  const { outcome, hash } = d;
  // Written before the outcome existed.
  if (outcome === undefined && hash === undefined) return OPEN;
  if (outcome === "open" && hash === undefined) return OPEN;
  if ((outcome === "landed" || outcome === "credited") && typeof hash === "string" && /^0x[0-9a-fA-F]{64}$/.test(hash)) {
    return { state: outcome, hash: hash as Hex };
  }
  throw new MalformedRecord("a budget debit's outcome is malformed");
}
