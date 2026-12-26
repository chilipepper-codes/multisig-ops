// The status reads (ADR-003 section 3): an attempt's record, or a nonce's,
// read from the ledger alone, over HTTP and through the service; and the
// per-nonce list of ways out they show, written with each way out's record.

import type { Server } from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import type { Intent } from "../src/intent.js";
import { ATTEMPT_INDEX, attemptIndexId, NONCE_CLAIMS, nonceClaimId, WAYS_OUT, WAYS_OUT_AT } from "../src/ledger/records.js";
import { decodeWaysOutAt, recordWayOut, type WayOutEntry } from "../src/ledger/way-out-record.js";
import { isRefusal } from "../src/refusal.js";
import type { Signed } from "../src/service.js";
import { CHAIN, harness, NOW, USDC, WALLET, waysOut, WETH, type Harness } from "./support/harness.js";
import { call, listen } from "./support/http-client.js";
import { MemoryStore } from "./support/memory-store.js";
import { DEADLINE, execute, urBundle, v2Input } from "./support/swaps.js";

const ETHER = 10n ** 18n;
const higher = { maxFeePerGas: 3_000_000_000n, maxPriorityFeePerGas: 1_500_000_000n };
const higherStill = { maxFeePerGas: 4_000_000_000n, maxPriorityFeePerGas: 2_000_000_000n };
const engine = { authorization: "Bearer engine" };

function bundle(): Intent[] {
  return urBundle(WETH, ETHER, execute("0x08", [v2Input({ path: [WETH, USDC], amountIn: ETHER, amountOutMin: 2_980n * 10n ** 6n })]));
}

async function signed(h: Harness, intents: readonly Intent[]): Promise<Signed> {
  const result = await h.service.sign(intents);
  if (result.result !== "signed") throw new Error(`refused: ${result.rule}`);
  return result;
}

let server: Server | undefined;
afterEach(() => {
  server?.close();
  server = undefined;
});

async function serve(h: Harness): Promise<number> {
  server = h.server;
  return listen(h.server);
}

const base = `/v1/accounts/trading/chains/${CHAIN}`;

