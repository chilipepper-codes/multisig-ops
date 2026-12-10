// Recognising the ways out of section 6's first table, strictly.

import { describe, expect, it } from "vitest";
import type { Intent } from "../src/intent.js";
import { recogniseWayOut } from "../src/policy/ways-out.js";
import { DESTINATION, erc20Call, ROUTER, TEST_CONFIG, TOKEN, trade, waysOut, WALLET } from "./support/harness.js";

const account = TEST_CONFIG.accounts[0] as (typeof TEST_CONFIG.accounts)[number];
const chain = account.chains[0] as (typeof account.chains)[number];
const recognise = (intent: Intent) => recogniseWayOut(intent, account, chain);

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
    ["transferFrom to a destination", trade({ to: TOKEN, data: `0x23b872dd${erc20Call("transfer", DESTINATION, 1n).slice(10)}` })],
    ["a router call", trade()],
    ["calldata to the wallet itself", trade({ to: WALLET, data: "0x00" })],
  ])("does not take %s for a way out", (_name, intent) => {
    expect(recognise(intent)).toBeUndefined();
  });
});
