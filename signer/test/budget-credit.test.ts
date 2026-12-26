// A buy that reverted gets its budget back (ADR-003 section 5, 2026-12-15;
// ADR-002 D27), through the service with the trading wallet's policy, on the
// in-memory ledger and the fake node's receipts (FakeReceipts). The budget is
// $1,000 a day; a buy of USDC for MEME is valued at par.
//
// The credit's must-fail list (ADR-003, "Tests") is the describe block of
// that name: each item is its own test. The receipts' real shape is read on
// a fork in test/fork/receipts.test.ts.

import type { Hex } from "viem";
import { describe, expect, it, vi } from "vitest";
import type { Intent } from "../src/intent.js";
import { BUDGETS, budgetId, decodeBudget, encodeBudget, OPEN } from "../src/ledger/budget-record.js";
import {
  ATTEMPT_INDEX,
  attemptIndexId,
  claimFromIntent,
  decodeClaim,
  encodeClaim,
  encodeIndex,
  NONCE_CLAIMS,
  nonceClaimId,
  withSigned,
} from "../src/ledger/records.js";
import { JsonRpcReceiptReader } from "../src/chain/receipt-reader.js";
import type { Fetch } from "../src/google/http.js";
import {
  LOOKUP_TIME_LIMIT_MS,
  lookUpOpenDebits,
  MAX_DEBITS_LOOKED_UP,
  MAX_RECEIPT_READS,
  receiptReads,
} from "../src/rules/budget.js";
import type { Signed } from "../src/service.js";
import { CHAIN, harness, MEME, NOW, ROUTER, trade, USDC, WALLET, type Harness } from "./support/harness.js";
import { execute, urBundle, v2Input } from "./support/swaps.js";

const USD = 10n ** 6n;
const STRANGER: Hex = `0x${"99".repeat(32)}`;
const higher = { maxFeePerGas: 3_000_000_000n, maxPriorityFeePerGas: 1_500_000_000n };

/**
 * A buy of MEME with `dollars` of USDC, through the listed universal router;
 * its minimum is its nonce, so that buys at two nonces are two transactions.
 */
function buy(attemptId: string, nonce: number, dollars: bigint, overrides: Partial<Intent> = {}): Intent {
  const data = execute("0x08", [v2Input({ path: [USDC, MEME], amountIn: dollars * USD, amountOutMin: BigInt(nonce) })]);
  return trade({ attemptId, nonce, to: ROUTER, data, ...overrides });
}

async function signed(h: Harness, intents: readonly Intent[]): Promise<Signed> {
  const result = await h.service.sign(intents);
  if (result.result !== "signed") throw new Error(`refused: ${result.rule}`);
  return result;
}

/** The hash of the last transaction signed: the swap's. */
async function signedHash(h: Harness, intents: readonly Intent[]): Promise<Hex> {
  return (await signed(h, intents)).transactions.at(-1)?.hash as Hex;
}

function debits(h: Harness) {
  const document = h.store.documents.get(`${BUDGETS}/${budgetId(WALLET, CHAIN)}`);
  return document === undefined ? [] : decodeBudget(document.data);
}

function budgetDocument(h: Harness) {
  return h.store.documents.get(`${BUDGETS}/${budgetId(WALLET, CHAIN)}`);
}

async function left(h: Harness): Promise<string | null | undefined> {
  return (await h.service.account("trading"))?.chains[0]?.budget.leftMicroDollars;
}

