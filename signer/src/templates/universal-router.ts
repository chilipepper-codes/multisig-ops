// The template for Uniswap's Universal Router 2.1.2 (ADR-003 section 7): the
// deployments at 0x204FAca1764B154221e35c0d20aBb3c525710498 (Robinhood Chain)
// and 0xd6145b2D3F379919E8CdEda7B97e37c4b2Ca9c40 (Base), both built from
// universal-router commit 802fe4c (Uniswap's deployments.json, generated
// 2026-11-09 from Uniswap/contracts@3b87296, read 2026-12-10).
//
// Where each fact was read: the command numbers and each command's input
// layout from that commit's contracts/libraries/Commands.sol and
// contracts/base/Dispatcher.sol; the v4 actions from v4-periphery's
// Actions.sol, V4Router.sol and IV4Router.sol; and every layout below checked
// against real transactions of these two deployments (test/fixtures/
// router-vectors.json names them), then executed on forks of the chains
// (test/fork/). The deployed router reads the v4 swap's minHopPriceX36 field
// and the v2 and v3 inputs' minHopPriceX36 array: the real transactions carry
// them, at the offsets this file decodes.
//
// What is signed: execute(commands, inputs, deadline) whose commands are one
// exact-in swap, optionally followed by one SWEEP back to the wallet:
//
//   V2_SWAP_EXACT_IN (0x08)  (recipient, amountIn, amountOutMin, address[] path,
//                             payerIsUser, uint256[] minHopPriceX36)
//   V3_SWAP_EXACT_IN (0x00)  (recipient, amountIn, amountOutMin, bytes path,
//                             payerIsUser, uint256[] minHopPriceX36)
//   V4_SWAP (0x10)           (bytes actions, bytes[] params), with actions
//                             exactly SWAP_EXACT_IN_SINGLE (0x06),
//                             SETTLE_ALL (0x0c), TAKE_ALL (0x0f)
//   SWEEP (0x04)             (token, recipient, amountMin), last, at most once
//
// with: the recipient the wallet or MSG_SENDER (address 1, which the router
// maps to the wallet, the caller); the payer the wallet (payerIsUser true:
// the router pulls the tokens through Permit2, never from its own balance);
// no per-hop price array; the amount in above zero (zero and the "contract
// balance" flag mean other things to the router); for v4, SETTLE_ALL of the
// input currency capped at exactly the amount in, TAKE_ALL of the output
// currency (paid to the caller), no hook data; the native coin only on v4,
// and then sent as exactly the amount in.
//
// Everything else is refused, the allow-revert flag on any command included.
// Not read yet (left for later, each needs its own real vectors and fork
// proof): exact-out swaps, multi-hop v4 swaps (SWAP_EXACT_IN), the SETTLE and
// TAKE actions (real transactions settle an open delta, which the call does
// not bound), and the WRAP_ETH and UNWRAP_WETH commands (ether in or out on
// v2 and v3).

import { getAddress, maxUint160, toFunctionSelector, type Address, type Hex } from "viem";
import { refuse, type Refusal } from "../refusal.js";
import { decodeCanonical } from "./strict-abi.js";
import type { RouterCall, SwapReading } from "./swap-reading.js";

export const EXECUTE_SIGNATURE = "execute(bytes,bytes[],uint256)";
const EXECUTE_SELECTOR = toFunctionSelector(EXECUTE_SIGNATURE);

/** Commands.sol at 802fe4c. */
export const COMMANDS = {
  V3_SWAP_EXACT_IN: 0x00,
  V3_SWAP_EXACT_OUT: 0x01,
  SWEEP: 0x04,
  V2_SWAP_EXACT_IN: 0x08,
  V2_SWAP_EXACT_OUT: 0x09,
  V4_SWAP: 0x10,
} as const;
const FLAG_ALLOW_REVERT = 0x80;
const SWAP_COMMANDS: readonly number[] = [
  COMMANDS.V3_SWAP_EXACT_IN,
  COMMANDS.V3_SWAP_EXACT_OUT,
  COMMANDS.V2_SWAP_EXACT_IN,
  COMMANDS.V2_SWAP_EXACT_OUT,
  COMMANDS.V4_SWAP,
];

