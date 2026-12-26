# ADR-001: Wrench-resistant self-custody for a trading book — Safe + Roles on EVM and on HyperEVM as the Hyperliquid account, a hardware key for the app

**Status:** accepted as the design (owner, 2026-10-24); amended 2026-11-02 to
scope CLMM range orders into the trader role; amended 2026-11-04 (owner):
one funded Safe per chain, the guard contract decided in front of every swap and
range-order open, the CoW presets out of the role; amended 2026-11-05 (owner):
the token registry behind a whitelisting Delay the home key alone can queue on,
and the approver module; amended again 2026-11-05 after the owner's user
stories (`docs/stories.md`, the spec this design is measured against):
three owner keys, 3 of 3 direct and 2 of 3 through the Delay, a wide
band on sales, the whitelisting attack accepted at a three-day cooldown (both
Delays configurable, three days by default), a pause flag; decided 2026-11-05 (owner): the Safe is the Hyperliquid
account, validated on testnet before live funds, the native multi-sig out; amended 2026-11-12 (owner): a weekly gas allowance for the app key as a Roles allowance, the Safes created at their final thresholds from a published setup plan with all three keys at hand, the app's Safe-level simulation before every signature; amended 2026-11-25 (owner) after the security review recorded in [ADR-002](002-security-review.md): the swap floor with its fallback, one-sided bands by depth against a short average, the price-feed check, the loss lock and the measured book in place of the whitelisted notional, references that add and never replace, the factory list, weak references, the one-key veto and pause, the bootstrap contract and the verifier page, the live key and signer in their own project; nothing built yet. Solana is
**proposed**, not decided (last section). Amended 2026-12-23 (owner, ADR-002 D30 to D39): the one-key skip on the main Delay becomes a 30-day hold invoked once, with a two-key drop; the pause becomes a suspension per trading key, with the exit a separate action; a reference is removed by the home key through the whitelisting Delay when another strong one remains; stablecoin conversions stay open under the loss lock at Chainlink's prices; the trading wallet meets the guard's trading checks through the signer. None of these is built: `docs/roadmap.md` says which phase builds each. Every "verify" line below is a
testnet or fork step that precedes real funds.

## Context

The owner trades on-chain (EVM chains including Robinhood Chain, which is a
hard requirement, and Solana), on Hyperliquid, and through a brokerage, from a
Ledger used through Rabby. The threat this design answers is the wrench attack:
someone at the owner's home forces the owner to sign. Today one key at home
moves everything.

The requirements, as stated:

1. Moving funds off the wallet to any other address needs **two keys**: one at
   home, one in a bank vault.
2. Trading on DEXs, bridging, depositing to Hyperliquid and withdrawing from
   Hyperliquid back to the wallet need **the home key only**.
