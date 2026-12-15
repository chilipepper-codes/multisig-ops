// The JSON-RPC receipt read a reverted buy's credit rests on (ADR-003 section
// 5), against responses in the Ethereum JSON-RPC shape. Nothing reaches a
// chain here; test/fork/receipts.test.ts reads real receipts on anvil.

import type { Hex } from "viem";
import { describe, expect, it } from "vitest";
import { JsonRpcReceiptReader, readReceiptStatus } from "../src/chain/receipt-reader.js";
import { FakeFetch, json } from "./support/fake-fetch.js";

const ENDPOINT = "https://node.invalid/v2/secret-key-in-url";
const HASH: Hex = `0x${"5a".repeat(32)}`;
const rpc = (result: unknown) => json(200, { jsonrpc: "2.0", id: 1, result });
const receipt = (fields: Record<string, unknown> = {}) => ({ transactionHash: HASH, blockNumber: "0x1b4", status: "0x1", ...fields });

function reader(fetch: FakeFetch): JsonRpcReceiptReader {
  return new JsonRpcReceiptReader(new Map([[8453, ENDPOINT]]), fetch.fetch);
}

describe("JsonRpcReceiptReader", () => {
  it("checks the endpoint's chain id, then asks for the transaction's receipt", async () => {
    const fetch = new FakeFetch().answer(rpc("0x2105"), rpc(receipt()));
    expect(await reader(fetch).receiptStatus(8453, HASH)).toBe("success");
    expect(fetch.requests.map((r) => r.body)).toEqual([
      { jsonrpc: "2.0", id: 1, method: "eth_chainId", params: [] },
      { jsonrpc: "2.0", id: 1, method: "eth_getTransactionReceipt", params: [HASH] },
    ]);
  });

  it("reads a status of 0x0 as reverted, and no receipt as unknown", async () => {
    expect(await reader(new FakeFetch().answer(rpc("0x2105"), rpc(receipt({ status: "0x0" })))).receiptStatus(8453, HASH)).toBe(
      "reverted",
    );
    expect(await reader(new FakeFetch().answer(rpc("0x2105"), rpc(null))).receiptStatus(8453, HASH)).toBeNull();
  });

  it("refuses an endpoint that serves another chain", async () => {
    await expect(reader(new FakeFetch().answer(rpc("0x1"))).receiptStatus(8453, HASH)).rejects.toThrow(/another chain/);
  });

  it.each([
    ["an HTTP error", new Response("", { status: 503 })],
    ["a JSON-RPC error", json(200, { jsonrpc: "2.0", id: 1, error: { code: -32000, message: "x" } })],
    ["no result at all", json(200, { jsonrpc: "2.0", id: 1 })],
  ])("fails on %s", async (_name, response) => {
    await expect(reader(new FakeFetch().answer(rpc("0x2105"), response)).receiptStatus(8453, HASH)).rejects.toThrow();
  });

  it("never puts the endpoint, which holds a key, in its error", async () => {
    const error: unknown = await reader(new FakeFetch().answer(new Error(`connect ECONNREFUSED ${ENDPOINT}`)))
      .receiptStatus(8453, HASH)
      .catch((e: unknown) => e);
    expect((error as Error).message).not.toContain("secret-key-in-url");
  });
});

describe("a receipt read strictly", () => {
  it("accepts the hash in any case", () => {
    expect(readReceiptStatus(HASH, receipt({ transactionHash: HASH.toUpperCase().replace("0X", "0x") }))).toBe("success");
  });

  it.each([
    ["a list", [receipt()]],
    ["a string", "0x1"],
    ["a receipt for another transaction", receipt({ transactionHash: `0x${"5b".repeat(32)}` })],
    ["a receipt with no hash", receipt({ transactionHash: undefined })],
    ["a receipt with no block (pending)", receipt({ blockNumber: null })],
    ["a block that is not a quantity", receipt({ blockNumber: 436 })],
    ["no status (a receipt from before EIP-658, with a state root)", receipt({ status: undefined, root: `0x${"00".repeat(32)}` })],
    ["a status of 0x2", receipt({ status: "0x2" })],
    ["a status as a number", receipt({ status: 0 })],
    ["a status as viem's word", receipt({ status: "reverted" })],
  ])("is not read from %s: neither success nor reverted", (_name, result) => {
    expect(() => readReceiptStatus(HASH, result)).toThrow();
  });
});
