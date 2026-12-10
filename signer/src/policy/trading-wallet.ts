// The trading wallet's policy, as far as this release goes: the ways out are
// recognised (ways-out.ts) and every trade is refused. The trade rules of
// ADR-003 section 6 (exact approvals to a listed router, the router templates,
// the listed-token quote, the budget for unlisted tokens) are the next slice.

import { refuse } from "../refusal.js";
import type { AccountPolicy } from "./policy.js";
import { recogniseWayOut } from "./ways-out.js";

export const tradingWalletPolicy: AccountPolicy = {
  recogniseWayOut,
  classifyTrades: () => Promise.resolve(refuse("trades-not-built")),
};