describe("GET …/attempts/{attemptId} and …/nonces/{nonce}", () => {
  it("answer every hash signed for the attempt, oldest first, without the key, the chain or the quote", async () => {
    const h = await harness();
    const first = await signed(h, bundle());
    const second = await signed(h, [{ ...(bundle()[1] as Intent), ...higher }]);
    const third = await signed(h, [{ ...(bundle()[1] as Intent), ...higherStill }]);
    const port = await serve(h);
    const counts = () => [h.key.signCalls, h.chain.reads, h.caller.calls, h.receipts.batches];
    const before = counts();
    const commits = h.store.commits;

    const byAttempt = await call(port, "GET", `${base}/attempts/approve-permit2`, engine);
    const byNonce = await call(port, "GET", `${base}/nonces/8`, engine);
    expect(byAttempt.status).toBe(200);
    expect(byNonce).toEqual(byAttempt);
    expect(byAttempt.body).toEqual({
      account: "trading",
      chainId: CHAIN,
      nonce: 8,
      attemptId: "approve-permit2",
      kind: "approval",
      forSwap: { nonce: 9, deadline: DEADLINE.toString() },
      to: (bundle()[1] as Intent).to,
      data: (bundle()[1] as Intent).data,
      value: "0",
      gas: "300000",
      maxFeePerGas: "4000000000",
      maxPriorityFeePerGas: "2000000000",
      claimedAt: NOW.toISOString(),
      signed: { hash: third.transactions[0]?.hash, raw: third.transactions[0]?.raw },
      signedHashes: [first.transactions[1]?.hash, second.transactions[0]?.hash, third.transactions[0]?.hash],
      waysOut: [],
      waysOutMayBeIncomplete: true,
      waysOutUnreadable: false,
    });
    expect(counts()).toEqual(before);
    expect(h.store.commits).toBe(commits);
  });

  it("answer a swap's record as a swap, with no swap of its own", async () => {
    const h = await harness();
    await signed(h, bundle());
    const port = await serve(h);
    const answer = await call(port, "GET", `${base}/attempts/swap`, engine);
    expect(answer.body).toMatchObject({ kind: "swap", nonce: 9, attemptId: "swap" });
    expect(answer.body).not.toHaveProperty("forSwap");
  });

  it("answer a record claimed and never signed with signed null", async () => {
    const h = await harness();
    h.key.mode = "fails";
    expect(await h.service.sign(bundle())).toMatchObject({ rule: "key-unavailable" });
    const port = await serve(h);
    expect((await call(port, "GET", `${base}/nonces/7`, engine)).body).toMatchObject({ signed: null, signedHashes: [] });
  });

  it("list a cancel recorded at that nonce, and a second way out after it", async () => {
    const h = await harness();
    await signed(h, bundle());
    const cancel = await signed(h, [waysOut(8).cancel as Intent]);
    const reset = await signed(h, [waysOut(8)["approval-to-zero"] as Intent]);
    const port = await serve(h);
    const answer = await call(port, "GET", `${base}/attempts/approve-permit2`, engine);
    expect(answer.body.waysOut).toEqual([
      { hash: cancel.transactions[0]?.hash, kind: "cancel", signedAt: NOW.toISOString() },
      { hash: reset.transactions[0]?.hash, kind: "approval-to-zero", signedAt: NOW.toISOString() },
    ]);
    // Nothing held at nonce 20: a way out there is recorded, and there is no attempt to show.
    await signed(h, [waysOut(20).cancel as Intent]);
    expect(await call(port, "GET", `${base}/nonces/20`, engine)).toMatchObject({ status: 404 });
  });

  it("refuse a caller without a valid identity token (401) or not on the list (403)", async () => {
    const h = await harness();
    await signed(h, bundle());
    const port = await serve(h);
    for (const path of [`${base}/attempts/swap`, `${base}/nonces/9`]) {
      expect(await call(port, "GET", path)).toMatchObject({ status: 401, body: { rule: "caller-unauthenticated" } });
      expect(await call(port, "GET", path, { authorization: "Bearer stranger" })).toMatchObject({
        status: 403,
        body: { rule: "caller-not-allowed" },
      });
    }
  });

  it.each([
    ["an unknown account", "/v1/accounts/nobody/chains/31337/attempts/swap"],
    ["an unknown chain", "/v1/accounts/trading/chains/1/attempts/swap"],
    ["a chain the account has without the record", "/v1/accounts/trading/chains/8453/nonces/9"],
    ["an attempt never claimed", `${base}/attempts/never`],
    ["a nonce nothing holds", `${base}/nonces/10`],
    ["a nonce that is not one", `${base}/nonces/09`],
    ["a nonce past the safe integers", `${base}/nonces/9007199254740993`],
    ["a chain id past the safe integers", "/v1/accounts/trading/chains/9007199254740993/nonces/9"],
    ["a chain id of zero", "/v1/accounts/trading/chains/0/nonces/9"],
    ["a path with more after it", `${base}/nonces/9/more`],
  ])("answer 404 for %s", async (_name, path) => {
    const h = await harness();
    await signed(h, bundle());
    const port = await serve(h);
    expect(await call(port, "GET", path, engine)).toMatchObject({ status: 404, body: { error: "not-found" } });
  });

  it("read an attempt id URL-decoded, and refuse one the intent parser would not accept with 400", async () => {
    const h = await harness();
    await signed(h, bundle().map((intent, i) => ({ ...intent, attemptId: `order:7.slice-${i}` })));
    const port = await serve(h);
    expect(await call(port, "GET", `${base}/attempts/order%3A7.slice-2`, engine)).toMatchObject({
      status: 200,
      body: { attemptId: "order:7.slice-2", nonce: 9 },
    });
    for (const id of ["a%20b", "%E0%A4%A", "x".repeat(129)]) {
      expect(await call(port, "GET", `${base}/attempts/${id}`, engine)).toMatchObject({ status: 400, body: { rule: "malformed-request" } });
    }
  });

  it("answer 503 ledger-unavailable when the ledger cannot be read, and 422 ledger-inconsistent for a record it cannot read", async () => {
    const h = await harness();
    await signed(h, bundle());
    const port = await serve(h);
    h.store.unavailable = true;
    for (const path of [`${base}/attempts/swap`, `${base}/nonces/9`]) {
      expect(await call(port, "GET", path, engine)).toMatchObject({ status: 503, body: { result: "refused", rule: "ledger-unavailable" } });
    }
    h.store.unavailable = false;
    // An index pointing at a nonce that holds another attempt.
    h.store.put(ATTEMPT_INDEX, attemptIndexId(WALLET, CHAIN, "elsewhere"), { nonce: "9" });
    expect(await call(port, "GET", `${base}/attempts/elsewhere`, engine)).toMatchObject({ status: 422, body: { rule: "ledger-inconsistent" } });
  });

  it("answer the record when the list of ways out at its nonce cannot be read: the list is best effort, the record is not", async () => {
    const h = await harness();
    const port = await listen(h.server);
    const first = await signed(h, bundle());
    h.store.put(WAYS_OUT_AT, nonceClaimId(WALLET, CHAIN, 9), { waysOut: "[1]" });
    for (const path of [`${base}/nonces/9`, `${base}/attempts/swap`]) {
      const answer = await call(port, "GET", path, engine);
      expect(answer.status).toBe(200);
      expect(answer.body).toMatchObject({
        nonce: 9,
        attemptId: "swap",
        signedHashes: [first.transactions[2]?.hash],
        waysOut: [],
        waysOutMayBeIncomplete: true,
        waysOutUnreadable: true,
      });
    }
    // A record that cannot be read is still a hard failure, whatever the list holds.
    h.store.put(NONCE_CLAIMS, nonceClaimId(WALLET, CHAIN, 9), { attemptId: "swap" });
    expect(await call(port, "GET", `${base}/nonces/9`, engine)).toMatchObject({ status: 422, body: { rule: "ledger-inconsistent" } });
  });

  it("read nothing but the ledger through the service as well", async () => {
    const h = await harness();
    await signed(h, bundle());
    const view = await h.service.nonceStatus("trading", CHAIN, 7);
    expect(isRefusal(view) || view === undefined ? undefined : view.kind).toBe("approval");
    expect(await h.service.attemptStatus("trading", 999, "swap")).toBeUndefined();
    expect(await h.service.attemptStatus("nobody", CHAIN, "swap")).toBeUndefined();
  });
});

