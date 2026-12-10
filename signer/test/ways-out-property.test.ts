// The property of ADR-003 stated as a test ("Tests"; section 6; D26):
//
//   With at least one destination, and within its fee bound, a way out signs
//   whatever the lists, the quote, the budget and the ledger hold, and with
//   the chain and Firestore both unreachable. Its only dependencies are the
//   caller check, the configuration loaded at start, and KMS.
//
// The fee bound is a way out's own (section 5; owner, 2026-12-10): a fixed
// number per chain in the configuration. Past it a way out is refused, still
// without the ledger, the chain or a price.
//
// Two later rules keep to the same dependencies (owner, 2026-12-10). Ways out
// are counted per hour in the service's own memory, and past the count one is
// refused (test/way-out-count.test.ts); nothing here reaches the count. And
// an approval reset is a way out only for a spender the configuration knows
// (test/ways-out.test.ts); the resets here are for known spenders.
//
// Every way out of section 6's first table is tried against every ledger
// state below (a spent budget included), with the chain's reads failing (the
// nonce and every call the quote makes), with every policy this release
// knows (including one whose trade rules cannot run at all), at nonces a trade
// holds and at nonces nobody holds, and with fees above the trade ceiling.

import { parseTransaction, recoverTransactionAddress } from "viem";
import { describe, expect, it, vi } from "vitest";
import type { Intent } from "../src/intent.js";
import {
  ATTEMPT_INDEX,
  attemptIndexId,
  claimFromIntent,
  CONTENT_INDEX,
  contentIndexId,
  encodeClaim,
  NONCE_CLAIMS,
  nonceClaimId,
  WAYS_OUT,
} from "../src/ledger/records.js";
import { WAY_OUT_RECORD_BUDGET_MS } from "../src/ledger/way-out-record.js";
import { BUDGETS, budgetId, encodeBudget } from "../src/ledger/budget-record.js";
import { transactionContentHash } from "../src/intent.js";
import type { AccountPolicy } from "../src/policy/policy.js";
import { refuse } from "../src/refusal.js";
import {
  CHAIN,
  CHAIN_WITHOUT_DESTINATION,
  FEE_CEILING,
  harness,
  NOW,
  trade,
  TRADE_GAS_CAP,
  WAY_OUT_FEE_CEILING,
  WAY_OUT_GAS_CAP,
  waysOut,
  WALLET,
  type Harness,
} from "./support/harness.js";
import { brokenTradePolicy, testPolicy } from "./support/test-policy.js";

const NONCES = [0, 7, 8, 2 ** 40];

/** What the ledger may hold when a way out arrives. */
const ledgerStates: Record<string, (h: Harness, nonce: number) => void> = {
  "an empty ledger": () => undefined,
  "a trade claimed at that nonce and never signed": (h, nonce) => {
    h.store.put(NONCE_CLAIMS, nonceClaimId(WALLET, CHAIN, nonce), encodeClaim(claimFromIntent(trade({ nonce }), "t")));
  },
  "a trade signed at that nonce": (h, nonce) => {
    h.store.put(
      NONCE_CLAIMS,
      nonceClaimId(WALLET, CHAIN, nonce),
      encodeClaim({ ...claimFromIntent(trade({ nonce }), "t"), signed: { raw: "0x02", hash: `0x${"22".repeat(32)}` } }),
    );
  },
  "a record that cannot be read at that nonce": (h, nonce) => {
    h.store.put(NONCE_CLAIMS, nonceClaimId(WALLET, CHAIN, nonce), { garbage: "yes" });
  },
  "index entries for every way out, at another unconsumed nonce": (h) => {
    for (const intent of Object.values(waysOut())) {
      h.store.put(ATTEMPT_INDEX, attemptIndexId(WALLET, CHAIN, intent.attemptId), { nonce: "99" });
      h.store.put(CONTENT_INDEX, contentIndexId(WALLET, CHAIN, transactionContentHash(intent)), { nonce: "99" });
    }
  },
  "a budget spent to its last micro-dollar": (h) => {
    h.store.put(BUDGETS, budgetId(WALLET, CHAIN), encodeBudget([{ attemptId: "spent", at: NOW.toISOString(), microDollars: 10n ** 15n }]));
  },
  "a budget record that cannot be read": (h) => {
    h.store.put(BUDGETS, budgetId(WALLET, CHAIN), { debits: "not json" });
  },
  "a ledger that cannot be reached": (h) => {
    h.store.unavailable = true;
  },
};