describe("a buy that reverted", () => {
  it("gets its budget back on a receipt from the node that says it reverted, and the debit stays with the hash that proved it", async () => {
    const h = await harness();
    const hash = await signedHash(h, [buy("a", 7, 600n)]);
    h.receipts.set(hash, "reverted");
    expect(await h.service.sign([buy("b", 8, 600n)])).toMatchObject({ result: "signed" });
    expect(debits(h)).toEqual([
      { attemptId: "a", at: NOW.toISOString(), microDollars: 600n * USD, outcome: { state: "credited", hash } },
      { attemptId: "b", at: NOW.toISOString(), microDollars: 600n * USD, outcome: OPEN },
    ]);
  });

  it("is credited from a bundle: the swap's receipt, read through the attempt's nonce", async () => {
    const h = await harness();
    const data = execute("0x08", [v2Input({ path: [USDC, MEME], amountIn: 600n * USD, amountOutMin: 1n })]);
    const hash = await signedHash(h, urBundle(USDC, 600n * USD, data));
    h.receipts.set(hash, "reverted");
    expect(await h.service.sign([buy("b", 10, 600n)])).toMatchObject({ result: "signed" });
    expect(debits(h)[0]?.outcome).toEqual({ state: "credited", hash });
  });

  it("is looked up only before a buy: a sale, or a buy asked again, reads no receipt", async () => {
    const h = await harness();
    const first = buy("a", 7, 100n);
    await signed(h, [first]);
    await signed(h, [first]);
    const sale = execute("0x08", [v2Input({ path: [MEME, USDC], amountIn: 5n, amountOutMin: 1n })]);
    await signed(h, [trade({ attemptId: "s", nonce: 8, to: ROUTER, data: sale })]);
    expect(h.receipts.reads).toEqual([]);
  });
});

describe("the credit's must-fail list", () => {
  it("gives no credit for a transaction the node does not know (no receipt)", async () => {
    const h = await harness();
    await signedHash(h, [buy("a", 7, 600n)]);
    expect(await h.service.sign([buy("b", 8, 600n)])).toMatchObject({ rule: "budget-exceeded" });
    expect(h.receipts.reads).toHaveLength(1);
  });

  it("gives no credit for a receipt that says the buy landed, and closes its debit for good", async () => {
    const h = await harness();
    const hash = await signedHash(h, [buy("a", 7, 600n)]);
    h.receipts.set(hash, "success");
    expect(await h.service.sign([buy("b", 8, 600n)])).toMatchObject({ rule: "budget-exceeded" });
    expect(await signed(h, [buy("c", 8, 300n)])).toMatchObject({ result: "signed" });
    expect(debits(h)[0]?.outcome).toEqual({ state: "landed", hash });
    // Closed: never looked up again, even if the node changed its answer.
    h.receipts.set(hash, "reverted");
    const reads = h.receipts.reads.length;
    expect(await h.service.sign([buy("d", 9, 600n)])).toMatchObject({ rule: "budget-exceeded" });
    expect(h.receipts.reads.slice(reads)).not.toContain(hash);
  });

  it("gives no credit for a hash the signer did not sign for that buy: a stranger's, its own approvals', another buy's", async () => {
    const h = await harness();
    const data = execute("0x08", [v2Input({ path: [USDC, MEME], amountIn: 500n * USD, amountOutMin: 1n })]);
    const bundle = await signed(h, urBundle(USDC, 500n * USD, data));
    const other = await signedHash(h, [buy("other", 10, 400n)]);
    h.receipts.set(STRANGER, "reverted");
    h.receipts.set(bundle.transactions[0]?.hash, "reverted");
    h.receipts.set(bundle.transactions[1]?.hash, "reverted");
    // The other buy's revert credits the other buy only.
    h.receipts.set(other, "reverted");
    expect(await h.service.sign([buy("b", 11, 600n)])).toMatchObject({ rule: "budget-exceeded" });
    expect(await signed(h, [buy("c", 11, 500n)])).toMatchObject({ result: "signed" });
    expect(debits(h).map((d) => [d.attemptId, d.outcome.state])).toEqual([
      ["swap", "open"],
      ["other", "credited"],
      ["c", "open"],
    ]);
    expect(h.receipts.reads).not.toContain(STRANGER);
  });

  it("gives no credit when the attempt's nonce holds another attempt's record, whatever its receipts", async () => {
    const h = await harness();
    await signed(h, [buy("a", 7, 600n)]);
    // The attempt index pointed elsewhere, at a record of another attempt that reverted.
    const elsewhere = withSigned(claimFromIntent(buy("x", 42, 1n), NOW.toISOString()), { raw: "0x02", hash: STRANGER });
    h.store.put(NONCE_CLAIMS, nonceClaimId(WALLET, CHAIN, 42), encodeClaim(elsewhere));
    h.store.put(ATTEMPT_INDEX, attemptIndexId(WALLET, CHAIN, "a"), encodeIndex(42));
    h.receipts.set(STRANGER, "reverted");
    expect(await h.service.sign([buy("b", 8, 600n)])).toMatchObject({ rule: "budget-exceeded" });
    expect(h.receipts.reads).toEqual([]);
  });

  it("gives no credit for a nonce the chain shows consumed with no receipt of ours (a cancel, or break-glass)", async () => {
    const h = await harness();
    await signedHash(h, [buy("a", 7, 600n)]);
    h.chain.count = 8n; // nonce 7 consumed, by a transaction the signer cannot name
    expect(await h.service.sign([buy("b", 8, 600n)])).toMatchObject({ rule: "budget-exceeded" });
    expect(debits(h)[0]?.outcome).toEqual(OPEN);
  });

  it("gives no credit when the receipt cannot be read, and refuses nothing that would have passed without it", async () => {
    const h = await harness();
    const hash = await signedHash(h, [buy("a", 7, 600n)]);
    h.receipts.set(hash, "fails");
    expect(await h.service.sign([buy("b", 8, 600n)])).toMatchObject({ rule: "budget-exceeded" });
    expect(await signed(h, [buy("c", 8, 300n)])).toMatchObject({ result: "signed" });
    h.receipts.fails = true;
    expect(await signed(h, [buy("d", 9, 100n)])).toMatchObject({ result: "signed" });
    expect(debits(h).map((d) => d.outcome.state)).toEqual(["open", "open", "open"]);
  });

  it("gives no credit when the buy's record cannot be read, and refuses nothing for it", async () => {
    const h = await harness();
    const hash = await signedHash(h, [buy("a", 7, 600n)]);
    h.receipts.set(hash, "reverted");
    h.store.put(NONCE_CLAIMS, nonceClaimId(WALLET, CHAIN, 7), { garbage: "yes" });
    expect(await h.service.sign([buy("b", 8, 600n)])).toMatchObject({ rule: "budget-exceeded" });
    expect(await signed(h, [buy("c", 8, 400n)])).toMatchObject({ result: "signed" });
  });

  it("keeps the debit when a fee bump's earlier signature landed and the latest did not", async () => {
    const h = await harness();
    const first = await signedHash(h, [buy("a", 7, 600n)]);
    const latest = await signedHash(h, [buy("a", 7, 600n, higher)]);
    h.receipts.set(first, "success");
    expect(await h.service.sign([buy("b", 8, 600n)])).toMatchObject({ rule: "budget-exceeded" });
    expect(h.receipts.reads).toEqual([latest, first]);
    await signed(h, [buy("c", 8, 100n)]);
    expect(debits(h)[0]?.outcome).toEqual({ state: "landed", hash: first });
  });

  it("gives no credit where the node reports one signature at the nonce landed and another reverted", async () => {
    const h = await harness();
    const first = await signedHash(h, [buy("a", 7, 600n)]);
    const latest = await signedHash(h, [buy("a", 7, 600n, higher)]);
    h.receipts.set(first, "success");
    h.receipts.set(latest, "reverted");
    expect(await h.service.sign([buy("b", 8, 600n)])).toMatchObject({ rule: "budget-exceeded" });
  });

  it("gives no credit for a buy claimed and never signed: there is no transaction to look up", async () => {
    const h = await harness();
    h.key.mode = "fails";
    expect(await h.service.sign([buy("a", 7, 600n)])).toMatchObject({ rule: "key-unavailable" });
    h.key.mode = "low-s";
    expect(await h.service.sign([buy("b", 8, 600n)])).toMatchObject({ rule: "budget-exceeded" });
    expect(h.receipts.reads).toEqual([]);
  });
});

