// The signer's two operations, without HTTP: sign a request, and describe an
// account (ADR-003 sections 2, 3 and 5).
//
// The order of the checks for a signing request:
//   1. the request's shape: the bundle rules, a known account and chain,
//      fees an EIP-1559 transaction can carry;
//   2. a way out, recognised first: held to its own fee bound (configuration
//      only) and to the count of ways out per hour (the service's own memory),
//      then signed with the key alone, without the ledger, the chain or the
//      trade rules; recorded afterwards if the ledger can be reached
//      (sections 5 and 6, D26);
//   3. otherwise trades: the account's policy, the fee ceiling and gas cap, then the
//      never-send-twice rules, which claim the nonces before the key is asked
//      (and, for a buy of an unlisted token, debit the budget in the same commit);
//   4. the key signs what is still unsigned, and the ledger stores it.
// A bundle is signed whole or not at all.

import type { Address, Hex } from "viem";
import { findAccount, findChain, type AccountConfig, type ChainConfig, type SignerConfig } from "./config.js";
import { unsignedTransaction, type Intent } from "./intent.js";
import type { LedgerStore } from "./ledger/store.js";
import { recordWayOutWithin, WAY_OUT_RECORD_BUDGET_MS } from "./ledger/way-out-record.js";
import type { Logger } from "./log.js";
import type { AccountPolicy, WayOutKind } from "./policy/policy.js";
import { isRefusal, refuse, type Refusal } from "./refusal.js";
import type { NeverSendTwice } from "./rules/never-send-twice.js";
import { leftInWindow, readBudget } from "./rules/budget.js";
import { WayOutCount } from "./rules/way-out-count.js";
import type { ListedToken, RouterConfig } from "./trade-config.js";
import type { SigningKey } from "./kms/signing-key.js";
import {
  KeyUnavailable,
  SignatureNotRecoverable,
  signTransaction,
  type SignedTransaction,
} from "./signing/sign-transaction.js";

/** Up to two approvals (Permit2's path) and the swap they serve (section 6). */
export const MAX_BUNDLE = 3;

export interface Signed {
  readonly result: "signed";
  readonly transactions: readonly { readonly nonce: number; readonly hash: Hex; readonly raw: Hex }[];
}

export interface AccountView {
  readonly id: string;
  readonly kind: string;
  readonly instance: string;
  readonly address: Address;
  readonly chains: readonly {
    readonly chainId: number;
    readonly name: string;
    readonly destinations: readonly Address[];
    readonly tradeMaxFeePerGasWei: string;
    readonly tradeMaxGas: string;
    readonly wayOutMaxFeePerGasWei: string;
    readonly wayOutMaxGas: string;
    /** Ways out signed (or being signed) on this chain in the last hour, and the limit (section 5). */
    readonly wayOutCount: { readonly signedInLastHour: number; readonly maxPerHour: number };
    readonly routers: readonly RouterConfig[];
    readonly listedTokens: readonly {
      readonly token: Address;
      readonly otherAsset: Address;
      readonly pool: ListedToken["pool"];
      readonly toleranceBps: number;
    }[];
    readonly budget: {
      readonly dollars: string;
      readonly windowSeconds: number;
      /** Micro-dollars left in the window now; null when the ledger cannot be read. */
      readonly leftMicroDollars: string | null;
    };
  }[];
}

export interface ServiceParts {
  readonly config: SignerConfig;
  /** One key per account id, checked against the configured address at startup. */
  readonly keys: ReadonlyMap<string, SigningKey>;
  readonly policyFor: (account: AccountConfig) => AccountPolicy;
  readonly neverSendTwice: NeverSendTwice;
  /** For recording ways out only; the trade rules reach it through neverSendTwice. */
  readonly ledgerStore: LedgerStore;
  readonly logger: Logger;
  readonly now: () => Date;
}

export class SignerService {
  /** Ways out per wallet and chain in the rolling hour: in memory, so a restart empties it (section 5). */
  private readonly wayOutCount: WayOutCount;

  constructor(private readonly parts: ServiceParts) {
    this.wayOutCount = new WayOutCount(parts.now);
  }

  async sign(intents: readonly Intent[]): Promise<Signed | Refusal> {
    const outcome = await this.signOrRefuse(intents);
    const first = intents[0];
    if (isRefusal(outcome)) {
      this.parts.logger.info("refused", {
        rule: outcome.rule,
        account: first?.account ?? null,
        chainId: first?.chainId ?? null,
        nonce: first?.nonce ?? null,
        count: intents.length,
      });
    }
    return outcome;
  }

