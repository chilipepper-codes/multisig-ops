// The browser's part (ADR-003 section 8): the hand-made PKCS #8 checked
// against OpenSSL's own encoding, and the wrapping undone with OpenSSL.

import { constants, createECDH, createPrivateKey, generateKeyPairSync, privateDecrypt } from "node:crypto";
import { readFileSync } from "node:fs";
import { hexToBytes, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { describe, expect, it } from "vitest";
import { encodePkcs8, secp256k1PublicKey, wrapPrivateKey } from "../src/creation/wrap-private-key.js";
import { ANVIL_KEY_0, ANVIL_KEY_1, ANVIL_KEY_2 } from "./support/anvil.js";

const point = (key: Hex) => hexToBytes(privateKeyToAccount(key).publicKey);
const ONE: Hex = `0x${"0".repeat(63)}1`; // leading zeros must stay
const LAST: Hex = "0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364140";

describe("secp256k1PublicKey", () => {
  it.each([ANVIL_KEY_0, ANVIL_KEY_1, ANVIL_KEY_2, ONE, `0x${"0".repeat(63)}2` as Hex, LAST])(
    "gives the point viem derives for the same key (%#)",
    (key) => {
      expect(Buffer.from(secp256k1PublicKey(hexToBytes(key))).equals(Buffer.from(point(key)))).toBe(true);
    },
  );

  it("gives the point OpenSSL derives, for two hundred random keys", () => {
    for (let i = 0; i < 200; i += 1) {
      const ecdh = createECDH("secp256k1");
      ecdh.generateKeys();
      // OpenSSL drops no leading zero here: the private key is 32 bytes.
      const privateKey = Buffer.concat([Buffer.alloc(32), ecdh.getPrivateKey()]).subarray(-32);
      expect(Buffer.from(secp256k1PublicKey(privateKey)).equals(ecdh.getPublicKey())).toBe(true);
    }
  });
});

describe("encodePkcs8", () => {
  it.each([ANVIL_KEY_0, ANVIL_KEY_1, ANVIL_KEY_2, ONE, LAST])("gives byte for byte what OpenSSL gives for the same key (%#)", (key) => {
    const der = Buffer.from(encodePkcs8(hexToBytes(key)));
    const read = createPrivateKey({ key: der, format: "der", type: "pkcs8" });
    expect(read.asymmetricKeyDetails?.namedCurve).toBe("secp256k1");
    expect(read.export({ format: "jwk" }).d).toBe(Buffer.from(hexToBytes(key)).toString("base64url"));
    expect(read.export({ format: "der", type: "pkcs8" }).equals(der)).toBe(true);
  });

  it("carries the key's own public key, whatever the caller holds", () => {
    const der = Buffer.from(encodePkcs8(hexToBytes(ANVIL_KEY_1)));
    expect(der.subarray(-65).equals(Buffer.from(point(ANVIL_KEY_1)))).toBe(true);
  });

  const good = hexToBytes(ANVIL_KEY_0);
  it.each([
    ["a key of 31 bytes", good.slice(1)],
    ["a key of 33 bytes", new Uint8Array(33).fill(1)],
    ["a key of zero", new Uint8Array(32)],
    ["a key at the group's order", hexToBytes("0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141")],
    ["a key above the group's order", new Uint8Array(32).fill(0xff)],
  ])("refuses %s", (_name, privateKey) => {
    expect(() => encodePkcs8(privateKey)).toThrow(/^not a secp256k1 private key$/);
  });
});

describe("wrapPrivateKey", () => {
  const spki = (bits: number) => {
    const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: bits });
    return { pem: publicKey.export({ type: "spki", format: "pem" }) as string, privateKey };
  };

  it("wraps with RSA-OAEP, SHA-256 for the hash and MGF1, and an empty label: OpenSSL unwraps the PKCS #8", { timeout: 60_000 }, async () => {
    const { pem, privateKey } = spki(4096);
    const wrap = () => wrapPrivateKey(hexToBytes(ANVIL_KEY_0), pem);
    const wrapped = Buffer.from(await wrap(), "base64");
    expect(wrapped).toHaveLength(512);
    const der = privateDecrypt({ key: privateKey, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha256" }, wrapped);
    expect(der.equals(Buffer.from(encodePkcs8(hexToBytes(ANVIL_KEY_0))))).toBe(true);
    expect(await wrap()).not.toBe(wrapped.toString("base64")); // the padding is random
  });

  it("refuses a wrapping key of another size, or that is not a PEM public key", async () => {
    const wrap = (pem: string) => wrapPrivateKey(hexToBytes(ANVIL_KEY_0), pem);
    await expect(wrap(spki(2048).pem)).rejects.toThrow(/4096-bit/);
    await expect(wrap("not a pem")).rejects.toThrow(/not a PEM public key/);
  });

  it("imports nothing, so that the app can use the very same file", () => {
    const source = readFileSync(new URL("../src/creation/wrap-private-key.ts", import.meta.url), "utf8");
    expect(source).not.toMatch(/^import |require\(|import\(|\bBuffer\b|process\./m);
  });
});
