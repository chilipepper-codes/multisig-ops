// The signed transaction against an independent ground truth (ADR-003, "Tests"):
// the sender recovered with viem, and whole serialized transactions compared
// with what viem's own account signing gives for the same key and fields.

import { parseTransaction, recoverTransactionAddress, type TransactionSerializableEIP1559 } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { describe, expect, it } from "vitest";
import {
  KeyUnavailable,
  SignatureNotRecoverable,
  signTransaction,
} from "../src/signing/sign-transaction.js";
import { ANVIL_ADDRESS_0, ANVIL_ADDRESS_1, ANVIL_KEY_0, ANVIL_KEY_2 } from "./support/anvil.js";
import { FakeKey } from "./support/fake-key.js";

const vectors: Record<string, TransactionSerializableEIP1559> = {
  "a native transfer": {
    type: "eip1559",
    chainId: 31337,
    nonce: 0,
    to: ANVIL_ADDRESS_1,
    value: 10n ** 18n,
    data: "0x",
    gas: 21_000n,
    maxFeePerGas: 2_000_000_000n,
    maxPriorityFeePerGas: 1_000_000_000n,
    accessList: [],
  },
  "a token transfer on Base's chain id": {
    type: "eip1559",
    chainId: 8453,
    nonce: 41,
    to: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
    value: 0n,
    data: "0xa9059cbb00000000000000000000000070997970c51812dc3a010c7d01b50e0d17dc79c80000000000000000000000000000000000000000000000000000000005f5e100",
    gas: 65_000n,
    maxFeePerGas: 12_345_678n,
    maxPriorityFeePerGas: 1_000n,
    accessList: [],
  },
  "a large nonce and value": {
    type: "eip1559",
    chainId: 1,
    nonce: 2 ** 40,
    to: ANVIL_ADDRESS_1,
    value: (1n << 255n) + 12345n,
    data: "0xdeadbeef",
    gas: 1n,
    maxFeePerGas: 0n,
    maxPriorityFeePerGas: 0n,
    accessList: [],
  },
};

describe("signTransaction", () => {
  const account = privateKeyToAccount(ANVIL_KEY_0);

  it.each(Object.entries(vectors))("gives byte for byte what viem's account signing gives: %s", async (_name, tx) => {
    const key = new FakeKey(ANVIL_KEY_0);
    const signed = await signTransaction(key, ANVIL_ADDRESS_0, tx);
    expect(signed.raw).toBe(await account.signTransaction(tx));
    expect(await recoverTransactionAddress({ serializedTransaction: signed.raw as `0x02${string}` })).toBe(
      ANVIL_ADDRESS_0,
    );
    expect(parseTransaction(signed.raw)).toMatchObject({ type: "eip1559", nonce: tx.nonce, chainId: tx.chainId });
  });

  it("normalises a high S itself and still gives viem's transaction", async () => {
    const key = new FakeKey(ANVIL_KEY_0);
    key.mode = "high-s";
    const tx = vectors["a native transfer"] as TransactionSerializableEIP1559;
    const signed = await signTransaction(key, ANVIL_ADDRESS_0, tx);
    expect(signed.raw).toBe(await account.signTransaction(tx));
  });

  it("finds both recovery ids across many transactions", async () => {
    const key = new FakeKey(ANVIL_KEY_0);
    const parities = new Set<number>();
    for (let nonce = 0; nonce < 16; nonce++) {
      const tx = { ...(vectors["a native transfer"] as TransactionSerializableEIP1559), nonce };
      const signed = await signTransaction(key, ANVIL_ADDRESS_0, tx);
      expect(await recoverTransactionAddress({ serializedTransaction: signed.raw as `0x02${string}` })).toBe(ANVIL_ADDRESS_0);
      parities.add(Number(parseTransaction(signed.raw).yParity));
    }
    expect(parities).toEqual(new Set([0, 1]));
  });

  it("refuses, returning nothing, when neither recovery id gives the account's address", async () => {
    const key = new FakeKey(ANVIL_KEY_0, ANVIL_KEY_2);
    key.mode = "another-key";
    await expect(signTransaction(key, ANVIL_ADDRESS_0, vectors["a native transfer"] as TransactionSerializableEIP1559)).rejects.toThrow(
      SignatureNotRecoverable,
    );
  });

  it("refuses a signature whose r is no point's x for either recovery id", async () => {
    const { encodeDerSignature } = await import("./support/der-encode.js");
    for (const r of [1n, 2n, 3n, 4n, 5n]) {
      const key = { publicKeyPem: () => Promise.resolve(""), signDigest: () => Promise.resolve(encodeDerSignature(r, 1n)) };
      await expect(signTransaction(key, ANVIL_ADDRESS_0, vectors["a native transfer"] as TransactionSerializableEIP1559)).rejects.toThrow(SignatureNotRecoverable);
    }
  });

  it("reports a key that fails, or answers with something that is not DER, as unavailable", async () => {
    const key = new FakeKey(ANVIL_KEY_0);
    key.mode = "fails";
    await expect(signTransaction(key, ANVIL_ADDRESS_0, vectors["a native transfer"] as TransactionSerializableEIP1559)).rejects.toThrow(KeyUnavailable);
    key.mode = "malformed";
    await expect(signTransaction(key, ANVIL_ADDRESS_0, vectors["a native transfer"] as TransactionSerializableEIP1559)).rejects.toThrow(/malformed/);
  });

  it("reports a key that throws something that is not an Error as unavailable", async () => {
    const key = { publicKeyPem: () => Promise.resolve(""), signDigest: () => Promise.reject(new Error("x")) };
    // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors
    const odd = { publicKeyPem: () => Promise.resolve(""), signDigest: () => Promise.reject("not an error") };
    await expect(signTransaction(key, ANVIL_ADDRESS_0, vectors["a native transfer"] as TransactionSerializableEIP1559)).rejects.toThrow(KeyUnavailable);
    await expect(signTransaction(odd, ANVIL_ADDRESS_0, vectors["a native transfer"] as TransactionSerializableEIP1559)).rejects.toThrow("the key failed");
  });
});
