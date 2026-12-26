// A bundle's transactions replaced after it is signed (ADR-003 section 5: "In
// a bundle each transaction is replaced on its own; replacing the swap does
// not need the approval again"), through the service, on the trading wallet's
// real policy, the fake key and the in-memory ledger.
//
// The reproduction of the owner's finding in review: a Universal Router
// bundle is signed at nonces 7, 8 and 9; then a fee increase of each part.

import { parseTransaction, type Hex } from "viem";
import { describe, expect, it } from "vitest";
import type { Intent } from "../src/intent.js";
import { BUDGETS, budgetId } from "../src/ledger/budget-record.js";
import { claimFromIntent, decodeClaim, encodeClaim, NONCE_CLAIMS, nonceClaimId } from "../src/ledger/records.js";
import { parseConfig } from "../src/config.js";
import type { Signed } from "../src/service.js";
import { MemoryStore } from "./support/memory-store.js";
import {
  AERO_ROUTER,
  AERO_TOKEN,
  CHAIN,
  FEE_CEILING,
  harness,
  MEME,
  PERMIT2,
  ROUTER,
  testConfigJson,
  TRADE_GAS_CAP,
  USDC,
  WALLET,
  WETH,
  type Harness,
} from "./support/harness.js";
import { aerodromeBundle, aerodromeSwap, DEADLINE, erc20Approve, execute, permit2Approve, urBundle, v2Input } from "./support/swaps.js";

const ETHER = 10n ** 18n;
const USD = 10n ** 6n;
const higher = { maxFeePerGas: 3_000_000_000n, maxPriorityFeePerGas: 1_500_000_000n };
const higherStill = { maxFeePerGas: 4_000_000_000n, maxPriorityFeePerGas: 2_000_000_000n };

function swapData(): Hex {
  return execute("0x08", [v2Input({ path: [WETH, USDC], amountIn: ETHER, amountOutMin: 2_980n * USD })]);
}

/** WETH's approval to Permit2 at 7, Permit2's to the router at 8, its sale for USDC at 9. */
function bundle(): Intent[] {
  return urBundle(WETH, ETHER, swapData());
}

function at(intents: readonly Intent[], i: number, overrides: Partial<Intent> = {}): Intent {
  return { ...(intents[i] as Intent), ...overrides };
}

async function signed(h: Harness, intents: readonly Intent[]): Promise<Signed> {
  const result = await h.service.sign(intents);
  if (result.result !== "signed") throw new Error(`refused: ${result.rule}`);
  return result;
}

function record(h: Harness, nonce: number) {
  const document = h.store.documents.get(`${NONCE_CLAIMS}/${nonceClaimId(WALLET, CHAIN, nonce)}`);
  return document === undefined ? undefined : decodeClaim(document.data);
}

/** The ledger as it stands, every document's data and version, for "nothing changed". */
function snapshot(h: Harness): string {
  return JSON.stringify([...h.store.documents.entries()].sort(([a], [b]) => a.localeCompare(b)));
}

