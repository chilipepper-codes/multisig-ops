import { describe, expect, it } from "vitest";
import { MalformedSignature, normaliseLowS, parseDerSignature, SECP256K1_N } from "../src/kms/der.js";
import { encodeDerSignature } from "./support/der-encode.js";

const R = 0x1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdefn;
const S_HIGH_BIT = 0x8000000000000000000000000000000000000000000000000000000000000001n;

describe("parseDerSignature", () => {
  it("reads r and s, with and without a leading zero byte", () => {
    expect(parseDerSignature(encodeDerSignature(R, 5n))).toEqual({ r: R, s: 5n });
    expect(parseDerSignature(encodeDerSignature(R, S_HIGH_BIT))).toEqual({ r: R, s: S_HIGH_BIT });
  });

  const valid = encodeDerSignature(R, 5n);
  it.each([
    ["too short", new Uint8Array([0x30, 0x00])],
    ["not a SEQUENCE", Uint8Array.from([0x31, ...valid.slice(1)])],
    ["a wrong outer length", Uint8Array.from([0x30, (valid[1] as number) + 1, ...valid.slice(2)])],
    ["trailing bytes", Uint8Array.from([0x30, (valid[1] as number) + 1, ...valid.slice(2), 0x00])],
    ["an INTEGER tag missing", Uint8Array.from([0x30, 0x06, 0x03, 0x01, 0x01, 0x02, 0x01, 0x01])],
    ["an empty INTEGER", Uint8Array.from([0x30, 0x06, 0x02, 0x00, 0x02, 0x01, 0x01, 0x00])],
    ["an INTEGER past the end", Uint8Array.from([0x30, 0x06, 0x02, 0x01, 0x01, 0x02, 0x05, 0x01])],
    ["a negative INTEGER", Uint8Array.from([0x30, 0x06, 0x02, 0x01, 0x81, 0x02, 0x01, 0x01])],
    ["a non-minimal INTEGER", Uint8Array.from([0x30, 0x07, 0x02, 0x02, 0x00, 0x01, 0x02, 0x01, 0x01])],
    ["r of zero", encodeDerSignature(0n, 5n)],
    ["s of n", encodeDerSignature(R, SECP256K1_N)],
    ["a long-form length", Uint8Array.from([0x30, 0x81, 0x06, 0x02, 0x01, 0x01, 0x02, 0x01, 0x01])],
  ])("refuses %s", (_name, der) => {
    expect(() => parseDerSignature(der)).toThrow(MalformedSignature);
  });
});

describe("normaliseLowS", () => {
  it("keeps a low s and turns a high s into n - s", () => {
    expect(normaliseLowS({ r: R, s: 5n })).toEqual({ r: R, s: 5n });
    expect(normaliseLowS({ r: R, s: SECP256K1_N - 5n })).toEqual({ r: R, s: 5n });
    const half = SECP256K1_N >> 1n;
    expect(normaliseLowS({ r: R, s: half }).s).toBe(half);
    expect(normaliseLowS({ r: R, s: half + 1n }).s).toBe(SECP256K1_N - half - 1n);
  });
});
