// The trading wallet's policy (ADR-003 section 6) through the service, on
// chain 31337 of the test configuration: the bundle forms, the deadline, and
// the five cases, with the quote's reads answered by FakeChainCaller.

import { parseTransaction, type Hex } from "viem";
import { describe, expect, it } from "vitest";
import type { ChainConfig } from "../src/config.js";
import type { Intent } from "../src/intent.js";
import { BUDGETS, budgetId, decodeBudget } from "../src/ledger/budget-record.js";
import { MAX_DEADLINE_SECONDS, TradingWalletPolicy } from "../src/policy/trading-wallet.js";
import { quoteFloor } from "../src/quote/quote.js";
import type { Refusal } from "../src/refusal.js";
import { FakeChainCaller } from "./support/fakes.js";
import {
  AERO_ROUTER,
  AERO_TOKEN,
  CHAIN,
  DAI,
  DESTINATION,
  harness,
  HOOKED,
  MEME,
  NATIVE,
  OTHER_MEME,
  NOW,
  NOW_SECONDS,
  PERMIT2,
  ROUTER,
  TEST_CONFIG,
  TOKEN,
  trade,
  USDC,
  V4_HOOKS,
  V4_QUOTER,
  WALLET,
  WETH,
  WETH_USDC_PAIR,
  type Harness,
} from "./support/harness.js";
import {
  aerodromeBundle,
  aerodromeSwap,
  DEADLINE,
  erc20Approve,
  execute,
  permit2Approve,
  urBundle,
  v2Input,
  v4Input,
} from "./support/swaps.js";

const ETHER = 10n ** 18n;
const USD = 10n ** 6n;

function v2(path: Hex[] | readonly `0x${string}`[], amountIn: bigint, amountOutMin: bigint, deadline = DEADLINE): Hex {
  return execute("0x08", [v2Input({ path: path as `0x${string}`[], amountIn, amountOutMin })], deadline);
}
const swap = (data: Hex, overrides: Partial<Intent> = {}): Intent => trade({ to: ROUTER, data, ...overrides });

async function sign(h: Harness, intents: readonly Intent[]) {
  return h.service.sign(intents);
}

function debits(h: Harness) {
  const document = h.store.documents.get(`${BUDGETS}/${budgetId(WALLET, CHAIN)}`);
  return document === undefined ? [] : decodeBudget(document.data);
}

/** 1 WETH sells for 2,988.02 USDC in the fake pair; 1% tolerance gives a floor of 2,958.14. */
const WETH_SALE_QUOTE = 2_988_020_943n;
const WETH_SALE_FLOOR = 2_958_140_734n;

