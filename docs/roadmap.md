# Roadmap

Live status of the custody layer: what is decided, what is being built, what is
queued. Design rationale lives in `docs/decisions/`, not here. What is built
so far is the signer's core and its trading policy (phase 2, below).

## Decided (ADR-001, amended by ADR-002)

The user stories in [`docs/stories.md`](stories.md) are the spec
(owner, 2026-11-05), with the value at risk that remains as a table
there. The security review of 2026-11 changed the design in many places;
[ADR-002](decisions/002-security-review.md) holds each change and its
reason, and ADR-001 reads as the current design. In short:

- **Keys and Safes.** One funded Safe per chain at the same address,
  three owner keys at **3 of 3 for the direct path**, and a fundless
  2-of-3 Safe queuing every other owner action through the Delay. The
  funded Safe is born with that Delay through a **bootstrap contract**,
  so a chain added later needs two keys, not three. The vault key or the
  third key, alone, can **hold the main queue for 30 days, once**
  (until three keys clear the hold-used bit), skip an entry on the
  whitelisting queue, and **freeze a trading key or both**; two keys
  drop a queued entry at once (owner, 2026-12-23: one key no longer
  skips on the main queue, so no key can prevent its own replacement
  for good). The third key is for emergencies only.
- **The trader role**, for the home Ledger and the app's KMS key: swaps
  and range-order opens through **the guard**, range-order closes,
  bridges, Hyperliquid and Kraken deposits under their allowances, the
  registry's narrowing calls, and the app key's weekly gas.
- **The guard.** An admin-less contract that runs the caller's route
  through any whitelisted router and judges the outcome: the caller's
  minimum; the **floor**, what the token's reference pool would pay
  right now, with a fallback swap through that pool when the route
  returns less; a **one-sided band** against the pool's short average,
  10% for a deep pool and 30% for a thin one; and a 3% one-sided check
  against a trusted price feed where one exists, falling back at once
  when the feed is stale or far from the pool. A swap must be sent
  directly by a listed key with no code on it.
