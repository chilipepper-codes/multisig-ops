// Never send twice: the ledger's rules for trades (ADR-003 section 5).
//
// "Never the same transaction at two nonces. One intent has one nonce. At
// that nonce the signer signs the same intent again with higher fees, a
// cancel, or a way out, and nothing else." (owner, 2026-12-10)
//
// These rules bind trades (approvals and swaps). A way out never comes here.
//
// "In a bundle each transaction is replaced on its own; replacing the swap
// does not need the approval again." A replacement is the same nonce, the
// same attempt, the same target, calldata, value and gas limit, and both fees
// higher; its record is rewritten under its version before the key is asked,
// and keeps the hashes already signed at that nonce.
//
// An approval alone is a case of its own. The trade policy refuses a lone
// approval, rightly: it cannot tell which swap the approval is for. The
// ledger can, for an approval it already holds: when a bundle is first
// claimed, each approval's record names the swap the policy matched it with,
// byte for byte (its nonce and deadline). So for a request of one intent the
// service first asks approvalToReplace() whether the nonce holds an approval's
// record for that same attempt; if it does, the policy is not asked, and
// replaceApproval() decides:
//   - the same intent again, already signed: what was signed is returned as
//     stored. Nothing new is signed, so the swap's deadline is not looked at;
//   - anything that asks the key (the same intent claimed and never signed,
//     or a fee increase): only while the swap's deadline is still ahead.
//     After it the swap cannot execute, so no new signature is made for its
//     approval, and the way on is the cancel at that nonce.
// Before either, the service asks the policy whether the approval's spender
// is still listed today (checkHeldApproval): the record proves the approval
// was validated once, not that the configuration still approves it.
// Any other lone intent (a free nonce, a swap's record, a record of another
// attempt) goes to the policy as before, so a new lone approval is refused
// there with the rule it always was.
//
// The flow for a request that has passed the policy (one intent, or a bundle
// at consecutive nonces):
//   claim()     reads the records at the request's nonces and either
//               - finds the same intent(s) again: nothing is written; what was
//                 signed is returned as stored, what was claimed and not
//                 signed (a crash before the key answered) is signed now;
//               - for one intent, finds a replacement of its record;
//               - for a bundle whose every nonce is held, resolves each entry
//                 on its own: the same intent as its record (returned as
//                 stored, or signed now), or a replacement of its record by
//                 the same attempt. Every rewritten record goes in one commit,
//                 each under its version: the bundle is replaced whole or not
//                 at all. A bundle with some nonces held and some free is
//                 refused;
//               - finds free nonces: the claims are created, all in one commit,
//                 with the "must not exist" precondition, together with the
//                 buy's budget debit when there is one (budget.ts, which
//                 first looks up the window's open debits for a reverted
//                 buy's credit), after checking that
//                 - no attempt of the request is held at any other nonce,
//                   consumed or not: the signer cannot tell whether the
//                   attempt's own transaction consumed it, so a resumed trade
//                   is a new attempt (section 5); no chain read is needed;
//                 - no transaction of the request (target, calldata, value) is
//                   held at another nonce the chain has not consumed; this is
//                   the only reason to read the chain's nonce;
//                 every approval of a bundle is written naming its swap;
//               - or refuses, naming the rule.
//   (the caller asks the key for the transactions still unsigned)
//   complete()  stores the signed transactions, in one commit, on records
//               unchanged since claim().
// No budget debit is written for a replacement or for the same intent again:
// the attempt was debited when it was first claimed.

import type { Address, Hex } from "viem";
import type { ChainNonceReader } from "../chain/nonce-reader.js";
import type { ChainReceiptReader } from "../chain/receipt-reader.js";
import { transactionContentHash, intentHash, type Intent } from "../intent.js";
import {
  ATTEMPT_INDEX,
  attemptIndexId,
  claimFromIntent,
  CONTENT_INDEX,
  contentIndexId,
  decodeClaim,
  decodeIndex,
  encodeClaim,
  encodeIndex,
  MalformedRecord,
  NONCE_CLAIMS,
  nonceClaimId,
  type ApprovalFor,
  type NonceClaim,
  withSigned,
} from "../ledger/records.js";
import { LedgerUnavailable, type DocumentWrite, type LedgerStore, type StoredDocument } from "../ledger/store.js";
import type { TradesAllowed } from "../policy/policy.js";
import { refuse, type Refusal } from "../refusal.js";
import { debitWrite, type BudgetDebit } from "./budget.js";
import type { SignedTransaction } from "../signing/sign-transaction.js";

