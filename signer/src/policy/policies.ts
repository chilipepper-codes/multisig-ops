// Which policy an account kind is held to, and what each reads.

import type { ChainCaller } from "../chain/chain-caller.js";
import type { AccountKind } from "../config.js";
import type { AccountPolicy } from "./policy.js";
import { TradingWalletPolicy } from "./trading-wallet.js";

export interface PolicyParts {
  /** The quote's reads, through the signer's own node endpoint. */
  readonly chain: ChainCaller;
  readonly now: () => Date;
}

export function policies(parts: PolicyParts): Readonly<Record<AccountKind, AccountPolicy>> {
  return { "trading-wallet": new TradingWalletPolicy(parts.chain, parts.now) };
}
