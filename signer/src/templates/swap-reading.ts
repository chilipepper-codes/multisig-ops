// What a router template reads from a swap's calldata (ADR-003 section 7):
// the whole call, into these six things, or a refusal. Nothing else about the
// call matters to the policy, so a template accepts only calls where nothing
// else can happen: one exact-in swap, its output to the wallet.

import type { Address, Hex } from "viem";

export interface SwapReading {
  /** The token the wallet gives; the zero address for the native coin. */
  readonly tokenIn: Address;
  /** Exactly what the router may take from the wallet. */
  readonly amountIn: bigint;
  /** The token the wallet receives; the zero address for the native coin. */
  readonly tokenOut: Address;
  /** The least the router lets the wallet receive: the swap reverts below it. */
  readonly minimumOut: bigint;
  /** Always the wallet: a template refuses any other recipient. */
  readonly recipient: Address;
  /** The router's deadline, in seconds since the epoch. */
  readonly deadline: bigint;
}

/** The call a template reads: the transaction's target, calldata and value. */
export interface RouterCall {
  readonly to: Address;
  readonly data: Hex;
  readonly value: bigint;
}