describe("the bundle", () => {
  it("signs the universal router's two approvals with the swap they serve", async () => {
    const h = await harness();
    const result = await sign(h, urBundle(WETH, ETHER, v2([WETH, USDC], ETHER, 2_980n * USD)));
    expect(result).toMatchObject({ result: "signed" });
    if (result.result !== "signed") return;
    expect(result.transactions.map((t) => parseTransaction(t.raw).to?.toLowerCase())).toEqual(
      [WETH, PERMIT2, ROUTER].map((a) => a.toLowerCase()),
    );
  });

  it("signs a swap alone", async () => {
    const h = await harness();
    expect(await sign(h, [swap(v2([WETH, USDC], ETHER, 2_980n * USD))])).toMatchObject({ result: "signed" });
  });

  it("signs Aerodrome's one approval with its swap", async () => {
    const h = await harness();
    const data = aerodromeSwap({ amountIn: 100n * USD, amountOutMin: 199n * USD, routes: [{ from: USDC, to: AERO_TOKEN }] });
    expect(await sign(h, aerodromeBundle(USDC, 100n * USD, data))).toMatchObject({ result: "signed" });
  });

  const bundles: [string, (intents: Intent[]) => Intent[]][] = [
    ["one approval of two", (intents) => intents.slice(1)],
    ["the approvals in the other order", (intents) => [{ ...(intents[1] as Intent), nonce: 7 }, { ...(intents[0] as Intent), nonce: 8 }, intents[2] as Intent]],
    ["an approval for more than the swap", (intents) => [{ ...(intents[0] as Intent), data: erc20Approve(PERMIT2, ETHER + 1n) }, ...intents.slice(1)]],
    ["an approval straight to the router", (intents) => [{ ...(intents[0] as Intent), data: erc20Approve(ROUTER, ETHER) }, ...intents.slice(1)]],
    ["an approval of another token", (intents) => [{ ...(intents[0] as Intent), to: USDC }, ...intents.slice(1)]],
    ["an approval sent with value", (intents) => [{ ...(intents[0] as Intent), value: 1n }, ...intents.slice(1)]],
    [
      "Permit2's allowance past the swap's deadline",
      (intents) => [intents[0] as Intent, { ...(intents[1] as Intent), data: permit2Approve(WETH, ROUTER, ETHER, DEADLINE + 1n) }, intents[2] as Intent],
    ],
    [
      "Permit2's allowance to another spender",
      (intents) => [intents[0] as Intent, { ...(intents[1] as Intent), data: permit2Approve(WETH, AERO_ROUTER, ETHER, DEADLINE) }, intents[2] as Intent],
    ],
  ];
  it.each(bundles)("refuses %s", async (_name, change) => {
    const h = await harness();
    const intents = change(urBundle(WETH, ETHER, v2([WETH, USDC], ETHER, 2_980n * USD)));
    expect(await sign(h, intents)).toMatchObject({ rule: "approval-not-for-its-swap" });
  });

  it("refuses an approval with a swap that spends the native coin", async () => {
    const h = await harness();
    const data = execute("0x10", [v4Input({ currency0: NATIVE, currency1: HOOKED, zeroForOne: true, amountIn: 1_000n, amountOutMinimum: 4_950n })]);
    const intents = [trade({ attemptId: "a", nonce: 7, to: WETH, data: erc20Approve(PERMIT2, 1_000n) }), swap(data, { nonce: 8, value: 1_000n })];
    expect(await sign(h, intents)).toMatchObject({ rule: "approval-not-for-its-swap" });
    expect(await sign(h, [swap(data, { value: 1_000n })])).toMatchObject({ result: "signed" });
  });

  it("refuses a lone approval, and anything else that is not a swap", async () => {
    const h = await harness();
    expect(await sign(h, [trade({ to: WETH, data: erc20Approve(ROUTER, 5n) })])).toMatchObject({ rule: "approval-not-for-its-swap" });
    expect(await sign(h, [trade({ to: TOKEN, data: "0x" , value: 1n })])).toMatchObject({ rule: "not-a-wallet-transaction" });
    // A transfer to an address that is not a destination is not a way out, and not a trade.
    const transfer = `0xa9059cbb${WALLET.slice(2).padStart(64, "0")}${"1".padStart(64, "0")}` as Hex;
    expect(await sign(h, [trade({ to: USDC, data: transfer })])).toMatchObject({ rule: "not-a-wallet-transaction" });
    expect(await sign(h, [swap(v2([WETH, USDC], ETHER, 2_980n * USD), { to: DESTINATION })])).toMatchObject({ rule: "router-not-listed" });
    expect(await sign(h, [trade({ to: TOKEN, data: aerodromeSwap({ routes: [{ from: USDC, to: AERO_TOKEN }] }) })])).toMatchObject({ rule: "router-not-listed" });
  });
});

describe("the deadline", () => {
  it.each([
    ["now", NOW_SECONDS, "refused"],
    ["a second from now", NOW_SECONDS + 1n, "signed"],
    ["an hour from now", NOW_SECONDS + MAX_DEADLINE_SECONDS, "signed"],
    ["an hour and a second from now", NOW_SECONDS + MAX_DEADLINE_SECONDS + 1n, "refused"],
  ])("at %s is %s", async (_name, deadline, outcome) => {
    const h = await harness();
    const result = await sign(h, [swap(v2([WETH, USDC], ETHER, 2_980n * USD, deadline))]);
    expect(result).toMatchObject(outcome === "signed" ? { result: "signed" } : { rule: "deadline-out-of-range" });
  });
});