describe("the owner's finding, fixed", () => {
  // At bbe42ad these were refused `approval-not-for-its-swap`,
  // `not-a-wallet-transaction` and `bundle-nonce-already-claimed`; the swap
  // alone passed.
  it("signs a fee increase of the token approval alone, of the Permit2 approval alone, of the whole bundle and of the swap alone", async () => {
    const h = await harness();
    const first = await signed(h, bundle());

    for (const i of [0, 1, 2]) {
      const replaced = await signed(h, [at(bundle(), i, higher)]);
      const transaction = replaced.transactions[0];
      expect(transaction?.nonce).toBe(7 + i);
      expect(transaction?.hash).not.toBe(first.transactions[i]?.hash);
      expect(parseTransaction(transaction?.raw as Hex)).toMatchObject({ nonce: 7 + i, to: at(bundle(), i).to.toLowerCase(), ...higher });
      expect(record(h, 7 + i)).toMatchObject({ ...higher, signedHashes: [first.transactions[i]?.hash, transaction?.hash] });
    }
    expect(h.key.signCalls).toBe(6);

    const fresh = await harness();
    const freshFirst = await signed(fresh, bundle());
    const whole = await signed(fresh, bundle().map((intent) => ({ ...intent, ...higher })));
    expect(whole.transactions.map((t) => t.nonce)).toEqual([7, 8, 9]);
    whole.transactions.forEach((t, i) => {
      expect(t.hash).not.toBe(freshFirst.transactions[i]?.hash);
    });
    expect(fresh.key.signCalls).toBe(6);
  });

  it("keeps on each approval's record the swap it was signed for, through every replacement; the swap's record names none", async () => {
    const h = await harness();
    await signed(h, bundle());
    const swapOf = { swapNonce: 9, swapDeadline: DEADLINE };
    expect(record(h, 7)?.approvalFor).toEqual(swapOf);
    expect(record(h, 8)?.approvalFor).toEqual(swapOf);
    expect(record(h, 9)?.approvalFor).toBeUndefined();
    await signed(h, [at(bundle(), 0, higher)]);
    await signed(h, bundle().map((intent) => ({ ...intent, ...higherStill })));
    expect(record(h, 7)?.approvalFor).toEqual(swapOf);
    expect(record(h, 8)?.approvalFor).toEqual(swapOf);
    expect(record(h, 9)?.approvalFor).toBeUndefined();
  });

  it("signs Aerodrome's one approval alone with higher fees", async () => {
    const h = await harness();
    const data = aerodromeSwap({ amountIn: 100n * USD, amountOutMin: 199n * USD, routes: [{ from: USDC, to: AERO_TOKEN }] });
    const intents = aerodromeBundle(USDC, 100n * USD, data);
    const first = await signed(h, intents);
    expect(record(h, 7)?.approvalFor).toEqual({ swapNonce: 8, swapDeadline: DEADLINE });
    const replaced = await signed(h, [at(intents, 0, higher)]);
    expect(replaced.transactions[0]?.hash).not.toBe(first.transactions[0]?.hash);
    expect(parseTransaction(replaced.transactions[0]?.raw as Hex)).toMatchObject({ nonce: 7, to: USDC.toLowerCase(), ...higher });
  });

  it("does not read the chain or quote again for an approval's replacement", async () => {
    const h = await harness();
    await signed(h, bundle());
    const quoteReads = h.caller.calls;
    await signed(h, [at(bundle(), 0, higher)]);
    await signed(h, [at(bundle(), 1, higher)]);
    expect(h.caller.calls).toBe(quoteReads);
    expect(h.chain.reads).toBe(0);
  });
});

