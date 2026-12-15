// Never send twice: the ledger's rules for trades (ADR-003 section 5).
//
// "Never the same transaction at two nonces. One intent has one nonce. At
// that nonce the signer signs the same intent again with higher fees, a
// cancel, or a way out, and nothing else." (owner, 2026-12-10)
//
// These rules bind trades (approvals and swaps). A way out never comes here.
//
// The flow for one request (one intent, or a bundle at consecutive nonces):
//   claim()     reads the records at the request's nonces and either
//               - finds the same intent(s) again: nothing is written; what was
//                 signed is returned as stored, what was claimed and not
//                 signed (a crash before the key answered) is signed now;
//               - finds a replacement (one intent only): same nonce, same
//                 attempt, same target, calldata, value and gas limit, both
//                 fees higher; the record is rewritten before the key is asked;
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
//               - or refuses, naming the rule.
//   (the caller asks the key for the transactions still unsigned)
//   complete()  stores the signed transactions, in one commit, on records
//               unchanged since claim().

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
  type NonceClaim,
  withSigned,
} from "../ledger/records.js";
import { LedgerUnavailable, type DocumentWrite, type LedgerStore, type StoredDocument } from "../ledger/store.js";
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

export class NeverSendTwice {
  constructor(
    private readonly store: LedgerStore,
    private readonly chainNonces: ChainNonceReader,
    /** For a reverted buy's credit, looked up before a buy is debited (budget.ts). */
    private readonly receipts: ChainReceiptReader,
    private readonly now: () => Date,
  ) {}

  /**
   * `debit` is a buy's charge against the budget: written with the claims
   * when the nonces are free, never for the same request again or a
   * replacement (the attempt was debited when it was first claimed).
   */
  async claim(
    address: Address,
    chainId: number,
    intents: readonly Intent[],
    debit?: BudgetDebit,
  ): Promise<Claim | Refusal> {
    try {
      return await this.claimOrRefuse(address, chainId, intents, debit);
    } catch (error) {
      if (error instanceof LedgerUnavailable) return refuse("ledger-unavailable");
      if (error instanceof MalformedRecord) return refuse("ledger-inconsistent", error.message);
      throw error;
    }
  }

  /** Stores the signed transactions; returns them in the request's order. */
  async complete(claim: Claim, signed: ReadonlyMap<number, SignedTransaction>): Promise<SignedTransaction[] | Refusal> {
    try {
      return await this.completeOrRefuse(claim, signed);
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
    debit: BudgetDebit | undefined,
  ): Promise<Claim | Refusal> {
    const recordIds = intents.map((intent) => nonceClaimId(address, chainId, intent.nonce));
    const documents = await Promise.all(recordIds.map((id) => this.store.get(NONCE_CLAIMS, id)));
    const held = documents.filter((document) => document !== undefined);

    if (held.length === 0) {
      return this.claimFreeNonces(address, chainId, intents, recordIds, debit);
    }
    if (held.length === intents.length) {
      const entries = sameIntentsAgain(intents, recordIds, documents);
      if (entries !== undefined) return { address, chainId, entries };
    }
    if (intents.length === 1) {
      return this.replace(address, chainId, intents[0] as Intent, recordIds[0] as string, documents[0] as StoredDocument);
    }
    return refuse("bundle-nonce-already-claimed");
  }

  /** A replacement: same nonce, same attempt, same transaction, higher fees. */
  private async replace(
    address: Address,
    chainId: number,
    intent: Intent,
    recordId: string,
    document: StoredDocument,
  ): Promise<Claim | Refusal> {
    const held = decodeClaim(document.data);
    if (held.attemptId !== intent.attemptId) {
      return refuse("nonce-held-by-another-trade", `Nonce ${intent.nonce} is held by attempt ${held.attemptId}.`);
    }
    if (
      held.to.toLowerCase() !== intent.to.toLowerCase() ||
      held.data !== intent.data ||
      held.value !== intent.value ||
      held.gas !== intent.gas
    ) {
      return refuse("replacement-changes-transaction");
    }
    if (intent.maxFeePerGas <= held.maxFeePerGas || intent.maxPriorityFeePerGas <= held.maxPriorityFeePerGas) {
      return refuse("replacement-fees-not-higher");
    }
    // The hashes signed at this nonce before are kept: any of them may be
    // the one the chain mines, and a reverted buy's credit looks them all up.
    const record = claimFromIntent(intent, this.now().toISOString(), held.signedHashes);
    const result = await this.store.commit([
      { collection: NONCE_CLAIMS, id: recordId, data: encodeClaim(record), precondition: { version: document.version } },
    ]);
    if (result.status === "conflict") return refuse("ledger-conflict");
    return { address, chainId, entries: [{ intent, recordId, record, version: result.versions[0] as string }] };
  }

  /** New claims, all in one commit, each only if its nonce is free. */
  private async claimFreeNonces(
    address: Address,
    chainId: number,
    intents: readonly Intent[],
    recordIds: readonly string[],
    debit: BudgetDebit | undefined,
  ): Promise<Claim | Refusal> {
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
    // The buy's debit, on the budget's version read here: one commit with the claims.
    let budgetWrite: DocumentWrite | undefined;
    if (debit !== undefined) {
      const swap = intents.at(-1) as Intent;
      const write = await debitWrite(this.store, this.receipts, address, chainId, swap.attemptId, debit, now);
      if ("result" in write) return write;
      budgetWrite = write;
    }
    const records = intents.map((intent) => claimFromIntent(intent, claimedAt));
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

/** Every record holds exactly this request's intent: the same request again. */
function sameIntentsAgain(
  intents: readonly Intent[],
  recordIds: readonly string[],
  documents: readonly (StoredDocument | undefined)[],
): ClaimedEntry[] | undefined {
  const entries: ClaimedEntry[] = [];
  for (const [i, intent] of intents.entries()) {
    const document = documents[i] as StoredDocument;
    const record = decodeClaim(document.data);
    if (record.intentHash !== intentHash(intent)) return undefined;
    entries.push({ intent, recordId: recordIds[i] as string, record, version: document.version });
  }
  return entries;
}
