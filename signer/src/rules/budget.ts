// The rolling budget for unlisted tokens (ADR-003 section 6): "an unlisted
// token bought with a reserve asset: the amount spent, in dollars, counts
// against the budget for the window".
//
// The rules, as built (README, "The budget"):
//   - a buy is debited once per attempt, when it is first signed (claimed),
//     whether or not it lands; a replacement of it, or the same request
//     again, is not debited again (never-send-twice.ts returns before this);
//   - a debit counts while it is younger than the window, unless it was
//     credited;
//   - a buy that reverted gets its budget back (section 5, 2026-12-15):
//     before a buy is checked, the window's open debits are looked up
//     (lookUpOpenDebits below), and a debit is credited on one proof only,
//     a receipt from the signer's own node, for a transaction the signer
//     signed for that buy, whose status says it reverted;
//   - the debit, and what the lookups found, are written with the buy's nonce
//     claims in one commit: the budget's document is written on the version
//     read, so of two buys that each fit alone but not together, one commits
//     and the other is refused (ledger-conflict), and sent again it meets the
//     first one's debit; and of two buys that both found one credit, one
//     commits, and the other, sent again, finds the credit already applied.

import type { Address, Hex } from "viem";
import type { ChainReceiptReader } from "../chain/receipt-reader.js";
import { BUDGETS, budgetId, decodeBudget, encodeBudget, OPEN, type Debit } from "../ledger/budget-record.js";
import { ATTEMPT_INDEX, attemptIndexId, decodeClaim, decodeIndex, NONCE_CLAIMS, nonceClaimId } from "../ledger/records.js";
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