describe("what stays refused", () => {
  it("a lone approval at a free nonce, of either kind, with the rule it always had, nothing signed", async () => {
    const h = await harness();
    expect(await h.service.sign([at(bundle(), 0)])).toMatchObject({ rule: "approval-not-for-its-swap" });
    expect(await h.service.sign([at(bundle(), 1)])).toMatchObject({ rule: "not-a-wallet-transaction" });
    expect(h.key.signCalls).toBe(0);
    expect(h.store.commits).toBe(0);
  });

  it.each([
    ["another spender", 0, { data: erc20Approve(ROUTER, ETHER) }],
    ["another amount", 0, { data: erc20Approve(PERMIT2, ETHER + 1n) }],
    ["another gas limit", 0, { gas: 400_000n }],
    ["a value", 0, { value: 1n }],
    ["another token", 0, { to: USDC }],
    ["Permit2's allowance to another spender", 1, { data: permit2Approve(WETH, AERO_ROUTER, ETHER, DEADLINE) }],
    ["Permit2's allowance for longer", 1, { data: permit2Approve(WETH, ROUTER, ETHER, DEADLINE + 1n) }],
  ] as const)("a lone approval at a held nonce with %s, same attempt", async (_name, i, change) => {
    const h = await harness();
    await signed(h, bundle());
    const before = snapshot(h);
    expect(await h.service.sign([at(bundle(), i, { ...higher, ...change })])).toMatchObject({ rule: "replacement-changes-transaction" });
    expect(snapshot(h)).toBe(before);
    expect(h.key.signCalls).toBe(3);
  });

  it("a lone approval at a held nonce under another attempt id: the policy refuses it as before", async () => {
    const h = await harness();
    await signed(h, bundle());
    expect(await h.service.sign([at(bundle(), 0, { ...higher, attemptId: "other" })])).toMatchObject({ rule: "approval-not-for-its-swap" });
    expect(await h.service.sign([at(bundle(), 1, { ...higher, attemptId: "other" })])).toMatchObject({ rule: "not-a-wallet-transaction" });
    expect(h.key.signCalls).toBe(3);
  });

  it("a held swap's nonce is never an approval's: an approval there, under the swap's attempt, goes to the policy", async () => {
    const h = await harness();
    await signed(h, bundle());
    const asSwap = at(bundle(), 0, { ...higher, nonce: 9, attemptId: "swap" });
    expect(await h.service.sign([asSwap])).toMatchObject({ rule: "approval-not-for-its-swap" });
    expect(h.key.signCalls).toBe(3);
  });

  it("an approval's record written before records named their swap is not replaced alone", async () => {
    const h = await harness();
    await signed(h, bundle());
    const id = nonceClaimId(WALLET, CHAIN, 7);
    const data = h.store.documents.get(`${NONCE_CLAIMS}/${id}`)?.data ?? {};
    h.store.put(NONCE_CLAIMS, id, Object.fromEntries(Object.entries(data).filter(([field]) => !field.startsWith("approvalFor"))));
    expect(await h.service.sign([at(bundle(), 0, higher)])).toMatchObject({ rule: "approval-not-for-its-swap" });
  });

  it("fees not both higher", async () => {
    const h = await harness();
    await signed(h, bundle());
    expect(await h.service.sign([at(bundle(), 0, { maxFeePerGas: 3_000_000_000n })])).toMatchObject({ rule: "replacement-fees-not-higher" });
    expect(await h.service.sign([at(bundle(), 1, { maxPriorityFeePerGas: 1_500_000_000n })])).toMatchObject({
      rule: "replacement-fees-not-higher",
    });
  });

  it("over the fee ceiling", async () => {
    const h = await harness();
    await signed(h, bundle());
    expect(await h.service.sign([at(bundle(), 0, { maxFeePerGas: FEE_CEILING + 1n, maxPriorityFeePerGas: 2n * 10n ** 9n })])).toMatchObject({
      rule: "fee-ceiling",
    });
    expect(h.key.signCalls).toBe(3);
  });

  it("over the gas cap: an approval's record above a cap lowered since is not signed again", async () => {
    const h = await harness();
    const big = at(bundle(), 0, { gas: TRADE_GAS_CAP + 1n });
    h.store.put(
      NONCE_CLAIMS,
      nonceClaimId(WALLET, CHAIN, 7),
      encodeClaim(claimFromIntent(big, "2026-12-10T11:00:00.000Z", [], { swapNonce: 9, swapDeadline: DEADLINE })),
    );
    expect(await h.service.sign([{ ...big, ...higher }])).toMatchObject({ rule: "gas-cap" });
    // The same intent again is held to the cap as well.
    expect(await h.service.sign([big])).toMatchObject({ rule: "gas-cap" });
    expect(h.key.signCalls).toBe(0);
  });

  it("a fee increase once the swap's deadline is reached, while the same request again still returns what is stored", async () => {
    const h = await harness();
    const first = await signed(h, bundle());
    const raised = await signed(h, [at(bundle(), 1, higher)]);
    h.clock.now = new Date(Number(DEADLINE) * 1000);
    const before = snapshot(h);
    expect(await h.service.sign([at(bundle(), 0, higher)])).toMatchObject({ rule: "approval-swap-deadline-passed" });
    expect(await h.service.sign([at(bundle(), 1, higherStill)])).toMatchObject({ rule: "approval-swap-deadline-passed" });
    expect(snapshot(h)).toBe(before);
    // Nothing new: what was signed is returned as it was.
    expect(await signed(h, [at(bundle(), 0)])).toEqual({ result: "signed", transactions: [first.transactions[0]] });
    expect(await signed(h, [at(bundle(), 1, higher)])).toEqual(raised);
    expect(h.key.signCalls).toBe(4);
  });

  it("an approval whose router was taken off the list since: no fee increase and no signature, of either approval", async () => {
    const h = await harness();
    await signed(h, bundle());
    // The same ledger, the signer restarted on a configuration without the Universal Router.
    const json = testConfigJson() as { accounts: { chains: { routers: { address: string }[] }[] }[] };
    for (const account of json.accounts) {
      for (const chain of account.chains) chain.routers = chain.routers.filter((router) => router.address !== ROUTER);
    }
    const delisted = await harness(undefined, h.store, parseConfig(json));
    const before = snapshot(h);
    for (const i of [0, 1]) {
      expect(await delisted.service.sign([at(bundle(), i, higher)])).toMatchObject({ rule: "approval-spender-not-listed" });
      expect(await delisted.service.sign([at(bundle(), i)])).toMatchObject({ rule: "approval-spender-not-listed" });
    }
    expect(delisted.key.signCalls).toBe(0);
    expect(snapshot(h)).toBe(before);
    // Aerodrome's router is still listed there: its approval is raised as before.
    const aero = await harness(undefined, new MemoryStore(), parseConfig(json));
    const aeroBundle = aerodromeBundle(USDC, 100n * USD, aerodromeSwap({ amountIn: 100n * USD, amountOutMin: 199n * USD, routes: [{ from: USDC, to: AERO_TOKEN }] }));
    await signed(aero, aeroBundle);
    expect(await aero.service.sign([at(aeroBundle, 0, higher)])).toMatchObject({ result: "signed" });
  });

  it("a fee increase a second before the deadline is signed", async () => {
    const h = await harness();
    await signed(h, bundle());
    h.clock.now = new Date((Number(DEADLINE) - 1) * 1000);
    expect(await h.service.sign([at(bundle(), 0, higher)])).toMatchObject({ result: "signed" });
  });

  it("refuses when the ledger cannot be read, for a lone approval and for a lone swap", async () => {
    const h = await harness();
    await signed(h, bundle());
    h.store.unavailable = true;
    expect(await h.service.sign([at(bundle(), 0, higher)])).toMatchObject({ rule: "ledger-unavailable" });
    expect(await h.service.sign([at(bundle(), 2, higher)])).toMatchObject({ rule: "ledger-unavailable" });
    h.store.unavailable = false;
    h.store.put(NONCE_CLAIMS, nonceClaimId(WALLET, CHAIN, 7), { attemptId: "approve-token" });
    expect(await h.service.sign([at(bundle(), 0, higher)])).toMatchObject({ rule: "ledger-inconsistent" });
  });

  it("refuses an approval's replacement whose record changed since it was read", async () => {
    const h = await harness();
    await signed(h, bundle());
    h.store.beforeCommit = () => {
      h.store.put(
        NONCE_CLAIMS,
        nonceClaimId(WALLET, CHAIN, 7),
        encodeClaim(claimFromIntent(at(bundle(), 0), "t", [], { swapNonce: 9, swapDeadline: DEADLINE })),
      );
    };
    expect(await h.service.sign([at(bundle(), 0, higher)])).toMatchObject({ rule: "ledger-conflict" });
    expect(h.key.signCalls).toBe(3);
  });
});

