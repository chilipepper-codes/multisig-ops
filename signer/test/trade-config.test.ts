// The trading policy's configuration (section 9), read strictly: each case
// changes one thing in chain 31337's trading configuration and the start is
// refused.

import { describe, expect, it } from "vitest";
import { ConfigError, parseConfig } from "../src/config.js";
import { findListed, findReserve, findRouter } from "../src/trade-config.js";
import {
  AERO_ROUTER,
  HOOKED,
  MEME,
  NATIVE,
  ROUTER,
  testConfigJson,
  USDC,
  WETH,
} from "./support/harness.js";

type Json = Record<string, unknown>;
const chain = (config: Json): Json => (((config.accounts as Json[])[0] as Json).chains as Json[])[0] as Json;
const list = (config: Json, field: string): Json[] => chain(config)[field] as Json[];
const first = (config: Json, field: string, i = 0): Json => list(config, field)[i] as Json;
const pool = (config: Json, i: number): Json => first(config, "listedTokens", i).pool as Json;

describe("the trading configuration", () => {
  it("reads the routers, reserve assets, listed tokens and budget of the test configuration", () => {
    const trade = parseConfig(testConfigJson()).accounts[0]?.chains[0]?.trade;
    if (trade === undefined) throw new Error("no trade configuration");
    expect(findRouter(trade, ROUTER)?.template).toBe("universal-router-2.1.2");
    expect(findRouter(trade, AERO_ROUTER)?.template).toBe("aerodrome-router");
    expect(findRouter(trade, USDC)).toBeUndefined();
    expect(findListed(trade, HOOKED)?.pool.kind).toBe("uniswap-v4");
    expect(findReserve(trade, NATIVE)?.kind).toBe("ether");
    expect(findReserve(trade, MEME)).toBeUndefined();
    expect(trade.budget).toEqual({ dollars: 1000n, windowSeconds: 86_400 });
    expect(trade.etherPricedBy).toBe(WETH);
  });

  it("reads a chain with no ether and nothing to price it", () => {
    const config = testConfigJson();
    chain(config).reserveAssets = [{ token: USDC, kind: "dollar-stablecoin", decimals: 6 }];
    chain(config).etherPricedBy = null;
    expect(parseConfig(config).accounts[0]?.chains[0]?.trade.etherPricedBy).toBeNull();
  });

  const cases: [string, (config: Json) => void][] = [
    ["routers that are not a list", (c) => { chain(c).routers = {}; }],
    ["an unknown template", (c) => { first(c, "routers").template = "universal-router-2.0"; }],
    ["a universal router without Permit2", (c) => { delete first(c, "routers").permit2; }],
    ["an Aerodrome router with Permit2", (c) => { first(c, "routers", 1).permit2 = ROUTER; }],
    ["a router listed twice", (c) => { list(c, "routers").push({ ...first(c, "routers") }); }],
    ["a reserve asset of an unknown kind", (c) => { first(c, "reserveAssets").kind = "euro-stablecoin"; }],
    ["ether with other decimals than 18", (c) => { first(c, "reserveAssets", 1).decimals = 8; }],
    ["the native coin as a stablecoin", (c) => { first(c, "reserveAssets").token = NATIVE; }],
    ["a stablecoin with 37 decimals", (c) => { first(c, "reserveAssets").decimals = 37; }],
    ["a reserve asset listed twice", (c) => { list(c, "reserveAssets").push({ ...first(c, "reserveAssets") }); }],
    ["a listed token against itself", (c) => { first(c, "listedTokens").otherAsset = WETH; }],
    ["a listed token listed twice", (c) => { list(c, "listedTokens").push({ ...first(c, "listedTokens") }); }],
    ["a tolerance of 100%", (c) => { first(c, "listedTokens").toleranceBps = 10_000; }],
    ["a negative tolerance", (c) => { first(c, "listedTokens").toleranceBps = -1; }],
    ["a pool of an unknown kind", (c) => { pool(c, 0).kind = "uniswap-v3"; }],
    ["a v2 pair without its address", (c) => { delete pool(c, 0).pair; }],
    ["an Aerodrome pool with a pair field", (c) => { pool(c, 2).pair = ROUTER; }],
    ["a v2 pool holding the native coin", (c) => { first(c, "listedTokens").otherAsset = NATIVE; }],
    ["a v4 fee above 24 bits", (c) => { pool(c, 1).fee = 0x1000000; }],
    ["a v4 tick spacing of zero", (c) => { pool(c, 1).tickSpacing = 0; }],
    ["a v4 tick spacing above 24 bits", (c) => { pool(c, 1).tickSpacing = 0x800000; }],
    ["ether with nothing to price it", (c) => { chain(c).etherPricedBy = null; }],
    ["ether priced by a token that is not ether", (c) => { chain(c).etherPricedBy = HOOKED; }],
    ["ether priced by an unlisted token", (c) => { chain(c).etherPricedBy = MEME; }],
    ["ether priced against something not a stablecoin", (c) => { first(c, "listedTokens").otherAsset = HOOKED; }],
    [
      "a pricing pool named with no ether reserve",
      (c) => { chain(c).reserveAssets = [{ token: USDC, kind: "dollar-stablecoin", decimals: 6 }]; },
    ],
    ["a budget in a number", (c) => { (chain(c).budget as Json).dollars = 1000; }],
    ["a budget above a trillion dollars", (c) => { (chain(c).budget as Json).dollars = "1000000000001"; }],
    ["a window under a minute", (c) => { (chain(c).budget as Json).windowSeconds = 59; }],
    ["a window over thirty days", (c) => { (chain(c).budget as Json).windowSeconds = 30 * 86_400 + 1; }],
    ["a budget with an unknown field", (c) => { (chain(c).budget as Json).currency = "usd"; }],
  ];
  it.each(cases)("refuses %s", (_name, change) => {
    const config = testConfigJson();
    change(config);
    expect(() => parseConfig(config)).toThrow(ConfigError);
  });
});
