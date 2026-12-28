// A bundle's transactions replaced one by one, on a fork (ADR-003 section 5:
// "In a bundle each transaction is replaced on its own; replacing the swap
// does not need the approval again").
//
// For one Universal Router vector that pulls an ERC-20 through Permit2 and
// one Aerodrome vector, on a local anvil loaded with its committed state (no
// fork URL, no key, no network, no mining until the test mines):
//   1. the test wallet (anvil key 0) is given the vector's amount in by its
//      real sender, as scenario.ts does;
//   2. the signer itself (start(), the trading wallet's real policy, the fake
//      KMS holding anvil key 0, the in-memory ledger, the fork's node for its
//      reads) signs the bundle: the approvals and the swap at consecutive
//      nonces. The tokens are on no list here, so the swap passes as an
//      unlisted token's sale on its minimum, with no quote;
//   3. the bundle is broadcast and sits in anvil's pool, unmined;
//   4. the signer raises the token approval alone, then (Universal Router)
//      the Permit2 approval alone, then the swap alone, each with higher
//      fees, and each raised transaction is broadcast, replacing the first in
//      the pool;
//   5. one block is mined: every raised transaction lands, in nonce order,
//      none of the first signatures does, and the swap pays the wallet at
//      least its minimum;
//   6. the status read answers both hashes at each nonce, oldest first.
// Everything reaches 127.0.0.1 only (localFetch).

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import { createPublicClient, encodeFunctionData, http, parseAbi, type Hex } from "viem";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { JsonRpcChainCaller } from "../../src/chain/chain-caller.js";
import { JsonRpcNonceReader } from "../../src/chain/nonce-reader.js";
import { JsonRpcReceiptReader } from "../../src/chain/receipt-reader.js";
import type { Intent } from "../../src/intent.js";
import { approvalsFor } from "../../src/policy/approvals.js";
import { isRefusal } from "../../src/refusal.js";
import type { Signed } from "../../src/service.js";
import { start } from "../../src/start.js";
import { readSwap } from "../../src/templates/templates.js";
import { NATIVE } from "../../src/trade-config.js";
import { ANVIL_KEY_0 } from "../support/anvil.js";
import { FakeKey } from "../support/fake-key.js";
import { fakeCallers, noCreationKms } from "../support/fakes.js";
import { RecordingLogger } from "../support/harness.js";
import { MemoryStore } from "../support/memory-store.js";
import { anvilBinary, localFetch, startAnvil, type RunningAnvil } from "./anvil.js";
import { forkConfig } from "./approval-reset.js";
import { loadStateArgs, toAnvilState, type ForkState } from "./fork-state.js";
import { rewriteSender, TEST_WALLET, withoutTrailingBytes, type VectorTransaction } from "./scenario.js";
import { FORK_VECTORS, routerOf } from "./vectors.js";

const realFetch = globalThis.fetch;
const fetchLocal = localFetch(realFetch);
const binary = anvilBinary();
const inCi = Boolean(process.env.CI);
const STATES = fileURLToPath(new URL("./states/", import.meta.url));
const VECTORS = fileURLToPath(new URL("../fixtures/router-vectors.json.gz", import.meta.url));
const transactions = JSON.parse(gunzipSync(readFileSync(VECTORS)).toString("utf8")) as VectorTransaction[];

/** A Universal Router swap of an ERC-20 through Permit2 (two approvals), and an Aerodrome swap (one). */
const VECTORS_RUN = ["robinhood-v4-erc20-in", "base-aerodrome-1"] as const;
const GAS = 3_000_000n;
const ERC20 = parseAbi([
  "function balanceOf(address) view returns (uint256)",
  "function transfer(address to, uint256 amount) returns (bool)",
]);
const ran = new Set<string>();

