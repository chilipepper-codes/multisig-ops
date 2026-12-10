// The router templates (ADR-003 section 7), one change at a time: what each
// reads from a well-formed swap, and the must-fail list, one case per way a
// call can do something other than one exact-in swap paid to the wallet.
// The real transactions the layouts were checked against are in
// router-vectors.test.ts; what the routers do with them is in test/fork/.

import { concat, getAddress, type Hex } from "viem";
import { describe, expect, it } from "vitest";
import { readAerodromeRouter } from "../src/templates/aerodrome-router.js";
import { readSwap } from "../src/templates/templates.js";
import { readUniversalRouter } from "../src/templates/universal-router.js";
import type { RouterCall } from "../src/templates/swap-reading.js";
import type { RouterConfig } from "../src/trade-config.js";
import { AERO_FACTORY, AERO_ROUTER, AERO_TOKEN, DESTINATION, HOOKED, MEME, NATIVE, PERMIT2, ROUTER, USDC, WALLET, WETH } from "./support/intents.js";
import {
  aerodromeSwap,
  currencyAmount,
  DEADLINE,
  execute,
  sweepInput,
  v2Input,
  v3Input,
  v3Path,
  v4Input,
  v4SwapParams,
  type V4Single,
} from "./support/swaps.js";

const UR: Extract<RouterConfig, { template: "universal-router-2.1.2" }> = {
  template: "universal-router-2.1.2",
  address: ROUTER,
  permit2: PERMIT2,
};
const AERO: Extract<RouterConfig, { template: "aerodrome-router" }> = {
  template: "aerodrome-router",
  address: AERO_ROUTER,
  poolFactory: AERO_FACTORY,
};

const ur = (data: Hex, value = 0n): RouterCall => ({ to: ROUTER, data, value });
const readUr = (data: Hex, value = 0n) => readUniversalRouter(ur(data, value), WALLET);
const readAero = (data: Hex, value = 0n) => readAerodromeRouter({ to: AERO_ROUTER, data, value }, WALLET, AERO);

const v2 = (overrides: Partial<Parameters<typeof v2Input>[0]> = {}) =>
  v2Input({ path: [WETH, USDC], amountIn: 10n ** 18n, amountOutMin: 2_000n, ...overrides });
const v4Native: V4Single = { currency0: NATIVE, currency1: HOOKED, zeroForOne: true, amountIn: 5_000n, amountOutMinimum: 20_000n };

describe("the universal router template reads", () => {
  it("a v2 exact-in swap paid to MSG_SENDER", () => {
    expect(readUr(execute("0x08", [v2()]))).toEqual({
      tokenIn: WETH,
      amountIn: 10n ** 18n,
      tokenOut: USDC,
      minimumOut: 2_000n,
      recipient: WALLET,
      deadline: DEADLINE,
    });
  });

  it("a v2 swap paid to the wallet's own address, then a sweep to the wallet", () => {
    expect(readUr(execute("0x0804", [v2({ recipient: WALLET }), sweepInput(USDC, WALLET)]))).toMatchObject({ tokenOut: USDC });
  });

  it("a v2 swap over three hops", () => {
    expect(readUr(execute("0x08", [v2({ path: [WETH, MEME, AERO_TOKEN, USDC] })]))).toMatchObject({ tokenIn: WETH, tokenOut: USDC });
  });

  it("a v3 exact-in swap of one and of three hops", () => {
    const one = readUr(execute("0x00", [v3Input({ path: v3Path([USDC, WETH]), amountIn: 7n, amountOutMin: 3n })]));
    expect(one).toMatchObject({ tokenIn: USDC, amountIn: 7n, tokenOut: WETH, minimumOut: 3n });
    const three = readUr(execute("0x00", [v3Input({ path: v3Path([USDC, MEME, AERO_TOKEN, WETH], 3000) })]));
    expect(three).toMatchObject({ tokenIn: USDC, tokenOut: WETH });
  });

  it("a v4 single swap spending the native coin, sent as exactly the amount in", () => {
    expect(readUr(execute("0x10", [v4Input(v4Native)]), 5_000n)).toEqual({
      tokenIn: NATIVE,
      amountIn: 5_000n,
      tokenOut: HOOKED,
      minimumOut: 20_000n,
      recipient: WALLET,
      deadline: DEADLINE,
    });
  });

  it("a v4 single swap into the native coin, and a hooked pool", () => {
    const sale = { ...v4Native, zeroForOne: false, hooks: getAddress("0x00000000000000000000000000000000000000c4") };
    expect(readUr(execute("0x10", [v4Input(sale)]))).toMatchObject({ tokenIn: HOOKED, tokenOut: NATIVE });
  });

  it("a v4 swap's minimum as the stricter of the swap's and TAKE_ALL's", () => {
    expect(readUr(execute("0x10", [v4Input(v4Native, { takeMinimum: 30_000n })]), 5_000n)).toMatchObject({ minimumOut: 30_000n });
  });

  it("through the dispatcher, by the router's configured template", () => {
    expect(readSwap(ur(execute("0x08", [v2()])), WALLET, UR)).toMatchObject({ tokenIn: WETH });
    const aero = aerodromeSwap({ routes: [{ from: USDC, to: AERO_TOKEN }] });
    expect(readSwap({ to: AERO_ROUTER, data: aero, value: 0n }, WALLET, AERO)).toMatchObject({ tokenOut: AERO_TOKEN });
  });
});

