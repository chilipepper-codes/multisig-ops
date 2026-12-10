// Which policy an account kind is held to.

import type { AccountKind } from "../config.js";
import type { AccountPolicy } from "./policy.js";
import { tradingWalletPolicy } from "./trading-wallet.js";

export const POLICIES: Readonly<Record<AccountKind, AccountPolicy>> = {
  "trading-wallet": tradingWalletPolicy,
};
