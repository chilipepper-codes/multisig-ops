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
import { FakeChain, fakeCallers, ENGINE } from "./fakes.js";
import { FakeKey } from "./fake-key.js";
import {
  CHAIN,
  CHAIN_WITHOUT_DESTINATION,
  DESTINATION,
  FEE_CEILING,
  TRADE_GAS_CAP,
  WALLET,
  WAY_OUT_FEE_CEILING,
  WAY_OUT_GAS_CAP,
} from "./intents.js";
import { MemoryStore } from "./memory-store.js";

export * from "./intents.js";

const FEE_BOUNDS = {
  tradeMaxFeePerGasWei: FEE_CEILING.toString(),
  tradeMaxGas: TRADE_GAS_CAP.toString(),
  wayOutMaxFeePerGasWei: WAY_OUT_FEE_CEILING.toString(),
  wayOutMaxGas: WAY_OUT_GAS_CAP.toString(),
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
            nodeEndpointSecret: "signer-node-anvil",
          },
          {
            chainId: CHAIN_WITHOUT_DESTINATION,
            name: "base",
            destinations: [],
            ...FEE_BOUNDS,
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
  readonly logger: RecordingLogger;
  readonly server: Server;
}

export async function harness(policy?: AccountPolicy): Promise<Harness> {
  const key = new FakeKey(ANVIL_KEY_0, ANVIL_KEY_2);
  const store = new MemoryStore();
  const chain = new FakeChain();
  const logger = new RecordingLogger();
  const { service, server } = await start({
    config: TEST_CONFIG,
    keyFor: () => key,
    ledgerStore: store,
    chainNonces: chain,
    callers: fakeCallers,
    logger,
    ...(policy === undefined ? {} : { policyFor: () => policy }),
    now: () => new Date("2026-12-10T12:00:00Z"),
  });
  return { service, key, store, chain, logger, server };
}