describe("the universal router template's must-fail list", () => {
  const cases: [string, string, Hex, bigint?][] = [
    ["another function of the router", "call-not-allowed", "0x24856bc3"],
    ["calldata cut short", "calldata-not-canonical", execute("0x08", [v2()]).slice(0, 100) as Hex],
    ["trailing bytes", "calldata-not-canonical", concat([execute("0x08", [v2()]), "0x00"])],
    ["a v2 input with trailing bytes", "calldata-not-canonical", execute("0x08", [concat([v2(), "0x00"])])],
    ["two commands and one input", "calldata-not-canonical", execute("0x0804", [v2()])],
    ["no command at all", "command-not-allowed", execute("0x", [])],
    ["a command allowed to revert", "command-not-allowed", execute("0x88", [v2()])],
    ["an unknown command (Permit2's signed permit)", "command-not-allowed", execute("0x0a", ["0x"])],
    ["a fee-on-top command (PAY_PORTION)", "command-not-allowed", execute("0x0806", [v2(), "0x"])],
    ["a transfer out of the router", "command-not-allowed", execute("0x0805", [v2(), "0x"])],
    ["an unwrap to another address", "command-not-allowed", execute("0x080c", [v2(), "0x"])],
    ["an exact-out swap", "command-not-allowed", execute("0x09", [v2()])],
    ["a second swap hidden behind the first", "more-than-one-swap", execute("0x0800", [v2(), v3Input({ path: v3Path([USDC, WETH]) })])],
    ["a second swap behind a sweep", "command-not-allowed", execute("0x0408", [sweepInput(USDC), v2()])],
    ["a sweep alone", "command-not-allowed", execute("0x04", [sweepInput(USDC)])],
    ["two sweeps", "command-not-allowed", execute("0x080404", [v2(), sweepInput(USDC), sweepInput(WETH)])],
    ["a v2 swap paid to another address", "recipient-not-wallet", execute("0x08", [v2({ recipient: DESTINATION })])],
    ["a v2 swap paid to the router itself (ADDRESS_THIS)", "recipient-not-wallet", execute("0x08", [v2({ recipient: "0x0000000000000000000000000000000000000002" })])],
    ["a sweep to another address", "recipient-not-wallet", execute("0x0804", [v2(), sweepInput(USDC, DESTINATION)])],
    ["a sweep's input with trailing bytes", "calldata-not-canonical", execute("0x0804", [v2(), concat([sweepInput(USDC), "0x00"])])],
    ["a swap paid from the router's balance", "swap-not-readable", execute("0x08", [v2({ payerIsUser: false })])],
    ["an amount in of zero (already in the router)", "swap-not-readable", execute("0x08", [v2({ amountIn: 0n })])],
    ["an amount in above 160 bits", "swap-not-readable", execute("0x08", [v2({ amountIn: 1n << 160n })])],
    ["a per-hop price array", "swap-not-readable", execute("0x08", [v2({ minHop: [1n] })])],
    ["a one-token path", "swap-not-readable", execute("0x08", [v2({ path: [WETH] })])],
    ["a five-token path", "swap-not-readable", execute("0x08", [v2({ path: [WETH, MEME, AERO_TOKEN, HOOKED, USDC] })])],
    ["a path through a token twice", "swap-not-readable", execute("0x08", [v2({ path: [WETH, USDC, WETH] })])],
    ["a v2 path with the native coin", "swap-not-readable", execute("0x08", [v2({ path: [NATIVE, USDC] })])],
    ["a v3 path of a token alone", "swap-not-readable", execute("0x00", [v3Input({ path: v3Path([USDC]) })])],
    ["a v3 path cut mid-hop", "swap-not-readable", execute("0x00", [v3Input({ path: v3Path([USDC, WETH]).slice(0, -2) as Hex })])],
    ["a v3 path of four hops", "swap-not-readable", execute("0x00", [v3Input({ path: v3Path([USDC, MEME, AERO_TOKEN, HOOKED, WETH]) })])],
    ["a v3 swap paid to another address", "recipient-not-wallet", execute("0x00", [v3Input({ path: v3Path([USDC, WETH]), recipient: DESTINATION })])],
    ["a v3 input with trailing bytes", "calldata-not-canonical", execute("0x00", [concat([v3Input({ path: v3Path([USDC, WETH]) }), "0x00"])])],
    ["v2 and v3 sent with value", "value-not-matching", execute("0x08", [v2()]), 1n],
    ["a v4 input with trailing bytes", "calldata-not-canonical", execute("0x10", [concat([v4Input(v4Native), "0x00"])])],
    ["v4 actions without their parameters", "calldata-not-canonical", execute("0x10", [v4Input(v4Native, { actions: "0x060c0f", params: [] })])],
    ["two v4 swaps", "more-than-one-swap", execute("0x10", [v4Input(v4Native, { actions: "0x06060c0f", params: ["0x", "0x", "0x", "0x"] })])],
    ["a v4 multi-hop swap", "command-not-allowed", execute("0x10", [v4Input(v4Native, { actions: "0x070c0f", params: ["0x", "0x", "0x"] })])],
    ["a v4 TAKE to another address", "command-not-allowed", execute("0x10", [v4Input(v4Native, { actions: "0x060c0e", params: ["0x", "0x", "0x"] })])],
    ["a v4 SETTLE of an open delta", "command-not-allowed", execute("0x10", [v4Input(v4Native, { actions: "0x060b0f", params: ["0x", "0x", "0x"] })])],
    ["a v4 swap without its TAKE_ALL", "command-not-allowed", execute("0x10", [v4Input(v4Native, { actions: "0x060c", params: ["0x", "0x"] })])],
    [
      "a v4 swap's parameters with trailing bytes",
      "calldata-not-canonical",
      execute("0x10", [v4Input(v4Native, { params: [concat([v4SwapParams(v4Native), "0x00"]), currencyAmount(NATIVE, 5_000n), currencyAmount(HOOKED, 0n)] })]),
    ],
    ["a v4 pool key out of order", "swap-not-readable", execute("0x10", [v4Input({ ...v4Native, currency0: HOOKED, currency1: NATIVE })])],
    ["a v4 amount in of zero (an open delta)", "swap-not-readable", execute("0x10", [v4Input({ ...v4Native, amountIn: 0n })])],
    ["a v4 per-hop price", "swap-not-readable", execute("0x10", [v4Input({ ...v4Native, minHopPriceX36: 1n })])],
    ["v4 hook data", "swap-not-readable", execute("0x10", [v4Input({ ...v4Native, hookData: "0x01" })])],
    [
      "a v4 SETTLE_ALL above the amount in",
      "swap-not-readable",
      execute("0x10", [v4Input(v4Native, { params: [v4SwapParams(v4Native), currencyAmount(NATIVE, 5_001n), currencyAmount(HOOKED, 0n)] })]),
    ],
    [
      "a v4 SETTLE_ALL of another currency",
      "swap-not-readable",
      execute("0x10", [v4Input(v4Native, { params: [v4SwapParams(v4Native), currencyAmount(HOOKED, 5_000n), currencyAmount(HOOKED, 0n)] })]),
    ],
    [
      "a v4 TAKE_ALL of another currency",
      "swap-not-readable",
      execute("0x10", [v4Input(v4Native, { params: [v4SwapParams(v4Native), currencyAmount(NATIVE, 5_000n), currencyAmount(USDC, 0n)] })]),
    ],
    ["a native v4 swap sent without its value", "value-not-matching", execute("0x10", [v4Input(v4Native)]), 0n],
    ["a native v4 swap sent with more value", "value-not-matching", execute("0x10", [v4Input(v4Native)]), 5_001n],
  ];
  it.each(cases)("refuses %s (%s)", (_name, rule, data, value = 0n) => {
    expect(readUr(data, value)).toMatchObject({ result: "refused", rule });
  });
});