describe.skipIf(binary === null && !inCi).each(VECTORS_RUN.map((name) => [name] as const))("a bundle replaced part by part on %s's fork", (name) => {
  const vector = FORK_VECTORS.find((v) => v.name === name);
  if (vector === undefined) throw new Error(`no fork vector ${name}`);
  const transaction = transactions.find((t) => t.hash === vector.hash) as VectorTransaction;
  let anvil: RunningAnvil | undefined;
  let directory: string | undefined;

  beforeAll(async () => {
    const file = JSON.parse(gunzipSync(readFileSync(join(STATES, `${name}.json.gz`))).toString("utf8")) as { state: ForkState };
    directory = mkdtempSync(join(tmpdir(), "signer-replacement-"));
    const stateFile = join(directory, "state.json");
    writeFileSync(stateFile, JSON.stringify(toAnvilState(file.state)));
    anvil = await startAnvil(loadStateArgs(stateFile, file.state));
  });

  afterAll(async () => {
    await anvil?.stop();
    if (directory !== undefined) rmSync(directory, { recursive: true, force: true });
  });

  it("lands the raised approvals and the raised swap in order, and the swap pays out", async () => {
    const url = (anvil as RunningAnvil).url;
    const client = createPublicClient({ transport: http(url, { fetchFn: fetchLocal, timeout: 300_000 }) });
    const rpc = (method: string, params: unknown[]): Promise<unknown> => client.request({ method, params } as never);
    const chainId = vector.chainId;
    const router = routerOf(chainId, transaction.to);
    if (router === undefined) throw new Error("no router");
    const pinned = await client.getBlock({ blockTag: "latest" });

    // 1. The wallet: no code, ether for gas, and the amount in from the real sender.
    await rpc("anvil_setCode", [TEST_WALLET, "0x"]);
    await rpc("anvil_setBalance", [TEST_WALLET, "0x3635c9adc5dea00000"]); // 1,000 ether
    const data = rewriteSender(withoutTrailingBytes(transaction.input, router), transaction.from, TEST_WALLET);
    const value = BigInt(transaction.value);
    const reading = readSwap({ to: router.address, data, value }, TEST_WALLET, router);
    if (isRefusal(reading)) throw new Error(`the template refuses it: ${reading.rule}`);
    if (reading.tokenIn === NATIVE) throw new Error("this test needs an ERC-20 in");
    await rpc("anvil_impersonateAccount", [transaction.from]);
    await rpc("anvil_setBalance", [transaction.from, "0xde0b6b3a7640000"]);
    await rpc("eth_sendTransaction", [
      {
        from: transaction.from,
        to: reading.tokenIn,
        data: encodeFunctionData({ abi: ERC20, functionName: "transfer", args: [TEST_WALLET, reading.amountIn] }),
        gas: `0x${GAS.toString(16)}`,
      },
    ]);
    await rpc("evm_setNextBlockTimestamp", [Number(pinned.timestamp + 1n)]);
    await rpc("evm_mine", []);
    await rpc("anvil_stopImpersonatingAccount", [transaction.from]);

    // 2. The signer, on the fork's node. Its clock is a minute before the
    //    swap's deadline: the policy holds the deadline to at most an hour ahead.
    const endpoints = new Map([[chainId, url]]);
    const { account } = forkConfig(chainId);
    const store = new MemoryStore();
    const key = new FakeKey(ANVIL_KEY_0);
    const { service } = await start({
      config: { instance: "fork", audience: "https://signer-fork.invalid", callers: [], firestore: { project: "fork", database: "(default)" }, accounts: [account], accountsBeingCreated: [] },
      keyFor: () => key,
      creationKmsFor: noCreationKms,
      ledgerStore: store,
      chainNonces: new JsonRpcNonceReader(endpoints, fetchLocal),
      chainCaller: new JsonRpcChainCaller(endpoints, fetchLocal),
      chainReceipts: new JsonRpcReceiptReader(endpoints, fetchLocal),
      callers: fakeCallers,
      logger: new RecordingLogger(),
      now: () => new Date(Number(reading.deadline - 60n) * 1000),
    });

    const nonce = await client.getTransactionCount({ address: TEST_WALLET });
    const block = await client.getBlock({ blockTag: "latest" });
    const baseFee = block.baseFeePerGas ?? 0n;
    const fees = { maxFeePerGas: baseFee * 2n + 1_000_000_000n, maxPriorityFeePerGas: 1_000_000_000n };
    const raised = { maxFeePerGas: fees.maxFeePerGas * 2n, maxPriorityFeePerGas: fees.maxPriorityFeePerGas * 2n };
    const calls = [...(approvalsFor(reading, router) ?? []), { to: router.address, data }];
    const bundle: Intent[] = calls.map((call, i) => ({
      attemptId: i === calls.length - 1 ? "swap" : `approve-${i}`,
      account: "trading",
      chainId,
      to: call.to,
      data: call.data.toLowerCase() as Hex,
      value: i === calls.length - 1 ? value : 0n,
      gas: GAS,
      ...fees,
      nonce: nonce + i,
    }));
    const sign = async (intents: readonly Intent[]): Promise<Signed> => {
      const result = await service.sign(intents);
      if (result.result !== "signed") throw new Error(`refused: ${result.rule} ${result.reason}`);
      return result;
    };
    const first = await sign(bundle);
    expect(first.transactions).toHaveLength(router.template === "aerodrome-router" ? 2 : 3);

    // 3. The bundle, broadcast, unmined.
    for (const signed of first.transactions) await rpc("eth_sendRawTransaction", [signed.raw]);

    // 4. Each part raised alone, in order, and broadcast over the first.
    const latest: Hex[] = [];
    for (const intent of bundle) {
      const replaced = await sign([{ ...intent, ...raised }]);
      const signed = replaced.transactions[0];
      if (signed === undefined) throw new Error("nothing signed");
      expect(signed.hash).not.toBe(first.transactions[latest.length]?.hash);
      await rpc("eth_sendRawTransaction", [signed.raw]);
      latest.push(signed.hash);
    }

    // 5. One block: the raised transactions land in order, the first ones do not.
    const balanceOut = (): Promise<bigint> =>
      reading.tokenOut === NATIVE
        ? client.getBalance({ address: TEST_WALLET })
        : client.readContract({ address: reading.tokenOut, abi: ERC20, functionName: "balanceOf", args: [TEST_WALLET] });
    const outBefore = await balanceOut();
    await rpc("evm_setNextBlockTimestamp", [Number(pinned.timestamp + 2n)]);
    await rpc("evm_mine", []);
    const receipts = await Promise.all(latest.map((hash) => client.getTransactionReceipt({ hash })));
    expect(receipts.map((receipt) => receipt.status)).toEqual(latest.map(() => "success"));
    expect(new Set(receipts.map((receipt) => receipt.blockNumber)).size).toBe(1);
    expect(receipts.map((receipt) => receipt.transactionIndex)).toEqual([...receipts.map((r) => r.transactionIndex)].sort((a, b) => a - b));
    for (const signed of first.transactions) {
      expect(await rpc("eth_getTransactionReceipt", [signed.hash])).toBeNull();
    }
    const gasPaid = receipts.reduce((sum, receipt) => sum + receipt.gasUsed * receipt.effectiveGasPrice, 0n);
    const received = (await balanceOut()) - outBefore + (reading.tokenOut === NATIVE ? gasPaid : 0n);
    expect(received).toBeGreaterThanOrEqual(reading.minimumOut);
    expect(received).toBeGreaterThan(0n);
    expect(await client.getTransactionCount({ address: TEST_WALLET })).toBe(nonce + bundle.length);

    // 6. The status read: both hashes at each nonce, oldest first.
    for (const [i, intent] of bundle.entries()) {
      const status = await service.nonceStatus("trading", chainId, intent.nonce);
      expect(status).toMatchObject({
        attemptId: intent.attemptId,
        kind: i === bundle.length - 1 ? "swap" : "approval",
        signedHashes: [first.transactions[i]?.hash, latest[i]],
      });
    }
    ran.add(name);
  }, 120_000);
});

describe("the replacement's fork run", () => {
  it.runIf(inCi || binary !== null)("ran on both routers", () => {
    expect([...ran].sort()).toEqual([...VECTORS_RUN].sort());
  });
});
