# User stories

The spec the custody layer is measured against (owner, 2026-11-05;
amended 2026-11-25 after the security review, whose reasons are in
[ADR-002](decisions/002-security-review.md), and on 2026-12-23 by its
decisions D30 to D39: stories 2, 3, 4, 9, 11, 14, 22, 23, 25 and 27
changed and stories 28 to 32 are new). Stories describe the design, not
what is built: [`roadmap.md`](roadmap.md) says which phase builds each,
and of all this only the signer's first slices exist. Each
story names the mechanism in [ADR-001](decisions/001-custody-design.md)
that satisfies it and the residual the owner accepted. The fork suite's
allowed list and must-fail list are derived from these; a story without a
test is not satisfied. Story numbers are stable: portfolio-tools cites
them as "ms story N", so new stories take new numbers wherever they sit.

**Keys assumed.** Three owner keys, all the owner's: the **home key** (a
Ledger, used through Rabby), the **vault key** (in a bank vault) and a
**third key** kept off-site, in another city, for emergencies only. The
**app key** is the execution engine's
Cloud KMS key. Home key and app key are interchangeable below, both being
members of the trader role, with these exceptions: only the home key can
queue an addition (story 9), add a reference or withdraw the allowance
(story 7), and the app key never signs anything outside
the signer service. The vault key and the third key each hold, alone, the
emergency hold and the skip on the whitelisting queue (stories 28 and
22) and the freeze (story 23). The owner keeps all three keys at home through the testing period and moves them to their locations before real money goes in (owner, 2026-11-12). Agents never hold any real key and never touch mainnet; on testnets and private forks they may use the test key.

## Funds and keys

1. **If any of our custom code, or a Zodiac module, is buggy, I can always
   withdraw all funds to another address with my keys.** All three keys,
   at once: the funded Safe's own threshold is 3 of 3 and no module sits
   between the three keys and the funds. Residual: none. A lost key
   leaves story 10.
2. **Withdrawing to another address needs two keys plus a configurable
   delay, three days by default.** Two keys sign on the fundless 2-of-3
   Safe, which queues on the funded Safe's Delay; the cooldown passes;
   anyone executes. The same cooldown sets the degen allowance's window
   (story 7). The Delay is
   owned by the funded Safe, so shortening the cooldown takes all three
   keys; one key kept away from home can hold the queue for 30 days,
   once, and two keys drop an entry at once (story 28; until 2026-12-23
   one key could skip an entry, without limit).
   The whitelisting Delay is owned by the funded Safe too, so home and
   vault together cannot make a whitelisting instant (ADR-002 D17).
   Residual: a coercer who holds two keys through the whole cooldown,
   and through the 30-day hold if my third key invokes it, visible on
   chain (story 12). After the hold nobody can stop two keys.
3. **If I lose any one key, I can still withdraw everything.** The other
   two keys use story 2's path after the cooldown. Residual: the direct
   3-of-3 path is gone until the lost key is replaced, which is itself a
   two-key, delayed change. Nobody holding one key can prevent that
   replacement: the most one key does is hold it for 30 days, once
   (story 28).

## Trading with the home key alone

4. **When I want to sell a token I hold, I can always do so at once with
   the home key.** Through the guard, with the approver granting the
   approval at sale time, through any whitelisted router; my own minimum,
   shown before I sign, always applies. Where the token has a reference
   pool, the sale never returns less than that pool would pay (story 24)
   and must clear a one-sided band against its short average: 10% for a
   deep pool, 30% for a thin one, never refused for selling above it
   (ADR-002 D3). A token bought under the degen allowance is checked
   against the pool of its first buy; a token that never had one sells
   on my minimum alone. Selling into stablecoins or ETH is never capped
   by amount and never stopped by the loss lock (story 25). Residual
   (accepted): a sale waits when the price is more than the band under
   the short average. Once the price stops falling that is at most the
   averaging period (20 seconds on Base and 60 on Ethereum for deep
   pools, 10 and 30 for thin ones); while it keeps falling by more than
   the band inside each period, or while my own slices push the pool, it
   lasts longer. No key can switch the check off for an exit; the engine
   resizes the sale to what passes, shows what is sold and left, and
   alerts me when an exit stalls (2026-12-23, ADR-002 D35). One
   trade's own price impact is capped at the band, so a larger dump is
   split; a thief with the home key and capital on the pool's scale can
   push the pool around the Safe's sale for up to the band, once (the
   value-at-risk table below).