describe("a listed token against its pool's other asset", () => {
  it("passes at the quote less the tolerance, and is refused one unit below", async () => {
    const h = await harness();
    expect(await sign(h, [swap(v2([WETH, USDC], ETHER, WETH_SALE_FLOOR - 1n))])).toMatchObject({ rule: "listed-token-below-quote" });
    expect(await sign(h, [swap(v2([WETH, USDC], ETHER, WETH_SALE_FLOOR), { attemptId: "b" })])).toMatchObject({ result: "signed" });
  });

  it("is quoted whatever the route: bought through another token, from the listed pool", async () => {
    const h = await harness();
    // 3,000 USDC buys 0.9960 WETH in the listed pair; less 1%, a floor of 0.9860: a minimum of 0.99 passes, 0.95 does not.
    expect(await sign(h, [swap(v2([USDC, MEME, WETH], 3_000n * USD, (95n * ETHER) / 100n))])).toMatchObject({
      rule: "listed-token-below-quote",
    });
    expect(await sign(h, [swap(v2([USDC, MEME, WETH], 3_000n * USD, (99n * ETHER) / 100n), { attemptId: "b" })])).toMatchObject({
      result: "signed",
    });
  });

  it("reads a v4 pool's quote, the native coin on one side", async () => {
    const h = await harness();
    const buy = { currency0: NATIVE, currency1: HOOKED, zeroForOne: true, amountIn: 1_000n } as const;
    // The quoter gives five a wei; 2% tolerance: a floor of 4,900.
    expect(await sign(h, [swap(execute("0x10", [v4Input({ ...buy, amountOutMinimum: 4_899n })]), { value: 1_000n })])).toMatchObject({
      rule: "listed-token-below-quote",
    });
    expect(await sign(h, [swap(execute("0x10", [v4Input({ ...buy, amountOutMinimum: 4_900n })]), { value: 1_000n, attemptId: "b" })])).toMatchObject({
      result: "signed",
    });
    const sale = { ...buy, zeroForOne: false, amountIn: 5_000n, amountOutMinimum: 980n };
    expect(await sign(h, [swap(execute("0x10", [v4Input(sale)]), { attemptId: "c", nonce: 8 })])).toMatchObject({ result: "signed" });
  });

  it("reads an Aerodrome pool's own quote", async () => {
    const h = await harness();
    // Two AERO_TOKEN a USDC; 0.5% tolerance: a floor of 199 for 100.
    const at = (minimum: bigint) => aerodromeSwap({ amountIn: 100n, amountOutMin: minimum, routes: [{ from: USDC, to: AERO_TOKEN }] });
    expect(await sign(h, [trade({ to: AERO_ROUTER, data: at(198n) })])).toMatchObject({ rule: "listed-token-below-quote" });
    expect(await sign(h, [trade({ to: AERO_ROUTER, data: at(199n), attemptId: "b" })])).toMatchObject({ result: "signed" });
  });

  it("refuses when the pool cannot be read, or is not that pair", async () => {
    const h = await harness();
    h.caller.fails = true;
    expect(await sign(h, [swap(v2([WETH, USDC], ETHER, 2_980n * USD))])).toMatchObject({ rule: "quote-unavailable" });
    h.caller.fails = false;
    h.caller.reserves = [0n, 0n];
    expect(await sign(h, [swap(v2([WETH, USDC], ETHER, 2_980n * USD))])).toMatchObject({ rule: "quote-unavailable" });
  });
});

