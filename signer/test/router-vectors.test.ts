// The router templates against real transactions (ADR-003, "Tests": "template
// vectors captured from real transactions of each router"): every transaction
// of test/fixtures/router-vectors.sources.json, captured with its receipt by
// scripts/capture.ts. They are kept as found, messy on purpose: most are
// refused, and which rule refuses them is part of the test.
//
// For each one the template accepts, its reading is checked against an
// independent ground truth, the receipt's token transfers: the sender gave
// exactly the amount in the template read (or sent it as ether), and received
// at least the minimum it read.
//
// What each template does with an accepted call on the chain itself is
// proved on forks (test/fork/).

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import { decodeAbiParameters, decodeFunctionData, encodeAbiParameters, encodeFunctionData, parseAbi, type Hex } from "viem";
import { describe, expect, it } from "vitest";
import { isRefusal } from "../src/refusal.js";
import { readSwap, SWAP_SELECTORS } from "../src/templates/templates.js";
import type { SwapReading } from "../src/templates/swap-reading.js";
import { NATIVE } from "../src/trade-config.js";
import { rewriteSender, withoutTrailingBytes, type Flow, type VectorTransaction } from "./fork/scenario.js";
import { harness, trade, WALLET } from "./support/harness.js";
import { routerOf } from "./fork/vectors.js";

interface Vector extends VectorTransaction {
  readonly status: "success" | "reverted";
  readonly transfers: readonly Flow[];
}

const vectors = JSON.parse(
  gunzipSync(readFileSync(fileURLToPath(new URL("./fixtures/router-vectors.json.gz", import.meta.url)))).toString("utf8"),
) as Vector[];

function read(vector: Vector, data: Hex = vector.input) {
  const router = routerOf(vector.chainId, vector.to);
  if (router === undefined) throw new Error(`no router at ${vector.to}`);
  return readSwap({ to: vector.to, data, value: BigInt(vector.value) }, vector.from, router);
}

function outcome(vector: Vector, data?: Hex): string {
  const result = read(vector, data);
  return isRefusal(result) ? result.rule : "accepted";
}

const TEST_OTHER = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8";
const EXECUTE = parseAbi(["function execute(bytes commands, bytes[] inputs, uint256 deadline) payable"]);
const SWEEP = [{ type: "address" }, { type: "address" }, { type: "uint160" }] as const;

/** The Uniswap interface's suffix after the ABI data: "unix", then a timestamp and a tag. */
const UNISWAP_SUFFIX = /756e6978[0-9a-f]{36}$/;

describe("the real transactions", () => {
  it("are the ones the sources name, all mined successfully", () => {
    expect(vectors).toHaveLength(301);
    expect(vectors.every((v) => v.status === "success")).toBe(true);
  });

  it("are read as before, rule by rule (a change here is a change of the templates' reading)", () => {
    const counts: Record<string, number> = {};
    for (const vector of vectors) {
      const key = `${vector.chainId} ${routerOf(vector.chainId, vector.to)?.template ?? "?"}: ${outcome(vector)}`;
      counts[key] = (counts[key] ?? 0) + 1;
    }
    expect(counts).toEqual({
      "4663 universal-router-2.1.2: accepted": 64,
      "4663 universal-router-2.1.2: calldata-not-canonical": 15,
      "4663 universal-router-2.1.2: command-not-allowed": 22,
      "8453 aerodrome-router: accepted": 11,
      "8453 aerodrome-router: call-not-allowed": 5,
      "8453 aerodrome-router: recipient-not-wallet": 84,
      "8453 universal-router-2.1.2: accepted": 5,
      "8453 universal-router-2.1.2: calldata-not-canonical": 85,
      "8453 universal-router-2.1.2: command-not-allowed": 10,
    });
  });

  it("refuse every call that carries the Uniswap interface's suffix, as trailing bytes", () => {
    const suffixed = vectors.filter((v) => UNISWAP_SUFFIX.test(v.input));
    expect(suffixed.length).toBeGreaterThan(50);
    for (const vector of suffixed) expect(outcome(vector), vector.hash).toBe("calldata-not-canonical");
  });
});

