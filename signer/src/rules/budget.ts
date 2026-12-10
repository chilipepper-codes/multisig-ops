// The rolling budget for unlisted tokens (ADR-003 section 6): "an unlisted
// token bought with a reserve asset: the amount spent, in dollars, counts
// against the budget for the window".
//
// The rules, as built (README, "The budget"):
//   - a buy is debited once per attempt, when it is first signed (claimed),
//     whether or not it lands; a replacement of it, or the same request
//     again, is not debited again (never-send-twice.ts returns before this);
//   - a debit counts while it is younger than the window;
//   - the debit and the buy's nonce claims are one commit: the budget's
//     document is written on the version read, so of two buys that each fit
//     alone but not together, one commits and the other is refused
//     (ledger-conflict), and sent again it meets the first one's debit.

import type { Address } from "viem";
import { BUDGETS, budgetId, decodeBudget, encodeBudget, type Debit } from "../ledger/budget-record.js";
import type { DocumentWrite, LedgerStore, StoredDocument } from "../ledger/store.js";
import { refuse, type Refusal } from "../refusal.js";
import type { Budget } from "../trade-config.js";
import { MICRO_DOLLARS_PER_DOLLAR } from "../quote/dollars.js";

/** What a buy asks of the budget: its value, and the budget it counts against. */
export interface BudgetDebit {
  readonly microDollars: bigint;
  readonly budget: Budget;
}

/** The debits still inside the window at `now`. */
export function debitsInWindow(debits: readonly Debit[], now: Date, windowSeconds: number): Debit[] {
  const start = now.getTime() - windowSeconds * 1000;
  return debits.filter((debit) => Date.parse(debit.at) > start);
}

export function spent(debits: readonly Debit[]): bigint {
  return debits.reduce((sum, debit) => sum + debit.microDollars, 0n);
}

/** Reads the budget's document, as it stands; undefined when no buy was ever debited. */
export async function readBudget(
  store: LedgerStore,
  address: Address,
  chainId: number,
): Promise<{ document: StoredDocument | undefined; debits: Debit[] }> {
  const document = await store.get(BUDGETS, budgetId(address, chainId));
  return { document, debits: document === undefined ? [] : decodeBudget(document.data) };
}

/** Micro-dollars left in the window at `now`. */
export function leftInWindow(debits: readonly Debit[], budget: Budget, now: Date): bigint {
  const left = budget.dollars * MICRO_DOLLARS_PER_DOLLAR - spent(debitsInWindow(debits, now, budget.windowSeconds));
  return left > 0n ? left : 0n;
}

/**
 * The write that debits a buy, on the version read, or the refusal. Debits
 * that have left the window are dropped from the document as it is rewritten.
 */
export async function debitWrite(
  store: LedgerStore,
  address: Address,
  chainId: number,
  attemptId: string,
  debit: BudgetDebit,
  now: Date,
): Promise<DocumentWrite | Refusal> {
  const { document, debits } = await readBudget(store, address, chainId);
  const current = debitsInWindow(debits, now, debit.budget.windowSeconds);
  const left = leftInWindow(current, debit.budget, now);
  if (debit.microDollars > left) {
    return refuse("budget-exceeded", `This buy is worth ${dollars(debit.microDollars)}; ${dollars(left)} is left in the window.`);
  }
  return {
    collection: BUDGETS,
    id: budgetId(address, chainId),
    data: encodeBudget([...current, { attemptId, at: now.toISOString(), microDollars: debit.microDollars }]),
    precondition: document === undefined ? { mustNotExist: true } : { version: document.version },
  };
}

/** Micro-dollars as dollars and cents, for the owner's sentence ($12.34, rounded down). */
export function dollars(microDollars: bigint): string {
  const cents = microDollars / 10_000n;
  return `$${cents / 100n}.${(cents % 100n).toString().padStart(2, "0")}`;
}
