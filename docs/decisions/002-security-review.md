# ADR-002: Security review of the custody design: what changed and why

**Status:** accepted as the design (owner, 2026-11-25), after a review that
ran from 2026-11-14 to 2026-11-25 against ADR-001 and
portfolio-tools ADR-014 as they stood in multisig-ops PR 2 and
portfolio-tools PR 100. Nothing is built. ADR-001 is edited in place to
read as the current design; this record holds the reasons. Where a detail
below is marked *reviewer's starting value, to confirm*, the reviewer chose
it and the owner has not confirmed it explicitly.

Vocabulary used here and in the amended ADR-001: the **reference pool** is
what ADR-001 called the backstop pool; the **floor** is what the reference
pool would pay right now for this size; the **band** is how far from the
reference price a result may be; the **short average** is the reference
pool's time-weighted price over the averaging period.

## Context

The owner asked for a review against four cases: a remote attacker crafting
blockchain messages; a wrench attacker coercing the home key, the app key
and the infrastructure credentials; a remote attacker with access to the
app; and a trojan on the owner's computer.

The finding: **the one-key bound of story 10 did not hold as written.**
Story 10 said a holder of the home key takes "the degen allowance once per
cooldown window, by a plain withdrawal, and nothing else". The review found
paths by which one trader-role key, the home key or the app key, took most
of the book, most of them within the hour and several with no delay at all:

- **The band was a skim on every swap, and nothing capped the swaps.**
  Whoever picks the route sets the minimum to zero and routes through a
  contract of their own, which returns exactly the band's minimum and keeps
  the rest. Sales into the reserve set were uncapped and reserve buys
  counted for nothing, so the loop repeated.
- **Removing a token stripped its backstop**, turning 30% into 100%.
- **Re-pointing voided a backstop in one hour with the home key alone**: a
  pool of the thief's own, funded at the fair price, activated, then
  thinned and dragged for the price of dust. `withdrawAllowance` valued
  tokens through the same price.
- **Pinning the recipient did not make a bridge safe**: on Across the
  depositor chooses the output amount.
- **The Hyperliquid deposit allowance could be bypassed** through the
  generic bridge and `depositFor`, and a Roles entry for one CoreWriter
  action matched every other action.
- **Kraken was an uncapped exit under coercion**, since its settings lock
  does not stop trading.
- **A reference pool was not proved genuine**, and **"any token" included
  position NFTs**.
- On the key side: **the veto took more keys than the attack**, the vault
  key alone could make whitelisting instant, there was **no off switch if
  an attacker left with the Ledger and the cloud account**, and **setup
  verification ran in the app that built the transaction**.

Nothing was built, so each fix is a change to the specification. The
decisions below are numbered D1 to D25; ADR-001's amended passages cite
them. The value at risk that remains is the table in
[`docs/stories.md`](../stories.md) ("Value at risk"); the conditions under
which a genuine trade is refused are in portfolio-tools'
`docs/execution-stories.md`.

## Decisions

### D1. Swap floor with in-guard fallback

- Before calling the router the guard simulates what the token's reference
  pool would pay for this size, taking the best quote across the token's
  deep references. That is the **floor**.
- It then runs the caller's route. If the route returned less than the
  floor, less a small tolerance that is a registry parameter, the guard
  undoes the route and swaps through the reference pool itself, in the same
  transaction.
- The caller's own minimum and the band (D3) still apply to whatever is
  kept.
- **Why.** Whoever picks the route, which is any trader-role key at the
  moment it sends the swap, could set the minimum to zero and route through
  their own contract. 1inch, KyberSwap and Odos take an arbitrary executor,
  and the Universal Router reaches any v4 pool with any hook, so the skim
  needed no capital, no price move and no delay. The 2026-11-16 ParaSwap
  `executor` drain recorded in ADR-001 is the same class.
- **Replaces** the reading that an outcome check against the band alone
  bounds a stolen key.
