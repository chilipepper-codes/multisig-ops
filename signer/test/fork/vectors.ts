// The swaps each template is proved with on a fork (ADR-003 section 7): real
// transactions of the deployed routers, each run again from the anvil test
// wallet at the block before it was mined. Their calldata is in
// test/fixtures/router-vectors.json.gz (with every other surveyed
// transaction); the state each runs on is test/fork/states/<name>.json.gz.
//
// The routers (where each address was read):
//   Universal Router 2.1.2, Robinhood Chain  0x204FAca1764B154221e35c0d20aBb3c525710498
//   Universal Router 2.1.2, Base             0xd6145b2D3F379919E8CdEda7B97e37c4b2Ca9c40
//     Uniswap's deployments.json (generated 2026-11-09 from
//     Uniswap/contracts@3b87296), sourceRef universal-router@802fe4c;
//   Permit2, both chains                     0x000000000022D473030F116dDEE9F6B43aC78BA3
//     the same file; its approve(token, spender, amount, expiration) is run on
//     the fork by every ERC-20 vector here;
//   Aerodrome's router, Base                 0xcF77a3Ba9A5CA399B7c97c74d54e5b1Beb874E43
//   its default pool factory                 0x420DD381b31aEf6683db6B902084cB0FFECe40Da
//     aerodrome-finance/contracts' README; the factory is read from the
//     router (defaultFactory()) on the fork by every Aerodrome vector here;
//   Uniswap's V4Quoter                       Robinhood 0x8Dc178eFB8111BB0973Dd9d722ebeFF267c98F94,
//                                            Base 0xE1A6C5803e3c44368b171BD680c7D32dfc92CA47
//     deployments.json; called on the fork for the v4 vectors' quotes.

import { getAddress, type Address, type Hex } from "viem";
import type { RouterConfig } from "../../src/trade-config.js";

export const BASE = 8453;
export const ROBINHOOD = 4663;

export const PERMIT2: Address = getAddress("0x000000000022D473030F116dDEE9F6B43aC78BA3");
export const AERODROME_FACTORY: Address = getAddress("0x420DD381b31aEf6683db6B902084cB0FFECe40Da");

export const ROUTERS: Readonly<Record<string, RouterConfig>> = {
  "4663:0x204FAca1764B154221e35c0d20aBb3c525710498": {
    template: "universal-router-2.1.2",
    address: getAddress("0x204FAca1764B154221e35c0d20aBb3c525710498"),
    permit2: PERMIT2,
  },
  "8453:0xd6145b2D3F379919E8CdEda7B97e37c4b2Ca9c40": {
    template: "universal-router-2.1.2",
    address: getAddress("0xd6145b2D3F379919E8CdEda7B97e37c4b2Ca9c40"),
    permit2: PERMIT2,
  },
  "8453:0xcF77a3Ba9A5CA399B7c97c74d54e5b1Beb874E43": {
    template: "aerodrome-router",
    address: getAddress("0xcF77a3Ba9A5CA399B7c97c74d54e5b1Beb874E43"),
    poolFactory: AERODROME_FACTORY,
  },
};

export function routerOf(chainId: number, to: Address): RouterConfig | undefined {
  return ROUTERS[`${chainId}:${getAddress(to)}`];
}

export const V4_QUOTERS: Readonly<Record<number, Address>> = {
  [ROBINHOOD]: getAddress("0x8Dc178eFB8111BB0973Dd9d722ebeFF267c98F94"),
  [BASE]: getAddress("0xE1A6C5803e3c44368b171BD680c7D32dfc92CA47"),
};

/** Uniswap v2's factory on Base (deployments.json), for a v2 vector's pair. */
export const UNISWAP_V2_FACTORY: Address = getAddress("0x8909Dc15e40173Ff4699343b6eB8132c65e18eC6");

export interface ForkVector {
  readonly name: string;
  readonly chainId: number;
  readonly hash: Hex;
  /** What it exercises. */
  readonly shape: string;
}

export const FORK_VECTORS: readonly ForkVector[] = [
  { name: "robinhood-v4-erc20-in", chainId: ROBINHOOD, hash: "0x7919efaae3dd3c2b61aa3108dc665e3cf72681ebc29c2628fca6e473271b10dd", shape: "V4_SWAP [06 0c 0f], an ERC-20 in through Permit2" },
  { name: "robinhood-v4-native-in", chainId: ROBINHOOD, hash: "0x9acddf6304676e05d8e9ae78bce9868940edaabb0b835438c1d4ba5f751460f2", shape: "V4_SWAP [06 0c 0f], ether in" },
  { name: "robinhood-v4-native-in-sweep", chainId: ROBINHOOD, hash: "0xfc2170dd886f7def2ce04e3b12d8e7ab482cec07e5e6ecaed3ec2b511d840307", shape: "V4_SWAP [06 0c 0f] then SWEEP, ether in" },
  { name: "robinhood-v4-hooked", chainId: ROBINHOOD, hash: "0x8ee20b92f9e9ff258d68e24ab956a32e8e0b5654d7b126f8f40b51a6feefd1cc", shape: "V4_SWAP [06 0c 0f] on a hooked pool, then SWEEP to MSG_SENDER, ether in" },
  { name: "base-v2", chainId: BASE, hash: "0xfe1d92bb90617c6b7cf19406a31dd63c3dae669ea71e700cf25f9081010d5e1f", shape: "V2_SWAP_EXACT_IN" },
  { name: "base-v3", chainId: BASE, hash: "0x67932107979298c39702ac2cf1ae0c6830d0a24b3780830c6830ed5588494659", shape: "V3_SWAP_EXACT_IN to the wallet" },
  { name: "base-v3-msg-sender", chainId: BASE, hash: "0xc4964a68f22c2c3d29a0e6c4ec8233b0b230a3c83d1329c163dc948ecc179130", shape: "V3_SWAP_EXACT_IN to MSG_SENDER" },
  { name: "base-v3-sweep", chainId: BASE, hash: "0x078af301ba2715581fb304f2df2f1ab126ab52830e4bd1e711ba71f58d55622c", shape: "V3_SWAP_EXACT_IN then SWEEP to the wallet" },
  { name: "base-v4-erc20-in", chainId: BASE, hash: "0x2b1b1fe689ad490ab9a4666a42e2b0dbd977502c4779527e5b8da67db39370c7", shape: "V4_SWAP [06 0c 0f], an ERC-20 in" },
  { name: "base-aerodrome-1", chainId: BASE, hash: "0x59a242e5036a348f0c4511e5549e2fef0b73bfb530a5bb9aae758f3293e59aa4", shape: "swapExactTokensForTokens, one volatile route" },
  { name: "base-aerodrome-2", chainId: BASE, hash: "0xfbeb32b6420e2a100765c8896d41659dd1832e10da74f211e0d87e5e4bd5a7b7", shape: "swapExactTokensForTokens, one volatile route" },
];
