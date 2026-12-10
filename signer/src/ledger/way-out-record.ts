// A way out is recorded after it is signed, when the ledger can be reached
// (ADR-003 section 5). The record is for the owner and the audit; no rule
// reads it. If the way out takes a nonce a trade holds, it replaces that trade
// on chain when its fees are higher, and the record says which attempt held
// the nonce.

import type { Address } from "viem";
import type { WayOutKind } from "../policy/policy.js";
import type { SignedTransaction } from "../signing/sign-transaction.js";
import { decodeClaim, NONCE_CLAIMS, nonceClaimId, WAYS_OUT } from "./records.js";
import type { LedgerStore } from "./store.js";

/**
 * How long the answer to a way out waits for its record: 2 seconds for the
 * whole recording (a read and a commit), not the client's 10 seconds per
 * call. A way out matters most while Firestore is down or hanging, and the
 * signed transaction must not be held back by the record of it. The
 * recording is not moved after the response either: on Cloud Run the CPU
 * may be throttled once the response is sent, so it might never finish.
 */
export const WAY_OUT_RECORD_BUDGET_MS = 2_000;

export interface WayOutEntry {
  readonly address: Address;
  readonly chainId: number;
  readonly nonce: number;
  readonly kind: WayOutKind;
  readonly signed: SignedTransaction;
  readonly signedAt: string;
}

/** Throws when the ledger cannot be reached; the caller logs and goes on. */
export async function recordWayOut(store: LedgerStore, entry: WayOutEntry): Promise<void> {
  const held = await store.get(NONCE_CLAIMS, nonceClaimId(entry.address, entry.chainId, entry.nonce));
  const nonceHeldByAttempt = held === undefined ? null : decodeClaim(held.data).attemptId;
  // One record per signed transaction, keyed by its hash.
  await store.commit([
    {
      collection: WAYS_OUT,
      id: entry.signed.hash.slice(2),
      data: {
        account: entry.address.toLowerCase(),
        chainId: String(entry.chainId),
        nonce: String(entry.nonce),
        kind: entry.kind,
        signedRaw: entry.signed.raw,
        signedHash: entry.signed.hash,
        signedAt: entry.signedAt,
        nonceHeldByAttempt,
      },
      precondition: { mustNotExist: true },
    },
  ]);
}

/**
 * recordWayOut, given at most `budgetMs`. Throws when the ledger cannot be
 * reached or the budget runs out; a recording still in flight then goes on
 * on its own, and its outcome is ignored.
 */
export async function recordWayOutWithin(store: LedgerStore, entry: WayOutEntry, budgetMs: number): Promise<void> {
  const recording = recordWayOut(store, entry);
  recording.catch(() => undefined); // a late failure is not an unhandled rejection
  let timer: NodeJS.Timeout | undefined;
  const budget = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`not recorded within ${budgetMs} ms`));
    }, budgetMs);
  });
  try {
    await Promise.race([recording, budget]);
  } finally {
    clearTimeout(timer);
  }
}
