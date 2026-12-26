import { describe, expect, it } from "vitest";
import { intentHash, parseSignRequest, transactionContentHash } from "../src/intent.js";
import { InvalidInput } from "../src/strict-json.js";
import { trade, wireIntent } from "./support/intents.js";

describe("parseSignRequest", () => {
  it("reads intents, amounts as bigints, addresses checksummed and calldata in lower case", () => {
    const [intent] = parseSignRequest({
      intents: [wireIntent({ to: "0x70997970c51812dc3a010c7d01b50e0d17dc79c8", data: "0xABCD", value: "1000000000000000000000" })],
    });
    expect(intent).toEqual({
      attemptId: "attempt-1",
      account: "trading",
      chainId: 31337,
      to: "0x70997970C51812dc3A010C7d01b50e0d17dc79C8",
      data: "0xabcd",
      value: 10n ** 21n,
      gas: 300_000n,
      maxFeePerGas: 2_000_000_000n,
      maxPriorityFeePerGas: 1_000_000_000n,
      nonce: 7,
    });
  });

  it.each([
    ["a body that is not an object", "intents"],
    ["no intents", { intents: [] }],
    ["intents that are not a list", { intents: {} }],
    ["an unknown field beside intents", { intents: [wireIntent()], dryRun: true }],
    ["an intent that is not an object", { intents: [null] }],
    ["an unknown intent field (an access list)", { intents: [wireIntent({ accessList: [] })] }],
    ["a missing nonce", { intents: [Object.fromEntries(Object.entries(wireIntent()).filter(([k]) => k !== "nonce"))] }],
    ["a contract creation (no target)", { intents: [wireIntent({ to: null })] }],
    ["a target with a bad checksum", { intents: [wireIntent({ to: "0x70997970C51812dc3A010C7d01b50e0d17dc79c8" })] }],
    ["calldata of an odd length", { intents: [wireIntent({ data: "0x123" })] }],
    ["a value as a number", { intents: [wireIntent({ value: 0 })] }],
    ["a value with a leading zero", { intents: [wireIntent({ value: "01" })] }],
    ["a negative value", { intents: [wireIntent({ value: "-1" })] }],
    ["a value above 2^256 - 1", { intents: [wireIntent({ value: (1n << 256n).toString() })] }],
    ["a gas limit above 2^64 - 1", { intents: [wireIntent({ gas: (1n << 64n).toString() })] }],
    ["a nonce as a string", { intents: [wireIntent({ nonce: "7" })] }],
    ["a negative nonce", { intents: [wireIntent({ nonce: -1 })] }],
    ["an unsafe nonce", { intents: [wireIntent({ nonce: 2 ** 53 })] }],
    ["chain id zero", { intents: [wireIntent({ chainId: 0 })] }],
    ["an attempt id with a slash", { intents: [wireIntent({ attemptId: "a/b" })] }],
    ["an empty attempt id", { intents: [wireIntent({ attemptId: "" })] }],
    ["an account with capitals", { intents: [wireIntent({ account: "Trading" })] }],
  ])("refuses %s", (_name, body) => {
    expect(() => parseSignRequest(body)).toThrow(InvalidInput);
  });
});

describe("the hashes the ledger keeps", () => {
  it("tell intents apart by every field, the attempt id included", () => {
    const base = intentHash(trade());
    for (const change of [
      { attemptId: "x" },
      { nonce: 8 },
      { chainId: 8453 },
      { maxFeePerGas: 3_000_000_000n },
      { maxPriorityFeePerGas: 2n },
      { gas: 1n },
      { value: 1n },
      { data: "0x00" as const },
    ]) {
      expect(intentHash(trade(change))).not.toBe(base);
    }
    expect(intentHash(trade())).toBe(base);
  });

  it("tell transactions apart by target, calldata and value only", () => {
    const base = transactionContentHash(trade());
    expect(transactionContentHash(trade({ attemptId: "x", nonce: 9, maxFeePerGas: 9n, gas: 1n }))).toBe(base);
    expect(transactionContentHash(trade({ value: 1n }))).not.toBe(base);
    expect(transactionContentHash(trade({ data: "0x" }))).not.toBe(base);
  });
});