- **The registry** the guard reads: the token set with up to three
  references per token (a re-point adds, never replaces; a reference
  must come from a listed factory), weak references for pools with no
  history (Uniswap v4), the routers, bridges and feeds, the bands and
  averaging periods, and the limits: the **loss lock** against the
  measured book (a bound on what a trading key can extract through bad
  execution, not a drawdown stop; stablecoin conversions stay open under
  it at Chainlink's prices), the new-token and weak-reference buy limits,
  the degen, Hyperliquid and Kraken allowances, the bridge-fee budget,
  and a suspended flag per trading key. Narrowing is one key; additions
  are the home key's behind the **whitelisting Delay**, owned by the
  funded Safe, and so is the removal of a reference that leaves another
  strong one; widening is two keys through the Delay.
- **The approver**, a Safe module that grants the guard an approval for
  the exact amount of each call.
- **Hyperliquid:** the same Safe on HyperEVM as the account, fed only
  through the guard's deposit function, CoreWriter payloads checked by
  version and action id, no order action in the role, API wallets for
  trading under the signer's order policy.
- **The app's key** in Cloud KMS behind the signer, in a cloud project of
  their own; a test key for testnets and forks. The **trading wallet**
  the signer holds is to meet the guard's trading checks, applied by the
  signer (owner, 2026-12-23; phase 2b). What is built is its first,
  lighter policy.
- **Built so far:** the signer's core and the trading wallet's lighter
  policy (phase 2, in review). Nothing else in this list exists yet; the
  phases below say when each part is built.
- **Verification:** a standalone verifier page, once per Safe; fork tests
  before any policy goes live; agents never hold a real key and never
  touch mainnet.

## How the build runs (owner, 2026-11-25)

- **Each phase is a chunk the owner can test by hand, end to end.** A
  phase is one pull request per repository it touches, which the owner
  reviews, tests and merges.
- **Agents build smaller pull requests that target the phase branch.**
  The supervising session reviews, deploys, tests and merges those.
- **Security-critical pull requests are the exception: the owner reads
  them before any merge.** That covers all contract code and the signer.
  The Roles policy and the setup plan are treated the same way
  (accepted by the owner, 2026-11-26).
- **Agents work on testnets and private forks with the test key, never on
  a mainnet.**
- **Every pull request body ends with its Manual testing section.**

## Build phases

The phases carry the same numbers in portfolio-tools, whose roadmap lane
"On-chain execution engine" lists the app's side of each. This
repository's side:

| Phase | What the owner can test at the end | Built here |
|---|---|---|
| 1. Paper mode | A paper TWAP on dev; nothing is sent | Nothing |
| 2. A trading wallet held by the signer (owner, 2026-11-25: pulled forward, so illiquid positions can be sold before the multisig is ready) | Send a token to the wallet, arm a TWAP that sells it, stop it, sweep the stablecoins to a listed address | The signer service with the trading-wallet policy; its test instance and test key; the live key in the signer's own cloud project |
| 2b. The guard's trading checks on the trading wallet (owner, 2026-12-23) | Meet, with the wallet, the refusals the Safe will give: a sale past the band, a buy with the loss lock tripped, a stablecoin conversion under the lock, a frozen wallet; run a paper order through the same checks | In the signer: references and the short average, the feed check, the loss lock with reservations and settlement, the buy limits, the conversion, the freeze flag, the paper ledger and `/v1/evaluate`; the shared scenario list |
| 3. The Safes | Create the system on a testnet with three test keys; run the verifier page; queue a two-key action, hold it with one key, see a second hold refused, drop it with two keys, clear the hold bit with three; add a second chain with two keys | Fork harness; bootstrap contract; the hold contract; setup plan; both Delays with expiration; veto role and drop role; verifier page |
| 4. Guarded swaps by hand | Whitelist a token on testnet; swap both ways with the Ledger; see a refused trade with its reason; freeze one key and sell with the other; freeze both; clear a freeze with two keys; remove a reference with one key where another strong one remains | Registry; guard swap; approver; v3-style adapter; whitelisting with the factory list and references; removal, the one-key case included; the suspension per key and pause role; must-fail list |
| 5. Limits | Trip the loss lock; convert one stablecoin into another under it, and see a stale feed refuse that; buy an unlisted token under the allowance; withdraw the allowance; whitelist a v4-only token and meet its buy limit; watch a feed fall back | Loss lock and measured book; the protected stablecoin conversion with the Chainlink feeds; new-token limit; degen path, allowance and sale-only reference; allowance withdrawal; weak references and their buy limit; feed check; remaining adapters |
| 6. The app key | Arm a TWAP on testnet without touching the Ledger; freeze the app key from the app and exit with the Ledger; receive alerts; see the gas top-up | Signer (test instance, test key); app key in the role; gas allowance; event catalogue |
| 7. Moving funds | Bridge between two testnets; meet the fee cap; a Kraken deposit on a fork | Bridge function with its rules, chain list and fee budget; Kraken allowance |
| 8. Range orders through the Safe | Arm a ladder on a testnet Safe and watch it reload by itself, resting far from the price too | Range open and close in the guard; position manager policy; NFT refusals |
| 9. Hyperliquid | Deposit within the allowance on testnet; trade through an agent; approve an agent with the home key after the delay, and veto one; withdraw back; a freeze cancels opening orders and leaves reduce-only ones resting; the exit closes positions and returns collateral | HyperEVM Safe; CoreWriter policy with action checks; the agent Delay and its role; deposit function; signer's order policy and loss counter; testnet soak |
| 10. Go-live | Small real funds on Robinhood Chain first; keys to their places; Hyperliquid last | Audit and its fixes; source verified; the Safe's app key in the signer's project; independent alerts per chain |

What each phase builds here, in detail (phase 1 is the tracker's alone):

2. **A trading wallet held by the signer** (ADR-002 D26). The KMS signer
   service, earlier than first planned: the only identity that can ask
   KMS to sign; never send twice; and the **trading-wallet policy**, since
   nothing on chain bounds this wallet. For the wallet's key it signs only
   an exact approval to a listed router, a swap through a listed router it
   can read with the wallet as recipient, and a transfer to an address on
   the wallet's destination list. A swap of a token on its list must
   return at least its own quote from the token's listed pool less a
   tolerance; a buy of any other token counts against a per-window budget.
   It is not sell-only (owner, 2026-11-26). The lists and the budget are the
   signer's own configuration, deployed by the owner. **No rule may
   strand the wallet's funds**: a transfer of any token to a listed
   destination, an approval set back to zero and the cancelling of a
   stuck transaction are signed whatever the trading rules say, each
   within a fee bound of its own, the reset only for a spender the
   signer knows (ADR-003 sections 5 and 6; owner, 2026-12-10), and a
   break-glass script lets the owner sign with the key from their own
   cloud identity, without the service; it is rehearsed here, on the test
   key and once on the live wallet before it is funded. The wallet's key
   is imported, not made in the HSM: the app makes a seed in the owner's
   browser, shows it once, and sends the key wrapped to a KMS import job (owner,
   2026-11-27). It runs first as the
   **test instance** in dev with a **test key**, then as the live instance
   with the **live key in the signer's own cloud project**, which the
   tracker's deployer cannot touch. The first routers it must read:
   Uniswap's Universal Router (v4 on Robinhood Chain, v2 on Base) and
   Aerodrome's router on Base. How it is built, and the choice of strict
   calldata templates over an outcome-checking helper contract, is
   [ADR-003](decisions/003-signer-build.md) (proposed, 2026-12-04).
   Security-critical: all of it.
   - **Built: the core** (ADR-003's first slice, in `signer/`). The
     tooling and its CI gate; signing with KMS over REST (keccak256 in the
     SHA-256 digest field, CRC32C both ways, DER read strictly, low S, the
     recovery id found by recovery) and a fake key on an anvil key; the
     ledger over Firestore's REST API and in memory, with the
     never-send-twice rules for trades; the ways out, recognised first and
     signed without the ledger or the chain; the policy seam; the caller
     check on Google identity tokens; `POST /v1/sign` and
     `GET /v1/accounts/{account}`; the configuration checked at start.
     The KMS, Firestore and identity-token shapes are from the
     documentation, to be proved on the test instance.
   - **Built: the trading policy** (the second slice). Section 6's rules
     with exact approvals bundled with their swap; strict templates for
     Universal Router 2.1.2 exact-in (v2, v3, v4, hooked v4, Permit2) and
     Aerodrome's router on Base, pinned against 301 real transactions and
     proved on anvil from committed states; the listed-token quote on the
     signer's own node; the rolling budget debited in the claim's commit; a
     gas cap per chain and the ways out's own fee bound. Fees are not in
     the budget and transactions are not counted (ADR-003 section 5).
   - **Built: the approval reset for known spenders only** (owner,
     2026-12-10): a listed router, its Permit2 or a spender kept for
     revoking. Transactions are not counted (owner, 2026-12-11): each is
     bounded by its gas cap and fee ceiling, and the fee question is
     closed in ADR-003 section 5 with its residual.
   - **In review, its own pull request on top of the policy's (owner,
     2026-12-23; ADR-002 D33):** a bundle's approvals replaced like its
     swap, a whole bundle replaced as a bundle, no fee increase past the
     swap's deadline, and two read-only endpoints that return an
     attempt's status and every hash signed for it. As built before it,
     a fee increase for an approval was refused, so a stuck approval
     could not be hurried.
   - **In review: the wallet's creation by import** (ADR-003 section 8,
     "How it is built"): an account in the signer's configuration either
     has a key or is being created; the signer creates the import job,
     imports the key the browser wrapped, never twice, and reports the
     address, which the owner checks against the seed and pins with a
     deploy. Not yet run against the real KMS.
   - **In review: the deployment side** (ADR-003 sections 10 and 11, "As
     built"): the image, the Pulumi program for the live project with
     its grants, audit logs and seven alerts, the break-glass script, and
     the owner's runbook (`docs/runbook.md`). Not yet applied to a real
     project.
   - **Next:** the test instance in dev and the engine's side
     (portfolio-tools); the templates left for later in
     `signer/README.md`. The test instance must take a second wallet
     key, so that the freeze is rehearsed with the wallet started again
     in a new key (`docs/runbook.md`, "Freeze").

2b. **The guard's trading checks on the trading wallet** (owner,
   2026-12-23; ADR-002 D30, D34, D37, D38; ADR-003 section 6b). **Not
   built.** It supersedes the lighter trading policy of phase 2, which
   stays in force until this replaces it. The signer applies, when it
   signs, what the guard will apply inside the transaction: the floor,
   the band against the reference pool's short average, the feed check,
   the tiers and weak references, the loss lock with its measured book,
   the new-token and weak-reference buy limits, the allowance, the
   protected stablecoin conversion and the freeze. What a check at
   signing cannot do, and how each difference is resolved or stated:
   no fallback inside the transaction; every limit counts a pending
   swap at its worst case, replaced by the actual shortfall from the
   receipt and released on a revert or a cancel; the deadline capped so
   that the price read at signing cannot be old at inclusion. The same
   policy evaluates a paper request against a paper ledger and makes no
   signature. One scenario list of allowed and must-fail cases runs
   against the signer here and against the guard in phases 4 and 5.
   Scheduled after phase 2's creation and operations slice, so the
   wallet is usable first; it does not hold phase 3 back, and the
   scenario list is written here first. The ways out and the owner's
   direct use of the key are untouched. Security-critical: all of it.

3. **The Safes.** The fork test harness: a Safe, Roles and Delay
   deployment on a fork of each chain, a policy applied, the allowed list
   passing and the must-fail list reverting; the acceptance test
   everything else is measured against. The **bootstrap contract** that
   installs the main Delay at the Safe's creation (ADR-002 D19), proved
   on a fork before anything else, since the creation data fixes the
   address for good. Same-address Safes by script, published as the
   versioned, hash-pinned **setup plan** the tracker's onboarding drives:
   the funded Safe at 3 of 3, the 2-of-3 Safe on its Delay, the
   whitelisting Delay owned by the funded Safe, both Delays with their
   cooldowns and expiration, the veto role for the vault key and the
   third key, and adding a chain with two keys. **The emergency hold**
   (owner, 2026-12-23; ADR-002 D31): the hold contract between the main
   Delay and the Safe, installed at birth by the bootstrap; the veto
   role scoped to its `invoke` and to the skip on the whitelisting
   Delay only; the drop role for the 2-of-3 Safe; the fork tests D31
   lists (a held execution reverts and executes unchanged afterwards, a
   second invoke refused by every route, the bit cleared by three
   signatures only, the three-key direct path unaffected). The **verifier page**
   (ADR-002 D21), with the verify script (the read-back and the must-fail
   list on a fork, once per Safe). HyperEVM (2026-11-05) and Robinhood
   Chain (2026-11-12) hold the Safe 1.4.1 stack, Roles 2.1.1, Delay 1.1.1
   and the factories at their canonical addresses, read from the chain.
   Security-critical: the bootstrap, the hold, the setup plan, the policy.
4. **Guarded swaps by hand.** The registry (the lists, the references
   with the factory check, the bands by depth and the averaging periods,
   who can change what), the guard's swap (the floor and its fallback,
   the one-sided bands, the direct-sender rule, exact approvals, the
   hard-coded refusals), the approver, the adapter for Uniswap v3-style
   pools (short average, time-weighted depth, the history test by slot
   count, quote and swap), the
   whitelisting flow through the whitelisting Delay (a token with its
   reference, a factory, a router), adding a reference after the hour,
   removal that keeps the sale check, the removal of a reference by the
   home key through the whitelisting Delay where another strong one
   remains (ADR-002 D36), the freeze as a suspension per trading key
   with the pause role (ADR-002 D34; suspending both is the pause), and
   the must-fail list (ADR-001, Boundaries); the apply and verify scripts
   that read the modifier's events (no subgraph on Robinhood Chain); the
   policies for Base, Ethereum and Robinhood Chain as far as swaps go.
   Security-critical: all of it.