5. **When I want to buy a token I already bought in the past, I can do it
   at once with the home key.** A whitelisted token: the whitelisted path. A token
   bought under the degen allowance and never whitelisted: the degen path
   again, under the allowance, until it is whitelisted. Residual: a buy is
   refused while the loss lock is tripped (story 25), past the new-token
   limit in a token's first days (story 9), or past the weak-reference
   buy limit (story 18).
6. **I can swap any whitelisted token for any other whitelisted token at once with
   the home key, with no fixed buy limit.** The whitelisted path; the
   whitelisted notional of the first design is gone (ADR-002 D5), so
   turning the book over in a fast market is not capped. Buys are checked
   against a one-sided buy band, half the sale band (accepted 2026-11-26;
   the reasons are in ADR-002 D3). Residual: the loss lock (story 25); the limits of
   story 5.
7. **When I want to buy a new token, or move money out to any address for
   a degen play, I can do so at once with the home key, up to the
   allowance per window; lowering the allowance is a one-key action for
   the trader role, at once; raising it needs two keys plus the delay.** One bucket in the registry: buys of non-whitelisted tokens
   inside the Safe (only in pools quoted in a token with a pricing path
   that clear the absolute floor), a trader-role call, and plain withdrawals to
   any address through the guard, one signature, the
   home key's alone through a role of its own, which the app key is not
   in and the signer refuses outright. The withdrawal takes only a token
   on a two-key stablecoin list per chain (USDC; USDG on Robinhood
   Chain), counted at face value, and ETH where WETH's references are
   two-key only (ADR-002 D12). The window is rolling and
   equal to the owner path's cooldown, so any window of that length yields
   at most one allowance. The registry is owned by the funded Safe, so the
   allowance changes through story 2's path. Residual, by design: the
   allowance per window is what a coercion or a theft yields by this
   path (story 10),
   and under duress I hand it over without stalling; it is the published
   ceiling.
8. **I can bridge a held token to my own Safe on another chain with the
   home key.** The guard builds the bridge call: any token, whitelisted
   or not, to the Safe's own address on a listed chain. Pinning the
   recipient is not enough, so per bridge the output token comes from a
   two-key mapping, the output is at least the input less a capped fee,
   the depositor, refund and cancel authority are the Safe, and there is
   no exclusive relayer and no message; a per-window bridge-fee budget,
   wide by default, sits on top (ADR-002 D13).
   Bridges whose recipient lives only in an off-chain quote are not role calls. A bridge that changes the token on the way, USDG off Robinhood Chain into USDC on the Base Safe through Across, carries an output bound the guard checks near one to one, and refunds to the Safe (2026-11-13); a bundled swap-and-bridge like Jumper is not a role call. Residual: the fee cap on a congested day and the fee budget can refuse a bridge; a thief filling the transfers themselves takes at most the budget per window.
24. **A swap never returns less than my reference pool would pay.**
    Before calling the router the guard simulates what the token's
    reference pool would pay for this size; if my route returns less, the
    guard undoes it and swaps through the reference pool itself, in the
    same transaction (ADR-002 D1). A swap is accepted only when my key
    sends it directly and has no code on it, so no flash loan fits around
    it (ADR-002 D2). Where a trusted price feed exists the pool is also
    held within 3% of it, on the adverse side only, with an immediate
    fallback to the short average when the feed is stale, paused or far
    from the pool (ADR-002 D4). Residual: a thief can still push the
    reference pool itself, with capital of their own (story 4); a key
    with code on it cannot swap until the code is removed, which is
    always possible.
25. **If my trades lose more than a set share of the book in a window,
    buying stops and selling stays open.** The loss lock is there to
    bound what someone holding a trading key can extract through trades,
    by sandwiching my swaps or by executing them on purpose at bad
    prices; it counts execution shortfalls against reference prices, and
    a falling market counts nothing (2026-12-23, ADR-002 D32). It is not
    a drawdown stop: nothing is liquidated at any threshold. The
    mechanism (ADR-002 D5):
    the registry sums each swap's shortfall against the reference over a
    rolling 3-day window; past my percentage of the chain's measured
    book, only moves toward stablecoins or ETH are allowed until the
    window rolls. The percentage is per chain, 10% by default, and a buy
    that would take the total past it is refused, so a smaller buy that
    fits the room left still passes (decided 2026-11-27; ADR-002,
    Measurements). Nothing is signed to lift the lock: it lifts by itself
    as counted losses pass three days of age. Lowering the percentage is
    one key,
    raising it two keys plus the delay. The measured book goes down on
    every outflow through the guard and up on a refresh, which a swap
    does by itself when the figure is over a day old, and which a
    trader-role key can also send directly. It counts weak-reference
    tokens, at their pool's live quote for the whole balance (owner,
    2026-11-26). Residual: honest
    fees, price impact and lag count too, so heavy trading in a fast
    market can trip it and shut buying for up to the window. What a thief
    with a trading key gets in one window, on tokens with a full
    reference: buys that cost up to the percentage of the book, and one
    sale of each holding at up to its sale band (10% deep, 30% thin),
    since the lock never refuses a sale; about 19% of the book at the
    defaults on deep tokens. After those sales no buy passes for three
    days, and the same is possible again on what is left until I
    suspend or replace the key. Weak-reference tokens are outside this
    accounting (their swaps count no shortfall; the weak-reference buy
    limit bounds them), and so are tokens that are not listed (the
    allowance). With the lock tripped I can still convert one stablecoin
    into another at a trusted price (story 30).