3. The app (the portfolio tracker's execution engine, running on GCP) executes
   stops and strategies **without the owner signing**, with trading permissions
   and **no ability to withdraw**.
4. Robinhood Chain is non-negotiable and the exposure there cannot be capped.
5. First and foremost for the owner's own use; possibly a business later.

Facts the design rests on (checked 2026-10-23/24, sources in the owner's
session notes):

- Safe is live on Robinhood Chain; the Zodiac Roles 2.1.1 and Delay 1.1.1
  mastercopies are deployed there at their canonical addresses (the owner
  confirmed non-empty bytecode; re-read from the chain 2026-11-12: the Safe 1.4.1 stack, the singletons, the proxy factory, MultiSendCallOnly and the fallback handler, the ModuleProxyFactory, the MultiSend unwrapper, Roles 2.1.1 and 2.1.0, Delay 1.1.1, both singleton factories, Permit2 and Multicall3, all at their canonical addresses, so nothing needs deploying there before the Safes). The Zodiac app, its subgraph and the Pilot extension do not list the chain yet.
- Zodiac had two bugs this year: the June 2026 ERC-1271 authorization bypass
  (Roles 2.1.0 / Delay 1.1.0; exposed only setups where a *Safe* was a role
  member or an enabled module; patched 2.1.1 / 1.1.1 on June 19) and a
  MultiSend-unwrapper bypass (needed an existing role member; fixed, the app
  migrates). Roles v3 is audited (Oct 2026) but unreleased. On 2026-11-16 a
  Safe lost about $6.4M through its Roles module with no contract bug: its
  role scoped ParaSwap swaps on the beneficiary and the output token but
  left the `executor` field open, the address that receives the input
  tokens to carry out the trade, so the role's key named its own wallet
  there and kept the input (The Defiant, disco_trooper's analysis). A
  calldata-scoped permission is only as complete as the list of fields
  that can move funds; this design's answer is below (the guard checks
  the outcome on the Safe's balances instead of the route's fields, and
  every call that stays a direct role call is scoped field by field).
  The security review of 2026-11 found the outcome check alone was not
  enough either: judged against the band, a route through the caller's
  own contract returned exactly the band's minimum and kept the rest, so
  the guard now also holds every swap to what the reference pool would
  pay (ADR-002 D1).
- Hyperliquid has two permission levels only: the account key (everything,
  including `withdraw3` to any destination) and API wallets (trade only, no
  withdrawals or transfers). Its native multi-sig applies the threshold to
  **every** action of the account, trading included. Deposits are credited to
  the sending address, which must be able to sign Hyperliquid's EIP-712
  actions (ecrecover; a Safe cannot). Amended 2026-11-05: since 2025
  HyperEVM's CoreWriter system contract lets a contract act for its own
  address on HyperCore, so a Safe at the same address on HyperEVM holds and
  controls that account; the Zodiac stack, Safe 1.4.1 and CoreWriter have
  bytecode on HyperEVM at their canonical addresses (read from the chain).
  Hyperliquid's own docs: CoreWriter does not work for native multi-sig
  users, and multi-sig users should not interact with HyperEVM.
- Uniswap v2, v3, v4 and UniswapX are live on Robinhood Chain; the v3
  SwapRouter02 takes the recipient as a plain struct field; the Universal
  Router (v4) takes nested command bytes. The canonical Universal Router
  address there has changed three times this year.
- Cloud KMS signs secp256k1 (EVM, Hyperliquid) and Ed25519 (Solana) in an
  HSM; the private key never leaves it.

## Decision

### EVM chains (Ethereum, Base, Robinhood Chain; Base is the hub)

- **One funded Safe per chain, at the same address on every chain** (amended
  2026-11-04: the earlier vault Safe is dropped; all on-chain capital is
  trading capital, so there was nothing for it to hold apart, and its
  isolation from module bugs protected an empty account. Under construction
  (b) below a second Safe still exists per chain as the Delay's queuing
  module, but it holds nothing, so the isolation argument does not come
  back with it: one Safe holds funds either way). Three owners, all the
  owner's: the home Ledger, the vault key (the one in the bank vault) and
  a third key kept **off-site** (never a second home device: home alone
  must not reach any threshold). **Threshold 3 of 3** on this Safe: the
  direct path is the break-glass, with no module between the three keys
  and the funds (decided 2026-11-05, the owner-path bullet below). The
  Zodiac **Roles** modifier and the **Delay** modifier are enabled on it;
  the everyday two-key path goes through the Delay. The whole book
  sits behind the modules, so a Roles bug reaches all of it; the
  mitigations are the pinned versions, members that are EOAs never Safes
  (the June 2026 bug's shape), the security page watched, the per-window
  limits and allowances, and the guard below in front of every trade. "The trading
  Safe" below means this one Safe.
- **One role, "trader", two members:** the home Ledger's EOA and the app's
  KMS key. What the role allows, and nothing else: calls to the guard
  (swaps and range-order opens, on the whitelisted path or the degen path as
  the registry says; bridges of a held token to the Safe's own address on
  a listed chain; Hyperliquid deposits to the Safe's own account under the
  deposit allowance; deposits to the owner's Kraken account under the
  Kraken allowance; the guard delivers everything else to the Safe, next
  bullets; its approvals are the approver module's and need no role
  call); closing a range position on the position manager with the
  proceeds pinned to the Safe; the registry's narrowing calls (removing a
  token, lowering a limit, tightening a band, suspending a trading key); on
  HyperEVM, the CoreWriter actions the Hyperliquid section lists, each
  scoped by its whole payload, with no order action and no `depositFor`
  (amended 2026-11-25, ADR-002 D15); and the app key's gas, a native
  transfer to the app key's own address under a weekly Roles allowance,
  which either member may send (amended 2026-11-25, ADR-002 D22; the gas
  bullet in the app's key section). Nothing else the role allows sends
  funds to an address that is not the Safe's own (amended 2026-11-05: the
  Hyperliquid deposit hop, the one such transfer, is gone with the native
  multi-sig; amended 2026-11-06: the Kraken deposit is the one that
  remains, an exit only into another vault of the owner's, and under its
  own allowance since 2026-11-25, ADR-002 D14). **Three smaller roles sit
  beside it** (amended 2026-11-25): the home key's own role
  (`withdrawAllowance`, adding a reference, extending the Kraken token
  list, removing a reference where another strong one remains, and
  skipping entries on the whitelisting Delay); the **veto
  role**, whose members are the vault key and the third key, scoped to
  skipping entries on the whitelisting Delay and the agent Delay and to
  invoking the emergency hold on the main Delay, once (ADR-002 D16,
  amended 2026-12-23 by D31: it no longer skips on the main Delay); the
  **drop role**, whose one member is the 2-of-3 Safe, scoped to skipping
  entries on the main Delay (D31); and the **pause role**,
  the vault key and the third key, scoped to the registry's suspensions
  (ADR-002 D18, D34). The
  token set, the per-pool parameters and the limits are the registry's,
  not Roles conditions
  (amended 2026-11-05: Roles scopes calls per target address and cannot
  scope "approve on any token", so a token set in Roles would make every
  whitelisting, and every sale of a degen token, a Roles change). An approval
  to any other spender, a call on a token contract outside those, and a
  transfer to any other address, is not a role call: it needs two owners.
- **The guard (decided 2026-11-04): one contract in front of every swap and
  every range-order open.** Roles conditions compare calldata and cannot
  see a price, so a compromised engine could trade through a thin or
  manipulated pool: move the spot price with a flash swap, swap or mint
  single-sided against the moved price, swap back through it, all in one
  bundle. The guard derives the bounds on-chain instead of trusting the
  caller's parameters:
  - **The minimum is the caller's; the floor and the band are the guard's**
    (owner, 2026-11-09; amended 2026-11-25, ADR-002 D1 and D3). The app
    looks prices up off-chain, shows the
    owner the amounts it expects to receive and the tolerance, and passes
    the minimum to the guard, which enforces it on the outcome. That is
    the primary check, and it is strong wherever the caller is honest.
    What the owner sees before signing comes from the app (corrected
    2026-11-12): a home-key trade is a role call signed by the Ledger's
    own account, and the balances change on the Safe, so Rabby's pre-sign
    simulation shows a contract interaction with no amount for the signer,
    and with the contracts unverified for now (verifying the source is
    back on the roadmap, for go-live: closed source hides names, not
    policy, ADR-002 Measurements) it decodes no parameters either. The owner accepts that, with one requirement on the app (owner, 2026-11-12): before every home-key signature it simulates the role call at the Safe's level and shows the Safe's balance changes, what Rabby's simulation shows for a plain wallet; the bar the product is held to is Rabby with a Ledger, blind-signed, and this meets it, with the backend (a simulation RPC or a local fork) chosen by the developers when the tracker's custody screens are built, never a choice shown to the user. The simulation is the app's, so it shares the app's residual below; the app's amounts are trusted after the testnet soak and small live amounts, Zodiac Pilot gives a Safe-level simulation on the chains it supports, and a Ledger clear-signing
    descriptor (ERC-7730) would put the input and the minimum on the
    hardware screen once Ledger's registry accepts it, low priority, back
    of the roadmap. Until then the floor and the band on chain are what
    catch a tampered minimum, within the bounds a stolen home key has (the
    value-at-risk table in `docs/stories.md`); for the engine's own
    trades the minimum is the engine's own, with no off-chain second line
    (the signer's price check of an earlier draft is dropped as a
    duplicate, 2026-11-10; the signer's section below says what it keeps).
    What a caller-supplied minimum cannot defend against is the caller
    being the attacker: a compromised executor or a stolen home key
    setting it to zero and choosing the route. For that the guard keeps
    two checks of its own on every swap of a token that has a reference:
    the **floor**, what the token's reference pool would pay right now for
    this size (the swap sub-bullet below), and the **band** against the
    reference price (next sub-bullet). "Reference pool" is what earlier
    text called the backstop pool. The outcome check against the band
    alone, as first written, left the band itself as a skim on every swap
    (ADR-002 D1).
  - **The reference price is a short average, and the band is one-sided
    and set by depth** (amended 2026-11-25, ADR-002 D3). The reference
    price is the reference pool's time-weighted price over the
    **averaging period**, read through a small adapter for the pool's
    kind, never a spot price, which is what an attacker moves inside one
    block. A band is a floor on what a sale returns and a ceiling on what
    a buy pays: selling above the reference or buying below it is never
    refused. The sale band is 10% for a deep reference pool and 30% for a
    thin one; the buy band is half the sale band (accepted by the owner,
    2026-11-26; the reasons are in ADR-002 D3). The registry picks the tier from the depth it
    measures at whitelisting, and the threshold between tiers is a
    registry parameter, $100,000 of depth inside a 10% sale band by
    default (owner, 2026-12-01, ADR-002 D3). The two tiers are two named settings, **conservative**
    (the deep values) and **fast** (the thin values), and the tier the
    registry picks is only the default: the owner may give a token the
    other one (owner, 2026-12-01, ADR-002 D3). Tightening a band takes one key, at once; widening
    takes two keys through the Delay, so moving a token to conservative is
    the first and moving it to fast is the second. The averaging period is 20 seconds
    on Base and 60 on Ethereum for deep pools, 10 and 30 for thin ones;
    Robinhood Chain uses Base's values, kept after it was measured (accepted by
    the owner, 2026-11-26). Periods are in seconds, since a v3-style
    pool's history ticks once per second and Robinhood Chain's blocks are
    about 0.1 seconds. These were starting defaults until the
    measurement in the quant-research repository; the owner confirmed the
    bands on 2026-12-01 (ADR-002 D3), and the periods stand.
    What the band costs the owner: a sale waits when the price is more
    than the band under the short average. The wait is at most the
    averaging period once the price has stopped falling; it lasts longer
    while the price keeps falling by more than the band inside each
    period, or while the order's own slices push the pool (qualified
    2026-12-23, ADR-002 D35: the periods stay, no key can bypass the
    check, and the engine resizes and retries a waiting sale). One
    trade's own price impact is capped at the band, so a
    larger dump is split. The band has no memory: each trade is judged
    alone, against an average that already holds the trades before it, so
    an order sliced over minutes or hours meets the band slice by slice;
    what adds up over days is the loss lock's total, in dollars. (This replaces the 2026-11-05 rule of a wide 30%
    band on every sale over a window of minutes, with loose buy-side
    defaults.) The rate is composed
    through the pricing path when the reference pool's quote is not the
    trade's other token (owner's question, 2026-11-10): a coin whose
    reference pool is quoted in a tokenized stock is priced as the coin's
    time-weighted price in the stock times the stock's time-weighted price
    in USDC from the stock's own reference pool, and so on to the trade's
    input token, at most two hops, each hop a free-oracle pool of a
    whitelisted token that clears its own depth floor; the route the
    trade takes is still irrelevant, only the amounts in and out are
    checked. The band applies to the composed
    rate, so it is set per token with the hops in mind. Only kinds with a **free
    oracle**, a time-weighted price the pool maintains itself as part of
    its normal operation, are built as references with history: Uniswap v3 and its forks (Aerodrome
    Slipstream, PancakeSwap v3) through `observe`; Aerodrome and Velodrome
    v2-style pools, volatile and stable, through their built-in
    observations (`quote` over the pool's samples, reserves for the depth,
    the stable curve's math for the band); Algebra pools through their
    oracle plugin. To verify on a fork: Aerodrome's v2-style oracle
    samples every 30 minutes, so it may not give a short average, and a
    token whose only reference is such a pool would keep the wide band.
  - **Where a trusted price feed exists, it is checked too** (amended
    2026-11-25, ADR-002 D4). Only feeds the oracle network itself updates
    on chain are used (Chainlink's standard data feeds); a feed that needs
    the caller to attach a signed price is not, since a thief would leave
    the price off. While the feed is trusted, the check is one-sided at
    3%: a sale is refused if the pool's current price is more than 3%
    below the feed, a buy if it is more than 3% above, and the band is
    measured against the feed instead of the short average. The feed is
    trusted only while it is fresh and agrees with the reference pool's
    own short average within the agreement margin (3%, accepted by the
    owner, 2026-11-26); that one test is two-sided, because a feed reading
    far too low would otherwise loosen the sale check. Otherwise the swap
    falls back at once to the short-average rule, so a stale or paused
    feed never blocks a trade. Trusted networks are a per-chain registry
    list, Chainlink by default, changed by two keys; assigning a feed to a
    token takes one key plus the whitelisting delay. A feed does not
    remove the band for majors: on 2025-10-10 the Ethereum pools sat 5 to
    10% under the feed for about 20 minutes, and trades execute at the
    pool's price (ADR-002, Measurements). On Robinhood Chain the feeds
    are Chainlink's, one per stock token on a 24/5 basis, so nights,
    weekends and corporate-action pauses fall back by themselves. Their
    proxies are published by Chainlink and answer on chain (read
    2026-12-23; "Chainlink feeds" below); Chainlink publishes no
    sequencer-uptime feed for that chain, and the guard's adapter
    reading each feed is still to run on a fork.
  - **References: chosen at whitelisting, added by re-pointing, never
    replaced** (owner, 2026-11-10 and 2026-11-11; amended 2026-11-25,
    ADR-002 D7 and D8). The reference pool is chosen at whitelisting, by
    the owner from the app's proposal: the app scans the token's pools on
    the chain, keeps those of the free-oracle kinds, measures each one's
    depth in stable terms through the pricing path and proposes the
    deepest that clears the absolute floor; the owner confirms it in the
    whitelisting screen, and the pool and its kind are written into the
    registry entry with the whitelisting itself, so the home key sets it
    after the cooldown. The registry's add checks on chain, when the Delay
    executes it, that the pool comes from a **listed factory** (so it is a
    real pool of that kind, not a contract imitating a pool's read
    functions, which nobody can trade against and arbitrage does not
    discipline), that it holds the token against a quote with a pricing
    path, that its depth clears the absolute floor, and that its oracle
    answers for a full averaging period. Depth is measured averaged over
    the same period as the price (a v3-style pool records time-weighted
    liquidity in the same oracle), not at the instant, since instant depth
    can be added for one transaction. Known factories are set at creation;
    adding one takes one key plus the whitelisting delay, and the entry
    can be queued with the token's whitelisting right behind it. A token
    can have up to three references (accepted by the owner, 2026-11-26).
    **Re-pointing adds a reference**: one path for every case,
    the home key alone, after a delay that is a per-chain parameter, one
    hour by default, with the same checks made on chain when it activates,
    and no continuity check against the older reference's price. Removing
    a reference takes two keys through the Delay, with one exception
    (owner, 2026-12-23, ADR-002 D36): **the home key alone removes one,
    through the whitelisting Delay, when another strong reference
    remains.** The registry checks the condition when the entry executes:
    a reference is left that is a full one (a pool with a price history,
    not weak and not sale-only), from a listed factory, answering for a
    full averaging period, active itself for at least the whitelisting
    cooldown, and deep (by time-weighted depth measured then) if the
    token has a deep reference today; and the token's band setting does
    not loosen. Otherwise the entry reverts and the removal stays two
    keys through the main Delay. The removal waits the whitelisting
    cooldown, alerts when queued, and either away key or the home key can
    skip it. What it leaves open: the reference that remains can be
    thinned afterwards by whoever funded it (the value-at-risk table's
    row). Checks use the strictest
    of the deep references. When no reference is deep, a sale is still
    checked against the deepest one at the wide band, so a whitelisted
    token is never sold on the caller's minimum alone, and a buy counts
    against the weak-reference buy limit (next sub-bullet) instead of
    being refused. The app alerts when a reference pool's depth falls
    under the floor. (The 2026-11-10/11 rule let a re-point replace the
    reference, on the reasoning that bots would drain a mispriced pool; it
    did not cover a pool funded at the fair price, activated, then thinned
    and dragged for the price of dust, after which a sale still went
    through against it. ADR-002 D7.)
  - **Weak references: a pool with no history, or a shallow one** (amended
    2026-11-25, ADR-002 D9 and D6). A Uniswap v4 pool keeps no price
    history, so it has no average. It can be a **live-quote-only
    reference**: the guard simulates the real swap through the pool, hook
    included, so whatever the hook does is in the quote and no hook list
    is needed. Such a token has the floor but no band, so a push of the
    pool is not capped and the loss lock cannot see it. What compensates:
    every buy of a weak-reference token counts against one per-window
    **weak-reference buy limit** per chain, and pushing the price down
    before a sale takes token inventory on the pool's scale, so sales
    carry no limit. The same buy limit covers a token whose every
    reference has gone shallow. Stock tokens get the full check during
    market hours, the feed plus the v4 quote. A token with no pool of any
    supported kind stays on the degen path, under the allowance. Kinds
    that would need a keeper of ours to have a history (Uniswap v2 pairs
    through their cumulative accumulators against registry snapshots;
    Uniswap v4 pools through sampled observations) are **not built**: the
    block-by-block sampler sits at the back of the roadmap, with an
    enclave-run oracle of our own recorded there as the off-chain
    alternative. (This replaces the 2026-11-10 rule that a token with no
    free-oracle pool cannot be whitelisted, and the rule that refused a
    buy outright while the reference pool was under its floor.)
  - **A swap checks the outcome, not the route, and never returns less
    than the reference pool would pay** (amended 2026-11-25, ADR-002 D1,
    D2 and D8). The guard accepts the swap only if the transaction was
    sent directly by a listed role key whose address has no code on it
    (the **direct-sender rule**: `tx.origin` is a listed key and has empty
    code), so the swap is the whole transaction and no flash loan fits
    around it. It simulates what the token's reference pool would pay for
    this size, taking the best quote across the token's deep references:
    that is the floor. It pulls exactly the input from its caller, the
    Safe, under an approval the approver grants for exactly that amount,
    approves exactly that amount to a whitelisted router or aggregator,
    and calls it with the calldata the caller supplies. If its balance of
    the output token grew by less than the floor, less a small tolerance
    that is a registry parameter, it undoes the route and swaps through
    the reference pool itself, in the same transaction. It then requires
    that what it holds clears the caller's minimum and the band;
    everything that came back, output and unspent input,
    goes to the Safe, and anything short reverts. The route is the
    engine's business, so every AMM a whitelisted router reaches is
    tradable: Uniswap's Universal Router for v2, v3 and v4 (hooked pools
    included, since what matters is what came back), Aerodrome's routers
    on Base, an aggregator (1inch, Odos, KyberSwap, 0x) spanning all of
    them. Routers are added by one key plus the whitelisting delay (was
    two keys), which is safe on two conditions the guard keeps: the Safe
    never holds a standing approval to the guard while it calls out, and
    the guard refuses outright to call the registry, the approver, Permit2
    or a position manager, since a fake "router" that is really one of
    those would be called with the guard's own privileges. The calldata
    can spend only the amount approved for this call, the guard holds
    nothing between calls, and a route that sends the output anywhere but
    the guard gets the fallback or fails the check. The direct-sender rule
    applies to swaps and range opens only: pausing, closing a range, the
    allowance withdrawal and every two-key or three-key path do not depend
    on it, so a key with code never locks funds, and the code is always
    removable (the key signs a new authorization pointing at the zero
    address). It rules out gas sponsorship through a relayer and
    smart-account role members, by design.
  - **A range open** mints a single-sided position whose range lies on the
    correct side of the pool's current price and of the reference price,
    where the token has a reference with history, with the minimum equal
    to the amount offered (a range the price has
    already entered reverts), the NFT to the Safe, on any
    concentrated-liquidity manager the registry whitelists: Uniswap v3's
    and its forks' position managers (Aerodrome Slipstream among them),
    and Uniswap v4's PositionManager, whose command bytes the guard builds
    itself with the recipient pinned, so Roles never needs conditions on
    them; on v4 the guard also does the close, since a direct role call
    cannot scope those bytes. The earlier rule that the range sit within a
    few tick spacings of the price is gone for every token (amended
    2026-11-25 and 2026-11-26, ADR-002 D24): there is no distance rule on
    the favourable side, since a resting order far from the price is a
    valid order. What stays is the check on the unfavourable side, that a
    range is not created across the price: against the pool's price by
    construction, and against the reference's short average, where it
    has history, by more than the token's band. What a range gives up
    against the average inside that band counts toward the loss lock at
    the open (the owner's idea of a small tolerance, 2026-11-26; the
    mechanics accepted 2026-11-27). On a weak-reference token only the pool's price is
    available, so a key holder who pushes the pool first can open a range
    at a false price; that is the exposure already recorded for these
    tokens. A buy-side open counts against the new-token and
    weak-reference buy limits as a buy by swap does, for the amount
    offered (accepted by the owner, 2026-11-27). The direct-sender rule
    applies as for a swap. A hooked v4 pool is whitelisted for range
    orders only by two keys after a look at the hook, since a hook can
    touch position liquidity; for swaps the outcome check makes the hook
    irrelevant. Pools with no concentrated liquidity (v2 pairs, Aerodrome
    volatile and stable) have swaps only.
  - **A bridge** (2026-11-05; amended 2026-11-25, ADR-002 D13) pulls a
    held token, whitelisted or not, and calls a whitelisted bridge with
    the destination pinned to the Safe's own address on the other chain.
    **Pinning the recipient is not enough**, so the guard builds every
    bridge call itself and fixes, per bridge: the recipient is the Safe;
    the output token comes from a two-key token-and-chain mapping in the
    registry; the destination chain is on a two-key list (the chains where
    the Safe is set up); the output is at least the input less a capped
    fee, a registry parameter per bridge; the depositor, the refund
    address and any cancel authority are the Safe; no exclusive relayer;
    an empty message. On top, a per-window **bridge-fee budget** per
    chain, wide by default so the owner never meets it outside an attack:
    lowering it takes one key, raising it two keys through the Delay. The
    reasons: Across lets the depositor choose the output amount and repays
    the relayer the input, deBridge has the same shape plus an uncapped
    affiliate fee and a cancel authority, and a thief could bridge back
    and forth, filling the transfers themselves and keeping the fee each
    time. Bridges stay a two-key list, and only a bridge whose every
    value-directing field the guard can fix is listed. **A cross-token
    bridge carries an output bound the guard checks** (the
    tracker session's proposal, 2026-11-13, agreed): leaving Robinhood
    Chain, whose liquid stablecoin is USDG and where USDC may not be
    deployed, Across converts USDG into USDC on the way to the Base Safe
    through Paxos Labs' Transit; the guard's bridge sets the recipient
    to the Safe, pins the output token to the destination's USDC, bounds
    the output amount against the input near one to one after decimals
    by a registry parameter for stable-to-stable routes (a relayer fills
    exactly the output amount or not at all, so the bound is the
    outcome), and sets the depositor to the Safe, since an unfilled
    deposit refunds to the depositor on the origin chain after the fill
    deadline, which holds for any bridge with a refund address. Jumper
    is not a role call: LI.FI runs a swap inside the bridge call, and a
    swap the guard has not checked is an unchecked swap. To confirm on
    testnet before the route is relied on: whether Transit routes are
    plain SpokePool deposits with an output token different from the
    input, or go through a handler and a message, in which case the final
    recipient is pinned inside the message as the CCTP hook data is. USDG
    joins the reserve set on Robinhood Chain. The fallback needs no new
    guard code: a swap of USDG into ETH through the guard, checked
    against the reference, then the ETH bridged through the guard to the
    Base Safe, two transactions the engine runs as one move. It is in the
    guard because a bridge needs
    an approval on the token, which Roles cannot scope for a token it has
    not whitelisted; the approver grants it. **How the destination is pinned:**
    every bridge worth whitelisting takes the recipient as a parameter of the
    call itself (CCTP's `mintRecipient`, Across's `recipient`, a DLN order's `receiverDst`), so the value
    is in the transaction the Safe signs; the guard sets it to its caller.
    Because
    the Safe has the same address on every chain, the pinned value is one
    constant. What cannot be pinned is a bridge whose recipient lives only
    in an off-chain quote (Relay's deposits: the Safe's transaction is a
    transfer to the relayer with a request id, and the request id says
    nothing a contract can read), so such a bridge is not a role call.
  - **A depth floor relative to the trade, per pool, for whitelisted pools.**
    The floor is what makes the reference price worth trusting: moving a
    time-weighted price by the band must cost more than it gains. On a pool
    nobody arbitrages, pushing the price and pulling it back costs only the
    fees of the round trip, so the cost is the depth within the band times
    the fees, and the gain is the trade size times the band. Both are in
    the same token, so the floor needs no valuation of either token and
    holds for any pair, a shitcoin against a tokenized stock included: the
    depth within the band, on the side the trade consumes, must be at
    least N times the trade size, or the call reverts. N is a policy
    parameter per pool, not a rule of the guard. The multiple that makes
    the inequality hold is the band over twice the fee (about one half on
    a 1% pool with a 1% band, about ten on a 0.05% pool), mild at realistic
    settings; the default is looser still or zero (owner, 2026-11-05), set
    per pool where the owner wants it, and zero on the degen path, since a
    conservative multiple would stop the owner aping a fresh launch, which
    is sometimes the trade. Depth is measured averaged over the averaging
    period, not at the instant (amended 2026-11-25, ADR-002 D7), so depth
    added for one transaction does not pass the floor; the two
    checks hold together, neither alone.
  - **An absolute floor through a pricing path**, as a sanity bound on top.
    "Never trade a pool with less than this in it" needs a unit, and a
    quote asset can be anything (the current fashion pairs coins with
    tokenized stocks). The guard values the quote through the chain's own
    pools: at most two hops to a stablecoin or WETH (coin to stock token,
    stock token to USDC), each hop a time-weighted price in a pool that
    must clear its own relative floor. The path is a registry parameter
    per pool, like the band and the multiple. For a tokenized stock its USDC pool on the chain is its
    on-chain market and the natural source. External feeds exist for ETH
    and for tokenized stocks on Robinhood Chain, never for a long-tail
    coin; where a trusted one is assigned it is a check in its own right
    (the price-feed sub-bullet above; amended 2026-11-25, ADR-002 D4),
    and a stale feed still never halts a pool that clears its own floor,
    since the swap falls back to the short average. The engine, off-chain, is free
    to use any feed, exchange price or the stock's real quote in its own
    checks, with no on-chain dependency.
  - **The degen allowance (owner, 2026-11-04): buys of non-whitelisted tokens,
    capped.** A just-launched coin is not on the token whitelist, and
    whitelisting one takes the home key and the cooldown, so without this the
    Safe could never ape a launch in time. The role may buy a token that is not on the whitelist,
    through the guard, under a per-period allowance stated in stablecoin
    terms through the pricing path and debited with the value of what is
    given up, provided the pool is quoted in a token
    with a pricing path (a stablecoin, WETH, or a whitelisted token that
    reaches one in at most two hops; amended 2026-11-10, since the floor
    and the bucket only need a valuation, not a reserve quote) and clears
    the absolute floor. **The same allowance
    is withdrawable to any address with the home key alone (owner,
    2026-11-09):** one bucket, spent either on buys of non-whitelisted
    tokens inside the Safe or on a plain transfer out through the guard's
    `withdrawAllowance(token, amount, to)`, one Rabby signature. **The
    withdrawal takes only a token on a two-key stablecoin list per chain**
    (USDC; USDG on Robinhood Chain), counted at face value so that no
    price is involved; ETH is allowed where WETH's references are two-key
    only (amended 2026-11-25, ADR-002 D12: valuing any token through a
    price the home key can re-point let a dragged price empty the Safe
    without touching the bucket). **The
    withdrawal is the home key's alone** (owner,
    2026-11-10, after the tracker session's review): it sits behind a
    second role whose only member is the home Ledger, as the whitelisting
    Delay does, and the signer refuses it whatever the role says, so the
    app key has no ability to withdraw, which is requirement 3; the degen
    buy inside the Safe stays a trader-role call. The owner's reasoning: this is the one priced exit in
    the design, the number the owner is prepared to lose with a wrench at
    their head, and an attacker who has read the design knows it exists;
    if the only way to pay it out were to stand up a pool and have the
    victim buy the attacker's coin, the victim would look as if they were
    stalling while doing something slow and technical, and would be hurt
    for it. So the ceiling is easy to hand over: the runbook says pay it,
    the published stories say what the ceiling is, and nothing else is
    reachable. It also covers the degen activity the Safe can never host
    (a new chain, an NFT, an exotic protocol): withdraw the allowance to a
    hot wallet and go, and whatever comes back lands in the Safe like any
    inbound transfer. **The window is rolling and equal to the owner
    path's cooldown** (three days by default, so the allowance is once per
    three days until the cooldown is changed)**:** the registry keeps each debit with its timestamp
    and sums those younger than one cooldown, so a new debit passes only
    if the trailing sum stays under the allowance, and any window of that
    length yields at most one allowance, with no double take at a period
    boundary (a calendar reset would hand an attacker who arrives just
    before the boundary two allowances in a night; a continuously
    refilling bucket would hand them a full take plus a cooldown's refill,
    twice the allowance in a span, so neither is used); an attacker
    holding the owner for a full cooldown gets one allowance or, with the
    vault key too, a delayed withdrawal, never faster. The Delay does not
    apply to the allowance, by design. **What still holds on a degen
    buy**, which has no reference to check a price against: the caller's
    minimum, shown to the owner before signing; the outcome rule, so the
    bought token lands in the Safe and nothing leaves but the input; the
    direct-sender rule; the absolute floor, so the pool is quoted in a
    priceable token and holds real money; the bucket; and the pool of
    first buy recorded as the token's sale-only reference (below). Its
    remaining value over a withdrawal to a hot wallet is
    custody: the position sits in the Safe from day one, and a later
    whitelisting gives it the full path and a reference. Not a priority
    (owner, 2026-11-09), built when convenient. The withdrawal needs
    nothing but the bucket and a listed stablecoin. **The allowance is a registry parameter**
    (owner, 2026-11-10): lowering it is a trader-role call, at once, the
    app key included (the registry refuses a value that is not lower);
    raising it is two keys through the Delay. The owner's reasoning for
    letting any role member lower it: a visible zero tells a wrench
    attacker that nothing moves without the vault key and the delay, which
    is legible and safe; the hazard to avoid is an allowance that is not
    zero but cannot be paid. The pause follows the same logic from the other side (owner, 2026-11-13, replacing the 2026-11-10 exemption of the payout): setting it also sets the allowances, the degen one, the Hyperliquid deposit one and the Kraken one (the last added 2026-11-25, accepted by the owner 2026-11-26), to zero, so a paused Safe shows the legible zero and there is never an allowance that is not zero but cannot be paid; raising them again rides the same two-key Delay entry that clears the pause. The pause never stops the guard's range close (the tracker session's review, 2026-11-11):
    on v4 the guard does the close, and a filled range that cannot be
    collected un-fills if the price comes back, which would turn a pause
    into a reversed sale; a close has no price exposure and delivers only
    to the Safe. Selling any token the Safe holds back
    into the reserve set is never capped and needs no whitelisting, since the
    approver grants the guard its approval at sale time. **A token bought
    under the degen allowance gets the pool of its first buy as a
    sale-only reference** (amended 2026-11-25, ADR-002 D10): its sales are
    checked against that pool's floor, and against the wide band where the
    pool has a history; the route stays free, and the first-buy pool is
    only the yardstick. A token that never had a first-buy pool, an
    airdrop for instance, is sold on the caller's minimum alone. A token bought
    under the degen allowance stays on the degen path, re-buys included,
    until it is whitelisted: whitelisting on first buy would hand a thief an
    uncapped path for a dollar of their own coin. **Whether a v3-style pool has a history is read from its slot
    count, not from whether `observe` answers** (owner, 2026-11-30, ADR-002
    D10). A young v3 pool keeps one slot. With one slot `observe` over the
    window answers only when nothing was written to the pool's history
    inside the window, and anyone can write to it, with a swap that moves
    the price one tick or a dust position in range; so whoever wanted the
    price check off could switch it off, and a guard that keyed on the
    answer would let them. A pool has a history when its slot count
    (`observationCardinality`) is at least the registry's minimum for the
    chain and the averaging period, and `observe` over the period answers:
    one slot per second of the period plus one where blocks are a second
    or shorter (21 for 20 seconds on Base and Robinhood Chain), one per
    block plus one on Ethereum (6 for 60 seconds). The slot count never
    goes down, so once a pool passes it stays a pool with a history. Below
    the minimum the pool has no history wherever this design says so: the
    guard lets a buy in such a pool through on
    the absolute floor and the degen allowance alone, without the price
    check, and that is the degen path by construction; as the reference
    of a whitelisted token it is a weak reference (below) until it is
    grown. The engine grows the pool's slots to the minimum in the
    same batch as its first buy, and the app shows a reference pool's slot
    count at whitelisting and offers to grow it (anyone may, for the gas),
    so the wide band can apply to the
    position's sales once the history exists. Launches on v2 pairs, on v4 (the launchpads'
    hooked pools included) and on other AMMs are reachable like any other
    pool: the route is the engine's, the outcome check is the guard's, and
    a young pool with no reference passes on the floors and the allowance.
  - **The registry holds the policy the guard reads (option B, owner,
    2026-11-05; contents amended 2026-11-25, ADR-002 D3 to D8 and D13 to
    D14).** One contract per chain, owned by the funded Safe (so
    two keys through the Delay, or three direct). It holds:
    - **the lists:** the whitelisted set; for every token its references
      (up to three, each with its pool, kind and tier, strong or weak) and
      its price feed where one is assigned; for a degen token the pool of
      its first buy; the factories a reference may come from; the routers,
      the bridges with their token-and-chain mapping and destination
      chains, the position managers, the trusted feed networks, the
      reserve set (the stablecoins and WETH), the stablecoin list for the
      allowance withdrawal, the Kraken address and token list, the
      role keys the direct-sender rule accepts, each with its suspended
      flag (D34), and for each listed stablecoin its Chainlink feed with
      the age that feed may have, and the chain's sequencer-uptime feed
      where one exists (D37);
    - **the parameters:** per tier and per pool, the sale and buy bands,
      the averaging period, the depth multiple, the absolute floor, the
      pricing path, the threshold between tiers, the floor's tolerance,
      the feed tolerance and agreement margin, the conversion tolerance
      (D37), the per-bridge fee cap,
      each with a default applied at whitelisting; the defaults are set
      when the registry is deployed with the Safe;
    - **the limits and their counters**, rolling windows kept as hourly
      buckets: the **loss lock** (next paragraph) with the **measured
      book**; the **new-token buy limit**, an amount per window for a
      token's first days after whitelisting, both configurable (the owner
      sets the amount high); the **weak-reference buy limit**, one per
      window for every weak-reference token; the degen allowance, debited
      with every non-whitelisted buy and every `withdrawAllowance`; the
      Hyperliquid deposit allowance; the Kraken allowance; the bridge-fee
      budget. Counters value the token given up, not the one received;
    - **the suspended flags**, one per trading key (2026-12-23, ADR-002
      D34; it was one pause flag, which is now both flags set).

    **The loss lock replaces the whitelisted-path notional** (owner's
    idea, 2026-11-25, ADR-002 D5). **What it is for** (owner, 2026-12-23,
    ADR-002 D32): it bounds what someone holding a trading key can
    extract through trades, by sandwiching the Safe's swaps or by
    executing them on purpose at bad prices. It counts execution
    shortfalls against reference prices. A market that falls counts
    nothing, the lock sells nothing, and no drawdown threshold liquidates
    anything. The registry sums each swap's shortfall
    against the reference (value given minus value received, both at
    reference prices, when positive) over a rolling 3-day window. The
    percentage is 10% by default, and a buy that would take the total
    past it reverts, so the lock works as a budget for buys; it lifts by
    itself as counted losses pass three days of age (owner, 2026-11-27,
    after the simulation in ADR-002's Measurements).
    Buys above the
    reference count as well as sales below it; fees and price impact
    count; there is no credit for good trades. When the total passes the
    owner's percentage of the chain's measured book, only moves toward
    safety are allowed until the window rolls: anything into a stablecoin,
    a token into ETH; buy-side range opens shut too (accepted by the
    owner, 2026-11-26), and so do stablecoin-to-stablecoin swaps, except
    the protected conversion of the next paragraph. Sales stay
    possible within the band, and a trip emits an event. The percentage is
    per chain, with a small dollar minimum so a tiny book does not lock on
    dust. The **measured book** is a stored total: it goes down by itself
    on every outflow through the guard (a bridge out, a Hyperliquid or
    Kraken deposit, an allowance withdrawal) and goes up only on a
    refresh, which recounts the Safe's stablecoins, ETH and whitelisted
    tokens: at the reference or feed price for a token with a full
    reference, and for a weak-reference token at what its reference pool
    would pay for the whole balance now (owner, 2026-11-26: these tokens
    count, since on Robinhood Chain they can be most of the book). A
    refresh is made by a trader-role key sent directly, under the
    direct-sender rule, or by a swap, which refreshes first when the
    figure is more than a day old; a stranger cannot refresh, because a
    live quote can be moved inside one transaction (accepted by the
    owner, 2026-11-27). It leaves out never-whitelisted tokens,
    tokens in their new-token period and everything off the chain, so it
    errs low. Buys of the reserve set
    carry no fixed limit, and a sale into it is never capped: de-risking
    is not an exit, and honest trading has no buy limit until it is losing
    money.

    **What the lock bounds, in one window** (ADR-002 D32; this replaces
    the shorthand "one lap per window"). On tokens with a full
    reference: buys cost at most the percentage of the measured book,
    since each counts its shortfall and the buy that would cross the
    percentage reverts; sales are never refused by the lock, and each
    can lose up to its sale band against the short average (10% deep,
    30% thin), once per holding. So the worst case in three days is the
    percentage plus the sale band on what is then sold, about 19% of the
    book at the defaults on deep tokens (ADR-002, Measurements). The
    sales count too, so no buy passes afterwards until those losses are
    three days old; the same is then possible again on what is left,
    for as long as the key is neither suspended nor replaced. Outside
    that accounting: a weak-reference token's swaps count no shortfall
    and have no band (the live quote for their own size is the check),
    so the lock does not see a pushed weak-reference pool, which the
    weak-reference buy limit bounds instead; a token that is not listed
    is bounded by the degen allowance; and a reference that has died
    checks against a stale price until a live one is added.

    **A stablecoin conversion under a tripped lock** (owner, 2026-12-23,
    ADR-002 D37). A swap from one listed stablecoin to another passes
    while the lock is tripped when a trusted price says it is fair. The
    price is Chainlink's USD feed for each of the two tokens, each
    valued at its own feed and neither assumed to be one dollar: the
    swap must return at least amount in, times the price of the token
    given, divided by the price of the token received, less the
    **conversion tolerance** (1% on Ethereum and Base, 1.5% on Robinhood
    Chain; lowered by one key, raised by two through the Delay). A
    price is trusted when both tokens have a feed assigned, each answer
    is above zero and no older than its feed's heartbeat plus ten
    minutes, the chain's sequencer-uptime feed (Base has one; Ethereum
    needs none; Robinhood Chain has none published) reports the
    sequencer up for at least an hour, and the rate the feeds give
    agrees with the pair's reference pool, by its own short average,
    within the agreement margin. The pool can only contradict the
    feeds; it never sets the price. **With no trusted price the
    conversion is refused**, with its reason: there is no fallback to
    the pool's price, to an assumed dollar or to the band alone. What
    is left then is a sale of the stablecoin into ETH, which the lock
    never refuses, or waiting for the feed. Each conversion made under
    a tripped lock counts its shortfall against the feed-priced value
    in a total of its own over the same three days, and conversions
    shut when that total would pass the tolerance times the measured
    book: the whole book converts once at the worst price the tolerance
    allows, and no more. So an owner leaves a depegging stablecoin at
    what the market pays for it, and a thief converting back and forth
    is stopped after the tolerance.

    **Who can change what** (amended 2026-11-25): narrowing is one key, at
    once, the app key included (removing a token, lowering a limit or a
    percentage, tightening a band, suspending a trading key; the registry
    refuses a value that is not narrower); the vault key and the third
    key can also suspend through the pause role; additions go through the
    whitelisting Delay by the home key alone (a token with its first
    reference, a factory, a router, a feed for a token), and a further
    reference by the home key after the one-hour timer; everything that
    widens (raising a limit or a percentage, widening a band or loosening
    any parameter, removing a reference where no other strong one remains,
    changing a bridge, the reserve
    set, the stablecoin list, the trusted feed networks or the Kraken
    address, clearing a suspension) is two keys through the Delay. **Removing
    a token stops buys only**: its references stay for sales, and deleting
    them takes two keys (ADR-002 D7: removal used to strip the backstop).
    **The freeze: a suspension per trading key** (owner, 2026-12-23,
    ADR-002 D34; it was one pause for the whole Safe, owner, 2026-11-05).
    The registry keeps a suspended flag beside each key of the
    direct-sender list, and the guard refuses every call whose direct
    sender is suspended: its swaps, range opens, bridges, deposits and
    allowance withdrawals. The other key trades on, so a freeze of the
    key in doubt does not stop the stops, the take-profits and the exits
    the other key signs. A suspended key still closes ranges on the
    position manager (a filled range must stay collectable; 2026-11-11)
    and still makes the narrowing calls. **Suspending both keys is the
    pause as it was**, "freeze the Safe": it also sets the degen, the
    Hyperliquid deposit and the Kraken allowances to zero (owner,
    2026-11-13: a frozen Safe shows the legible zero, so a thief with the
    home key takes nothing further and a wrench attacker sees that nothing
    moves), and the guard then refuses every call. Setting a suspension
    is one key at once, any trader-role key or either away key; so a
    compromised key can suspend the other one, which costs the owner
    that key's trading for the delay and gains the attacker nothing.
    Clearing one, and raising the allowances again, is the owner's, two
    keys through the Delay, in one entry (the wait was weighed against
    clearing with two keys at once on 2026-12-15, and kept: ADR-002 D29;
    kept again on 2026-12-23). **Closing positions into stablecoins is
    not part of a freeze.** It is an order of its own, signed by a key
    that is not suspended; with both suspended no key can sell until the
    suspension clears or three keys act, which is the residual the owner
    keeps for the full freeze. The suspension is what bounds a
    compromised
    app key the moment the owner notices, since removing a role member is
    a two-key change. **Who may call it** (ADR-002 D11): the registry
    accepts debits only from the guard, the guard acts only for its Safe,
    fixed at deployment, and the registry's role-callable functions accept
    only the Safe. The guard itself holds no funds
    and has no admin: the registry and the approver as immutables, no
    upgrade; the registry is its state. A
    reload cycle re-mints the same capital, so how the limits net a
    close against the next open is settled when the registry is written.
  - **The whitelisting Delay: the home key alone can add to the lists,
    after a cooldown.** A Zodiac Delay modifier whose target is the
    registry and whose only module is the home Ledger's EOA. It reaches
    additions only: a token with its first reference and default
    parameters, a factory, a router, a feed for a token (amended
    2026-11-25, ADR-002 D8), and since 2026-12-23 one removal: a
    reference of a token that keeps another strong one (ADR-002 D36).
    The Delay itself queues any call, so the
    registry enforces that what arrives through this queue is one of
    those entries, and for the removal that its condition holds at
    execution (ADR-002 D17). After the cooldown (**three days by
    default**, the owner's number) anyone executes the entry. Loosening a
    pool's parameters or raising a limit is two-key, as is any other
    policy change: otherwise a coercer would queue "whitelist my token,
    multiple zero". Removing a token is a role call, immediate.
    **The Delay's owner is the funded Safe** (amended 2026-11-25, ADR-002
    D17; it was the vault key): in Zodiac's Delay the owner can set the
    cooldown to zero, which also applies to entries already queued, so
    with the vault key as owner the home key and the vault key together
    could whitelist instantly. Changing the cooldown therefore takes three
    keys, or two through the main Delay. **Skipping is one key** (ADR-002
    D16): the vault key or the third key through the veto role, or the
    home key through its own role, since dropping an addition only
    narrows. A skip drops everything up to and including the chosen entry;
    there is no editing in place. The Delay carries an **expiration**, so
    an entry that fails its on-chain checks at execution, a reference pool
    that fell under the floor during the cooldown for instance, cannot
    block the queue for good. **The whitelisting is queued
    from the tracker's UI**: the app builds the call, the home Ledger
    signs it through Rabby, the app's worker executes the entry once the
    cooldown has passed (executing needs no permission, only gas), and the
    app shows what is queued and when it executes; a skip is
    a Rabby flow too. No second app: it would be a second thing to secure
    for nothing. **The whitelisting attack is accepted** (owner, 2026-11-05):
    whoever holds the home key can whitelist a coin of their own and, after the
    cooldown, buy it at the price their own pool reports, which shows no
    loss to the loss lock. The cooldown, the one-key skip on this queue and the monitoring step
    are the first answer; the **new-token buy limit** is the second
    (amended 2026-11-25, ADR-002 D6): buys of a token are capped per
    window for its first days after whitelisting, with the amount and the
    number of days configurable. Without any fixed limit a coerced
    whitelisting would take everything after one unvetoed delay, which
    would make the second key pointless; after the token's first days
    nothing caps it. That limit is the second number the owner sizes with
    a wrench in mind, after the degen allowance.
  - **The approver: one module on the Safe, two typed functions**
    (amended 2026-11-25, ADR-002 D8 and D11). It makes the
    Safe approve the guard for a token, for exactly the amount of the call
    in hand, and separately approves the guard for one position where the
    guard does the close (v4); nothing else. It
    trusts the guard alone, and the guard invokes it only when the Safe is
    its caller, right before a pull. The two functions are typed apart
    because ERC-721 shares the `approve` and `transferFrom` selectors with
    ERC-20: the guard refuses a registry-known position manager as a
    token argument, and requires that a pull changes its balance by
    exactly the amount. An approval to the guard is spendable
    only through the guard's own checks, and the guard delivers only to
    the Safe, so the approver opens no exit; what it removes is the
    per-token Roles scoping that would otherwise make every whitelisting, and
    every sale of a degen token, a two-key change. **No standing approval
    is left**: the approval is for the exact amount and the pull consumes
    it, so the Safe holds no approval to the guard while the guard calls a
    router (this replaces the accumulating approvals of the first design,
    and is one of the two conditions for adding routers by one key). The
    approver is a Safe module, which has full privilege over the Safe by
    the Safe's own rules; its restraint is its code. That puts it, with
    the guard and the registry, squarely in the trust path, which is why
    the audit covers the three together, before real funds, and why the
    verifier page checks their code hashes.
  - **Every AMM, through adapters (amended 2026-11-09 and 2026-11-25).** The guard
    separates where it checks from where it trades. Execution is any
    whitelisted router with an outcome check, so no AMM is out of reach
    and a new one costs a router entry in the policy, not code. The
    reference needs an adapter per pool kind: for the three free-oracle
    kinds it reads the short average and the time-weighted depth, and it
    quotes and swaps through the pool for the floor and the fallback
    (ADR-002 D1); for a v4 pool it quotes and swaps only (ADR-002 D9).
    The quote and fallback mechanics per pool kind, and time-weighted
    depth on the Aerodrome v2-style and Algebra adapters, are to prove on
    a fork. What the guard cannot do is conjure a trustworthy price for a
    pool with no history: there the floor and the caller's minimum are the
    only price checks, and the buy limits bound the trade.
  - **Cost:** custom Solidity in the trust path, the guard with its
    adapters, the registry, the approver and the bootstrap contract, so
    an audit before real
    funds, and the fork suite testing their reverts as it tests the
    policy's. **Build notes for that audit** (the tracker session's
    review, 2026-11-10 and 2026-11-12; the security review, 2026-11-25): the guard emits an event per
    action with what the tracker needs to classify it, since the Safe's
    own transfers only show the guard's address: `RangeClosed` with the
    token id, the principal and the fees collected, each per token, for
    the closes the guard does (on v3 the position manager's own
    `DecreaseLiquidity` and `Collect` events give the same split);
    `AllowanceWithdrawn` and `SentToExchange` with the token, the amount and the final destination; `Swapped` (saying whether the fallback ran), `RangeOpened`, `Bridged` and `DepositedToHyperliquid` with their amounts and destination; the registry emits an event when the loss lock trips and when the measured book is refreshed; a reentrancy lock around the
    caller's calldata and around the simulated quote;
    the router approval reset to zero after every call, and the Safe's
    approval to the guard for the exact amount only; the hard-coded
    refusal to call the registry, the approver, Permit2 or a position
    manager; the direct-sender check on swaps and range opens; the refusal
    of a position manager as a token and the exact-balance-change check on
    every pull; registry debits accepted only from the guard, and the
    guard acting only for its Safe; native value
    refused unless the route needs it; routers that pull through Permit2
    (the Universal Router does) served by the guard granting Permit2 a
    per-call allowance that expires with the block; the rolling windows
    kept as hourly buckets with a running total and lazy expiry (each call
    expires the buckets that aged out and adjusts the total), so a call
    reads a handful of slots whatever the bucket size, and the hour costs
    nothing over a coarser bucket (owner's question, 2026-11-10). Gas is
    to measure in the fork suite: the reviewer's estimate is 500,000 to
    900,000 for a swap, against 150,000 to 350,000 for the same swap from
    a plain wallet. The time-weighted price is itself movable on
    a thin pool over several blocks, so the band is a cost imposed on a
    compromised engine, not a wall; with depth, that cost is what
    it takes to hold a deep pool off-market against arbitrage for the
    averaging period.
- **Deposits to the owner's Kraken account are a home-key action (owner,
  2026-11-06), under an allowance (amended 2026-11-25, ADR-002 D14).**
  Kraken's global settings lock is on for the account, and
  the owner has confirmed only two withdrawal destinations there: the
  owner's bank account and the Safes. With the lock on, a new destination
  cannot be added without the lock's own unlock wait, so funds that reach
  Kraken can only come back to the Safes or go to the bank; there is no
  Master Key on the account (owner, 2026-11-25), so the lock cannot be
  removed at once. That makes a
  deposit to Kraken a transfer into another vault of the owner's, with a
  delay the owner configured rather than one of ours, and so a role call:
  the one address outside the Safe system the role may send to, a
  trader-role call, the app key included (owner, 2026-11-10: a deposit
  to Kraken is recoverable, and the engine may want to make one). How:
  the registry holds, per chain, the Kraken deposit address for the
  owner's account, set and changed by two keys through the Delay, and a
  **Kraken token list** per chain, USDC and ETH by default, extended by
  the home key alone and at once, since its purpose is to stop a mistake
  (a token Kraken does not accept on that chain is sent and never
  credited) rather than a theft; the guard gains a `sendToExchange`
  function that pulls a token on that list (the approver grants the
  approval; WETH is unwrapped, since Kraken takes ETH as native on the
  L2s) and transfers it to that address, nothing else; no price check.
  **It counts against a per-window Kraken allowance** with the
  Hyperliquid allowance's bookkeeping and controls (lowering is one key,
  raising two keys through the Delay, and the pause sets it to zero): the
  lock blocks settings changes, not trading, so a balance at Kraken can
  be traded away under coercion, and the earlier "no cap, since the
  destination is the owner's" did not hold. Only on chains Kraken
  accepts (USDC and ETH on Ethereum, Arbitrum, Base, Optimism, Polygon at
  the time of writing; nothing on Robinhood Chain, so those funds bridge to the Base Safe first); the engine or the owner checks Kraken's
  current networks before each pin or list entry.
  Operational rules that carry the safety of this path: the lock
  stays on, with a long unlock wait; the destination allowlist at Kraken
  holds only the bank and the Safes; a pinned address is proved with a
  small test deposit before the policy change that pins it; and the
  monitoring step alerts on every deposit to it. The must-fail list gains
  a transfer to any other external address. Under a wrench attack the
  attacker can push one allowance per window to Kraken and no further
  than Kraken's own controls allow; under a stolen home key
  the funds are recoverable by the owner through Kraken.
