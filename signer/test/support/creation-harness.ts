// A test instance with two accounts: `trading`, which has its key, and
// `new-wallet`, which is being created, on the fake KMS over its REST client.

import type { Server } from "node:http";
import { hexToBytes, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { parseConfig } from "../../src/config.js";
import type { WalletCreation, CreationView } from "../../src/creation/wallet-creation.js";
import { wrapPrivateKey } from "../../src/creation/wrap-private-key.js";
import { KmsRestCreation } from "../../src/kms/kms-rest-creation.js";
import { KmsRestKey } from "../../src/kms/kms-rest.js";
import { isRefusal, type Refusal } from "../../src/refusal.js";
import type { SignerService } from "../../src/service.js";
import { start } from "../../src/start.js";
import { ANVIL_KEY_0, ANVIL_KEY_2 } from "./anvil.js";
import { FakeChain, FakeChainCaller, FakeReceipts, fakeCallers } from "./fakes.js";
import { staticToken } from "./fake-fetch.js";
import { FakeKey } from "./fake-key.js";
import { CRYPTO_KEY, FakeKms } from "./fake-kms.js";
import { RecordingLogger, testConfigJson } from "./harness.js";
import { MemoryStore } from "./memory-store.js";
import { testPolicy } from "./test-policy.js";

type Json = Record<string, unknown>;

/** The new wallet's part of the configuration: being created, or pinned as the owner does afterwards. */
export type NewWallet = { kmsCryptoKey: string } | { address: string; kmsKeyVersion: string };

export interface CreationHarness {
  readonly service: SignerService;
  readonly server: Server;
  readonly kms: FakeKms;
  readonly store: MemoryStore;
  readonly logger: RecordingLogger;
  readonly creation: WalletCreation;
  advance(ms: number): void;
}

/** Pass `kms` and `store` to redeploy on the same key and ledger, and `newWallet` when the configuration changed. */
export async function creationHarness(
  options: { kms?: FakeKms; store?: MemoryStore; newWallet?: NewWallet } = {},
): Promise<CreationHarness> {
  const { kms = new FakeKms(), store = new MemoryStore(), newWallet = { kmsCryptoKey: CRYPTO_KEY } } = options;
  const json = testConfigJson();
  const [trading] = json.accounts as [Json];
  json.accounts = [trading, { id: "new-wallet", kind: "trading-wallet", chains: trading.chains, ...newWallet }];
  const logger = new RecordingLogger();
  const { service, server } = await start({
    config: parseConfig(json),
    keyFor: (account) => (account.id === "trading" ? new FakeKey(ANVIL_KEY_0) : new KmsRestKey(account.kmsKeyVersion, staticToken, kms.fetch)),
    creationKmsFor: (account) => new KmsRestCreation(account.kmsCryptoKey, staticToken, kms.fetch),
    ledgerStore: store,
    chainNonces: new FakeChain(),
    chainCaller: new FakeChainCaller(),
    chainReceipts: new FakeReceipts(),
    callers: fakeCallers,
    logger,
    policyFor: () => testPolicy(),
    now: () => kms.clock.now,
  });
  return {
    service,
    server,
    kms,
    store,
    logger,
    get creation() {
      const creation = service.creation("new-wallet");
      if (creation === undefined || isRefusal(creation)) throw new Error("new-wallet is not being created");
      return creation;
    },
    advance: (ms) => {
      kms.clock.now = new Date(kms.clock.now.getTime() + ms);
    },
  };
}

export function created(result: CreationView | Refusal): CreationView {
  if (isRefusal(result)) throw new Error(`refused: ${result.rule}`);
  return result;
}

/** A key wrapped as the browser does it, to the account's active import job. */
export async function wrapped(h: CreationHarness, privateKey: Hex = ANVIL_KEY_2): Promise<Uint8Array> {
  const pem = created(await h.creation.importJob()).importJob?.publicKeyPem;
  if (typeof pem !== "string") throw new Error("no active import job");
  return Buffer.from(await wrapPrivateKey(hexToBytes(privateKey), hexToBytes(privateKeyToAccount(privateKey).publicKey), pem), "base64");
}
