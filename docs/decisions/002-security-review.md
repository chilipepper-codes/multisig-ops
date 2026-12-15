# ADR-002: Security review of the custody design: what changed and why

**Status:** accepted as the design (owner, 2026-11-25), after a review that
ran from 2026-11-14 to 2026-11-25 against ADR-001 and
portfolio-tools ADR-014 as they stood in multisig-ops PR 2 and
portfolio-tools PR 100. Nothing is built. ADR-001 is edited in place to
read as the current design; this record holds the reasons. On 2026-11-26
and 2026-11-27 the owner read the details the reviewer had chosen without
an explicit answer, and accepted or changed each one; each says where it
stands. None is left open.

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
decisions below are numbered D1 to D29; ADR-001's amended passages cite
them. D26 was added after the review. D27 to D29 are of 2026-12-15, when
every control was weighed for what it costs the owner against what it
protects. The value at risk that remains is the table in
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
  band:** half the sale band (accepted by the owner, 2026-11-26, on the
  reasons below). The
  registry picks the tier from the depth it measures at whitelisting; the
  threshold between tiers is a registry parameter.
- **Why the buy band is narrower** (reviewer):
  - A sale can be forced: a crash, a failing token, a stop. It has to go
    through while the price falls faster than the average follows, so the
    sale band is as wide as the measurements allow. A buy is never
    forced. A refused buy waits for the average, at most one averaging
    period, and what it misses is the first seconds of a rise.
  - The buy band is the most one buy can lose. A book resting in
    stablecoins has nothing to sell, so a key holder's first move against
    it is a buy at the top of the band, in a pool they pushed. With equal
    bands that one trade is worth up to 10% of what is spent on a deep
    token and 30% on a thin one; at half, 5% and 15%. The loss lock trips
    only after that trade.
  - What it would have cost in the measured crash (Measurements): on Base
    nothing; on Ethereum one block, 12 seconds, when the pool bounced
    8.5% above its 60-second average. A 10% buy band would have refused
    no buy on either chain.
  - The cost in general: buying a deep token that rises more than 5%
    inside its averaging period, or a thin one that rises more than 15%,
    waits for up to that period.
  - The alternative is equal bands, one number per tier. It is simpler,
    and it doubles the one-trade figure above. Either way the buy band is
    a registry parameter the owner sets.
- Tightening a band takes one key, at once; widening takes two keys and the
  delay.
- **Averaging period:** deep pools 20 seconds on Base and 60 on Ethereum;
  thin pools 10 and 30. Robinhood Chain uses Base's values, kept after it
  was measured (accepted by the owner, 2026-11-26). A v3-style pool's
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
- The values above were starting defaults until a measurement in the
  quant-research repository confirmed them (owner, 2026-11-25); it ran on
  2026-11-28 and 29, and they are final (below).
- **Two settings, conservative and fast** (owner, 2026-12-01). The deep
  values are the *conservative* setting (sale 10%, buy 5%, the longer
  averaging period) and the thin values the *fast* one (sale 30%, buy 15%,
  the shorter period). The registry's pick by depth is the default,
  conservative for a deep pool and fast for a thin one, and the app lets
  the owner give a token the other. Taking conservative where the default
  is fast is a tightening: one key, and it can ride with the whitelisting.
  Taking fast where the default is conservative is a widening: two keys
  and the delay, as for any band (confirmed by the owner, 2026-12-01).
- **The band has no memory** (stated 2026-12-01, after it was read
  otherwise). Each trade is judged alone against the average of the last
  seconds, which already holds the trades before it. An order sliced over
  an hour meets the band one slice at a time; nothing accumulates. The
  three-day total is the loss lock's (D5), in dollars.
