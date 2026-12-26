// A test instance of the service: anvil key 0 is the trading wallet, anvil
// address 1 its one destination on chain 31337; chain 8453 is configured with
// no destination. Everything is fake or in memory; nothing reaches a network.

import type { Server } from "node:http";
import { parseConfig, type SignerConfig } from "../../src/config.js";
import type { LogFields, Logger } from "../../src/log.js";
import type { AccountPolicy } from "../../src/policy/policy.js";
import type { SignerService } from "../../src/service.js";
import { start } from "../../src/start.js";
import { ANVIL_KEY_0, ANVIL_KEY_2 } from "./anvil.js";
import { FakeChain, FakeChainCaller, FakeReceipts, fakeCallers, ENGINE, noCreationKms } from "./fakes.js";
import { FakeKey } from "./fake-key.js";
import {
  AERO_FACTORY,
  AERO_POOL,
  AERO_ROUTER,
  AERO_TOKEN,
  BUDGET_DOLLARS,
  BUDGET_WINDOW_SECONDS,
  CHAIN,
  CHAIN_WITHOUT_DESTINATION,
  DESTINATION,
  FEE_CEILING,
  HOOKED,
  NATIVE,
  NOW,
  PERMIT2,
  ROUTER,
  TRADE_GAS_CAP,
  USDC,
  V4_HOOKS,
  V4_QUOTER,
  WALLET,
  WAY_OUT_FEE_CEILING,
  WAY_OUT_GAS_CAP,
  REVOKE_ONLY_SPENDER,
  WETH,
  WETH_USDC_PAIR,
} from "./intents.js";
import { MemoryStore } from "./memory-store.js";

export * from "./intents.js";

const FEE_BOUNDS = {
  tradeMaxFeePerGasWei: FEE_CEILING.toString(),
  tradeMaxGas: TRADE_GAS_CAP.toString(),
  wayOutMaxFeePerGasWei: WAY_OUT_FEE_CEILING.toString(),
  wayOutMaxGas: WAY_OUT_GAS_CAP.toString(),
};

/** Chain 31337's trading configuration: both templates, three listed tokens, three reserve assets. */
export function tradeConfigJson(): Record<string, unknown> {
  return {
    routers: [
      { template: "universal-router-2.1.2", address: ROUTER, permit2: PERMIT2 },
      { template: "aerodrome-router", address: AERO_ROUTER, poolFactory: AERO_FACTORY },
    ],
    reserveAssets: [
      { token: USDC, kind: "dollar-stablecoin", decimals: 6 },
      { token: WETH, kind: "ether", decimals: 18 },
      { token: NATIVE, kind: "ether", decimals: 18 },
    ],
    listedTokens: [
      { token: WETH, otherAsset: USDC, pool: { kind: "uniswap-v2", pair: WETH_USDC_PAIR }, toleranceBps: 100 },
      {
        token: HOOKED,
        otherAsset: NATIVE,
        pool: { kind: "uniswap-v4", quoter: V4_QUOTER, fee: 3000, tickSpacing: 60, hooks: V4_HOOKS },
        toleranceBps: 200,
      },
      { token: AERO_TOKEN, otherAsset: USDC, pool: { kind: "aerodrome-v2", pool: AERO_POOL }, toleranceBps: 50 },
    ],
    etherPricedBy: WETH,
    budget: { dollars: BUDGET_DOLLARS.toString(), windowSeconds: BUDGET_WINDOW_SECONDS },
  };
}

/** A chain with nothing to trade: no router, no list, no reserve asset. */
const NO_TRADING = {
  routers: [],
  reserveAssets: [],
  listedTokens: [],
  etherPricedBy: null,
  budget: { dollars: "0", windowSeconds: 3600 },
};

export function testConfigJson(): Record<string, unknown> {
  return {
    instance: "test",
    audience: "https://signer-test.example.run.app",
    callers: [ENGINE],
    firestore: { project: "signer-test-project", database: "(default)" },
    accounts: [
      {
        id: "trading",
        kind: "trading-wallet",
        address: WALLET,
        kmsKeyVersion:
          "projects/signer-test-project/locations/europe-west1/keyRings/signer/cryptoKeys/trading/cryptoKeyVersions/1",
        chains: [
          {
            chainId: CHAIN,
            name: "anvil",
            destinations: [DESTINATION],
            ...FEE_BOUNDS,
            revokeOnlySpenders: [REVOKE_ONLY_SPENDER],
            ...tradeConfigJson(),
            nodeEndpointSecret: "signer-node-anvil",
          },
          {
            chainId: CHAIN_WITHOUT_DESTINATION,
            name: "base",
            destinations: [],
            ...FEE_BOUNDS,
            // No router here: ROUTER is kept for revoking only, so its approvals can still be reset.
            revokeOnlySpenders: [ROUTER],
            ...NO_TRADING,
            nodeEndpointSecret: "signer-node-base",
          },
        ],
      },
    ],
  };
}

export const TEST_CONFIG: SignerConfig = parseConfig(testConfigJson());

export class RecordingLogger implements Logger {
  readonly lines: { event: string; fields: LogFields | undefined }[] = [];
  info(event: string, fields?: LogFields): void {
    this.lines.push({ event, fields });
  }
  warn(event: string, fields?: LogFields): void {
    this.lines.push({ event, fields });
  }
}

export interface Harness {
  readonly service: SignerService;
  readonly key: FakeKey;
  readonly store: MemoryStore;
  readonly chain: FakeChain;
  /** The quote's reads; a fresh one answers the configured pools (fakes.ts). */
  readonly caller: FakeChainCaller;
  /** The receipts a reverted buy's credit reads; none is known until a test sets it. */
  readonly receipts: FakeReceipts;
  readonly logger: RecordingLogger;
  readonly server: Server;
  /** The service's clock: NOW until a test moves it. */
  readonly clock: { now: Date };
}

/**
 * A fresh instance; pass `store` to start a new service on an existing ledger, as after a restart,
 * and `config` when that restart is on a changed configuration.
 */
export async function harness(policy?: AccountPolicy, store: MemoryStore = new MemoryStore(), config: SignerConfig = TEST_CONFIG): Promise<Harness> {
  const key = new FakeKey(ANVIL_KEY_0, ANVIL_KEY_2);
  const clock = { now: NOW };
  const chain = new FakeChain();
  const caller = new FakeChainCaller();
  const receipts = new FakeReceipts();
  const logger = new RecordingLogger();
  const { service, server } = await start({
    config,
    keyFor: () => key,
    creationKmsFor: noCreationKms,
    ledgerStore: store,
    chainNonces: chain,
    chainCaller: caller,
    chainReceipts: receipts,
    callers: fakeCallers,
    logger,
    ...(policy === undefined ? {} : { policyFor: () => policy }),
    now: () => clock.now,
  });
  return { service, key, store, chain, caller, receipts, logger, server, clock };
}