- **CLMM range orders (amended 2026-11-02; opened through the guard since
  2026-11-04).** The execution engine rests its limit orders as
  single-sided concentrated-liquidity positions: a range entirely above the
  price sells through it, one entirely below buys through it, and the
  position earns the pool fee from the flow that fills it. The open goes
  through the guard (above), which mints the position to the Safe on any
  position manager the registry whitelists (Uniswap v3's
  NonfungiblePositionManager; Aerodrome Slipstream on Base; PancakeSwap v3; Uniswap v4's PositionManager, open and close
  both through the guard). The close has
  no price exposure, so it is the Safe's own call on the manager, allowed
  by the role directly: `decreaseLiquidity` (moves nothing); `collect` with
  the recipient pinned to the Safe, `address(0)` rejected (it means
  "collect into the manager" for a later sweep); `burn`; native value
  always zero (WETH is a whitelisted token). Denied, and on the must-fail list,
  because the position NFT is funds: `mint` outside the guard, `approve`,
  `setApprovalForAll`, `transferFrom` and both `safeTransferFrom`
  overloads; `multicall` (Roles cannot see inside it; a cycle of decrease,
  collect, burn and the next open goes through the Safe's MultiSend, which
  Roles unwraps, as one role call); `sweepToken`, `unwrapWETH9`,
  `refundETH` and the permit variants. Role calls bypass the Delay, which
  the mechanism needs: a filled range un-fills if the price crosses back
  before the proceeds are collected. The engine's own rules (rung sizing,
  icebergs, reload cycles) are the tracker's, recorded in its
  execution-engine ADR.