- **What the fast setting costs an exit, measured** (quant-research,
  [`docs/onchain-bands-measurement.md`](https://github.com/chilipepper-codes/quant-research/blob/main/docs/onchain-bands-measurement.md), section 12). On a launch
  pool with even liquidity a sale at the 30% band about halves the price,
  so leaving a position as large as five times the pool's own token side
  takes six slices: about a minute at a 10-second period, three minutes at
  30 seconds, with nobody else trading. In the measured windows the thin
  values refused no sale on the two launches read, none on one of the two
  v2-style pools and 0.11% of the stress seconds on the other.
- **The values are final** (owner, 2026-12-01, on the measurement): sale
  10% and buy 5% for conservative, sale 30% and buy 15% for fast. The
  measurement gave no reason to move them or the averaging periods, and
  Robinhood Chain, now measured, keeps Base's periods.
- **The threshold between the tiers is $100,000 of depth inside a 10% sale
  band** (owner, 2026-12-01): the dollars of selling that move the
  reference pool's price down 10%, averaged over the averaging period as
  the registry measures depth (D7). At or above it the default is
  conservative, under it fast. It is not the pool's liquidity: on a pool
  of even liquidity it is 5.4% of one side, so $100,000 is about $3.7M
  of liquidity, and a launchpad coin on its launch pool stays fast up to
  a capitalisation of about $2.4 billion.
  - *Why $100,000.* In the measurement, pools between $100,000 and $1M
    were refused no more often at the conservative values than pools
    between $1M and $10M: refusals follow the chain and the event, not
    the depth. The tokens it brings under the conservative default are
    ones held in size (Robinhood Chain's stock tokens, ENA, ONDO, AERO),
    where a pushed sale then loses 10% at most, not 30%. Lower was not
    taken: few pools were measured under $100,000, and the two nearest
    (LDO, VIRTUAL) were among the most refused.
    ([`docs/onchain-bands-measurement.md`](https://github.com/chilipepper-codes/quant-research/blob/main/docs/onchain-bands-measurement.md), section 12, "The
    threshold between the two band settings".)
  - *Replaces* the reviewer's first suggestion of $1M (2026-11-30), which
    rested on one sample of one pool.
  - It sets the default only: the owner may give a token the other
    setting, by the tighten and widen rule above. Changing the threshold
    itself follows the same rule: lowering it (more pools conservative)
    takes one key, raising it two keys and the delay (reviewer's reading).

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
  pool's own short average within the **agreement margin** (3%, accepted
  by the owner, 2026-11-26). This one test is two-sided, because a feed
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
  positive) over a rolling 3-day window (accepted by the owner,
  2026-11-27, after the simulation in Measurements). Buys above the reference count as well as sales below
  it. Fees and price impact count. There is no credit for good trades,
  since credit could be farmed from the average's lag.
- When the window's total passes the owner's percentage of the chain's
  **measured book**, only moves toward safety are allowed until the window
  rolls: anything into a stablecoin, a token into ETH.
  Stablecoin-to-stablecoin swaps and buy-side range opens shut too
  (accepted by the owner, 2026-11-26). Sales stay possible within the
  band. A trip emits an event and raises an alert.
- **The lock is not a latch.** Nothing has to be signed to lift it, unlike
  the pause. Each counted loss leaves the total three days after its
  trade, and buying comes back by itself as the total falls under the
  percentage. Raising the percentage, by two keys and the delay, is the
  only other way, and it is no faster.
- The percentage is per chain and adjustable in the app: lowering takes one
  key, raising takes two keys and the delay. **The default is 10%**
  (owner, 2026-11-27, after the simulation in Measurements; first
  proposed at 8%): far above what honest trading counted in the moves
  replayed, and each point of it is about a point of worst case. A small
  dollar minimum keeps a tiny book from locking on dust.
- **A buy that would take the total past the percentage reverts**
  (reviewer's proposal, accepted by the owner 2026-11-27). The guard knows a buy's
  shortfall once the swap has run, so it can refuse the buy that crosses
  the threshold instead of letting it be the last one in. Without this a
  thief who stays just under the percentage still gets one whole-book buy
  at the top of the band before the lock shuts. Put as one rule: a buy
  passes only if the window's total, with this buy's own shortfall added,
  stays within the percentage. A refused buy reverts, so it counts
  nothing and the total does not move: a smaller buy that fits the room
  left still passes, which is why the engine can split or retry. The
  lock becomes a budget for buys, not a switch. Sales are never refused
  by the lock, whatever the total, and a sale can take the total past the
  percentage; buys then wait for the total to fall back.
- **Measured book:** a stored total per chain. It goes down by itself on
  every outflow through the guard (a bridge out, a Hyperliquid or Kraken
  deposit, an allowance withdrawal). It goes up only on a refresh, which
  recounts the Safe's stablecoins, ETH and whitelisted tokens. A token
  with a full reference counts at its reference or feed price. A
  weak-reference token (D9) counts at what its reference pool would pay
  for the whole balance now, the same live quote its sales are checked
  against. A swap refreshes the book first when it is more than a day old
  (owner: one transaction, not two, at a critical moment). It leaves out
  never-whitelisted tokens, tokens in their new-token period and
  everything off the chain, so it errs low.
- **Weak-reference tokens count** (owner, 2026-11-26, replacing the
  reviewer's exclusion). Trading tokens whose only pool is a Uniswap v4
  pool is a normal use, and on Robinhood Chain they can be most of the
  book. Left out, the book would read near zero there, and the lock's
  percentage of it would be an amount that ordinary trading passes. A
  swap of a weak-reference token adds nothing to the window's total by
  itself: its result is checked against the live quote for its own size
  (D9), so there is no shortfall to count.
- **Who may refresh** (reviewer's addition with that change, accepted by
  the owner 2026-11-27):
  a trader-role key, sent directly under the direct-sender rule (D2), or
  a swap. The first design let anyone refresh, which was safe while every
  counted price was an average. A live quote can be moved inside one
  transaction: a stranger's contract could borrow, push a v4 pool,
  refresh and repay, and the book would read whatever they chose.
- **Residual of counting them.** Someone with real money can still raise
  a weak-reference token's quote for the moment of a refresh, in a
  transaction of their own just before it, or by parking money in the
  pool of a token they made. The quote for the whole balance cannot
  exceed what the pool really holds, so each dollar of false book takes
  a dollar held in the pool, and it raises the lock's room by the lock's
  percentage of that dollar, until the next refresh. If this proves too
  loose, the next step is to count such a token at the lower of two
  quotes taken a set time apart.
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

- A token can have up to three references (accepted by the owner,
  2026-11-26). **Re-pointing adds a reference; it never replaces one.** Adding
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
- **A v3-style pool has a history by its slot count, not by `observe`
  answering** (owner, 2026-11-30, on the quant-research measurement,
  [`docs/onchain-bands-measurement.md`](https://github.com/chilipepper-codes/quant-research/blob/main/docs/onchain-bands-measurement.md), sections 5.9 and 12).
  - *What was measured.* A pool with one slot of history does not always
    refuse `observe`: it answers when nothing was written to its history
    inside the period, with its current price. Over the measurement's
    windows the 20-second average of COIN/USDG 0.05% on Robinhood Chain
    answered on 11% to 96% of blocks and that of PROS/USDC 0.01% on
    Ethereum on 89% to 99.7%; both kept one slot throughout, and NVDA/WETH,
    GIWA/WETH and VCNT/WETH started with one.
  - *Why it matters.* When such a pool answers, the answer is right: the
    price stood still for the whole period. The fault is that anyone can
    stop it answering, with a swap that moves the price one tick or a dust
    position in range. A guard that took "`observe` answered" as "this
    pool has a history" would hand the choice between a checked and an
    unchecked trade to whoever is in the block before it.
  - *The rule.* The guard reads the slot count (`observationCardinality`)
    against a registry minimum per chain and averaging period: one slot per
    second of the period plus one where blocks are a second or shorter (21
    for 20 seconds), one per block plus one on Ethereum (6 for 60 seconds).
    Under the minimum the pool has no history: the degen path for a
    never-whitelisted token, a weak reference (D9) for a whitelisted one.
    The slot count never falls, so the state cannot be pushed back.
  - *The app.* It shows a reference pool's slot count at whitelisting and
    offers to grow it, which anyone may do for the gas; the engine already
    grows the pool with a first degen buy (ADR-001).
  - *Cost to the owner.* A token whose only pool is under the minimum
    trades as a weak-reference or degen token until the pool is grown and
    one averaging period has passed.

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
  zero with the others (accepted by the owner, 2026-11-26).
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
  no order action; agent approval stays two keys through the delay
  (changed on 2026-12-15: D28). The app
  trades as an API wallet under the signer's policy, which gains a
  per-window loss counter.
- The pause does not reach Hyperliquid: an agent keeps trading. The stories
  say so, and the app's stop-everything ("freeze the Safe" since D29) also
  cancels open orders and sends free collateral back to the Safe.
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

### D20. Seed backups: outside this design (owner, 2026-11-26)

- The review asked for a seed backup of each key, kept away from home and
  away from its own key. The owner withdrew it: each key has a
  fire-resistant steel backup kept beside it, the three keys in three
  places are the redundancy, and where keys and backups are kept is key
  management, which this design does not specify.
- What the design relies on, whatever the storage: any two keys recover
  after the delay, by replacing the third or by withdrawing everything
  (ADR-001, the everyday path). One key alone can pause and veto; it
  cannot move funds or evict anyone.
- **Residual, accepted.** A backup beside its key is lost or taken with
  it. An attacker who takes two keys that way leaves the owner one key:
  enough to hold the line with the pause and the veto for as long as it
  takes, not enough to recover the funds. Two places lost to accident
  leave the funds locked for good.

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

- **No distance rule on the favourable side, for any token** (owner,
  2026-11-25 for tokens whose reference has history, 2026-11-26 for
  weak-reference tokens too). A sale may rest any distance above the
  price and a buy any distance below it: a resting order far from the
  price is a valid order. The "within a few tick spacings" rule is gone.
  Why it existed is the reviewer's reading: it dates from when the check
  relied on the pool's price alone, and it protected nothing, since a
  pushed pool defeats the side check at any distance.
- **What stays is the check on the unfavourable side** (the owner's
  framing, 2026-11-26: an order must not be created across the price).
  - Against the pool's own price it holds by construction. A single-sided
    range lies wholly on one side of the pool's price, or the mint takes
    the other token. The guard requires the whole amount offered to be
    taken, so a range the price has entered reverts.
  - Against the reference, where the token has one with history, a range
    may sit across the reference's short average by at most the token's
    band: the sale band for a sell range, the buy band for a buy range
    (the owner's idea, 2026-11-26: a limit placed slightly across the
    spread is sometimes the right order; the mechanics are the
    reviewer's, accepted by the owner 2026-11-27). It is the room a swap already has, so one
    number per token covers both. This is the check a pushed pool cannot
    defeat inside a block.
  - What such a range gives up against the average counts toward the
    loss lock when it is opened, measured at the range's worst edge on
    the whole amount offered, as a swap's shortfall does. Without that a
    key holder could open and fill ranges just inside the tolerance all
    day and no rule would count it. The cost: the room is used at the
    open, even if the order never fills.
  - In a concentrated-liquidity pool this is the only spread an order can
    cross: the gap between the pool's live price and its own short
    average. An order that crosses the pool's live price is a swap, and
    the swap path already allows it within the band.
- **A buy-side open counts against the buy limits** (reviewer's addition,
  accepted by the owner 2026-11-27): the new-token limit and the weak-reference buy
  limit (D6), for the amount offered, as a buy by swap does. Without it a
  buy range placed just under the price would be a buy that no limit
  counted.
- **Residual on a weak-reference token.** Only the pool's price is
  available. A key holder who pushes the pool first, in a transaction of
  their own, can open a range at a false price and fill it. On the sale
  side this is the exposure already recorded for these tokens (D9, and
  the weak-reference row of the value-at-risk table); on the buy side the
  limits above bound it.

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
  only line. **The policy is the guard's checks, mirrored off chain, for
  this one wallet** (confirmed with the owner, 2026-11-26): listed
  routers and exact approvals as in D8, a price check against the listed
  pool's own quote in place of the floor (D1), a per-window budget for
  unlisted tokens in place of the degen allowance, a destination list in
  place of the registry's exits. It is weaker than the guard in one way
  that cannot be mended off chain: the signer sees the transaction and
  not its result, so it relies on the router to enforce the minimum it
  read.
- **None of it applies to the Safe.** For the Safe's app key the signer
  checks only the target (the Roles modifier or a Delay), refuses
  `withdrawAllowance` and never sends twice (D22). What a Safe
  transaction may do is decided on chain. The signer cannot strand the
  Safe either: the home key does everything the app key does.
- For the wallet's key the signer signs only:
  - an approval for the exact amount of one swap, to a listed router;
  - a swap through a listed router that it can read, with the wallet as the
    recipient. Where the token bought or sold is on the signer's list with
    its pool, the minimum output must be at least the signer's own quote
    from that pool, less a tolerance (set per token). Where it is not, a
    buy counts against a per-window budget for unlisted tokens, valued by
    what is spent, and a sale passes on the app's minimum (the budget and
    this split are the reviewer's proposal, accepted by the owner
    2026-11-26 on the condition below);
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
- **No rule can strand the wallet's funds** (the owner's condition,
  2026-11-26; the rules are the reviewer's):
  - **The way out depends on no trading rule.** A transfer of any token,
    or of the native coin, of any amount, to an address on the
    destination list is always signed. It reads no price, no token list,
    no router list and no budget, and the signer needs no chain read of
    its own to sign it. The same holds for setting an approval back to
    zero, and for cancelling a stuck transaction (a transfer of nothing
    to the wallet itself, at the same nonce, with a higher fee).
  - **A check that cannot run refuses that trade and nothing else.** If
    the signer cannot read its quote or a router's calldata, the swap is
    refused with the reason. The owner then sweeps the token out and
    sells it elsewhere, or takes the token off the signer's list, after
    which it sells as an unlisted token on the app's minimum.
  - **The rules live in the service, not in the key.** The owner's own
    cloud identity in the signer's project can ask KMS to sign any
    transaction with the wallet's key, without the signer service: a
    break-glass script kept in this repository and rehearsed in phase 2,
    on the test key, and once on the live wallet with a small amount
    before it is funded. So no fault in the signer's rules, its
    configuration or its deployment, and none in the app, can hold the
    funds. It gives a thief nothing new: that identity can already change
    the signer's lists.
  - **No destination, no deposit.** The app shows the wallet's deposit
    address only once the signer reports at least one destination, and
    the first manual test of phase 2 is a small round trip in and out.
  - **Gas.** The wallet pays its own gas and anyone can send it some. The
    app warns when it runs low, and a sweep of the native coin leaves its
    own fee.
- The key is a separate KMS key in the signer's own cloud project, so that
  project and the live signer exist from this phase, not from go-live.
- **Amended 2026-12-10, with the signer's build (ADR-003).**
  - A swap of an unlisted token for another unlisted token is refused, and
    so is a listed token against anything but its listed pool's other
    asset: neither can be valued or priced. Such a trade goes through a
    stablecoin or ether, in two swaps. (The first of the two refusals was
    dropped on 2026-12-15: D27.)
  - The listed token's quote is the pool's live price, not an average, so
    whoever controls the engine can push the pool first. Accepted for
    phase 2; the short-average check comes with the first v3-style pool
    listed.
  - Never send twice means never the same transaction at two nonces. A
    stuck transaction has its fees raised at the same nonce up to a
    ceiling, which the signer holds too for trades; then the order pauses
    and the owner may cancel. A way out stands outside these rules and
    the ledger, and a cancel is signed at any nonce.
  - The budget is debited once per attempt, on a rolling window. (A buy
    that reverted is credited back since 2026-12-15: D27.)
  - A way out has a bound of its own, a fixed number in the signer's
    configuration that reads no price, no chain and no ledger: a fee
    ceiling with a gas cap (owner, 2026-12-10). Past it the owner signs
    with break-glass or uses the seed. "Always signed" above reads with
    this bound. Transactions are not counted, trades or ways out (owner,
    2026-12-11): a compromised app can burn the wallet's native coin in
    fees, each transaction within its bound, and nobody gains by it on
    the first chains. Accepted; the reasons are in ADR-003 section 5.
  - An approval is set back to zero only for a spender the signer knows:
    a listed router, its Permit2, or one kept for revoking. The same
    bytes sent to an NFT contract would approve token number 0, and the
    signer cannot tell the two apart (owner, 2026-12-10).
  - The wallet is created in the app, as a browser wallet without a
    hardware key would be: a compromised app at the moment of creation
    takes the wallet. Accepted, with a public release in mind; whoever
    wants more uses the Safe.
- **The wallet has a seed the owner holds** (the owner's idea,
  2026-11-26: a seed to write down, as most wallets give; the mechanics
  are the reviewer's, accepted by the owner 2026-11-27).
  - A key made inside the HSM can never be exported, by anyone, so
    "create it in the HSM and export it later" does not exist. An export
    button in the app would also make the login worth the whole wallet,
    whatever the signer's rules say.
  - So the seed is shown once, at creation. The wallet-creation screen
    makes a standard seed phrase in the owner's browser and shows it to be
    written down. The browser derives the key, wraps it to the public key
    of a Cloud KMS import job, and sends only the wrapped key, which the
    signer's project imports into an HSM key. The app's server and the
    signer never hold the key in the clear, and nothing can show the seed
    again.
  - The seed restores the wallet in any ordinary wallet. Losing the cloud
    account or the signer no longer loses the funds, and the seed is the
    last way out if every rule and the break-glass fail.
  - What it costs: the seed exists in the browser for the minutes of
    creation, so a trojan or a tampered page at that moment takes the
    wallet, as with any software wallet; and the written seed is one more
    key to keep. The owner bounds both by what the wallet is funded with.
  - This is for the trading wallet only. The Safe's app key stays made in
    the HSM with no copy: the Safe's owners replace it if it is lost.
  - Cloud KMS imports an asymmetric key in PKCS #8 form for any algorithm
    it supports, at the HSM level too, and secp256k1 is one of them
    (Google's documentation, read 2026-11-26). It does not destroy a key
    version at once either: destruction is scheduled, 30 days by default,
    and can be undone in that time. The signer's deployer gets no right
    to destroy or disable the key.
- Residual, per window: the unlisted-token budget; unlisted holdings sold
  for too little; on listed tokens, trades up to the tolerance from the
  signer's quote. Where a listed pool keeps no price history (Uniswap v4,
  Uniswap v2) that quote is the pool's live price, so someone holding the
  token on the pool's scale could push it first. Everything in the wallet,
  if the signer's own project is compromised, or if the owner is coerced,
  who can change the lists or sign with the key directly. The owner bounds
  all of it by what the wallet is funded with.
- To decide at build: the signer reads each listed router's calldata by
  strict templates (reviewer's recommendation, no custom contract), or
  swaps go through a small outcome-checking helper contract.
- Facts checked (2026-11-25, Uniswap's deployments page): Uniswap v4's
  PoolManager, Quoter and Universal Router are deployed on Robinhood Chain
  and on Base; no Robinhood Chain testnet is listed, so that chain is
  tested on a private fork.

### D27. The trading wallet: an unlisted token against another, and a reverted buy's budget (owner, 2026-12-15)

- **Was.** The signer refused a swap of an unlisted token for another
  unlisted token, and debited a buy when it was signed, whether or not it
  landed (D26, ADR-003).
- **An unlisted token is signed against another unlisted token**, on the
  app's minimum, which must be above zero, with nothing debited.
  - The refusal bounded nothing. An unlisted holding can already be sold
    for a reserve asset through any pool the app names, at any minimum
    above zero: that is D26's residual "unlisted holdings sold for too
    little". Swapping the holding for the attacker's coin loses the same
    holding and no more.
  - The budget is not weakened. No reserve asset is spent in such a swap,
    and reserve assets still leave only through a buy, which is debited.
  - What it cost: two swaps where one would do, and the second was a buy,
    so moving from one unlisted token to another used the budget that is
    meant to bound a compromised app.
  - The other refusal stays: a listed token against anything but its
    pool's other asset. Without it a listed token would leave unpriced.
- **A buy that reverted gets its budget back.**
  - The proof asked for: a receipt, from the signer's own node, for a
    transaction the signer signed for that buy, saying it reverted. A
    nonce is mined once, so no other signature of that buy can land
    after. The record keeps every hash signed at the nonce for this.
  - Nothing else credits: not a missing transaction, not a nonce consumed
    by a transaction the signer cannot name. A failed read credits
    nothing.
  - What it cost before: a slippage revert is routine on a thin token, and
    its retry was debited again.
  - Residual, accepted: a reorganisation after the credit lets that buy
    through twice. On the first chains only the sequencer could do it;
    before Ethereum the credit waits for a finalized block (ADR-003,
    section 5).

### D28. Hyperliquid agents: a new one by the home key after the whitelisting delay (owner, 2026-12-15)

- **Was.** Every approval of an API wallet (CoreWriter action 9) took two
  keys through the Delay, and was redone each time an agent expired. By
  ADR-001's own count that was the one routine use of the vault key,
  about once a quarter.
- **What it protected.** A trader-role key approving an agent of its own,
  which then trades the Hyperliquid balance away against the attacker's
  own orders. The prize is the balance there and the deposit allowance
  per window after it.
- **Why two keys was more than the rest of the design asks.**
  - The owner's own agent is a software key, on a phone or in a browser
    (ADR-001). A wrench at home, or malware on that device, already holds
    an approved agent. Two keys for the approval did not protect the
    balance from either.
  - The home key alone can whitelist a coin of its own and, after the
    whitelisting delay, buy it up to the new-token limit, and without a
    cap after the token's first days. That is accepted (ADR-001, "The
    whitelisting attack is accepted"). An agent of the home key's own,
    after the same delay and under the same veto and alerts, reaches a
    smaller prize.
- **Decision.**
  - **A new agent: the home key alone, after a delay.** HyperEVM gets a
    second Delay, the agent Delay, on the whitelisting Delay's terms: its
    only module is the home Ledger, its cooldown is the whitelisting
    cooldown, the funded Safe owns it (D17), an entry can be skipped by
    the home key or by either away key, and an alert goes out when one
    is queued. The owner's own agent, which changes with the browser or
    the phone that holds it, is approved and renewed this way.
  - **The app renews its own agent itself.** The trader role may send
    the add-API-wallet action for one address and one name, the app's,
    both pinned in the policy at setup. Approving again an agent that is
    already approved gives it nothing it did not have. A different
    address for the app is a policy change: two keys through the Delay.
  - Every other CoreWriter action outside D15's list stays two keys
    through the Delay.
- **Construction: no custom code, as on the rest of the Hyperliquid
  side.** The agent Delay's target is the Roles modifier, not the Safe.
  Roles has the agent Delay as a member of one role, its default role,
  whose only permission is `sendRawAction` on CoreWriter with action 9,
  checked by version byte and action id like every payload (D15). So
  what the home key queues there can only be an agent approval; anything
  else fails in Roles when the entry is executed. Read in the sources of
  both modifiers on 2026-12-15 (Delay's `executeNextTx` calls its
  target's `execTransactionFromModule`; Roles authorises that call
  under the calling module's default role); not run. **To prove on a
  fork in phase 9**, on the deployed versions, with the must-fail list:
  any other action, any other target, a value, a delegatecall, and
  trailing data queued on the agent Delay all revert at execution.
- **To verify on Hyperliquid's testnet:** that approving an agent again
  extends its expiry; and whether an approval under a name already in
  use displaces that agent, in which case a home-key entry could
  displace the app's agent, after the delay and in sight like any other.
- **Residual, added to the value-at-risk table:** whoever holds the home
  key can approve an agent of their own and, after an unvetoed delay,
  trade the Hyperliquid balance away.
- **Consequence.** The vault key has no routine use.

### D29. Two stops in the app; the pause still clears in three days (owner, 2026-12-15)

- **Was.** The app had one stop, "stop everything", which set the app's
  kill switch and the registry's pause.
- **What it cost.** A pause is cleared by two keys through the Delay. So
  the one stop cost three days without a swap or a sale, and an owner who
  was merely unsure would not press it.
- **Decision.** The app has two stops (portfolio-tools ADR-014): "stop my
  orders", which sets the kill switch and nothing on chain, and "freeze
  the Safe", which sets the pause as well and says what clearing it
  costs. Nothing changes on chain.
- **Kept: the three-day wait on clearing the pause.** Proposed in the
  same review: two keys clear the pause at once, the allowances staying
  at zero until a delayed entry raises them. What the wait protects: two
  keys taken while the owner still holds the third, who can then veto
  the clearing. What it costs: after any pause, one set by mistake or by
  a compromised app included, the Safe cannot sell for three days. The
  owner keeps the wait.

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
- Worst rise of the pool above its own average, at the chosen periods
  (added 2026-11-26, for the buy band): on Base 2.9% over 20 seconds; on
  Ethereum 8.5% over 60 seconds, in one block, on the bounce. A buy band
  of 5% would have refused a buy in that one Ethereum block (12 seconds)
  and in none on Base; a buy band of 10% in none on either chain.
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

### The loss lock against recent pumps and dumps (reviewer, 2026-11-26)

The owner asked, before approving the lock's parameters, which honest buys
and sells would have tripped it.

- **What was replayed.** 31 moves since 2026-08-01, on pools that keep a
  price history: 9 on Ethereum, 11 on Base, 7 on Robinhood Chain and 4 on
  HyperEVM. Pumps of +13% to +203% and dumps of -2% to -73%, each inside
  three hours, found from CoinGecko's on-chain candles. For each, about
  300 past blocks across the move were read from an archive node: the
  pool's price, its own average over the chain's averaging period, and
  its active liquidity. From those comes what the lock would have counted
  for a buy in the middle of a pump or a sale in the middle of a dump.
- **Lag hardly counts.** The pool's live price against its own short
  average, in the direction that hurts the trade: the median across the
  31 moves is 0.00%, the usual 90th percentile 0.14%, the worst 90th
  percentile 1.4%, and the worst single reading 7.6% (PEPE/WETH on
  Ethereum on 2026-10-29). At no sampled moment did lag alone reach a
  band, so the band would have refused none of these trades for being
  late.
- **What counts is the trade's own cost: the pool fee plus its price
  impact.** Medians across the moves, as a share of the amount traded:

  | Pool's active depth | Moves | $10k in one swap | $50k in 10 slices | $200k in 20 slices |
  |---|---|---|---|---|
  | under $400k | 15 | 5.8% | 3.3% | 5.7% |
  | $400k to $3M | 12 | 1.6% | 0.9% | 1.6% |
  | over $3M | 4 | 0.3% | 0.2% | 0.3% |

  A swap of $50k in one go in a pool under $400k of depth usually meets
  the band instead, and is split.
- **What trips it.** The lock trips when the amount traded in three days,
  times its average cost, passes the percentage of the book. In multiples
  of the chain's book turned over inside three days, at the $200k column's
  costs:

  | Lock at | Pools under $400k | $400k to $3M | Over $3M |
  |---|---|---|---|
  | 2% | 0.4 | 1.3 | 6.7 |
  | 5% | 0.9 | 3.1 | 17 |
  | 8% | 1.4 | 5.0 | 27 |
  | 10% | 1.8 | 6.3 | 33 |

  Examples from the replay: leaving $200k of PONS on Robinhood Chain in
  the middle of its -39% dump of 2026-08-05, in 20 slices, counts 5.7%,
  $11,400, which trips a 5% lock on a chain book under $228k and an 8%
  lock under $143k. Buying $50k of SWAP on HyperEVM in the middle of its
  +203% pump of 2026-08-23, in 10 slices, counts 2.5%, $1,250. Leaving
  $200k of UNI on Ethereum on 2026-10-29 counts 0.4%, $800.
- **What an attack counts.** Each leg of a lap can move the whole book and
  loses up to a band on it: 5% on a buy and 10% on a sale for a deep
  token, 15% and 30% for a thin one. A thief does not have to trip the
  lock at once. They can size their legs to stay just under the
  percentage, then make one more buy, which passes because the lock trips
  after the trade that crosses it, and one more sale, which is always
  open. So the worst case is about the percentage plus one last lap. On
  deep tokens that last lap is 14.5 points of the book: about 19% in all
  at a lock of 5%, 21% at 8%, 23% at 10%. There is no cliff at any value;
  each point of percentage is about a point of worst case.
  (Corrected 2026-11-27. This note first said that any percentage under
  10% gave the same first lap; that overlooked a thief staying under the
  threshold on purpose.)
- **A buy that would cross the threshold is refused instead** (D5,
  accepted 2026-11-27). The last lap then loses its buy leg, and the worst case on
  deep tokens is the percentage plus the 10% sale: about 15% in all at 5%,
  17% at 8%, 19% at 10%.
- **Decided from this: a default of 10% on the 3-day window, with the
  crossing buy refused** (owner, 2026-11-27; the first proposal was 8%). With
  the refusal, 10% has a lower worst case than 8% had without it. It
  leaves honest trading 1.8 times the book in the thinnest pools, 6.3
  times in middling ones and 33 times in deep ones inside three days. A
  shorter window would shorten an honest lock-out and give a coercer who
  stays one more round per window.
- **Limits of this.** The moments are sampled evenly through each move,
  not chosen as a trader reacting to a jump would choose them. Sliced
  costs assume the pool refills between slices. Depth is the pool's
  active liquidity at the sampled block; against the exchange's own quoter
  at two past blocks the estimate was within 0.5 points up to a 7%
  impact. One pool per token is counted, and a route across several pools
  costs less. Four HyperEVM pools of another design could not be read. For
  pools whose oracle history was too short, the average was rebuilt from
  the price at earlier blocks. The full table is in the review session's
  files and belongs in the quant-research measurement.
- **Seen on the way.** On 2026-10-29 at 20:36 UTC the Ethereum USDC/WETH
  pool read 11% above Chainlink's ETH/USD feed, while the feed was fresh.
  A second probe that day saw up to 22% on the USDC pool and 30% on a USDT
  pool for about an hour, with Base and Robinhood Chain within 1%. The
  cause was not looked into. Under D4 the feed is dropped in such an hour
  and the pool's own average rules, so a buy of ETH on Ethereum would
  have paid the pool's price with nothing refusing it. It is a question
  of its own in the quant-research measurement.
- **Measured since** (quant-research, the pull of 2026-11-28;
  [`docs/onchain-bands-measurement.md`](https://github.com/chilipepper-codes/quant-research/blob/main/docs/onchain-bands-measurement.md), section 12). From 20:36
  to 21:24 UTC that day Ethereum's USDC/WETH 0.05% pool stood up to 22%
  above Ethereum's ETH/USD feed and above Base's WETH/USDC pool, and the
  WETH/USDT 0.3% pool up to 46% above the feed, while Base's and
  Robinhood Chain's pools stayed within 1.6% of that feed. The feed was
  fresh: 11 answers in the hour, at most 828 seconds old. Three sources
  agree against Ethereum's pools, so the feed had the market's price and
  the pools did not; why they stayed off for 47 minutes is not
  established. Over the measurement's windows a pool stood more than 10%
  from its feed for more than five minutes six times, all on Ethereum
  (that hour, and the crash of 2025-10-10). In such a spell D4 drops the
  feed, and a buy within the band of the pool's own average goes through
  at the pool's price. **The owner accepts D4 as written** (2026-11-30):
  the fallback stays, and this is an accepted residual below.
- Base's block time went from 2 seconds to 0.2 on 2026-11-05, and
  Robinhood Chain's averaged 0.1 seconds in August and 0.34 on 2026-11-26.
  Periods are in seconds, so the defaults do not move with it.

## Considered and not taken

- **A buy band on the pool's price before the trade, with the trade's own
  impact left to the loss lock** (reviewer's proposal of 2026-12-01, from
  the owner's question whether ordinary price impact could be told from
  a pushed pool; not taken, owner, 2026-12-01). The lock already counts a
  buy's impact and refuses the buy that crosses its percentage, so the
  worst case in dollars would not have moved. It was not needed: an order
  is sliced, each slice is judged alone, and the engine splits a slice
  that is past the band. The same split for sales was never proposed: the
  lock does not refuse sales, so the band is the only cap on one sale's
  impact.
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
- A paused Safe cannot sell for the delay (weighed again and kept,
  2026-12-15: D29).
- A home-key holder's own Hyperliquid agent, after an unvetoed delay
  (D28).
- A reorganisation after a reverted buy of the trading wallet was
  credited back (D27).
- A thin token's reference is cheap to push.
- When a pool sits far from a fresh feed, the feed is dropped and the
  pool's own average rules: on 2026-10-29 a buy of ETH on Ethereum could
  have paid up to 22% above the market for 47 minutes (D4; Measurements,
  "Measured since"; owner, 2026-11-30).
- Backups kept beside their keys: one key left can hold the line and
  cannot recover the funds (D20).
- The trading wallet's seed exists in the browser at creation and on
  paper afterwards (D26).
- Real money held in a weak-reference pool at a refresh raises the loss
  lock's room by the lock's percentage of it (D5).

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
- A v3-style pool's history (D10): `observe` on a one-slot pool answers
  in a quiet pool and reverts after a write inside the period, on Uniswap
  v3 and on each fork used as a reference (Aerodrome Slipstream, Aero,
  Ramses, PancakeSwap v3); the growth takes effect at the next write, and
  the pool answers from one period after the write before it. The rule's
  mechanics were worked out from Uniswap v3's oracle code, not yet run.
- The measurement in quant-research that confirms the bands and averaging
  periods, Robinhood Chain included. Run on 2026-11-28 and 29
  ([`docs/onchain-bands-measurement.md`](https://github.com/chilipepper-codes/quant-research/blob/main/docs/onchain-bands-measurement.md), section 12); the owner
  confirmed the values and named the tier threshold on 2026-12-01 (D3).
- The trading wallet's break-glass: a transaction signed with the KMS key
  from the owner's own cloud identity, without the signer service, on the
  test key first.
- The import of a secp256k1 key into an HSM key, wrapped in the browser,
  on the test key: the address the signer reports must be the one the
  seed gives in an ordinary wallet.
- The gas a refresh costs when the book holds many weak-reference tokens,
  each needing a simulated swap.