/** v4-periphery's Actions.sol. */
export const ACTIONS = {
  SWAP_EXACT_IN_SINGLE: 0x06,
  SWAP_EXACT_IN: 0x07,
  SWAP_EXACT_OUT_SINGLE: 0x08,
  SWAP_EXACT_OUT: 0x09,
  SETTLE_ALL: 0x0c,
  TAKE_ALL: 0x0f,
} as const;
const SWAP_ACTIONS: readonly number[] = [
  ACTIONS.SWAP_EXACT_IN_SINGLE,
  ACTIONS.SWAP_EXACT_IN,
  ACTIONS.SWAP_EXACT_OUT_SINGLE,
  ACTIONS.SWAP_EXACT_OUT,
];

/** ActionConstants.MSG_SENDER: the router pays the caller, here the wallet. */
export const MSG_SENDER: Address = "0x0000000000000000000000000000000000000001";
const NATIVE: Address = "0x0000000000000000000000000000000000000000";

/** At most three hops: four tokens on a v2 path, three pools on a v3 path. */
const MAX_HOPS = 3;

const EXECUTE_PARAMETERS = [{ type: "bytes" }, { type: "bytes[]" }, { type: "uint256" }] as const;
const V2_INPUT = [
  { type: "address" },
  { type: "uint256" },
  { type: "uint256" },
  { type: "address[]" },
  { type: "bool" },
  { type: "uint256[]" },
] as const;
const V3_INPUT = [
  { type: "address" },
  { type: "uint256" },
  { type: "uint256" },
  { type: "bytes" },
  { type: "bool" },
  { type: "uint256[]" },
] as const;
const V4_INPUT = [{ type: "bytes" }, { type: "bytes[]" }] as const;
const V4_EXACT_IN_SINGLE = [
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
] as const;
const CURRENCY_AND_AMOUNT = [{ type: "address" }, { type: "uint256" }] as const;
const SWEEP_INPUT = [{ type: "address" }, { type: "address" }, { type: "uint160" }] as const;

/** The swap's own part of the reading; the recipient and deadline are the call's. */
type SwapPart = Pick<SwapReading, "tokenIn" | "amountIn" | "tokenOut" | "minimumOut">;

/** The router's address and Permit2 play no part in reading its calldata; the policy checks the target. */
export function readUniversalRouter(call: RouterCall, wallet: Address): SwapReading | Refusal {
  if (call.data.slice(0, 10).toLowerCase() !== EXECUTE_SELECTOR) {
    return refuse("call-not-allowed", `Only ${EXECUTE_SIGNATURE} is read.`);
  }
  const decoded = decodeCanonical(EXECUTE_PARAMETERS, `0x${call.data.slice(10)}`);
  if (decoded === undefined) return refuse("calldata-not-canonical");
  const [commandBytes, inputs, deadline] = decoded;
  const commands = bytesOf(commandBytes);
  if (commands.length !== inputs.length) return refuse("calldata-not-canonical", "One input per command.");

  const sequence = checkSequence(commands);
  if (sequence !== undefined) return sequence;

  const swap = readSwap(commands[0] as number, inputs[0] as Hex, wallet);
  if ("result" in swap) return swap;

  if (commands.length === 2) {
    const sweep = readSweep(inputs[1] as Hex, wallet);
    if (sweep !== undefined) return sweep;
  }

  const expectedValue = swap.tokenIn === NATIVE ? swap.amountIn : 0n;
  if (call.value !== expectedValue) {
    return refuse("value-not-matching", `Sent ${call.value} wei; the swap spends ${expectedValue} of the native coin.`);
  }
  return { ...swap, recipient: wallet, deadline };
}

