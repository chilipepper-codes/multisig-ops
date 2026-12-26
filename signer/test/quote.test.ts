// The quote and the dollar value, against FakeChainCaller's pools, and the
// budget's arithmetic and record. The quotes' agreement with what the real
// pools give is in test/fork/.

import { describe, expect, it } from "vitest";
import type { ChainConfig } from "../src/config.js";
import { budgetId, decodeBudget, encodeBudget, OPEN, type Debit } from "../src/ledger/budget-record.js";
import { MalformedRecord } from "../src/ledger/records.js";
import { microDollarsOf, toMicroDollars } from "../src/quote/dollars.js";
import { quoteFloor, quoteListedPool, QuoteUnavailable, v2AmountOut } from "../src/quote/quote.js";
import { debitsInWindow, dollars, leftInWindow, spent } from "../src/rules/budget.js";
import type { ListedToken, ReserveAsset, TradeConfig } from "../src/trade-config.js";
import { FakeChainCaller } from "./support/fakes.js";
import { AERO_TOKEN, HOOKED, MEME, NATIVE, NOW, TEST_CONFIG, USDC, WALLET, WETH } from "./support/harness.js";

const trade = (TEST_CONFIG.accounts[0]?.chains[0] as ChainConfig).trade;
const listed = (token: string): ListedToken => trade.listedTokens.find((t) => t.token === token) as ListedToken;
const reserve = (token: string): ReserveAsset => trade.reserveAssets.find((r) => r.token === token) as ReserveAsset;

describe("the quote", () => {
  it("is Uniswap v2's formula: the 0.3% fee, then the constant product, rounded down", () => {
    // UniswapV2Library.getAmountOut(1000, 1e6, 1e6) = 996.
    expect(v2AmountOut(1_000n, 1_000_000n, 1_000_000n)).toBe(996n);
    expect(() => v2AmountOut(1n, 0n, 5n)).toThrow(QuoteUnavailable);
  });

  it("reads each side of a v2 pair in its own token order", async () => {
    const chain = new FakeChainCaller();
    expect(await quoteListedPool(chain, 31337, listed(WETH), WETH, 10n ** 18n)).toBe(2_988_020_943n);
    expect(await quoteListedPool(chain, 31337, listed(WETH), USDC, 3_000n * 10n ** 6n)).toBe(996_006_981_039_903_216n);
  });

  it("refuses a token that is not a side of the pool, before reading anything", async () => {
    const chain = new FakeChainCaller();
    await expect(quoteListedPool(chain, 31337, listed(WETH), MEME, 1n)).rejects.toThrow(QuoteUnavailable);
    expect(chain.calls).toBe(0);
  });

  it("refuses a pool that does not hold the configured pair", async () => {
    const wrongPair: ListedToken = { ...listed(WETH), otherAsset: MEME };
    await expect(quoteListedPool(new FakeChainCaller(), 31337, wrongPair, WETH, 1n)).rejects.toThrow(/not this pair/);
    const wrongPool: ListedToken = { ...listed(AERO_TOKEN), otherAsset: WETH };
    await expect(quoteListedPool(new FakeChainCaller(), 31337, wrongPool, AERO_TOKEN, 1n)).rejects.toThrow(/not this pair/);
  });

  it("asks an Aerodrome pool and the v4 quoter for their own amount out", async () => {
    const chain = new FakeChainCaller();
    expect(await quoteListedPool(chain, 31337, listed(AERO_TOKEN), AERO_TOKEN, 10n)).toBe(5n);
    expect(await quoteListedPool(chain, 31337, listed(HOOKED), NATIVE, 10n)).toBe(50n);
    expect(await quoteListedPool(chain, 31337, listed(HOOKED), HOOKED, 10n)).toBe(2n);
  });

  it("refuses a v4 amount above 128 bits, and a call that reverts or cannot be made", async () => {
    await expect(quoteListedPool(new FakeChainCaller(), 31337, listed(HOOKED), NATIVE, 1n << 128n)).rejects.toThrow(/128 bits/);
    const reverting = new FakeChainCaller();
    const unknownPool: ListedToken = { ...listed(AERO_TOKEN), pool: { kind: "aerodrome-v2", pool: MEME } };
    await expect(quoteListedPool(reverting, 31337, unknownPool, USDC, 1n)).rejects.toThrow(QuoteUnavailable);
    const down = new FakeChainCaller();
    down.fails = true;
    await expect(quoteListedPool(down, 31337, listed(HOOKED), NATIVE, 1n)).rejects.toThrow(/unreachable/);
  });

  it("puts the floor at the quote less the tolerance, rounded up", () => {
    expect(quoteFloor(10_000n, 100)).toBe(9_900n);
    expect(quoteFloor(10_001n, 100)).toBe(9_901n);
    expect(quoteFloor(7n, 0)).toBe(7n);
  });
});

