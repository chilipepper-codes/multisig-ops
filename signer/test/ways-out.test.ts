// Recognising the ways out of section 6's first table, strictly; and the
// approval reset, a way out for known spenders only (section 6, "The approval
// reset is signed for known spenders only").

import { describe, expect, it } from "vitest";
import type { Intent } from "../src/intent.js";
import { recogniseWayOut } from "../src/policy/ways-out.js";
import type { Refusal } from "../src/refusal.js";
import {
  AERO_ROUTER,
  CHAIN_WITHOUT_DESTINATION,
  DESTINATION,
  erc20Call,
  harness,
  MEME,
  PERMIT2,
  REVOKE_ONLY_SPENDER,
  ROUTER,
  TEST_CONFIG,
  TOKEN,
  trade,
  UNKNOWN_SPENDER,
  USDC,
  waysOut,
  WALLET,
  WETH,
} from "./support/harness.js";
import { erc20Approve, execute, urBundle, v2Input } from "./support/swaps.js";
import { testPolicy } from "./support/test-policy.js";

const account = TEST_CONFIG.accounts[0] as (typeof TEST_CONFIG.accounts)[number];
const chain = account.chains[0] as (typeof account.chains)[number];
const otherChain = account.chains[1] as (typeof account.chains)[number];
const recognise = (intent: Intent) => recogniseWayOut(intent, account, chain);
const reset = (spender: string, overrides: Partial<Intent> = {}): Intent =>
  trade({ to: TOKEN, data: erc20Call("approve", spender as Intent["to"], 0n), ...overrides });

describe("recogniseWayOut", () => {
  it.each(Object.entries(waysOut()))("recognises %s", (kind, intent) => {
    expect(recognise(intent)).toBe(kind);
  });

  it("recognises a destination written in lower case, a zero-value native transfer and a cancel at any fee", () => {
    expect(recognise(trade({ to: TOKEN, data: erc20Call("transfer", DESTINATION.toLowerCase() as `0x${string}`, 1n) }))).toBe("token-transfer");
    expect(recognise(trade({ to: DESTINATION, data: "0x", value: 0n }))).toBe("native-transfer");
    expect(recognise(trade({ to: WALLET, data: "0x", value: 0n, maxFeePerGas: 10n ** 15n }))).toBe("cancel");
  });

  const badWord = `0x095ea7b3${"ff".repeat(12)}${ROUTER.slice(2).toLowerCase()}${"0".repeat(64)}` as const;
  it.each([
    ["native coin to an address not on the list", trade({ to: ROUTER, data: "0x", value: 1n })],
    ["a transfer to the wallet itself with value (not a cancel)", trade({ to: WALLET, data: "0x", value: 1n })],
    ["a token transfer to an address not on the list", trade({ to: TOKEN, data: erc20Call("transfer", ROUTER, 1n) })],
    ["a token transfer with value", trade({ to: TOKEN, data: erc20Call("transfer", DESTINATION, 1n), value: 1n })],
    ["a token transfer with trailing bytes", trade({ to: TOKEN, data: `${erc20Call("transfer", DESTINATION, 1n)}00` })],
    ["a token transfer cut short", trade({ to: TOKEN, data: erc20Call("transfer", DESTINATION, 1n).slice(0, -2) as `0x${string}` })],
    ["an approval above zero", trade({ to: TOKEN, data: erc20Call("approve", ROUTER, 1n) })],
    ["an approval to zero with dirty upper bytes in the spender word", trade({ to: TOKEN, data: badWord })],
    ["an approval to zero with value", trade({ to: TOKEN, data: erc20Call("approve", ROUTER, 0n), value: 1n })],
    ["an approval to zero with trailing bytes", trade({ to: TOKEN, data: `${erc20Call("approve", ROUTER, 0n)}00` })],
    ["an approval to zero cut short", trade({ to: TOKEN, data: erc20Call("approve", ROUTER, 0n).slice(0, -2) as `0x${string}` })],
    ["an approval above zero to an unknown spender", trade({ to: TOKEN, data: erc20Call("approve", UNKNOWN_SPENDER, 1n) })],
    ["an unknown spender's reset with trailing bytes", trade({ to: TOKEN, data: `${erc20Call("approve", UNKNOWN_SPENDER, 0n)}00` })],
    ["transferFrom to a destination", trade({ to: TOKEN, data: `0x23b872dd${erc20Call("transfer", DESTINATION, 1n).slice(10)}` })],
    ["a router call", trade()],
    ["calldata to the wallet itself", trade({ to: WALLET, data: "0x00" })],
  ])("does not take %s for a way out", (_name, intent) => {
    expect(recognise(intent)).toBeUndefined();
  });
});

