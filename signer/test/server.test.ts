// The service's surface over HTTP (section 3), on the test harness.

import { afterEach, describe, expect, it } from "vitest";
import type { Server } from "node:http";
import type { CallerCheck } from "../src/auth/caller-check.js";
import { createSignerServer } from "../src/http/server.js";
import { MAX_BODY_BYTES } from "../src/http/server.js";
import { DESTINATION, harness, RecordingLogger, WALLET } from "./support/harness.js";
import { call, listen, wireIntent } from "./support/http-client.js";
import { testPolicy } from "./support/test-policy.js";

let server: Server | undefined;
afterEach(() => {
  server?.close();
  server = undefined;
});

async function serve(policy = testPolicy()) {
  const h = await harness(policy);
  server = h.server;
  return { h, port: await listen(h.server) };
}

const engine = { authorization: "Bearer engine" };

describe("POST /v1/sign", () => {
  it("signs an intent and answers with its nonce, hash and raw transaction", async () => {
    const { port } = await serve();
    const answer = await call(port, "POST", "/v1/sign", { ...engine, body: JSON.stringify({ intents: [wireIntent()] }) });
    expect(answer.status).toBe(200);
    expect(answer.body).toMatchObject({ result: "signed", transactions: [{ nonce: 7 }] });
    const [transaction] = answer.body.transactions as { hash: string; raw: string }[];
    expect(transaction?.raw).toMatch(/^0x02/);
    expect(transaction?.hash).toMatch(/^0x[0-9a-f]{64}$/);
  });

  it("answers a refusal with 422, its rule and its sentence", async () => {
    const { port } = await serve();
    const answer = await call(port, "POST", "/v1/sign", {
      ...engine,
      body: JSON.stringify({ intents: [wireIntent({ maxFeePerGas: "1000000000000" })] }),
    });
    expect(answer).toMatchObject({ status: 422, body: { result: "refused", rule: "fee-ceiling" } });
  });

  it.each([
    ["a body that is not JSON", "{", "application/json"],
    ["a body that is not application/json", JSON.stringify({ intents: [wireIntent()] }), "text/plain"],
    ["a body that is too large", JSON.stringify({ intents: [wireIntent({ data: `0x${"00".repeat(MAX_BODY_BYTES)}` })] }), "application/json"],
    ["a body shaped like a refusal", JSON.stringify({ result: "refused", rule: "x", reason: "y" }), "application/json"],
  ])("refuses %s as malformed", async (_name, body, contentType) => {
    const { port, h } = await serve();
    const answer = await call(port, "POST", "/v1/sign", { ...engine, body, contentType });
    expect(answer).toMatchObject({ status: 400, body: { result: "refused", rule: "malformed-request" } });
    expect(h.key.signCalls).toBe(0);
  });

  it("checks the caller before reading the body", async () => {
    const { port } = await serve();
    const answer = await call(port, "POST", "/v1/sign", { body: "{" });
    expect(answer).toMatchObject({ status: 401, body: { rule: "caller-unauthenticated" } });
  });

  it("answers 500 and signs nothing when something unexpected fails", async () => {
    const { brokenTradePolicy } = await import("./support/test-policy.js");
    const { port, h } = await serve(brokenTradePolicy);
    const answer = await call(port, "POST", "/v1/sign", { ...engine, body: JSON.stringify({ intents: [wireIntent()] }) });
    expect(answer).toEqual({ status: 500, body: { error: "internal-error" } });
    expect(h.key.signCalls).toBe(0);
    expect(h.logger.lines.map((line) => line.event)).toContain("internal-error");
  });
});

describe("GET /v1/accounts/{account}", () => {
  it("describes the account: its address and, per chain, its destinations and fee bounds", async () => {
    const { port } = await serve();
    const answer = await call(port, "GET", "/v1/accounts/trading", engine);
    expect(answer.status).toBe(200);
    expect(answer.body).toMatchObject({
      id: "trading",
      kind: "trading-wallet",
      instance: "test",
      address: WALLET,
      chains: [
        {
          chainId: 31337,
          name: "anvil",
          destinations: [DESTINATION],
          tradeMaxFeePerGasWei: "100000000000",
          tradeMaxGas: "1000000",
          wayOutMaxFeePerGasWei: "1000000000000",
          wayOutMaxGas: "200000",
        },
        { chainId: 8453, name: "base", destinations: [] },
      ],
    });
  });

  it("answers 404 for an unknown account, and refuses an unknown caller", async () => {
    const { port } = await serve();
    expect(await call(port, "GET", "/v1/accounts/nobody", engine)).toMatchObject({ status: 404 });
    expect(await call(port, "GET", "/v1/accounts/trading", { authorization: "Bearer stranger" })).toMatchObject({
      status: 403,
      body: { rule: "caller-not-allowed" },
    });
  });
});

describe("anything else", () => {
  it.each([
    ["GET", "/v1/sign"],
    ["POST", "/v1/accounts/trading"],
    ["GET", "/v1/accounts/Trading"],
    ["GET", "/"],
    ["GET", "/v1/accounts/trading/import"],
    ["GET", "/v1/accounts/trading/import-job"],
    ["POST", "/v1/accounts/nobody/import"],
    ["POST", "/v1/accounts/nobody/import-job"],
  ])("%s %s is not found", async (method, path) => {
    const { port } = await serve();
    expect(await call(port, method, path, engine)).toMatchObject({ status: 404, body: { error: "not-found" } });
  });

  it("answers 500 when the caller check itself throws", async () => {
    const h = await harness(testPolicy());
    const throwing: CallerCheck = { check: () => Promise.reject(new Error("boom")) };
    server = createSignerServer(h.service, throwing, new RecordingLogger());
    const port = await listen(server);
    expect(await call(port, "GET", "/v1/accounts/trading", engine)).toMatchObject({ status: 500 });
  });
});
