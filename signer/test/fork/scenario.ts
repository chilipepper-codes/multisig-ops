// One fork vector, run from the anvil test wallet (ADR-003 section 7: "for
// every swap the template accepts, executed on the fork, the wallet receives
// at least the minimum the template read and gives up at most the amount in it
// read, and nothing goes to another address").
//
// On an anvil holding the chain at the block before the real transaction:
//   1. the test wallet (anvil key 0) is cleared of any code the live chain
//      gave its public address and given ether for gas;
//   2. the real calldata, with the real sender's address replaced by the test
//      wallet's, is read by the template, as the signer would read it;
//   3. for an ERC-20 in, the real sender (impersonated) sends the test wallet
//      the amount in, in its own block;
//   4. the signer's own quote is read from the swap's pool (when it is one
//      pool of a kind the quote reads);
//   5. the approvals the signer would sign for this swap (approvals.ts), then
//      the swap, are signed with anvil key 0 and mined together, in one
//      block, at a timestamp before the swap's deadline;
//   6. what moved is read back: the wallet's balances, the router's, every
//      token transfer and every call carrying ether.
// The same function runs in the capture (on a fork through the relay) and in
// the fork test (on the committed state), so the state holds what it needs.

import {
  createPublicClient,
  decodeAbiParameters,
  decodeFunctionData,
  encodeFunctionData,
  getAddress,
  http,
  parseAbi,
  type Address,
  type Hex,
  type PublicClient,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { JsonRpcChainCaller } from "../../src/chain/chain-caller.js";
import { approvalsFor } from "../../src/policy/approvals.js";
import { quoteListedPool } from "../../src/quote/quote.js";
import { isRefusal } from "../../src/refusal.js";
import { readSwap } from "../../src/templates/templates.js";
import type { SwapReading } from "../../src/templates/swap-reading.js";
import { NATIVE, type ListedToken, type RouterConfig } from "../../src/trade-config.js";
import { ANVIL_ADDRESS_0, ANVIL_KEY_0 } from "../support/anvil.js";
import { AERODROME_FACTORY, routerOf, UNISWAP_V2_FACTORY, V4_QUOTERS } from "./vectors.js";

export const TEST_WALLET = ANVIL_ADDRESS_0;
const TRANSFER_TOPIC = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const GAS = 3_000_000n;
const MAX_FEE = 100_000_000_000n;
const PRIORITY_FEE = 1n;

const ERC20 = parseAbi([
  "function balanceOf(address) view returns (uint256)",
  "function transfer(address to, uint256 amount) returns (bool)",
]);
const FACTORIES = parseAbi([
  "function getPair(address, address) view returns (address)",
  "function poolFor(address tokenA, address tokenB, bool stable, address _factory) view returns (address)",
  "function defaultFactory() view returns (address)",
]);
const EXECUTE = parseAbi(["function execute(bytes commands, bytes[] inputs, uint256 deadline) payable"]);
const AERODROME_SWAP = parseAbi([
  "struct Route { address from; address to; bool stable; address factory; }",
  "function swapExactTokensForTokens(uint256 amountIn, uint256 amountOutMin, Route[] routes, address to, uint256 deadline) returns (uint256[])",
]);

/** The real transaction a vector is, as test/fixtures/router-vectors.json.gz holds it. */
export interface VectorTransaction {
  readonly chainId: number;
  readonly hash: Hex;
  readonly block: number;
  readonly from: Address;
  readonly to: Address;
  readonly value: string;
  readonly input: Hex;
}

/** A movement of a token (or of ether, as NATIVE) in the swap's transaction. */
export interface Flow {
  readonly token: Address;
  readonly from: Address;
  readonly to: Address;
  readonly amount: string;
}

export interface ScenarioOutcome {
  readonly reading: { [K in keyof SwapReading]: string };
  readonly quote: string | null;
  readonly gave: string;
  readonly received: string;
  readonly routerKeptIn: string;
  readonly routerKeptOut: string;
  readonly approvals: number;
  readonly statuses: readonly string[];
  readonly flows: readonly Flow[];
  /** Facts read from the deployed contracts on the fork. */
  readonly facts: Readonly<Record<string, string>>;
}

export function rewriteSender(input: Hex, sender: Address, wallet: Address): Hex {
  return input.toLowerCase().split(sender.slice(2).toLowerCase()).join(wallet.slice(2).toLowerCase()) as Hex;
}

/**
 * The call's own ABI encoding, without what follows it. Transactions sent from
 * Uniswap's interface carry 22 bytes after the ABI data (the ASCII "unix",
 * then a timestamp and a tag), which the router never reads; the template
 * refuses them as trailing bytes (router-vectors.test.ts), and the engine
 * builds its own calldata without them. The vector is run as the signer
 * would sign it: decoded and encoded again, which drops them.
 */
export function withoutTrailingBytes(input: Hex, router: RouterConfig): Hex {
  if (router.template === "aerodrome-router") {
    const { args } = decodeFunctionData({ abi: AERODROME_SWAP, data: input });
    return encodeFunctionData({ abi: AERODROME_SWAP, functionName: "swapExactTokensForTokens", args });
  }
  const { args } = decodeFunctionData({ abi: EXECUTE, data: input });
  return encodeFunctionData({ abi: EXECUTE, functionName: "execute", args });
}

export async function runScenario(url: string, transaction: VectorTransaction, fetchFn: typeof fetch): Promise<ScenarioOutcome> {
  const client = createPublicClient({ transport: http(url, { fetchFn, timeout: 300_000 }) });
  const rpc = (method: string, params: unknown[]): Promise<unknown> => client.request({ method, params } as never);
  const router = routerOf(transaction.chainId, transaction.to);
  if (router === undefined) throw new Error(`${transaction.hash}: no router at ${transaction.to}`);
  const pinned = await client.getBlock({ blockTag: "latest" });
  const facts: Record<string, string> = {};

  // 1. The test wallet: no code, ether for gas.
  await rpc("anvil_setCode", [TEST_WALLET, "0x"]);
  await rpc("anvil_setBalance", [TEST_WALLET, "0x3635c9adc5dea00000"]); // 1,000 ether

  // 2. The template's reading of the real calldata, sent from the test wallet.
  const data = rewriteSender(withoutTrailingBytes(transaction.input, router), transaction.from, TEST_WALLET);
  const value = BigInt(transaction.value);
  const reading = readSwap({ to: router.address, data, value }, TEST_WALLET, router);
  if (isRefusal(reading)) throw new Error(`${transaction.hash}: the template refuses it: ${reading.rule}`);
  const swapTime = pinned.timestamp + 2n;
  if (reading.deadline < swapTime) throw new Error(`${transaction.hash}: its deadline is before the fork's next blocks`);

  // 3. The amount in, from the real sender, in its own block.
  if (reading.tokenIn !== NATIVE) {
    await rpc("anvil_impersonateAccount", [transaction.from]);
    await rpc("anvil_setBalance", [transaction.from, "0xde0b6b3a7640000"]);
    await rpc("eth_sendTransaction", [
      {
        from: transaction.from,
        to: reading.tokenIn,
        data: encodeFunctionData({ abi: ERC20, functionName: "transfer", args: [TEST_WALLET, reading.amountIn] }),
        gas: `0x${GAS.toString(16)}`,
      },
    ]);
    await rpc("evm_setNextBlockTimestamp", [Number(pinned.timestamp + 1n)]);
    await rpc("evm_mine", []);
    await rpc("anvil_stopImpersonatingAccount", [transaction.from]);
  }

  // 4. The signer's own quote, from the swap's one pool.
  const listed = await poolOf(client, transaction.chainId, router, data, reading, facts);
  const caller = new JsonRpcChainCaller(new Map([[transaction.chainId, url]]), fetchFn);
  const quote = listed === undefined ? null : await quoteListedPool(caller, transaction.chainId, listed, reading.tokenIn, reading.amountIn);

  // 5. The approvals and the swap, signed with anvil key 0, mined in one block.
  const balance = (token: Address, holder: Address): Promise<bigint> =>
    token === NATIVE
      ? client.getBalance({ address: holder })
      : client.readContract({ address: token, abi: ERC20, functionName: "balanceOf", args: [holder] });
  const before = await Promise.all([
    balance(reading.tokenIn, TEST_WALLET),
    balance(reading.tokenOut, TEST_WALLET),
    balance(reading.tokenIn, router.address),
    balance(reading.tokenOut, router.address),
  ]);
  const approvals = approvalsFor(reading, router) ?? [];
  const account = privateKeyToAccount(ANVIL_KEY_0);
  let nonce = await client.getTransactionCount({ address: TEST_WALLET });
  const hashes: Hex[] = [];
  for (const call of [...approvals, { to: router.address, data, value }]) {
    const raw = await account.signTransaction({
      type: "eip1559",
      chainId: transaction.chainId,
      nonce: nonce++,
      to: call.to,
      data: call.data,
      value: "value" in call ? call.value : 0n,
      gas: GAS,
      maxFeePerGas: MAX_FEE,
      maxPriorityFeePerGas: PRIORITY_FEE,
    });
    hashes.push((await rpc("eth_sendRawTransaction", [raw])) as Hex);
  }
  await rpc("evm_setNextBlockTimestamp", [Number(swapTime)]);
  await rpc("evm_mine", []);
  const receipts = await Promise.all(hashes.map((hash) => client.getTransactionReceipt({ hash })));
  const swapReceipt = receipts.at(-1);
  if (swapReceipt === undefined) throw new Error("no swap receipt");

  // 6. What moved.
  const after = await Promise.all([
    balance(reading.tokenIn, TEST_WALLET),
    balance(reading.tokenOut, TEST_WALLET),
    balance(reading.tokenIn, router.address),
    balance(reading.tokenOut, router.address),
  ]);
  const gasPaid = receipts.reduce((sum, r) => sum + r.gasUsed * r.effectiveGasPrice, 0n);
  const gave = (before[0]) - (after[0]) - (reading.tokenIn === NATIVE ? gasPaid : 0n);
  const received = (after[1]) - (before[1]) + (reading.tokenOut === NATIVE ? gasPaid : 0n);
  const flows = [...transferFlows(swapReceipt.logs), ...(await etherFlows(rpc, swapReceipt.transactionHash))];

  return {
    reading: Object.fromEntries(Object.entries(reading).map(([k, v]) => [k, String(v)])) as ScenarioOutcome["reading"],
    quote: quote === null ? null : quote.toString(),
    gave: gave.toString(),
    received: received.toString(),
    routerKeptIn: ((after[2]) - (before[2])).toString(),
    routerKeptOut: ((after[3]) - (before[3])).toString(),
    approvals: approvals.length,
    statuses: receipts.map((r) => r.status),
    flows,
    facts,
  };
}

/** The swap's one pool as a listed token's pool, when the quote reads that kind. */
async function poolOf(
  client: PublicClient,
  chainId: number,
  router: RouterConfig,
  data: Hex,
  reading: SwapReading,
  facts: Record<string, string>,
): Promise<ListedToken | undefined> {
  const base = { token: reading.tokenIn, otherAsset: reading.tokenOut, toleranceBps: 0 };
  if (router.template === "aerodrome-router") {
    const defaultFactory = await client.readContract({ address: router.address, abi: FACTORIES, functionName: "defaultFactory" });
    facts.defaultFactory = getAddress(defaultFactory);
    const { args } = decodeFunctionData({ abi: AERODROME_SWAP, data });
    const routes = args[2];
    if (routes.length !== 1) return undefined;
    const route = routes[0] as (typeof routes)[number];
    const pool = await client.readContract({
      address: router.address,
      abi: FACTORIES,
      functionName: "poolFor",
      args: [route.from, route.to, route.stable, AERODROME_FACTORY],
    });
    facts.pool = getAddress(pool);
    return { ...base, pool: { kind: "aerodrome-v2", pool: getAddress(pool) } };
  }
  const { args } = decodeFunctionData({ abi: EXECUTE, data });
  const command = Number.parseInt(args[0].slice(2, 4), 16);
  const input = args[1][0] as Hex;
  if (command === 0x08) {
    const [, , , path] = decodeAbiParameters(
      [{ type: "address" }, { type: "uint256" }, { type: "uint256" }, { type: "address[]" }, { type: "bool" }, { type: "uint256[]" }],
      input,
    );
    if (path.length !== 2) return undefined;
    const pair = await client.readContract({
      address: UNISWAP_V2_FACTORY,
      abi: FACTORIES,
      functionName: "getPair",
      args: [path[0] as Address, path[1] as Address],
    });
    facts.pair = getAddress(pair);
    return { ...base, pool: { kind: "uniswap-v2", pair: getAddress(pair) } };
  }
  if (command === 0x10) {
    const [, params] = decodeAbiParameters([{ type: "bytes" }, { type: "bytes[]" }], input);
    const [{ poolKey }] = decodeAbiParameters(
      [
        {
          type: "tuple",
          components: [
            {
              type: "tuple",
              name: "poolKey",
              components: [
                { type: "address", name: "currency0" },
                { type: "address", name: "currency1" },
                { type: "uint24", name: "fee" },
                { type: "int24", name: "tickSpacing" },
                { type: "address", name: "hooks" },
              ],
            },
            { type: "bool", name: "zeroForOne" },
            { type: "uint128", name: "amountIn" },
            { type: "uint128", name: "amountOutMinimum" },
            { type: "uint256", name: "minHopPriceX36" },
            { type: "bytes", name: "hookData" },
          ],
        },
      ],
      params[0] as Hex,
    );
    const quoter = V4_QUOTERS[chainId];
    if (quoter === undefined) return undefined;
    facts.hooks = getAddress(poolKey.hooks);
    return {
      ...base,
      pool: { kind: "uniswap-v4", quoter, fee: poolKey.fee, tickSpacing: poolKey.tickSpacing, hooks: getAddress(poolKey.hooks) },
    };
  }
  return undefined;
}

function transferFlows(logs: readonly { address: Address; topics: readonly Hex[]; data: Hex }[]): Flow[] {
  return logs
    .filter((log) => log.topics[0] === TRANSFER_TOPIC && log.topics.length === 3)
    .map((log) => ({
      token: getAddress(log.address),
      from: getAddress(`0x${(log.topics[1] as Hex).slice(26)}`),
      to: getAddress(`0x${(log.topics[2] as Hex).slice(26)}`),
      amount: BigInt(log.data === "0x" ? 0 : log.data.slice(0, 66)).toString(),
    }));
}

interface TracedCall {
  readonly from: Address;
  readonly to?: Address;
  readonly value?: Hex;
  readonly type: string;
  readonly calls?: readonly TracedCall[];
}

/** Every call that carried ether, from anvil's call tracer. */
async function etherFlows(rpc: (method: string, params: unknown[]) => Promise<unknown>, hash: Hex): Promise<Flow[]> {
  const root = (await rpc("debug_traceTransaction", [hash, { tracer: "callTracer" }])) as TracedCall;
  const flows: Flow[] = [];
  const walk = (call: TracedCall, top: boolean) => {
    const value = call.value === undefined ? 0n : BigInt(call.value);
    if (!top && value > 0n && call.to !== undefined && call.type !== "DELEGATECALL") {
      flows.push({ token: NATIVE, from: getAddress(call.from), to: getAddress(call.to), amount: value.toString() });
    }
    for (const inner of call.calls ?? []) walk(inner, false);
  };
  walk(root, true);
  return flows;
}

/**
 * "Nothing goes to another address": every payment the wallet or the router
 * makes goes to the wallet, the router, or an address that pays something out
 * in the same transaction (a pool, the pool manager). A fee taken by the
 * calldata, or a payment to a third party, receives and pays nothing back.
 */
export function unexplainedPayees(flows: readonly Flow[], wallet: Address, router: Address): Address[] {
  const payers = new Set(flows.filter((flow) => flow.amount !== "0").map((flow) => flow.from));
  const ours = new Set([wallet, router]);
  return flows
    .filter((flow) => ours.has(flow.from) && flow.amount !== "0" && !ours.has(flow.to) && !payers.has(flow.to))
    .map((flow) => flow.to);
}