## Whitelisting

9. **When I plan to buy a new token, I can whitelist it with the home key alone
   from the app's UI, and it takes effect after a delay.** The app builds
   the call, the home Ledger signs it through Rabby, the whitelisting Delay
   holds it for three days, the app's worker executes it; the vault key,
   the third key or the home key can skip it (story 22). A whitelisting
   applies default parameters, with the band setting I chose or the
   default for the pool's depth (conservative for a deep pool, fast for a
   thin one; fast on a deep pool takes two keys, ADR-002 D3), and the reference
   pool the app proposed and I confirmed, the deepest pool with a free
   oracle that clears the absolute floor, and the registry checks on
   chain, when the whitelisting executes, that the pool comes from a
   listed factory, clears the floor on depth averaged over time and has
   a full averaging period of history, judged by its slot count (ADR-002
   D7, D8, D10). A factory, a
   router or a feed for a token is added the same way, and a new factory
   can be queued with the token right behind it. A token whose only pool
   keeps no history, a Uniswap v4 pool, can be whitelisted with that
   pool as a weak reference (story 18); a token with no pool of a
   supported kind stays under the degen allowance.
   Re-pointing adds a reference, never replaces one: it is mine with the
   home key after a short
   delay (a per-chain parameter, one hour by default), with the same
   checks on chain; removing a reference is two-key, or mine alone
   through the same three-day queue when another strong reference
   remains (story 31).
   Loosening parameters is two-key through the delay; removal is
   immediate, stops buys only, and leaves the sale check in place.
   Residual (accepted):
   whoever holds the home key can whitelist a coin of their own and, after the
   cooldown, buy it at the price their own pool reports, up to the
   new-token buy limit per window for the token's first days and without
   a cap after that, unless the whitelisting is skipped first (stories 12
   and 22). The limit's amount and number of days are mine to set.

## Attack bounds

10. **An attacker with one key can take what the value-at-risk table
    below says, and nothing else.** The degen allowance, once per
    cooldown window by a plain withdrawal, is still the published ceiling
    that is easy to pay. The first wording of this story, "the degen
    allowance ... and nothing else", did not hold: the security review
    found paths by which one trader-role key took most of the book
    (ADR-002, Context). After the changes of 2026-11-25 the role path
    has these exits and no others: every swap,
    open, bridge and Hyperliquid transfer delivers to the Safe's own
    address, approvals go only to the guard and for the exact amount, and
    the external destinations are the owner's Kraken account under its
    allowance (story 17), the app key's own address for a week's gas
    (story 20) and the bridge relayers' capped fees (story 8). Residuals,
    each accepted: the rows of the table. Stories 11, 22 and 23 end the
    trading rows and a queued entry once noticed.
