// The signer's own quote from a listed token's pool, at the latest block
// (ADR-003 section 6): how much of the other side the pool gives for an exact
// amount in. Read through the signer's own node endpoint (chain-caller.ts).
//
// What each quote trusts, and why it is the most conservative choice with
// viem as the one runtime dependency (README, "The quote"):
//   uniswap-v2    the pair's own reserves and token order (getReserves,
//                 token0, token1), with Uniswap v2's constant-product
//                 formula and its 0.3% fee written here (UniswapV2Library's
//                 getAmountOut), which is what the pair enforces on a swap.
//                 Trusts only the pair's storage.
//   aerodrome-v2  the pool's own getAmountOut(amountIn, tokenIn), the very
//                 function Aerodrome's router calls to price a route, after
//                 checking the pool's two tokens. Trusts the pool's code,
//                 which the configuration names; the stable curve and the
//                 factory's fee are not re-implemented here.
//   uniswap-v4    Uniswap's V4Quoter (quoteExactInputSingle), which runs the
//                 real swap in the PoolManager, hook included, and reverts it,
//                 returning the amount out. Trusts the quoter's code and the
//                 pool's hook; a v4 pool's price after a hook cannot be read
//                 any other way without simulating the EVM.
// None of these is an average: a pool pushed in the same block moves the
// quote (section 6's accepted residual).

import { decodeFunctionResult, encodeFunctionData, getAddress, parseAbi, type Address } from "viem";
import type { ChainCaller } from "../chain/chain-caller.js";
import type { ListedToken } from "../trade-config.js";

const V2_PAIR = parseAbi([
  "function token0() view returns (address)",
  "function token1() view returns (address)",
  "function getReserves() view returns (uint112 reserve0, uint112 reserve1, uint32 blockTimestampLast)",
]);
const AERODROME_POOL = parseAbi([
  "function token0() view returns (address)",
  "function token1() view returns (address)",
  "function getAmountOut(uint256 amountIn, address tokenIn) view returns (uint256)",
]);
const V4_QUOTER = parseAbi([
  "struct PoolKey { address currency0; address currency1; uint24 fee; int24 tickSpacing; address hooks; }",
  "struct QuoteExactSingleParams { PoolKey poolKey; bool zeroForOne; uint128 exactAmount; bytes hookData; }",
  "function quoteExactInputSingle(QuoteExactSingleParams params) returns (uint256 amountOut, uint256 gasEstimate)",
]);

const MAX_UINT128 = (1n << 128n) - 1n;

export class QuoteUnavailable extends Error {}

/**
 * The amount of `listed`'s other side (or of the listed token) the listed
 * pool gives for `amountIn` of `tokenIn`, which must be one of the pool's two.
 * Throws QuoteUnavailable when the pool cannot be read or is not that pair.
 */
export async function quoteListedPool(
  chain: ChainCaller,
  chainId: number,
  listed: ListedToken,
  tokenIn: Address,
  amountIn: bigint,
): Promise<bigint> {
  const tokenOut = tokenIn === listed.token ? listed.otherAsset : listed.token;
  if (tokenIn !== listed.token && tokenIn !== listed.otherAsset) {
    throw new QuoteUnavailable(`${tokenIn} is not a side of ${listed.token}'s listed pool`);
  }
  try {
    switch (listed.pool.kind) {
      case "uniswap-v2":
        return await quoteV2(chain, chainId, listed.pool.pair, tokenIn, tokenOut, amountIn);
      case "aerodrome-v2":
        return await quoteAerodrome(chain, chainId, listed.pool.pool, tokenIn, tokenOut, amountIn);
      case "uniswap-v4":
        return await quoteV4(chain, chainId, listed.pool, tokenIn, tokenOut, amountIn);
    }
  } catch (error) {
    if (error instanceof QuoteUnavailable) throw error;
    throw new QuoteUnavailable(error instanceof Error ? error.message : "the pool could not be read");
  }
}

