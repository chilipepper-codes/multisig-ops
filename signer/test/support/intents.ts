// Intents for tests: the test wallet (anvil key 0), its destination (anvil
// address 1), a router and a token, and builders for trades and ways out.

import { getAddress, type Address, type Hex } from "viem";
import type { Intent } from "../../src/intent.js";
import { ANVIL_ADDRESS_0, ANVIL_ADDRESS_1 } from "./anvil.js";

export const WALLET = ANVIL_ADDRESS_0;
export const DESTINATION = ANVIL_ADDRESS_1;
export const CHAIN = 31337;
export const CHAIN_WITHOUT_DESTINATION = 8453;
export const FEE_CEILING = 100_000_000_000n; // 100 gwei
export const TRADE_GAS_CAP = 1_000_000n;
export const WAY_OUT_FEE_CEILING = 1_000_000_000_000n; // 1,000 gwei
export const WAY_OUT_GAS_CAP = 200_000n;
export const WAY_OUT_MAX_PER_HOUR = 100;
export const ROUTER: Address = getAddress("0x00000000000000000000000000000000000000aa");
export const TOKEN: Address = getAddress("0x00000000000000000000000000000000000000bb");

// The trading configuration of chain 31337 (harness.ts): made-up addresses,
// answered by FakeChainCaller (fakes.ts).
export const PERMIT2: Address = getAddress("0x00000000000000000000000000000000000000a2");
export const AERO_ROUTER: Address = getAddress("0x00000000000000000000000000000000000000ae");
export const AERO_FACTORY: Address = getAddress("0x00000000000000000000000000000000000000af");
export const USDC: Address = getAddress("0x0000000000000000000000000000000000000c00");
export const WETH: Address = getAddress("0x0000000000000000000000000000000000000e00");
export const NATIVE: Address = "0x0000000000000000000000000000000000000000";
/** Listed against WETH in a Uniswap v2 pair. */
export const WETH_USDC_PAIR: Address = getAddress("0x0000000000000000000000000000000000000d01");
/** A token listed against the native coin in a Uniswap v4 pool. */
export const HOOKED: Address = getAddress("0x0000000000000000000000000000000000000f01");
export const V4_QUOTER: Address = getAddress("0x0000000000000000000000000000000000000d04");
export const V4_HOOKS: Address = getAddress("0x0000000000000000000000000000000000000d05");
/** A token listed against USDC in an Aerodrome pool. */
export const AERO_TOKEN: Address = getAddress("0x0000000000000000000000000000000000000f02");
export const AERO_POOL: Address = getAddress("0x0000000000000000000000000000000000000d02");
/** A second dollar stablecoin, eighteen decimals: a reserve asset on no list, in the tests that configure it. */
export const DAI: Address = getAddress("0x0000000000000000000000000000000000000c01");
/** A router taken off chain 31337's list, kept there for revoking only. */
export const REVOKE_ONLY_SPENDER: Address = getAddress("0x00000000000000000000000000000000000000ab");
/** A spender the signer does not know on any chain. */
export const UNKNOWN_SPENDER: Address = getAddress("0x00000000000000000000000000000000000000ac");
/** Tokens on no list. */
export const MEME: Address = getAddress("0x0000000000000000000000000000000000000f0a");
export const OTHER_MEME: Address = getAddress("0x0000000000000000000000000000000000000f0b");
export const BUDGET_DOLLARS = 1_000n;
export const BUDGET_WINDOW_SECONDS = 86_400;
/** The harness's clock: 2026-12-10T12:00:00Z. */
export const NOW = new Date("2026-12-10T12:00:00Z");
export const NOW_SECONDS = BigInt(NOW.getTime() / 1000);

/** A trade intent (to a router, with calldata), with any field overridden. */
export function trade(overrides: Partial<Intent> = {}): Intent {
  return {
    attemptId: "attempt-1",
    account: "trading",
    chainId: CHAIN,
    to: ROUTER,
    data: "0x3593564c0000000000000000000000000000000000000000000000000000000000000001",
    value: 0n,
    gas: 300_000n,
    maxFeePerGas: 2_000_000_000n,
    maxPriorityFeePerGas: 1_000_000_000n,
    nonce: 7,
    ...overrides,
  };
}

export function erc20Call(selector: "transfer" | "approve", to: Address, amount: bigint): Hex {
  const selectors = { transfer: "a9059cbb", approve: "095ea7b3" } as const;
  return `0x${selectors[selector]}${to.slice(2).toLowerCase().padStart(64, "0")}${amount.toString(16).padStart(64, "0")}`;
}

/** The four ways out of section 6's first table, at a given nonce. */
export function waysOut(nonce = 7): Record<string, Intent> {
  const base = { account: "trading", chainId: CHAIN, gas: 100_000n, nonce, maxFeePerGas: 500_000_000_000n, maxPriorityFeePerGas: 1n };
  return {
    "native-transfer": { ...base, attemptId: "out-native", to: DESTINATION, data: "0x", value: 10n ** 18n },
    "token-transfer": { ...base, attemptId: "out-token", to: TOKEN, data: erc20Call("transfer", DESTINATION, 5n), value: 0n },
    "approval-to-zero": { ...base, attemptId: "out-approve", to: TOKEN, data: erc20Call("approve", ROUTER, 0n), value: 0n },
    cancel: { ...base, attemptId: "out-cancel", to: WALLET, data: "0x", value: 0n },
  };
}

/** An intent as the engine sends it over the wire. */
export function wireIntent(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    attemptId: "attempt-1",
    account: "trading",
    chainId: 31337,
    to: "0x00000000000000000000000000000000000000aa",
    data: "0x3593564c",
    value: "0",
    gas: "300000",
    maxFeePerGas: "2000000000",
    maxPriorityFeePerGas: "1000000000",
    nonce: 7,
    ...overrides,
  };
}
