import { describe, expect, it } from "vitest";
import {
  claimFromIntent,
  decodeClaim,
  decodeIndex,
  encodeClaim,
  encodeIndex,
  MalformedRecord,
  withSigned,
} from "../src/ledger/records.js";
import { trade } from "./support/intents.js";

describe("the ledger's records", () => {
  const claim = claimFromIntent(trade(), "2026-12-10T12:00:00.000Z");
  const earlier = `0x${"cd".repeat(32)}` as const;
  const signed = withSigned(claimFromIntent(trade(), "2026-12-10T12:00:00.000Z", [earlier]), {
    raw: "0x02f8",
    hash: `0x${"ab".repeat(32)}`,
  });

  it("round-trip a claim, unsigned and signed, and an index", () => {
    expect(decodeClaim(encodeClaim(claim))).toEqual(claim);
    expect(decodeClaim(encodeClaim(signed))).toEqual(signed);
    expect(signed.signedHashes).toEqual([earlier, `0x${"ab".repeat(32)}`]);
    expect(decodeIndex(encodeIndex(42))).toBe(42);
  });

  it("add a signed transaction's hash once", () => {
    expect(withSigned(signed, { raw: "0x02f9", hash: `0x${"AB".repeat(32)}` }).signedHashes).toEqual(signed.signedHashes);
  });

  it("read a record written before the list of hashes: its latest signed transaction is the only one", () => {
    const oldFormat = (data: ReturnType<typeof encodeClaim>) =>
      Object.fromEntries(Object.entries(data).filter(([field]) => field !== "signedHashes"));
    expect(decodeClaim(oldFormat(encodeClaim(signed))).signedHashes).toEqual([`0x${"ab".repeat(32)}`]);
    expect(decodeClaim(oldFormat(encodeClaim(claim))).signedHashes).toEqual([]);
  });

  const approval = claimFromIntent(trade(), "2026-12-10T12:00:00.000Z", [], { swapNonce: 9, swapDeadline: 1_765_368_600n });

  it("round-trip an approval's record, with the swap it was validated with; a swap's record holds none", () => {
    expect(decodeClaim(encodeClaim(approval))).toEqual(approval);
    expect(decodeClaim(encodeClaim(approval)).approvalFor).toEqual({ swapNonce: 9, swapDeadline: 1_765_368_600n });
    expect(encodeClaim(claim)).toMatchObject({ approvalForSwapNonce: null, approvalForSwapDeadline: null });
    expect(decodeClaim(encodeClaim(claim)).approvalFor).toBeUndefined();
  });

  it("read a record written before the field existed as no approval's", () => {
    const oldFormat = Object.fromEntries(Object.entries(encodeClaim(approval)).filter(([field]) => !field.startsWith("approvalFor")));
    expect(decodeClaim(oldFormat).approvalFor).toBeUndefined();
  });

  it.each([
    ["an approval's swap nonce without its deadline", { ...encodeClaim(approval), approvalForSwapDeadline: null }],
    ["an approval's deadline without its swap nonce", { ...encodeClaim(claim), approvalForSwapDeadline: "1" }],
    ["an approval's swap nonce that is not a nonce", { ...encodeClaim(approval), approvalForSwapNonce: "09" }],
    ["an approval's deadline that is not an amount", { ...encodeClaim(approval), approvalForSwapDeadline: "-1" }],
    ["a signed transaction without its hash", { ...encodeClaim(signed), signedHash: null }],
    ["no signed fields at all", Object.fromEntries(Object.entries(encodeClaim(claim)).filter(([k]) => !k.startsWith("signed")))],
    ["an amount that is not one", { ...encodeClaim(claim), value: "1e18" }],
    ["a hash of the wrong length", { ...encodeClaim(claim), intentHash: "0x12" }],
    ["a missing attempt id", { ...encodeClaim(claim), attemptId: null }],
    ["a list of hashes that is null", { ...encodeClaim(claim), signedHashes: null }],
    ["a list of hashes that is not JSON", { ...encodeClaim(claim), signedHashes: "[" }],
    ["a list of hashes that is not a list", { ...encodeClaim(claim), signedHashes: "{}" }],
    ["a list holding something that is not a hash", { ...encodeClaim(claim), signedHashes: '["0x12"]' }],
    ["a list without the signed transaction's hash", { ...encodeClaim(signed), signedHashes: JSON.stringify([earlier]) }],
  ])("refuse a claim with %s", (_name, data) => {
    expect(() => decodeClaim(data)).toThrow(MalformedRecord);
  });

  it.each([["x"], ["01"], [String(2 ** 53)]])("refuse an index nonce of %s", (nonce) => {
    expect(() => decodeIndex({ nonce })).toThrow(MalformedRecord);
  });
});
