// What an amount of a reserve asset is worth in dollars, for the budget
// (ADR-003 section 6: "the amount spent, in dollars, counts against the
// budget"). Amounts are counted in micro-dollars (millionths), as integers.
//
//   a dollar stablecoin  one dollar a unit, at the decimals the configuration
//                        names, which are checked against the token's own
//                        decimals() on every valuation; rounded up.
//   ether                "valued through its own listed pool": the listed
//                        token the configuration names (etherPricedBy) is ether
//                        against a dollar stablecoin; the amount is quoted
//                        through that pool, as if sold for the stablecoin.
//                        Native ether and wrapped ether are worth the same.
//
// The ether quote is what selling that amount would give, after the pool's fee
// and price impact, so it counts ether spent slightly below its mid price
// (README, "Choices").

import { decodeFunctionResult, encodeFunctionData, parseAbi } from "viem";
import type { ChainCaller } from "../chain/chain-caller.js";
import { findListed, findReserve, type ReserveAsset, type TradeConfig } from "../trade-config.js";
import { quoteListedPool, QuoteUnavailable } from "./quote.js";

const ERC20_DECIMALS = parseAbi(["function decimals() view returns (uint8)"]);

export const MICRO_DOLLARS_PER_DOLLAR = 1_000_000n;

/** The dollar value of `amount` of a reserve asset, in micro-dollars, rounded up. */
export async function microDollarsOf(
  chain: ChainCaller,
  chainId: number,
  trade: TradeConfig,
  reserve: ReserveAsset,
  amount: bigint,
): Promise<bigint> {
  if (reserve.kind === "dollar-stablecoin") return stablecoinMicroDollars(chain, chainId, reserve, amount);

  const pricedBy = trade.etherPricedBy === null ? undefined : findListed(trade, trade.etherPricedBy);
  const stablecoin = pricedBy === undefined ? undefined : findReserve(trade, pricedBy.otherAsset);
  // Configuration checks this at start (trade-config.ts); a miss here is a bug, refused all the same.
  if (pricedBy === undefined || stablecoin === undefined) throw new QuoteUnavailable("no listed pool prices ether");
  const stablecoinOut = await quoteListedPool(chain, chainId, pricedBy, pricedBy.token, amount);
  return stablecoinMicroDollars(chain, chainId, stablecoin, stablecoinOut);
}

async function stablecoinMicroDollars(
  chain: ChainCaller,
  chainId: number,
  reserve: ReserveAsset,
  amount: bigint,
): Promise<bigint> {
  let decimals: number;
  try {
    decimals = decodeFunctionResult({
      abi: ERC20_DECIMALS,
      functionName: "decimals",
      data: await chain.call(chainId, reserve.token, encodeFunctionData({ abi: ERC20_DECIMALS, functionName: "decimals" })),
    });
  } catch (error) {
    throw new QuoteUnavailable(error instanceof Error ? error.message : "decimals could not be read");
  }
  if (decimals !== reserve.decimals) {
    throw new QuoteUnavailable(`${reserve.token} has ${decimals} decimals; the configuration says ${reserve.decimals}`);
  }
  return toMicroDollars(amount, decimals);
}

/** Units of a dollar stablecoin with `decimals`, in micro-dollars, rounded up. */
export function toMicroDollars(amount: bigint, decimals: number): bigint {
  const unit = 10n ** BigInt(decimals);
  return (amount * MICRO_DOLLARS_PER_DOLLAR + unit - 1n) / unit;
}

