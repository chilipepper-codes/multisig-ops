// The must-fail list (ADR-003, "Tests"): every refusal of sections 3 to 7 has
// its own case, named after its rule, and the last test checks that no rule
// is left without one. Each case checks that nothing signed comes back. The
// templates' own must-fail lists, mutation by mutation, are in
// templates.test.ts and router-vectors.test.ts.

import { afterAll, describe, expect, it } from "vitest";
import type { Intent } from "../src/intent.js";
import { ATTEMPT_INDEX, attemptIndexId } from "../src/ledger/records.js";
import { RULES, type Refusal, type Rule } from "../src/refusal.js";
import {
  AERO_TOKEN,
  CHAIN,
  FEE_CEILING,
  harness,
  MEME,
  NOW_SECONDS,
  ROUTER,
  TOKEN,
  trade,
  TRADE_GAS_CAP,
  UNKNOWN_SPENDER,
  WAY_OUT_FEE_CEILING,
  waysOut,
  WALLET,
  USDC,
  WETH,
  type Harness,
} from "./support/harness.js";
import { DEADLINE, erc20Approve, execute, urBundle, v2Input } from "./support/swaps.js";
import { call, listen, wireIntent } from "./support/http-client.js";
import { testPolicy } from "./support/test-policy.js";

const covered = new Set<Rule>();

interface ServiceCase {
  /** Default: the test policy, which allows every trade. "real" is the trading wallet's policy. */
  readonly policy?: "real";
  readonly arrange?: (h: Harness) => Promise<void> | void;
  readonly intents: readonly Intent[];
}

async function signed(h: Harness, intents: readonly Intent[]): Promise<void> {
  const result = await h.service.sign(intents);
  if (result.result !== "signed") throw new Error(`setup was refused: ${result.rule}`);
}

const ETHER = 10n ** 18n;
/** A v2 swap through the listed universal router, alone, with one part changed. */
function v2Swap(input: Partial<Parameters<typeof v2Input>[0]> = {}, overrides: Partial<Intent> = {}, deadline?: bigint): Intent {
  const data = execute("0x08", [v2Input({ path: [WETH, USDC], amountIn: ETHER, amountOutMin: 2_980n * 10n ** 6n, ...input })], deadline);
  return trade({ to: ROUTER, data, ...overrides });
}

/** A Universal Router bundle the real policy signs: WETH's two approvals at 7 and 8, its sale for USDC at 9. */
function urWethBundle(): Intent[] {
  return urBundle(WETH, ETHER, execute("0x08", [v2Input({ path: [WETH, USDC], amountIn: ETHER, amountOutMin: 2_980n * 10n ** 6n })]));
}

