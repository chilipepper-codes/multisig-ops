import { describe, expect, it } from "vitest";
import { claimFromIntent, decodeClaim, decodeIndex, encodeClaim, encodeIndex, MalformedRecord } from "../src/ledger/records.js";
import { trade } from "./support/intents.js";

describe("the ledger's records", () => {
  const claim = claimFromIntent(trade(), "2026-12-10T12:00:00.000Z");
  const signed = { ...claim, signed: { raw: "0x02f8" as const, hash: `0x${"ab".repeat(32)}` as const } };

  it("round-trip a claim, unsigned and signed, and an index", () => {
    expect(decodeClaim(encodeClaim(claim))).toEqual(claim);
    expect(decodeClaim(encodeClaim(signed))).toEqual(signed);
    expect(decodeIndex(encodeIndex(42))).toBe(42);
  });

  it.each([
    ["a signed transaction without its hash", { ...encodeClaim(signed), signedHash: null }],
    ["no signed fields at all", Object.fromEntries(Object.entries(encodeClaim(claim)).filter(([k]) => !k.startsWith("signed")))],
    ["an amount that is not one", { ...encodeClaim(claim), value: "1e18" }],
    ["a hash of the wrong length", { ...encodeClaim(claim), intentHash: "0x12" }],
    ["a missing attempt id", { ...encodeClaim(claim), attemptId: null }],
  ])("refuse a claim with %s", (_name, data) => {
    expect(() => decodeClaim(data)).toThrow(MalformedRecord);
  });

  it.each([["x"], ["01"], [String(2 ** 53)]])("refuse an index nonce of %s", (nonce) => {
    expect(() => decodeIndex({ nonce })).toThrow(MalformedRecord);
  });
});