describe("a listed token against anything else", () => {
  it.each([
    ["an unlisted token", [AERO_TOKEN, MEME]],
    ["an unlisted token, bought", [MEME, AERO_TOKEN]],
    ["another listed token", [WETH, AERO_TOKEN]],
    ["a listed-and-reserve ether that is not its pool's other side", [AERO_TOKEN, WETH]],
  ] as const)("is refused when the listed token is not a reserve asset: %s", async (_name, path) => {
    const h = await harness();
    expect(await sign(h, [swap(v2(path, 1_000n, 1n))])).toMatchObject({ rule: "listed-token-against-other-asset" });
    expect(h.caller.calls).toBe(0);
  });

  /** A configuration where USDC is listed too, against `otherOfUsdc`, through the fake pair, with no tolerance. */
  function usdcListedAgainst(otherOfUsdc: `0x${string}`): ChainConfig {
    const chain = TEST_CONFIG.accounts[0]?.chains[0] as ChainConfig;
    const usdc = { token: USDC, otherAsset: otherOfUsdc, pool: { kind: "uniswap-v2", pair: WETH_USDC_PAIR }, toleranceBps: 0 } as const;
    return { ...chain, trade: { ...chain.trade, listedTokens: [...chain.trade.listedTokens, usdc] } };
  }

  it("when each token is listed against the other, both pools' floors hold: the stricter one binds", async () => {
    const caller = new FakeChainCaller();
    const policy = new TradingWalletPolicy(caller, () => NOW);
    const account = TEST_CONFIG.accounts[0];
    if (account === undefined) throw new Error("no account");
    const chain = usdcListedAgainst(WETH);
    // WETH's own floor (1% tolerance) passes its pool; USDC's listing allows no tolerance.
    const atWethFloor = swap(v2([WETH, USDC], ETHER, WETH_SALE_FLOOR));
    expect(await policy.classifyTrades([atWethFloor], account, chain)).toMatchObject({ rule: "listed-token-below-quote" });
    const atQuote = swap(v2([WETH, USDC], ETHER, WETH_SALE_QUOTE));
    expect(await policy.classifyTrades([atQuote], account, chain)).toEqual({ result: "allowed", swapDeadline: DEADLINE });
    const belowQuote = swap(v2([WETH, USDC], ETHER, WETH_SALE_QUOTE - 1n));
    expect(await policy.classifyTrades([belowQuote], account, chain)).toMatchObject({ rule: "listed-token-below-quote" });
  });

  it("when the other token is listed against something else, the pool that holds this pair prices the trade", async () => {
    const caller = new FakeChainCaller();
    const policy = new TradingWalletPolicy(caller, () => NOW);
    const account = TEST_CONFIG.accounts[0];
    if (account === undefined) throw new Error("no account");
    // USDC listed against MEME: WETH for USDC is still WETH's pool's pair, held to WETH's floor.
    const chain = usdcListedAgainst(MEME);
    expect(await policy.classifyTrades([swap(v2([WETH, USDC], ETHER, WETH_SALE_FLOOR))], account, chain)).toEqual({ result: "allowed", swapDeadline: DEADLINE });
    expect(await policy.classifyTrades([swap(v2([WETH, USDC], ETHER, WETH_SALE_FLOOR - 1n))], account, chain)).toMatchObject({
      rule: "listed-token-below-quote",
    });
  });
});

/**
 * ADR-003 section 6, "A reserve asset that is also listed": ether is listed
 * (it is valued through its pool) and a reserve asset. Against its pool's
 * other asset it is held to the quote; against anything else the reserve
 * rules apply, a reserve asset in always being a buy.
 */
