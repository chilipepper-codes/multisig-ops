// Builds the service from its parts and checks, before serving anything, that
// every account's key gives the address its configuration names
// (ADR-003 sections 4 and 9). A mismatch, or a key that cannot be read,
// refuses the start. An account being created (section 8) has no key to check:
// the service starts without asking KMS anything about it.

import type { Server } from "node:http";
import type { CallerCheck } from "./auth/caller-check.js";
import type { ChainCaller } from "./chain/chain-caller.js";
import type { ChainNonceReader } from "./chain/nonce-reader.js";
import type { ChainReceiptReader } from "./chain/receipt-reader.js";
import type { AccountBeingCreated, AccountConfig, SignerConfig } from "./config.js";
import type { CreationKms } from "./creation/creation-kms.js";
import { WalletCreation } from "./creation/wallet-creation.js";
import { createSignerServer } from "./http/server.js";
import { addressOfPublicKey, parseSecp256k1Pem } from "./kms/public-key.js";
import type { SigningKey } from "./kms/signing-key.js";
import type { LedgerStore } from "./ledger/store.js";
import type { Logger } from "./log.js";
import { policies } from "./policy/policies.js";
import type { AccountPolicy } from "./policy/policy.js";
import { NeverSendTwice } from "./rules/never-send-twice.js";
import { SignerService } from "./service.js";

export interface StartParts {
  readonly config: SignerConfig;
  /** The key of each account, by account id. */
  readonly keyFor: (account: AccountConfig) => SigningKey;
  /** Cloud KMS as the creation of an account needs it. */
  readonly creationKmsFor: (account: AccountBeingCreated) => CreationKms;
  readonly ledgerStore: LedgerStore;
  readonly chainNonces: ChainNonceReader;
  /** The quote's reads (section 6), through the same node endpoints. */
  readonly chainCaller: ChainCaller;
  /** A reverted buy's receipts (section 5), through the same node endpoints. */
  readonly chainReceipts: ChainReceiptReader;
  readonly callers: CallerCheck;
  readonly logger: Logger;
  /** Tests pass their own; the service uses the policy of the account's kind. */
  readonly policyFor?: (account: AccountConfig) => AccountPolicy;
  readonly now?: () => Date;
}

export class StartRefused extends Error {}

export async function start(parts: StartParts): Promise<{ server: Server; service: SignerService }> {
  const keys = new Map<string, SigningKey>();
  for (const account of parts.config.accounts) {
    const key = parts.keyFor(account);
    let derived: string;
    try {
      derived = addressOfPublicKey(parseSecp256k1Pem(await key.publicKeyPem()));
    } catch (error) {
      throw new StartRefused(
        `account ${account.id}: the key's public key could not be read (${error instanceof Error ? error.message : "unknown"})`,
      );
    }
    if (derived.toLowerCase() !== account.address.toLowerCase()) {
      throw new StartRefused(`account ${account.id}: the key gives ${derived}, the configuration names ${account.address}`);
    }
    keys.set(account.id, key);
  }

  const now = parts.now ?? (() => new Date());
  const creations = new Map(
    parts.config.accountsBeingCreated.map((account) => [
      account.id,
      new WalletCreation({
        account,
        instance: parts.config.instance,
        kms: parts.creationKmsFor(account),
        ledgerStore: parts.ledgerStore,
        logger: parts.logger,
        now,
      }),
    ]),
  );
  const kinds = policies({ chain: parts.chainCaller, now });
  const service = new SignerService({
    config: parts.config,
    keys,
    creations,
    policyFor: parts.policyFor ?? ((account) => kinds[account.kind]),
    neverSendTwice: new NeverSendTwice(parts.ledgerStore, parts.chainNonces, parts.chainReceipts, now),
    ledgerStore: parts.ledgerStore,
    chainReceipts: parts.chainReceipts,
    logger: parts.logger,
    now,
  });
  parts.logger.info("started", {
    instance: parts.config.instance,
    accounts: parts.config.accounts.map((account) => `${account.id}=${account.address}`).join(","),
    ...(creations.size === 0 ? {} : { beingCreated: [...creations.keys()].join(",") }),
  });
  return { server: createSignerServer(service, parts.callers, parts.logger), service };
}