describe("a fee bump", () => {
  it("whose earlier signature reverted is credited by that signature", async () => {
    const h = await harness();
    const first = await signedHash(h, [buy("a", 7, 600n)]);
    await signedHash(h, [buy("a", 7, 600n, higher)]);
    h.receipts.set(first, "reverted");
    expect(await signed(h, [buy("b", 8, 600n)])).toMatchObject({ result: "signed" });
    expect(debits(h)[0]?.outcome).toEqual({ state: "credited", hash: first });
  });
});

describe("a credit is applied once", () => {
  it("across repeated requests: it is not looked up again, and the budget it freed is spent once", async () => {
    const h = await harness();
    const hash = await signedHash(h, [buy("a", 7, 600n)]);
    h.receipts.set(hash, "reverted");
    const second = buy("b", 8, 600n);
    const result = await signed(h, [second]);
    const after = budgetDocument(h);
    // The same request again: the same transaction, no new debit, nothing written.
    expect(await signed(h, [second])).toEqual(result);
    expect(budgetDocument(h)).toEqual(after);
    // A third buy finds the credited debit still credited, not credited twice.
    const reads = h.receipts.reads.length;
    expect(await h.service.sign([buy("c", 9, 600n)])).toMatchObject({ rule: "budget-exceeded" });
    expect(await signed(h, [buy("c", 9, 400n)])).toMatchObject({ result: "signed" });
    expect(h.receipts.reads.slice(reads)).not.toContain(hash);
    expect(debits(h).map((d) => [d.attemptId, d.outcome.state])).toEqual([
      ["a", "credited"],
      ["b", "open"],
      ["c", "open"],
    ]);
  });

  it("across two concurrent buys that both found it: one commits, the other is refused, and sent again meets the first", async () => {
    const h = await harness();
    const hash = await signedHash(h, [buy("a", 7, 600n)]);
    h.receipts.set(hash, "reverted");
    const first = buy("b", 8, 600n);
    const second = buy("c", 9, 600n);
    const results = await Promise.all([h.service.sign([first]), h.service.sign([second])]);
    expect(results.filter((r) => r.result === "signed")).toHaveLength(1);
    expect(results.find((r) => r.result === "refused")).toMatchObject({
      rule: expect.stringMatching(/^(ledger-conflict|budget-exceeded)$/) as unknown,
    });
    const counted = debits(h).filter((d) => d.outcome.state !== "credited");
    expect(counted.reduce((sum, d) => sum + d.microDollars, 0n)).toBe(600n * USD);
    expect(debits(h).filter((d) => d.outcome.state === "credited")).toHaveLength(1);
    const again = results[0].result === "signed" ? second : first;
    expect(await h.service.sign([again])).toMatchObject({ rule: "budget-exceeded" });
  });

  it("when another buy's commit lands between the lookups and this one's commit: refused as a conflict, nothing signed", async () => {
    const h = await harness();
    const hash = await signedHash(h, [buy("a", 7, 600n)]);
    h.receipts.set(hash, "reverted");
    const signCalls = h.key.signCalls;
    h.store.beforeCommit = () => {
      // Another buy spent the credit first.
      h.store.put(
        BUDGETS,
        budgetId(WALLET, CHAIN),
        encodeBudget([
          { attemptId: "a", at: NOW.toISOString(), microDollars: 600n * USD, outcome: { state: "credited", hash } },
          { attemptId: "z", at: NOW.toISOString(), microDollars: 600n * USD, outcome: OPEN },
        ]),
      );
    };
    expect(await h.service.sign([buy("b", 8, 600n)])).toMatchObject({ rule: "ledger-conflict" });
    expect(h.key.signCalls).toBe(signCalls);
    expect(await h.service.sign([buy("b", 8, 600n)])).toMatchObject({ rule: "budget-exceeded" });
  });
});

