/* eslint-disable no-console -- a script run by hand: it reports what it captured. */
// Captures the fixtures the template and fork tests run on, from the live
// chains, with read-only calls only. Run by hand, never in CI:
//
//   ALCHEMY_API_KEY=… CAPTURE=vectors pnpm capture
//       every transaction of test/fixtures/router-vectors.sources.json and its
//       receipt, into test/fixtures/router-vectors.json.gz;
//   ALCHEMY_API_KEY=… CAPTURE=forks [CAPTURE_ONLY=name,…] pnpm capture
//       for each fork vector (test/fork/vectors.ts), the state anvil fetched
//       while it ran the vector's scenario on a fork of the block before the
//       real transaction, into test/fork/states/<name>.json.gz, with the
//       scenario's outcome. The state is loaded into a fresh anvil with no
//       network and the scenario run again: if anything differs, nothing is
//       written.
//
// The key: read from the environment, used only in the URL of the relay's
// requests, never printed, logged or written. anvil forks from a local relay
// (127.0.0.1) that forwards to the node, so anvil, its errors and its state
// never see the key; errors from the node are scrubbed of it. Every file
// written is checked not to hold it.
//
// It runs under vitest (pnpm capture), only so that it shares the scenario
// code with the fork tests as TypeScript; it is not a test.

import { mkdirSync, readFileSync, rmSync, writeFileSync, mkdtempSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync, gzipSync } from "node:zlib";
import { getAddress, type Hex } from "viem";
import { it } from "vitest";
import { startAnvil } from "../test/fork/anvil.js";
import { ARBSYS_ADDRESS, ARBSYS_STAND_IN, forkStateFromReads, loadStateArgs, toAnvilState, type StateRead } from "../test/fork/fork-state.js";
import { runScenario, type VectorTransaction } from "../test/fork/scenario.js";
import { FORK_VECTORS, ROBINHOOD, type ForkVector } from "../test/fork/vectors.js";

const SLUGS: Record<number, string> = { 8453: "base-mainnet", 4663: "robinhood-mainnet" };
/** Alchemy's published compute units per method (free plan), for the report; 26 for any other. */
const UNITS: Record<string, number> = {
  eth_getTransactionByHash: 17,
  eth_getTransactionReceipt: 20,
  eth_getStorageAt: 17,
  eth_getBalance: 20,
  eth_getCode: 26,
  eth_getTransactionCount: 26,
  eth_getBlockByNumber: 20,
  eth_chainId: 0,
  eth_blockNumber: 10,
};
/** Spacing between requests, within the free plan's published throughput. */
const SPACING_MS = 60;
/** A fork scenario that needs more than this is too large to commit. */
const FORK_UNIT_CAP = 60_000;

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));
const VECTORS_FILE = here("../test/fixtures/router-vectors.json.gz");
const SOURCES_FILE = here("../test/fixtures/router-vectors.sources.json");
const STATES = here("../test/fork/states/");

const key = process.env.ALCHEMY_API_KEY ?? "";
let units = 0;
let last = 0;

function scrub(text: string): string {
  return key === "" ? text : text.split(key).join("<key>");
}

function holdsKey(bytes: Buffer, compressed: boolean): boolean {
  const text = (compressed ? gunzipSync(bytes) : bytes).toString("utf8");
  return key !== "" && text.includes(key);
}

function write(path: string, bytes: Buffer, compressed: boolean): void {
  if (holdsKey(bytes, compressed)) throw new Error(`refusing to write ${path}: it holds the key`);
  writeFileSync(path, bytes);
}

