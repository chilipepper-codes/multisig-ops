// The JSON-RPC receipt read a reverted buy's credit rests on (ADR-003 section
// 5), against responses in the Ethereum JSON-RPC shape. Nothing reaches a
// chain here; test/fork/receipts.test.ts reads real receipts on anvil.

import type { Hex } from "viem";
import { describe, expect, it } from "vitest";
import { JsonRpcReceiptReader, readReceiptStatus } from "../src/chain/receipt-reader.js";
import type { Fetch } from "../src/google/http.js";
import { FakeFetch, json, type RecordedRequest } from "./support/fake-fetch.js";

const ENDPOINT = "https://node.invalid/v2/secret-key-in-url";
const HASH: Hex = `0x${"5a".repeat(32)}`;
const OTHER: Hex = `0x${"5b".repeat(32)}`;
const THIRD: Hex = `0x${"5c".repeat(32)}`;
const rpc = (result: unknown) => json(200, { jsonrpc: "2.0", id: 1, result });
const receipt = (fields: Record<string, unknown> = {}) => ({ transactionHash: HASH, blockNumber: "0x1b4", status: "0x1", ...fields });
const receiptOf = (hash: Hex, status: string) => ({ transactionHash: hash, blockNumber: "0x1b4", status });

function reader(fetch: FakeFetch): JsonRpcReceiptReader {
  return new JsonRpcReceiptReader(new Map([[8453, ENDPOINT]]), fetch.fetch);
}

/** Answers each receipt request by the hash it asks for, whatever order the requests come in. */
function byHash(answers: Record<string, Response>): (request: RecordedRequest) => Response {
  return (request) => {
    const hash = ((request.body as { params: unknown[] }).params[0] as string).toLowerCase();
    return answers[hash] ?? rpc(null);
  };
}

describe("JsonRpcReceiptReader", () => {
  it("checks the endpoint's chain id once for the batch, then asks for each transaction's receipt", async () => {
    const answer = byHash({ [HASH]: rpc(receiptOf(HASH, "0x1")), [OTHER]: rpc(receiptOf(OTHER, "0x0")) });
    const fetch = new FakeFetch().answer(rpc("0x2105"), answer, answer, answer);
    expect(await reader(fetch).receiptStatuses(8453, [HASH, OTHER, THIRD])).toEqual(["success", "reverted", null]);
    const methods = fetch.requests.map((r) => (r.body as { method: string }).method);
    expect(methods.filter((m) => m === "eth_chainId")).toHaveLength(1);
    expect(methods[0]).toBe("eth_chainId");
    expect(fetch.requests.slice(1).map((r) => r.body)).toEqual(
      [HASH, OTHER, THIRD].map((hash) => ({ jsonrpc: "2.0", id: 1, method: "eth_getTransactionReceipt", params: [hash] })),
    );
  });

  it("asks nothing for no hash", async () => {
    const fetch = new FakeFetch();
    expect(await reader(fetch).receiptStatuses(8453, [])).toEqual([]);
    expect(fetch.requests).toEqual([]);
  });

  it("fails every read of the batch when the endpoint serves another chain, and asks for no receipt", async () => {
    const fetch = new FakeFetch().answer(rpc("0x1"));
    expect(await reader(fetch).receiptStatuses(8453, [HASH, OTHER])).toEqual(["failed", "failed"]);
    expect(fetch.requests).toHaveLength(1);
  });

  it("fails every read of a chain with no endpoint, or when the chain id cannot be read", async () => {
    expect(await reader(new FakeFetch()).receiptStatuses(1, [HASH])).toEqual(["failed"]);
    expect(await reader(new FakeFetch().answer(new Response("", { status: 503 }))).receiptStatuses(8453, [HASH])).toEqual(["failed"]);
  });

  it.each([
    ["an HTTP error", new Response("", { status: 503 })],
    ["a JSON-RPC error", json(200, { jsonrpc: "2.0", id: 1, error: { code: -32000, message: "x" } })],
    ["no result at all", json(200, { jsonrpc: "2.0", id: 1 })],
    ["a receipt for another transaction", rpc(receiptOf(THIRD, "0x0"))],
    ["a receipt that is not read strictly", rpc(receipt({ status: "0x2" }))],
    ["no answer (the node cannot be reached)", new Error(`connect ECONNREFUSED ${ENDPOINT}`)],
  ])("fails that one read on %s, and reads the others", async (_name, bad) => {
    const answers = { [HASH]: bad, [OTHER]: rpc(receiptOf(OTHER, "0x0")) };
    const answer = (request: RecordedRequest): Response => {
      const hash = ((request.body as { params: unknown[] }).params[0] as string).toLowerCase();
      const found = answers[hash] as Response | Error;
      if (found instanceof Error) throw found;
      return found;
    };
    const fetch: Fetch = (url, init) => {
      const body = JSON.parse(init.body as string) as { method: string; params: unknown[] };
      if (body.method === "eth_chainId") return Promise.resolve(rpc("0x2105"));
      try {
        return Promise.resolve(answer({ url, method: "POST", headers: {}, body }));
      } catch (error) {
        return Promise.reject(error instanceof Error ? error : new Error("unreachable"));
      }
    };
    const read = new JsonRpcReceiptReader(new Map([[8453, ENDPOINT]]), fetch);
    expect(await read.receiptStatuses(8453, [HASH, OTHER])).toEqual(["failed", "reverted"]);
  });

  it("fails the reads still pending when the batch is aborted", async () => {
    const controller = new AbortController();
    // The node answers the chain id, then never answers a receipt until the request is aborted.
    const fetch: Fetch = (_url, init) => {
      const body = JSON.parse(init.body as string) as { method: string };
      if (body.method === "eth_chainId") return Promise.resolve(rpc("0x2105"));
      return new Promise<Response>((_resolve, reject) => {
        if (init.signal?.aborted === true) reject(new Error("aborted"));
        init.signal?.addEventListener("abort", () => {
          reject(new Error("aborted"));
        });
        controller.abort();
      });
    };
    const read = new JsonRpcReceiptReader(new Map([[8453, ENDPOINT]]), fetch);
    expect(await read.receiptStatuses(8453, [HASH, OTHER], controller.signal)).toEqual(["failed", "failed"]);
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
