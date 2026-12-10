// Ways out are counted (ADR-003 section 5; owner, 2026-12-10): at most
// `wayOutMaxPerHour` per wallet and chain in any rolling hour, in the
// service's memory. The count itself, then the service holding ways out to it.

import { describe, expect, it } from "vitest";
import type { Intent } from "../src/intent.js";
import { WAY_OUT_COUNT_WINDOW_MS, WayOutCount, type WayOutSlot } from "../src/rules/way-out-count.js";
import { ANVIL_ADDRESS_1 } from "./support/anvil.js";
import {
  CHAIN,
  CHAIN_WITHOUT_DESTINATION,
  harness,
  NOW,
  trade,
  WAY_OUT_MAX_PER_HOUR,
  waysOut,
  WALLET,
  type Harness,
} from "./support/harness.js";
import { testPolicy } from "./support/test-policy.js";

const at = (ms: number): Date => new Date(NOW.getTime() + ms);

describe("WayOutCount", () => {
  it("holds a slot for exactly one hour, and says when the next one is free", () => {
    let now = NOW;
    const count = new WayOutCount(() => now);
    expect(count.reserve(WALLET, CHAIN, 2)).toMatchObject({ at: NOW.getTime() });
    now = at(10_000);
    count.reserve(WALLET, CHAIN, 2);
    expect(count.inLastHour(WALLET, CHAIN)).toBe(2);
    expect(count.reserve(WALLET, CHAIN, 2)).toEqual({ freeAt: at(WAY_OUT_COUNT_WINDOW_MS) });

    now = at(WAY_OUT_COUNT_WINDOW_MS - 1);
    expect(count.reserve(WALLET, CHAIN, 2)).toEqual({ freeAt: at(WAY_OUT_COUNT_WINDOW_MS) });
    now = at(WAY_OUT_COUNT_WINDOW_MS);
    expect(count.inLastHour(WALLET, CHAIN)).toBe(1);
    expect(count.reserve(WALLET, CHAIN, 2)).toMatchObject({ at: now.getTime() });
    expect(count.reserve(WALLET, CHAIN, 2)).toEqual({ freeAt: at(10_000 + WAY_OUT_COUNT_WINDOW_MS) });
  });

  it("counts per wallet and per chain, whatever the case of the address", () => {
    const count = new WayOutCount(() => NOW);
    count.reserve(WALLET, CHAIN, 1);
    expect(count.reserve(WALLET.toLowerCase() as typeof WALLET, CHAIN, 1)).toHaveProperty("freeAt");
    expect(count.reserve(ANVIL_ADDRESS_1, CHAIN, 1)).toHaveProperty("at");
    expect(count.reserve(WALLET, CHAIN_WITHOUT_DESTINATION, 1)).toHaveProperty("at");
    expect(count.inLastHour(WALLET, CHAIN)).toBe(1);
    expect(count.inLastHour(ANVIL_ADDRESS_1, CHAIN)).toBe(1);
    expect(count.inLastHour(ANVIL_ADDRESS_1, CHAIN_WITHOUT_DESTINATION)).toBe(0);
  });

  it("gives back exactly the slot released, and nothing else", () => {
    const count = new WayOutCount(() => NOW);
    const first = count.reserve(WALLET, CHAIN, 2) as WayOutSlot;
    count.reserve(WALLET, CHAIN, 2);
    count.release(first);
    count.release(first);
    expect(count.inLastHour(WALLET, CHAIN)).toBe(1);
    count.release({ key: "never-reserved", at: 0 });
    expect(count.inLastHour(WALLET, CHAIN)).toBe(1);
  });

  it("names the right slot when the clock went back: the earliest leaves first", () => {
    let now = at(60_000);
    const count = new WayOutCount(() => now);
    count.reserve(WALLET, CHAIN, 2);
    now = NOW;
    count.reserve(WALLET, CHAIN, 2);
    expect(count.reserve(WALLET, CHAIN, 2)).toEqual({ freeAt: at(WAY_OUT_COUNT_WINDOW_MS) });
  });
});