/** One intent of a request, as the ledger holds it after claim(). */
export interface ClaimedEntry {
  readonly intent: Intent;
  readonly recordId: string;
  readonly record: NonceClaim;
  /** The record's version after claim(); complete() writes only if it is unchanged. */
  readonly version: string;
}

export interface Claim {
  readonly address: Address;
  readonly chainId: number;
  readonly entries: readonly ClaimedEntry[];
}

/** An approval's record a lone intent of the same attempt may replace (approvalToReplace). */
export interface HeldApproval {
  readonly recordId: string;
  readonly record: NonceClaim & { readonly approvalFor: ApprovalFor };
  readonly version: string;
}

/** What claim() needs of the policy's answer: the buy's debit, if any, and the swap's deadline. */
export type ClaimTerms = Pick<TradesAllowed, "budgetDebit" | "swapDeadline">;

export class NeverSendTwice {
  constructor(
    private readonly store: LedgerStore,
    private readonly chainNonces: ChainNonceReader,
    /** For a reverted buy's credit, looked up before a buy is debited (budget.ts). */
    private readonly receipts: ChainReceiptReader,
    private readonly now: () => Date,
  ) {}

  /**
   * `terms.budgetDebit` is a buy's charge against the budget: written with
   * the claims when the nonces are free, never for the same request again or
   * a replacement (the attempt was debited when it was first claimed).
   * `terms.swapDeadline` is written on each approval's record of a bundle
   * claimed at free nonces.
   */
  async claim(address: Address, chainId: number, intents: readonly Intent[], terms: ClaimTerms): Promise<Claim | Refusal> {
    return this.orRefuse(() => this.claimOrRefuse(address, chainId, intents, terms));
  }

  /**
   * For a request of one intent, before the policy: the approval's record at
   * its nonce, if the nonce holds one for this same attempt; undefined when
   * it does not (no record, a swap's record, a record written before
   * approvals named their swap, or a record of another attempt), and the
   * request then goes to the policy as any other. A refusal when the
   * approval's record is this attempt's but the transaction differs, or the
   * ledger cannot be read.
   */
  async approvalToReplace(address: Address, chainId: number, intent: Intent): Promise<HeldApproval | Refusal | undefined> {
    return this.orRefuse(async () => {
      const recordId = nonceClaimId(address, chainId, intent.nonce);
      const document = await this.store.get(NONCE_CLAIMS, recordId);
      if (document === undefined) return undefined;
      const record = decodeClaim(document.data);
      const approvalFor = record.approvalFor;
      if (approvalFor === undefined || record.attemptId !== intent.attemptId) return undefined;
      if (!sameTransaction(record, intent)) return refuse("replacement-changes-transaction");
      return { recordId, record: { ...record, approvalFor }, version: document.version };
    });
  }

  /**
   * An approval's record found by approvalToReplace(), after the trade fee
   * ceiling and gas cap: the same intent again, or a fee increase. The key is
   * asked only while the swap it was signed for can still execute.
   */
  async replaceApproval(address: Address, chainId: number, intent: Intent, held: HeldApproval): Promise<Claim | Refusal> {
    return this.orRefuse(async () => {
      const { record } = held;
      const sameIntent = record.intentHash === intentHash(intent);
      if (sameIntent && record.signed !== undefined) {
        return { address, chainId, entries: [{ intent, recordId: held.recordId, record, version: held.version }] };
      }
      const nowSeconds = BigInt(Math.floor(this.now().getTime() / 1000));
      if (record.approvalFor.swapDeadline <= nowSeconds) {
        return refuse(
          "approval-swap-deadline-passed",
          `The swap at nonce ${record.approvalFor.swapNonce} had its deadline at ${record.approvalFor.swapDeadline}; now ${nowSeconds}.`,
        );
      }
      // Claimed and never signed (the key did not answer): the same request signs it now.
      if (sameIntent) return { address, chainId, entries: [{ intent, recordId: held.recordId, record, version: held.version }] };
      if (!feesHigher(record, intent)) return refuse("replacement-fees-not-higher");
      return this.rewrite(address, chainId, intent, held.recordId, record, held.version);
    });
  }

