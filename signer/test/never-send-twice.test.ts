// The never-send-twice rules of ADR-003 section 5, on the fake key and the
// in-memory ledger: what is signed, and how often the key is asked.

import { parseTransaction, recoverTransactionAddress } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { describe, expect, it } from "vitest";
import { unsignedTransaction, type Intent } from "../src/intent.js";
import { ATTEMPT_INDEX, attemptIndexId, CONTENT_INDEX, contentIndexId, decodeClaim, encodeClaim, NONCE_CLAIMS, nonceClaimId, claimFromIntent, withSigned } from "../src/ledger/records.js";
import type { Signed } from "../src/service.js";
import { transactionContentHash } from "../src/intent.js";
import { ANVIL_KEY_0 } from "./support/anvil.js";
import { CHAIN, harness, trade, WALLET, type Harness } from "./support/harness.js";
import { testPolicy } from "./support/test-policy.js";

async function sign(h: Harness, intents: readonly Intent[]): Promise<Signed> {
  const result = await h.service.sign(intents);
  if (result.result !== "signed") throw new Error(`refused: ${result.rule}`);
  return result;
}

function record(h: Harness, nonce: number) {
  const document = h.store.documents.get(`${NONCE_CLAIMS}/${nonceClaimId(WALLET, CHAIN, nonce)}`);
  return document === undefined ? undefined : decodeClaim(document.data);
}

describe("the same intent again", () => {
  it("returns byte-identical signed transactions and asks the key once", async () => {
    const h = await harness(testPolicy());
    const first = await sign(h, [trade()]);
    const second = await sign(h, [trade()]);
    expect(second).toEqual(first);
    expect(h.key.signCalls).toBe(1);
  });

  it("does so for a bundle too, asking the key once per transaction", async () => {
    const h = await harness(testPolicy());
    const bundle = [trade({ attemptId: "approve", data: "0x01" }), trade({ attemptId: "swap", nonce: 8, data: "0x02" })];
    const first = await sign(h, bundle);
    expect(first.transactions.map((t) => t.nonce)).toEqual([7, 8]);
    expect(await sign(h, bundle)).toEqual(first);
    expect(h.key.signCalls).toBe(2);
  });

  it("signs with the account's key a transaction viem's account signing gives byte for byte", async () => {
    const h = await harness(testPolicy());
    const intent = trade();
    const [transaction] = (await sign(h, [intent])).transactions;
    expect(transaction?.raw).toBe(await privateKeyToAccount(ANVIL_KEY_0).signTransaction(unsignedTransaction(intent)));
    expect(await recoverTransactionAddress({ serializedTransaction: transaction?.raw as `0x02${string}` })).toBe(WALLET);
  });
});

