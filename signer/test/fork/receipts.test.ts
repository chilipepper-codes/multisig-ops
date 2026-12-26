// A reverted buy's receipt on a fork (ADR-003 section 5 and "To verify at
// build": "how each first chain's node reports a reverted swap in its
// receipt (the status field and its value), read on the fork; the credit
// rests on it").
//
// For one vector of each first chain (Robinhood Chain and Base), on a local
// anvil loaded with its committed state (no fork URL, no key, no network):
//   1. the signer's own ledger rules (NeverSendTwice on the in-memory store)
//      claim a buy of the real router's calldata from the anvil test wallet,
//      debited $600 of a $1,000 budget; the key (anvil key 0, as the fake
//      KMS holds it) signs it, then a fee bump of it at the same nonce;
//   2. both are broadcast; the bump replaces the first in anvil's pool, and
//      the block is mined after the swap's deadline, so the deployed router
//      reverts it (its deadline check comes first; on the Aerodrome vector
//      the wallet also holds none of the token in). A slippage revert is not
//      staged: the status field does not depend on why a call reverted;
//   3. the receipts are read raw over JSON-RPC: the bump's has status "0x0",
//      the first signature has none (null); a transaction that succeeded
//      (a cancel, the wallet to itself) has status "0x1";
//   4. the signer's receipt reader reads them as reverted, unknown and
//      success, and a second buy of $600, which fits only if the first is
//      credited, is claimed: the first debit is credited with the bump's hash.
// Everything reaches 127.0.0.1 only (localFetch).

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import type { Hex } from "viem";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { JsonRpcNonceReader } from "../../src/chain/nonce-reader.js";
import { JsonRpcReceiptReader, readReceiptStatus } from "../../src/chain/receipt-reader.js";
import { unsignedTransaction, type Intent } from "../../src/intent.js";
import { BUDGETS, budgetId, decodeBudget } from "../../src/ledger/budget-record.js";
import { isRefusal } from "../../src/refusal.js";
import { NeverSendTwice } from "../../src/rules/never-send-twice.js";
import { signTransaction, type SignedTransaction } from "../../src/signing/sign-transaction.js";
import { readSwap } from "../../src/templates/templates.js";
import { ANVIL_KEY_0 } from "../support/anvil.js";
import { FakeKey } from "../support/fake-key.js";
import { MemoryStore } from "../support/memory-store.js";
import { anvilBinary, localFetch, startAnvil, type RunningAnvil } from "./anvil.js";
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

/** One vector of each first chain. */
const CHAINS = ["robinhood-v4-native-in", "base-aerodrome-1"] as const;
const USD = 10n ** 6n;
const BUDGET = { dollars: 1_000n, windowSeconds: 86_400 };
const NOW = new Date("2026-12-15T12:00:00Z");
const ran = new Set<string>();