async function live(chainId: number, method: string, params: readonly unknown[]): Promise<unknown> {
  if (key === "") throw new Error("ALCHEMY_API_KEY is not set");
  const slug = SLUGS[chainId];
  if (slug === undefined) throw new Error(`no node for chain ${chainId}`);
  for (let attempt = 0; ; attempt++) {
    const wait = last + SPACING_MS - Date.now();
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
    last = Date.now();
    let body: { result?: unknown; error?: { code?: number; message?: string } };
    try {
      const response = await fetch(`https://${slug}.g.alchemy.com/v2/${key}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      });
      body = (await response.json()) as typeof body;
    } catch (error) {
      if (attempt < 3) continue;
      // eslint-disable-next-line preserve-caught-error -- the cause may quote the URL, which holds the key.
      throw new Error(scrub(`${method}: ${error instanceof Error ? error.message : "failed"}`));
    }
    units += UNITS[method] ?? 26;
    if (body.error !== undefined) {
      const rateLimited = body.error.code === 429 || /rate|capacity/i.test(body.error.message ?? "");
      if (rateLimited && attempt < 5) {
        await new Promise((resolve) => setTimeout(resolve, 2_000));
        continue;
      }
      throw new RpcError(body.error.code ?? -32000, scrub(body.error.message ?? "error"));
    }
    return body.result;
  }
}

class RpcError extends Error {
  constructor(
    readonly code: number,
    message: string,
  ) {
    super(message);
  }
}

// ---- vectors ------------------------------------------------------------

interface Sources {
  readonly sources: readonly { chainId: number; router: string; hashes: readonly Hex[] }[];
}

interface RawTransaction {
  blockNumber: Hex;
  from: string;
  to: string;
  value: Hex;
  input: Hex;
}
interface RawReceipt {
  status: Hex;
  logs: { address: string; topics: Hex[]; data: Hex }[];
}

const TRANSFER_TOPIC = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";

async function captureVectors(): Promise<void> {
  const { sources } = JSON.parse(readFileSync(SOURCES_FILE, "utf8")) as Sources;
  const vectors: unknown[] = [];
  for (const source of sources) {
    for (const hash of source.hashes) {
      const transaction = (await live(source.chainId, "eth_getTransactionByHash", [hash])) as RawTransaction;
      const receipt = (await live(source.chainId, "eth_getTransactionReceipt", [hash])) as RawReceipt;
      if (getAddress(transaction.to) !== getAddress(source.router)) throw new Error(`${hash} is not to ${source.router}`);
      vectors.push({
        chainId: source.chainId,
        hash,
        block: Number(BigInt(transaction.blockNumber)),
        from: getAddress(transaction.from),
        to: getAddress(transaction.to),
        value: BigInt(transaction.value).toString(),
        input: transaction.input,
        status: receipt.status === "0x1" ? "success" : "reverted",
        // Every ERC-20 transfer the transaction made: the ground truth a reading is checked against.
        transfers: receipt.logs
          .filter((log) => log.topics[0] === TRANSFER_TOPIC && log.topics.length === 3)
          .map((log) => ({
            token: getAddress(log.address),
            from: getAddress(`0x${(log.topics[1] as Hex).slice(26)}`),
            to: getAddress(`0x${(log.topics[2] as Hex).slice(26)}`),
            amount: BigInt(log.data.slice(0, 66)).toString(),
          })),
      });
    }
  }
  const bytes = gzipSync(JSON.stringify(vectors), { level: 9 });
  write(VECTORS_FILE, bytes, true);
  console.log(`vectors: ${vectors.length} transactions, ${bytes.length} bytes, ${units} compute units`);
}

// ---- fork states --------------------------------------------------------

/** A local endpoint anvil forks from: it forwards each read to the node and records it. */
function startRelay(chainId: number, reads: StateRead[]): Promise<{ url: string; server: Server }> {
  const startedAt = units;
  const server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk: Buffer) => {
      body += chunk.toString();
    });
    request.on("end", () => {
      const forward = async (message: { id: unknown; method: string; params?: unknown[] }) => {
        if (units - startedAt > FORK_UNIT_CAP) {
          return { jsonrpc: "2.0", id: message.id, error: { code: -32000, message: `relay stopped at ${FORK_UNIT_CAP} compute units` } };
        }
        try {
          const result = await live(chainId, message.method, message.params ?? []);
          reads.push({ method: message.method, params: message.params ?? [], result });
          return { jsonrpc: "2.0", id: message.id, result };
        } catch (error) {
          const code = error instanceof RpcError ? error.code : -32000;
          return { jsonrpc: "2.0", id: message.id, error: { code, message: error instanceof Error ? error.message : "failed" } };
        }
      };
      const parsed = JSON.parse(body) as Parameters<typeof forward>[0] | Parameters<typeof forward>[0][];
      void (Array.isArray(parsed) ? Promise.all(parsed.map(forward)) : forward(parsed)).then((answer) => {
        response.setHeader("content-type", "application/json");
        response.end(JSON.stringify(answer));
      });
    });
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      resolve({ url: `http://127.0.0.1:${typeof address === "object" && address !== null ? address.port : 0}`, server });
    });
  });
}

