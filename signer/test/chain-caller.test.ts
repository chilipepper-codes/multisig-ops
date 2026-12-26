// The quote's eth_call over JSON-RPC, against responses in the JSON-RPC 2.0
// and Ethereum JSON-RPC shapes. Nothing reaches a chain.

import { describe, expect, it } from "vitest";
import { JsonRpcChainCaller } from "../src/chain/chain-caller.js";
import { FakeFetch, json } from "./support/fake-fetch.js";
import { USDC } from "./support/intents.js";

const ENDPOINT = "https://node.invalid/v2/secret-key-in-url";
const rpc = (result: unknown) => json(200, { jsonrpc: "2.0", id: 1, result });

function caller(fetch: FakeFetch): JsonRpcChainCaller {
  return new JsonRpcChainCaller(new Map([[8453, ENDPOINT]]), fetch.fetch);
}

describe("JsonRpcChainCaller", () => {
  it("checks the endpoint's chain id, then calls at the latest block", async () => {
    const fetch = new FakeFetch().answer(rpc("0x2105"), rpc("0x0000000000000000000000000000000000000000000000000000000000000006"));
    expect(await caller(fetch).call(8453, USDC, "0x313ce567")).toBe(`0x${"0".repeat(63)}6`);
    expect(fetch.requests.map((r) => r.body)).toEqual([
      { jsonrpc: "2.0", id: 1, method: "eth_chainId", params: [] },
      { jsonrpc: "2.0", id: 1, method: "eth_call", params: [{ to: USDC, data: "0x313ce567" }, "latest"] },
    ]);
  });

  it("returns empty data as it is (a call to an address without code)", async () => {
    expect(await caller(new FakeFetch().answer(rpc("0x2105"), rpc("0x"))).call(8453, USDC, "0x")).toBe("0x");
  });

  it.each([
    ["another chain's endpoint", [rpc("0x1")]],
    ["a reverted call", [rpc("0x2105"), json(200, { jsonrpc: "2.0", id: 1, error: { code: 3, message: "execution reverted" } })]],
    ["data of an odd length", [rpc("0x2105"), rpc("0x123")]],
    ["a number instead of data", [rpc("0x2105"), rpc(6)]],
    ["a body that is not an object", [rpc("0x2105"), json(200, "result")]],
    ["an HTTP error", [rpc("0x2105"), new Response("", { status: 503 })]],
  ])("fails on %s", async (_name, responses) => {
    await expect(caller(new FakeFetch().answer(...responses)).call(8453, USDC, "0x")).rejects.toThrow();
  });

  it("fails on a chain with no endpoint, and never puts the endpoint in its error", async () => {
    await expect(caller(new FakeFetch()).call(1, USDC, "0x")).rejects.toThrow(/no node endpoint/);
    const error: unknown = await caller(new FakeFetch().answer(new Error(`connect ECONNREFUSED ${ENDPOINT}`)))
      .call(8453, USDC, "0x")
      .catch((e: unknown) => e);
    expect((error as Error).message).not.toContain("secret-key-in-url");
  });
});