describe.skipIf(binary === null && !inCi).each(CHAINS.map((name) => [name] as const))("a reverted buy on %s's fork", (name) => {
  const vector = FORK_VECTORS.find((v) => v.name === name);
  if (vector === undefined) throw new Error(`no fork vector ${name}`);
  const transaction = transactions.find((t) => t.hash === vector.hash) as VectorTransaction;
  let anvil: RunningAnvil | undefined;
  let directory: string | undefined;

  beforeAll(async () => {
    const file = JSON.parse(gunzipSync(readFileSync(join(STATES, `${name}.json.gz`))).toString("utf8")) as { state: ForkState };
    directory = mkdtempSync(join(tmpdir(), "signer-receipts-"));
    const stateFile = join(directory, "state.json");
    writeFileSync(stateFile, JSON.stringify(toAnvilState(file.state)));
    anvil = await startAnvil(loadStateArgs(stateFile, file.state));
  });

  afterAll(async () => {
    await anvil?.stop();
    if (directory !== undefined) rmSync(directory, { recursive: true, force: true });
  });

  it("reports it with status 0x0, a replaced signature with no receipt, and a success with 0x1; the credit follows", async () => {
    const url = (anvil as RunningAnvil).url;
    const rpc = async (method: string, params: unknown[]): Promise<unknown> => {
      const response = await fetchLocal(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      });
      const body = (await response.json()) as { result?: unknown; error?: { message: string } };
      if (body.error !== undefined) throw new Error(`${method}: ${body.error.message}`);
      return body.result;
    };
    const chainId = vector.chainId;
    const endpoints = new Map([[chainId, url]]);
    const receipts = new JsonRpcReceiptReader(endpoints, fetchLocal);
    const store = new MemoryStore();
    const rules = new NeverSendTwice(store, new JsonRpcNonceReader(endpoints, fetchLocal), receipts, () => NOW);
    const key = new FakeKey(ANVIL_KEY_0);

    await rpc("anvil_setCode", [TEST_WALLET, "0x"]);
    await rpc("anvil_setBalance", [TEST_WALLET, "0x3635c9adc5dea00000"]); // 1,000 ether, for gas and the swap
    const router = routerOf(chainId, transaction.to);
    if (router === undefined) throw new Error("no router");
    const data = rewriteSender(withoutTrailingBytes(transaction.input, router), transaction.from, TEST_WALLET);
    const value = BigInt(transaction.value);
    const reading = readSwap({ to: router.address, data, value }, TEST_WALLET, router);
    if (isRefusal(reading)) throw new Error(`the template refuses it: ${reading.rule}`);
    const nonce = Number(BigInt((await rpc("eth_getTransactionCount", [TEST_WALLET, "latest"])) as Hex));

    // 1. The buy, claimed and debited, signed; then its fee bump.
    const intent: Intent = {
      attemptId: "buy-1",
      account: "trading",
      chainId,
      to: router.address,
      data,
      value,
      gas: 3_000_000n,
      maxFeePerGas: 100_000_000_000n,
      maxPriorityFeePerGas: 1_000_000_000n,
      nonce,
    };
    const bump: Intent = { ...intent, maxFeePerGas: 200_000_000_000n, maxPriorityFeePerGas: 2_000_000_000n };
    const signThrough = async (asked: Intent, debit?: { microDollars: bigint; budget: typeof BUDGET }): Promise<SignedTransaction> => {
      const claim = await rules.claim(TEST_WALLET, chainId, [asked], { ...(debit === undefined ? {} : { budgetDebit: debit }), swapDeadline: reading.deadline });
      if (isRefusal(claim)) throw new Error(`refused: ${claim.rule}`);
      const signed = await signTransaction(key, TEST_WALLET, unsignedTransaction(asked));
      const stored = await rules.complete(claim, new Map([[0, signed]]));
      if (isRefusal(stored)) throw new Error(`refused: ${stored.rule}`);
      return signed;
    };
    const first = await signThrough(intent, { microDollars: 600n * USD, budget: BUDGET });
    const bumped = await signThrough(bump);

    // 2. Both broadcast; mined after the swap's deadline.
    await rpc("eth_sendRawTransaction", [first.raw]);
    await rpc("eth_sendRawTransaction", [bumped.raw]);
    await rpc("evm_setNextBlockTimestamp", [Number(reading.deadline + 1n)]);
    await rpc("evm_mine", []);

    // 3. The receipts, raw.
    const reverted = (await rpc("eth_getTransactionReceipt", [bumped.hash])) as Record<string, unknown>;
    expect(reverted).toMatchObject({ transactionHash: bumped.hash, status: "0x0" });
    expect(typeof reverted.blockNumber).toBe("string");
    expect(await rpc("eth_getTransactionReceipt", [first.hash])).toBeNull();
    expect(BigInt((await rpc("eth_getTransactionCount", [TEST_WALLET, "latest"])) as Hex)).toBe(BigInt(nonce + 1));

    const cancel = await signTransaction(key, TEST_WALLET, {
      ...unsignedTransaction({ ...intent, to: TEST_WALLET, data: "0x", value: 0n, gas: 21_000n }),
      nonce: nonce + 1,
    });
    await rpc("eth_sendRawTransaction", [cancel.raw]);
    await rpc("evm_mine", []);
    expect(await rpc("eth_getTransactionReceipt", [cancel.hash])).toMatchObject({ transactionHash: cancel.hash, status: "0x1" });

    // 4. The signer's reader, and the credit.
    expect(readReceiptStatus(bumped.hash, reverted)).toBe("reverted");
    expect(await receipts.receiptStatuses(chainId, [bumped.hash, first.hash, cancel.hash])).toEqual(["reverted", null, "success"]);

    // The same swap again, a new attempt: its first nonce is consumed on chain, so it may be claimed.
    const second: Intent = { ...intent, attemptId: "buy-2", nonce: nonce + 2 };
    const claim = await rules.claim(TEST_WALLET, chainId, [second], {
      budgetDebit: { microDollars: 600n * USD, budget: BUDGET },
      swapDeadline: reading.deadline,
    });
    expect(claim).not.toHaveProperty("rule");
    const budget = decodeBudget(store.documents.get(`${BUDGETS}/${budgetId(TEST_WALLET, chainId)}`)?.data ?? {});
    expect(budget.map((d) => [d.attemptId, d.outcome])).toEqual([
      ["buy-1", { state: "credited", hash: bumped.hash }],
      ["buy-2", { state: "open" }],
    ]);
    ran.add(name);
  }, 120_000);
});

describe("the receipts' fork run", () => {
  it.runIf(inCi || binary !== null)("ran on each first chain", () => {
    expect([...ran].sort()).toEqual([...CHAINS].sort());
  });
});