async function readTokens(
  chain: ChainCaller,
  chainId: number,
  pool: Address,
  abi: typeof V2_PAIR | typeof AERODROME_POOL,
): Promise<[Address, Address]> {
  const [token0, token1] = await Promise.all(
    (["token0", "token1"] as const).map(async (functionName) =>
      getAddress(
        decodeFunctionResult({
          abi,
          functionName,
          data: await chain.call(chainId, pool, encodeFunctionData({ abi, functionName })),
        }),
      ),
    ),
  );
  return [token0 as Address, token1 as Address];
}

function checkPair(pool: Address, tokens: readonly [Address, Address], tokenIn: Address, tokenOut: Address): void {
  const holds = (tokens[0] === tokenIn && tokens[1] === tokenOut) || (tokens[0] === tokenOut && tokens[1] === tokenIn);
  if (!holds) throw new QuoteUnavailable(`pool ${pool} holds ${tokens[0]} and ${tokens[1]}, not this pair`);
}

/** UniswapV2Library.getAmountOut: the 0.3% fee, then the constant product, rounded down. */
export function v2AmountOut(amountIn: bigint, reserveIn: bigint, reserveOut: bigint): bigint {
  if (reserveIn === 0n || reserveOut === 0n) throw new QuoteUnavailable("the pair holds no liquidity");
  const amountInWithFee = amountIn * 997n;
  return (amountInWithFee * reserveOut) / (reserveIn * 1000n + amountInWithFee);
}

async function quoteV2(
  chain: ChainCaller,
  chainId: number,
  pair: Address,
  tokenIn: Address,
  tokenOut: Address,
  amountIn: bigint,
): Promise<bigint> {
  const tokens = await readTokens(chain, chainId, pair, V2_PAIR);
  checkPair(pair, tokens, tokenIn, tokenOut);
  const [reserve0, reserve1] = decodeFunctionResult({
    abi: V2_PAIR,
    functionName: "getReserves",
    data: await chain.call(chainId, pair, encodeFunctionData({ abi: V2_PAIR, functionName: "getReserves" })),
  });
  return tokens[0] === tokenIn ? v2AmountOut(amountIn, reserve0, reserve1) : v2AmountOut(amountIn, reserve1, reserve0);
}

async function quoteAerodrome(
  chain: ChainCaller,
  chainId: number,
  pool: Address,
  tokenIn: Address,
  tokenOut: Address,
  amountIn: bigint,
): Promise<bigint> {
  checkPair(pool, await readTokens(chain, chainId, pool, AERODROME_POOL), tokenIn, tokenOut);
  return decodeFunctionResult({
    abi: AERODROME_POOL,
    functionName: "getAmountOut",
    data: await chain.call(
      chainId,
      pool,
      encodeFunctionData({ abi: AERODROME_POOL, functionName: "getAmountOut", args: [amountIn, tokenIn] }),
    ),
  });
}

async function quoteV4(
  chain: ChainCaller,
  chainId: number,
  pool: Extract<ListedToken["pool"], { kind: "uniswap-v4" }>,
  tokenIn: Address,
  tokenOut: Address,
  amountIn: bigint,
): Promise<bigint> {
  if (amountIn > MAX_UINT128) throw new QuoteUnavailable("a v4 quote takes at most 128 bits");
  const zeroForOne = BigInt(tokenIn) < BigInt(tokenOut);
  const poolKey = {
    currency0: zeroForOne ? tokenIn : tokenOut,
    currency1: zeroForOne ? tokenOut : tokenIn,
    fee: pool.fee,
    tickSpacing: pool.tickSpacing,
    hooks: pool.hooks,
  };
  const data = await chain.call(
    chainId,
    pool.quoter,
    encodeFunctionData({
      abi: V4_QUOTER,
      functionName: "quoteExactInputSingle",
      args: [{ poolKey, zeroForOne, exactAmount: amountIn, hookData: "0x" }],
    }),
  );
  const [amountOut] = decodeFunctionResult({ abi: V4_QUOTER, functionName: "quoteExactInputSingle", data });
  return amountOut;
}

/** The least minimum a listed-token swap may carry: the quote less the tolerance, rounded up. */
export function quoteFloor(quote: bigint, toleranceBps: number): bigint {
  const scaled = quote * BigInt(10_000 - toleranceBps);
  return (scaled + 9_999n) / 10_000n;
}