describe("the account view", () => {
  it("reports the budget a buy would find, crediting a reverted buy, and writes nothing", async () => {
    const h = await harness();
    const hash = await signedHash(h, [buy("a", 7, 600n)]);
    expect(await left(h)).toBe("400000000");
    h.receipts.set(hash, "reverted");
    const before = new Map(h.store.documents);
    const commits = h.store.commits;
    expect(await left(h)).toBe("1000000000");
    expect(h.store.commits).toBe(commits);
    expect(new Map(h.store.documents)).toEqual(before);
    expect(debits(h)[0]?.outcome).toEqual(OPEN);
  });

  it("reports the uncredited budget when the receipts cannot be read", async () => {
    const h = await harness();
    const hash = await signedHash(h, [buy("a", 7, 600n)]);
    h.receipts.set(hash, "reverted");
    h.receipts.fails = true;
    expect(await left(h)).toBe("400000000");
  });
});

describe("records written before the credit", () => {
  it("a nonce record with only its latest signed transaction and a debit with no outcome: credited on that transaction's receipt", async () => {
    const h = await harness();
    const hash = await signedHash(h, [buy("a", 7, 600n)]);
    const recordKey = `${NONCE_CLAIMS}/${nonceClaimId(WALLET, CHAIN, 7)}`;
    const record = h.store.documents.get(recordKey)?.data ?? {};
    h.store.put(NONCE_CLAIMS, nonceClaimId(WALLET, CHAIN, 7), Object.fromEntries(Object.entries(record).filter(([f]) => f !== "signedHashes")));
    h.store.put(BUDGETS, budgetId(WALLET, CHAIN), {
      debits: JSON.stringify([{ attemptId: "a", at: NOW.toISOString(), microDollars: (600n * USD).toString() }]),
    });
    expect(decodeClaim(h.store.documents.get(recordKey)?.data ?? {}).signedHashes).toEqual([hash]);
    h.receipts.set(hash, "reverted");
    expect(await signed(h, [buy("b", 8, 600n)])).toMatchObject({ result: "signed" });
    expect(debits(h)[0]?.outcome).toEqual({ state: "credited", hash });
  });
});