describe("partial bundles", () => {
  it("the first approval landed: the Permit2 approval and the swap are raised, each alone; together they are not a bundle the policy reads", async () => {
    const h = await harness();
    await signed(h, bundle());
    h.chain.count = 8n; // nonce 7 consumed on chain
    expect(await h.service.sign([at(bundle(), 1, higher), at(bundle(), 2, higher)])).toMatchObject({ rule: "approval-not-for-its-swap" });
    expect((await signed(h, [at(bundle(), 1, higher)])).transactions[0]?.nonce).toBe(8);
    expect((await signed(h, [at(bundle(), 2, higher)])).transactions[0]?.nonce).toBe(9);
    expect(h.chain.reads).toBe(0);
  });

  it("a whole bundle with one entry as it was and two raised: the first returned as stored, the two signed", async () => {
    const h = await harness();
    const first = await signed(h, bundle());
    const intents = [at(bundle(), 0), at(bundle(), 1, higher), at(bundle(), 2, higher)];
    const replaced = await signed(h, intents);
    expect(replaced.transactions[0]).toEqual(first.transactions[0]);
    expect(replaced.transactions[1]?.hash).not.toBe(first.transactions[1]?.hash);
    expect(replaced.transactions[2]?.hash).not.toBe(first.transactions[2]?.hash);
    expect(h.key.signCalls).toBe(5);
    expect(record(h, 7)?.signedHashes).toEqual([first.transactions[0]?.hash]);
    expect(record(h, 9)?.signedHashes).toEqual([first.transactions[2]?.hash, replaced.transactions[2]?.hash]);
    // The same bundle again asks the key no more.
    expect(await signed(h, intents)).toEqual(replaced);
    expect(h.key.signCalls).toBe(5);
  });

  it("writes no budget debit for a buy's replacement, whole or an approval alone", async () => {
    const h = await harness();
    const buy = urBundle(USDC, 100n * USD, execute("0x08", [v2Input({ path: [USDC, MEME], amountIn: 100n * USD, amountOutMin: 1n })]));
    await signed(h, buy);
    const budget = h.store.documents.get(`${BUDGETS}/${budgetId(WALLET, CHAIN)}`);
    expect(budget).toBeDefined();
    await signed(h, buy.map((intent) => ({ ...intent, ...higher })));
    await signed(h, [at(buy, 0, higherStill)]);
    expect(h.store.documents.get(`${BUDGETS}/${budgetId(WALLET, CHAIN)}`)).toEqual(budget);
  });

  it("a bundle with one entry's fees lower is refused whole, and the ledger is unchanged byte for byte", async () => {
    const h = await harness();
    await signed(h, bundle());
    const before = snapshot(h);
    const lower = { maxFeePerGas: 1_500_000_000n, maxPriorityFeePerGas: 500_000_000n };
    const intents = [at(bundle(), 0, higher), at(bundle(), 1, lower), at(bundle(), 2, higher)];
    expect(await h.service.sign(intents)).toMatchObject({ rule: "replacement-fees-not-higher" });
    expect(snapshot(h)).toBe(before);
    expect(h.key.signCalls).toBe(3);
  });

  it("a bundle's replacement that loses its commit is refused whole, and nothing is signed", async () => {
    const h = await harness();
    await signed(h, bundle());
    const concurrent = encodeClaim(claimFromIntent(at(bundle(), 2), "t"));
    h.store.beforeCommit = () => {
      h.store.put(NONCE_CLAIMS, nonceClaimId(WALLET, CHAIN, 9), concurrent);
    };
    expect(await h.service.sign(bundle().map((intent) => ({ ...intent, ...higher })))).toMatchObject({ rule: "ledger-conflict" });
    expect(h.key.signCalls).toBe(3);
    expect(record(h, 7)).toMatchObject({ maxFeePerGas: 2_000_000_000n });
    expect(record(h, 8)).toMatchObject({ maxFeePerGas: 2_000_000_000n });
  });
});