describe("the dollar value of a reserve asset", () => {
  it("counts a stablecoin at a dollar a unit, rounded up to the micro-dollar", async () => {
    expect(toMicroDollars(1n, 6)).toBe(1n);
    expect(toMicroDollars(1n, 18)).toBe(1n);
    expect(toMicroDollars(10n ** 18n, 18)).toBe(1_000_000n);
    expect(toMicroDollars(5n, 0)).toBe(5_000_000n);
    expect(await microDollarsOf(new FakeChainCaller(), 31337, trade, reserve(USDC), 12_345_678n)).toBe(12_345_678n);
  });

  it("values ether, native or wrapped, through ether's listed pool", async () => {
    const chain = new FakeChainCaller();
    expect(await microDollarsOf(chain, 31337, trade, reserve(WETH), 10n ** 18n)).toBe(2_990_997_000n);
    expect(await microDollarsOf(chain, 31337, trade, reserve(NATIVE), 10n ** 18n)).toBe(2_990_997_000n);
  });

  it("values a large amount of ether at the price of a small one, not at what the pool would pay for it", async () => {
    // The fake pair holds 1,000 WETH and 3,000,000 USDC. Selling 500 WETH into it would give
    // under a million dollars, and no amount could ever give more than the pair's 3,000,000.
    const chain = new FakeChainCaller();
    const half = 500n * 10n ** 18n;
    expect(v2AmountOut(half, 1_000n * 10n ** 18n, 3_000_000n * 10n ** 6n)).toBeLessThan(1_000_000n * 10n ** 6n);
    expect(await microDollarsOf(chain, 31337, trade, reserve(WETH), half)).toBe(1_495_498_500_000n);
    expect(await microDollarsOf(chain, 31337, trade, reserve(WETH), 2_000n * 10n ** 18n)).toBe(5_981_994_000_000n);
    // An amount below the reference is valued in proportion, rounded up.
    expect(await microDollarsOf(chain, 31337, trade, reserve(WETH), 1n)).toBe(1n);
  });

  it("refuses when ether's pool pays nothing for the reference amount", async () => {
    const chain = new FakeChainCaller();
    chain.reserves = [1n, 1_000n * 10n ** 18n];
    await expect(microDollarsOf(chain, 31337, trade, reserve(WETH), 10n ** 18n)).rejects.toThrow(/pays nothing/);
  });

  it("refuses when nothing prices ether, or the stablecoin's decimals are not the configuration's", async () => {
    const unpriced: TradeConfig = { ...trade, etherPricedBy: null };
    await expect(microDollarsOf(new FakeChainCaller(), 31337, unpriced, reserve(WETH), 1n)).rejects.toThrow(/prices ether/);
    const chain = new FakeChainCaller();
    chain.usdcDecimals = 8;
    await expect(microDollarsOf(chain, 31337, trade, reserve(USDC), 1n)).rejects.toThrow(/8 decimals/);
    chain.fails = true;
    await expect(microDollarsOf(chain, 31337, trade, reserve(USDC), 1n)).rejects.toThrow(QuoteUnavailable);
  });
});