describe("the work per request", () => {
  it(`looks up at most ${MAX_DEBITS_LOOKED_UP} open debits, the newest first`, async () => {
    const h = await harness();
    const hashes: Hex[] = [];
    for (let i = 0; i < MAX_DEBITS_LOOKED_UP + 4; i += 1) hashes.push(await signedHash(h, [buy(`a${i}`, 7 + i, 10n)]));
    // The oldest buy reverted, beyond the bound: not looked up, not credited.
    h.receipts.set(hashes[0], "reverted");
    const reads = h.receipts.reads.length;
    await signed(h, [buy("next", 100, 10n)]);
    const read = h.receipts.reads.slice(reads);
    expect(read).toEqual(hashes.slice(-MAX_DEBITS_LOOKED_UP).reverse());
    expect(debits(h)[0]?.outcome).toEqual(OPEN);
  });

  it(`reads at most ${MAX_RECEIPT_READS} receipts, however many fee bumps a buy had`, async () => {
    const h = await harness();
    for (let i = 0; i < MAX_RECEIPT_READS + 8; i += 1) {
      await signed(h, [buy("a", 7, 600n, { maxFeePerGas: 2_000_000_000n + BigInt(i), maxPriorityFeePerGas: 1_000_000_000n + BigInt(i) })]);
    }
    await h.service.sign([buy("b", 8, 100n)]);
    expect(h.receipts.reads).toHaveLength(MAX_RECEIPT_READS);
  });
});

describe("the reads are shared across the open debits (round robin)", () => {
  it("one hash per debit per pass, the newest debit and each debit's newest hash first, up to the limit", () => {
    const hash = (n: number): Hex => `0x${n.toString(16).padStart(64, "0")}`;
    const debits = [
      { index: 5, newestFirst: [hash(1), hash(2), hash(3)] },
      { index: 4, newestFirst: [hash(4)] },
      { index: 3, newestFirst: [hash(5), hash(6)] },
      { index: 2, newestFirst: [] },
    ];
    expect(receiptReads(debits, 4)).toEqual([
      { index: 5, hash: hash(1) },
      { index: 4, hash: hash(4) },
      { index: 3, hash: hash(5) },
      { index: 5, hash: hash(2) },
    ]);
    expect(receiptReads(debits, 100).map((read) => read.hash)).toEqual([1, 4, 5, 2, 6, 3].map(hash));
    expect(receiptReads([], 32)).toEqual([]);
  });

  it(`a newest buy bumped more than ${MAX_RECEIPT_READS} times does not take every read: an older buy that reverted is credited`, async () => {
    const h = await harness();
    const older = await signedHash(h, [buy("a", 7, 600n)]);
    for (let i = 0; i < MAX_RECEIPT_READS + 8; i += 1) {
      await signed(h, [buy("b", 8, 300n, { maxFeePerGas: 2_000_000_000n + BigInt(i), maxPriorityFeePerGas: 1_000_000_000n + BigInt(i) })]);
    }
    h.receipts.set(older, "reverted");
    const before = h.receipts.reads.length;
    expect(await h.service.sign([buy("c", 9, 600n)])).toMatchObject({ result: "signed" });
    const read = h.receipts.reads.slice(before);
    expect(read).toHaveLength(MAX_RECEIPT_READS);
    expect(read).toContain(older);
    expect(debits(h).map((d) => [d.attemptId, d.outcome.state])).toEqual([
      ["a", "credited"],
      ["b", "open"],
      ["c", "open"],
    ]);
  });
});