describe("lost responses and restarts", () => {
  it("the same fee increase again returns what was signed, and the key is not asked again", async () => {
    const h = await harness();
    await signed(h, bundle());
    const raised = await signed(h, [at(bundle(), 0, higher)]);
    expect(await signed(h, [at(bundle(), 0, higher)])).toEqual(raised);
    expect(h.key.signCalls).toBe(4);
  });

  it("after two fee increases the record holds three hashes in order", async () => {
    const h = await harness();
    const first = await signed(h, bundle());
    const second = await signed(h, [at(bundle(), 1, higher)]);
    const third = await signed(h, [at(bundle(), 1, higherStill)]);
    const hashes = [first.transactions[1]?.hash, second.transactions[0]?.hash, third.transactions[0]?.hash];
    expect(new Set(hashes).size).toBe(3);
    expect(record(h, 8)?.signedHashes).toEqual(hashes);
    expect(record(h, 8)?.signed?.hash).toBe(hashes[2]);
  });

  it("an approval's replacement claimed and never signed is signed by the same request again, also on a new service on the same ledger", async () => {
    const h = await harness();
    const first = await signed(h, bundle());
    h.key.mode = "fails"; // the crash before the key answered
    expect(await h.service.sign([at(bundle(), 0, higher)])).toMatchObject({ rule: "key-unavailable" });
    expect(record(h, 7)).toMatchObject({ ...higher, signed: undefined, signedHashes: [first.transactions[0]?.hash] });

    const restarted = await harness(undefined, h.store);
    // Past the swap's deadline the key is not asked for it: no new signature is made for the approval.
    restarted.clock.now = new Date(Number(DEADLINE) * 1000);
    expect(await restarted.service.sign([at(bundle(), 0, higher)])).toMatchObject({ rule: "approval-swap-deadline-passed" });
    expect(restarted.key.signCalls).toBe(0);
    // While the swap can still execute, the same request again completes it.
    restarted.clock.now = new Date((Number(DEADLINE) - 1) * 1000);
    const completed = await signed(restarted, [at(bundle(), 0, higher)]);
    expect(record(h, 7)?.signedHashes).toEqual([first.transactions[0]?.hash, completed.transactions[0]?.hash]);
    expect(await signed(restarted, [at(bundle(), 0, higher)])).toEqual(completed);
    expect(restarted.key.signCalls).toBe(1);
  });

  it("a bundle's replacement claimed and never signed is signed by a new service on the same ledger", async () => {
    const h = await harness();
    await signed(h, bundle());
    h.key.mode = "fails";
    const raised = bundle().map((intent) => ({ ...intent, ...higher }));
    expect(await h.service.sign(raised)).toMatchObject({ rule: "key-unavailable" });
    expect([7, 8, 9].map((nonce) => record(h, nonce)?.signed)).toEqual([undefined, undefined, undefined]);
    const restarted = await harness(undefined, h.store);
    const completed = await signed(restarted, raised);
    expect(completed.transactions).toHaveLength(3);
    expect(restarted.key.signCalls).toBe(3);
    expect(await signed(restarted, raised)).toEqual(completed);
  });
});

describe("concurrency", () => {
  it("two concurrent fee increases of one approval: one is signed, the other is refused or gets the stored result, never two records", async () => {
    for (const second of [higherStill, higher]) {
      const h = await harness();
      await signed(h, bundle());
      const results = await Promise.all([h.service.sign([at(bundle(), 0, higher)]), h.service.sign([at(bundle(), 0, second)])]);
      const winners = results.filter((result) => result.result === "signed");
      expect(winners.length).toBeGreaterThanOrEqual(1);
      // Two different fee increases both read the same record: only one commit can take it.
      if (second === higherStill) expect(winners).toHaveLength(1);
      for (const result of results) {
        if (result.result === "refused") expect(result.rule).toBe("ledger-conflict");
      }
      const held = record(h, 7);
      expect(new Set(winners.map((result) => result.transactions[0]?.hash)).size).toBe(1);
      expect(held?.signed?.hash).toBe(winners[0]?.transactions[0]?.hash);
      expect(held?.signedHashes).toHaveLength(2);
    }
  });
});
