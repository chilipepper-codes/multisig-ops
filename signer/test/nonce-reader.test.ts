// The JSON-RPC nonce read, against responses in the JSON-RPC 2.0 and
// Ethereum JSON-RPC shapes. Nothing reaches a chain.

import { describe, expect, it } from "vitest";
import { JsonRpcNonceReader } from "../src/chain/nonce-reader.js";
import { ANVIL_ADDRESS_0 } from "./support/anvil.js";
import { FakeFetch, json } from "./support/fake-fetch.js";

const ENDPOINT = "https://node.invalid/v2/secret-key-in-url";
const rpc = (result: unknown) => json(200, { jsonrpc: "2.0", id: 1, result });

function reader(fetch: FakeFetch): JsonRpcNonceReader {
  return new JsonRpcNonceReader(new Map([[8453, ENDPOINT]]), fetch.fetch);
}

describe("JsonRpcNonceReader", () => {
  it("checks the endpoint's chain id, then reads the count at the latest block", async () => {
    const fetch = new FakeFetch().answer(rpc("0x2105"), rpc("0x2a"));
    expect(await reader(fetch).transactionCount(8453, ANVIL_ADDRESS_0)).toBe(42n);
    expect(fetch.requests.map((r) => r.body)).toEqual([
      { jsonrpc: "2.0", id: 1, method: "eth_chainId", params: [] },
      { jsonrpc: "2.0", id: 1, method: "eth_getTransactionCount", params: [ANVIL_ADDRESS_0, "latest"] },
    ]);
  });

  it("reads a count of zero", async () => {
    expect(await reader(new FakeFetch().answer(rpc("0x2105"), rpc("0x0"))).transactionCount(8453, ANVIL_ADDRESS_0)).toBe(0n);
  });

  it("refuses an endpoint that serves another chain", async () => {
    await expect(reader(new FakeFetch().answer(rpc("0x1"))).transactionCount(8453, ANVIL_ADDRESS_0)).rejects.toThrow(/another chain/);
  });

  it("fails on a chain with no endpoint", async () => {
    await expect(reader(new FakeFetch()).transactionCount(1, ANVIL_ADDRESS_0)).rejects.toThrow(/no node endpoint/);
  });

  it.each([
    ["an HTTP error", new Response("", { status: 429 })],
    ["a JSON-RPC error", json(200, { jsonrpc: "2.0", id: 1, error: { code: -32000, message: "x" } })],
    ["a body that is not JSON", new Response("<html>", { status: 200 })],
    ["a quantity with a leading zero", rpc("0x02105")],
    ["a number instead of a quantity", rpc(8453)],
  ])("fails on %s", async (_name, response) => {
    await expect(reader(new FakeFetch().answer(response)).transactionCount(8453, ANVIL_ADDRESS_0)).rejects.toThrow();
  });

  it("never puts the endpoint, which holds a key, in its error", async () => {
    const error: unknown = await reader(new FakeFetch().answer(new Error(`connect ECONNREFUSED ${ENDPOINT}`)))
      .transactionCount(8453, ANVIL_ADDRESS_0)
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).not.toContain("secret-key-in-url");
  });
});