describe("the claim is written before the key is asked", () => {
  it("leaves a claimed record when the key fails, and the same intent then completes it", async () => {
    const h = await harness(testPolicy());
    h.key.mode = "fails";
    expect(await h.service.sign([trade()])).toMatchObject({ rule: "key-unavailable" });
    expect(record(h, 7)).toMatchObject({ attemptId: "attempt-1", signed: undefined });

    h.key.mode = "low-s";
    const completed = await sign(h, [trade()]);
    expect(record(h, 7)?.signed?.raw).toBe(completed.transactions[0]?.raw);
    expect(await sign(h, [trade()])).toEqual(completed);
    expect(h.key.signCalls).toBe(2); // the failed ask, and the one that completed
  });

  it("returns nothing when the signature cannot be stored, and the same intent then completes it", async () => {
    const h = await harness(testPolicy());
    h.store.beforeCommit = () => {
      // The claim's commit goes through; the ledger is gone by the next one.
      h.store.unavailable = true;
    };
    expect(await h.service.sign([trade()])).toMatchObject({ rule: "ledger-unavailable" });
    expect(record(h, 7)).toBeDefined();
    h.store.unavailable = false;
    expect(record(h, 7)?.signed).toBeUndefined();
    const completed = await sign(h, [trade()]);
    expect(record(h, 7)?.signed?.hash).toBe(completed.transactions[0]?.hash);
  });

  it("signs a bundle whole or not at all", async () => {
    const h = await harness(testPolicy());
    const bundle = [trade({ attemptId: "approve", data: "0x01" }), trade({ attemptId: "swap", nonce: 8, data: "0x02" })];
    h.key.mode = "fails";
    expect(await h.service.sign(bundle)).toMatchObject({ result: "refused", rule: "key-unavailable" });
    expect(record(h, 7)?.signed).toBeUndefined();
    expect(record(h, 8)?.signed).toBeUndefined();
    h.key.mode = "low-s";
    const result = await sign(h, bundle);
    expect(result.transactions).toHaveLength(2);
    expect(record(h, 8)?.signed?.raw).toBe(result.transactions[1]?.raw);
  });

  it("returns what a concurrent request for the same intent stored first", async () => {
    const h = await harness(testPolicy());
    const intent = trade();
    const storedByTheOther = { raw: "0x02aa" as const, hash: `0x${"11".repeat(32)}` as const };
    const id = nonceClaimId(WALLET, CHAIN, 7);
    // After the claim, the other request completes the record before this one does.
    const original = h.store.commit.bind(h.store);
    let commits = 0;
    h.store.commit = (writes) => {
      commits += 1;
      if (commits === 2) {
        h.store.put(NONCE_CLAIMS, id, encodeClaim(withSigned(claimFromIntent(intent, "t"), storedByTheOther)));
      }
      return original(writes);
    };
    const result = await sign(h, [intent]);
    expect(result.transactions[0]).toMatchObject(storedByTheOther);
  });

  it("refuses when the record was changed by another intent before completion", async () => {
    const h = await harness(testPolicy());
    const original = h.store.commit.bind(h.store);
    let commits = 0;
    h.store.commit = (writes) => {
      commits += 1;
      if (commits === 2) h.store.put(NONCE_CLAIMS, nonceClaimId(WALLET, CHAIN, 7), encodeClaim(claimFromIntent(trade({ attemptId: "other" }), "t")));
      return original(writes);
    };
    expect(await h.service.sign([trade()])).toMatchObject({ rule: "ledger-conflict" });
  });
});