describe("a reserve asset that is also listed", () => {
  const account = TEST_CONFIG.accounts[0];
  if (account === undefined) throw new Error("no account");
  const baseChain = account.chains[0] as ChainConfig;
  /** The test chain with DAI as a second stablecoin reserve, on no list. */
  const withDai: ChainConfig = {
    ...baseChain,
    trade: { ...baseChain.trade, reserveAssets: [...baseChain.trade.reserveAssets, { token: DAI, kind: "dollar-stablecoin", decimals: 18 }] },
  };
  const classify = (caller: FakeChainCaller, intent: Intent, chain: ChainConfig = withDai) =>
    new TradingWalletPolicy(caller, () => NOW).classifyTrades([intent], account, chain);
  /** 0.1 WETH at the fake pair's price for a thousandth of an ether (2,990.997 USDC an ether). */
  const TENTH_ETHER_DOLLARS = 299_099_700n;

  it("listed-and-reserve ether in, an unlisted token out: a buy, debited its dollar value through its pool", async () => {
    const h = await harness();
    expect(await sign(h, [swap(v2([WETH, MEME], ETHER / 10n, 1n))])).toMatchObject({ result: "signed" });
    expect(debits(h).map((d) => d.microDollars)).toEqual([TENTH_ETHER_DOLLARS]);
  });

  it("listed-and-reserve ether in: refused when its dollar value cannot be read", async () => {
    const h = await harness();
    h.caller.fails = true;
    expect(await sign(h, [swap(v2([WETH, MEME], ETHER / 10n, 1n))])).toMatchObject({ rule: "quote-unavailable" });
    expect(debits(h)).toEqual([]);
    expect(h.key.signCalls).toBe(0);
  });

  it("an unlisted token in, listed-and-reserve ether out: a sale, passed on a minimum above zero, refused at zero", async () => {
    const h = await harness();
    expect(await sign(h, [swap(v2([MEME, WETH], 5n, 0n))])).toMatchObject({ rule: "sale-minimum-zero" });
    expect(await sign(h, [swap(v2([MEME, WETH], 5n, 1n), { attemptId: "b" })])).toMatchObject({ result: "signed" });
    expect(h.caller.calls).toBe(0);
    expect(debits(h)).toEqual([]);
  });

  it("ether in, its pool's stablecoin out: still the quote floor, and no debit", async () => {
    const h = await harness();
    expect(await sign(h, [swap(v2([WETH, USDC], ETHER, WETH_SALE_FLOOR - 1n))])).toMatchObject({ rule: "listed-token-below-quote" });
    expect(await sign(h, [swap(v2([WETH, USDC], ETHER, WETH_SALE_FLOOR), { attemptId: "b" })])).toMatchObject({ result: "signed" });
    expect(debits(h)).toEqual([]);
  });

  it("ether in, a reserve stablecoin that is not its pool's other side out: a debit", async () => {
    expect(await classify(new FakeChainCaller(), swap(v2([WETH, DAI], ETHER / 10n, 1n)))).toEqual({
      result: "allowed",
      swapDeadline: DEADLINE,
      budgetDebit: { microDollars: TENTH_ETHER_DOLLARS, budget: withDai.trade.budget },
    });
  });

  it("that stablecoin in, ether out: a debit, and not allowed as a sale", async () => {
    // 100 DAI at par; a sale for a reserve asset would carry no debit.
    expect(await classify(new FakeChainCaller(), swap(v2([DAI, WETH], 100n * ETHER, 1n)))).toEqual({
      result: "allowed",
      swapDeadline: DEADLINE,
      budgetDebit: { microDollars: 100n * USD, budget: withDai.trade.budget },
    });
  });

  it("a listed token that is not a reserve asset: refused against ether that is not its pool's side, and against an unlisted token", async () => {
    const h = await harness();
    for (const [path, attemptId] of [
      [[AERO_TOKEN, WETH], "a"],
      [[WETH, AERO_TOKEN], "b"],
      [[AERO_TOKEN, MEME], "c"],
      [[MEME, AERO_TOKEN], "d"],
    ] as const) {
      expect(await sign(h, [swap(v2(path, 1_000n, 1n), { attemptId })])).toMatchObject({ rule: "listed-token-against-other-asset" });
    }
    expect(h.caller.calls).toBe(0);
  });

  it("wrapped ether and the native coin both ether reserves, only wrapped ether listed: the native coin buys with a debit too", async () => {
    const h = await harness();
    const data = execute("0x10", [v4Input({ currency0: NATIVE, currency1: MEME, zeroForOne: true, amountIn: ETHER / 10n, amountOutMinimum: 1n })]);
    expect(await sign(h, [swap(data, { value: ETHER / 10n })])).toMatchObject({ result: "signed" });
    expect(debits(h).map((d) => d.microDollars)).toEqual([TENTH_ETHER_DOLLARS]);
  });

  it("a listed token whose pool's other side is listed ether: held to its own pool's quote, both ways, with no debit", async () => {
    // MEME listed against WETH through a v4 pool; WETH is itself listed against USDC.
    const memeListed = {
      token: MEME,
      otherAsset: WETH,
      pool: { kind: "uniswap-v4", quoter: V4_QUOTER, fee: 3000, tickSpacing: 60, hooks: V4_HOOKS },
      toleranceBps: 100,
    } as const;
    const chain: ChainConfig = { ...baseChain, trade: { ...baseChain.trade, listedTokens: [...baseChain.trade.listedTokens, memeListed] } };
    const caller = new FakeChainCaller();
    // The fake quoter gives five of currency1 per unit of currency0, and a fifth the other way.
    const quoteOf = (tokenIn: `0x${string}`, tokenOut: `0x${string}`, amountIn: bigint) =>
      BigInt(tokenIn) < BigInt(tokenOut) ? amountIn * 5n : amountIn / 5n;
    for (const [tokenIn, tokenOut] of [
      [WETH, MEME],
      [MEME, WETH],
    ] as const) {
      const amountIn = 1_000_000n;
      const floor = quoteFloor(quoteOf(tokenIn, tokenOut, amountIn), 100);
      expect(await classify(caller, swap(v2([tokenIn, tokenOut], amountIn, floor)), chain)).toEqual({ result: "allowed", swapDeadline: DEADLINE });
      expect(await classify(caller, swap(v2([tokenIn, tokenOut], amountIn, floor - 1n)), chain)).toMatchObject({
        rule: "listed-token-below-quote",
      });
    }
  });
});

