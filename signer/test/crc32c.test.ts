import { describe, expect, it } from "vitest";
import { crc32c } from "../src/google/crc32c.js";

describe("crc32c", () => {
  // RFC 3720 appendix B.4 and the common check value of CRC-32C.
  it("matches the published check value of '123456789'", () => {
    expect(crc32c(Buffer.from("123456789", "ascii"))).toBe(0xe3069283);
  });
  it("matches RFC 3720's vectors: 32 bytes of zeros, of ones, ascending", () => {
    expect(crc32c(new Uint8Array(32))).toBe(0x8a9136aa);
    expect(crc32c(new Uint8Array(32).fill(0xff))).toBe(0x62a8ab43);
    expect(crc32c(Uint8Array.from({ length: 32 }, (_, i) => i))).toBe(0x46dd794e);
  });
  it("is 0 for no bytes", () => {
    expect(crc32c(new Uint8Array(0))).toBe(0);
  });
});