  /** Stores the signed transactions; returns them in the request's order. */
  async complete(claim: Claim, signed: ReadonlyMap<number, SignedTransaction>): Promise<SignedTransaction[] | Refusal> {
    return this.orRefuse(() => this.completeOrRefuse(claim, signed));
  }

  /** The ledger's failures as refusals: it cannot be reached, or holds a record it cannot read. */
  private async orRefuse<T>(run: () => Promise<T | Refusal>): Promise<T | Refusal> {
    try {
      return await run();
    } catch (error) {
      if (error instanceof LedgerUnavailable) return refuse("ledger-unavailable");
      if (error instanceof MalformedRecord) return refuse("ledger-inconsistent", error.message);
      throw error;
    }
  }

  private async claimOrRefuse(
    address: Address,
    chainId: number,
    intents: readonly Intent[],
    terms: ClaimTerms,
  ): Promise<Claim | Refusal> {
    const recordIds = intents.map((intent) => nonceClaimId(address, chainId, intent.nonce));
    const documents = await Promise.all(recordIds.map((id) => this.store.get(NONCE_CLAIMS, id)));
    const held = documents.filter((document) => document !== undefined);

    if (held.length === 0) {
      return this.claimFreeNonces(address, chainId, intents, recordIds, terms);
    }
    if (intents.length === 1) {
      const intent = intents[0] as Intent;
      const document = documents[0] as StoredDocument;
      const record = decodeClaim(document.data);
      if (record.intentHash === intentHash(intent)) {
        return { address, chainId, entries: [{ intent, recordId: recordIds[0] as string, record, version: document.version }] };
      }
      return this.replace(address, chainId, intent, recordIds[0] as string, record, document.version);
    }
    if (held.length === intents.length) {
      return this.replaceBundle(address, chainId, intents, recordIds, documents as StoredDocument[]);
    }
    return refuse("bundle-nonce-already-claimed", "Some of its nonces are held and some are free.");
  }

  /** A replacement of one intent: same nonce, same attempt, same transaction, higher fees. */
  private async replace(
    address: Address,
    chainId: number,
    intent: Intent,
    recordId: string,
    held: NonceClaim,
    version: string,
  ): Promise<Claim | Refusal> {
    if (held.attemptId !== intent.attemptId) {
      return refuse("nonce-held-by-another-trade", `Nonce ${intent.nonce} is held by attempt ${held.attemptId}.`);
    }
    const refusal = refuseAsReplacement(held, intent);
    if (refusal !== undefined) return refusal;
    return this.rewrite(address, chainId, intent, recordId, held, version);
  }

  /** One record rewritten by its replacement, under its version, before the key is asked. */
  private async rewrite(
    address: Address,
    chainId: number,
    intent: Intent,
    recordId: string,
    held: NonceClaim,
    version: string,
  ): Promise<Claim | Refusal> {
    const record = replacementRecord(held, intent, this.now().toISOString());
    const result = await this.store.commit([
      { collection: NONCE_CLAIMS, id: recordId, data: encodeClaim(record), precondition: { version } },
    ]);
    if (result.status === "conflict") return refuse("ledger-conflict");
    return { address, chainId, entries: [{ intent, recordId, record, version: result.versions[0] as string }] };
  }

  /**
   * A bundle whose every nonce is held: each entry is the same intent as its
   * record, or a replacement of it by the same attempt. The rewritten records
   * go in one commit, each under its version; a conflict refuses the whole
   * bundle and nothing is signed. The bundle has passed the policy whole
   * before this (the swap's deadline, the approvals matched to it).
   */
  private async replaceBundle(
    address: Address,
    chainId: number,
    intents: readonly Intent[],
    recordIds: readonly string[],
    documents: readonly StoredDocument[],
  ): Promise<Claim | Refusal> {
    const claimedAt = this.now().toISOString();
    const entries: ClaimedEntry[] = [];
    const writes: DocumentWrite[] = [];
    const rewritten: number[] = [];
    for (const [i, intent] of intents.entries()) {
      const recordId = recordIds[i] as string;
      const document = documents[i] as StoredDocument;
      const held = decodeClaim(document.data);
      if (held.intentHash === intentHash(intent)) {
        entries.push({ intent, recordId, record: held, version: document.version });
        continue;
      }
      if (held.attemptId !== intent.attemptId) {
        return refuse("bundle-nonce-already-claimed", `Nonce ${intent.nonce} is held by attempt ${held.attemptId}.`);
      }
      const refusal = refuseAsReplacement(held, intent);
      if (refusal !== undefined) return refuse(refusal.rule, `Nonce ${intent.nonce}.`);
      const record = replacementRecord(held, intent, claimedAt);
      writes.push({ collection: NONCE_CLAIMS, id: recordId, data: encodeClaim(record), precondition: { version: document.version } });
      rewritten.push(i);
      entries.push({ intent, recordId, record, version: document.version });
    }
    if (writes.length === 0) return { address, chainId, entries };
    const result = await this.store.commit(writes);
    if (result.status === "conflict") return refuse("ledger-conflict");
    for (const [w, i] of rewritten.entries()) {
      entries[i] = { ...(entries[i] as ClaimedEntry), version: result.versions[w] as string };
    }
    return { address, chainId, entries };
  }

