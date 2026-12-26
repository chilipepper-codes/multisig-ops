// The template for Aerodrome's router on Base (ADR-003 section 7), at
// 0xcF77a3Ba9A5CA399B7c97c74d54e5b1Beb874E43, whose default pool factory is
// 0x420DD381b31aEf6683db6B902084cB0FFECe40Da (aerodrome-finance/contracts
// README's deployment table; defaultFactory() read from the router on the
// fork, test/fork/).
//
// Where each fact was read: the function and its Route struct from
// aerodrome-finance/contracts (main) contracts/Router.sol and
// interfaces/IRouter.sol, read 2026-12-10; checked against real transactions
// of the deployed router (test/fixtures/router-vectors.json) and executed on
// a fork of Base (test/fork/).
//
// What is signed: swapExactTokensForTokens(amountIn, amountOutMin, routes,
// to, deadline), with `to` the wallet, no native coin sent, one to three
// routes that follow on from each other (each route's `to` is the next one's
// `from`: the router does not check this itself, it sends each hop's output
// to the next route's pool), none through the zero address, every route
// naming the configured pool factory, and no token twice. The router
// transfers the amount in from the wallet to the first pool, swaps along the
// routes, and reverts if the amount it computed for the last route is below
// amountOutMin.
//
// Not read yet (left for later): the native-coin variants
// (swapExactETHForTokens, swapExactTokensForETH) and the fee-on-transfer
// variants. One residual is the router's, not the template's: it checks the
// minimum against the amount it computes, not against what the wallet
// receives, so a token that taxes its own transfers delivers less than the
// minimum (README, "Choices").

import { getAddress, toFunctionSelector, type Address } from "viem";
import { refuse, type Refusal } from "../refusal.js";
import { NATIVE, type RouterConfig } from "../trade-config.js";
import { decodeCanonical } from "./strict-abi.js";
import type { RouterCall, SwapReading } from "./swap-reading.js";

export const SWAP_SIGNATURE = "swapExactTokensForTokens(uint256,uint256,(address,address,bool,address)[],address,uint256)";
const SWAP_SELECTOR = toFunctionSelector(SWAP_SIGNATURE);

const MAX_ROUTES = 3;

const SWAP_PARAMETERS = [
  { type: "uint256", name: "amountIn" },
  { type: "uint256", name: "amountOutMin" },
  {
    type: "tuple[]",
    name: "routes",
    components: [
      { type: "address", name: "from" },
      { type: "address", name: "to" },
      { type: "bool", name: "stable" },
      { type: "address", name: "factory" },
    ],
  },
  { type: "address", name: "to" },
  { type: "uint256", name: "deadline" },
] as const;

export function readAerodromeRouter(
  call: RouterCall,
  wallet: Address,
  router: Extract<RouterConfig, { template: "aerodrome-router" }>,
): SwapReading | Refusal {
  if (call.data.slice(0, 10).toLowerCase() !== SWAP_SELECTOR) {
    return refuse("call-not-allowed", `Only ${SWAP_SIGNATURE} is read.`);
  }
  const decoded = decodeCanonical(SWAP_PARAMETERS, `0x${call.data.slice(10)}`);
  if (decoded === undefined) return refuse("calldata-not-canonical");
  const [amountIn, amountOutMin, routes, to, deadline] = decoded;

  if (getAddress(to) !== wallet) return refuse("recipient-not-wallet", `The swap pays ${to}.`);
  if (call.value !== 0n) return refuse("value-not-matching", "This swap spends no native coin.");
  if (amountIn === 0n) return refuse("swap-not-readable", "The amount in is zero.");
  if (routes.length < 1 || routes.length > MAX_ROUTES) return refuse("swap-not-readable", "One to three routes.");

  const tokens: Address[] = [getAddress((routes[0] as (typeof routes)[number]).from)];
  for (const [i, route] of routes.entries()) {
    if (getAddress(route.factory) !== router.poolFactory) {
      return refuse("swap-not-readable", `Route ${i} names pool factory ${route.factory}, not ${router.poolFactory}.`);
    }
    if (getAddress(route.from) !== tokens.at(-1)) {
      return refuse("swap-not-readable", `Route ${i} does not start where the previous one ended.`);
    }
    tokens.push(getAddress(route.to));
  }
  // No Aerodrome pool holds the zero address: such a swap can only revert, after the policy has read it as ether.
  if (tokens.includes(NATIVE)) return refuse("swap-not-readable", "The routes hold no native coin.");
  if (new Set(tokens).size !== tokens.length) return refuse("swap-not-readable", "A token appears twice on the routes.");

  return {
    tokenIn: tokens[0] as Address,
    amountIn,
    tokenOut: tokens.at(-1) as Address,
    minimumOut: amountOutMin,
    recipient: wallet,
    deadline,
  };
}
