import { describe, expect, it } from "vitest";
import { start, StartRefused } from "../src/start.js";
import { ANVIL_KEY_1 } from "./support/anvil.js";
import { FakeChain, FakeChainCaller, FakeReceipts, fakeCallers, noCreationKms } from "./support/fakes.js";
import { FakeKey } from "./support/fake-key.js";
import { harness, RecordingLogger, TEST_CONFIG, trade } from "./support/harness.js";
import { MemoryStore } from "./support/memory-store.js";

const parts = {
  config: TEST_CONFIG,
  creationKmsFor: noCreationKms,
  ledgerStore: new MemoryStore(),
  chainNonces: new FakeChain(),
  chainCaller: new FakeChainCaller(),
  chainReceipts: new FakeReceipts(),
  callers: fakeCallers,
  logger: new RecordingLogger(),
};

describe("start", () => {
  it("refuses to start when an account's key gives another address than the configured one", async () => {
    await expect(start({ ...parts, keyFor: () => new FakeKey(ANVIL_KEY_1) })).rejects.toThrow(StartRefused);
    await expect(start({ ...parts, keyFor: () => new FakeKey(ANVIL_KEY_1) })).rejects.toThrow(/the key gives 0x7099/);
  });

  it("refuses to start when the key's public key cannot be read", async () => {
    const unreadable = { publicKeyPem: () => Promise.resolve("not a pem"), signDigest: () => Promise.reject(new Error("x")) };
    await expect(start({ ...parts, keyFor: () => unreadable })).rejects.toThrow(/could not be read/);
    // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors
    const odd = { publicKeyPem: () => Promise.reject("odd"), signDigest: () => Promise.reject(new Error("x")) };
    await expect(start({ ...parts, keyFor: () => odd })).rejects.toThrow(/unknown/);
  });

  it("logs the instance and its accounts' addresses when it starts", async () => {
    const h = await harness();
    expect(h.logger.lines[0]).toEqual({
      event: "started",
      fields: { instance: "test", accounts: "trading=0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266" },
    });
  });

  it("holds the trading wallet to its own policy unless told otherwise: its router templates read the call", async () => {
    const h = await harness();
    expect(await h.service.sign([trade()])).toMatchObject({ rule: "calldata-not-canonical" });
    expect(h.logger.lines.at(-1)).toMatchObject({ event: "refused", fields: { rule: "calldata-not-canonical", nonce: 7 } });
  });
});