11. **I can halt all trading at once with the home key; resuming needs two
    keys plus the delay.** Changed on 2026-12-23 (ADR-002 D34): the freeze is a suspension per trading key, so I can stop the key I doubt and keep the other one working (story 29); suspending both is the pause described here. The registry's flags, set by any role member or by the vault key or the third key (story 23), cleared through story 2's path. Suspending both also sets the degen, the Hyperliquid deposit and the Kraken allowances to zero (owner, 2026-11-13; Kraken's added 2026-11-25), so a thief with the home key takes nothing more and a wrench attacker sees the legible zero of story 7; the guard refuses every call from a suspended key, and a range order can still be closed on the position manager, so a filled range can still be collected before the price comes back. Raising the allowances again rides the entry that clears the freeze. Residual: a Safe with both keys suspended cannot sell for the delay (weighed again on 2026-12-15 and on 2026-12-23 and kept, ADR-002 D29 and D34; the app offers a lighter stop that sets nothing on chain, and a freeze of one key leaves the other able to sell), and the freeze does not reach Hyperliquid, where an agent keeps trading (story 14).
12. **I hear within minutes of any whitelisting queued, any Delay entry and any trade I did not make.** The app's (owner, 2026-11-13): a scheduled job reads the Delays, Roles, the registry and the guard every few minutes and alerts on the dashboard and by push for anything I did not start; one independent channel outside the app, set up once by me on the Safe and module addresses, backs it, since a compromised app hides its own alerts. The independent channel also covers app-key executions, balance drops, loss-lock trips and the pause, a second recipient is optional, and the channel is a go-live condition per chain (ADR-002 D23). This repository keeps the event catalogue the job reads and the runbook for the independent channel. Stories 2, 9 and 10 depend on it.
22. **I can stop a queued whitelisting at once with one key.** The
    vault key or the third key, alone, skips entries on the whitelisting
    Delay and on the Hyperliquid agent Delay through the veto role, and
    so can the home key through its own role, since dropping an addition
    only narrows (ADR-002 D16). A
    skip drops everything up to and including the entry I choose; there
    is no editing in place. Both Delays carry an expiration, so an entry
    that fails at execution cannot block the queue for good. **On the
    main queue one key no longer skips** (2026-12-23, ADR-002 D31): a
    key that could drop any entry could drop the entry that replaces
    it, for good. Story 28 is what one key does there instead.
    Residual: evicting an attacker who took one key
    takes my two other keys and the delay; if two keys are taken, the one
    I have left can freeze and hold once but cannot recover the funds
    (ADR-002 D20; where keys and backups are kept is outside this
    design).
23. **I can freeze from the vault key or the third key.** Each may
    suspend either trading key or both, per chain, through the pause
    role (ADR-002 D18, D34), so I have an
    off switch even if an attacker leaves with the Ledger and the cloud
    account. Residual: one transaction per chain; clearing is story 2's
    path.

### Value at risk

What a key holder can take after the changes of 2026-11-25, with the
rows the decisions of 2026-12-23 changed or added. This table
is the bound story 10 points to, and it is kept current with the design.
The bands, the averaging periods and the feed rule behind its first rows
were measured on 17 three-hour windows across Ethereum, Base and Robinhood
Chain: quant-research,
[`docs/onchain-bands-measurement.md`](https://github.com/chilipepper-codes/quant-research/blob/main/docs/onchain-bands-measurement.md), section 12 (what each band
refuses, what holding a pool off-market costs, pools without a price
history, and the hour of 2026-10-29 when Ethereum's pools left the feed;
ADR-002, Measurements and Accepted residuals).

| Path | Key needed | What it yields |
|---|---|---|
| Push the reference pool around a sale, or one oversized trade | Either | Up to the band on each non-stable holding, once: 3% where a trusted feed agrees, 10% deep, 30% thin. Needs own capital on the pool's scale |
| Trade at bad prices on purpose, or sandwich the Safe's trades (full-reference tokens) | Either | Per three-day window: buys that cost up to the loss lock's percentage of the measured book (10% by default; the buy that would cross it reverts), plus one sale of each holding at up to its sale band, since the lock never refuses a sale. About 19% of the book at the defaults on deep tokens. Then no buy for three days, and again on what is left, until the key is suspended or replaced. A market that merely falls is not in this row: the lock counts execution against reference prices |
| Convert stablecoins back and forth while the lock is tripped | Either | The conversion tolerance times the measured book per window (1% on Ethereum and Base, 1.5% on Robinhood Chain); nothing when a feed is stale or missing, since the conversion is then refused |
| Raise the measured book at a refresh, through a weak-reference token's live quote | Either, with real money held in that pool | No funds by itself: the loss lock's room grows by the lock's percentage of the money held there, until the next refresh |
| Weak-reference tokens (v4-only, or a shallow pool) | Either | Buys, by swap or by a buy-side range: the weak-reference buy limit per window. Sales, by swap or by a range opened at a pushed price: up to the whole position, to a thief already holding that token on the pool's scale |
| Degen allowance | Either; withdrawal is home only | One allowance per window |
| Never-whitelisted holdings | Either | Up to 30% of each where the first-buy pool has history; all of it where it has none |
| Bridge fees | Either | The per-window fee budget |
| Hyperliquid | An agent key | The deposit allowance per window plus the balance there, within the signer's policy while it is intact |
| Approve their own Hyperliquid agent | Home, one delay unvetoed | The balance there, traded away, and the deposit allowance per window after it |
| Kraken | Either | The allowance per window, parked at Kraken; lost only with the Kraken login too |
| Gas allowance | Either | A week's gas per chain |
| Whitelist their own coin | Home, one delay unvetoed | The new-token limit per window at first; no cap after its first days |
| Add a router, factory, reference or feed | Home, delay unvetoed | Nothing beyond the rows above; a wrong feed loosens by the agreement margin at most |
| Plant a reference, remove the honest one, thin the planted one | Home, two delays unvetoed (three days each, running together) | The holding in that token, sold against a pool that no longer prices it. Each delay is alerted and skippable by one key |
| Blocking | Either (vault or third for the freeze) | No funds: a suspended key or both, zeroed allowances, tightened bands. Undoing takes two keys and the delay |
| Holding the main queue | Vault or third | No funds: every two-key action on that chain waits up to 30 days more, once. Three keys end it and re-arm it |
| Home and vault both coerced, or any two keys stolen | Two keys | Everything after the delay. The remaining key can hold them for 30 days, once; after that nothing stops them (accepted, 2026-12-23) |
| Compromised app at Safe creation | None | A planted module, unless the verifier page is used |
| The trading wallet held by the signer (story 27) | App access | As built: the unlisted-token budget per window, spent on a worthless coin; unlisted holdings sold for too little; listed tokens traded at about the fair price. Once the guard's checks are in the signer (phase 2b): the rows above that a trading key gets, as the signer applies them. Either way transfers go only to my listed addresses, and everything in the wallet is lost if the signer's own project is compromised, or under coercion, since I can change its lists or sign with the key directly |

Reading it: "Either" means the home key or the app key. An app hacker
gets the "Either" rows and the Hyperliquid row. A wrench attacker gets
every row, and cloud access also removes the signer's Hyperliquid policy.
A trojan's one substituted Ledger signature is worth any single home-key
row.

## Hyperliquid

13. **I can deposit to Hyperliquid with the home key, with no hop, under
    an allowance per window.** The Safe itself is the Hyperliquid account: the same Safe at
    the same address on HyperEVM, where the whole Zodiac stack is
    deployed, controls its HyperCore account through CoreWriter, scoped
    by Roles with no custom code. A deposit is the guard's `depositToHyperliquid`: a CCTP burn from the Base Safe with the recipient pinned to the Safe by the guard, which debits the allowance and refuses while paused (amended 2026-11-13), so it is a transfer between the owner's own addresses that the registry sees. It is the only way in: `depositFor` on HyperEVM is not a role call, since USDC could otherwise reach the HyperEVM Safe through the generic bridge and enter HyperCore uncounted (ADR-002 D15). Decided 2026-11-05,
    validated thoroughly on testnet before any live funds (ADR-001,
    Hyperliquid). The deposit allowance has the same window and controls
    as the degen one, because Hyperliquid trading has no guard: on a thin
    market a sale into a bid the attacker placed from their own account
    would turn the balance into an exit, under a wrench or a remote
    compromise alike. Residual: the Hyperliquid balance plus one allowance
    per window; story 14 carries the account's exposure.
14. **Trading on Hyperliquid needs no owner key; withdrawing back to my
    wallet needs the home key alone; leaving the Safe system needs two
    keys plus the delay.** API wallets (the owner's browser agent, the
    app key) trade and cannot withdraw by Hyperliquid's own rules. I
    approve an agent of mine with the home key alone, after the agent
    Delay's cooldown, which I or either away key can skip; the app
    renews its own agent, whose address is pinned in the policy
    (2026-12-15, ADR-002 D28; every approval was two keys through the
    Delay). The app's orders pass the
    signer's order policy, which carries a per-window loss counter. The
    role itself has no order action, and every CoreWriter payload it may
    send is checked by its version byte and action id, so an entry for
    one action cannot be used for another (ADR-002 D15). A withdrawal
    back to the wallet
    is a class transfer, a send asset to the USDC system address and a
    CCTP burn pinned to the Base Safe, all role calls between the
    owner's own addresses; after that, story 2. The account is never
    converted into a native multi-sig (Hyperliquid's rule: CoreWriter
    does not work for multi-sig users), and it has no key for the 2025
    conversion phishing to sign with. Residual: the account's funds depend
    on CoreWriter and on the HyperCore-to-HyperEVM USDC link, both
    Hyperliquid-operated, so the balance there is kept at trading size;
    CoreWriter actions are fire-and-forget, so the engine confirms each
    one through the precompiles and treats "not landed" as retryable; the
    pause does not reach Hyperliquid, so the app's freeze also cancels
    the open orders that could open or add to a position, and leaves my
    reduce-only stops and take-profits resting and the collateral under
    open positions in place; closing positions and bringing all
    collateral back is the separate exit (2026-12-23, story 29);
    and whoever holds the home key can approve an agent of their own,
    which trades the balance away after an unvetoed delay.

## Exchange

17. **I can deposit to my Kraken account with the home key alone, and so
    can the app, under an allowance per window.** The guard's
    `sendToExchange` transfers a token on the
    registry's Kraken list for that chain (USDC and ETH by default,
    extended by the home key at once, to stop a mistake rather than a
    theft) to the Kraken deposit address the registry pins for that
    chain, set by two keys through the delay. It counts against a
    per-window Kraken allowance with the Hyperliquid allowance's controls
    (ADR-002 D14): Kraken's global settings lock is on
    and the account's withdrawal destinations are only my bank and the
    Safes, but the lock does not stop trading, so a balance there can be
    traded away under coercion. There is no Master Key on the account, so
    the lock cannot be removed at once. Only on
    chains and for tokens Kraken accepts. Residual: the path is as safe as
    Kraken's lock and allowlist, which I keep on with a long unlock wait,
    and a pinned address is proved by a small test deposit before it is
    pinned; a wrench attacker can push one allowance per window to Kraken
    and no further.