5. **Limits.** The loss lock and the measured book; the new-token buy
   limit; the degen path with its allowance and the sale-only reference;
   the allowance withdrawal on the stablecoin list; weak references
   (Uniswap v4 by live quote) with their buy limit; the price-feed check
   with its fallback; the protected stablecoin conversion under a tripped
   lock (ADR-002 D37: each stablecoin's Chainlink feed with its maximum
   age, Base's sequencer-uptime feed, the conversion tolerance and the
   conversion total, and a refusal, never a pool price, when a feed
   cannot be trusted; the feed addresses read on 2026-12-23 are in
   ADR-001); the Aerodrome v2-style and Algebra adapters. To
   settle here on a fork: time-weighted depth on those two adapters, and
   whether Aerodrome's v2-style oracle gives a short average at all.
   Security-critical: all of it.
6. **The app key.** The signer of phase 2 gains the Safe's app key: for
   that key, only transactions to the Roles modifier and the Delays;
   `withdrawAllowance` refused outright; no EVM allowlist, caps or price
   check, since the chain is the policy there. In this phase it runs as
   the **test instance** in dev with the **test key**, a role member only
   on testnet and fork Safes; the tracker's intent API, whose intents
   include opening, reloading and closing a range order (a reload cycle
   is one MultiSend role call). The engine's exit ("close positions into
   stablecoins") is such a batch of sales, signed by whichever trading
   key is not suspended (ADR-002 D34). A paper order for a Safe account
   is checked by simulating its role call with the paper totals applied
   (ADR-002 D38; how the totals are overridden in the simulation is
   settled here). The app key joins the trader role, with
   the weekly gas allowance it draws itself. The event catalogue the
   tracker's monitoring job reads (both Delays' `TransactionAdded`,
   Roles' executions, the registry's and the guard's events, the
   loss-lock trip among them). Security-critical: the signer, the policy
   change.