describe("a replacement", () => {
  const higher = { maxFeePerGas: 3_000_000_000n, maxPriorityFeePerGas: 1_500_000_000n };

  it("is signed at the same nonce, same attempt and transaction, with both fees higher", async () => {
    const h = await harness(testPolicy());
    const first = await sign(h, [trade()]);
    const replaced = await sign(h, [trade(higher)]);
    expect(replaced.transactions[0]?.hash).not.toBe(first.transactions[0]?.hash);
    expect(parseTransaction(replaced.transactions[0]?.raw as `0x02${string}`)).toMatchObject({ nonce: 7, ...higher });
    expect(record(h, 7)).toMatchObject(higher);
    expect(h.key.signCalls).toBe(2);
  });

  it("makes the replacement the stored intent: asking for it again asks the key no more, and the old fees are refused", async () => {
    const h = await harness(testPolicy());
    await sign(h, [trade()]);
    const replaced = await sign(h, [trade(higher)]);
    expect(await sign(h, [trade(higher)])).toEqual(replaced);
    expect(await h.service.sign([trade()])).toMatchObject({ rule: "replacement-fees-not-higher" });
    expect(h.key.signCalls).toBe(2);
  });

  it("keeps the hash of every transaction signed at the nonce, oldest first (2026-12-15)", async () => {
    const h = await harness(testPolicy());
    const first = await sign(h, [trade()]);
    expect(record(h, 7)?.signedHashes).toEqual([first.transactions[0]?.hash]);
    const second = await sign(h, [trade(higher)]);
    const third = await sign(h, [trade({ maxFeePerGas: 4_000_000_000n, maxPriorityFeePerGas: 2_000_000_000n })]);
    const hashes = [first, second, third].map((result) => result.transactions[0]?.hash);
    expect(new Set(hashes).size).toBe(3);
    expect(record(h, 7)?.signedHashes).toEqual(hashes);
    expect(record(h, 7)?.signed?.hash).toBe(hashes[2]);
    // The same intent again adds nothing.
    await sign(h, [trade({ maxFeePerGas: 4_000_000_000n, maxPriorityFeePerGas: 2_000_000_000n })]);
    expect(record(h, 7)?.signedHashes).toEqual(hashes);
  });

  it("keeps the earlier hashes while a replacement is claimed and not yet signed", async () => {
    const h = await harness(testPolicy());
    const first = await sign(h, [trade()]);
    h.key.mode = "fails";
    expect(await h.service.sign([trade(higher)])).toMatchObject({ rule: "key-unavailable" });
    expect(record(h, 7)).toMatchObject({ signed: undefined, signedHashes: [first.transactions[0]?.hash] });
    h.key.mode = "low-s";
    const second = await sign(h, [trade(higher)]);
    expect(record(h, 7)?.signedHashes).toEqual([first.transactions[0]?.hash, second.transactions[0]?.hash]);
  });

  it("replaces a record written before the list existed, keeping its one hash", async () => {
    const h = await harness(testPolicy());
    const first = await sign(h, [trade()]);
    const id = nonceClaimId(WALLET, CHAIN, 7);
    const current = h.store.documents.get(`${NONCE_CLAIMS}/${id}`)?.data ?? {};
    h.store.put(NONCE_CLAIMS, id, Object.fromEntries(Object.entries(current).filter(([field]) => field !== "signedHashes")));
    expect(record(h, 7)?.signedHashes).toEqual([first.transactions[0]?.hash]);
    const second = await sign(h, [trade(higher)]);
    expect(record(h, 7)?.signedHashes).toEqual([first.transactions[0]?.hash, second.transactions[0]?.hash]);
  });

  it("is refused when the priority fee alone is not higher, or the gas limit changes", async () => {
    const h = await harness(testPolicy());
    await sign(h, [trade()]);
    expect(await h.service.sign([trade({ maxFeePerGas: 3_000_000_000n })])).toMatchObject({ rule: "replacement-fees-not-higher" });
    expect(await h.service.sign([trade({ ...higher, gas: 400_000n })])).toMatchObject({ rule: "replacement-changes-transaction" });
    expect(await h.service.sign([trade({ ...higher, value: 1n })])).toMatchObject({ rule: "replacement-changes-transaction" });
    expect(await h.service.sign([trade({ ...higher, to: WALLET })])).toMatchObject({ rule: "replacement-changes-transaction" });
  });

  it("in a bundle, is made per transaction: an entry as it was with one raised is a replacement, and the swap alone is too", async () => {
    // Changed with the bundle replacement (ADR-003 section 5, "In a bundle
    // each transaction is replaced on its own"): this bundle was refused
    // `bundle-nonce-already-claimed` before.
    const h = await harness(testPolicy());
    const bundle = [trade({ attemptId: "approve", data: "0x01" }), trade({ attemptId: "swap", nonce: 8, data: "0x02" })];
    const first = await sign(h, bundle);
    const again = await sign(h, [bundle[0] as Intent, { ...(bundle[1] as Intent), ...higher }]);
    expect(again.transactions[0]).toEqual(first.transactions[0]);
    expect(again.transactions[1]?.hash).not.toBe(first.transactions[1]?.hash);
    expect(h.key.signCalls).toBe(3);
    // Replacing the swap alone does not need the approval again.
    const fees = { maxFeePerGas: 4_000_000_000n, maxPriorityFeePerGas: 2_000_000_000n };
    expect((await sign(h, [{ ...(bundle[1] as Intent), ...fees }])).transactions).toHaveLength(1);
  });

  it("in a bundle, is refused whole when a held nonce is another attempt's, or when some nonces are held and some free", async () => {
    const h = await harness(testPolicy());
    const bundle = [trade({ attemptId: "approve", data: "0x01" }), trade({ attemptId: "swap", nonce: 8, data: "0x02" })];
    await sign(h, bundle);
    const before = JSON.stringify([...h.store.documents.entries()]);
    expect(await h.service.sign([{ ...(bundle[0] as Intent), ...higher }, { ...(bundle[1] as Intent), ...higher, attemptId: "other" }])).toMatchObject({
      rule: "bundle-nonce-already-claimed",
    });
    expect(await h.service.sign([{ ...(bundle[1] as Intent), ...higher }, trade({ attemptId: "next", nonce: 9, data: "0x03" })])).toMatchObject({
      rule: "bundle-nonce-already-claimed",
    });
    expect(JSON.stringify([...h.store.documents.entries()])).toBe(before);
    expect(h.key.signCalls).toBe(2);
  });

  it("is refused when the record changed since it was read", async () => {
    const h = await harness(testPolicy());
    await sign(h, [trade()]);
    h.store.beforeCommit = () => {
      h.store.put(NONCE_CLAIMS, nonceClaimId(WALLET, CHAIN, 7), encodeClaim(claimFromIntent(trade(), "t")));
    };
    expect(await h.service.sign([trade(higher)])).toMatchObject({ rule: "ledger-conflict" });
  });
});

