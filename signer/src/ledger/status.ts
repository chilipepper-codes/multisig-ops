// An attempt's status, read from the ledger alone (ADR-003 section 5): what
// is held at its nonce, the latest signed transaction, every hash signed
// there for it, and the ways out recorded at that nonce. It reads no key, no
// chain, no policy and no quote, and writes nothing, so the engine can ask
// after a lost response without asking for a signature.
//
// Completeness. `signedHashes` holds every trade signature that left the
// signer: a signature is stored on its record before it is returned (a
// signature whose storing failed is not returned, and the same request then
// completes the record). `waysOut` is best effort: a way out is recorded after
// it is signed, only when the ledger can be reached within its budget, so a
// way out signed while the ledger could not be reached is not listed. A list
// that cannot be read does not fail the read either: the record, which is the
// complete part, is answered with no ways out and `waysOutUnreadable`. A
// record or an index entry that cannot be read still fails it.

import type { Address, Hex } from "viem";
import type { ApprovalFor, NonceClaim } from "./records.js";
import { ATTEMPT_INDEX, attemptIndexId, decodeClaim, decodeIndex, MalformedRecord, NONCE_CLAIMS, nonceClaimId, WAYS_OUT_AT } from "./records.js";
import type { LedgerStore } from "./store.js";
import { decodeWaysOutAt, type WayOutAtNonce } from "./way-out-record.js";

export interface NonceStatus {
  readonly nonce: number;
  readonly record: NonceClaim;
  readonly waysOut: readonly WayOutAtNonce[];
  /** The per-nonce list of ways out exists and could not be read; `waysOut` is then empty. */
  readonly waysOutUnreadable: boolean;
}

/** What is held at a nonce, or undefined when nothing is. Throws LedgerUnavailable, or MalformedRecord for the record. */
export async function readNonceStatus(
  store: LedgerStore,
  address: Address,
  chainId: number,
  nonce: number,
): Promise<NonceStatus | undefined> {
  const id = nonceClaimId(address, chainId, nonce);
  const [held, atNonce] = await Promise.all([store.get(NONCE_CLAIMS, id), store.get(WAYS_OUT_AT, id)]);
  if (held === undefined) return undefined;
  const record = decodeClaim(held.data);
  if (atNonce === undefined) return { nonce, record, waysOut: [], waysOutUnreadable: false };
  try {
    return { nonce, record, waysOut: decodeWaysOutAt(atNonce.data), waysOutUnreadable: false };
  } catch (error) {
    if (!(error instanceof MalformedRecord)) throw error;
    return { nonce, record, waysOut: [], waysOutUnreadable: true };
  }
}

/**
 * The nonce an attempt was claimed at (its index entry, never moved), and
 * what is held there; undefined when the attempt was never claimed. An index
 * entry whose record is missing or holds another attempt is malformed.
 */
export async function readAttemptStatus(
  store: LedgerStore,
  address: Address,
  chainId: number,
  attemptId: string,
): Promise<NonceStatus | undefined> {
  const index = await store.get(ATTEMPT_INDEX, attemptIndexId(address, chainId, attemptId));
  if (index === undefined) return undefined;
  const nonce = decodeIndex(index.data);
  const status = await readNonceStatus(store, address, chainId, nonce);
  if (status?.record.attemptId !== attemptId) {
    throw new MalformedRecord(`The index puts attempt ${attemptId} at nonce ${nonce}, which does not hold it.`);
  }
  return status;
}

/** The answer of the status endpoints: amounts as decimal strings, as elsewhere in the surface. */
export interface StatusView {
  readonly account: string;
  readonly chainId: number;
  readonly nonce: number;
  readonly attemptId: string;
  readonly kind: "approval" | "swap";
  /** On an approval only: the swap it was signed for. */
  readonly forSwap?: { readonly nonce: number; readonly deadline: string };
  readonly to: Address;
  readonly data: Hex;
  readonly value: string;
  readonly gas: string;
  readonly maxFeePerGas: string;
  readonly maxPriorityFeePerGas: string;
  readonly claimedAt: string;
  /** The latest signed transaction; null while claimed and not yet signed. */
  readonly signed: { readonly hash: Hex; readonly raw: Hex } | null;
  /** Every transaction signed at this nonce for this attempt, oldest first: complete. */
  readonly signedHashes: readonly Hex[];
  /** The ways out recorded at this nonce: best effort, so possibly incomplete. */
  readonly waysOut: readonly WayOutAtNonce[];
  /** Always true: a way out signed while the ledger could not be reached is not listed. */
  readonly waysOutMayBeIncomplete: true;
  /** True when the list of ways out at this nonce exists and could not be read: `waysOut` is then empty, the rest stands. */
  readonly waysOutUnreadable: boolean;
}

export function statusView(accountId: string, chainId: number, status: NonceStatus): StatusView {
  const { record } = status;
  return {
    account: accountId,
    chainId,
    nonce: status.nonce,
    attemptId: record.attemptId,
    kind: record.approvalFor === undefined ? "swap" : "approval",
    ...(record.approvalFor === undefined ? {} : { forSwap: forSwap(record.approvalFor) }),
    to: record.to,
    data: record.data,
    value: record.value.toString(),
    gas: record.gas.toString(),
    maxFeePerGas: record.maxFeePerGas.toString(),
    maxPriorityFeePerGas: record.maxPriorityFeePerGas.toString(),
    claimedAt: record.claimedAt,
    signed: record.signed === undefined ? null : { hash: record.signed.hash, raw: record.signed.raw },
    signedHashes: record.signedHashes,
    waysOut: status.waysOut,
    waysOutMayBeIncomplete: true,
    waysOutUnreadable: status.waysOutUnreadable,
  };
}

function forSwap(approvalFor: ApprovalFor): { nonce: number; deadline: string } {
  return { nonce: approvalFor.swapNonce, deadline: approvalFor.swapDeadline.toString() };
}