const serviceCases: Partial<Record<Rule, ServiceCase>> = {
  "unknown-account": { intents: [trade({ account: "nobody" })] },
  "unknown-chain": { intents: [trade({ chainId: 1 })] },
  "fees-inconsistent": { intents: [trade({ maxFeePerGas: 1n, maxPriorityFeePerGas: 2n })] },
  "bundle-too-large": {
    intents: [0, 1, 2, 3].map((i) => trade({ attemptId: `a${i}`, nonce: 7 + i, data: `0x0${i}` })),
  },
  "bundle-mixed": { intents: [trade(), trade({ attemptId: "a2", nonce: 8, chainId: 8453 })] },
  "bundle-not-consecutive": { intents: [trade(), trade({ attemptId: "a2", nonce: 9 })] },
  "bundle-attempts-not-distinct": { intents: [trade(), trade({ nonce: 8, data: "0x01" })] },
  "way-out-in-bundle": { intents: [trade(), { ...(waysOut(8).cancel as Intent) }] },
  // The trading wallet's policy (section 6).
  "approval-reset-unknown-spender": {
    policy: "real",
    intents: [trade({ to: TOKEN, data: erc20Approve(UNKNOWN_SPENDER, 0n) })],
  },
  "not-a-wallet-transaction": { policy: "real", intents: [trade({ to: TOKEN, data: "0x12345678" })] },
  "approval-not-for-its-swap": {
    policy: "real",
    intents: urBundle(WETH, ETHER, execute("0x08", [v2Input({ path: [WETH, USDC], amountIn: ETHER, amountOutMin: 2_900n * 10n ** 6n })])).map(
      (intent, i) => (i === 0 ? { ...intent, data: erc20Approve(ROUTER, ETHER) } : intent),
    ),
  },
  "deadline-out-of-range": { policy: "real", intents: [v2Swap({}, {}, NOW_SECONDS)] },
  "listed-token-below-quote": { policy: "real", intents: [v2Swap({ amountOutMin: 2_000n * 10n ** 6n })] },
  "listed-token-against-other-asset": { policy: "real", intents: [v2Swap({ path: [AERO_TOKEN, MEME] })] },
  "sale-minimum-zero": { policy: "real", intents: [v2Swap({ path: [MEME, USDC], amountOutMin: 0n })] },
  "budget-exceeded": { policy: "real", intents: [v2Swap({ path: [USDC, MEME], amountIn: 1_001n * 10n ** 6n })] },
  "quote-unavailable": {
    policy: "real",
    arrange: (h) => {
      h.caller.fails = true;
    },
    intents: [v2Swap()],
  },
  // The router templates (section 7).
  "router-not-listed": { policy: "real", intents: [v2Swap({}, { to: TOKEN })] },
  "call-not-allowed": { policy: "real", intents: [trade({ to: ROUTER, data: "0x24856bc3" })] },
  "calldata-not-canonical": { policy: "real", intents: [{ ...v2Swap(), data: `${v2Swap().data}00` }] },
  "command-not-allowed": { policy: "real", intents: [trade({ to: ROUTER, data: execute("0x0a", ["0x"]) })] },
  "more-than-one-swap": {
    policy: "real",
    intents: [trade({ to: ROUTER, data: execute("0x0808", [v2Input({ path: [WETH, USDC] }), v2Input({ path: [WETH, USDC] })]) })],
  },
  "recipient-not-wallet": { policy: "real", intents: [v2Swap({ recipient: TOKEN })] },
  "swap-not-readable": { policy: "real", intents: [v2Swap({ payerIsUser: false })] },
  "value-not-matching": { policy: "real", intents: [v2Swap({}, { value: 1n })] },
  "fee-ceiling": { intents: [trade({ maxFeePerGas: FEE_CEILING + 1n })] },
  "gas-cap": { intents: [trade({ gas: TRADE_GAS_CAP + 1n })] },
  "way-out-fee-bound": {
    intents: [{ ...(waysOut(7).cancel as Intent), maxFeePerGas: WAY_OUT_FEE_CEILING + 1n }],
  },
  "nonce-held-by-another-trade": {
    arrange: (h) => signed(h, [trade()]),
    intents: [trade({ attemptId: "attempt-2", data: "0x02" })],
  },
  "replacement-changes-transaction": {
    arrange: (h) => signed(h, [trade()]),
    intents: [trade({ data: "0x02", maxFeePerGas: 3_000_000_000n, maxPriorityFeePerGas: 2_000_000_000n })],
  },
  "replacement-fees-not-higher": {
    arrange: (h) => signed(h, [trade()]),
    intents: [trade({ maxFeePerGas: 3_000_000_000n })],
  },
  "approval-swap-deadline-passed": {
    policy: "real",
    arrange: async (h) => {
      await signed(h, urWethBundle());
      h.clock.now = new Date(Number(DEADLINE) * 1000); // the swap's deadline: it can no longer execute
    },
    intents: [{ ...(urWethBundle()[0] as Intent), maxFeePerGas: 3_000_000_000n, maxPriorityFeePerGas: 2_000_000_000n }],
  },
  "bundle-nonce-already-claimed": {
    arrange: (h) => signed(h, [trade({ attemptId: "held", nonce: 8, data: "0x08" })]),
    intents: [trade(), trade({ attemptId: "a2", nonce: 8, data: "0x02" })],
  },
  "trade-at-another-nonce": {
    arrange: async (h) => {
      await signed(h, [trade()]);
      h.chain.count = 7n; // nonce 7 not consumed yet
    },
    intents: [trade({ attemptId: "attempt-2", nonce: 9 })],
  },
  "attempt-at-another-nonce": {
    arrange: async (h) => {
      await signed(h, [trade()]);
      h.chain.count = 8n; // nonce 7 consumed, perhaps by this very attempt
    },
    intents: [trade({ nonce: 8 })],
  },
  "chain-nonce-unavailable": {
    arrange: async (h) => {
      await signed(h, [trade()]);
      h.chain.count = "fails";
    },
    intents: [trade({ attemptId: "attempt-2", nonce: 9 })],
  },
  "ledger-unavailable": {
    arrange: (h) => {
      h.store.unavailable = true;
    },
    intents: [trade()],
  },
  "ledger-conflict": {
    arrange: (h) => {
      // Another request claims nonce 7 between this one's read and its commit.
      h.store.beforeCommit = () => {
        h.store.put("nonce-claims", `${WALLET.toLowerCase()}-${CHAIN}-7`, {});
      };
    },
    intents: [trade()],
  },
  "ledger-inconsistent": {
    arrange: (h) => {
      h.store.put(ATTEMPT_INDEX, attemptIndexId(WALLET, CHAIN, "attempt-1"), { nonce: "7" });
    },
    intents: [trade()],
  },
  "key-unavailable": {
    arrange: (h) => {
      h.key.mode = "fails";
    },
    intents: [trade()],
  },
  "signature-not-recoverable": {
    arrange: (h) => {
      h.key.mode = "another-key";
    },
    intents: [trade()],
  },
};