## Venues

18. **I can trade any pool on any AMM or aggregator the policy
    whitelists, with the home key: Uniswap v2, v3 and v4, Aerodrome on
    Base, others as they come.** The guard checks the outcome of a swap
    against the token's reference pool, not the route, so the route is the
    engine's; a new AMM is a router entry, added by the home key after
    the whitelisting delay (ADR-002 D8), and a new pool kind a
    small adapter with its fork tests. Range orders work on every
    concentrated-liquidity manager the policy whitelists, v4's included,
    at any distance from the price on the favourable side; a range is
    only refused when it would be created across the price by more than
    the token's band (ADR-002 D24). A token whose only pool keeps no history, a Uniswap v4
    pool, can still be whitelisted with that pool as a weak reference: the
    guard quotes the real swap through it, hook included, and buys fall
    under one per-window weak-reference buy limit, which also covers a
    token whose every reference has gone shallow (ADR-002 D9, D6). A
    v3-style pool with too few slots of price history counts as a pool
    with no history, whether or not it answers at that moment; the app
    shows the slot count when I whitelist and offers to grow it, and the
    pool is a full reference one averaging period later (ADR-002 D10).
    Residual: my own minimum always applies; a weak-reference token has
    the floor but no band, so its sales are exposed to a thief who already
    holds that token on the pool's scale; a token with no supported pool
    stays on the degen path and trades
    on my minimum, the floors and the allowance alone.