/** One swap first, then at most one SWEEP; no flagged command; nothing else. */
function checkSequence(commands: readonly number[]): Refusal | undefined {
  if (commands.some((command) => (command & FLAG_ALLOW_REVERT) !== 0)) {
    return refuse("command-not-allowed", "A command may not be allowed to revert.");
  }
  const allowed: readonly number[] = [COMMANDS.V2_SWAP_EXACT_IN, COMMANDS.V3_SWAP_EXACT_IN, COMMANDS.V4_SWAP, COMMANDS.SWEEP];
  const other = commands.find((command) => !allowed.includes(command) && !SWAP_COMMANDS.includes(command));
  if (other !== undefined) return refuse("command-not-allowed", `Command 0x${hexByte(other)} is not read.`);
  if (commands.filter((command) => SWAP_COMMANDS.includes(command)).length > 1) return refuse("more-than-one-swap");
  const exactOut = commands.find((command) => !allowed.includes(command));
  if (exactOut !== undefined) return refuse("command-not-allowed", `Command 0x${hexByte(exactOut)} (exact out) is not read.`);
  const shapeIsSwap = commands.length === 1 && commands[0] !== COMMANDS.SWEEP;
  const shapeIsSwapThenSweep = commands.length === 2 && commands[0] !== COMMANDS.SWEEP && commands[1] === COMMANDS.SWEEP;
  if (!shapeIsSwap && !shapeIsSwapThenSweep) {
    return refuse("command-not-allowed", "The commands must be one swap, optionally followed by one SWEEP.");
  }
  return undefined;
}

function readSwap(command: number, input: Hex, wallet: Address): SwapPart | Refusal {
  if (command === COMMANDS.V2_SWAP_EXACT_IN) return readV2(input, wallet);
  if (command === COMMANDS.V3_SWAP_EXACT_IN) return readV3(input, wallet);
  return readV4(input);
}

function readV2(input: Hex, wallet: Address): SwapPart | Refusal {
  const decoded = decodeCanonical(V2_INPUT, input);
  if (decoded === undefined) return refuse("calldata-not-canonical", "The v2 swap's input.");
  const [recipient, amountIn, amountOutMin, path, payerIsUser, minHopPriceX36] = decoded;
  const common = checkV2V3Common(recipient, amountIn, payerIsUser, minHopPriceX36, wallet);
  if (common !== undefined) return common;
  const tokens = path.map((token) => getAddress(token));
  const route = checkPath(tokens);
  if (route !== undefined) return route;
  return { tokenIn: tokens[0] as Address, amountIn, tokenOut: tokens.at(-1) as Address, minimumOut: amountOutMin };
}

function readV3(input: Hex, wallet: Address): SwapPart | Refusal {
  const decoded = decodeCanonical(V3_INPUT, input);
  if (decoded === undefined) return refuse("calldata-not-canonical", "The v3 swap's input.");
  const [recipient, amountIn, amountOutMin, path, payerIsUser, minHopPriceX36] = decoded;
  const common = checkV2V3Common(recipient, amountIn, payerIsUser, minHopPriceX36, wallet);
  if (common !== undefined) return common;
  // token (20 bytes), then fee (3) and token (20) per hop.
  const bytes = (path.length - 2) / 2;
  const hops = (bytes - 20) / 23;
  if (!Number.isInteger(hops) || hops < 1 || hops > MAX_HOPS) {
    return refuse("swap-not-readable", "A v3 path is a token, then a fee and a token per hop, one to three hops.");
  }
  const tokens: Address[] = [];
  for (let hop = 0; hop <= hops; hop++) {
    const start = 2 + hop * 46;
    tokens.push(getAddress(`0x${path.slice(start, start + 40)}`));
  }
  const route = checkPath(tokens);
  if (route !== undefined) return route;
  return { tokenIn: tokens[0] as Address, amountIn, tokenOut: tokens.at(-1) as Address, minimumOut: amountOutMin };
}

function checkV2V3Common(
  recipient: Address,
  amountIn: bigint,
  payerIsUser: boolean,
  minHopPriceX36: readonly bigint[],
  wallet: Address,
): Refusal | undefined {
  if (!isWallet(recipient, wallet)) return refuse("recipient-not-wallet", `The swap pays ${recipient}.`);
  if (!payerIsUser) return refuse("swap-not-readable", "The wallet must pay (payerIsUser), not the router's own balance.");
  // Zero means "already paid" to the router; Permit2 moves at most 160 bits.
  if (amountIn === 0n || amountIn > maxUint160) return refuse("swap-not-readable", "The amount in is not an amount.");
  if (minHopPriceX36.length !== 0) return refuse("swap-not-readable", "No per-hop price array is read.");
  return undefined;
}

/** Two to four tokens, none of them the native coin, none twice. */
function checkPath(tokens: readonly Address[]): Refusal | undefined {
  if (tokens.length < 2 || tokens.length > MAX_HOPS + 1) return refuse("swap-not-readable", "One to three hops.");
  if (tokens.includes(NATIVE)) return refuse("swap-not-readable", "v2 and v3 paths hold no native coin.");
  if (new Set(tokens).size !== tokens.length) return refuse("swap-not-readable", "A token appears twice on the path.");
  return undefined;
}