- **The owner path, decided 2026-11-05 (owner): three keys direct, two
  keys through the Delay; amended 2026-11-25: a one-key veto and a
  one-key pause for the keys kept away from home; amended 2026-12-23:
  on the main Delay the veto is a 30-day hold, once, and two keys
  drop.** The Delay modifier
  delays only what reaches
  the Safe *through it as a module*; owners who sign directly are never
  delayed (Zodiac's own docs). With two keys alone there is no
  construction where a delay binds them and they can still rescue the
  book from a Delay bug, which is why the third key is load-bearing:
  - **Direct, 3 of 3.** The funded Safe's own threshold. The break-glass
    that no module, ours or Zodiac's, can lock: a bug anywhere, the three
    keys withdraw everything at once. Impractical under a wrench, since it
    means home, the bank and the off-site place in one trip.
  - **Everyday, 2 of 3, delayed.** A second Safe holding no funds, the same
    three owners at threshold 2, is the module enabled on the funded
    Safe's Delay. Every non-role action — a withdrawal, a policy change, a
    limit raised, a suspension cleared — is queued by two keys, waits the
    cooldown (configurable by the Delay's owner, so by all three keys;
    **three days by default**, owner, 2026-11-10), and anyone executes it
    after.
    The Delay's owner is the funded Safe itself, so shortening the
    cooldown takes all three keys. A lost key leaves this path intact
    with the other two: they withdraw everything in one entry after the
    cooldown, or replace the lost key the same way.
  - **The emergency hold, one key, once, for 30 days** (owner,
    2026-12-23, ADR-002 D31; it replaces the one-key skip of 2026-11-25
    on this queue). The vault key or the third key, alone, through the
    veto role, invokes the hold on a chain. For 2,592,000 seconds from
    that block's time nothing on that chain's main Delay executes: no
    withdrawal, no key replacement, no module change, no limit raised,
    no suspension cleared. Entries already queued stay queued; the hold
    drops nothing and stops no clock, so an entry's cooldown and
    expiration run during it, and an entry that expires is queued again
    (the app proposes that three days before the hold ends). The hold
    and the cooldown do not add: an entry executes when both have
    passed. **Once is per Safe and chain.** Invoking sets a hold-used
    bit, and while it is set no key invokes again: not the same key,
    not the other away key, not a key that replaced one, not for a
    later entry. **Only three keys clear the bit**, which also ends a
    running hold. So replacing a key takes two keys and the delay, and
    one key delays it by at most 30 days. The home key cannot invoke
    it, since a thief holding that key could hold the entry that
    removes them. **What it gives up, accepted by the owner:** two
    compromised keys proceed after the hold and the cooldown, where
    before the third key could refuse them for as long as its holder
    kept watch. The 30 days are for the owner to act with three keys if
    they still hold them, or to get help.
    **The hold is a small contract of ours** between the main Delay and
    the Safe (Zodiac's Delay has no hold): it is the module enabled on
    the Safe and the Delay's target, forwards a call to the Safe only
    from that Delay and only while no hold runs, takes `invoke` only
    from the Safe (which the veto role reaches), and takes `clear` with
    three owner signatures checked by the Safe's own `checkNSignatures`.
    A held execution reverts and the Delay keeps the entry. No owner,
    no upgrade. It is a module of the funded Safe, so it is in the
    audit, the Safe is born with it through the bootstrap, and the
    verifier page checks it.
  - **The drop, two keys, at once** (ADR-002 D31). The 2-of-3 Safe
    skips entries on the main Delay through the drop role, without
    waiting. It answers the case the one-key skip was written for, an
    attacker who coerced two signatures and left with the Ledger: the
    owner still holds two keys and drops the entry. A Delay's queue is
    strictly first-in-first-out, so a rescue entry cannot overtake a
    malicious one; it has to be dropped. A skip
    drops everything up to and including the chosen entry; there is no
    editing in place. Both Delays carry an **expiration**, so an entry
    that fails at execution cannot block the queue for good.
  - **The freeze, one key, at once** (amended 2026-11-25, ADR-002 D18;
    per trading key since 2026-12-23, D34).
    The vault key and the third key may suspend either trading key or
    both, per chain, through a pause role, as either trader-role member
    can. If an
    attacker leaves with the Ledger and the cloud account, both
    trader-role members are theirs, and without this the owner had no
    immediate off switch.
  - **Seed backups are outside this design** (owner, 2026-11-26, ADR-002
    D20, withdrawing the reviewer's off-site requirement). Where the keys
    and their backups are kept is the owner's key management. The design
    relies only on this: any two keys recover after the delay, and one
    key alone can freeze, hold the main queue once and skip on the
    other two queues, but cannot move funds, evict anyone or prevent its
    own replacement beyond the hold.
  The third key is for emergencies only (the hold, the freeze, the
  break-glass, replacing a lost key), which fits keeping it in another
  city (owner, 2026-11-25). Rehearse the hold, the drop, the skip and
  the expiration on a fork. Role calls bypass the Delay by design.
- **Swaps go through the guard, on every chain, through any whitelisted
  router.** On Robinhood Chain that is Uniswap's Universal Router (v2, v3
  and v4 pools) and whatever aggregator covers the chain; on Base,
  Uniswap's and Aerodrome's; v4 pools are in from the start, their
  reference a live quote only, with no average (a weak reference; amended 2026-11-25, ADR-002 D9),
  as the registry says per pool. Amended 2026-11-04: the CoW presets are out of the role. The
  engine does not use CoW (a solver fills a resting order on its own terms,
  a range order fills from the pool's flow and earns the fee), the presets
  were one more code path on the Safe to fork-test, and the ERC-1271 path
  they rely on is where the June bug lived. They can come back as a policy
  change if the owner wants CoW for manual swaps through Pilot. Before this
  amendment the design kept custom Solidity out until a measurement said
  v4 mattered; the guard is justified by the residual it closes (the
  app's key, below), v4 is in through the outcome check, and the engine's
  v3-versus-v4 measurement (portfolio-tools ADR-014) is fill-quality
  information for the engine, with no custody decision waiting on it.
- **Tooling on Robinhood Chain is ours.** Policy as code with the Roles SDK's
  condition utilities, applied through the Safe by script and read back from
  the modifier's events over RPC (no subgraph there); the app builds
  `execTransactionWithRole` calls for the role member to sign with the Ledger
  through Rabby. On the other chains the Zodiac app and Pilot are used as is.
  Ask Gnosis Guild to add the chain; do not depend on it.
- **Same-address Safes by script, published as a setup plan** (amended
  2026-11-12, owner; amended 2026-11-25, ADR-002 D19 and D21). The
  deployment scripts (factory, singleton,
  initializer and salt replayed per chain; the module proxies from the
  ModuleProxyFactory, their owners set at deployment, the whitelisting
  Delay owned by the funded Safe; the policy; the pins and the limits) are published
  as a versioned plan, pinned by its hash: the ordered transactions per
  chain, the key that signs each, the expected end state. The tracker's
  onboarding flow renders and drives that plan, one signature per step,
  and never composes a setup transaction of its own (portfolio-tools
  ADR-014). **The Safe's creation call installs the main Delay**, whose
  queuing module is the 2-of-3 Safe, through a small **bootstrap
  contract**, so every Safe is born with the two-key delayed path. The
  Safes are created at their final thresholds, 3 of 3 and
  2 of 3, with all three keys at hand: the owner keeps the three keys at
  home through the testing period and moves them to their locations
  before real money goes in, so there is no lower-threshold period and
  no collecting of signatures across visits. Deploying the Safe and the
  proxies needs no owner signature. At the first creation, enabling
  Roles and the approver, applying the policy and setting the pins is one
  3-of-3 MultiSend per chain, so every
  key signs at creation and a wrong owner address fails there, not
  later. **A chain added later needs two keys, not three**: anyone
  deploys the Safe at the same address, home and vault queue one batch
  for Roles, the approver, the policy and the pins, it waits three days
  on an empty Safe, and the Safe is verified and then funded. The
  bootstrap must be decided before the first Safe exists, because the
  creation data fixes the address on every chain; it is custom code, in
  the audit, and the construction is to prove on a fork. Its residuals:
  the address is tied to the original three owners and the creation-time
  contracts forever (a lost key is harmless; two compromised originals
  could seize the address on a chain not yet set up, and the bridge
  chain list keeps funds off such chains), and only chains where every
  address in the creation data holds the expected code qualify.
  **Verification does not trust the app** (ADR-002 D21). The plan's
  inputs are not covered by the hash: the three owner
  addresses first of all, and also the app key's address (a substituted
  one would be a role member for good), the Kraken address and the
  limits; a compromised app would substitute one, and the read-back ran
  in the same app that built the transaction. So the check is a
  standalone read-only **verifier page**, hosted apart from the app, run
  once per Safe and per chain added. The user enters the Safe address and
  their own values, and it reports pass or fail on: owners and
  thresholds; the exact module list; that each module proxy points at the
  canonical Roles and Delay; the Safe's singleton and fallback handler,
  and the absence of guards; the code hashes of the guard, registry,
  approver, bootstrap and hold; that the main Delay's target is the hold
  and the hold's Delay and Safe are the expected ones, and whether the
  hold-used bit is set; each Delay's owner, cooldown, expiration and
  modules; role members, and that the test key is not a member on a
  mainnet Safe; the registry's lists, pins and limits; every input the
  plan's hash does not cover; that no key has code on it; and that every
  address in the creation data holds the expected code on that chain. It
  shows the expected setup transaction hash to compare on the Ledger. The Safe and Zodiac contracts are verified, standard code,
  so every privileged setup call decodes in Rabby and on the Ledger. The
  earlier statement that our unverified contracts hold no privilege over
  the funds is corrected: the approver is a Safe module, which has full
  privilege, and the verifier page checks its code hash for that reason.
  The verify
  script, the same read-back plus the must-fail list on a fork, is the
  harness's own check (build phase 3) run against a live Safe: the app
  runs it in its simulation backend at creation, and it can be run from
  this repository by hand, once per Safe, never per transaction; the
  on-chain limits are the control per trade.
  Safe{Wallet}'s multi-chain deployment is not needed.

### Hyperliquid (decided 2026-11-05: the Safe is the account)

- **The account is the Safe.** The same Safe, at the same address, deployed
  on HyperEVM with the same Roles and Delay as on every other chain: the
  Roles 2.1.1 and Delay 1.1.1 mastercopies, the module proxy factory, the
  MultiSend unwrapper, the Safe 1.4.1 singleton and its factory all have
  bytecode on HyperEVM at their canonical addresses, as does CoreWriter at
  `0x3333…3333` (read from the chain's RPC, 2026-11-05; the official
  Roles v2 deployments list names HyperEVM). Its HyperCore account is a
  normal user that happens to be a contract address, created by its first
  deposit (a 1 USDC activation), holding a little HYPE on Core for
  transfers and on HyperEVM for gas. It is **never converted into a native
  multi-sig user**: Hyperliquid's own multi-sig page says CoreWriter does
  not work for multi-sig users and that multi-sig users should not
  interact with HyperEVM at all. And it has no key on HyperCore, so the
  June 2025 phishing campaign that converted some 1,200 accounts into
  attacker-controlled 1-of-1 multi-sigs with one signature has nothing to
  sign with here. The owner's condition: validated thoroughly on testnet
  before any live funds (build phase 9).
- **Control is CoreWriter, scoped by Roles, with no custom code.**
  CoreWriter has one function, `sendRawAction(bytes)`, and the payload is
  one version byte, a three-byte action id, then the ABI-encoded
  parameters: the shape of a function call with a four-byte selector,
  which is Roles' `Calldata` parameter type. **Every allowed payload
  carries an explicit check of its version byte and action id** (amended
  2026-11-25, ADR-002 D15): Roles 2.1 does not check the selector of
  nested calldata and accepts trailing data, so an entry for one action
  with free fields would match every other action, "send to any address"
  included. The trader role is allowed: USD class transfer (action 7) in
  either direction; send asset (action 13) with the destination pinned
  to the USDC system address, the token pinned to USDC and the
  sub-account to zero; cancels (10, 11). **It has no order action**
  (action 1; the 2026-11-05 text left it open "if the owner wants the
  Safe itself to trade"): an order placed through CoreWriter is an EVM
  transaction the signer's Hyperliquid order policy never sees. Add API
  wallet (action 9) is allowed to it for one address and one name, the
  app's own agent, both pinned (amended 2026-12-15, ADR-002 D28); for any
  other agent it goes through the agent Delay below. Set abstraction
  (16) and anything
  else is two-key through the Delay. The must-fail list for this policy:
  spot send (6), vault transfer (2), add API wallet (9) for another
  address or under another name, approve builder
  fee (12), send asset to another destination, a limit order (1), a
  payload with trailing data, a payload with another version byte. The
  Hyperliquid side therefore needs
  no guard, no registry, no custom Solidity: policy only, proved by the
  fork suite like the rest. The `hyper-evm-lib` library (hyperliquid-dev)
  encodes every action and ships a local simulator for Foundry, which is
  what the fork tests use. CoreWriter actions are attributed to the
  calling contract, the Safe; the Zodiac module path leaves the Safe as
  the caller. Trading through CoreWriter under an on-chain list of liquid
  perps, so that the chain enforces the market list, is a roadmap idea at
  the back of the list.
- **The agent Delay** (owner, 2026-12-15; ADR-002 D28): a second Delay
  on HyperEVM, on the whitelisting Delay's terms (the home Ledger its
  only module, the same cooldown, the funded Safe its owner, a skip by
  the home key or by either away key, an alert when an entry is queued).
  Its target is the Roles modifier, where it holds one role whose only
  permission is the add-API-wallet action. So the home key alone can
  approve an agent, after the cooldown, and can queue nothing else
  there. It adds no code of ours: a stock Delay and one more role. To
  prove on a fork with its own must-fail list (phase 9).
- **Trading is by API wallets**, approved through CoreWriter: the
  owner's own agent, by the home key through the agent Delay, and the
  app's KMS key, set up with the policy and renewed by the app itself
  (amended 2026-12-15, ADR-002 D28; every approval was two keys through
  the Delay). API wallets cannot
  withdraw by Hyperliquid's own rules; the engine signs orders with the
  KMS key off-chain exactly as before. Three facts bind the owner's agent
  (researched 2026-11-12): an agent is only a signer, and every read needs
  the master's address, so whatever interface the owner trades in must
  read the Safe and sign with the agent; the agent must be a software
  key, held by a frontend, a phone or our app, because Rabby and MetaMask
  reject the typed-data domain Hyperliquid uses for orders, so the Ledger
  cannot be the trading agent; and the unnamed agent slot is the one
  Hyperliquid's own frontend uses, approving a new unnamed agent
  deregisters the previous one, and agents expire, so the CoreWriter
  approval is redone on a schedule and carries a name where the interface
  allows: the app redoes its own, and the owner's is queued by the home
  key a cooldown ahead of its expiry. Which interface the owner trades in is a testnet question
  (roadmap phase 9): Hyperliquid's own interfaces are built for an agent
  the master approves in the browser, which a Safe cannot sign, so each
  option has to be tried.
  The engine's orders pass the signer's order policy, which gains a
  per-window loss counter (amended 2026-11-25, ADR-002 D15).
- **Deposits go through the guard, which pins the destination to the Safe's own account and debits the allowance** (amended 2026-11-13 after the tracker session's review: a role call straight to CCTP would never meet the registry, so neither the allowance nor the pause's zero would bind it), never a transfer to an address that is not the Safe's own, **under a Hyperliquid deposit allowance per window** (owner, 2026-11-10). The
  allowance exists because Hyperliquid trading has no guard: a market
  sell on a thin book (the HIP-3 perps, most spot tokens) fills against
  whatever bid is there, and a bid placed by the attacker's own account
  turns the Safe's Hyperliquid balance into an exit, under a wrench
  (the owner made to deposit and trade) and under a remote compromise of
  the executor alike; on a liquid perp a market order walks the book
  first, so the loss goes to other traders, which is why the thin markets
  are the ones that matter. With the allowance the bound in both cases is
  the Hyperliquid balance plus one allowance per window. Same bookkeeping
  and controls as the degen allowance: a rolling window equal to the owner
  path's cooldown, lowering a trader-role call, raising two keys through
  the Delay; withdrawals back to the Safe uncapped. **One rail: CCTP v2 with Circle's forwarder, through the guard's `depositToHyperliquid`**: one transaction from the Base Safe (owner, 2026-11-13: Base is the hub; Circle's CCTP deposits to HyperCore work from any CCTP chain, so Arbitrum, which only the native bridge required, is dropped from the design with its Safe, modules, policy and fork tests; Circle's gas-sponsored extension is Arbitrum-only, so a deposit from Base pays CCTP's own fee as well as the forwarder's, small at trading size, and the forwarder hook from Base specifically is confirmed on testnet); the guard pulls the USDC (the approver grants it), calls `depositForBurnWithHook` with the mint recipient and destination caller pinned to Circle's forwarder on HyperEVM and the HyperCore recipient set by the guard to its caller, the Safe, in the hook data, which the forwarder deposits for the Safe into perp or spot; the guard debits the registry's deposit allowance and refuses while paused, so the allowance is a contract check like the degen one, and no Roles bitmask on the hook data is needed; Circle's canonical contracts end to end, no aggregator, no solver. **`depositFor` on HyperEVM is not a role call** (amended 2026-11-25, ADR-002 D15; it was the second rail, plain CCTP to the HyperEVM Safe and then the Safe's own deposit through Circle's `CoreDepositWallet.depositFor`): USDC could reach the HyperEVM Safe through the generic bridge, which the deposit allowance does not count, and then enter HyperCore uncounted. USDC sitting on the HyperEVM Safe goes back to Base. If the forwarder route fails on testnet, the fallback comes back with a cap. The native bridge is gone: it existed only from Arbitrum and credited the sender, which through the guard would be the guard itself. From other chains, first to the Base Safe over a bridge with the destination pinned, then the deposit. Aggregators (Across's
  `HyperliquidDepositHandler`, LI.FI's Polymer CCTP facet, deBridge's
  orders) also carry the recipient in calldata, but their contracts and
  relayers join the trust path for nothing (LI.FI's facet is the same
  route with LI.FI in front); a bridge whose recipient lives only in an
  off-chain quote (Relay) cannot be pinned and is not a role call.
- **Withdrawals back to the wallet are a home-key action**, requirement 2
  met for Hyperliquid, which the native multi-sig never could: a USD
  class transfer to spot, a send asset to the USDC system address (paid
  out by an ERC-20 transfer to the sender's own HyperEVM address, the
  Safe), and a CCTP burn from the HyperEVM Safe with the mint recipient pinned to the Base Safe. All transfers between the owner's own addresses, all role calls. Leaving the Safe system stays the two-key
  delayed path as everywhere.
- **The pause does not reach Hyperliquid** (amended 2026-11-25, ADR-002
  D15). The registry's pause stops the guard on the EVM chains; nothing
  on HyperEVM reads it, and an approved API wallet keeps trading the
  balance while the Safe is paused. An agent cannot be taken away at
  once: a new one is the home key's after the agent Delay's cooldown.
  So the app's freeze (ADR-002 D29) also acts on Hyperliquid, and since
  2026-12-23 (ADR-002 D34) it does not cancel protection: it cancels the
  open orders that could open or add to a position, **leaves every
  reduce-only order resting** (a stop, a take-profit), and leaves the
  collateral in place while a position is open, since pulling it would
  bring the liquidation price closer. Collateral of an account with no
  position goes back to the Safe, with the transfers above, which a role
  key can send at once. **Closing the positions and returning all
  collateral is the exit**, a separate action. None of this stops an
  agent key that is itself stolen: for that the owner exits, or replaces
  the agent.
- **Exposure and failure modes, stated squarely.** The account's funds
  depend on CoreWriter accepting the Safe's actions and on the USDC link
  between HyperCore and HyperEVM (the system address and Circle's deposit
  wallet), since CoreWriter has no direct withdrawal to another chain. Both are
  Hyperliquid-operated mechanisms that the whole HyperEVM ecosystem
  depends on (Hyperliquid steers vault protocols to exactly this pattern;
  Circle's forwarder, Across's handler and LI.FI's facet run on it in
  production), but they are the exposure, where the native design's was
  the Arbitrum bridge; the mitigation is the one already in force, a
  Hyperliquid balance kept at trading size. The engine is designed around
  the known failure modes: CoreWriter actions are fire-and-forget (the
  EVM transaction succeeds whether or not HyperCore accepts the action; a
  wrongly encoded action, or one from an address with no HyperCore
  account yet, is a silent no-op, not a revert), so every action is
  confirmed by reading HyperCore state through the precompiles and "not
  landed" is retryable, never lost; an open report on the node tracker
  (September 2026, testnet, unresolved) of actions that succeeded on the
  EVM and did nothing on Core is what the testnet soak reproduces or rules
  out before any mainnet step; unified-account mode rejects spot send, so
  the policy uses send asset; order actions from CoreWriter land a few
  seconds after the EVM block. To prove on a fork: Roles' `Calldata`
  typing of the CoreWriter payload with the explicit check of the
  version byte and action id on every allowed payload (ADR-002 D15), and
  the CoreWriter asset ids.
  Circle's forwarder is an upgradeable proxy Circle administers, the one
  party trusted beyond Hyperliquid and Zodiac, and the same party already
  trusted for USDC itself.
- **Rejected (2026-11-05): the native multi-sig account.** A fresh EOA
  converted to a native multi-sig user with the home and vault keys at
  threshold 2 was the design until this amendment. It needed a deposit
  hop through that EOA's own Arbitrum address, whose key sat at home, and
  so a per-period allowance on the one transfer out of the Safe; its
  withdrawal could go to any destination and needed both keys, the one
  requirement the design did not meet; conversion is one-way in practice
  (the documented conversion back is reported broken in the Python SDK's
  tracker, December 2025); the account has a key, which is what the 2025
  conversion phishing signs with; and Hyperliquid's own rules keep a
  multi-sig user off HyperEVM, so it could never have used CoreWriter.
  The Safe account has none of these and the same zero custom code.

### The app's key

- A **Cloud KMS HSM key** (secp256k1 for EVM and Hyperliquid), usable by one
  service account, every signature audit-logged. It is a role member on the
  trading Safe and an API wallet on Hyperliquid. By construction a full
  compromise of the app can only trade inside the whitelists; its residual,
  bad trades, is bounded on chain by the floor, the band, the loss lock
  and the buy limits and allowances in the registry, and by the engine's
  own risk checks. Without the guard the residual was the whole book, at whatever
  price a flash swap could move a thin pool to, in one bundle (a swap with
  no trusted minimum output, or a single-sided open just beyond the moved
  price); with it, what a compromised app key can take is the "Either"
  rows of the value-at-risk table in `docs/stories.md`, plus the
  Hyperliquid row (amended 2026-11-25; the earlier statement, that a bad
  trade costs the attacker what it takes to move a deep pool's price out
  of the band, missed that the band itself could be skimmed, ADR-002 D1).
  Never a seed in the app.
- **Gas for the app key (owner, 2026-11-12; amended 2026-11-25, ADR-002
  D22).** The Safe holds some native
  for gas like any of the owner's wallets, and the owner keeps it topped
  up by hand, a swap through the guard or a transfer in; no automation of
  that for now. The app key pays the gas of every role transaction and of
  every Delay entry it executes, and nobody watches its balance, so an
  automated strategy could stall on an empty key. **The app key may draw
  the weekly gas allowance itself** (owner, 2026-11-25, reversing the
  2026-11-13 decision that only the home key could send it): for a
  public release the top-up has to be automatic. The app still warns
  when the balance is low, at the moment a new order is placed, on the
  dashboard and through the monitoring channel, and the home key can
  send the same transfer. The mechanism is Roles' own: a plain
  native transfer from the Safe to the app key's address, scoped in the
  trader role as that one target with Send allowed and
  an `EtherWithinAllowance` condition on a Roles allowance that refills
  every week, checked by the contract (Roles tracks the balance, the
  refill and the period itself). No guard function, no registry entry,
  no unwrapping: the target address in the policy is the pin. Raising or
  lowering the allowance and re-pinning the address are policy changes,
  two keys through the Delay (a KMS key version is a new address, but a
  signing key is rotated only on a suspected compromise, when the new
  address joins the role through the Delay anyway; the freeze disables
  and re-enables the same version, same address). The fork harness
  confirms the scoping of an empty-calldata call (Roles evaluates the
  condition tree on a target entry whatever the calldata; on 2.1.1 the
  entry is keyed under selector `0x00000000`). Residual: the allowance per week per chain, sized for gas (Ethereum higher than the L2s), is what a compromised app or a stolen home key adds to its take; while the signer is intact a compromised app can only burn it as fees, since the signer signs for the app key only transactions to the Roles modifier and the Delays. Consequences and story 20 count it.
- **The signer service** (build phase 2 for the trading wallet, phase 6
  for the Safe's app key; slimmed 2026-11-10 after the
  owner's question of what it buys over the chain's own checks; amended
  2026-11-25, ADR-002 D22). The
  engine never signs: it sends the signer an intent (chain, account,
  target, calldata, value, gas, fees, nonce, attempt id) and gets back a
  signed transaction or a refusal. The signer is a separate process in
  this repository and the only identity with permission to ask Cloud KMS
  to sign. **The live key and the signer live in their own cloud
  project**, which the dev deployer cannot touch: in the tracker's dev
  project any workflow on any branch can assume the deployer, which holds
  project IAM admin and KMS admin, so a key there would be within reach
  of anything that can push a branch. The same signer code runs as a
  **test instance** in dev with a **test key** that is a role member only
  on testnet and fork Safes; hermetic and fork tests use a fake signer
  with an anvil key. **One wallet is the exception to "the chain is the
  policy": a trading wallet the signer holds** (amended 2026-11-25 and
  2026-11-26, ADR-002 D26; portfolio-tools' `kms-eoa` account, build
  phase 2). Nothing on chain bounds it, so for its key the signer signs
  only an exact approval to a listed router, a swap through a listed
  router it can read with the wallet as recipient, and a transfer to an
  address on the wallet's destination list. A swap of a token on the
  signer's list must return at least the signer's own quote from that
  token's listed pool, less a tolerance; a buy of any other token counts
  against a per-window budget. It is not sell-only (owner, 2026-11-26).
  The lists and the budget are the signer's own configuration, deployed
  by the owner. These checks are the guard's, mirrored off chain for this
  one wallet; none of them applies to the Safe. **That lighter policy is
  superseded** (owner, 2026-12-23, ADR-002 D30): the wallet is to meet
  the same trading checks as the Safe does through the guard, applied
  by the signer when it signs (the floor and the band against the short
  average, the feed check, the tiers and weak references, the loss lock
  and its measured book, the buy limits, the allowance, the freeze),
  with the differences between a check at signing and a check inside
  the transaction listed and resolved in ADR-002 D30 and ADR-003
  section 6. The lighter policy is what is built and stays in force
  until build phase 2b replaces it. No rule can strand the
  wallet's funds: a transfer of any token to a listed destination is
  always signed, whatever the state of the lists, the quote and the
  budget, within a fee bound of its own (ADR-003 section 5),
  and the owner's own cloud identity can sign with the key
  directly, without the service (ADR-002 D26). This wallet's key is the
  one key with a seed: it is made in the owner's browser at creation,
  shown once to be written down, and imported into the HSM, so the wallet
  outlives the cloud account (owner, 2026-11-26 and 2026-11-27). How the signer is built, and what that added to these rules
  on 2026-12-10 (the refusal of a listed token against anything but its pool's other asset, the stuck-transaction rule, the fee bound per transaction with no count of transactions, the approval reset for known spenders only, the wallet created in the app and what that
  accepts), and on 2026-12-15 (an unlisted token signed against another, a reverted buy's budget given back), is ADR-003 and ADR-002 D26's amendment and D27. Its EVM-side checks of the first draft (an allowlist, caps, a
  price check) duplicated Roles, the registry's limits and the guard's
  checks and are dropped: on EVM the chain is the policy. What it keeps,
  because nothing else can do it: **never send twice**, one nonce per
  attempt, a replacement only at the same nonce with higher fees, the
  same intent returning the same signature, since the process that holds
  the key is the right place to stop a retrying executor from double
  sending; **for the app key, only transactions to the Roles modifier
  and the Delays**, so the key's own gas can be burnt as fees but not
  sent away; **`withdrawAllowance` refused outright**, whatever the role
  says; and **the order policy for venues with no on-chain guard**,
  Hyperliquid first: price within a band of the mark or oracle price,
  size caps per order and per window, a market allowlist, reduce-only
  rules, and a per-window loss counter of the same kind as the guard's
  loss lock, which is what bounds a remote compromise of the executor on
  Hyperliquid, and later Solana. **The freeze needs no feature:** the
  signer can sign only because its service account holds one IAM
  permission on the KMS key, and the owner, with a cloud identity the app
  never has, can revoke that permission or disable the key version from
  the console in seconds, stopping every signature the app's key could
  make on every chain and on Hyperliquid, reversibly; it is a runbook
  entry, the off-chain and instant counterpart of the on-chain pause.
  **The key cannot be extracted** by anyone: Cloud KMS keeps it in a
  hardware security module and signs on request, so what exists outside
  is a permission to ask; under a wrench the owner can be made to ask,
  which is why the on-chain limits, not the signer's policy, are the
  bound in that case, and the policy bounds the remote case. **Accepted
  and recorded** (owner, 2026-11-25): anything that can deploy to the
  tracker's dev environment (a prompt-injected session, a bad
  dependency, a trojan with the owner's GitHub login) can ask the signer
  to sign, and so can drive the app key within its on-chain limits; a
  branch deployed to dev may run live orders. Hardening, last on the
  roadmap: a custody slice that signs only orders the owner approved
  with a passkey; a blocking review session before deploys, enforced on
  the cloud side; and running the signer in Confidential Space with the
  KMS permission bound to the attested container image, so that
  even the project's own cloud credentials cannot call the key from
  anywhere else. The owner's own trades through Rabby never touch the
  signer.

### Boundaries and rules

- **This repository** holds the custody layer: the user stories
  (`docs/stories.md`) the design is measured against, the policies as
  code, the guard, the registry and the approver, the apply and verify scripts, the fork test suite, the Safe deployment scripts published as the setup plan the tracker's onboarding drives, the Hyperliquid multi-sig tooling, the KMS signer service. The portfolio
  tracker keeps the execution engine and talks to this layer through a
  narrow intent API; it records the boundary in its own ADR.
- **Agents never hold any of these keys and never run against mainnet.**
  Fork and testnet only, as the tracker's IBKR rule already says for
  execution. On testnets and private forks agents may arm, sign and
  submit with the test key, which is a role member only on testnet and
  fork Safes (amended 2026-11-25, ADR-002 D22). Nothing in this
  repository places a real order.
- **The fork test suite comes before any policy goes live**: every allowed
  call passes, a list of must-fail calls (a transfer out, an approval to
  another spender or above the exact amount, a router or a `mint` called
  outside the guard, a non-whitelisted token) reverts, and the guard's own reverts hold (a swap past
  the band, an open against a moved spot, a trade larger than the pool's
  depth allows, a pricing hop under its floor, a buy of a non-whitelisted token
  above the degen allowance or in a pool under the absolute floor or
  quoted in another non-whitelisted token),
  on every chain, on every policy change and on a schedule. Policy is code that fails silently; this is what makes it safe to change.
  The security review added to the must-fail list (2026-11-25, ADR-002):
  a route that returns less than the reference pool would pay is replaced
  by the fallback, never kept; a swap sent through a contract, or by a
  key with code on it; a buy after the loss lock has tripped; a buy past
  the new-token or the weak-reference limit; a removed token sold without
  its reference check; a reference from an unlisted factory; a router
  entry that is the registry, the approver, Permit2 or a position
  manager; a position manager passed as a token; a pull whose balance
  change is not the amount; `withdrawAllowance` of a token off the
  stablecoin list; a bridge with a low output, an unlisted chain, an
  exclusive relayer, a message or a foreign refund address, or past the
  fee budget; a Kraken deposit past its allowance; a registry debit from
  any caller but the guard; a skip on the main Delay by the home key; a
  whitelisting-Delay entry that is not an addition; and the CoreWriter
  cases of the Hyperliquid section.
  The decisions of 2026-12-23 added (ADR-002 D31, D34, D36, D37): a skip
  on the main Delay by one key, whichever; an execution on the main
  Delay while the hold runs; a second `invoke` of the hold while the
  hold-used bit is set, by either away key, after a key replacement and
  after a new entry; `invoke` by the home key or the app key; `clear`
  with fewer than three owner signatures, or with signatures for
  another chain or an earlier counter; a call to the Safe through the
  hold from any caller but the Delay; any guard call by a suspended
  key; a suspension cleared by one key; a reference removed by the home
  key at once, or through the whitelisting Delay when the one that
  remains is weak, sale-only, shallower than the token's tier, from an
  unlisted factory, younger than the cooldown, or the last; a
  stablecoin conversion under a tripped lock with a feed missing, stale,
  at zero or disagreeing with the pool, with the sequencer reported
  down or up for under an hour, below the feed-implied rate less the
  tolerance, or past the conversion total.
  **The swap path is not exposed to a field left open** (checked
  2026-11-16 against the ParaSwap `executor` drain; amended 2026-11-25):
  the role allows no
  router call and no approval to anything but the guard, and the guard
  judges a swap by what the Safe's balances show afterwards, not by what
  the calldata names. A route that hands the input to another address
  and returns less than the reference pool would pay is undone and
  replaced by a swap through the reference pool itself; the 2026-11-16
  reading, that the band and the allowances already bounded a caller who
  set the minimum to nothing, did not hold, since the band itself was the
  skim (ADR-002 D1). **The calls that stay direct role
  calls are where that class of mistake can still hide**, and each is
  scoped field by field in the policy with the fork suite proving it: the
  position manager's `decreaseLiquidity`, `collect` and `burn`, every
  address field pinned to the Safe and a zero recipient refused (on
  Uniswap v3 a zero recipient means the manager itself, whose balance
  anyone can sweep), and its `multicall`, `sweepToken`, `unwrapWETH9` and
  the NFT's transfers and approvals refused; every CoreWriter action by
  whole payload, its version byte and action id checked and every
  destination field pinned; the registry's narrowing calls; the Delays'
  execute; for the veto role, the skip on the whitelisting and agent
  Delays and the hold's `invoke`; for the drop role, the main Delay's
  skip; the gas transfer, a pinned
  target with empty calldata. Circle's `depositFor` on HyperEVM is no
  longer one of them (ADR-002 D15).
  Any new direct role call enters the policy with its full parameter list
  written out and a must-fail case per address field.
- Build on Roles 2.1.1 and Delay 1.1.1 with the current unwrapper; migrate to
  v3 only after it has been in production elsewhere. Subscribe to Zodiac's
  security page.

### Chainlink feeds (read 2026-12-23)

The feeds the protected stablecoin conversion uses (ADR-002 D37), from
Chainlink's own address page, each proxy then read on chain: its
description, eight decimals, a current answer and the gaps between its
last six rounds. Observed gaps ran up to about 100 seconds over the
published heartbeat, which is why the registry stores a maximum age per
feed of the heartbeat plus ten minutes. Chainlink's terms of use were
not read. The addresses are checked again on a fork before the registry
is deployed with them.

| Chain | Feed | Proxy | Heartbeat | Deviation |
|---|---|---|---|---|
| Ethereum | USDC / USD | `0x8fFfFfd4AfB6115b954Bd326cbe7B4BA576818f6` | 23 h | 0.25% |
| Ethereum | USDT / USD | `0x3E7d1eAB13ad0104d2750B8863b489D65364e32D` | 24 h | 0.25% |
| Ethereum | DAI / USD | `0xAed0c38402a5d19df6E4c03F4E2DceD6e29c1ee9` | 1 h | 0.25% |
| Ethereum | USDS / USD | `0xfF30586cD0F29eD462364C7e81375FC0C71219b1` | 23 h | 0.3% |
| Ethereum | PYUSD / USD | `0x8f1dF6D7F2db73eECE86a18b4381F4707b918FB1` | 24 h | 0.3% |
| Ethereum | USDG / USD | `0x14f0737d6b705259e521EA6E9E3506AC78dBd311` | 24 h | 0.25% |
| Base | USDC / USD | `0x7e860098F58bBFC8648a4311b374B1D669a2bc6B` | 24 h | 0.3% |
| Base | USDT / USD | `0xf19d560eB8d2ADf07BD6D13ed03e1D11215721F9` | 24 h | 0.3% |
| Base | DAI / USD | `0x591e79239a7d679378eC8c847e5038150364C78F` | 24 h | 0.3% |
| Base | USDS / USD | `0x2330aaE3bca5F05169d5f4597964D44522F62930` | 24 h | 0.5% |
| Base | Sequencer uptime | `0xBCF85224fc0756B9Fa45aA7892530B47e10b6433` | answer 0 is up | |
| Robinhood Chain | USDG / USD | `0x61B7e5650328764B076A108EFF5fa7282a1B9aD2` | 24 h | 0.5% |
| Robinhood Chain | USDC / USD | `0x9e6f4605992a899eE2999999F3Ec80C41F452546` | 24 h | 0.5% |
| Robinhood Chain | USDT / USD | `0xbf3550B6fAe1671da7C238Af12e03Ac586BEf3B1` | 24 h | 0.5% |
| Robinhood Chain | ETH / USD | `0x78F3556b67E17Df817D51Ef5a990cDaF09E8d3A9` | | |

Chainlink lists 64 feeds on Robinhood Chain, a proxy for each stock
token among them, and **no sequencer-uptime feed for that chain**. So on
Robinhood Chain a feed can be up to a day old and inside its heartbeat
after an outage; the agreement with the pool's own average and the
conversion total are what cover that there. HyperEVM has USDC and USDT
feeds and no guard, so nothing reads them.

### Verify before real funds

1. Hyperliquid testnet, the Safe as the account: the same-address Safe,
   Roles and Delay deployed on HyperEVM testnet; a CCTP deposit through the guard from the Base Sepolia Safe (the forwarder hook from Base confirmed here), the recipient pinned by the guard, credited to the Safe's HyperCore account and debited from the allowance; a deposit above the allowance, and one while paused, reverts; a role call straight to CCTP reverts, and so does `depositFor` on HyperEVM; an API wallet approved through CoreWriter by
   two keys, then trading through it from the app and from the web UI; a
   class transfer and a send asset to the system address as role calls,
   the USDC landing on the HyperEVM Safe, and a pinned CCTP burn back to the Base Safe; every CoreWriter action confirmed through the
   precompiles, with the silent-failure report on the node tracker
   reproduced or ruled out; the action check (amended 2026-11-25): a spot
   send, a vault transfer, an add API wallet, an approve builder fee, a
   send asset to any other destination, a limit order, a payload with
   trailing data and one with another version byte, each refused by
   Roles; the CoreWriter asset ids confirmed; the signer's order policy
   and its loss counter refusing an order outside them; a soak of weeks
   before any live funds (owner's condition).
2. A fork of Robinhood Chain, and of Base and Ethereum for the pool kinds
   found there (list amended 2026-11-25, ADR-002):
   - **the swap:** a swap within the band passes and delivers to the
     Safe; a route that returns less than the reference pool would pay is
     undone and the fallback through the reference pool delivers instead,
     for each pool kind; a swap after a move of the pool inside the same
     block is held to the short average and reverts past the band; a
     v3-style pool under the minimum slot count is treated as a pool with
     no history whether or not `observe` answers, a write to a one-slot
     pool inside the window makes its `observe` revert, and a pool grown
     to the minimum answers from one averaging period after the write that
     preceded the growth, whatever is written to it after; a sale
     above the reference and a buy below it pass whatever the gap (the
     bands are one-sided); the deep and thin tiers apply their bands and
     averaging periods; a trade larger than the pool's depth allows
     reverts; a quote priced through a hop under its floor reverts; a
     buy below the caller's minimum reverts; a swap sent through a
     contract, or by a key with code on it, reverts, and passes again
     once the code is removed; the Safe holds no approval to the guard
     after any call;
   - **the feed:** with a fresh feed that agrees with the short average, a
     sale with the pool more than 3% under the feed reverts and a buy with
     the pool under the feed passes; a stale feed, a paused one, and one
     that disagrees with the short average each fall back to the
     short-average rule without blocking;
   - **references:** an add from an unlisted factory reverts; a factory
     and a token queued back to back execute in order; a re-point adds a
     reference after the hour and never replaces one; removing a
     reference by one key at once reverts; the home key's removal
     through the whitelisting Delay executes after the cooldown when a
     second deep reference with history, three days old, remains, and
     reverts at execution in each case of the must-fail list, a
     reference thinned during the cooldown included; either away key
     and the home key each skip a queued removal; with two deep
     references the stricter
     applies; with none deep a sale is still checked against the deepest
     at the wide band and a buy counts against the weak-reference limit;
     time-weighted depth is not moved by liquidity added for one
     transaction; a removed token cannot be bought and its sale is still
     checked;
   - **weak references:** a v4 pool as a live-quote-only reference, the
     quote including the hook; buys past the weak-reference limit revert;
   - **the limits:** the loss lock sums shortfalls in both directions,
     trips at the percentage of the measured book, then refuses a buy
     and a buy-side range open while a sale
     still passes, and clears as the window rolls; under a tripped lock
     a stablecoin conversion at the two feeds' rate passes, one of a
     depegged stablecoin passes at its feed's price, and each case of
     the must-fail list reverts with its own reason and without falling
     back to the pool's price; the conversion total shuts conversions
     and reopens as it ages; the measured book goes
     down on a bridge out, a deposit and a withdrawal, goes up only on a
     refresh, and a swap refreshes it when it is over a day old; a
     refresh from anyone but a trader-role key sent directly reverts; a
     weak-reference token counts at its pool's quote for the whole
     balance; a buy-side range open counts against the buy limits; a buy
     past the new-token limit reverts in the token's first days and
     passes after; lowering a limit or tightening a band by one key
     passes, raising or widening by one key reverts;
   - **the degen path:** a buy of a non-whitelisted token passes under
     the degen allowance in a young pool over the floor, and reverts
     above the allowance, under the floor, or quoted in another
     non-whitelisted token; a `withdrawAllowance` of a listed stablecoin
     to any address passes within the bucket and reverts above it, the
     bucket rolling over one cooldown; of any other token it reverts; a
     degen token bought in one block is sold in the next through any
     route, checked against its first-buy pool; a position manager passed
     as a token reverts, and so does a pull whose balance change is not
     the amount;
   - **the registry and the whitelisting Delay:** an add queued by the
     home key executes after the cooldown and not before; the vault key,
     the third key and the home key each skip it alone; an entry that is
     not an addition reverts; an entry that fails its checks expires and
     the queue moves on; a home-key call that loosens a parameter or
     raises a limit reverts; a removal by the role is immediate; the
     whitelisting Delay's cooldown cannot be changed by the vault key; a
     debit from any caller but the guard reverts;
   - **the approver:** refuses any caller but the guard and any spender
     but the guard, and approves the exact amount only;
   - **routers:** a router added by the home key through the Delay; an
     entry naming the registry, the approver, Permit2 or a position
     manager is refused by the guard at call time;
   - **the freeze:** a suspension set by a role call, and by the vault
     key and the third key through the pause role; with the app key
     suspended its swap reverts and the home key's passes, and the
     reverse; a suspended key still closes a range and still narrows;
     a suspended home key's `withdrawAllowance` reverts; with both
     suspended the degen, Hyperliquid and Kraken allowances read zero at
     once and the guard refuses every call from every key; cleared, with
     the allowances raised again, only through the Delay;
   - **the exit:** with one key suspended, a batch of sales into a
     stablecoin by the other key passes within the band; a filled range
     is collected by either;
   - **range orders:** a single-sided open to the Safe, far from the
     price too; an open on the wrong side of the pool's price or of the
     reference reverts; the close permission on the position manager (a
     partial fill decreased and collected to the Safe, a reload cycle as
     one MultiSend);
   - **bridges:** a bridge to the Safe on a listed chain passes; a low
     output, an unlisted chain, an unmapped output token, an exclusive
     relayer, a message, a foreign depositor or refund address each
     revert; the per-hop fee cap and the per-window fee budget hold;
   - **Kraken:** a `sendToExchange` to the pinned address passes within
     the allowance and reverts above it; to any other address reverts;
     changing the pinned address by the role reverts;
   - **the app key's gas:** a native transfer to the app key's address by
     either trader-role member passes within the week's allowance and
     reverts above it; to any other address reverts; the allowance
     refills after the period;
   - **the must-fail list**, with a direct router call, a direct `mint`,
     the position NFT's transfers and approvals, an approval to another
     spender, and a `collect` to another recipient among it.
3. Safe deployment at the same address on Robinhood Chain from the setup plan, driven from the app with all three keys at hand, the funded Safe at 3 of 3 and born with its Delay through the bootstrap contract, the 2-of-3 Safe on that Delay from the first transaction; the bootstrap construction proved on a fork first; a second chain added with two keys through the Delay; the verifier page passing on the result and failing on a planted module, a substituted app key, a wrong owner and a key with code; the must-fail list on a fork of the new Safe; a role call through Rabby with the Ledger; a two-key withdrawal that waits the cooldown; a
   three-key withdrawal that does not, with a module disabled, also
   while the hold runs; the hold invoked by the vault key alone, a
   queued withdrawal and a queued key replacement both refused during
   it and both executing unchanged after it, a second invoke refused,
   the bit cleared by three Ledger signatures and by no fewer; a drop
   by two keys at once; a skip on the main Delay by any one key
   refused; and the expiration.
4. The audit of the guard, the registry, the approver, the bootstrap and the hold, its findings closed in the fork suite, before any real
   funds pass through them; the source verified on the explorers at go-live.
5. The measurement in the quant-research repository that confirms the
   bands and averaging periods, Robinhood Chain included; the guard's
   adapter reading each Chainlink feed on a fork (the addresses and
   update rules were read on 2026-12-23, "Chainlink feeds" above);
   whether a Ledger will sign an arbitrary delegation (ADR-002, To
   verify).

## Consequences

- **Daily use, one Ledger tap, no vault key:** swaps through Pilot on
  supported chains and through the app's panel on Robinhood Chain; bridges
  the same way; Hyperliquid deposits, and withdrawals back to the Safe,
  from the app; Hyperliquid trading with the browser agent; whitelisting
  a token, a reference, a factory, a router or a feed, or approving a
  Hyperliquid agent, after the delay.
  **Rare, with
  two keys:** moving anything out of the Safe beyond the allowances,
  widening the policy, clearing a suspension, adding a chain, dropping a
  queued entry at once (two owners of
  the 2-of-3 Safe in Safe{Wallet} or
  Rabby's Safe mode, queued through the Delay, executed after the
  cooldown). **One key kept away from home, at once:** suspending a
  trading key, skipping an entry on the whitelisting or the agent queue,
  and, once, holding the main queue for 30 days. **Rarest, with all
  three keys:** the break-glass withdrawal, shortening a cooldown,
  clearing the hold-used bit. With the gas top-up
  automatic, new chains by two keys, and the Hyperliquid agents renewed
  by the app and by the home key (2026-12-15, ADR-002 D28; renewing them
  was the vault key's one routine use, about once a quarter), the vault
  key has no routine use, and the third key is needed only
  in an emergency (owner, 2026-11-25).
- **Changing the policy.** Narrowing is one key, at once. Additions (a
  token with its reference, a further reference, a factory, a router, a
  feed) are the home key's alone, through the whitelisting Delay and its
  cooldown, or the one-hour timer for a further reference; so is the
  removal of a reference that leaves another strong one. Everything
  that widens (a bridge, a pool's parameters loosened, a limit raised, a
  reference removed otherwise, the Roles
  configuration itself, whose owner is the Safe) is a Safe transaction by
  two owners through the Delay and its cooldown. A role member cannot
  widen its own role beyond those delayed additions — the point of the
  design, and the reason the other changes are batched for the vault
  key's visits.
- **What a key holder can take is the value-at-risk table in
  [`docs/stories.md`](../stories.md)** (amended 2026-11-25; it replaces
  the bounds stated here before, which the review found did not hold as
  written: ADR-002, Context). In short: under a wrench attack the home
  key alone can trade within the whitelists and move money between the
  owner's own addresses, the Safe's Hyperliquid account included. The
  one priced exit is the degen allowance, withdrawable in a listed
  stablecoin to any address with the home key, one allowance per
  cooldown window, which the owner hands over under duress by design.
  Beyond it, a thief with capital on a reference pool's scale can push
  that pool around a sale and take up to the sale band on each non-stable
  holding, once, plus up to the loss lock's percentage of the book on
  buys in each three-day window (the accounting is in the loss-lock
  paragraphs above and ADR-002 D32); weak-reference tokens, never-whitelisted holdings, the bridge-fee
  budget, the Hyperliquid balance and allowance, the Kraken allowance and
  a week's gas are the other rows. A coerced whitelisting costs the
  attacker the cooldown, visible on chain and vetoable by one key, and
  then the new-token limit per window for the token's first days, with no
  cap after. Home and vault together take everything after the delay;
  the third key can hold them for 30 days, once, and no longer (owner,
  2026-12-23, ADR-002 D31).
- **A stolen home key**, with no owner to coerce, has the same rows. The
  suspension of that key ends the trading rows the moment the owner
  notices, set with the home key, the app key, the vault key or the
  third key, and the app key goes on running the owner's stops and
  exits; a skip ends a queued whitelisting; the monitoring step is what
  makes noticing likely. If the thief also holds the cloud account, the
  owner suspends both keys with a key kept away from home, then evicts
  the stolen key by two keys through the Delay.
- Custom Solidity is the guard with its adapters, the registry, the
  approver, the bootstrap contract and the hold, audited together, their reverts
  in the fork suite. The guard holds no funds between calls and no
  standing approval; the approver is a Safe module and so has full
  privilege by the Safe's rules, restrained only by its code; the
  registry can at worst widen what the guard allows. Custom policy is
  the other risk, and the same suite answers it.
- Costs accepted: the Hyperliquid balance depends on CoreWriter and on
  the HyperCore-to-HyperEVM USDC link, so it stays at trading size, and
  the freeze does not reach it; five
  contracts to audit and a dependency of every trade, with more gas per
  swap than a plain wallet pays; a coerced whitelisting is
  delayed and visible, not refused; a pool without a price history gives
  a live quote and no band, bounded by the weak-reference buy limit; a
  thin token's reference is cheap to push; a Safe with both trading keys
  suspended cannot sell for the delay; two compromised keys proceed
  after one 30-day hold; a genuine trade can be refused, under the conditions listed
  in portfolio-tools' execution stories; the engine's reload
  cycles are signed role calls, so the KMS key's gas balance and the
  signer's audit volume scale with how actively it trades; anything that
  can deploy to the tracker's dev environment can drive the app key
  within its on-chain limits; the Zodiac
  tooling gap on Robinhood Chain is ours to fill; the design is one
  system (Safe, Roles, Delay, the guard) on every chain, HyperEVM
  included, with HyperCore's contract-account mechanics the one thing not
  of our choosing to rehearse.
- Products that do parts of this for teams exist (karpatkey's Roles
  policies, Cobo Argus, Turnkey's policy engine, Squads' smart accounts).
  None covers Robinhood Chain, Hyperliquid and a brokerage under one policy
  for an individual; that integration, with the fork suite and the
  execution engine, is the thing a business could be built on.

## Solana — proposed, not decided

The same requirements, different toolbox; no Zodiac-Roles equivalent for
swaps is established there. What exists:

- **Squads v4** (audited by OtterSec, Neodyme, Certora, Trail of Bits): a
  multisig with member permissions (initiate, vote, execute), time locks, and
  **spending limits** — per member, per mint, per period, with an optional
  destination whitelist — that move funds without a vote. Transfers, not
  swaps: a swap is a vault transaction executed at threshold.
- **Squads' Smart Account Program** (mainnet 2025): admin keys, permissions,
  session keys, custom policy programs. Whether an off-the-shelf
  "swap-only through Jupiter, output to the vault" policy exists is
  unconfirmed; its docs were not reachable from the session.
- **Turnkey's policy engine**: a TEE-held key whose signing is gated by
  policies over program ids, token mints and amounts; its own write-up
  shows a swap-only Jupiter policy and notes that Jupiter's dynamic routing
  defeats rigid instruction patterns. Enforcement is off-chain, at signing
  time. Range orders are the easier case there: Orca Whirlpools, Raydium
  CLMM and Meteora DLMM (whose single-sided bins are the native limit-order
  idiom) have static instruction and account layouts, and the rule is the
  EVM one (the position owner and every destination token account pinned
  to the trading wallet; transfers of the position mint denied), whichever
  option below is taken.
- **Cloud KMS signs Ed25519**, so the app's Solana key can be hardware-held
  like the EVM one.

Options, in increasing custom code:

1. **Vault plus capped hot wallet.** A Squads v4 vault (2 of 3, Ledger owners,
   time lock) holds the book; a small Ledger trading wallet and the app's
   KMS key each receive a spending limit from the vault (per day, to their
   own addresses only). Trading happens in those wallets with full control
   of what they hold. Exposure under a wrench attack is the hot balance plus
   the daily limit; it is a cap, which the owner has ruled out for Robinhood
   Chain and may rule out here.
2. **Turnkey-held trading key with a swap-only policy** for both the owner
   (passkey) and the app, the vault in Squads. Off the shelf, hosted,
   enforced off-chain; trust moves to Turnkey's TEE and policy engine.
3. **A Squads smart account with a swap-only policy program**, if Squads ships
   one or once their policy interface is documented: the on-chain analogue of
   Roles. To verify first.
4. **A custom guarded-vault program** (a PDA vault; a trader authority may
   CPI into Jupiter with the output delivered to the vault; withdrawals need
   the Squads multisig): the most faithful to the EVM design, and custom
   Rust with an audit.

**Owner's call, 2026-10-24: option 1 is out.** There is no on-chain vault on
Solana, only trading wallets, so the trading wallet itself must carry the
two-key withdrawal rule, which leaves options 2, 3 and 4 — or another
solution found when the work is taken up. No decision yet; the roadmap
carries the open question.
