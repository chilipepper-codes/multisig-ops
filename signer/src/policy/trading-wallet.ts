// The trading wallet's policy (ADR-003 section 6). The ways out are recognised
// in ways-out.ts; everything else comes here as a trade, a swap through a
// listed router with, optionally, the exact approvals it calls for before it.
//
// The order of the checks for a trade (one intent, or a bundle):
//   1. the last intent is the swap: its target a listed router, its calldata
//      read whole by that router's template (templates/), which also checks
//      the recipient is the wallet;
//   2. its deadline is ahead, and at most an hour away (README, "Choices");
//   3. the intents before it are exactly the approvals it calls for
//      (approvals.ts), or there are none;
//   4. the cases of section 6, in this order (with its paragraph "A reserve
//      asset that is also listed"):
//      a. a listed token against its listed pool's other asset: the minimum
//         out is at least the signer's quote from that pool, less the
//         token's tolerance. The other side may be listed too: the pool
//         that holds this pair prices the trade, and where each token is
//         listed against the other, both pools' floors hold;
//      b. otherwise, a listed token that is not a reserve asset, on either
//         side, whatever is on the other: refused;
//      c. otherwise only reserve assets (listed or not) and unlisted tokens
//         are left, and the reserve rules apply, in this order:
//         - the token in is a reserve asset: a buy, whatever comes out; its
//           dollar value is charged to the budget, which the ledger checks
//           and debits in the same commit as the claims (rules/budget.ts).
//           A reserve asset in is never "a sale for a reserve asset";
//         - otherwise nothing spent is a reserve asset, and nothing is
//           debited: the token out is a reserve asset (a sale) or an
//           unlisted token (an unlisted token for another, since
//           2026-12-15, ADR-002 D27); either passes on the app's minimum,
//           which must be above zero.
// A check that cannot run (the chain, the quote) refuses this trade only.

import type { Address } from "viem";
import type { ChainCaller } from "../chain/chain-caller.js";
import type { AccountConfig, ChainConfig } from "../config.js";
import type { Intent } from "../intent.js";
import { microDollarsOf } from "../quote/dollars.js";
import { quoteFloor, quoteListedPool, QuoteUnavailable } from "../quote/quote.js";
import { isRefusal, refuse, type Refusal } from "../refusal.js";
import { readSwap, SWAP_SELECTORS } from "../templates/templates.js";
import type { SwapReading } from "../templates/swap-reading.js";
import { findListed, findReserve, findRouter, type ListedToken, type TradeConfig } from "../trade-config.js";
import { approvalsFor, approvalsMatch, approvalStillListed } from "./approvals.js";
import type { AccountPolicy, TradesAllowed } from "./policy.js";
import { recogniseWayOut } from "./ways-out.js";

/** The furthest ahead a swap's deadline may be (README, "Choices"). */
export const MAX_DEADLINE_SECONDS = 3600n;

/** approve(address,uint256) */
const APPROVE_SELECTOR = "0x095ea7b3";

export class TradingWalletPolicy implements AccountPolicy {
  constructor(
    private readonly chain: ChainCaller,
    private readonly now: () => Date,
  ) {}

  recogniseWayOut = recogniseWayOut;

  checkHeldApproval(intent: Intent, chain: ChainConfig): Refusal | undefined {
    return approvalStillListed(intent, chain.trade) ? undefined : refuse("approval-spender-not-listed");
  }

  async classifyTrades(intents: readonly Intent[], account: AccountConfig, chain: ChainConfig): Promise<TradesAllowed | Refusal> {
    const swapIntent = intents.at(-1) as Intent;
    const approvals = intents.slice(0, -1);
    const trade = chain.trade;

    const router = findRouter(trade, swapIntent.to);
    if (router === undefined) return refuseUnlistedTarget(swapIntent);

    const swap = readSwap(swapIntent, account.address, router);
    if (isRefusal(swap)) return swap;

    const nowSeconds = BigInt(Math.floor(this.now().getTime() / 1000));
    if (swap.deadline <= nowSeconds || swap.deadline > nowSeconds + MAX_DEADLINE_SECONDS) {
      return refuse("deadline-out-of-range", `Deadline ${swap.deadline}; now ${nowSeconds}.`);
    }

    const expected = approvalsFor(swap, router);
    if (expected === undefined || !approvalsMatch(approvals, expected)) return refuse("approval-not-for-its-swap");

    try {
      const allowed = await this.applyCases(swap, trade, chain.chainId);
      return isRefusal(allowed) ? allowed : { ...allowed, swapDeadline: swap.deadline };
    } catch (error) {
      if (error instanceof QuoteUnavailable) return refuse("quote-unavailable", error.message);
      throw error;
    }
  }

  private async applyCases(
    swap: SwapReading,
    trade: TradeConfig,
    chainId: number,
  ): Promise<Omit<TradesAllowed, "swapDeadline"> | Refusal> {
    const listedIn = findListed(trade, swap.tokenIn);
    const listedOut = findListed(trade, swap.tokenOut);

    // a. A listed token against its listed pool's other asset: held to the quote
    //    from that pool. The other side may be listed too (ether is, against a
    //    stablecoin): the pool that holds this pair prices the trade. Where each
    //    token is listed against the other, both pools' floors hold.
    const pricedBy: ListedToken[] = [];
    if (listedIn !== undefined && listedIn.otherAsset === swap.tokenOut) pricedBy.push(listedIn);
    if (listedOut !== undefined && listedOut.otherAsset === swap.tokenIn) pricedBy.push(listedOut);
    if (pricedBy.length > 0) {
      for (const listed of pricedBy) {
        const quote = await quoteListedPool(this.chain, chainId, listed, swap.tokenIn, swap.amountIn);
        const floor = quoteFloor(quote, listed.toleranceBps);
        if (swap.minimumOut < floor) {
          return refuse("listed-token-below-quote", `Minimum ${swap.minimumOut}; quote ${quote}, floor ${floor}.`);
        }
      }
      return { result: "allowed" };
    }

    // b. A listed token that is not a reserve asset, against anything else.
    const reserveIn = findReserve(trade, swap.tokenIn);
    const reserveOut = findReserve(trade, swap.tokenOut);
    if ((listedIn !== undefined && reserveIn === undefined) || (listedOut !== undefined && reserveOut === undefined)) {
      return refuse("listed-token-against-other-asset");
    }

    // c. The reserve rules: a reserve asset in is a buy, before anything else.
    if (reserveIn !== undefined) {
      const microDollars = await microDollarsOf(this.chain, chainId, trade, reserveIn, swap.amountIn);
      return { result: "allowed", budgetDebit: { microDollars, budget: trade.budget } };
    }
    // An unlisted token sold, for a reserve asset or for another unlisted
    // token: no reserve asset is spent, so nothing is debited.
    return swap.minimumOut > 0n ? { result: "allowed" } : refuse("sale-minimum-zero");
  }
}

/** Not a listed router: a router's swap sent elsewhere, a lone approval, or anything else. */
function refuseUnlistedTarget(intent: Intent): Refusal {
  const selector = intent.data.slice(0, 10).toLowerCase();
  if (SWAP_SELECTORS.includes(selector as Address)) return refuse("router-not-listed", `${intent.to} is not listed here.`);
  if (selector === APPROVE_SELECTOR) return refuse("approval-not-for-its-swap", "No swap follows it.");
  return refuse("not-a-wallet-transaction");
}
