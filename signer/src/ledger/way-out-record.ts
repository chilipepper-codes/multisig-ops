// A way out is recorded after it is signed, when the ledger can be reached
// (ADR-003 section 5). The record is for the owner and the audit; no rule
// reads it. If the way out takes a nonce a trade holds, it replaces that trade
// on chain when its fees are higher, and the record says which attempt held
// the nonce.
//
// Each way out is also listed in one document per nonce (ways-out-at/), in
// the same commit as its own record, so that the status reads can show the
// ways out at a nonce without a query (ledger/status.ts). The list is best
// effort like the record: a way out signed while the ledger could not be
// reached is on neither.

import type { Address, Hex } from "viem";
import { WAY_OUT_KINDS, type WayOutKind } from "../policy/policy.js";
import type { SignedTransaction } from "../signing/sign-transaction.js";
import { decodeClaim, MalformedRecord, NONCE_CLAIMS, nonceClaimId, WAYS_OUT, WAYS_OUT_AT } from "./records.js";
import type { DocumentData, DocumentWrite, LedgerStore } from "./store.js";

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

/** One way out as the per-nonce list holds it. */
export interface WayOutAtNonce {
  readonly hash: Hex;
  readonly kind: WayOutKind;
  readonly signedAt: string;
}

/**
 * Throws when the ledger cannot be reached, or when the commit conflicts
 * twice (a concurrent way out at the same nonce, each time); the caller logs
 * and goes on.
 */
export async function recordWayOut(store: LedgerStore, entry: WayOutEntry): Promise<void> {
  // A conflict means another way out was listed at this nonce in between:
  // read again and retry once, then give up as an unreachable ledger would.
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const writes = await wayOutWrites(store, entry);
    if (writes.length === 0) return; // already recorded and listed (the same signature again)
    const result = await store.commit(writes);
    if (result.status === "committed") return;
  }
  throw new Error("not recorded: the ledger changed at this nonce twice");
}

/** The record by hash and the nonce's list, each written only if it is not already there. */
async function wayOutWrites(store: LedgerStore, entry: WayOutEntry): Promise<DocumentWrite[]> {
  const atNonceId = nonceClaimId(entry.address, entry.chainId, entry.nonce);
  const hashId = entry.signed.hash.slice(2);
  const [held, atNonce, recorded] = await Promise.all([
    store.get(NONCE_CLAIMS, atNonceId),
    store.get(WAYS_OUT_AT, atNonceId),
    store.get(WAYS_OUT, hashId),
  ]);
  const nonceHeldByAttempt = held === undefined ? null : decodeClaim(held.data).attemptId;
  const writes: DocumentWrite[] = [];
  // One record per signed transaction, keyed by its hash.
  if (recorded === undefined) {
    writes.push({
      collection: WAYS_OUT,
      id: hashId,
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
    });
  }
  const listed = atNonce === undefined ? [] : decodeWaysOutAt(atNonce.data);
  if (!listed.some((wayOut) => wayOut.hash.toLowerCase() === entry.signed.hash.toLowerCase())) {
    writes.push({
      collection: WAYS_OUT_AT,
      id: atNonceId,
      data: encodeWaysOutAt([...listed, { hash: entry.signed.hash, kind: entry.kind, signedAt: entry.signedAt }]),
      precondition: atNonce === undefined ? { mustNotExist: true } : { version: atNonce.version },
    });
  }
  return writes;
}

export function encodeWaysOutAt(list: readonly WayOutAtNonce[]): DocumentData {
  return { waysOut: JSON.stringify(list) };
}

/** The per-nonce list, read strictly: a list of {hash, kind, signedAt} with known kinds. */
export function decodeWaysOutAt(data: DocumentData): WayOutAtNonce[] {
  const field = data.waysOut;
  if (typeof field !== "string") throw new MalformedRecord("waysOut is missing");
  let parsed: unknown;
  try {
    parsed = JSON.parse(field);
  } catch {
    throw new MalformedRecord("waysOut is not JSON");
  }
  if (!Array.isArray(parsed)) throw new MalformedRecord("waysOut is not a list");
  return parsed.map((item: unknown) => {
    if (typeof item !== "object" || item === null || Array.isArray(item)) throw new MalformedRecord("a way out is not an object");
    const { hash, kind, signedAt, ...rest } = item as Record<string, unknown>;
    if (
      Object.keys(rest).length > 0 ||
      typeof hash !== "string" ||
      !/^0x[0-9a-fA-F]{64}$/.test(hash) ||
      typeof kind !== "string" ||
      !(WAY_OUT_KINDS as readonly string[]).includes(kind) ||
      typeof signedAt !== "string"
    ) {
      throw new MalformedRecord("a way out at this nonce is not {hash, kind, signedAt}");
    }
    return { hash: hash as Hex, kind: kind as WayOutKind, signedAt };
  });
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