describe("one batch per lookup", () => {
  /** A node over JSON-RPC that reports every receipt as reverted, and the given chain id. */
  function node(chainIdHex: string): { fetch: Fetch; methods: string[] } {
    const methods: string[] = [];
    const fetch: Fetch = (_url, init) => {
      const body = JSON.parse(init.body as string) as { method: string; params: unknown[] };
      methods.push(body.method);
      const result =
        body.method === "eth_chainId" ? chainIdHex : { transactionHash: body.params[0], blockNumber: "0x10", status: "0x0" };
      return Promise.resolve(new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result }), { status: 200 }));
    };
    return { fetch, methods };
  }

  async function threeOpenBuys(): Promise<Harness> {
    const h = await harness();
    await signed(h, [buy("a", 7, 100n)]);
    await signed(h, [buy("b", 8, 100n)]);
    await signed(h, [buy("c", 9, 100n)]);
    return h;
  }

  it("asks the node's chain id once for all the receipts of a lookup", async () => {
    const h = await threeOpenBuys();
    const { fetch, methods } = node(`0x${CHAIN.toString(16)}`);
    const reader = new JsonRpcReceiptReader(new Map([[CHAIN, "https://node.invalid"]]), fetch);
    const found = await lookUpOpenDebits(h.store, reader, WALLET, CHAIN, debits(h));
    expect(found.map((d) => d.outcome.state)).toEqual(["credited", "credited", "credited"]);
    expect(methods.filter((m) => m === "eth_chainId")).toHaveLength(1);
    expect(methods.filter((m) => m === "eth_getTransactionReceipt")).toHaveLength(3);
    // Through the service, one batch per buy.
    expect(h.receipts.batches).toBe(2);
  });

  it("credits nothing, and refuses nothing, when a reader throws although it should not", async () => {
    const h = await threeOpenBuys();
    const throwing = { receiptStatuses: () => Promise.reject(new Error("broken reader")) };
    expect(await lookUpOpenDebits(h.store, throwing, WALLET, CHAIN, debits(h))).toEqual(debits(h));
  });

  it("credits nothing when the node serves another chain, and asks it for no receipt", async () => {
    const h = await threeOpenBuys();
    const { fetch, methods } = node("0x1");
    const reader = new JsonRpcReceiptReader(new Map([[CHAIN, "https://node.invalid"]]), fetch);
    expect(await lookUpOpenDebits(h.store, reader, WALLET, CHAIN, debits(h))).toEqual(debits(h));
    expect(methods).toEqual(["eth_chainId"]);
  });
});

describe("the lookup's own time limit", () => {
  it(`gives up after ${LOOKUP_TIME_LIMIT_MS} ms: nothing credited, nothing refused for it, nothing written when the reads come back later`, async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const h = await harness();
      const hash = await signedHash(h, [buy("a", 7, 600n)]);
      h.receipts.set(hash, "reverted");
      let release: () => void = () => undefined;
      h.receipts.hold = new Promise((resolve) => {
        release = resolve;
      });

      // A buy that fits only with the credit: it waits for the lookup up to the limit, then is checked without it.
      let settled = false;
      const needsCredit = h.service.sign([buy("b", 8, 600n)]).then((result) => {
        settled = true;
        return result;
      });
      await vi.advanceTimersByTimeAsync(LOOKUP_TIME_LIMIT_MS - 1);
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(await needsCredit).toMatchObject({ rule: "budget-exceeded" });

      // A buy that fits without the credit is signed.
      const fits = h.service.sign([buy("c", 8, 400n)]);
      await vi.advanceTimersByTimeAsync(LOOKUP_TIME_LIMIT_MS);
      expect(await fits).toMatchObject({ result: "signed" });

      // The account view gives up the same way, and reports the uncredited budget.
      const view = left(h);
      await vi.advanceTimersByTimeAsync(LOOKUP_TIME_LIMIT_MS);
      expect(await view).toBe("0");

      // The node answers at last: nothing it says is used, and nothing is written.
      const documents = new Map(h.store.documents);
      const commits = h.store.commits;
      release();
      await vi.advanceTimersByTimeAsync(0);
      expect(h.store.commits).toBe(commits);
      expect(new Map(h.store.documents)).toEqual(documents);
      expect(debits(h).map((d) => d.outcome.state)).toEqual(["open", "open"]);
    } finally {
      vi.useRealTimers();
    }
  });
});