7. **Moving funds.** The guard's bridge function with its per-bridge
   rules, the token-and-chain mapping, the destination-chain list, the
   per-hop fee cap and the fee budget; the cross-token route off
   Robinhood Chain (USDG to USDC through Across), its call shape
   confirmed on testnet first; `sendToExchange` under the Kraken
   allowance, with the address pinned per chain. Security-critical: all
   of it.
8. **Range orders through the Safe.** The guard's range open on v3-style managers and on
   Uniswap v4's PositionManager, and the v4 close; the position manager's
   close functions in the policy, every address field pinned to the
   Safe; the refusal of a position manager as a token and the typed
   position approval. Security-critical: all of it.
9. **Hyperliquid on testnet, the Safe as the account** (decided
   2026-11-05; ADR-001's Verify step 1): the same-address Safe, Roles and
   Delay on HyperEVM testnet; the CoreWriter policy scoped as `Calldata`
   with the version-and-action check on every payload and no order
   action; a CCTP deposit through the guard from a Base Sepolia Safe, the
   recipient pinned by it and the allowance debited, credited to the
   Safe, the forwarder hook from Base confirmed; an API wallet approved
   through CoreWriter by the home key through the agent Delay (ADR-002
   D28: the entry waits its cooldown, an away key skips one, and any
   other call queued there reverts when executed), the app's own agent
   approved again by a role call, then trading through it under the
   signer's order policy and loss counter; the freeze on Hyperliquid as
   ADR-002 D34 has it (orders that could open or add are cancelled,
   reduce-only ones stay resting, collateral under an open position
   stays) and the exit as its own action; a class transfer and a send
   asset as role calls back to the HyperEVM Safe and a pinned CCTP burn
   to the Base Safe; every action confirmed through the precompiles, the
   node tracker's silent-failure report reproduced or ruled out; the
   refusals; a soak of weeks. Nothing on Hyperliquid goes live before
   this passes. **Which interface the owner trades in** (owner,
   2026-11-12; reordered 2026-11-13, Hyperliquid's own interfaces first),
   tried in this order, each with an agent the Safe approved through
   CoreWriter: the official mobile app through a QR of our own, since its
   desktop-link flow is a master-signed `approveAgent` whose QR carries
   the agent key and the master address to the phone, which then
   natively signs with the agent and reads the master (the payload format
   is undocumented, so it is reverse-engineered and may change with
   releases); the official web frontend connected watch-only as the Safe
   with the agent key seeded in the browser storage it uses, if it
   accepts a stored key without a fresh approval signature (also
   undocumented); then a third-party frontend that supports an agent
   trading for another master, if one exists; and, if all else fails, a
   trading screen in the tracker (portfolio-tools ADR-014).
   Security-critical: the policy, the deposit function, the signer's
   order policy.
10. **Go-live in stages** (owner, 2026-11-12). **The audit** of the
   guard, the registry, the approver, the bootstrap and the hold, its findings
   closed in the fork suite, before any real funds pass through them.
   **The source verified** on the explorers, so that Rabby, Pilot and the
   explorers decode the owner's own calls (owner, 2026-11-25: closed
   source hides names, not policy). **The Safe's app key added to the
   signer's own cloud project**, which the tracker's deployer cannot touch
   and which holds the trading wallet's key since phase 2.
   **Monitoring** (owner, 2026-11-05: yes; shape decided 2026-11-13: the
   tracker's): the runbook for the independent channel per chain, set up
   once by the owner on the Safe and module addresses, covering the veto
   window, app-key executions, balance drops, loss-lock trips and the
   pause, with the alert services' coverage of Robinhood Chain and
   HyperEVM checked first; the channel is a go-live condition per chain,
   and a second recipient is optional. Then the Safes at their final
   thresholds from the first transaction, with all three keys kept at
   home through the testing period; every story exercised with small
   funds, on Robinhood Chain first, until the owner is confident; then
   the vault and third keys go to their locations, and the book moves
   in; Hyperliquid last, after phase
   9's soak, with the balance at trading size.

To verify along the way (ADR-002, "To verify on a fork or testnet"): the
quote and fallback mechanics per pool kind; a v3-style pool's history
judged by its slot count, with what a one-slot pool answers and when
(D10); the bootstrap construction;
the CoreWriter asset ids; whether a Ledger will sign an arbitrary
delegation; the guard's adapter reading each Chainlink feed on a fork
(the addresses, heartbeats and thresholds were read on 2026-12-23, and
Robinhood Chain has no sequencer-uptime feed: ADR-002 D37); the hold, the
suspension per key, the one-key reference removal and the stablecoin
conversion, each with the fork tests its decision lists; and the measurement in the quant-research repository
that confirms the bands and averaging periods.

After phase 10, in this repository: the custody slice that signs only
orders the owner approved with a passkey, and the blocking review session
before deploys (both in the ideas below).

## Queued, no decision made

### Solana expansion
Same requirements, different toolbox (ADR-001, last section). **Ruled out
by the owner (2026-10-24): an on-chain vault with capped hot wallets.** On
Solana there are only trading wallets, so the trading wallet itself must
carry the two-key withdrawal rule. What remains on the table, with nothing
decided and another solution possible when the work is taken up:

- A Turnkey-held trading key with a swap-only policy (program ids, mints,
  amounts), for the owner by passkey and for the app; enforced at signing
  time in a TEE, hosted by Turnkey; Jupiter's dynamic routing limits how
  rigid the policy can be, the CLMM programs (Orca, Raydium, Meteora) do
  not (ADR-001, Solana section).
- A Squads smart account with a swap-only policy program, if Squads' policy
  interface expresses it (their docs to read first; a testnet trial).
- A custom guarded-vault program (a PDA, a trader authority that may call
  Jupiter with the output delivered back, withdrawals through the Squads
  multisig): faithful to the EVM design, custom Rust with an audit.
- Hosting footprint for any Squads-based option: an RPC subscription and
  the executor; Squads' program and app are theirs; a custom policy program
  would be ours to deploy and audit.

### Polymarket, its own PR after this one (owner, 2026-11-13)
The shape is agreed, the ADR section and the story are not written. A
Polymarket **Deposit Wallet owned by the vault key**: the home key cannot
withdraw from it, so under duress or with a stolen home key nothing
leaves Polymarket; the app trades through a **session key**, a KMS
signature under the signer's order policy, which Polymarket's rule keeps
from withdrawing (renewed by the vault key at a fixed 180 days, batched
with its other visits); the **Polygon Safe** (Polygon joins the chains)
feeds it through a pinned destination under a **Polymarket deposit
allowance** with the Hyperliquid one's window and controls; every
withdrawal back is a vault-key action, so the balance is sized for a bank
trip; a lost vault key loses that balance, accepted as understood.
Residual: a sale into an attacker's own bid with the session key, bounded
by the balance plus one allowance per window. Manual trading goes through
the app's screen or a third-party frontend that accepts a session key,
since polymarket.com logs in as the owner. Checks on Polygon's Amoy
testnet first: a Ledger-held owner signing the wallet's EIP-712 batches;
whether a Deposit Wallet has any owner-change or recovery path; what the
owner's Relayer API key can do without the owner's signature. The Safe as
the Polymarket account itself (the V2 exchange accepts ERC-1271 makers)
waits on Roles v3's typed-message signing and on Polymarket's order API
accepting a maker that is not one of its wallets: an idea below.

### Ideas, not committed
- **Hyperliquid withdrawal whitelist**: ask Hyperliquid for a destination
  whitelist on `withdraw3`; it would give the home-key-only withdrawal the
  design cannot offer today.
- **UniswapX intents, and Polymarket orders with the Safe as the maker,
  through the Safe** once Roles v3 ships its typed-message signing
  library: UniswapX as a second swap path on Robinhood Chain that needs
  no router conditions; Polymarket when its order API accepts a maker
  that is not one of its own wallets (the V2 exchange contract already
  accepts ERC-1271).
- **Feeds with attached prices** (Pyth and the like): only feeds the
  oracle network updates on chain are used today (ADR-002 D4), since a
  caller could leave an attached price off; using one would need the
  guard to insist on a fresh price and a rule for when the provider is
  down.
- **An off-site guardian in the veto role**, a third party who can skip a
  queued entry alone while the owner is held; today the owner holds all
  three keys and the veto role's members are the vault key and the third
  key (ADR-002 D16).
- **A block-by-block sampler for reference prices without a free
  oracle** (the keepers idea; owner, 2026-11-09 and 2026-11-25): Uniswap
  v4 pools, which keep no history and are weak references today (ADR-002
  D9), and Uniswap v2 pairs through their cumulative accumulators against
  registry snapshots. **An enclave-run oracle of our own** is the
  off-chain alternative, recorded here: it could combine pools and use a
  median across blocks, but an enclave protects the key and the code,
  not the inputs, and for a token with one thin pool no statistic adds
  information. To pick up if tokens the owner wants cannot get a
  reference with history.
- **Trading on Hyperliquid through CoreWriter under an on-chain list of
  liquid perps**, so that the chain enforces the market list and a cloud
  compromise cannot trade thin markets (ADR-002 D15); a few seconds of
  delay, HyperEVM gas, limit orders only. At the back of the list.
- **A portfolio-wide loss-lock percentage through cross-chain
  reporting**: only the source of the measured book would change. Not
  taken now: it would not be the full portfolio, needs a shared loss
  count, and puts a bridge-like dependency inside a safety limit (ADR-002
  D5).
- **The custody slice with passkey-approved orders**: the signer signs
  only transactions that fit an order the owner approved with a passkey,
  so that code deployed by a session can sit in front of the live key
  without being trusted. Built last, when every order type exists
  (owner, 2026-11-25); it does not stop a page that shows one order and
  has the owner approve another.
- **A blocking review session before deploys**, enforced on the cloud
  side, since a step in a workflow file can be removed by the branch
  being deployed (owner, 2026-11-25: back of the roadmap).
- **The signer in Confidential Space**, with the KMS permission bound to
  the attested container image, so that even the project's own cloud
  credentials cannot call the key from anywhere else; hardening, not
  needed for version one (owner's question, 2026-11-10).
- **A Ledger clear-signing descriptor** (ERC-7730) for the guard's calls,
  accepted into Ledger's registry, so the hardware screen shows the input
  and the minimum instead of a blind-signing hash; low priority, perhaps
  only for a commercial launch (owner, 2026-11-10); until then the app's
  Safe-level simulation is the pre-sign view, and the on-chain limits are
  the control.
- **Scheduled policy drift checks**: the fork suite on a schedule against
  the live policy, since routers and protocols move.
- **A wrench-attack and key-loss drill**: a written runbook and a dry run
  for both (the one-key veto and the pause during the Delay window;
  replacing a lost key with the two others), repeated yearly.
- **The brokerage side**: IBKR's own user permissions (a trading-only
  secondary user; withdrawals only by the primary with its own second
  factor) are the analogue of the role there; worth configuring as part of
  the same posture.
- **Business**: the policy packs with their fork tests, the Robinhood Chain
  tooling, and the Hyperliquid multi-sig operations as an open-source
  library with a hosted layer; the full product (one policy for an
  individual across EVM, Robinhood Chain, Hyperliquid and a brokerage, with
  a bounded execution agent) later, if the own-use version proves itself.
