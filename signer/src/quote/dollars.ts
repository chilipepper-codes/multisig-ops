// What an amount of a reserve asset is worth in dollars, for the budget
// (ADR-003 section 6: "the amount spent, in dollars, counts against the
// budget"). Amounts are counted in micro-dollars (millionths), as integers.
//
//   a dollar stablecoin  one dollar a unit, at the decimals the configuration
//                        names, which are checked against the token's own
//                        decimals() on every valuation; rounded up.
//   ether                "valued through its own listed pool": the listed
//                        token the configuration names (etherPricedBy) is ether
//                        against a dollar stablecoin. The pool is asked what
//                        a small reference amount of ether sells for, and the
//                        amount is valued at that price, in proportion,
//                        rounded up. Native ether and wrapped ether are worth
//                        the same.
//
// Why a reference amount and not the amount itself: what a pool pays for an
// amount grows more slowly than the amount, and never past the pool's own
// stablecoin side. Valued at its own sale quote, a large buy would count for
// less than it spends, and a pool no deeper than the budget would let any
// amount through. At the price of a small amount a large buy counts in full
// (a little below the pool's mid price, by the pool's fee).

import { decodeFunctionResult, encodeFunctionData, parseAbi } from "viem";
import type { ChainCaller } from "../chain/chain-caller.js";
import { findListed, findReserve, type ReserveAsset, type TradeConfig } from "../trade-config.js";
import { quoteListedPool, QuoteUnavailable } from "./quote.js";

const ERC20_DECIMALS = parseAbi(["function decimals() view returns (uint8)"]);

export const MICRO_DOLLARS_PER_DOLLAR = 1_000_000n;

/**
 * The amount of ether whose sale quote gives ether's price: a thousandth of
 * an ether, small against any pool worth listing, and large enough that a
 * six-decimal stablecoin resolves its price to a few parts in ten million.
 */
export const ETHER_PRICE_REFERENCE_WEI = 10n ** 15n;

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
  const perReference = await quoteListedPool(chain, chainId, pricedBy, pricedBy.token, ETHER_PRICE_REFERENCE_WEI);
  // A pool that pays nothing for ether would value every buy at zero.
  if (perReference === 0n) throw new QuoteUnavailable("ether's listed pool pays nothing for the reference amount");
  const stablecoinWorth = (amount * perReference + ETHER_PRICE_REFERENCE_WEI - 1n) / ETHER_PRICE_REFERENCE_WEI;
  return stablecoinMicroDollars(chain, chainId, stablecoin, stablecoinWorth);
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