- **Not taken.** Restricting execution to whitelisted pools, or filtering
  routes in the guard: it loses routing and does not stop a push of the
  listed pool. Reverting and leaving the re-route to the engine: a second
  transaction at a time-critical moment (owner).
- **Cost.** Each pool kind's adapter needs a quote and a swap path (a
  simulated swap for v3-style pools), which is more audited code and more
  gas. To prove on a fork per pool kind.
- **Residual.** A thief can still push the reference pool itself around the
  trade (D3).

### D2. Direct-sender rule

- A swap or a range open is accepted only if the transaction was sent
  directly by a listed role key and that key's address has no code on it
  (`tx.origin` is a listed key and has empty code).
- **Why.** It makes the swap the whole transaction, so no flash loan fits
  around it. A thief who wants to push the reference pool needs capital of
  their own, in separate transactions.
- **Scope.** Swaps and range opens only. Pausing, closing ranges, the
  allowance withdrawal and every two-key or three-key path do not depend on
  it, so a key with code never locks funds.
- A key's code is always removable: the key signs a new authorization
  pointing at the zero address (EIP-7702). The app checks every key for
  code at Safe creation and on connect, with a "remove delegation" action,
  and the verifier page (D21) checks it too.
- **Rules out, by design:** gas sponsorship through a relayer and
  smart-account role members.
- **Replaces** the reviewer's earlier idea of a signer-side rule; this one
  holds if the cloud key is compromised.

### D3. Bands by depth, one-sided, against a short average

- Bands are **one-sided**: a band is a floor on what a sale returns and a
  ceiling on what a buy pays. Selling above the reference or buying below
  it is never refused.