describe("the must-fail list", () => {
  describe.each(Object.entries(serviceCases) as [Rule, ServiceCase][])("%s", (rule, testCase) => {
    it(`is refused under ${rule}, and nothing signed comes back`, async () => {
      const h = await harness(testCase.policy === "real" ? undefined : testPolicy());
      await testCase.arrange?.(h);
      const result = await h.service.sign(testCase.intents);
      expect(result).toMatchObject({ result: "refused", rule });
      expect((result as Refusal).reason.length).toBeGreaterThan(20);
      expect(result).not.toHaveProperty("transactions");
      covered.add(rule);
    });
  });

  describe("over HTTP", () => {
    let port = 0;
    let close: () => void = () => undefined;
    const ready = (async () => {
      const h = await harness(testPolicy());
      port = await listen(h.server);
      close = () => h.server.close();
    })();
    afterAll(() => {
      close();
    });

    it.each([
      ["caller-unauthenticated", undefined, 401],
      ["caller-not-allowed", "Bearer stranger", 403],
    ] as const)("%s", async (rule, authorization, status) => {
      await ready;
      const answer = await call(port, "POST", "/v1/sign", {
        ...(authorization === undefined ? {} : { authorization }),
        body: JSON.stringify({ intents: [wireIntent()] }),
      });
      expect(answer).toMatchObject({ status, body: { result: "refused", rule } });
      covered.add(rule);
    });

    it("malformed-request", async () => {
      await ready;
      const answer = await call(port, "POST", "/v1/sign", {
        authorization: "Bearer engine",
        body: JSON.stringify({ intents: [wireIntent({ gasPrice: "1" })] }),
      });
      expect(answer).toMatchObject({ status: 400, body: { result: "refused", rule: "malformed-request" } });
      covered.add("malformed-request");
    });
  });

  it("has a case for every rule", () => {
    expect([...covered].sort()).toEqual(Object.keys(RULES).sort());
  });
});