describe("the Aerodrome router template", () => {
  const route = { from: USDC, to: AERO_TOKEN };

  it("reads a one-route swap paid to the wallet", () => {
    expect(readAero(aerodromeSwap({ amountIn: 9n, amountOutMin: 4n, routes: [route] }))).toEqual({
      tokenIn: USDC,
      amountIn: 9n,
      tokenOut: AERO_TOKEN,
      minimumOut: 4n,
      recipient: WALLET,
      deadline: DEADLINE,
    });
  });

  it("reads three routes that follow on from each other", () => {
    const routes = [
      { from: USDC, to: WETH },
      { from: WETH, to: MEME, stable: true },
      { from: MEME, to: AERO_TOKEN },
    ];
    expect(readAero(aerodromeSwap({ routes }))).toMatchObject({ tokenIn: USDC, tokenOut: AERO_TOKEN });
  });

  const cases: [string, string, Hex, bigint?][] = [
    ["another function of the router (the native-coin variant)", "call-not-allowed", "0x903638a4"],
    ["trailing bytes", "calldata-not-canonical", concat([aerodromeSwap({ routes: [route] }), "0x00"])],
    ["calldata cut short", "calldata-not-canonical", aerodromeSwap({ routes: [route] }).slice(0, 80) as Hex],
    ["another recipient", "recipient-not-wallet", aerodromeSwap({ routes: [route], to: DESTINATION })],
    ["value sent with it", "value-not-matching", aerodromeSwap({ routes: [route] }), 1n],
    ["an amount in of zero", "swap-not-readable", aerodromeSwap({ amountIn: 0n, routes: [route] })],
    ["no route", "swap-not-readable", aerodromeSwap({ routes: [] })],
    [
      "four routes",
      "swap-not-readable",
      aerodromeSwap({ routes: [{ from: USDC, to: WETH }, { from: WETH, to: MEME }, { from: MEME, to: HOOKED }, { from: HOOKED, to: AERO_TOKEN }] }),
    ],
    ["another pool factory", "swap-not-readable", aerodromeSwap({ routes: [{ ...route, factory: ROUTER }] })],
    ["routes that do not follow on (a second swap hidden behind the first)", "swap-not-readable", aerodromeSwap({ routes: [route, { from: WETH, to: MEME }] })],
    ["a route back through a token", "swap-not-readable", aerodromeSwap({ routes: [route, { from: AERO_TOKEN, to: USDC }] })],
    ["a route from the zero address (read as ether, it could only revert)", "swap-not-readable", aerodromeSwap({ routes: [{ from: NATIVE, to: AERO_TOKEN }] })],
    ["a route to the zero address", "swap-not-readable", aerodromeSwap({ routes: [{ from: USDC, to: NATIVE }] })],
  ];
  it.each(cases)("refuses %s (%s)", (_name, rule, data, value = 0n) => {
    expect(readAero(data, value)).toMatchObject({ result: "refused", rule });
  });
});
