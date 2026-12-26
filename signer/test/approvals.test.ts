// The approvals a swap calls for (section 6), built here and compared byte
// for byte; the bundle forms are tried through the service in
// trading-wallet.test.ts.

import { describe, expect, it } from "vitest";
import { approvalsFor, approvalsMatch, approvalStillListed } from "../src/policy/approvals.js";
import type { SwapReading } from "../src/templates/swap-reading.js";
import type { TradeConfig } from "../src/trade-config.js";
import { AERO_FACTORY, AERO_ROUTER, NATIVE, PERMIT2, ROUTER, trade, USDC, WALLET, WETH } from "./support/intents.js";
import { erc20Approve, permit2Approve } from "./support/swaps.js";

const UR = { template: "universal-router-2.1.2", address: ROUTER, permit2: PERMIT2 } as const;
const AERO = { template: "aerodrome-router", address: AERO_ROUTER, poolFactory: AERO_FACTORY } as const;
const reading: SwapReading = { tokenIn: WETH, amountIn: 5n, tokenOut: USDC, minimumOut: 1n, recipient: WALLET, deadline: 1_800_000_000n };

describe("approvalsFor", () => {
  it("is the token's approval to Permit2, then Permit2's to the router until the deadline", () => {
    expect(approvalsFor(reading, UR)).toEqual([
      { to: WETH, data: erc20Approve(PERMIT2, 5n) },
      { to: PERMIT2, data: permit2Approve(WETH, ROUTER, 5n, 1_800_000_000n) },
    ]);
  });

  it("is the token's approval to Aerodrome's router", () => {
    expect(approvalsFor(reading, AERO)).toEqual([{ to: WETH, data: erc20Approve(AERO_ROUTER, 5n) }]);
  });

  it("is nothing for the native coin, and undefined past Permit2's 48-bit expiration", () => {
    expect(approvalsFor({ ...reading, tokenIn: NATIVE }, UR)).toEqual([]);
    expect(approvalsFor({ ...reading, deadline: 1n << 48n }, UR)).toBeUndefined();
  });
});

describe("approvalsMatch", () => {
  const expected = approvalsFor(reading, UR) ?? [];
  const sent = expected.map((call, i) => trade({ attemptId: `a${i}`, nonce: 7 + i, to: call.to, data: call.data }));

  it("accepts none, or all of them in order, without value", () => {
    expect(approvalsMatch([], expected)).toBe(true);
    expect(approvalsMatch(sent, expected)).toBe(true);
    expect(approvalsMatch(sent.slice(1), expected)).toBe(false);
    expect(approvalsMatch([sent[1], sent[0]].filter((x) => x !== undefined), expected)).toBe(false);
    expect(approvalsMatch(sent.map((intent) => ({ ...intent, value: 1n })), expected)).toBe(false);
  });
});

// An approval the ledger holds is replaced on its own without the policy
// (ADR-003 section 5), so its spender is checked against today's routers.
describe("approvalStillListed", () => {
  const both = { routers: [UR, AERO] } as unknown as TradeConfig;
  const onlyAero = { routers: [AERO] } as unknown as TradeConfig;
  const onlyUr = { routers: [UR] } as unknown as TradeConfig;
  const tokenToPermit2 = { to: WETH, data: erc20Approve(PERMIT2, 5n) };
  const permit2ToRouter = { to: PERMIT2, data: permit2Approve(WETH, ROUTER, 5n, 1_800_000_000n) };
  const tokenToAero = { to: WETH, data: erc20Approve(AERO_ROUTER, 5n) };

  it("holds for each approval a listed router's swap calls for, whatever the token", () => {
    expect(approvalStillListed(tokenToPermit2, both)).toBe(true);
    expect(approvalStillListed(permit2ToRouter, both)).toBe(true);
    expect(approvalStillListed(tokenToAero, both)).toBe(true);
    expect(approvalStillListed({ to: USDC, data: erc20Approve(PERMIT2, 1n) }, onlyUr)).toBe(true);
  });

  it("fails once the router is off the list", () => {
    expect(approvalStillListed(tokenToPermit2, onlyAero)).toBe(false);
    expect(approvalStillListed(permit2ToRouter, onlyAero)).toBe(false);
    expect(approvalStillListed(tokenToAero, onlyUr)).toBe(false);
    expect(approvalStillListed(tokenToAero, { routers: [] } as unknown as TradeConfig)).toBe(false);
  });

  it("fails for a spender no listed router's swap calls for", () => {
    // The token straight to the Universal Router, which pulls through Permit2 only.
    expect(approvalStillListed({ to: WETH, data: erc20Approve(ROUTER, 5n) }, both)).toBe(false);
    // Permit2's approval to another spender, and Permit2's approval sent somewhere that is not Permit2.
    expect(approvalStillListed({ to: PERMIT2, data: permit2Approve(WETH, AERO_ROUTER, 5n, 1_800_000_000n) }, both)).toBe(false);
    expect(approvalStillListed({ to: WETH, data: permit2ToRouter.data }, both)).toBe(false);
    expect(approvalStillListed({ to: WETH, data: erc20Approve(WALLET, 5n) }, both)).toBe(false);
  });

  it("fails for calldata that is no approval", () => {
    expect(approvalStillListed({ to: WETH, data: "0x" }, both)).toBe(false);
    expect(approvalStillListed({ to: PERMIT2, data: "0x87517c45" }, both)).toBe(false);
    expect(approvalStillListed({ to: WETH, data: "0x095ea7b3" }, both)).toBe(false);
  });
});
