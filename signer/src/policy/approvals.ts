// The approvals a swap may bring with it (ADR-003 section 6): "an approval for
// the exact amount of one swap, to a listed router (or, where the router pulls
// through Permit2, to Permit2 and then from Permit2 to the router, both as
// transactions), sent with the swap it serves, as one bundle".
//
// The approvals are not read: the signer builds the exact calldata the swap
// calls for and compares it, byte for byte, with what it was sent. A bundle
// is either the swap alone or the swap preceded by all of its approvals:
//
//   Universal Router  token.approve(Permit2, amountIn), then
//                     Permit2.approve(token, router, amountIn, deadline)
//                     (Permit2's AllowanceTransfer; its allowance lapses at
//                     the swap's own deadline, and an expiration of zero
//                     would mean "this block only", which a bundle sent at
//                     consecutive nonces need not meet; README, "Choices");
//   Aerodrome         token.approve(router, amountIn).
//
// A swap that spends the native coin takes no approval.
//
// No approval of zero is signed here: the spender built here is a listed
// router or its Permit2, so an approval of zero is a way out, and a way out is
// refused inside a bundle (service.ts); to any other spender it is refused
// before the trade rules (ways-out.ts).

import { decodeFunctionData, encodeFunctionData, parseAbi, type Address, type Hex } from "viem";
import type { Intent } from "../intent.js";
import type { SwapReading } from "../templates/swap-reading.js";
import { NATIVE, type RouterConfig, type TradeConfig } from "../trade-config.js";

const ERC20_APPROVE = parseAbi(["function approve(address spender, uint256 amount) returns (bool)"]);
const PERMIT2_APPROVE = parseAbi([
  "function approve(address token, address spender, uint160 amount, uint48 expiration)",
]);

const MAX_UINT48 = (1n << 48n) - 1n;

export interface ExpectedCall {
  readonly to: Address;
  readonly data: Hex;
}

/** The approvals the swap calls for, in order; empty when it spends the native coin. */
export function approvalsFor(swap: SwapReading, router: RouterConfig): ExpectedCall[] | undefined {
  if (swap.tokenIn === NATIVE) return [];
  if (router.template === "aerodrome-router") {
    return [{ to: swap.tokenIn, data: erc20Approve(router.address, swap.amountIn) }];
  }
  // The universal router template reads an amount in of at most 160 bits; the deadline is bounded by the policy.
  if (swap.deadline > MAX_UINT48) return undefined;
  return [
    { to: swap.tokenIn, data: erc20Approve(router.permit2, swap.amountIn) },
    {
      to: router.permit2,
      data: encodeFunctionData({
        abi: PERMIT2_APPROVE,
        functionName: "approve",
        args: [swap.tokenIn, router.address, swap.amountIn, Number(swap.deadline)],
      }),
    },
  ];
}

/** The bundle's intents before the swap are none, or exactly the approvals, no value sent. */
export function approvalsMatch(sent: readonly Intent[], expected: readonly ExpectedCall[]): boolean {
  if (sent.length === 0) return true;
  if (sent.length !== expected.length) return false;
  return sent.every((intent, i) => {
    const call = expected[i] as ExpectedCall;
    return intent.to === call.to && intent.data.toLowerCase() === call.data.toLowerCase() && intent.value === 0n;
  });
}

/**
 * Whether an approval this signer built before is still one this
 * configuration would build: a token's approval to a listed Aerodrome router
 * or to the Permit2 a listed Universal Router names, or that Permit2's
 * approval to its router. It is asked when an approval the ledger holds is
 * replaced on its own, without the policy (service.ts): the record proves the
 * approval was validated with a swap once, and this proves its spender has not
 * been taken off the list since. It reads the call and the configuration only.
 * The token is not looked at: a swap's token in need not be listed.
 */
export function approvalStillListed(call: ExpectedCall, trade: TradeConfig): boolean {
  const same = (a: Address, b: Address) => a.toLowerCase() === b.toLowerCase();
  for (const router of trade.routers) {
    if (router.template !== "universal-router-2.1.2" || !same(router.permit2, call.to)) continue;
    const spender = decodedArgument(PERMIT2_APPROVE, call.data, 1);
    if (spender !== undefined && same(spender, router.address)) return true;
  }
  const spender = decodedArgument(ERC20_APPROVE, call.data, 0);
  if (spender === undefined) return false;
  return trade.routers.some((router) => same(router.template === "aerodrome-router" ? router.address : router.permit2, spender));
}

/** One address argument of a call to the abi's one function; undefined when the calldata is not that call. */
function decodedArgument(abi: typeof ERC20_APPROVE | typeof PERMIT2_APPROVE, data: Hex, index: number): Address | undefined {
  try {
    return (decodeFunctionData({ abi, data }).args as readonly unknown[])[index] as Address;
  } catch {
    return undefined;
  }
}

function erc20Approve(spender: Address, amount: bigint): Hex {
  return encodeFunctionData({ abi: ERC20_APPROVE, functionName: "approve", args: [spender, amount] });
}
