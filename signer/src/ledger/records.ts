// What the ledger holds, and where (ADR-003 section 5).
//
//   nonce-claims/{address}-{chain}-{nonce}
//       one per (account, chain, nonce): the trade claimed or signed there,
//       its attempt id, the intent's hash and fields, and the signed
//       transaction once there is one.
//   attempt-index/{address}-{chain}-{keccak(attempt id)}
//       the one nonce an attempt was claimed at; created once, in the
//       claim's commit, and never moved: an attempt is signed at one nonce.
//   content-index/{address}-{chain}-{keccak(target, value, calldata)}
//       the nonce a transaction's content was last claimed at; written in
//       the claim's commit, moved only once the chain has consumed that
//       nonce (README, "Choices").
//   ways-out/{transaction hash}
//       a way out, recorded after it is signed, when the ledger can be reached.

import { getAddress, keccak256, stringToHex, type Address, type Hex } from "viem";
import { intentHash, transactionContentHash, type Intent } from "../intent.js";
import type { SignedTransaction } from "../signing/sign-transaction.js";
import type { DocumentData } from "./store.js";

export const NONCE_CLAIMS = "nonce-claims";
export const ATTEMPT_INDEX = "attempt-index";
export const CONTENT_INDEX = "content-index";
export const WAYS_OUT = "ways-out";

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

export function claimFromIntent(intent: Intent, claimedAt: string): NonceClaim {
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
  };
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
  };
}

export function decodeClaim(data: DocumentData): NonceClaim {
  const signedRaw = data.signedRaw;
  const signedHash = data.signedHash;
  if ((signedRaw === null) !== (signedHash === null) || signedRaw === undefined || signedHash === undefined) {
    throw new MalformedRecord("signedRaw and signedHash must both be set or both be null");
  }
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
    signed:
      signedRaw === null || signedHash === null
        ? undefined
        : { raw: hex(data, "signedRaw"), hash: hex(data, "signedHash", 32) },
  };
}

export function encodeIndex(nonce: number): DocumentData {
  return { nonce: String(nonce) };
}

export function decodeIndex(data: DocumentData): number {
  const nonce = text(data, "nonce");
  if (!/^(?:0|[1-9][0-9]*)$/.test(nonce) || !Number.isSafeInteger(Number(nonce))) {
    throw new MalformedRecord("index nonce is not a nonce");
  }
  return Number(nonce);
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