19. **Before I sign a trade, I see the amounts I expect to receive and the
    tolerance, and the trade reverts if the Safe gets less.** The app
    looks prices up, shows the amounts, and passes the minimum to the
    guard, which enforces it on the outcome. The amounts I see come from
    the app: a home-key trade is a role call signed by my Ledger's own
    account and the balances change on the Safe, so Rabby's simulation
    shows no amount for me, and with the contracts unverified it decodes
    no parameters. The app simulates the call at the Safe's level and shows me the Safe's balance changes before I sign, as Rabby does for my own wallet; the bar is Rabby with a Ledger, blind-signed, and this meets it (owner, 2026-11-12). I trust the app's amounts after the testnet soak and small live amounts, Zodiac Pilot gives a Safe-level simulation where
    it supports the chain, and a clear-signing descriptor would put the
    input and the minimum on the Ledger's screen once Ledger's registry
    accepts it (low priority). Verifying the contracts' source, so that
    Rabby and the explorers decode the calls, is back on the roadmap for
    go-live (owner, 2026-11-25). For the engine's own trades the minimum is
    the engine's own; the signer does not second-guess it. Residual: a
    minimum is as honest as whoever sets it, which is why the floor and
    the band exist for a stolen home key or a compromised executor
    (story 24), and the limits bound what either can do where there is no
    band.

## Operations

15. **I can replace a contract (the guard, the registry, the approver)
    with two keys plus the delay.** The addresses
    are immutables in the guard and conditions in Roles, so a replacement
    is a new deployment plus a policy change through story 2's path;
    three keys are never required. A router that changed is a registry
    entry, added by the home key after the whitelisting delay (amended
    2026-11-25, ADR-002 D8). Residual: a new registry starts with empty
    lists and fresh counters.
16. **The policy in force is what the fork suite proved.** Every allowed
    call passes, every must-fail call reverts, on every chain, on every
    change and on a schedule; a policy change ships with its tests.