  /** New claims, all in one commit, each only if its nonce is free. */
  private async claimFreeNonces(
    address: Address,
    chainId: number,
    intents: readonly Intent[],
    recordIds: readonly string[],
    terms: ClaimTerms,
  ): Promise<Claim | Refusal> {
    const debit: BudgetDebit | undefined = terms.budgetDebit;
    const contentHashes = intents.map((intent) => transactionContentHash(intent));
    if (new Set(contentHashes).size !== contentHashes.length) {
      return refuse("trade-at-another-nonce", "The same transaction appears twice in this bundle.");
    }

    const requestNonces = new Set(intents.map((intent) => intent.nonce));

    // An attempt is claimed at one nonce, once: its index entry is written
    // with "must not exist" and never moved.
    const attemptIndexes = intents.map((intent) => ({
      id: attemptIndexId(address, chainId, intent.attemptId),
      nonce: intent.nonce,
    }));
    const attemptDocuments = await Promise.all(attemptIndexes.map((index) => this.store.get(ATTEMPT_INDEX, index.id)));
    for (const [i, document] of attemptDocuments.entries()) {
      if (document === undefined) continue;
      const nonce = decodeIndex(document.data);
      // An index entry at one of these nonces, without its record, should not exist.
      if (requestNonces.has(nonce)) return refuse("ledger-inconsistent", `An index points at nonce ${nonce}.`);
      return refuse("attempt-at-another-nonce", `Attempt ${(intents[i] as Intent).attemptId} is held at nonce ${nonce}.`);
    }

    // Where each transaction was last claimed, if anywhere. The same
    // transaction may be claimed again once the chain has consumed that nonce
    // (two slices approving the same amount to the same router).
    const contentIndexes = intents.map((intent, i) => ({
      id: contentIndexId(address, chainId, contentHashes[i] as Hex),
      nonce: intent.nonce,
    }));
    const contentDocuments = await Promise.all(contentIndexes.map((index) => this.store.get(CONTENT_INDEX, index.id)));
    const heldElsewhere: number[] = [];
    for (const document of contentDocuments) {
      if (document === undefined) continue;
      const nonce = decodeIndex(document.data);
      if (requestNonces.has(nonce)) return refuse("ledger-inconsistent", `An index points at nonce ${nonce}.`);
      heldElsewhere.push(nonce);
    }

    if (heldElsewhere.length > 0) {
      let chainNonce: bigint;
      try {
        chainNonce = await this.chainNonces.transactionCount(chainId, address);
      } catch {
        return refuse("chain-nonce-unavailable");
      }
      const unconsumed = heldElsewhere.find((nonce) => BigInt(nonce) >= chainNonce);
      if (unconsumed !== undefined) {
        return refuse("trade-at-another-nonce", `It is held at nonce ${unconsumed}, which the chain has not consumed.`);
      }
    }

    const now = this.now();
    const claimedAt = now.toISOString();
    const swapIntent = intents.at(-1) as Intent;
    // The buy's debit, on the budget's version read here: one commit with the claims.
    let budgetWrite: DocumentWrite | undefined;
    if (debit !== undefined) {
      const write = await debitWrite(this.store, this.receipts, address, chainId, swapIntent.attemptId, debit, now);
      if ("result" in write) return write;
      budgetWrite = write;
    }
    // Every intent of a bundle before the last is an approval the policy
    // matched to the last, the swap, byte for byte: its record names that swap.
    const approvalFor: ApprovalFor = { swapNonce: swapIntent.nonce, swapDeadline: terms.swapDeadline };
    const records = intents.map((intent, i) =>
      claimFromIntent(intent, claimedAt, [], i < intents.length - 1 ? approvalFor : undefined),
    );
    const writes: DocumentWrite[] = [
      ...records.map((record, i) => ({
        collection: NONCE_CLAIMS,
        id: recordIds[i] as string,
        data: encodeClaim(record),
        precondition: { mustNotExist: true } as const,
      })),
      ...attemptIndexes.map((index) => ({
        collection: ATTEMPT_INDEX,
        id: index.id,
        data: encodeIndex(index.nonce),
        precondition: { mustNotExist: true } as const,
      })),
      ...contentIndexes.map((index, i) => {
        const existing = contentDocuments[i];
        return {
          collection: CONTENT_INDEX,
          id: index.id,
          data: encodeIndex(index.nonce),
          precondition: existing === undefined ? ({ mustNotExist: true } as const) : { version: existing.version },
        };
      }),
      ...(budgetWrite === undefined ? [] : [budgetWrite]),
    ];
    const result = await this.store.commit(writes);
    if (result.status === "conflict") return refuse("ledger-conflict");
    return {
      address,
      chainId,
      entries: intents.map((intent, i) => ({
        intent,
        recordId: recordIds[i] as string,
        record: records[i] as NonceClaim,
        version: result.versions[i] as string,
      })),
    };
  }