/** The ground truth of an accepted reading: what the receipt says moved. */
function checkAgainstReceipt(vector: Vector, reading: SwapReading): void {
  const sender = vector.from;
  expect(reading.recipient).toBe(sender);
  if (reading.tokenIn === NATIVE) {
    expect(BigInt(vector.value)).toBe(reading.amountIn);
  } else {
    const gave = vector.transfers
      .filter((t) => t.token === reading.tokenIn && t.from === sender)
      .reduce((sum, t) => sum + BigInt(t.amount), 0n);
    // At most, as section 7 asks: a token that taxes its own transfers moves part of it without a log from the sender.
    expect(gave, `${vector.hash}: the sender gave at most the amount in`).toBeLessThanOrEqual(reading.amountIn);
    expect(gave).toBeGreaterThan(0n);
  }
  // Ether out moves as an internal call, which a receipt does not show; the fork tests read it.
  if (reading.tokenOut !== NATIVE) {
    const received = vector.transfers
      .filter((t) => t.token === reading.tokenOut && t.to === sender)
      .reduce((sum, t) => sum + BigInt(t.amount), 0n);
    expect(received, `${vector.hash}: the sender received at least the minimum`).toBeGreaterThanOrEqual(reading.minimumOut);
  }
}

describe("an accepted real transaction", () => {
  const accepted = vectors.filter((v) => outcome(v) === "accepted");

  it.each(accepted.map((v) => [v.hash, v] as const))("%s: its reading is what the receipt shows", (_hash, vector) => {
    checkAgainstReceipt(vector, read(vector) as SwapReading);
  });

  it("is read the same with its suffix removed, and so is every suffixed one the template would otherwise accept", () => {
    let unsuffixed = 0;
    for (const vector of vectors) {
      const router = routerOf(vector.chainId, vector.to);
      if (router === undefined || !SWAP_SELECTORS.includes(vector.input.slice(0, 10) as Hex)) continue;
      let stripped: Hex;
      try {
        stripped = withoutTrailingBytes(vector.input, router);
      } catch {
        continue;
      }
      const reading = read(vector, stripped);
      if (isRefusal(reading)) continue;
      unsuffixed += 1;
      checkAgainstReceipt(vector, reading);
    }
    // The 80 accepted as sent, and 10 the Uniswap interface sent with its suffix.
    expect(unsuffixed).toBe(90);
  });
});

/** Real calldata the templates must refuse (section 7's must-fail list), as sent and with any suffix removed. */
const REAL_MUST_FAIL: readonly [string, Hex, string][] = [
  ["a fee on top (PAY_PORTION to a third party), behind a signed permit", "0x19aed36ed9b531c3d1deeda9d5e00247dc2607ae5d7195f6008a6467420c16f7", "command-not-allowed"],
  ["a second swap hidden behind the first (v4, then v2)", "0x8a40bea7dd3ae44f5d45778db52dd767d8c349b748b0f2a080f4619824e7fd7a", "more-than-one-swap"],
  ["swaps behind swaps, with an unwrap among them", "0x27c19886b7fb14756a934d6d7b36f72c9a46c0d199d726cbaff30bc7e5a97fd1", "command-not-allowed"],
  ["five v4 swaps in a row", "0x96d835886191ee5d99336d90cd1a9b1de0413337b788843dd6aeaa392ac7f93a", "more-than-one-swap"],
  ["an unknown command: Permit2's signed permit", "0x8d47a8357c515690822a5ccf8052265e6f69523d76a01614a9eb44b81cab11c0", "command-not-allowed"],
  ["a swap into the router, then an unwrap paid to another address", "0x4351d6a48d36f91f7250765f52d60957791da3c2d95f91d3b8d05a74a3ab4450", "command-not-allowed"],
  ["a v4 SETTLE of an open delta, and a TAKE to an address", "0xad283582162ca3611ab1b7e08cef8d5708a323198098bdc2d7feddb96d402957", "command-not-allowed"],
  ["a v4 swap encoded without minHopPriceX36, which the deployed router reads otherwise", "0xe2c62d30f558516c0c051a7b2773f97c99230c9fe841e353bc4889b8395a9dff", "calldata-not-canonical"],
  ["an Aerodrome swap of two routes paid to another address", "0x418ac2dd118d5d66ccab8d8d4e482f2e87e4f2e252ec78573d4c6c01cc784827", "recipient-not-wallet"],
];

