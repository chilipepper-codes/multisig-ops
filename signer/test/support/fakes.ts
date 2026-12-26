// Small fakes for the chain's reads (the nonce, the quote's calls) and the caller check.

import type { CallerAllowed, CallerCheck } from "../../src/auth/caller-check.js";
import { decodeFunctionData, encodeAbiParameters, getAddress, parseAbi, type Address, type Hex } from "viem";
import type { ChainCaller } from "../../src/chain/chain-caller.js";
import type { ChainNonceReader } from "../../src/chain/nonce-reader.js";
import type { ChainReceiptReader, ReceiptRead, ReceiptStatus } from "../../src/chain/receipt-reader.js";
import { refuse, type Refusal } from "../../src/refusal.js";
import { AERO_POOL, AERO_TOKEN, DAI, USDC, V4_QUOTER, WETH, WETH_USDC_PAIR } from "./intents.js";

/** For a test instance where no account is being created. */
export function noCreationKms(): never {
  throw new Error("no account is being created here");
}

export class FakeChain implements ChainNonceReader {
  reads = 0;
  /** The account's transaction count, or "fails" when the read cannot be made. */
  count: bigint | "fails" = 0n;

  transactionCount(): Promise<bigint> {
    this.reads += 1;
    return this.count === "fails" ? Promise.reject(new Error("fake chain: unreachable")) : Promise.resolve(this.count);
  }
}

/**
 * The node's receipts, by transaction hash: what a test sets is answered, any
 * other hash has no receipt (null). A hash may be set to fail, or every read
 * made to fail. Reads are counted, by hash, and batches are counted (a real
 * reader checks the chain id once per batch). While `hold` is set, a batch
 * answers only once it is released, as a node that hangs would.
 */
export class FakeReceipts implements ChainReceiptReader {
  readonly statuses = new Map<string, ReceiptStatus | "fails">();
  readonly reads: Hex[] = [];
  batches = 0;
  fails = false;
  hold: Promise<void> | undefined;

  set(hash: Hex | undefined, status: ReceiptStatus | "fails"): void {
    if (hash === undefined) throw new Error("no hash to set");
    this.statuses.set(hash.toLowerCase(), status);
  }

  async receiptStatuses(_chainId: number, hashes: readonly Hex[]): Promise<ReceiptRead[]> {
    this.batches += 1;
    this.reads.push(...hashes);
    if (this.hold !== undefined) await this.hold;
    return hashes.map((hash) => {
      const status = this.statuses.get(hash.toLowerCase());
      if (this.fails || status === "fails") return "failed";
      return status ?? null;
    });
  }
}

export const ENGINE = "engine@test-project.iam.gserviceaccount.com";

/** Allows "Bearer engine", refuses anything else as Cloud Run and the check would. */
export const fakeCallers: CallerCheck = {
  check(authorization: string | undefined): Promise<CallerAllowed | Refusal> {
    if (authorization === "Bearer engine") return Promise.resolve({ result: "allowed", caller: ENGINE });
    if (authorization === "Bearer stranger") return Promise.resolve(refuse("caller-not-allowed"));
    return Promise.resolve(refuse("caller-unauthenticated"));
  },
};

/**
 * The chain as the quote reads it, for chain 31337's configured pools
 * (harness.ts): a Uniswap v2 pair of USDC and WETH at $3,000 an ether, an
 * Aerodrome pool giving two AERO_TOKEN per USDC (and half a USDC per
 * AERO_TOKEN), a v4 quoter giving five HOOKED per wei of ether (and a fifth
 * the other way), and USDC's six decimals. Any of it can be changed, or the
 * whole chain made unreachable.
 */
export class FakeChainCaller implements ChainCaller {
  calls = 0;
  fails = false;
  /** The pair's reserves: USDC (token0), then WETH (token1). */
  reserves: [bigint, bigint] = [3_000_000n * 10n ** 6n, 1_000n * 10n ** 18n];
  usdcDecimals = 6;
  daiDecimals = 18;
  /** What the Aerodrome pool and the v4 quoter give for an amount in. */
  aerodromeOut = (amountIn: bigint, tokenIn: Address): bigint => (tokenIn === USDC ? amountIn * 2n : amountIn / 2n);
  v4Out = (amountIn: bigint, zeroForOne: boolean): bigint => (zeroForOne ? amountIn * 5n : amountIn / 5n);

  call(_chainId: number, to: Address, data: Hex): Promise<Hex> {
    this.calls += 1;
    if (this.fails) return Promise.reject(new Error("fake chain: unreachable"));
    const answer = this.answer(getAddress(to), data);
    return answer === undefined ? Promise.reject(new Error("fake chain: execution reverted")) : Promise.resolve(answer);
  }

  private answer(to: Address, data: Hex): Hex | undefined {
    if (to === WETH_USDC_PAIR) {
      const { functionName } = decodeFunctionData({ abi: FAKE_ABI, data });
      if (functionName === "token0") return encodeAbiParameters([{ type: "address" }], [USDC]);
      if (functionName === "token1") return encodeAbiParameters([{ type: "address" }], [WETH]);
      if (functionName === "getReserves") {
        return encodeAbiParameters([{ type: "uint112" }, { type: "uint112" }, { type: "uint32" }], [...this.reserves, 0]);
      }
    }
    if (to === AERO_POOL) {
      const call = decodeFunctionData({ abi: FAKE_ABI, data });
      if (call.functionName === "token0") return encodeAbiParameters([{ type: "address" }], [USDC]);
      if (call.functionName === "token1") return encodeAbiParameters([{ type: "address" }], [AERO_TOKEN]);
      if (call.functionName === "getAmountOut") {
        const [amountIn, tokenIn] = call.args;
        return encodeAbiParameters([{ type: "uint256" }], [this.aerodromeOut(amountIn, getAddress(tokenIn))]);
      }
    }
    if (to === V4_QUOTER) {
      const call = decodeFunctionData({ abi: FAKE_ABI, data });
      if (call.functionName === "quoteExactInputSingle") {
        const [{ zeroForOne, exactAmount }] = call.args;
        return encodeAbiParameters([{ type: "uint256" }, { type: "uint256" }], [this.v4Out(exactAmount, zeroForOne), 100_000n]);
      }
    }
    if (to === USDC) return encodeAbiParameters([{ type: "uint8" }], [this.usdcDecimals]);
    if (to === DAI) return encodeAbiParameters([{ type: "uint8" }], [this.daiDecimals]);
    return undefined;
  }
}

const FAKE_ABI = parseAbi([
  "function token0() view returns (address)",
  "function token1() view returns (address)",
  "function getReserves() view returns (uint112, uint112, uint32)",
  "function getAmountOut(uint256 amountIn, address tokenIn) view returns (uint256)",
  "struct PoolKey { address currency0; address currency1; uint24 fee; int24 tickSpacing; address hooks; }",
  "struct QuoteExactSingleParams { PoolKey poolKey; bool zeroForOne; uint128 exactAmount; bytes hookData; }",
  "function quoteExactInputSingle(QuoteExactSingleParams params) returns (uint256 amountOut, uint256 gasEstimate)",
  "function decimals() view returns (uint8)",
]);