  async account(id: string): Promise<AccountView | undefined> {
    const account = findAccount(this.parts.config, id);
    if (account === undefined) return undefined;
    const budgetsLeft = await Promise.all(account.chains.map((chain) => this.budgetLeft(account, chain)));
    return {
      id: account.id,
      kind: account.kind,
      instance: this.parts.config.instance,
      address: account.address,
      chains: account.chains.map((chain, i) => ({
        chainId: chain.chainId,
        name: chain.name,
        destinations: chain.destinations,
        tradeMaxFeePerGasWei: chain.tradeMaxFeePerGasWei.toString(),
        tradeMaxGas: chain.tradeMaxGas.toString(),
        wayOutMaxFeePerGasWei: chain.wayOutMaxFeePerGasWei.toString(),
        wayOutMaxGas: chain.wayOutMaxGas.toString(),
        wayOutCount: {
          signedInLastHour: this.wayOutCount.inLastHour(account.address, chain.chainId),
          maxPerHour: chain.wayOutMaxPerHour,
        },
        routers: chain.trade.routers,
        listedTokens: chain.trade.listedTokens,
        budget: {
          dollars: chain.trade.budget.dollars.toString(),
          windowSeconds: chain.trade.budget.windowSeconds,
          leftMicroDollars: budgetsLeft[i] ?? null,
        },
      })),
    };
  }

  /** The budget left in the window, or null when the ledger cannot be read: the view never fails on it. */
  private async budgetLeft(account: AccountConfig, chain: ChainConfig): Promise<string | null> {
    try {
      const { debits } = await readBudget(this.parts.ledgerStore, account.address, chain.chainId);
      return leftInWindow(debits, chain.trade.budget, this.parts.now()).toString();
    } catch {
      return null;
    }
  }

  private async signOrRefuse(intents: readonly Intent[]): Promise<Signed | Refusal> {
    const shape = this.checkShape(intents);
    if (isRefusal(shape)) return shape;
    const { account, chain, key } = shape;
    const policy = this.parts.policyFor(account);

    // A way out is recognised first, and nothing after this line applies to it.
    // An intent with a way out's shape that the table refuses is refused here.
    const wayOuts: (WayOutKind | undefined)[] = [];
    for (const intent of intents) {
      const recognised = policy.recogniseWayOut(intent, account, chain);
      if (isRefusal(recognised)) return recognised;
      wayOuts.push(recognised);
    }
    if (intents.length === 1 && wayOuts[0] !== undefined) {
      const intent = intents[0] as Intent;
      // The way out's own fee bound: configuration only, no price, no ledger, no chain.
      if (intent.maxFeePerGas > chain.wayOutMaxFeePerGasWei || intent.gas > chain.wayOutMaxGas) {
        return refuse(
          "way-out-fee-bound",
          `Bound: ${chain.wayOutMaxFeePerGasWei} wei per gas and ${chain.wayOutMaxGas} gas; asked: ${intent.maxFeePerGas} and ${intent.gas}.`,
        );
      }
      return this.signWayOut(intent, wayOuts[0], account, chain, key);
    }
    if (wayOuts.some((kind) => kind !== undefined)) return refuse("way-out-in-bundle");

    const classified = await policy.classifyTrades(intents, account, chain);
    if (isRefusal(classified)) return classified;

    for (const intent of intents) {
      if (intent.maxFeePerGas > chain.tradeMaxFeePerGasWei) {
        return refuse("fee-ceiling", `Nonce ${intent.nonce}: ${intent.maxFeePerGas} > ${chain.tradeMaxFeePerGasWei} wei.`);
      }
      if (intent.gas > chain.tradeMaxGas) {
        return refuse("gas-cap", `Nonce ${intent.nonce}: ${intent.gas} > ${chain.tradeMaxGas} gas.`);
      }
    }

    const claim = await this.parts.neverSendTwice.claim(account.address, chain.chainId, intents, classified.budgetDebit);
    if (isRefusal(claim)) return claim;

    // The claims are written; now the key is asked for what is not yet signed.
    const signed = new Map<number, SignedTransaction>();
    for (const [i, entry] of claim.entries.entries()) {
      if (entry.record.signed !== undefined) continue;
      const result = await this.askKey(key, account, entry.intent);
      if (isRefusal(result)) return result;
      signed.set(i, result);
    }

    const stored = await this.parts.neverSendTwice.complete(claim, signed);
    if (isRefusal(stored)) return stored;
    for (const [i, transaction] of stored.entries()) {
      this.logSigned("trade", account, chain.chainId, (intents[i] as Intent).nonce, transaction.hash);
    }
    return toSigned(intents, stored);
  }