describe("the service counts ways out", () => {
  const kinds = Object.keys(waysOut());

  /** Signs `n` ways out, cycling through the four kinds; each must sign. */
  async function signWaysOut(h: Harness, n: number): Promise<void> {
    for (let i = 0; i < n; i++) {
      const intent = waysOut(7)[kinds[i % kinds.length] as string] as Intent;
      expect(await h.service.sign([intent]), `way out ${i + 1}`).toMatchObject({ result: "signed" });
    }
  }

  it("counts every kind, and refuses each kind past the limit with the time the next is free", async () => {
    let now = NOW;
    const h = await harness(undefined, () => now);
    await signWaysOut(h, WAY_OUT_MAX_PER_HOUR - 1);
    now = at(5_000);
    await signWaysOut(h, 1);
    expect(h.key.signCalls).toBe(WAY_OUT_MAX_PER_HOUR);

    now = at(10_000);
    for (const intent of Object.values(waysOut(7))) {
      const result = await h.service.sign([intent]);
      expect(result, intent.attemptId).toMatchObject({ result: "refused", rule: "way-out-count-reached" });
      const reason = (result as { reason: string }).reason;
      expect(reason).toContain(`the next one is free at ${at(WAY_OUT_COUNT_WINDOW_MS).toISOString()}`);
      expect(reason).toContain(`Limit: ${WAY_OUT_MAX_PER_HOUR} per hour`);
      expect(reason).toMatch(/break-glass/);
      expect(reason).toMatch(/seed/);
    }
    expect(h.key.signCalls).toBe(WAY_OUT_MAX_PER_HOUR);
  });

  it("writes one structured log entry per refusal, with no key material, for the alert", async () => {
    const h = await harness();
    await signWaysOut(h, WAY_OUT_MAX_PER_HOUR);
    await h.service.sign([waysOut(9).cancel as Intent]);
    const entries = h.logger.lines.filter((line) => line.event === "way-out-count-reached");
    expect(entries).toEqual([
      {
        event: "way-out-count-reached",
        fields: {
          account: "trading",
          chainId: CHAIN,
          nonce: 9,
          kind: "cancel",
          maxPerHour: WAY_OUT_MAX_PER_HOUR,
          freeAt: at(WAY_OUT_COUNT_WINDOW_MS).toISOString(),
        },
      },
    ]);
  });

  it("frees a slot exactly when the oldest signature leaves the rolling hour", async () => {
    let now = NOW;
    const h = await harness(undefined, () => now);
    await signWaysOut(h, 1);
    now = at(1_000);
    await signWaysOut(h, WAY_OUT_MAX_PER_HOUR - 1);
    now = at(WAY_OUT_COUNT_WINDOW_MS - 1);
    expect(await h.service.sign([waysOut(7).cancel as Intent])).toMatchObject({ rule: "way-out-count-reached" });
    now = at(WAY_OUT_COUNT_WINDOW_MS);
    expect(await h.service.sign([waysOut(7).cancel as Intent])).toMatchObject({ result: "signed" });
    expect(await h.service.sign([waysOut(7).cancel as Intent])).toMatchObject({ rule: "way-out-count-reached" });
    now = at(WAY_OUT_COUNT_WINDOW_MS + 1_000);
    expect(await h.service.sign([waysOut(7).cancel as Intent])).toMatchObject({ result: "signed" });
  });

  it("keeps a separate count per chain", async () => {
    const h = await harness();
    await signWaysOut(h, WAY_OUT_MAX_PER_HOUR);
    expect(await h.service.sign([waysOut(7).cancel as Intent])).toMatchObject({ rule: "way-out-count-reached" });
    const onOtherChain = { ...(waysOut(7).cancel as Intent), chainId: CHAIN_WITHOUT_DESTINATION };
    expect(await h.service.sign([onOtherChain])).toMatchObject({ result: "signed" });
  });

  it("does not count a way out the key did not sign, or one whose signing threw", async () => {
    const h = await harness();
    await signWaysOut(h, WAY_OUT_MAX_PER_HOUR - 1);
    h.key.mode = "fails";
    expect(await h.service.sign([waysOut(7).cancel as Intent])).toMatchObject({ rule: "key-unavailable" });
    h.key.mode = "another-key";
    expect(await h.service.sign([waysOut(7).cancel as Intent])).toMatchObject({ rule: "signature-not-recoverable" });
    h.key.mode = "fails";
    h.logger.warn = () => {
      throw new Error("the log cannot be written");
    };
    await expect(h.service.sign([waysOut(7).cancel as Intent])).rejects.toThrow("the log cannot be written");
    h.key.mode = "low-s";
    expect(await h.service.sign([waysOut(7).cancel as Intent])).toMatchObject({ result: "signed" });
    expect((await h.service.account("trading"))?.chains[0]?.wayOutCount.signedInLastHour).toBe(WAY_OUT_MAX_PER_HOUR);
  });

  it("does not count a way out refused for its fee bound, or sent inside a bundle", async () => {
    const h = await harness(testPolicy());
    await signWaysOut(h, WAY_OUT_MAX_PER_HOUR - 1);
    const cancel = waysOut(8).cancel as Intent;
    expect(await h.service.sign([{ ...cancel, gas: 10n ** 7n }])).toMatchObject({ rule: "way-out-fee-bound" });
    expect(await h.service.sign([trade(), cancel])).toMatchObject({ rule: "way-out-in-bundle" });
    expect(await h.service.sign([cancel])).toMatchObject({ result: "signed" });
  });

  it("reserves before the key is asked: requests sent at once cannot overshoot", async () => {
    const h = await harness();
    const results = await Promise.all(
      Array.from({ length: WAY_OUT_MAX_PER_HOUR + 5 }, () => h.service.sign([waysOut(7).cancel as Intent])),
    );
    expect(results.filter((r) => r.result === "signed")).toHaveLength(WAY_OUT_MAX_PER_HOUR);
    expect(results.filter((r) => r.result === "refused" && r.rule === "way-out-count-reached")).toHaveLength(5);
    expect(h.key.signCalls).toBe(WAY_OUT_MAX_PER_HOUR);
  });

  it("neither counts trades nor blocks them once the count is reached", async () => {
    const h = await harness(testPolicy());
    for (let nonce = 0; nonce < 3; nonce++) {
      expect(await h.service.sign([trade({ attemptId: `t${nonce}`, nonce, data: `0x0${nonce}` })])).toMatchObject({ result: "signed" });
    }
    expect((await h.service.account("trading"))?.chains[0]?.wayOutCount.signedInLastHour).toBe(0);
    await signWaysOut(h, WAY_OUT_MAX_PER_HOUR);
    expect(await h.service.sign([waysOut(7).cancel as Intent])).toMatchObject({ rule: "way-out-count-reached" });
    expect(await h.service.sign([trade({ attemptId: "t9", nonce: 9, data: "0x09" })])).toMatchObject({ result: "signed" });
  });

  it("shows the count and the limit on the account, per chain", async () => {
    const h = await harness();
    await signWaysOut(h, 3);
    const view = await h.service.account("trading");
    expect(view?.chains.map((chain) => [chain.chainId, chain.wayOutCount])).toEqual([
      [CHAIN, { signedInLastHour: 3, maxPerHour: WAY_OUT_MAX_PER_HOUR }],
      [CHAIN_WITHOUT_DESTINATION, { signedInLastHour: 0, maxPerHour: WAY_OUT_MAX_PER_HOUR }],
    ]);
  });
});