20. **The app key never runs out of gas unnoticed, and refills itself
    within a weekly allowance.** The Safe holds some native for gas, which I keep topped up by
    hand like any of my wallets. The app key draws its gas itself (owner,
    2026-11-25, reversing 2026-11-13, for a public release), and I can
    send the same transfer with the home key: a plain native transfer to
    the app key's address, scoped in the trader role with a weekly
    allowance the contract checks (ADR-001, the app's key). The app still
    warns me when the balance is low. Raising or lowering the allowance,
    or re-pinning the address, is story 2's path. Residual: a week's gas
    allowance per chain, added to what a stolen home key or a compromised
    app takes; while the signer is intact a compromised app can only burn
    it as fees.
21. **I can create the whole system on a new chain from the app, and
    check it before I fund it.** The app drives
    multisig-ops' versioned setup plan step by step, each step one
    signature with the key it names. At the first creation my three keys
    are at hand: the Safes are created at their
    final thresholds, the funded Safe is born with its Delay through the
    bootstrap contract, and enabling Roles and the approver and applying
    the policy is one 3-of-3 transaction per chain. A chain added later
    needs two keys, not three: anyone deploys the Safe at the same
    address, home and vault queue one batch, and it waits three days on
    an empty Safe (ADR-002 D19). Residual: the address is tied to my
    original three owners and the creation-time contracts for good, and
    only chains where every address in the creation data holds the
    expected code qualify; checking the result is story 26.
26. **I can verify a new Safe without trusting the app.** A standalone
    read-only verifier page, hosted apart from the app, run once per Safe
    and per chain added: I enter the Safe address and my own values, and
    it reports pass or fail on the owners and thresholds, the exact
    module list, the code behind every module and custom contract, the
    Delays, the role members, the registry's lists, pins and limits, every
    input the plan's hash does not cover (my owner addresses, the app
    key's address, the Kraken address, the limits), and that no key has
    code on it. It shows the expected setup transaction hash to compare on
    the Ledger (ADR-002 D21). Residual: it has to be used; a compromised
    app at creation plants a module that waits until the Safe is funded.

27. **A trading wallet the signer holds trades within the signer's rules,
    and pays out only to me.** A wallet whose key the signer keeps, first
    for selling a token by a TWAP before the multisig exists, later for
    degen activity from a plain wallet, buying included (portfolio-tools'
    `kms-eoa` account; not sell-only, owner 2026-11-26). The signer signs
    for it only an exact approval to a listed router, a swap through a
    listed router with the wallet as recipient, and a transfer to an
    address on the wallet's destination list. A token on the signer's list
    trades at no worse than the signer's own quote less a tolerance; a buy
    of any other token counts against a per-window budget. I change the
    lists and the budget in the signer, not in the app (ADR-002 D26).
    These checks are the guard's, mirrored off chain for this wallet
    alone; they are not used for the Safe. **Decided on 2026-12-23
    (ADR-002 D30), not built yet:** this lighter policy is replaced by
    the same trading checks the Safe gets from the guard, applied by the
    signer when it signs: the floor, the band against the short average,
    the feed check, weak references, the loss lock, the buy limits, the
    allowance and the freeze, with the same refusals, so that I can test
    the whole trading experience with this wallet. The signer checks
    before the transaction is sent and the guard inside it; where that
    differs (no fallback inside the transaction, a pending transaction
    counted at its worst case until its receipt is read) is ADR-002
    D30's table. What I say above is what is in force until then. No rule can strand what the
    wallet holds: a transfer of any token to a listed destination is
    always signed, whatever the lists, the quote and the budget say,
    within a fee bound of its own (an approval is set back to zero only
    for a spender the signer knows: ADR-003 sections 5 and 6,
    2026-12-10), and if the signer itself fails I can sign with the key
    directly from my own cloud identity, or use the seed.
    Residual: nothing on chain bounds this wallet, so a compromised app
    can spend the budget on a worthless coin each window and sell unlisted
    holdings for too little, and a compromised signer project, or
    coercion, takes all of it. The wallet has a seed, shown to me once
    when I create it and never again, so I can restore it in any wallet
    if the cloud account is lost; a trojan in my browser at that moment
    takes the wallet, and so does a compromised app, since the app serves
    the page that makes the seed (accepted, 2026-12-10: it is the trust a
    browser wallet without a hardware key asks). A listed token is checked
    against its pool's live price, which whoever controls the engine can
    push first. A listed token is swapped only against its pool's other
    asset; an unlisted token is swapped for a stablecoin or ETH, or
    straight for another unlisted token, and only a buy with a
    stablecoin or ETH uses the budget. A buy that reverted gives its
    budget back (2026-12-15, ADR-002 D27). A stuck transaction is retried with
    higher fees up to a ceiling, then shown to me with a cancel (ADR-003);
    that holds for a slice's approvals as for its swap, and the app can
    read from the signer everything it ever signed for a slice, so a
    slice is never planned again before the chain has settled it
    (2026-12-23, ADR-002 D33: as first built an approval's fee could not
    be raised).
    I fund it only with what I am trading.

28. **One key kept away from home can hold every two-key action for a
    month, once; it cannot stop one for good.** (Owner, 2026-12-23;
    ADR-002 D31.) Replacing a key takes two keys and the delay, and no
    single key can prevent that indefinitely. The vault key or the third
    key, alone, invokes the emergency hold on a chain: for 30 days
    (2,592,000 seconds) nothing on that chain's main Delay executes, a
    withdrawal, a key replacement, a limit raised and a freeze cleared
    alike. Entries stay queued and their own clocks keep running; an
    entry that expires meanwhile is queued again, which the app proposes
    three days before the hold ends. The hold can be invoked once per
    Safe and chain: a hold-used bit is set, and while it is set no key
    invokes again, whichever key, whatever was requeued, whoever was
    replaced. Only my three keys together clear the bit, which also ends
    a running hold. Two keys can drop a queued entry at once, which is
    my answer to an entry I was made to sign. Three keys still withdraw
    directly, hold or no hold (story 1). Residual (accepted): two
    compromised keys take everything once the hold and the cooldown are
    over; before 2026-12-23 my third key could refuse them for as long
    as I kept watch. The hold is a new small contract of ours between
    the Delay and the Safe, in the audit.
29. **Freezing a key, stopping my orders and getting out are three
    separate actions, and none of them cancels my protection.** (Owner,
    2026-12-23; ADR-002 D34.) A freeze suspends the trading key I doubt,
    at once, with any key; the other trading key keeps working. So with
    my Ledger stolen, the app goes on running my stops and take-profits;
    with the app in doubt, I sign a stop that has fired, or an exit,
    with my Ledger. Orders resting on a venue need no key: a range order
    keeps filling and stays collectable, and a Hyperliquid reduce-only
    stop or take-profit stays on the book. Closing positions into
    stablecoins is its own action, signed by a key that is not
    suspended, never a side effect of a freeze. When I freeze, the app
    asks since when the key is in doubt and holds, for my review,
    protective orders armed or changed after that; older ones run on.
    Residual (accepted): with both trading keys suspended nothing can be
    sold until two keys clear the freeze after the delay, or three keys
    act; an order signed before the freeze, on the trading wallet or on
    Hyperliquid, can still execute; the app's record of what I
    authorised does not help if the server itself is compromised, which
    is why suspending the app key stops its sales altogether.
30. **With the loss lock tripped I can still move from one stablecoin to
    another, at a price I can trust.** (Owner, 2026-12-23; ADR-002 D37.)
    The swap must return at least what Chainlink's USD feeds say the
    amount is worth, each stablecoin at its own price and neither
    assumed to be a dollar, less a tolerance (1% on Ethereum and Base,
    1.5% on Robinhood Chain). So I can leave a stablecoin that is losing
    its peg at what the market pays for it. The prices count only when
    both feeds are fresh (their heartbeat plus ten minutes), the
    sequencer is up where the chain publishes that (Base), and the feeds
    agree with the pool's own average. Residual: when a price is missing
    or stale the conversion is refused, never done at the pool's price;
    I can then sell the stablecoin into ETH, or wait. Conversions under
    a tripped lock are capped at one turn of the book at the tolerance
    per window. Robinhood Chain publishes no sequencer feed, so after an
    outage there a feed can be stale inside its heartbeat; the check
    against the pool's average is what covers it.
31. **I can remove a reference with the home key alone when the token
    keeps another strong one.** (Owner, 2026-12-23; ADR-002 D36.)
    Through the whitelisting queue: three days, an alert, and any one
    key can skip it. The registry checks when the removal executes that
    a full reference remains, with a price history, from a listed
    factory, at least three days old, and as deep as the token's
    protection needs; a removal that would leave only a weak or shallow
    reference, or none, reverts there and stays two keys through the
    main Delay. Residual (accepted class, as for a coerced
    whitelisting): whoever holds the home key through two unvetoed
    delays can plant a pool as a reference, remove the honest one and
    thin their own.
32. **A paper order is checked as its live twin would be.** (Owner,
    2026-12-23; ADR-002 D38.) Paper mode names the account the order is
    meant for and uses that account's routes, lists and limits; a paper
    fill uses up paper room as a real one would use real room. For the
    trading wallet the signer evaluates the paper request with the code
    that checks a live one, against a paper ledger kept apart from the
    live nonces and budgets, and makes no signature. A route the wallet
    could not send is shown as a comparison and never counted as a fill.
    Residual: paper mode cannot show how long inclusion takes, what the
    fee market does, or how other traders react to the order.