/** What the debits spent; a credited debit no longer counts. */
export function spent(debits: readonly Debit[]): bigint {
  return debits.reduce((sum, debit) => (debit.outcome.state === "credited" ? sum : sum + debit.microDollars), 0n);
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

/** At most this many open debits are looked up for one request, the newest first. */
export const MAX_DEBITS_LOOKED_UP = 16;
/** At most this many receipts are read for one request, shared across those debits. */
export const MAX_RECEIPT_READS = 32;
/**
 * The lookup's own time limit, for all of it: the ledger reads of the buys'
 * records and one batch of receipt reads (a chain id check, then the reads in
 * parallel), two round trips to the signer's own node. Those take well under
 * a second on a healthy node; 2.5 seconds leaves room for a slow one, while a
 * node that hangs delays a buy by no more than that, instead of the 10
 * seconds of a general node read. Nothing depends on the lookup: when the
 * limit runs out, the reads still pending count as failed reads.
 */
export const LOOKUP_TIME_LIMIT_MS = 2_500;

/**
 * The window's debits as a buy finds them: the budget's document as read,
 * the debits still in the window, and the open ones looked up. Writes
 * nothing; the account view reports this, and a buy writes it with its claim.
 */
export async function budgetAsABuyFinds(
  store: LedgerStore,
  receipts: ChainReceiptReader,
  address: Address,
  chainId: number,
  budget: Budget,
  now: Date,
): Promise<{ document: StoredDocument | undefined; debits: Debit[] }> {
  const { document, debits } = await readBudget(store, address, chainId);
  const current = debitsInWindow(debits, now, budget.windowSeconds);
  return { document, debits: await lookUpOpenDebits(store, receipts, address, chainId, current) };
}

/**
 * Section 5, "A buy that reverted gets its budget back". For each open debit
 * (the newest MAX_DEBITS_LOOKED_UP of them), the hashes of every transaction
 * the signer signed at its buy's nonce for its attempt are read from the
 * ledger, and their receipts from the signer's own node, in one batch of at
 * most MAX_RECEIPT_READS reads shared across the debits (receiptReads):
 *   - a receipt that says success: the debit is closed as landed, for good;
 *   - otherwise, a receipt that says reverted: the debit is credited, with
 *     that hash;
 *   - otherwise (no receipt, a read that fails, a record that cannot be
 *     read, no hash signed, a hash not read, a debit not looked up): it
 *     stays open.
 * Nothing else credits. A nonce is mined once, so of the hashes signed at
 * one nonce at most one has a receipt; should a node report one success and
 * one revert there, the success wins and nothing is credited.
 *
 * All of it runs within LOOKUP_TIME_LIMIT_MS. When the limit runs out, the
 * reads still pending are aborted and the lookup's findings are dropped:
 * every debit is returned as it was read, and nothing that settles later is
 * used (the lookup itself writes nothing). Never throws.
 */
export async function lookUpOpenDebits(
  store: LedgerStore,
  receipts: ChainReceiptReader,
  address: Address,
  chainId: number,
  debits: readonly Debit[],
  timeLimitMs: number = LOOKUP_TIME_LIMIT_MS,
): Promise<Debit[]> {
  const open = debits
    .map((debit, index) => ({ debit, index }))
    .filter(({ debit }) => debit.outcome.state === "open")
    .reverse()
    .slice(0, MAX_DEBITS_LOOKED_UP);
  if (open.length === 0) return [...debits];

  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<"expired">((resolve) => {
    timer = setTimeout(() => {
      controller.abort();
      resolve("expired");
    }, timeLimitMs);
  });
  try {
    const found = await Promise.race([findOutcomes(store, receipts, address, chainId, open, controller.signal), expired]);
    if (found === "expired") return [...debits];
    return debits.map((debit, index) => {
      const outcome = found.get(index);
      return outcome === undefined ? debit : { ...debit, outcome };
    });
  } finally {
    clearTimeout(timer);
  }
}

/** What the reads prove, by the debit's index. Never rejects. */
async function findOutcomes(
  store: LedgerStore,
  receipts: ChainReceiptReader,
  address: Address,
  chainId: number,
  open: readonly { debit: Debit; index: number }[],
  signal: AbortSignal,
): Promise<Map<number, Debit["outcome"]>> {
  const found = new Map<number, Debit["outcome"]>();
  try {
    const hashes = await Promise.all(open.map(({ debit }) => hashesSignedFor(store, address, chainId, debit.attemptId)));
    const reads = receiptReads(
      open.map(({ index }, i) => ({ index, newestFirst: [...(hashes[i] as Hex[])].reverse() })),
      MAX_RECEIPT_READS,
    );
    if (reads.length === 0 || signal.aborted) return found;
    const statuses = await receipts.receiptStatuses(
      chainId,
      reads.map(({ hash }) => hash),
      signal,
    );
    for (const [i, { index, hash }] of reads.entries()) {
      const status = statuses[i];
      if (status === "success") found.set(index, { state: "landed", hash });
      else if (status === "reverted" && found.get(index)?.state !== "landed") found.set(index, { state: "credited", hash });
    }
  } catch {
    found.clear();
  }
  return found;
}

/**
 * The reads, shared across the debits: round robin, one hash per debit per
 * pass, the newest debit first in each pass and each debit's newest hash
 * first, until `limit` reads are taken or every hash is. So one buy bumped
 * many times cannot take every read from the others.
 */
export function receiptReads(
  debits: readonly { index: number; newestFirst: readonly Hex[] }[],
  limit: number,
): { index: number; hash: Hex }[] {
  const reads: { index: number; hash: Hex }[] = [];
  for (let pass = 0; reads.length < limit; pass += 1) {
    let taken = false;
    for (const { index, newestFirst } of debits) {
      const hash = newestFirst[pass];
      if (hash === undefined || reads.length >= limit) continue;
      reads.push({ index, hash });
      taken = true;
    }
    if (!taken) break;
  }
  return reads;
}

/**
 * The hashes signed for a buy: its attempt's one nonce (the attempt index),
 * then the record at that nonce, which must be that attempt's. Empty when
 * either is missing or cannot be read.
 */
async function hashesSignedFor(store: LedgerStore, address: Address, chainId: number, attemptId: string): Promise<Hex[]> {
  try {
    const index = await store.get(ATTEMPT_INDEX, attemptIndexId(address, chainId, attemptId));
    if (index === undefined) return [];
    const document = await store.get(NONCE_CLAIMS, nonceClaimId(address, chainId, decodeIndex(index.data)));
    if (document === undefined) return [];
    const record = decodeClaim(document.data);
    return record.attemptId === attemptId ? [...record.signedHashes] : [];
  } catch {
    return [];
  }
}

/**
 * The write that debits a buy, on the version read, or the refusal. The
 * buy is checked against the window as it finds it (budgetAsABuyFinds), and
 * what the lookups found is written with it. Debits that have left the
 * window are dropped from the document as it is rewritten.
 */
export async function debitWrite(
  store: LedgerStore,
  receipts: ChainReceiptReader,
  address: Address,
  chainId: number,
  attemptId: string,
  debit: BudgetDebit,
  now: Date,
): Promise<DocumentWrite | Refusal> {
  const { document, debits } = await budgetAsABuyFinds(store, receipts, address, chainId, debit.budget, now);
  const left = leftInWindow(debits, debit.budget, now);
  if (debit.microDollars > left) {
    return refuse("budget-exceeded", `This buy is worth ${dollars(debit.microDollars)}; ${dollars(left)} is left in the window.`);
  }
  return {
    collection: BUDGETS,
    id: budgetId(address, chainId),
    data: encodeBudget([...debits, { attemptId, at: now.toISOString(), microDollars: debit.microDollars, outcome: OPEN }]),
    precondition: document === undefined ? { mustNotExist: true } : { version: document.version },
  };
}

/** Micro-dollars as dollars and cents, for the owner's sentence ($12.34, rounded down). */
export function dollars(microDollars: bigint): string {
  const cents = microDollars / 10_000n;
  return `$${cents / 100n}.${(cents % 100n).toString().padStart(2, "0")}`;
}
