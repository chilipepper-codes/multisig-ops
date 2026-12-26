// The fork tests (ADR-003, "Tests" and section 7): each template's reading
// against what the deployed router does. For every fork vector, a local anvil
// holds the chain at the block before the real transaction, from the
// committed state (test/fork/states/), with no fork URL, no key and no
// network; the vector's scenario (scenario.ts) runs on it from the anvil test
// wallet, as the signer would sign it, and:
//   - every transaction succeeds;
//   - the wallet receives at least the minimum the template read, and gives
//     exactly the amount in it read (at most, as section 7 asks);
//   - nothing goes to another address: every payment by the wallet or the
//     router goes to an address that pays something out in the same
//     transaction (a pool, the pool manager), and the router keeps nothing;
//   - the signer's own quote, where the swap is one pool of a kind it reads,
//     equals what the wallet received, to the unit;
//   - the outcome is the one the capture saw on a fork of the live chain.
// Then, on the same anvil, the approval reset (approval-reset.ts): to each
// spender the signer knows it is a way out that lands and leaves the
// allowance at zero; to any other spender it is refused and nothing is sent.
//
// anvil comes from npm (anvil.ts). In CI a missing binary fails, so a runner
// where it stops installing cannot pass with no fork test run; and the last
// test checks that every vector ran.

import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import { createPublicClient, http } from "viem";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { anvilBinary, localFetch, MISSING_ANVIL, startAnvil, type RunningAnvil } from "./anvil.js";
import { FORK_UNKNOWN_SPENDER, runApprovalResets } from "./approval-reset.js";
import { loadStateArgs, toAnvilState, type ForkState } from "./fork-state.js";
import { runScenario, TEST_WALLET, unexplainedPayees, type ScenarioOutcome, type VectorTransaction } from "./scenario.js";
import { AERODROME_FACTORY, FORK_VECTORS, routerOf } from "./vectors.js";

// Taken before test/setup.ts replaces it for each test: the fork tests reach
// 127.0.0.1 only (localFetch refuses anything else).
const realFetch = globalThis.fetch;
const fetchLocal = localFetch(realFetch);

const binary = anvilBinary();
const inCi = Boolean(process.env.CI);
const STATES = fileURLToPath(new URL("./states/", import.meta.url));
const VECTORS = fileURLToPath(new URL("../fixtures/router-vectors.json.gz", import.meta.url));

interface StateFile {
  readonly vector: string;
  readonly hash: string;
  readonly pinnedBlock: number;
  readonly outcome: ScenarioOutcome;
  readonly state: ForkState;
}

const transactions = JSON.parse(gunzipSync(readFileSync(VECTORS)).toString("utf8")) as VectorTransaction[];
const ran = new Set<string>();
const resetsRan = new Set<string>();

describe("the anvil binary", () => {
  it.runIf(inCi)("is installed in CI, so the fork tests run", () => {
    expect(binary, `${MISSING_ANVIL}: the fork tests cannot run in CI without it`).not.toBeNull();
  });

  it("has a committed state for every fork vector, and no other", () => {
    expect(readdirSync(STATES).sort()).toEqual(FORK_VECTORS.map((v) => `${v.name}.json.gz`).sort());
  });
});

describe.skipIf(binary === null && !inCi).each(FORK_VECTORS.map((vector) => [vector.name, vector] as const))(
  "%s on a local fork",
  (name, vector) => {
    let anvil: RunningAnvil | undefined;
    let directory: string | undefined;
    let file: StateFile;
    const transaction = transactions.find((t) => t.hash === vector.hash) as VectorTransaction;

    beforeAll(async () => {
      file = JSON.parse(gunzipSync(readFileSync(join(STATES, `${name}.json.gz`))).toString("utf8")) as StateFile;
      directory = mkdtempSync(join(tmpdir(), "signer-fork-"));
      const stateFile = join(directory, "state.json");
      writeFileSync(stateFile, JSON.stringify(toAnvilState(file.state)));
      anvil = await startAnvil(loadStateArgs(stateFile, file.state));
    });

    afterAll(async () => {
      await anvil?.stop();
      if (directory !== undefined) rmSync(directory, { recursive: true, force: true });
    });

    it("serves the block before the real transaction, on its chain, from the committed state", async () => {
      expect(file.hash).toBe(vector.hash);
      expect(file.pinnedBlock).toBe(transaction.block - 1);
      const client = createPublicClient({ transport: http((anvil as RunningAnvil).url, { fetchFn: fetchLocal }) });
      expect(await client.getBlockNumber()).toBe(BigInt(file.pinnedBlock));
      expect(await client.getChainId()).toBe(vector.chainId);
    });

    it(`runs as the template read it: ${vector.shape}`, async () => {
      const outcome = await runScenario((anvil as RunningAnvil).url, transaction, fetchLocal);
      const router = routerOf(vector.chainId, transaction.to);
      if (router === undefined) throw new Error("no router");

      expect(outcome.statuses.every((status) => status === "success")).toBe(true);
      expect(outcome.reading.recipient).toBe(TEST_WALLET);
      expect(BigInt(outcome.received)).toBeGreaterThanOrEqual(BigInt(outcome.reading.minimumOut));
      expect(BigInt(outcome.gave)).toBeLessThanOrEqual(BigInt(outcome.reading.amountIn));
      expect(outcome.gave).toBe(outcome.reading.amountIn);
      expect(unexplainedPayees(outcome.flows, TEST_WALLET, router.address)).toEqual([]);
      expect(outcome.routerKeptIn).toBe("0");
      expect(outcome.routerKeptOut).toBe("0");
      if (outcome.quote !== null) expect(outcome.quote).toBe(outcome.received);
      if (router.template === "aerodrome-router") expect(outcome.facts.defaultFactory).toBe(AERODROME_FACTORY);

      expect(outcome).toEqual(file.outcome);
      ran.add(name);
    }, 120_000);

    it("then resets an approval for each spender the signer knows, and refuses it for any other", async () => {
      const outcome = await runApprovalResets((anvil as RunningAnvil).url, transaction, fetchLocal);
      const router = routerOf(vector.chainId, transaction.to);
      expect(outcome.resets.map((reset) => reset.spender)).toHaveLength(router?.template === "aerodrome-router" ? 2 : 3);
      for (const reset of outcome.resets) {
        expect(reset, reset.spender).toMatchObject({ recognised: "approval-to-zero", status: "success", after: "0" });
        expect(BigInt(reset.before)).toBeGreaterThan(0n);
      }
      expect(outcome.unknown.rule).toBe("approval-reset-unknown-spender");
      expect(BigInt(outcome.unknown.allowance), `${FORK_UNKNOWN_SPENDER} keeps its approval`).toBeGreaterThan(0n);
      resetsRan.add(name);
    }, 120_000);
  },
);

describe("the fork run", () => {
  it.runIf(inCi || binary !== null)("ran every fork vector", () => {
    expect([...ran].sort()).toEqual(FORK_VECTORS.map((v) => v.name).sort());
    expect([...resetsRan].sort()).toEqual(FORK_VECTORS.map((v) => v.name).sort());
  });
});
