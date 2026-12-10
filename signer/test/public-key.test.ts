import { hexToBytes } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { describe, expect, it } from "vitest";
import {
  addressOfPublicKey,
  MalformedPublicKey,
  parseSecp256k1Pem,
  secp256k1PublicKeyToPem,
} from "../src/kms/public-key.js";
import { ANVIL_ADDRESS_0, ANVIL_KEY_0 } from "./support/anvil.js";

const point = hexToBytes(privateKeyToAccount(ANVIL_KEY_0).publicKey);
const pem = secp256k1PublicKeyToPem(point);

describe("the KMS public key", () => {
  it("is read from PEM back to the point, and gives the key's address", () => {
    expect(parseSecp256k1Pem(pem)).toEqual(point);
    expect(addressOfPublicKey(parseSecp256k1Pem(pem))).toBe(ANVIL_ADDRESS_0);
  });

  it("matches the SubjectPublicKeyInfo Node's own crypto writes for the same key", async () => {
    const { createPublicKey } = await import("node:crypto");
    const x = Buffer.from(point.subarray(1, 33)).toString("base64url");
    const y = Buffer.from(point.subarray(33)).toString("base64url");
    const nodePem = createPublicKey({ key: { kty: "EC", crv: "secp256k1", x, y }, format: "jwk" })
      .export({ type: "spki", format: "pem" })
      .toString();
    expect(parseSecp256k1Pem(nodePem)).toEqual(point);
    expect(nodePem.trim()).toBe(pem.trim());
  });

  it("accepts CRLF line endings", () => {
    expect(parseSecp256k1Pem(pem.replace(/\n/g, "\r\n"))).toEqual(point);
  });

  const body = pem.split("\n").slice(1, -2).join("");
  const der = Buffer.from(body, "base64");
  const wrap = (bytes: Buffer): string => `-----BEGIN PUBLIC KEY-----\n${bytes.toString("base64")}\n-----END PUBLIC KEY-----\n`;
  it.each([
    ["no PEM header", body],
    ["a private key header", pem.replace(/PUBLIC KEY/g, "PRIVATE KEY")],
    ["a body that is not base64", "-----BEGIN PUBLIC KEY-----\n!!!!\n-----END PUBLIC KEY-----"],
    ["another curve's prefix (P-256)", wrap(Buffer.concat([Buffer.from("3059301306072a8648ce3d020106082a8648ce3d030107034200", "hex"), der.subarray(23)]))],
    ["a truncated key", wrap(der.subarray(0, der.length - 1))],
    ["a compressed-point marker", wrap(Buffer.concat([der.subarray(0, 23), Buffer.from([0x02]), der.subarray(24)]))],
  ])("refuses %s", (_name, text) => {
    expect(() => parseSecp256k1Pem(text)).toThrow(MalformedPublicKey);
  });
});