describe("the per-nonce list of ways out", () => {
  const entry = (hash: string, nonce = 8): WayOutEntry => ({
    address: WALLET,
    chainId: CHAIN,
    nonce,
    kind: "cancel",
    signed: { raw: "0x02aa", hash: `0x${hash.repeat(32)}` },
    signedAt: NOW.toISOString(),
  });
  const listAt = (store: MemoryStore, nonce = 8) => {
    const document = store.documents.get(`${WAYS_OUT_AT}/${nonceClaimId(WALLET, CHAIN, nonce)}`);
    return document === undefined ? undefined : decodeWaysOutAt(document.data);
  };

  it("is written in the same commit as the way out's record, and lists the same signature once", async () => {
    const store = new MemoryStore();
    await recordWayOut(store, entry("11"));
    expect(store.commits).toBe(1);
    expect(store.documents.has(`${WAYS_OUT}/${"11".repeat(32)}`)).toBe(true);
    await recordWayOut(store, entry("11"));
    expect(store.commits).toBe(1);
    await recordWayOut(store, entry("22"));
    expect(listAt(store)?.map((wayOut) => wayOut.hash)).toEqual([`0x${"11".repeat(32)}`, `0x${"22".repeat(32)}`]);
  });

  it("is completed when the record by hash exists without it", async () => {
    const store = new MemoryStore();
    store.put(WAYS_OUT, "33".repeat(32), { kind: "cancel" });
    await recordWayOut(store, entry("33"));
    expect(listAt(store)?.map((wayOut) => wayOut.hash)).toEqual([`0x${"33".repeat(32)}`]);
    expect(store.documents.get(`${WAYS_OUT}/${"33".repeat(32)}`)?.data).toEqual({ kind: "cancel" });
  });

  it("retries once on a conflict, and keeps both ways out", async () => {
    const store = new MemoryStore();
    store.beforeCommit = () => {
      store.put(WAYS_OUT_AT, nonceClaimId(WALLET, CHAIN, 8), {
        waysOut: JSON.stringify([{ hash: `0x${"44".repeat(32)}`, kind: "cancel", signedAt: NOW.toISOString() }]),
      });
    };
    await recordWayOut(store, entry("55"));
    expect(listAt(store)?.map((wayOut) => wayOut.hash)).toEqual([`0x${"44".repeat(32)}`, `0x${"55".repeat(32)}`]);
  });

  it("gives up after a second conflict, which the service logs while the way out still signs", async () => {
    const store = new MemoryStore();
    const original = store.commit.bind(store);
    store.commit = () => Promise.resolve({ status: "conflict" });
    await expect(recordWayOut(store, entry("66"))).rejects.toThrow(/twice/);
    store.commit = original;

    const h = await harness();
    h.store.commit = () => Promise.resolve({ status: "conflict" });
    expect(await h.service.sign([waysOut(8).cancel as Intent])).toMatchObject({ result: "signed" });
    expect(h.logger.lines.map((line) => line.event)).toContain("way-out-not-recorded");
  });

  it.each([
    ["no list", {}],
    ["a list that is not JSON", { waysOut: "[" }],
    ["something that is not a list", { waysOut: "{}" }],
    ["an entry that is not an object", { waysOut: "[null]" }],
    ["an entry that is a list", { waysOut: "[[]]" }],
    ["an entry with a short hash", { waysOut: JSON.stringify([{ hash: "0x12", kind: "cancel", signedAt: "t" }]) }],
    ["an entry of an unknown kind", { waysOut: JSON.stringify([{ hash: `0x${"12".repeat(32)}`, kind: "swap", signedAt: "t" }]) }],
    ["an entry without its time", { waysOut: JSON.stringify([{ hash: `0x${"12".repeat(32)}`, kind: "cancel" }]) }],
    ["an entry with a field more", { waysOut: JSON.stringify([{ hash: `0x${"12".repeat(32)}`, kind: "cancel", signedAt: "t", x: 1 }]) }],
  ])("is refused when it holds %s", (_name, data) => {
    expect(() => decodeWaysOutAt(data)).toThrow();
  });
});