  private checkShape(
    intents: readonly Intent[],
  ): { account: AccountConfig; chain: ChainConfig; key: SigningKey } | Refusal {
    const first = intents[0];
    if (first === undefined) return refuse("malformed-request", "No intent.");
    if (intents.length > MAX_BUNDLE) return refuse("bundle-too-large");
    if (intents.some((intent) => intent.account !== first.account || intent.chainId !== first.chainId)) {
      return refuse("bundle-mixed");
    }
    if (intents.some((intent, i) => intent.nonce !== first.nonce + i)) return refuse("bundle-not-consecutive");
    if (new Set(intents.map((intent) => intent.attemptId)).size !== intents.length) {
      return refuse("bundle-attempts-not-distinct");
    }
    const account = findAccount(this.parts.config, first.account);
    const key = this.parts.keys.get(first.account);
    if (account === undefined || key === undefined) return refuse("unknown-account");
    const chain = findChain(account, first.chainId);
    if (chain === undefined) return refuse("unknown-chain");
    if (intents.some((intent) => intent.maxPriorityFeePerGas > intent.maxFeePerGas)) {
      return refuse("fees-inconsistent");
    }
    return { account, chain, key };
  }

  /**
   * Section 5: no ledger, no chain, no ceiling. Counted: a slot is reserved
   * before the key is asked and given back if no signature came of it.
   * Recorded afterwards if possible, within WAY_OUT_RECORD_BUDGET_MS, before
   * the answer is sent.
   */
  private async signWayOut(
    intent: Intent,
    kind: WayOutKind,
    account: AccountConfig,
    chain: ChainConfig,
    key: SigningKey,
  ): Promise<Signed | Refusal> {
    const slot = this.wayOutCount.reserve(account.address, chain.chainId, chain.wayOutMaxPerHour);
    if ("freeAt" in slot) {
      const freeAt = slot.freeAt.toISOString();
      this.parts.logger.warn("way-out-count-reached", {
        account: account.id,
        chainId: chain.chainId,
        nonce: intent.nonce,
        kind,
        maxPerHour: chain.wayOutMaxPerHour,
        freeAt,
      });
      return refuse("way-out-count-reached", `Limit: ${chain.wayOutMaxPerHour} per hour; the next one is free at ${freeAt}.`);
    }
    let signed: SignedTransaction | Refusal | undefined;
    try {
      signed = await this.askKey(key, account, intent);
    } finally {
      if (signed === undefined || isRefusal(signed)) this.wayOutCount.release(slot);
    }
    if (isRefusal(signed)) return signed;
    this.logSigned(`way-out:${kind}`, account, intent.chainId, intent.nonce, signed.hash);
    try {
      await recordWayOutWithin(
        this.parts.ledgerStore,
        {
          address: account.address,
          chainId: intent.chainId,
          nonce: intent.nonce,
          kind,
          signed,
          signedAt: this.parts.now().toISOString(),
        },
        WAY_OUT_RECORD_BUDGET_MS,
      );
    } catch (error) {
      this.parts.logger.warn("way-out-not-recorded", {
        account: account.id,
        chainId: intent.chainId,
        nonce: intent.nonce,
        hash: signed.hash,
        error: error instanceof Error ? error.message : "unknown",
      });
    }
    return toSigned([intent], [signed]);
  }

  private async askKey(key: SigningKey, account: AccountConfig, intent: Intent): Promise<SignedTransaction | Refusal> {
    try {
      return await signTransaction(key, account.address, unsignedTransaction(intent));
    } catch (error) {
      if (error instanceof SignatureNotRecoverable) return refuse("signature-not-recoverable");
      if (error instanceof KeyUnavailable) {
        this.parts.logger.warn("key-unavailable", { account: account.id, error: error.message });
        return refuse("key-unavailable");
      }
      throw error;
    }
  }

  private logSigned(kind: string, account: AccountConfig, chainId: number, nonce: number, hash: Hex): void {
    this.parts.logger.info("signed", { kind, account: account.id, chainId, nonce, hash });
  }
}

function toSigned(intents: readonly Intent[], transactions: readonly SignedTransaction[]): Signed {
  return {
    result: "signed",
    transactions: transactions.map((transaction, i) => ({
      nonce: (intents[i] as Intent).nonce,
      hash: transaction.hash,
      raw: transaction.raw,
    })),
  };
}
