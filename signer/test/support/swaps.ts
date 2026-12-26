// Builders for the calldata the templates read, with any part overridden, so
// that a test can make one thing wrong at a time. The layouts are the
// templates' own (src/templates/), which the real transactions of
// test/fixtures/router-vectors.json and the fork tests prove.

import { encodeAbiParameters, encodeFunctionData, parseAbi, type Address, type Hex } from "viem";
import type { Intent } from "../../src/intent.js";
import {
  AERO_FACTORY,
  AERO_ROUTER,
  NOW_SECONDS,
  PERMIT2,
  ROUTER,
  trade,
  WALLET,
} from "./intents.js";

export const DEADLINE = NOW_SECONDS + 600n;
const MSG_SENDER: Address = "0x0000000000000000000000000000000000000001";

const UR = parseAbi(["function execute(bytes commands, bytes[] inputs, uint256 deadline) payable"]);
const AERO = parseAbi([
  "struct Route { address from; address to; bool stable; address factory; }",
  "function swapExactTokensForTokens(uint256 amountIn, uint256 amountOutMin, Route[] routes, address to, uint256 deadline) returns (uint256[])",
]);
const ERC20 = parseAbi(["function approve(address spender, uint256 amount) returns (bool)"]);
const PERMIT2_ABI = parseAbi(["function approve(address token, address spender, uint160 amount, uint48 expiration)"]);

export function execute(commands: Hex, inputs: readonly Hex[], deadline = DEADLINE): Hex {
  return encodeFunctionData({ abi: UR, functionName: "execute", args: [commands, inputs, deadline] });
}

export interface V2Input {
  recipient?: Address;
  amountIn?: bigint;
  amountOutMin?: bigint;
  path: readonly Address[];
  payerIsUser?: boolean;
  minHop?: readonly bigint[];
}

export function v2Input(input: V2Input): Hex {
  return encodeAbiParameters(
    [{ type: "address" }, { type: "uint256" }, { type: "uint256" }, { type: "address[]" }, { type: "bool" }, { type: "uint256[]" }],
    [
      input.recipient ?? MSG_SENDER,
      input.amountIn ?? 1_000n,
      input.amountOutMin ?? 1n,
      input.path,
      input.payerIsUser ?? true,
      input.minHop ?? [],
    ],
  );
}

/** A v3 path: token, then (fee, token) per hop. */
export function v3Path(tokens: readonly Address[], fee = 500): Hex {
  let path = tokens[0]?.slice(2).toLowerCase() ?? "";
  for (const token of tokens.slice(1)) path += fee.toString(16).padStart(6, "0") + token.slice(2).toLowerCase();
  return `0x${path}`;
}

export function v3Input(input: Omit<V2Input, "path"> & { path: Hex }): Hex {
  return encodeAbiParameters(
    [{ type: "address" }, { type: "uint256" }, { type: "uint256" }, { type: "bytes" }, { type: "bool" }, { type: "uint256[]" }],
    [
      input.recipient ?? MSG_SENDER,
      input.amountIn ?? 1_000n,
      input.amountOutMin ?? 1n,
      input.path,
      input.payerIsUser ?? true,
      input.minHop ?? [],
    ],
  );
}

export interface V4Single {
  currency0: Address;
  currency1: Address;
  fee?: number;
  tickSpacing?: number;
  hooks?: Address;
  zeroForOne: boolean;
  amountIn?: bigint;
  amountOutMinimum?: bigint;
  minHopPriceX36?: bigint;
  hookData?: Hex;
}