describe("an unlisted token bought with a reserve asset", () => {
  it("charges the dollars spent to the budget, once, when the buy is first signed", async () => {
    const h = await harness();
    const buy = swap(v2([USDC, MEME], 400n * USD, 1n));
    expect(await sign(h, [buy])).toMatchObject({ result: "signed" });
    expect(debits(h)).toEqual([{ attemptId: "attempt-1", at: NOW.toISOString(), microDollars: 400n * USD, outcome: { state: "open" } }]);
    // The same request again, and a replacement with higher fees: not debited again.
    expect(await sign(h, [buy])).toMatchObject({ result: "signed" });
    expect(await sign(h, [{ ...buy, maxFeePerGas: 3_000_000_000n, maxPriorityFeePerGas: 2_000_000_000n }])).toMatchObject({ result: "signed" });
    expect(debits(h)).toHaveLength(1);
    // A second buy fits; a third does not.
    expect(await sign(h, [swap(v2([USDC, MEME], 600n * USD, 1n), { attemptId: "b", nonce: 8 })])).toMatchObject({ result: "signed" });
    const third = await sign(h, [swap(v2([USDC, MEME], 1n, 1n), { attemptId: "c", nonce: 9 })]);
    expect(third).toMatchObject({ rule: "budget-exceeded" });
    expect((third as Refusal).reason).toContain("$0.00 is left");
  });

  it("values the native coin through ether's listed pool", async () => {
    const h = await harness();
    // 0.1 ether at the fake pair's price for a thousandth of an ether.
    const data = execute("0x10", [v4Input({ currency0: NATIVE, currency1: MEME, zeroForOne: true, amountIn: ETHER / 10n, amountOutMinimum: 1n })]);
    expect(await sign(h, [swap(data, { value: ETHER / 10n })])).toMatchObject({ result: "signed" });
    expect(debits(h)[0]?.microDollars).toBe(299_099_700n);
  });

  it("is debited while the ledger can commit it with the claim; refused when it cannot", async () => {
    const h = await harness();
    h.store.unavailable = true;
    expect(await sign(h, [swap(v2([USDC, MEME], 1n * USD, 1n))])).toMatchObject({ rule: "ledger-unavailable" });
  });

  it("refuses a stablecoin whose decimals are not the configuration's", async () => {
    const h = await harness();
    h.caller.usdcDecimals = 18;
    expect(await sign(h, [swap(v2([USDC, MEME], 1n * USD, 1n))])).toMatchObject({ rule: "quote-unavailable" });
  });

  it("commits the debit with the claims, on the budget as read: a debit in between voids both", async () => {
    const h = await harness();
    h.store.beforeCommit = () => {
      // Another buy's debit lands between this one's read of the budget and its commit.
      h.store.put(BUDGETS, budgetId(WALLET, CHAIN), { debits: "[]" });
    };
    expect(await sign(h, [swap(v2([USDC, MEME], 10n * USD, 1n))])).toMatchObject({ rule: "ledger-conflict" });
    expect([...h.store.documents.keys()].filter((key) => key.startsWith("nonce-claims/"))).toEqual([]);
    expect(h.key.signCalls).toBe(0);
  });

  it("lets only one of two concurrent buys pass a budget that fits one", async () => {
    const h = await harness();
    const first = swap(v2([USDC, MEME], 600n * USD, 1n), { attemptId: "a", nonce: 7 });
    const second = swap(v2([USDC, MEME], 600n * USD, 2n), { attemptId: "b", nonce: 8 });
    const results = await Promise.all([sign(h, [first]), sign(h, [second])]);
    expect(results.filter((r) => r.result === "signed")).toHaveLength(1);
    expect(results.find((r) => r.result === "refused")).toMatchObject({ rule: expect.stringMatching(/^(ledger-conflict|budget-exceeded)$/) as unknown });
    expect(debits(h).reduce((sum, d) => sum + d.microDollars, 0n)).toBe(600n * USD);
    // Sent again, the refused one meets the first one's debit.
    const again = results[0].result === "signed" ? second : first;
    expect(await sign(h, [again])).toMatchObject({ rule: "budget-exceeded" });
  });
});

