// A bundle's transactions replaced after it is signed (ADR-003 section 5: "In
// a bundle each transaction is replaced on its own; replacing the swap does
// not need the approval again"), through the service, on the trading wallet's
// real policy, the fake key and the in-memory ledger.
//
// The reproduction of the owner's finding in review: a Universal Router
// bundle is signed at nonces 7, 8 and 9; then a fee increase of each part.

import type { Hex } from "viem";
import { describe, expect, it } from "vitest";
import type { Intent } from "../src/intent.js";
import { harness, USDC, WETH } from "./support/harness.js";
import { execute, urBundle, v2Input } from "./support/swaps.js";

const ETHER = 10n ** 18n;
const USD = 10n ** 6n;
const higher = { maxFeePerGas: 3_000_000_000n, maxPriorityFeePerGas: 1_500_000_000n };

function swapData(): Hex {
  return execute("0x08", [v2Input({ path: [WETH, USDC], amountIn: ETHER, amountOutMin: 2_980n * USD })]);
}

function raised(intent: Intent | undefined): Intent {
  return { ...(intent as Intent), ...higher };
}

describe("the owner's finding, as the code stood at bbe42ad", () => {
  it("refuses a fee increase of the token approval alone, of the Permit2 approval alone and of the whole bundle; the swap alone passes", async () => {
    const h = await harness();
    const bundle = urBundle(WETH, ETHER, swapData());
    expect(await h.service.sign(bundle)).toMatchObject({ result: "signed" });

    expect(await h.service.sign([raised(bundle[0])])).toMatchObject({ rule: "approval-not-for-its-swap" });
    expect(await h.service.sign([raised(bundle[1])])).toMatchObject({ rule: "not-a-wallet-transaction" });
    expect(await h.service.sign(bundle.map(raised))).toMatchObject({ rule: "bundle-nonce-already-claimed" });
    expect(await h.service.sign([raised(bundle[2])])).toMatchObject({ result: "signed" });
  });
});