describe("the approval reset, for known spenders only", () => {
  it.each([
    ["a listed universal router", ROUTER],
    ["a listed Aerodrome router", AERO_ROUTER],
    ["the Permit2 a listed router names", PERMIT2],
    ["a spender kept for revoking only", REVOKE_ONLY_SPENDER],
    ["a known spender written in lower case", PERMIT2.toLowerCase()],
  ])("is a way out for %s", (_name, spender) => {
    expect(recognise(reset(spender))).toBe("approval-to-zero");
  });

  it("is a way out for a known spender whatever the target: the signer cannot see a contract's kind", () => {
    expect(recognise(reset(ROUTER, { to: ROUTER }))).toBe("approval-to-zero");
  });

  it.each([
    ["a spender on no list", UNKNOWN_SPENDER],
    ["a destination", DESTINATION],
    ["the wallet itself", WALLET],
    ["a token", MEME],
    ["the zero address", `0x${"0".repeat(40)}`],
  ])("is refused for %s, with its own rule", (_name, spender) => {
    const result = recognise(reset(spender)) as Refusal;
    expect(result).toMatchObject({ result: "refused", rule: "approval-reset-unknown-spender" });
    expect(result.reason).toMatch(/break-glass/);
  });

  it("is refused for the same bytes aimed at a contract that is not a token (an NFT's approve of token 0)", () => {
    const nft = "0x00000000000000000000000000000000000000Cd";
    expect(recognise(reset(UNKNOWN_SPENDER, { to: nft }))).toMatchObject({ rule: "approval-reset-unknown-spender" });
  });

  it("knows a chain's spenders on that chain only", () => {
    expect(recogniseWayOut(reset(REVOKE_ONLY_SPENDER), account, otherChain)).toMatchObject({ rule: "approval-reset-unknown-spender" });
    expect(recogniseWayOut(reset(AERO_ROUTER), account, otherChain)).toMatchObject({ rule: "approval-reset-unknown-spender" });
    expect(recogniseWayOut(reset(ROUTER), account, otherChain)).toBe("approval-to-zero"); // kept for revoking only there
  });

  it("is refused by the service under every policy, with the ledger and the chain down, and nothing is signed", async () => {
    for (const policy of [undefined, testPolicy()]) {
      const h = await harness(policy);
      h.store.unavailable = true;
      h.chain.count = "fails";
      for (const chainId of [chain.chainId, CHAIN_WITHOUT_DESTINATION]) {
        expect(await h.service.sign([reset(UNKNOWN_SPENDER, { chainId })])).toMatchObject({ rule: "approval-reset-unknown-spender" });
      }
      expect(h.key.signCalls).toBe(0);
    }
  });

  it("is refused inside a bundle, in front of a swap the trade rules would sign", async () => {
    const amountIn = 10n ** 18n;
    const swap = execute("0x08", [v2Input({ path: [WETH, USDC], amountIn, amountOutMin: 2_980n * 10n ** 6n })]);
    const bundle = urBundle(WETH, amountIn, swap);
    const h = await harness();
    expect(await h.service.sign(bundle)).toMatchObject({ result: "signed" });
    const withReset = bundle.map((intent, i) => (i === 0 ? { ...intent, data: erc20Approve(UNKNOWN_SPENDER, 0n) } : intent));
    const fresh = await harness();
    expect(await fresh.service.sign(withReset)).toMatchObject({ rule: "approval-reset-unknown-spender" });
    expect(fresh.key.signCalls).toBe(0);
  });

  it("is never signed by the trade rules: a swap of nothing calls for resets to known spenders, which are ways out", async () => {
    const swap = execute("0x08", [v2Input({ path: [WETH, USDC], amountIn: 0n, amountOutMin: 1n })]);
    const h = await harness();
    expect(await h.service.sign(urBundle(WETH, 0n, swap))).toMatchObject({ rule: "way-out-in-bundle" });
    expect(h.key.signCalls).toBe(0);
  });
});