describe("an unlisted token sold for a reserve asset", () => {
  it("passes on the app's minimum above zero, and is refused at zero", async () => {
    const h = await harness();
    expect(await sign(h, [swap(v2([MEME, USDC], 5n, 0n))])).toMatchObject({ rule: "sale-minimum-zero" });
    expect(await sign(h, [swap(v2([MEME, USDC], 5n, 1n), { attemptId: "b" })])).toMatchObject({ result: "signed" });
    expect(h.caller.calls).toBe(0);
    expect(debits(h)).toEqual([]);
  });
});

/**
 * ADR-003 section 6, "A token against a token" (2026-12-15; ADR-002 D27): an
 * unlisted token swapped for another unlisted token passes on the app's
 * minimum above zero, with nothing debited. Until then it was refused as
 * `unlisted-against-unlisted`, a rule that no longer exists.
 */
describe("an unlisted token for an unlisted token", () => {
  it("passes on the app's minimum above zero, debits nothing and reads no chain", async () => {
    const h = await harness();
    expect(await sign(h, [swap(v2([MEME, OTHER_MEME], 5n, 1n))])).toMatchObject({ result: "signed" });
    // Through a reserve asset on the way, read by its ends: still nothing spent from the reserve.
    expect(await sign(h, [swap(v2([OTHER_MEME, USDC, MEME], 5n, 1n), { attemptId: "b", nonce: 8 })])).toMatchObject({
      result: "signed",
    });
    expect(h.caller.calls).toBe(0);
    expect(debits(h)).toEqual([]);
  });

  it("is refused with a minimum of zero", async () => {
    const h = await harness();
    expect(await sign(h, [swap(v2([MEME, OTHER_MEME], 5n, 0n))])).toMatchObject({ rule: "sale-minimum-zero" });
    expect(h.key.signCalls).toBe(0);
  });

  it("does not let a listed token through: on either side, the existing rules still decide", async () => {
    const h = await harness();
    // A listed token that is not a reserve asset, against an unlisted token: refused, either way.
    for (const [path, attemptId] of [
      [[AERO_TOKEN, MEME], "a"],
      [[MEME, AERO_TOKEN], "b"],
      [[HOOKED, OTHER_MEME], "c"],
      [[OTHER_MEME, HOOKED], "d"],
    ] as const) {
      expect(await sign(h, [swap(v2(path, 1_000n, 1n), { attemptId })])).toMatchObject({ rule: "listed-token-against-other-asset" });
    }
    expect(h.key.signCalls).toBe(0);
    // Listed-and-reserve ether spent for an unlisted token is still a buy, debited.
    expect(await sign(h, [swap(v2([WETH, MEME], ETHER / 10n, 1n), { attemptId: "e" })])).toMatchObject({ result: "signed" });
    expect(debits(h).map((d) => d.attemptId)).toEqual(["e"]);
  });
});

describe("the account view", () => {
  it("reports the routers, the listed tokens and the budget left in the window", async () => {
    const h = await harness();
    await sign(h, [swap(v2([USDC, MEME], 250n * USD, 1n))]);
    const view = await h.service.account("trading");
    const chain = view?.chains[0];
    expect(chain?.routers).toEqual([
      { template: "universal-router-2.1.2", address: ROUTER, permit2: PERMIT2 },
      { template: "aerodrome-router", address: AERO_ROUTER, poolFactory: expect.any(String) as unknown },
    ]);
    expect(chain?.listedTokens.map((t) => t.token)).toEqual([WETH, HOOKED, AERO_TOKEN]);
    expect(chain?.budget).toEqual({ dollars: "1000", windowSeconds: 86_400, leftMicroDollars: "750000000" });
    expect(view?.chains[1]?.budget.leftMicroDollars).toBe("0");
  });

  it("reports the budget left as unknown when the ledger cannot be read", async () => {
    const h = await harness();
    h.store.unavailable = true;
    expect((await h.service.account("trading"))?.chains[0]?.budget.leftMicroDollars).toBeNull();
  });
});