function readV4(input: Hex): SwapPart | Refusal {
  const decoded = decodeCanonical(V4_INPUT, input);
  if (decoded === undefined) return refuse("calldata-not-canonical", "The v4 swap's input.");
  const [actionBytes, params] = decoded;
  const actions = bytesOf(actionBytes);
  if (actions.length !== params.length) return refuse("calldata-not-canonical", "One parameter per action.");
  if (actions.filter((action) => SWAP_ACTIONS.includes(action)).length > 1) return refuse("more-than-one-swap");
  const expected = [ACTIONS.SWAP_EXACT_IN_SINGLE, ACTIONS.SETTLE_ALL, ACTIONS.TAKE_ALL];
  if (actions.length !== expected.length || actions.some((action, i) => action !== expected[i])) {
    return refuse(
      "command-not-allowed",
      `The v4 actions are 0x${actions.map(hexByte).join("")}; only 0x060c0f (one exact-in swap, SETTLE_ALL, TAKE_ALL) is read.`,
    );
  }

  const swapDecoded = decodeCanonical(V4_EXACT_IN_SINGLE, params[0] as Hex);
  const settle = decodeCanonical(CURRENCY_AND_AMOUNT, params[1] as Hex);
  const take = decodeCanonical(CURRENCY_AND_AMOUNT, params[2] as Hex);
  if (swapDecoded === undefined || settle === undefined || take === undefined) {
    return refuse("calldata-not-canonical", "A v4 action's parameters.");
  }
  const [{ poolKey, zeroForOne, amountIn, amountOutMinimum, minHopPriceX36, hookData }] = swapDecoded;
  const currency0 = getAddress(poolKey.currency0);
  const currency1 = getAddress(poolKey.currency1);
  if (BigInt(currency0) >= BigInt(currency1)) return refuse("swap-not-readable", "The pool key's currencies are not in order.");
  if (amountIn === 0n) return refuse("swap-not-readable", "An amount in of zero means an open delta to the router.");
  if (minHopPriceX36 !== 0n) return refuse("swap-not-readable", "No per-hop price is read.");
  if (hookData !== "0x") return refuse("swap-not-readable", "Hook data is passed to the pool's hook unread; it must be empty.");
  const tokenIn = zeroForOne ? currency0 : currency1;
  const tokenOut = zeroForOne ? currency1 : currency0;

  const [settleCurrency, settleMaximum] = settle;
  if (getAddress(settleCurrency) !== tokenIn || settleMaximum !== amountIn) {
    return refuse("swap-not-readable", "SETTLE_ALL must pay the input currency, capped at exactly the amount in.");
  }
  const [takeCurrency, takeMinimum] = take;
  if (getAddress(takeCurrency) !== tokenOut) return refuse("swap-not-readable", "TAKE_ALL must take the output currency.");
  // Both minimums are enforced by the router; the stricter one binds.
  const minimumOut = amountOutMinimum > takeMinimum ? amountOutMinimum : takeMinimum;
  return { tokenIn, amountIn, tokenOut, minimumOut };
}

/** SWEEP pays the router's whole balance of a token; only to the wallet. */
function readSweep(input: Hex, wallet: Address): Refusal | undefined {
  const decoded = decodeCanonical(SWEEP_INPUT, input);
  if (decoded === undefined) return refuse("calldata-not-canonical", "The SWEEP's input.");
  const [, recipient] = decoded;
  return isWallet(recipient, wallet) ? undefined : refuse("recipient-not-wallet", `The SWEEP pays ${recipient}.`);
}

function isWallet(recipient: Address, wallet: Address): boolean {
  const lower = recipient.toLowerCase();
  return lower === wallet.toLowerCase() || lower === MSG_SENDER;
}

function bytesOf(hex: Hex): number[] {
  const bytes: number[] = [];
  for (let i = 2; i < hex.length; i += 2) bytes.push(Number.parseInt(hex.slice(i, i + 2), 16));
  return bytes;
}

function hexByte(value: number): string {
  return value.toString(16).padStart(2, "0");
}
