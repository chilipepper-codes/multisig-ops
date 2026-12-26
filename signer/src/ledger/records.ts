// What the ledger holds, and where (ADR-003 section 5).
//
//   nonce-claims/{address}-{chain}-{nonce}
//       one per (account, chain, nonce): the trade claimed or signed there,
//       its attempt id, the intent's hash and fields, the signed
//       transaction once there is one, and the hash of every transaction
//       signed at that nonce for the attempt, fee bumps included
//       (2026-12-15: a reverted buy's credit looks them all up). A record
//       written before that holds only the latest signed transaction; it is
//       read as if that one's hash were the only one. An approval's record
//       also names the swap it was validated with (its nonce and deadline),
//       written when the bundle is first claimed: that is what lets the
//       approval be replaced on its own later (rules/never-send-twice.ts).
//       A record written before that field existed has none, and is never
//       replaced as an approval.
//   attempt-index/{address}-{chain}-{keccak(attempt id)}
//       the one nonce an attempt was claimed at; created once, in the
//       claim's commit, and never moved: an attempt is signed at one nonce.
//   content-index/{address}-{chain}-{keccak(target, value, calldata)}
//       the nonce a transaction's content was last claimed at; written in
//       the claim's commit, moved only once the chain has consumed that
//       nonce (README, "Choices").
//   ways-out/{transaction hash}
//       a way out, recorded after it is signed, when the ledger can be reached.
//   ways-out-at/{address}-{chain}-{nonce}
//       the ways out recorded at that nonce (hash, kind, time signed), written
//       in the same commit as each way out's own record, for the status reads
//       (ledger/status.ts). Best effort, as the record of a way out is.

import { getAddress, keccak256, stringToHex, type Address, type Hex } from "viem";
import { intentHash, transactionContentHash, type Intent } from "../intent.js";
import type { SignedTransaction } from "../signing/sign-transaction.js";
import type { DocumentData } from "./store.js";

export const NONCE_CLAIMS = "nonce-claims";
export const ATTEMPT_INDEX = "attempt-index";
export const CONTENT_INDEX = "content-index";
export const WAYS_OUT = "ways-out";
export const WAYS_OUT_AT = "ways-out-at";

/**
 * On an approval's record: the swap the policy matched it with, byte for
 * byte, when the bundle was first claimed. The swap's own record has none.
 */
export interface ApprovalFor {
  readonly swapNonce: number;
  /** The swap's deadline, in seconds; after it the swap can no longer execute. */
  readonly swapDeadline: bigint;
}

export interface NonceClaim {
  readonly attemptId: string;
  readonly intentHash: Hex;
  readonly contentHash: Hex;
  readonly to: Address;
  readonly data: Hex;
  readonly value: bigint;
  readonly gas: bigint;
  readonly maxFeePerGas: bigint;
  readonly maxPriorityFeePerGas: bigint;
  readonly claimedAt: string;
  /** Absent while claimed and not yet signed (a crash in between leaves this). */
  readonly signed: SignedTransaction | undefined;
  /**
   * Every transaction signed at this nonce for this attempt, oldest first:
   * the first signature and each replacement. Holds `signed`'s hash when
   * there is one. Never shortened.
   */
  readonly signedHashes: readonly Hex[];
  /** Present on an approval's record only (ApprovalFor); absent on a swap's and on records written before it existed. */
  readonly approvalFor: ApprovalFor | undefined;
}

export class MalformedRecord extends Error {}

export function nonceClaimId(address: Address, chainId: number, nonce: number): string {
  return `${address.toLowerCase()}-${chainId}-${nonce}`;
}

export function attemptIndexId(address: Address, chainId: number, attemptId: string): string {
  return `${address.toLowerCase()}-${chainId}-${keccak256(stringToHex(attemptId)).slice(2)}`;
}

export function contentIndexId(address: Address, chainId: number, contentHash: Hex): string {
  return `${address.toLowerCase()}-${chainId}-${contentHash.slice(2)}`;
}

/**
 * A new claim for `intent`. A replacement passes the hashes already signed at
 * its nonce and the record's `approvalFor`, unchanged.
 */
export function claimFromIntent(
  intent: Intent,
  claimedAt: string,
  signedHashes: readonly Hex[] = [],
  approvalFor?: ApprovalFor,
): NonceClaim {
  return {
    attemptId: intent.attemptId,
    intentHash: intentHash(intent),
    contentHash: transactionContentHash(intent),
    to: intent.to,
    data: intent.data,
    value: intent.value,
    gas: intent.gas,
    maxFeePerGas: intent.maxFeePerGas,
    maxPriorityFeePerGas: intent.maxPriorityFeePerGas,
    claimedAt,
    signed: undefined,
    signedHashes,
    approvalFor,
  };
}

/** The claim with `signed` stored on it, its hash added to the list once. */
export function withSigned(claim: NonceClaim, signed: SignedTransaction): NonceClaim {
  const known = claim.signedHashes.some((hash) => hash.toLowerCase() === signed.hash.toLowerCase());
  return { ...claim, signed, signedHashes: known ? claim.signedHashes : [...claim.signedHashes, signed.hash] };
}