const policies: Record<string, AccountPolicy | undefined> = {
  "the trading wallet's policy": undefined,
  "a policy that allows every trade": testPolicy(),
  "a policy that refuses every trade": testPolicy(refuse("not-a-wallet-transaction")),
  "a policy whose trade rules cannot run": brokenTradePolicy,
};

describe("a way out always signs", () => {
  for (const [policyName, policy] of Object.entries(policies)) {
    for (const [stateName, arrange] of Object.entries(ledgerStates)) {
      it(`under ${policyName}, with ${stateName}, and the chain unreachable`, async () => {
        for (const nonce of NONCES) {
          for (const [kind, intent] of Object.entries(waysOut(nonce))) {
            const h = await harness(policy);
            h.chain.count = "fails";
            h.caller.fails = true;
            arrange(h, nonce);
            const result = await h.service.sign([intent]);
            expect(result, `${kind} at nonce ${nonce}`).toMatchObject({ result: "signed" });
            if (result.result !== "signed") continue;
            const raw = result.transactions[0]?.raw as `0x02${string}`;
            expect(await recoverTransactionAddress({ serializedTransaction: raw })).toBe(WALLET);
            const parsed = parseTransaction(raw);
            expect(parsed).toMatchObject({ nonce, to: intent.to.toLowerCase(), maxFeePerGas: intent.maxFeePerGas });
            expect(parsed.value ?? 0n).toBe(intent.value);
            expect(parsed.data ?? "0x").toBe(intent.data);
            expect(h.chain.reads, "a way out never reads the chain").toBe(0);
            expect(h.caller.calls, "a way out never asks for a quote").toBe(0);
            expect(h.key.signCalls).toBe(1);
          }
        }
      });
    }
  }

  it("signs at its bound exactly, above the trade's ceiling and gas cap, with the ledger and the chain down", async () => {
    expect(WAY_OUT_FEE_CEILING).toBeGreaterThan(FEE_CEILING);
    for (const intent of Object.values(waysOut(7))) {
      const h = await harness();
      h.chain.count = "fails";
      h.store.unavailable = true;
      const atBound = { ...intent, maxFeePerGas: WAY_OUT_FEE_CEILING, gas: WAY_OUT_GAS_CAP };
      expect(WAY_OUT_GAS_CAP).toBeLessThan(TRADE_GAS_CAP); // the gas bound is the way out's own, not the trade's
      expect(await h.service.sign([atBound]), intent.attemptId).toMatchObject({ result: "signed" });
    }
  });

  it("is refused past its fee bound, by fee or by gas, without reading the ledger or the chain", async () => {
    for (const intent of Object.values(waysOut(7))) {
      for (const past of [
        { maxFeePerGas: WAY_OUT_FEE_CEILING + 1n },
        { gas: WAY_OUT_GAS_CAP + 1n },
      ]) {
        const h = await harness();
        h.chain.count = "fails";
        let ledgerReads = 0;
        h.store.get = () => {
          ledgerReads += 1;
          return Promise.resolve(undefined);
        };
        const result = await h.service.sign([{ ...intent, ...past }]);
        expect(result, intent.attemptId).toMatchObject({ result: "refused", rule: "way-out-fee-bound" });
        expect((result as { reason: string }).reason).toMatch(/break-glass/);
        expect((result as { reason: string }).reason).toMatch(/seed/);
        expect(h.key.signCalls).toBe(0);
        expect(h.chain.reads).toBe(0);
        expect(ledgerReads).toBe(0);
      }
    }
  });

  it("signs again each time it is asked: it is not held to the ledger", async () => {
    const h = await harness();
    const cancel = waysOut(7).cancel as Intent;
    await h.service.sign([cancel]);
    await h.service.sign([cancel]);
    expect(h.key.signCalls).toBe(2);
  });

  it("is recorded after signing, saying which attempt held the nonce", async () => {
    const h = await harness(testPolicy());
    await h.service.sign([trade()]);
    const result = await h.service.sign([waysOut(7).cancel as Intent]);
    if (result.result !== "signed") throw new Error("refused");
    const recorded = h.store.documents.get(`${WAYS_OUT}/${(result.transactions[0]?.hash ?? "").slice(2)}`);
    expect(recorded?.data).toMatchObject({ kind: "cancel", nonce: "7", nonceHeldByAttempt: "attempt-1" });
    const free = await h.service.sign([waysOut(20)["token-transfer"] as Intent]);
    if (free.result !== "signed") throw new Error("refused");
    expect(h.store.documents.get(`${WAYS_OUT}/${(free.transactions[0]?.hash ?? "").slice(2)}`)?.data).toMatchObject({
      kind: "token-transfer",
      nonceHeldByAttempt: null,
    });
  });

  it("logs, and still signs, when it cannot be recorded", async () => {
    const h = await harness();
    h.store.unavailable = true;
    expect(await h.service.sign([waysOut(7)["native-transfer"] as Intent])).toMatchObject({ result: "signed" });
    expect(h.logger.lines.map((line) => line.event)).toContain("way-out-not-recorded");
  });

  it("is returned within the recording's budget when the ledger hangs, and the missing record is logged", async () => {
    const h = await harness();
    const never = new Promise<never>(() => undefined);
    h.store.get = () => never;
    h.store.commit = () => never;
    vi.useFakeTimers();
    try {
      let answered = false;
      const answer = h.service.sign([waysOut(7).cancel as Intent]).then((result) => {
        answered = true;
        return result;
      });
      await vi.advanceTimersByTimeAsync(WAY_OUT_RECORD_BUDGET_MS - 1);
      expect(answered).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(answered).toBe(true);
      expect(await answer).toMatchObject({ result: "signed" });
      expect(h.logger.lines.find((line) => line.event === "way-out-not-recorded")?.fields).toMatchObject({
        error: `not recorded within ${WAY_OUT_RECORD_BUDGET_MS} ms`,
      });
      expect(WAY_OUT_RECORD_BUDGET_MS).toBe(2_000);
    } finally {
      vi.useRealTimers();
    }
  });

  it("is still refused when the key cannot sign it: KMS is its one dependency", async () => {
    const h = await harness();
    h.key.mode = "fails";
    expect(await h.service.sign([waysOut(7).cancel as Intent])).toMatchObject({ rule: "key-unavailable" });
    h.key.mode = "another-key";
    expect(await h.service.sign([waysOut(7).cancel as Intent])).toMatchObject({ rule: "signature-not-recoverable" });
  });

  it("without a destination, leaves only the approval to zero and the cancel; transfers are trades", async () => {
    const h = await harness();
    const onChain = (intent: Intent): Intent => ({ ...intent, chainId: CHAIN_WITHOUT_DESTINATION });
    const outs = waysOut(7);
    expect(await h.service.sign([onChain(outs["approval-to-zero"] as Intent)])).toMatchObject({ result: "signed" });
    expect(await h.service.sign([onChain(outs.cancel as Intent)])).toMatchObject({ result: "signed" });
    expect(await h.service.sign([onChain(outs["native-transfer"] as Intent)])).toMatchObject({ rule: "not-a-wallet-transaction" });
    expect(await h.service.sign([onChain(outs["token-transfer"] as Intent)])).toMatchObject({ rule: "not-a-wallet-transaction" });
  });
});