- **Sale band:** 10% for a deep reference pool, 30% for a thin one. **Buy
  band:** half the sale band (reviewer's starting value, to confirm). The
  registry picks the tier from the depth it measures at whitelisting; the
  threshold between tiers is a registry parameter.
- Tightening a band takes one key, at once; widening takes two keys and the
  delay.
- **Averaging period:** deep pools 20 seconds on Base and 60 on Ethereum;
  thin pools 10 and 30. Robinhood Chain uses Base's values until it is
  measured (reviewer's starting value, to confirm). A v3-style pool's
  history ticks once per second and Robinhood Chain's blocks are about 0.1
  seconds, so periods are in seconds, not blocks.
- **Why an average at all.** A time-weighted average cannot be moved inside
  one block, so a bundle that pushes and restores the pool leaves no trace
  in it. To move it a thief must hold the pool off-market across blocks,
  against arbitrage.
- **Why short.** The measurements below show that length costs nothing at a
  10% band for a deep pool, and that gaps close in seconds on Base. On a
  thin pool a long period buys little and costs waits.
- **Replaces** "sales get a wide band, 30% by default, over a short window
  (minutes)" and the loose buy-side defaults.
- **Residual.** Up to the band on each non-stable holding, once, to a thief
  with capital on the pool's scale and same-block ordering.
- **Cost to the owner.** A sale waits when the price is more than the band
  under the short average, for at most the averaging period. One trade's
  own price impact is capped at the band, so a larger dump is split.
- The final values are confirmed by a measurement in the quant-research
  repository (owner, 2026-11-25); the values above are the starting
  defaults.

### D4. Price feed where a trusted one exists

- Only feeds the oracle network itself updates on chain are used
  (Chainlink's standard data feeds). A feed that needs the caller to attach
  a signed price is not: Pyth's on-chain ETH price on Base was 2.9 days old
  when read on 2026-11-25, so a thief would simply leave the price off.
- **Feed check, one-sided, 3%.** While the feed is trusted, a sale is
  refused if the pool's current price is more than 3% below the feed, and a
  buy if it is more than 3% above. The band is then measured against the
  feed instead of the short average.
- The feed is trusted only while it is fresh and agrees with the reference
  pool's own short average within the **agreement margin** (3%, reviewer's
  starting value, to confirm). This one test is two-sided, because a feed
  reading far too low would otherwise loosen the sale check. Otherwise the
  swap falls back at once to the short-average rule (D3), so a stale or
  paused feed never blocks a trade.
- Trusted networks are a per-chain registry list, Chainlink by default;
  changing the list takes two keys. Assigning a feed to a token takes one
  key plus the whitelisting delay.
- **Why.** It cuts the thief's pass from the depth band to the feed
  tolerance in normal conditions.
- **Why the fallback is essential.** On 2025-10-10 the Ethereum pools sat 5
  to 10% under the feed for about 20 minutes. A feed does not remove the
  band for majors: trades execute at the pool's price.
- **Replaces** "external feeds ... on-chain they are at most a sanity check
  on a stock token's hop"; the rule that a stale feed must never halt a
  pool stands, through the fallback.
- **Robinhood Chain.** Robinhood's docs name Chainlink as the chain's
  oracle, with a feed per stock token on a 24/5 basis and a
  sequencer-uptime feed. This was read from search summaries only; the
  pages were unreachable from the review session. Nights, weekends and
  corporate-action pauses fall back automatically.

### D5. Loss lock and measured book

- Per chain, the registry sums each swap's shortfall against the reference
  (value given minus value received, both at reference prices, when
  positive) over a rolling 3-day window (window length: reviewer's starting
  value, to confirm). Buys above the reference count as well as sales below
  it. Fees and price impact count. There is no credit for good trades,
  since credit could be farmed from the average's lag.
- When the window's total passes the owner's percentage of the chain's
  **measured book**, only moves toward safety are allowed until the window
  rolls: anything into a stablecoin, a token into ETH.
  Stablecoin-to-stablecoin swaps and buy-side range opens shut too
  (reviewer's starting value, to confirm). Sales stay possible within the
  band. A trip emits an event and raises an alert.
- The percentage is per chain and adjustable in the app: lowering takes one
  key, raising takes two keys and the delay. A small dollar minimum keeps a
  tiny book from locking on dust.
- **Measured book:** a stored total per chain. It goes down by itself on
  every outflow through the guard (a bridge out, a Hyperliquid or Kraken
  deposit, an allowance withdrawal). It goes up only on a refresh, which
  recounts the Safe's stablecoins, ETH and whitelisted tokens at their
  reference or feed prices. Anyone can refresh, and a swap refreshes it
  first when it is more than a day old (owner: one transaction, not two, at
  a critical moment). It leaves out never-whitelisted tokens, tokens in
  their new-token period, weak-reference tokens (reviewer's starting value,
  to confirm) and everything off the chain, so it errs low.
- **Why** (the owner's idea). Every lap of a skim needs a buy, so shutting
  buys once losses show stops repetition, while honest trading has no buy
  limit until it is losing money.
- **Replaces** the whitelisted-path notional, which the owner found too
  restrictive for turning the book over in fast markets. Buys of the
  reserve set stay free of any fixed limit.
- **Not taken.** A hard loss counter that refuses all trades (it would hold
  back a crash exit); the "moving away counts" rule with a fixed buy limit;
  a portfolio-wide percentage through cross-chain messaging (it would not
  be the full portfolio anyway, needs a shared loss count, and adds a
  bridge-like dependency to a safety limit; kept as a roadmap idea).
- **Residual.** One lap per window (buy fairly, then sell with a push)
  until the lock trips.

### D6. New-token buy limit and weak-reference buy limit

- **New-token buy limit.** Buys of a token are capped per window for its
  first days after whitelisting. The amount and the number of days are
  configurable; the owner will set the amount high.
  *Why:* without any fixed limit, a coerced whitelisting of the thief's own
  coin, bought at the price their own pool reports so that no loss shows,
  would take everything after one unvetoed delay, which would make the
  second key pointless.
- **Weak-reference buy limit.** One per-window buy limit per chain covers
  every token whose reference is weak (D9: a v4 pool with no history, or a
  pool that is shallow). It **replaces** the rule that refused a buy
  outright when the reference pool was under its floor, so a dip in a small
  token stays buyable.
- For both, lowering takes one key and raising takes two keys and the
  delay.

### D7. References

- A token can have up to three references (reviewer's starting value, to
  confirm). **Re-pointing adds a reference; it never replaces one.** Adding
  takes the home key and the one-hour registry timer, with the on-chain
  checks at activation. Removing a reference takes two keys.
- Depth is measured averaged over the same period as the price (a v3-style
  pool records time-weighted liquidity in the same oracle), not at the
  instant, since instant depth can be added for one transaction.
- Checks use the strictest of the deep references. When no reference is
  deep, a sale is still checked against the deepest one at the wide band: a
  whitelisted token is never sold on the caller's minimum alone. (The
  owner's point; it also closes dumping part of a position to push a thin
  pool under its floor and selling the rest unchecked.)
- Removing a token stops buys only. Its references stay for sales; deleting
  them takes two keys.
- Counters value the token given up, not the one received.
- **Why.** As written, removal stripped the backstop, and a one-hour
  re-point to the thief's own pool, later thinned and dragged, voided it
  for the price of dust.
- **Not taken.** A longer re-point delay: the one-hour home-key path stays,
  since an added reference can only tighten.

### D8. Factory list; routers by one key plus the delay

- A reference pool must come from a listed factory, checked on chain (the
  factory vouches for the pool). Known factories are set at creation.
  Additions take one key plus the whitelisting delay and can be queued with
  the token whitelisting right behind them.
  *Why:* a contract that only imitates a pool's read functions cannot be
  traded against, so arbitrage does not discipline it. The gain is that a
  compromised app can no longer slip a fake reference into a normal-looking
  whitelisting; it needs a rare, visible, vetoable extra entry.
- Routers are added by one key plus the whitelisting delay (was two keys),
  on two conditions in the guard: **exact approvals per call**, so the Safe
  never holds a standing approval to the guard while it calls out, and a
  **hard-coded refusal** to call the registry, the approver, Permit2 or a
  position manager.
  *Why the conditions:* the floor bounds what a route returns, but a fake
  "router" that is really a token contract would be called with the guard's
  own privileges.
- Bridges stay a two-key list.

### D9. Weak references: Uniswap v4 pools

- A v4 pool keeps no price history, so it has no average. It can be a
  **live-quote-only reference**: the guard simulates the real swap through
  the pool, hook included, so whatever the hook does is in the quote and no
  hook list is needed.
- **What is lost.** No band, so a push is not capped, and the loss lock
  cannot see it.
- **What compensates.** Buys fall under the weak-reference buy limit (D6).
  Pushing the price down before a sale takes token inventory on the pool's
  scale (on a pool of $1M each side, halving the price takes about $414k of
  the token and a 90% cut about $2.16M), so sales carry no limit.
- **Not taken: a hook whitelist.** Uniswap's public hook registry lists
  1,326 hooks on Robinhood Chain, more than on any other chain; 77% can
  change swap amounts and 5 carry an audit link.
- Stock tokens get the full check during market hours: the feed plus the v4
  quote.
- Range orders on a hooked pool still need two keys per pool.
- **Later.** An average for v4 needs a block-by-block sampler (the keepers
  idea on the roadmap); an enclave-run oracle of our own is recorded there
  as the off-chain alternative.

### D10. Never-whitelisted tokens

- A token bought under the degen allowance gets its first-buy pool as a
  **sale-only reference** at the wide band (live-quote only where that pool
  has no history). A token that never had a first-buy pool, an airdrop for
  instance, is sold on the caller's minimum alone.
- This settles the stale Verify line about "a sale routed to another pool
  reverts": the route stays free, and the first-buy pool is only the
  yardstick.

### D11. Position NFTs and caller rules

- The guard refuses a registry-known position manager as a token argument,
  and requires that a pull changes its balance by exactly the amount. The
  approver has separate typed functions for a token approval and a position
  approval. *Why:* ERC-721 shares the `approve` and `transferFrom`
  selectors with ERC-20.
- The registry accepts debits only from the guard; the guard acts only for
  its Safe, fixed at deployment; the registry's role-callable functions
  accept only the Safe.

### D12. Allowance withdrawal

- `withdrawAllowance` accepts only tokens on a two-key stablecoin list per
  chain (USDC; USDG on Robinhood Chain), counted at face value so that no
  price is involved. ETH is allowed where WETH's references are two-key
  only.
- **Why.** Valuing any token through a price the home key can re-point let
  a dragged price empty the Safe without touching the bucket.

### D13. Bridges

- The guard builds every bridge call. Per bridge: the recipient is the
  Safe; the output token comes from a two-key token-and-chain mapping; the
  destination chain is on a two-key list; the output is at least the input
  less a capped fee; depositor, refund and cancel authority are the Safe;
  no exclusive relayer; an empty message.
- A per-window **bridge-fee budget** per chain, wide by default (the owner
  never wants to meet it outside an attack) and configurable: lowering
  takes one key, raising takes two keys and the delay.
- **Why.** Pinning the recipient is not enough. Across lets the depositor
  choose the output amount and repays the relayer the input; deBridge has
  the same shape plus an uncapped affiliate fee and a cancel authority. And
  a thief could bridge back and forth, filling the transfers themselves and
  keeping the fee each time.
- **Replaces** "no price check and no cap" for a same-token bridge.

### D14. Kraken

- `sendToExchange` falls under a per-window **Kraken allowance** with the
  Hyperliquid allowance's bookkeeping and controls. The pause sets it to
  zero with the others (reviewer's starting value, to confirm).
- **Why.** Kraken's settings lock blocks settings changes, not trading, so
  a balance there can be traded away under coercion. There is no Master Key
  on the account (owner), so the lock cannot be removed at once.
- **Replaces** "no cap, since the destination is the owner's".

### D15. Hyperliquid

- `depositFor` on HyperEVM leaves the role. Deposits go only through the
  guard's `depositToHyperliquid`, which the allowance counts. If that route
  fails on testnet, the fallback comes back with a cap. *Why:* USDC could
  reach the HyperEVM Safe through the uncapped generic bridge and then
  enter HyperCore uncounted.
- Every allowed CoreWriter payload carries an explicit check of its version
  byte and action id. *Why:* Roles 2.1 does not check the selector of
  nested calldata and accepts trailing data, so an entry for "move between
  perp and spot" with free fields also matched "send to any address".
  Must-fail cases: spot send, vault transfer, add API wallet, approve
  builder fee, send asset to another destination, trailing data.
- The role keeps the two transfers back to the Safe and the cancels. It has
  no order action; agent approval stays two keys through the delay. The app
  trades as an API wallet under the signer's policy, which gains a
  per-window loss counter.
- The pause does not reach Hyperliquid: an agent keeps trading. The stories
  say so, and the app's stop-everything also cancels open orders and sends
  free collateral back to the Safe.
- Roadmap idea, at the back of the list: trading through CoreWriter under
  an on-chain list of liquid perps, so that the chain enforces the market
  list.

### D16. One-key veto

- A **veto role** lets the vault key or the third key, alone and at once,
  skip queued entries on both Delays. The home key may also drop entries on
  the whitelisting queue, since that only narrows.
- A skip drops everything up to and including the chosen entry; there is no
  editing in place.
- Both Delays get an expiration, so an entry that fails at execution cannot
  block the queue for good.
- **Why.** Queueing took two keys and skipping three, and the queue is
  strictly first-in-first-out, so an attacker who coerced two signatures
  and left with the Ledger could not be stopped. The home key gets no veto
  on the main queue: a thief holding it could veto the very entry that
  removes them.

### D17. The whitelisting Delay is owned by the funded Safe

- The vault key keeps only the skip, through the veto role. *Why:* in
  Zodiac's Delay the owner can set the cooldown to zero, which also applies
  to entries already queued, so home plus vault could whitelist instantly.
- The Delay queues any call, so the registry enforces that this queue
  reaches only additions.

### D18. Pause role

- The vault key and the third key may set the pause, per chain. *Why:* if
  an attacker leaves with the Ledger and the cloud account, both
  trader-role members are theirs and the owner had no immediate off switch.

### D19. Bootstrap contract

- The Safe's creation call installs the main Delay, whose queuing module is
  the 2-of-3 Safe, through a small **bootstrap contract**. A new chain then
  needs: a permissionless deployment at the same address; one two-key batch
  for Roles, the approver, the policy and the pins; three days; then
  verification and funding. The third key stays for emergencies only (veto,
  break-glass, replacing a lost key), which fits the owner's plan to keep
  it in another city.
- It must be decided before the first Safe exists, because the creation
  data fixes the address on every chain. The bootstrap is custom code in
  the audit, and the construction is to prove on a fork.
- **Residuals.** The address is tied to the original three owners and the
  creation-time contracts forever: two compromised originals could seize
  the address on a chain not yet set up, and the bridge chain list (D13)
  keeps funds off such chains. Only chains where every address in the
  creation data holds the expected code qualify.

### D20. Seed backups

- Each key has a seed backup kept away from home and away from its own key.
  A backup that shares a place with another key makes that place worth two
  keys, so the runbook chooses the places with that in mind; a separate
  deposit box, or a split backup, avoids it (this caveat is the reviewer's
  addition, to confirm).
- **Why.** The veto only holds the line. Evicting an attacker who took
  devices needs the owner to rebuild the keys.

### D21. Verifier page

- A standalone read-only page, hosted apart from the app, run once per Safe
  and per chain added. The user enters the Safe address and their own
  values, and it reports pass or fail on:
  - owners and thresholds;
  - the exact module list;
  - that each module proxy points at the canonical Roles and Delay;
  - the Safe's singleton and fallback handler, and the absence of guards;
  - the code hashes of the guard, registry, approver and bootstrap;
  - each Delay's owner, cooldown, expiration and modules;
  - role members, and that the test key is not a member on a mainnet Safe;
  - the registry's lists, pins and limits;
  - every input the plan's hash does not cover: the owner addresses, the
    app key's address, the Kraken address, the limits;
  - that no key has code;
  - that every address in the creation data holds the expected code on
    that chain.
- It shows the expected setup transaction hash to compare on the Ledger.
- **Why.** Creation is the one moment with no on-chain limit, and the
  read-back ran in the same app that built the transaction, which is the
  Bybit failure. "Our unverified contracts hold no privilege over the
  funds" is corrected: the approver is a Safe module, which has full
  privilege.
- **Not taken.** Per-trade verification: the on-chain limits are the
  control there.

### D22. The app's key, the signer and gas

- The live key and the slim signer live in their own cloud project, which
  the dev deployer cannot touch. The same signer code runs as a test
  instance in dev with a **test key** that is a role member only on testnet
  and fork Safes. Hermetic and fork tests use a fake signer with an anvil
  key.
- The signer signs, for the app key, only transactions to the Roles
  modifier and the Delays. It keeps never-send-twice, the refusal of
  `withdrawAllowance`, and the Hyperliquid order policy with its loss
  counter.
- **Gas.** The app key may draw the weekly gas allowance itself (owner,
  2026-11-25, reversing 2026-11-13, for a public release). A compromised
  app takes a week's gas per chain, which it can only burn as fees while
  the signer is intact.
- Agents may arm, sign and submit on testnets and private forks with the
  test key, never on a mainnet.
- **Accepted and recorded.** Anything that can deploy to dev (a
  prompt-injected session, a bad dependency, a trojan with the owner's
  GitHub login) can drive the app key within its on-chain limits, and a
  branch deployed to dev may run live orders. The facts behind it: any
  workflow on any branch of portfolio-tools can assume the dev deployer,
  which holds project IAM admin and KMS admin, and sessions act as the
  owner's GitHub account.
- **Roadmap, last.** A custody slice that signs only orders the owner
  approved with a passkey; a blocking review session before deploys,
  enforced on the cloud side.

### D23. Monitoring

- Independent alerts on app-key executions, balance drops, loss-lock trips
  and the pause, on top of the veto-window events. A second recipient is
  optional. The independent channel is a go-live condition per chain.

### D24. Range orders

- The "within a few tick spacings" rule is dropped where the reference has
  history. What protects is that the range sits on the correct side of both
  the pool's price and the reference. Why the rule existed is the
  reviewer's reading: it dates from when the check relied on the pool's
  price alone. On a weak-reference token only the pool's price is
  available, so the rule stays there for now. Open with the owner: it
  seems to protect nothing there either, since a pushed pool defeats the
  side check at any distance, and most Robinhood Chain tokens are
  weak-reference ones.

### D25. Documentation

- The value-at-risk table goes into the custody stories here
  ([`docs/stories.md`](../stories.md)); the refused-trades table goes into
  the execution stories in portfolio-tools. Both are kept current with the
  design.

### D26. A trading wallet held by the signer (owner, 2026-11-25 and 2026-11-26, after the review)

- The owner wants a wallet whose key the signer holds (portfolio-tools'
  `kms-eoa` account), built right after paper mode: send it a token, sell
  the token by a TWAP, sweep the proceeds, repeat. Its first use is selling
  illiquid positions before the multisig is ready. Later it is the owner's
  path for "degen" activity from a plain wallet, buying included.
- Nothing on chain bounds such a wallet, so the signer's policy is the
  only line. For the wallet's key the signer signs only:
  - an approval for the exact amount of one swap, to a listed router;
  - a swap through a listed router that it can read, with the wallet as the
    recipient. Where the token bought or sold is on the signer's list with
    its pool, the minimum output must be at least the signer's own quote
    from that pool, less a tolerance (set per token). Where it is not, a
    buy counts against a per-window budget for unlisted tokens, valued by
    what is spent, and a sale passes on the app's minimum (the budget and
    this split are the reviewer's proposal, to confirm);
  - a transfer to an address on the wallet's destination list (agreed by
    the owner, 2026-11-26).
- The lists, the tolerance and the budget live in the signer's own
  configuration, which the owner deploys. The app cannot change them.
- **Not sell-only** (owner, 2026-11-26): the reviewer first proposed a
  wallet that could only sell into a stablecoin or ETH. The owner dropped
  that, to keep the app's order types available for buying from this
  wallet.
- What that changes: a buy of a worthless coin is as good as a transfer
  out, so the destination list alone no longer bounds a compromised app.
  The budget for unlisted tokens is what bounds it then, as the degen
  allowance does on the Safe. Listing a token with its pool gives its
  trades the price check and takes them out of the budget.
- The key is a separate KMS key in the signer's own cloud project, so that
  project and the live signer exist from this phase, not from go-live.
- Residual, per window: the unlisted-token budget; unlisted holdings sold
  for too little; on listed tokens, trades up to the tolerance from the
  signer's quote. Where a listed pool keeps no price history (Uniswap v4,
  Uniswap v2) that quote is the pool's live price, so someone holding the
  token on the pool's scale could push it first. Everything in the wallet,
  if the signer's own project is compromised. The owner bounds all of it
  by what the wallet is funded with.
- To decide at build: the signer reads each listed router's calldata by
  strict templates (reviewer's recommendation, no custom contract), or
  swaps go through a small outcome-checking helper contract.
- Facts checked (2026-11-25, Uniswap's deployments page): Uniswap v4's
  PoolManager, Quoter and Universal Router are deployed on Robinhood Chain
  and on Base; no Robinhood Chain testnet is listed, so that chain is
  tested on a private fork.

## Measurements

Reviewer, 2026-11-25. One event, so these set starting values, not final
ones.

Ethereum and Base on 2025-10-10, 19:30 to 22:30 UTC, at every block:
Chainlink's ETH/USD feed against the Uniswap v3 USDC/WETH 0.05% pool,
cross-checked against two other Ethereum pools at five moments.

Gap between pool and feed:

| Chain, phase | Median | 99th percentile | Blocks more than 3% apart |
|---|---|---|---|
| Ethereum, calm hour before | 0.14% | 0.81% | 0% |
| Ethereum, crash hour (20:45 to 21:45) | 1.1% | 10.3% | 42% |
| Base, calm hour before | 0.09% | 0.42% | 0% |
| Base, crash hour | 0.31% | 2.0% | 0.1% |

- The Ethereum pools stayed 5 to 10% under the feed for about 20 minutes.
  Base tracked it: the worst gaps were 2.7% below and 3.0% above, each for
  seconds.
- Sales that would have been refused in the crash hour at a 10% band: none,
  for any averaging period from seconds to five minutes, on either chain.
  At 5%: none at 60 seconds.
- Worst gap of the pool under its own average: on Base 3.1% over 12 seconds
  and 3.9% over 60; on Ethereum 7.3% against the previous block and 4.5%
  over 60 seconds.
- A gap of over 0.5% against the feed closed in about 4 seconds on Base in
  calm conditions (a median of 34 seconds in the crash), and in about 36
  seconds on Ethereum in calm conditions.
- The one-sided feed check at 3%, in the crash hour, would have stopped a
  buy in 0.1% of Base blocks and 0.0% of Ethereum blocks.
- Robinhood Chain's block time is about 0.1 seconds. Uniswap's hook
  registry lists 1,326 hooks there.
- Pyth's on-chain ETH price on Base was 2.9 days old when read.
- Decompiling an unverified contract took one command and under a second:
  closed source hides names, not policy. Source verification goes back on
  the roadmap, for go-live.

## Considered and not taken

- **An auction or intent order type.** It costs seconds to a minute on
  every trade and needs independent fillers, which cannot be counted on for
  Robinhood Chain's long tail.
- **A keeper-woken on-chain seller.** Whoever triggers it chooses the
  block, so the same push applies, and an open trigger lets a stranger do
  it.
- **Whitelisted pools only, or route filtering in the guard** (D1).
- **A hard loss counter; the fixed buy limit; a longer re-point delay**
  (D5, D7).
- **A hook whitelist; feeds with attached prices; an oracle of our own,
  for now** (D9, D4).
- **A signer check that an order was armed, in this design round.** A
  compromised app could arm one, and a trojan could trick one touch. It is
  kept as the last roadmap item, where it lets session-deployed code sit in
  front of the live key.
- **Deploys restricted to `main`; a second environment for live trading.**
  Too much friction for the owner at this pace.
- **A portfolio-wide percentage through cross-chain messaging** (D5).
- **A second recipient for alerts as a requirement.** It is optional.

## Accepted residuals

- The rows of the value-at-risk table in [`docs/stories.md`](../stories.md).
- The two dev-deploy risks recorded in D22.
- A pause that does not reach Hyperliquid.
- A paused Safe cannot sell for the delay.
- A thin token's reference is cheap to push.

## To verify on a fork or testnet

- The quote and fallback mechanics per pool kind.
- Time-weighted depth for the Aerodrome v2-style and Algebra adapters.
  Aerodrome's v2-style oracle samples every 30 minutes, so it may not give
  a short average; such a token would keep a wide band.
- The bootstrap construction.
- CoreWriter asset ids and the action check; whether a Ledger will sign an
  arbitrary delegation.
- The Chainlink feed addresses, update rules and sequencer feed on
  Robinhood Chain.
- The measurement in quant-research that confirms the bands and averaging
  periods, Robinhood Chain included.