export function encodeClaim(claim: NonceClaim): DocumentData {
  return {
    attemptId: claim.attemptId,
    intentHash: claim.intentHash,
    contentHash: claim.contentHash,
    to: claim.to,
    data: claim.data,
    value: claim.value.toString(),
    gas: claim.gas.toString(),
    maxFeePerGas: claim.maxFeePerGas.toString(),
    maxPriorityFeePerGas: claim.maxPriorityFeePerGas.toString(),
    claimedAt: claim.claimedAt,
    signedRaw: claim.signed?.raw ?? null,
    signedHash: claim.signed?.hash ?? null,
    signedHashes: JSON.stringify(claim.signedHashes),
    approvalForSwapNonce: claim.approvalFor === undefined ? null : String(claim.approvalFor.swapNonce),
    approvalForSwapDeadline: claim.approvalFor?.swapDeadline.toString() ?? null,
  };
}

export function decodeClaim(data: DocumentData): NonceClaim {
  const signedRaw = data.signedRaw;
  const signedHash = data.signedHash;
  if ((signedRaw === null) !== (signedHash === null) || signedRaw === undefined || signedHash === undefined) {
    throw new MalformedRecord("signedRaw and signedHash must both be set or both be null");
  }
  const signed =
    signedRaw === null || signedHash === null
      ? undefined
      : { raw: hex(data, "signedRaw"), hash: hex(data, "signedHash", 32) };
  return {
    attemptId: text(data, "attemptId"),
    intentHash: hex(data, "intentHash", 32),
    contentHash: hex(data, "contentHash", 32),
    to: getAddress(hex(data, "to", 20)),
    data: hex(data, "data"),
    value: amount(data, "value"),
    gas: amount(data, "gas"),
    maxFeePerGas: amount(data, "maxFeePerGas"),
    maxPriorityFeePerGas: amount(data, "maxPriorityFeePerGas"),
    claimedAt: text(data, "claimedAt"),
    signed,
    signedHashes: decodeSignedHashes(data.signedHashes, signed),
    approvalFor: decodeApprovalFor(data),
  };
}

/**
 * Both fields set, or both null (a swap's record), or both absent (a record
 * written before they existed). Anything else is malformed.
 */
function decodeApprovalFor(data: DocumentData): ApprovalFor | undefined {
  const nonce = data.approvalForSwapNonce;
  const deadline = data.approvalForSwapDeadline;
  if (nonce === undefined && deadline === undefined) return undefined;
  if (nonce === null && deadline === null) return undefined;
  if (typeof nonce !== "string" || typeof deadline !== "string") {
    throw new MalformedRecord("approvalForSwapNonce and approvalForSwapDeadline must both be set or both be null");
  }
  return { swapNonce: nonceNumber(nonce, "approvalForSwapNonce"), swapDeadline: amount(data, "approvalForSwapDeadline") };
}

/**
 * The list as written, or, for a record written before the list existed
 * (no such field), the latest signed transaction's hash alone. The latest
 * signed transaction must be on the list.
 */
function decodeSignedHashes(field: string | null | undefined, signed: SignedTransaction | undefined): Hex[] {
  if (field === undefined) return signed === undefined ? [] : [signed.hash];
  if (field === null) throw new MalformedRecord("signedHashes is null");
  let parsed: unknown;
  try {
    parsed = JSON.parse(field);
  } catch {
    throw new MalformedRecord("signedHashes is not JSON");
  }
  if (!Array.isArray(parsed) || !parsed.every((hash) => typeof hash === "string" && /^0x[0-9a-fA-F]{64}$/.test(hash))) {
    throw new MalformedRecord("signedHashes is not a list of transaction hashes");
  }
  const hashes = parsed as Hex[];
  if (signed !== undefined && !hashes.some((hash) => hash.toLowerCase() === signed.hash.toLowerCase())) {
    throw new MalformedRecord("signedHashes does not hold the signed transaction's hash");
  }
  return hashes;
}

export function encodeIndex(nonce: number): DocumentData {
  return { nonce: String(nonce) };
}

export function decodeIndex(data: DocumentData): number {
  return nonceNumber(text(data, "nonce"), "index nonce");
}

function nonceNumber(value: string, field: string): number {
  if (!/^(?:0|[1-9][0-9]*)$/.test(value) || !Number.isSafeInteger(Number(value))) {
    throw new MalformedRecord(`${field} is not a nonce`);
  }
  return Number(value);
}

function text(data: DocumentData, field: string): string {
  const value = data[field];
  if (typeof value !== "string") throw new MalformedRecord(`${field} is missing`);
  return value;
}

function hex(data: DocumentData, field: string, bytes?: number): Hex {
  const value = text(data, field);
  const shape = bytes === undefined ? /^0x(?:[0-9a-fA-F]{2})*$/ : new RegExp(`^0x[0-9a-fA-F]{${bytes * 2}}$`);
  if (!shape.test(value)) throw new MalformedRecord(`${field} is not hex of the expected length`);
  return value as Hex;
}

function amount(data: DocumentData, field: string): bigint {
  const value = text(data, field);
  if (!/^(?:0|[1-9][0-9]*)$/.test(value)) throw new MalformedRecord(`${field} is not an amount`);
  return BigInt(value);
}