describe("one trade, one nonce", () => {
  it("does not read the chain for a trade held nowhere else", async () => {
    const h = await harness(testPolicy());
    h.chain.count = "fails";
    await sign(h, [trade()]);
    await sign(h, [trade({ attemptId: "attempt-2", nonce: 8, data: "0x02" })]);
    expect(h.chain.reads).toBe(0);
  });

  it("signs the same transaction at a new nonce once the chain has consumed the first", async () => {
    const h = await harness(testPolicy());
    await sign(h, [trade()]);
    h.chain.count = 8n; // nonce 7 consumed, by ours or by another transaction
    const again = await sign(h, [trade({ attemptId: "attempt-2", nonce: 9 })]);
    expect(again.transactions[0]?.nonce).toBe(9);
    const index = h.store.documents.get(`${CONTENT_INDEX}/${contentIndexId(WALLET, CHAIN, transactionContentHash(trade()))}`);
    expect(index?.data).toEqual({ nonce: "9" });
  });

  it("never signs an attempt at a second nonce, consumed or not, whatever its content, without reading the chain", async () => {
    // The signer cannot tell whether the attempt's own transaction consumed
    // nonce 7: an engine that lost the answer and retried would swap twice.
    for (const count of [7n, 8n, "fails" as const]) {
      const h = await harness(testPolicy());
      await sign(h, [trade()]);
      h.chain.count = count;
      expect(await h.service.sign([trade({ nonce: 8, data: "0x09" })])).toMatchObject({ rule: "attempt-at-another-nonce" });
      expect(await h.service.sign([trade({ nonce: 8 })])).toMatchObject({ rule: "attempt-at-another-nonce" });
      expect(h.chain.reads).toBe(0);
    }
  });

  it("writes an attempt's index entry once, with \"must not exist\"", async () => {
    const h = await harness(testPolicy());
    await sign(h, [trade()]);
    const id = `${ATTEMPT_INDEX}/${attemptIndexId(WALLET, CHAIN, "attempt-1")}`;
    const before = h.store.documents.get(id);
    h.chain.count = 8n;
    await sign(h, [trade({ attemptId: "attempt-2", nonce: 9 })]);
    expect(h.store.documents.get(id)).toEqual(before);
    // A concurrent claim of the same attempt at another nonce loses the commit.
    const other = await harness(testPolicy());
    other.store.beforeCommit = () => {
      other.store.put(ATTEMPT_INDEX, attemptIndexId(WALLET, CHAIN, "attempt-1"), { nonce: "3" });
    };
    expect(await other.service.sign([trade()])).toMatchObject({ rule: "ledger-conflict" });
  });

  it("refuses the same transaction twice inside one bundle", async () => {
    const h = await harness(testPolicy());
    expect(await h.service.sign([trade(), trade({ attemptId: "attempt-2", nonce: 8 })])).toMatchObject({
      rule: "trade-at-another-nonce",
    });
  });

  it("refuses a ledger record it cannot read", async () => {
    const h = await harness(testPolicy());
    h.store.put(NONCE_CLAIMS, nonceClaimId(WALLET, CHAIN, 7), { attemptId: "x" });
    expect(await h.service.sign([trade()])).toMatchObject({ rule: "ledger-inconsistent" });
    const other = await harness(testPolicy());
    await sign(other, [trade()]);
    other.store.put(CONTENT_INDEX, contentIndexId(WALLET, CHAIN, transactionContentHash(trade({ data: "0x02" }))), { nonce: "x" });
    expect(await other.service.sign([trade({ attemptId: "b", nonce: 8, data: "0x02" })])).toMatchObject({ rule: "ledger-inconsistent" });
  });
});

describe("a request with no intent", () => {
  it("is refused as malformed", async () => {
    const h = await harness(testPolicy());
    expect(await h.service.sign([])).toMatchObject({ rule: "malformed-request" });
  });
});

describe("a policy whose trade rules cannot run", () => {
  it("fails the request without signing anything", async () => {
    const { brokenTradePolicy } = await import("./support/test-policy.js");
    const h = await harness(brokenTradePolicy);
    await expect(h.service.sign([trade()])).rejects.toThrow("cannot run");
    expect(h.key.signCalls).toBe(0);
  });
});