describe("the budget", () => {
  const at = (secondsAgo: number) => new Date(NOW.getTime() - secondsAgo * 1000).toISOString();
  const debits: Debit[] = [
    { attemptId: "old", at: at(86_400), microDollars: 500_000_000n, outcome: OPEN },
    { attemptId: "recent", at: at(86_399), microDollars: 300_000_000n, outcome: OPEN },
  ];

  it("counts a debit while it is younger than the window", () => {
    expect(debitsInWindow(debits, NOW, 86_400).map((d) => d.attemptId)).toEqual(["recent"]);
    expect(spent(debits)).toBe(800_000_000n);
    expect(leftInWindow(debits, trade.budget, NOW)).toBe(700_000_000n);
    expect(leftInWindow([{ attemptId: "x", at: at(1), microDollars: 2_000_000_000n, outcome: OPEN }], trade.budget, NOW)).toBe(0n);
  });

  it("writes dollars and cents for the owner, rounded down", () => {
    expect(dollars(0n)).toBe("$0.00");
    expect(dollars(1_234_567n)).toBe("$1.23");
    expect(dollars(1_000_000_000n)).toBe("$1000.00");
  });

  it("keeps its debits in a document that reads back as written", () => {
    expect(decodeBudget(encodeBudget(debits))).toEqual(debits);
    expect(budgetId(WALLET, 8453)).toBe(`${WALLET.toLowerCase()}-8453`);
  });

  const HASH = `0x${"7e".repeat(32)}` as const;
  const closed: Debit[] = [
    { attemptId: "landed", at: at(10), microDollars: 100_000_000n, outcome: { state: "landed", hash: HASH } },
    { attemptId: "credited", at: at(9), microDollars: 200_000_000n, outcome: { state: "credited", hash: HASH } },
    { attemptId: "open", at: at(8), microDollars: 50_000_000n, outcome: OPEN },
  ];

  it("keeps each debit's outcome, with the hash that proved it, and reads back as written", () => {
    expect(decodeBudget(encodeBudget(closed))).toEqual(closed);
  });

  it("counts a landed or open debit, not a credited one", () => {
    expect(spent(closed)).toBe(150_000_000n);
    expect(leftInWindow(closed, trade.budget, NOW)).toBe(850_000_000n);
  });

  it("reads a debit written before outcomes existed as open", () => {
    const old = JSON.stringify([{ attemptId: "a", at: at(1), microDollars: "5" }]);
    expect(decodeBudget({ debits: old })).toEqual([{ attemptId: "a", at: at(1), microDollars: 5n, outcome: OPEN }]);
  });

  it.each([
    ["no debits field", {}],
    ["debits that are not JSON", { debits: "[" }],
    ["debits that are not a list", { debits: "{}" }],
    ["a debit that is not an object", { debits: "[1]" }],
    ["a debit without a time", { debits: JSON.stringify([{ attemptId: "a", microDollars: "1" }]) }],
    ["a debit at a time that is not one", { debits: JSON.stringify([{ attemptId: "a", at: "soon", microDollars: "1" }]) }],
    ["a debit with a negative amount", { debits: JSON.stringify([{ attemptId: "a", at: at(1), microDollars: "-1" }]) }],
    ["a debit with an amount as a number", { debits: JSON.stringify([{ attemptId: "a", at: at(1), microDollars: 1 }]) }],
    ["an outcome that is not one", { debits: JSON.stringify([{ attemptId: "a", at: at(1), microDollars: "1", outcome: "maybe" }]) }],
    ["a credit without its hash", { debits: JSON.stringify([{ attemptId: "a", at: at(1), microDollars: "1", outcome: "credited" }]) }],
    ["a landing without its hash", { debits: JSON.stringify([{ attemptId: "a", at: at(1), microDollars: "1", outcome: "landed" }]) }],
    [
      "a credit whose hash is not one",
      { debits: JSON.stringify([{ attemptId: "a", at: at(1), microDollars: "1", outcome: "credited", hash: "0x12" }]) },
    ],
    [
      "an open debit with a hash",
      { debits: JSON.stringify([{ attemptId: "a", at: at(1), microDollars: "1", outcome: "open", hash: `0x${"7e".repeat(32)}` }]) },
    ],
    ["a hash without an outcome", { debits: JSON.stringify([{ attemptId: "a", at: at(1), microDollars: "1", hash: `0x${"7e".repeat(32)}` }]) }],
  ])("refuses a record with %s", (_name, data) => {
    expect(() => decodeBudget(data)).toThrow(MalformedRecord);
  });
});