export function v4SwapParams(swap: V4Single): Hex {
  return encodeAbiParameters(
    [
      {
        type: "tuple",
        components: [
          {
            type: "tuple",
            components: [
              { type: "address" },
              { type: "address" },
              { type: "uint24" },
              { type: "int24" },
              { type: "address" },
            ],
          },
          { type: "bool" },
          { type: "uint128" },
          { type: "uint128" },
          { type: "uint256" },
          { type: "bytes" },
        ],
      },
    ],
    [
      [
        [swap.currency0, swap.currency1, swap.fee ?? 3000, swap.tickSpacing ?? 60, swap.hooks ?? "0x0000000000000000000000000000000000000000"],
        swap.zeroForOne,
        swap.amountIn ?? 1_000n,
        swap.amountOutMinimum ?? 1n,
        swap.minHopPriceX36 ?? 0n,
        swap.hookData ?? "0x",
      ],
    ],
  );
}

export function currencyAmount(currency: Address, amount: bigint): Hex {
  return encodeAbiParameters([{ type: "address" }, { type: "uint256" }], [currency, amount]);
}

/** V4_SWAP's input: SWAP_EXACT_IN_SINGLE, SETTLE_ALL, TAKE_ALL unless told otherwise. */
export function v4Input(swap: V4Single, options: { actions?: Hex; params?: readonly Hex[]; takeMinimum?: bigint } = {}): Hex {
  const tokenIn = swap.zeroForOne ? swap.currency0 : swap.currency1;
  const tokenOut = swap.zeroForOne ? swap.currency1 : swap.currency0;
  const params = options.params ?? [
    v4SwapParams(swap),
    currencyAmount(tokenIn, swap.amountIn ?? 1_000n),
    currencyAmount(tokenOut, options.takeMinimum ?? 0n),
  ];
  return encodeAbiParameters([{ type: "bytes" }, { type: "bytes[]" }], [options.actions ?? "0x060c0f", params]);
}

export function sweepInput(token: Address, recipient: Address = MSG_SENDER, amountMin = 0n): Hex {
  return encodeAbiParameters([{ type: "address" }, { type: "address" }, { type: "uint160" }], [token, recipient, amountMin]);
}

export interface AeroRoute {
  from: Address;
  to: Address;
  stable?: boolean;
  factory?: Address;
}

export function aerodromeSwap(options: {
  amountIn?: bigint;
  amountOutMin?: bigint;
  routes: readonly AeroRoute[];
  to?: Address;
  deadline?: bigint;
}): Hex {
  return encodeFunctionData({
    abi: AERO,
    functionName: "swapExactTokensForTokens",
    args: [
      options.amountIn ?? 1_000n,
      options.amountOutMin ?? 1n,
      options.routes.map((r) => ({ from: r.from, to: r.to, stable: r.stable ?? false, factory: r.factory ?? AERO_FACTORY })),
      options.to ?? WALLET,
      options.deadline ?? DEADLINE,
    ],
  });
}

export function erc20Approve(spender: Address, amount: bigint): Hex {
  return encodeFunctionData({ abi: ERC20, functionName: "approve", args: [spender, amount] });
}

export function permit2Approve(token: Address, spender: Address, amount: bigint, expiration: bigint): Hex {
  return encodeFunctionData({ abi: PERMIT2_ABI, functionName: "approve", args: [token, spender, amount, Number(expiration)] });
}

/** A swap through the universal router at nonce 9, with its two approvals at 7 and 8. */
export function urBundle(token: Address, amountIn: bigint, data: Hex, value = 0n): Intent[] {
  return [
    trade({ attemptId: "approve-token", nonce: 7, to: token, data: erc20Approve(PERMIT2, amountIn) }),
    trade({ attemptId: "approve-permit2", nonce: 8, to: PERMIT2, data: permit2Approve(token, ROUTER, amountIn, DEADLINE) }),
    trade({ attemptId: "swap", nonce: 9, to: ROUTER, data, value }),
  ];
}

/** A swap through Aerodrome's router at nonce 8, with its approval at 7. */
export function aerodromeBundle(token: Address, amountIn: bigint, data: Hex): Intent[] {
  return [
    trade({ attemptId: "approve-token", nonce: 7, to: token, data: erc20Approve(AERO_ROUTER, amountIn) }),
    trade({ attemptId: "swap", nonce: 8, to: AERO_ROUTER, data }),
  ];
}