export function readVectors(): VectorTransaction[] {
  return JSON.parse(gunzipSync(readFileSync(VECTORS_FILE)).toString("utf8")) as VectorTransaction[];
}

async function captureFork(vector: ForkVector, transaction: VectorTransaction): Promise<void> {
  const reads: StateRead[] = [];
  const relay = await startRelay(vector.chainId, reads);
  const before = units;
  const pinned = transaction.block - 1;
  const overrides: Record<string, Hex> = vector.chainId === ROBINHOOD ? { [ARBSYS_ADDRESS]: ARBSYS_STAND_IN } : {};
  const forked = await startAnvil(
    [
      "--fork-url", relay.url,
      "--fork-block-number", String(pinned),
      "--fork-chain-id", String(vector.chainId),
      "--chain-id", String(vector.chainId),
      "--no-rate-limit",
      "--no-storage-caching",
      "--no-mining",
    ],
    300_000,
  );
  let outcome;
  try {
    for (const [address, code] of Object.entries(overrides)) {
      await fetch(forked.url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "anvil_setCode", params: [address, code] }),
      });
    }
    outcome = await runScenario(forked.url, transaction, fetch);
  } finally {
    await forked.stop();
    relay.server.close();
  }
  const state = forkStateFromReads(vector.chainId, reads, overrides);

  // The committed state, alone, must give the same outcome.
  const directory = mkdtempSync(join(tmpdir(), "signer-capture-"));
  try {
    const stateFile = join(directory, "state.json");
    writeFileSync(stateFile, JSON.stringify(toAnvilState(state)));
    const replay = await startAnvil(loadStateArgs(stateFile, state));
    try {
      const again = await runScenario(replay.url, transaction, fetch);
      if (JSON.stringify(again) !== JSON.stringify(outcome)) {
        writeFileSync(join(tmpdir(), `${vector.name}.mismatch.json`), JSON.stringify({ outcome, again }, null, 1));
        throw new Error(`${vector.name}: the committed state does not give the fork's outcome (see ${tmpdir()})`);
      }
    } finally {
      await replay.stop();
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }

  mkdirSync(STATES, { recursive: true });
  const bytes = gzipSync(JSON.stringify({ vector: vector.name, hash: vector.hash, pinnedBlock: pinned, outcome, state }), { level: 9 });
  write(join(STATES, `${vector.name}.json.gz`), bytes, true);
  console.log(
    `${vector.name}: ${Object.keys(state.accounts).length} accounts, ${bytes.length} bytes, ${units - before} compute units; ` +
      `gave ${outcome.gave}, received ${outcome.received}, minimum ${outcome.reading.minimumOut}, quote ${outcome.quote ?? "none"}`,
  );
}

async function captureForks(): Promise<void> {
  const only = (process.env.CAPTURE_ONLY ?? "").split(",").filter((name) => name !== "");
  const vectors = readVectors();
  for (const vector of FORK_VECTORS.filter((v) => only.length === 0 || only.includes(v.name))) {
    const transaction = vectors.find((t) => t.hash === vector.hash);
    if (transaction === undefined) throw new Error(`${vector.name}: not in router-vectors.json.gz`);
    await captureFork(vector, transaction);
  }
}

it(
  "captures",
  async () => {
    const mode = process.env.CAPTURE;
    if (mode === "vectors") await captureVectors();
    else if (mode === "forks") await captureForks();
    else throw new Error("CAPTURE must be vectors or forks");
    console.log(`compute units in all: ${units}`);
  },
  3_600_000,
);