describe("the real must-fail list", () => {
  it.each(REAL_MUST_FAIL)("refuses %s", (_name, hash, rule) => {
    const vector = vectors.find((v) => v.hash === hash) as Vector;
    const router = routerOf(vector.chainId, vector.to);
    if (router === undefined) throw new Error("no router");
    expect(isRefusal(read(vector))).toBe(true);
    expect(outcome(vector, withoutTrailingBytes(vector.input, router))).toBe(rule);
  });

  it("refuses trailing bytes: a real swap it accepts without them", () => {
    const vector = vectors.find((v) => v.hash === "0x837ef69c54baed68f5e6699fd5316b8ed51d4aa5ff3ecbe51d8d1f083341e706") as Vector;
    expect(outcome(vector)).toBe("calldata-not-canonical");
    expect(outcome(vector, withoutTrailingBytes(vector.input, routerOf(vector.chainId, vector.to) as never))).toBe("accepted");
  });

  it("refuses a real swap paid to its sender when the wallet is another address (another recipient)", () => {
    const vector = vectors.find((v) => v.hash === "0x67932107979298c39702ac2cf1ae0c6830d0a24b3780830c6830ed5588494659") as Vector;
    const router = routerOf(vector.chainId, vector.to);
    if (router === undefined) throw new Error("no router");
    const data = withoutTrailingBytes(vector.input, router);
    expect(readSwap({ to: vector.to, data, value: 0n }, vector.from, router)).not.toHaveProperty("rule");
    expect(readSwap({ to: vector.to, data, value: 0n }, TEST_OTHER, router)).toMatchObject({ rule: "recipient-not-wallet" });
  });

  it("refuses a real swap whose SWEEP is turned to another address", () => {
    const vector = vectors.find((v) => v.hash === "0x9a60f54bc485b9a2f47589f590827dcdbb519ee05bf771a456f3c159521ad9ec") as Vector;
    expect(outcome(vector)).toBe("accepted");
    const { args } = decodeFunctionData({ abi: EXECUTE, data: vector.input });
    const [token, recipient, amountMin] = decodeAbiParameters(SWEEP, args[1][1] as Hex);
    expect(recipient).toBe("0x0000000000000000000000000000000000000001"); // MSG_SENDER
    const sweepToOther = encodeAbiParameters(SWEEP, [token, TEST_OTHER, amountMin]);
    const other = encodeFunctionData({ abi: EXECUTE, functionName: "execute", args: [args[0], [args[1][0] as Hex, sweepToOther], args[2]] });
    expect(outcome(vector, other)).toBe("recipient-not-wallet");
  });
});

describe("a real swap sent to another chain's router", () => {
  it("is refused: the router is listed for its own chain only (router-not-listed)", async () => {
    const vector = vectors.find((v) => v.hash === "0x67932107979298c39702ac2cf1ae0c6830d0a24b3780830c6830ed5588494659") as Vector;
    const router = routerOf(vector.chainId, vector.to);
    if (router === undefined) throw new Error("no router");
    const data = rewriteSender(withoutTrailingBytes(vector.input, router), vector.from, WALLET);
    // Base's universal router, on the test configuration's chain 31337, where another router is listed.
    const h = await harness();
    expect(await h.service.sign([trade({ to: vector.to, data })])).toMatchObject({ rule: "router-not-listed" });
  });
});