  private async completeOrRefuse(
    claim: Claim,
    signed: ReadonlyMap<number, SignedTransaction>,
  ): Promise<SignedTransaction[] | Refusal> {
    const writes: DocumentWrite[] = [];
    for (const [i, entry] of claim.entries.entries()) {
      const transaction = signed.get(i);
      if (transaction === undefined) continue;
      writes.push({
        collection: NONCE_CLAIMS,
        id: entry.recordId,
        data: encodeClaim(withSigned(entry.record, transaction)),
        precondition: { version: entry.version },
      });
    }
    if (writes.length > 0) {
      const result = await this.store.commit(writes);
      if (result.status === "conflict") return this.storedAfterConflict(claim);
    }
    return claim.entries.map((entry, i) => (entry.record.signed ?? signed.get(i)) as SignedTransaction);
  }

  /**
   * A concurrent request for the same intent may have completed the records
   * first. If every record now holds this request's intent, signed, that is
   * what is returned; anything else is a refusal.
   */
  private async storedAfterConflict(claim: Claim): Promise<SignedTransaction[] | Refusal> {
    const documents = await Promise.all(claim.entries.map((entry) => this.store.get(NONCE_CLAIMS, entry.recordId)));
    const stored: SignedTransaction[] = [];
    for (const [i, entry] of claim.entries.entries()) {
      const document = documents[i];
      const record = document === undefined ? undefined : decodeClaim(document.data);
      if (record?.signed === undefined || record.intentHash !== intentHash(entry.intent)) {
        return refuse("ledger-conflict");
      }
      stored.push(record.signed);
    }
    return stored;
  }
}

/** The same target, calldata, value and gas limit: what a replacement keeps. */
function sameTransaction(held: NonceClaim, intent: Intent): boolean {
  return (
    held.to.toLowerCase() === intent.to.toLowerCase() &&
    held.data === intent.data &&
    held.value === intent.value &&
    held.gas === intent.gas
  );
}

function feesHigher(held: NonceClaim, intent: Intent): boolean {
  return intent.maxFeePerGas > held.maxFeePerGas && intent.maxPriorityFeePerGas > held.maxPriorityFeePerGas;
}

/** Why `intent` is not a replacement of `held` (same attempt assumed), or undefined when it is one. */
function refuseAsReplacement(held: NonceClaim, intent: Intent): Refusal | undefined {
  if (!sameTransaction(held, intent)) return refuse("replacement-changes-transaction");
  if (!feesHigher(held, intent)) return refuse("replacement-fees-not-higher");
  return undefined;
}

/**
 * The record a replacement writes. The hashes signed at this nonce before are
 * kept: any of them may be the one the chain mines, and a reverted buy's
 * credit looks them all up. An approval's swap is carried over unchanged.
 */
function replacementRecord(held: NonceClaim, intent: Intent, claimedAt: string): NonceClaim {
  return claimFromIntent(intent, claimedAt, held.signedHashes, held.approvalFor);
}
