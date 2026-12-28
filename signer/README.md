# The signer service

The only identity allowed to ask Cloud KMS to sign. The engine in
portfolio-tools sends it an intent and gets back a signed transaction or a
refusal naming its rule. The specification is
[ADR-003](../docs/decisions/003-signer-build.md); this release holds its
first two slices, "the core" and the trading wallet's policy, and the
signer's part of the third, the wallet's creation. Security-critical: the owner reads every line before it
merges.

## What this release does

- `POST /v1/sign`: one intent, or a bundle of up to three at consecutive
  nonces, signed whole or not at all.
- `GET /v1/accounts/{account}`: the wallet's address and, per chain, its
  destinations, fee bounds (for trades and for ways out), routers, listed
  tokens and the budget left in the window as a buy would find it, a
  reverted buy credited (`null` when the ledger cannot be read). It writes
  nothing.
- `GET /v1/accounts/{account}/chains/{chainId}/attempts/{attemptId}` and
  `GET /v1/accounts/{account}/chains/{chainId}/nonces/{nonce}`: what the
  ledger holds for an attempt, or at a nonce, with every hash signed there
  for it ("The status reads" below). They read the ledger only and write
  nothing.
- `POST /v1/accounts/{account}/import-job` and
  `POST /v1/accounts/{account}/import`: **create the wallet** from a key
  wrapped in the owner's browser ("Creating the wallet" below). Both refuse
  once the account has a key. While an account is being created, its
  `GET /v1/accounts/{account}` answers how far the creation is, and it signs
  nothing.
- Raises the fees of a **bundle's transactions one by one**, an approval
  alone included, or of the whole bundle at once ("Replacing a transaction"
  below).
- Signs the **ways out** of section 6 (a native or token transfer to a
  destination, an approval set back to zero for a spender it knows, a
  cancel) for the trading wallet, whatever the ledger and the chain say
  (choice 27).
- Signs a **trade** only as section 6 allows it: a swap on a listed router,
  read by that router's strict template (section 7), with its exact
  approvals bundled before it or none; a listed token against its pool's
  other asset at no less than the quote minus the token's tolerance; a buy
  with a reserve asset within the rolling budget; a sale of an unlisted
  token for a reserve asset, or a swap of an unlisted token for another
  unlisted token, with a minimum above zero and nothing debited (the second
  since 2026-12-15, ADR-002 D27). A reserve asset that is also listed
  (ether) follows the reserve rules against anything but its pool's other
  asset (choice 19).
  Anything else is refused, naming its rule. A quote that cannot be read
  refuses that trade only (`quote-unavailable`).
- Gives a **buy that reverted** its budget back, on one proof only: a
  receipt from the signer's own node, for a transaction it signed for that
  buy, that says it reverted (ADR-003 section 5, 2026-12-15; "The budget"
  below).
- Templates: Universal Router 2.1.2 exact-in through v2, v3 and v4 pools
  (hooked v4 pools included), ERC-20s in through Permit2; Aerodrome's router
  (`swapExactTokensForTokens`) on Base.

## Layout

| Path | What it is |
|---|---|
| `src/main.ts` | Entry point on Cloud Run: reads the environment, wires the real parts |
| `src/start.ts` | Builds the service; refuses to start if a key's address is not the configured one |
| `src/config.ts` | The instance's configuration, validated by hand (section 9) |
| `src/intent.ts` | The request body read into intents, strictly; the hashes the ledger keeps |
| `src/creation/wallet-creation.ts` | The wallet's creation (section 8): the import job, the import and never a second one, what the account shows meanwhile |
| `src/creation/import-record.ts` | The ledger's record of the import, claimed before KMS is asked |
| `src/creation/import-request.ts` | The body of `/import`, read strictly |
| `src/creation/creation-kms.ts` | What the creation needs from KMS, behind an interface |
| `src/creation/wrap-private-key.ts` | What the browser does: the key's PKCS #8 and its wrapping. WebCrypto only, no import; the service never calls it, the app is to use the same file |
| `src/strict-json.ts` | The validation helpers both of the above use |
| `src/refusal.ts` | Every rule's name and its sentence for the owner |
| `src/service.ts` | The order of the checks: shape, way out, an approval's replacement, policy, ceiling, ledger, key; the status reads |
| `src/http/server.ts` | The endpoints over Node's `http` |
| `src/auth/caller-check.ts` | The caller check's interface |
| `src/auth/google-id-token.ts` | Google identity token verified with Node's crypto; the callers' list |
| `src/policy/policy.ts` | The seam a policy plugs into: way out, allowed trade, or refusal |
| `src/policy/ways-out.ts` | Section 6's first table |
| `src/policy/trading-wallet.ts` | Section 6's trading rules: deadline, approvals, the cases in order |
| `src/policy/approvals.ts` | The exact approvals a swap is allowed to bring, and their match |
| `src/trade-config.ts` | Routers, reserve assets, listed tokens and their pools, the budget: read strictly |
| `src/templates/templates.ts` | Which template reads a call to a listed router |
| `src/templates/universal-router.ts` | Universal Router 2.1.2's exact-in template (v2, v3, v4) |
| `src/templates/aerodrome-router.ts` | Aerodrome's router template |
| `src/templates/strict-abi.ts` | Decode, re-encode, compare byte for byte |
| `src/templates/swap-reading.ts` | What a template reads out of a swap |
| `src/quote/quote.ts` | A listed token's quote through its pool, on the signer's own node |
| `src/quote/dollars.ts` | A reserve amount in micro-dollars (stablecoin at par, ether through its pool) |
| `src/rules/budget.ts` | The rolling budget: what is spent in the window, the lookups that credit a reverted buy, the debit written with the claim |
| `src/ledger/budget-record.ts` | The budget's ledger document: each debit with its outcome |
| `src/chain/receipt-reader.ts` | A transaction's receipt status over JSON-RPC, read strictly |
| `src/chain/json-rpc.ts` | The node endpoint: JSON-RPC with the chain id checked on every read |
| `src/chain/chain-caller.ts` | `eth_call` at `latest`, behind an interface |
| `src/policy/policies.ts` | Which policy an account kind is held to |
| `src/rules/never-send-twice.ts` | Section 5's rules for trades, replacements included; the budget's debit rides in the claim's commit |
| `src/ledger/store.ts` | The ledger's storage interface: create-if-absent, replace-if-unchanged, all or none |
| `src/ledger/records.ts` | What the ledger holds, and under which document ids |
| `src/ledger/firestore-store.ts` | That interface over Firestore's REST API |
| `src/ledger/way-out-record.ts` | A way out recorded after it is signed, and listed at its nonce |
| `src/ledger/status.ts` | The status reads: an attempt's or a nonce's record, from the ledger alone |
| `src/chain/nonce-reader.ts` | The chain's nonce for the account, over JSON-RPC |
| `src/kms/signing-key.ts` | The key's interface: public key, sign a digest |
| `src/kms/kms-rest.ts` | That interface over Cloud KMS's REST API |
| `src/kms/kms-rest-creation.ts` | The creation's calls over Cloud KMS's REST API |
| `src/kms/der.ts` | The DER signature read strictly; low-S normalisation |
| `src/kms/public-key.ts` | The PEM public key read strictly; its address |
| `src/signing/sign-transaction.ts` | The signed EIP-1559 transaction's assembly and the recovery id |
| `src/google/*.ts` | CRC32C, the metadata server's access token, Google error bodies |
| `config/test-instance.example.json` | An example configuration with anvil's addresses |
| `test/` | Hermetic tests; `test/support/` holds the fakes, `test/fixtures/` the documented shapes and the real router transactions |
| `test/fork/` | The templates proved on anvil loaded with committed states (`states/*.json.gz`), the approval reset after each swap, a reverted buy's receipt and credit on each first chain, and a bundle raised part by part on each router |
| `scripts/capture.ts` | `pnpm capture`: how the router transactions and the fork states were captured |
| `scripts/break-glass.ts` | The owner's way to sign one transaction with the wallet's key and their own access token, without the service (`docs/runbook.md`, "Break-glass") |
| `scripts/pinned-key.ts` | The owner's check that the key version each account pins gives that account's address, before any command on the key. Reads the public key, signs nothing (`docs/runbook.md`, "Every session") |

## Running it

```sh
pnpm install --frozen-lockfile
pnpm gate        # lint, typecheck, tests with coverage, build
```

Runtime dependency: `viem`, nothing else. Install scripts are off (`.npmrc`).

The fork tests run inside `pnpm gate`, on anvil from npm
(`@foundry-rs/anvil`, a development dependency pinned to 1.7.1). Its binary
comes as a plain file in the platform package (`@foundry-rs/anvil-linux-amd64`
and its siblings, optional dependencies), so no install script is needed;
the package's postinstall only downloads a fallback when the platform
package is missing, and it does not run here. Anvil loads each committed
state with `--load-state`, the chain id and the block's timestamp: no fork
URL, no key. Without anvil the fork tests are skipped locally and fail in CI
(`CI=true`), and a last test fails unless every vector ran.

The fixtures were captured once with `ALCHEMY_API_KEY=… CAPTURE=vectors|forks
pnpm capture` (read-only calls; the key stays in the capture's relay, is
never given to anvil, and every file written is checked not to hold it; a
state is written only if a fresh anvil loaded with it gives the same
outcome). Nothing else reads the key.

The process reads `SIGNER_CONFIG` (the configuration file's path), `PORT`,
and `SIGNER_NODE_ENDPOINT_<chainId>` for each configured chain (the
deployment fills it from the secret the configuration names). It refuses to
start on an invalid configuration, a missing endpoint, or a key whose
address is not the configured one. For an account being created there is no
key to check, and nothing is asked of KMS at start.

## Not yet proved against the real services

The request and response shapes of Cloud KMS, Firestore, the metadata
server and Google's identity tokens are written from Google's documentation,
not from a live call. Each file that uses one says so at its top, and so do
the fixtures the tests use. ADR-003's "To verify at build" proves them on the
test instance.

## Choices

Where ADR-003 is silent, the more conservative reading was taken.

1. **The wire form of an intent.** `{ "intents": [ … ] }`, each intent with
   exactly the fields of ADR-014's list: `attemptId`, `account`, `chainId`,
   `to`, `data`, `value`, `gas`, `maxFeePerGas`, `maxPriorityFeePerGas`,
   `nonce`. Amounts are decimal strings; the chain id and nonce are JSON
   integers. Any other field (an access list, a gas price, a type) is
   refused, and so is a missing target (no contract creation). The signer
   builds EIP-1559 transactions with an empty access list only.
2. **`{account}` is the account's configured id** (e.g. `trading`), not its
   address: the app asks for the address before it shows it. The ledger is
   keyed by the address, since nonces belong to the address on chain.
3. **One trade, one nonce** is read twice over.
   - **An attempt id is signed at one nonce, ever.** One held at any other
     nonce, consumed or not, is refused (`attempt-at-another-nonce`): the
     signer cannot tell whether the attempt's own transaction consumed that
     nonce, so an engine that lost the answer and retried at the next nonce
     would otherwise trade twice. A trade resumed at a new nonce is a new
     attempt (ADR-003 section 5). No chain read is needed for this. The
     attempt's index document is created once, with "must not exist", in the
     claim's own commit, and never moved.
   - **The same transaction** (target, calldata, value) held at a nonce the
     chain has not consumed refuses a second one (`trade-at-another-nonce`).
     Its index document is written in the claim's commit and moves once the
     chain has consumed the nonce. A consequence the engine must expect: two
     slices approving the same amount to the same router are the same
     transaction, so the second waits until the first is mined.
4. **A nonce is consumed** when the account's transaction count at the
   `latest` block is above it. The chain is read only when a transaction of
   the request is held at another nonce; that is the only reason to read it.
5. **A replacement** must raise both the maximum fee and the priority fee
   strictly, and keep the gas limit as well as the target, calldata and
   value. Only the latest version at a nonce is "the same intent": asking
   again for an earlier, lower-fee version is refused. Each transaction of
   a bundle is replaced on its own ("Replacing a transaction").
6. **A bundle** holds at most three intents (two approvals through Permit2
   and the swap), for one account and chain, at consecutive ascending
   nonces, each with its own attempt id (ADR-014: one attempt per
   transaction). A bundle is claimed whole at free nonces, or asked again at
   the nonces it holds, each transaction as it was or with higher fees. A
   bundle with some nonces held and some free is refused
   (`bundle-nonce-already-claimed`). A way out is never inside a bundle.
7. **The fee bounds**, per chain, all required at start.
   - A trade: `maxFeePerGas` at most `tradeMaxFeePerGasWei`, and its gas
     limit at most `tradeMaxGas` (section 5, "What the ceiling must cover").
   - A way out has its own bound (owner, 2026-12-10): `maxFeePerGas` at most
     `wayOutMaxFeePerGasWei` and its gas limit at most `wayOutMaxGas`, checked
     from the configuration alone, before anything else is read. Past it, it
     is refused with `way-out-fee-bound`, whose sentence names the ways past
     it: break-glass, or the seed.
   - The configuration is refused at start when a way out's fee ceiling is
     under 110% of the trade's (a cancel must be able to replace a trade
     stuck at the trade's ceiling, and nodes ask a replacement for 10% more),
     or when a gas cap is under 21,000 (a plain transfer).
8. **A failed commit**: ALREADY_EXISTS, FAILED_PRECONDITION and ABORTED are
   read as a conflict, anything else as the ledger being unavailable; either
   way nothing is signed and the same intent may be sent again. (The exact
   error is ADR-003's to verify.) A claim whose commit outcome is unknown is
   completed by the same intent later.
9. **The signature is stored before it is returned.** If it cannot be
   stored, nothing is returned; the claimed record stays, and the same
   intent completes it (with a new signature: the first one never left the
   service).
10. **A way out is recorded before the answer is sent**, best effort and
    within 2 seconds for the whole recording (`WAY_OUT_RECORD_BUDGET_MS`).
    A failure, or a ledger that does not answer in time, is logged
    (`way-out-not-recorded`) and the signed transaction is still returned:
    a hanging Firestore delays a way out by at most 2 seconds and never
    refuses it. The recording is not moved after the response, since Cloud
    Run may throttle the CPU once the response is sent. The same commit
    lists the way out in its nonce's document (`ways-out-at/`), which the
    status reads show; a conflict there (another way out at the same nonce
    at the same time) is read again and retried once inside the same 2
    seconds, then logged like any other failure.
11. **Checks that come before the way out** are the request's validity only:
    a known caller, a well-formed body, a known account and chain, a
    priority fee not above the maximum fee (no EIP-1559 transaction can carry
    that), and not inside a bundle. None of them reads the ledger, the chain
    or a trading rule.
12. **The wallet's own address is not allowed as a destination** in the
    configuration: a transfer of nothing to itself is the cancel.
13. **A key version must be at the HSM protection level** and its algorithm
    `EC_SIGN_SECP256K1_SHA256`; any other answer from KMS is refused.
14. **The caller's token** must carry `email` and `email_verified: true`,
    so the engine asks the metadata server for its identity token with
    `format=full`. Its audience is the configured `audience`, the service's
    URL.
15. **The node endpoint** reaches the process as an environment variable
    filled from the secret the configuration names; the read checks the
    endpoint's chain id each time, and never logs or quotes the URL.
16. **A swap's deadline** must lie after now and at most an hour ahead
    (`deadline-out-of-range`); the Permit2 approval's expiration is that
    deadline (an expiration of zero means the current block only).
17. **Approvals are all or nothing.** A swap brings either no approval or
    exactly the ones its route needs: for the Universal Router, the token's
    approve of Permit2 for the amount in, then Permit2's approve of the
    router for the amount in until the deadline; for Aerodrome, the token's
    approve of the router for the amount in. A new approval on its own, or
    one for another amount or spender, is refused
    (`approval-not-for-its-swap`). An approval already signed in a bundle is
    raised on its own ("Replacing a transaction").
18. **Two listed tokens.** A trade is held to the quote when one token's
    listed pool holds exactly this pair, whether or not the other token is
    listed against something else (a token listed against ether, where
    ether is listed against a stablecoin, trades against ether on its own
    pool's quote). Where each is listed against the other, both pools'
    floors hold. Where neither pool holds the pair, rule 19 decides.
19. **A reserve asset that is also listed** (ADR-003 section 6, clarified
    2026-12-10). Ether is listed, since it is valued through its own pool,
    and it is a reserve asset. The cases run in this order:
    1. a listed token against its listed pool's other asset: the quote
       floor (ether against its pool's stablecoin included);
    2. otherwise, a listed token that is not a reserve asset, on either
       side: refused (`listed-token-against-other-asset`);
    3. otherwise the reserve rules: a reserve asset in is a buy, debited at
       its dollar value, whatever comes out (ether for an unlisted token, a
       stablecoin for ether that is not its pool's side, ether for a
       stablecoin that is not its pool's side); else an unlisted token is
       sold, for a reserve asset or for another unlisted token, and passes
       on a minimum above zero (`sale-minimum-zero` otherwise), with
       nothing debited. The refusal `unlisted-against-unlisted` was removed
       on 2026-12-15 (ADR-002 D27): it bounded nothing, since the same
       holding can be sold for a reserve asset at any minimum above zero.
       A listed token is never let through by this case: step 2 has
       already refused it.

    The native coin and WETH are distinct tokens; either may be the listed
    one, and the other is then a plain reserve asset.
20. **A buy is a reserve asset in**, whatever comes out: it is debited, and
    never read as a sale for a reserve asset.
21. **Ether is valued at the price of a small amount** through the
    configured pool: the pool's quote for a thousandth of an ether, applied
    in proportion and rounded up. A large buy therefore counts in full; its
    own sale quote would count it for less, and never for more than the
    pool's stablecoin side. The price is below the pool's mid price by the
    pool's fee. A stablecoin is valued at par, rounded up to the
    micro-dollar, its decimals checked on chain.
22. **The debit stays** once the claim's commit holds it, even if the key
    then fails; the same intent completes the claim without a second debit,
    and a replacement is not debited. Only a reverted buy is credited
    ("The budget"); a buy that was never signed has no transaction to look
    up, and keeps its debit.
23. **The account view's budget left** is the budget a buy would find: the
    same lookups, a reverted buy credited, nothing written. It is `null`
    when the ledger cannot be read; the view never invents a figure. A
    receipt that cannot be read leaves that debit counted.
24. **Calldata is canonical or refused.** It is decoded, encoded again, and
    compared byte for byte: trailing bytes (the Uniswap interface's 22-byte
    suffix among them) and v4 swaps encoded without `minHopPriceX36` (the
    layout before 2.1.2, which the deployed router reads differently) are
    refused.
25. **A v4 swap's minimum** is the larger of the swap action's minimum and
    the TAKE_ALL minimum; an Aerodrome swap's minimum is its argument,
    checked against the amounts the route computes.
26. **The Universal Router template reads the call, not the address**; the
    policy checks the target is the listed router of that chain, so another
    chain's router is `router-not-listed`.
27. **The approval reset is a way out for known spenders only** (ADR-003
    section 6; owner, 2026-12-10). `approve(spender, 0)` is the way out
    `approval-to-zero` only when `spender` is, for that chain, a listed
    router, the Permit2 a listed router names, or an address on the chain's
    `revokeOnlySpenders`. Any other spender is refused from the
    configuration alone, `approval-reset-unknown-spender`, whatever the
    target and whether alone or in a bundle; it never reaches the trade
    rules, which sign no approval of zero (the spender they build is a
    router or its Permit2, a way out, refused inside a bundle).
    `revokeOnlySpenders` (possibly empty) holds no zero address, no
    duplicate, and no listed router or Permit2: a router taken off the list
    is moved there, not copied, and listing it in both is refused at start
    as a mistake.

## Replacing a transaction

A wallet's transactions land in nonce order, so a stuck approval holds back
the swap behind it. ADR-003 section 5: in a bundle each transaction is
replaced on its own, and replacing the swap does not need the approval
again.

- **What the ledger keeps.** When a bundle is first claimed, each
  approval's record names the swap the policy matched it with, byte for
  byte: the swap's nonce and its deadline. The swap's record names none.
  Every replacement carries this over unchanged. A record written before
  the field existed has none, and is never raised as an approval.
- **The swap alone** is raised as any trade: the policy reads it again (the
  quote, the deadline, the budget rules), then the replacement rules.
- **An approval alone.** The policy refuses a lone approval, since it
  cannot know which swap it serves. So for a request of one intent the
  ledger is read first. If the nonce holds an approval's record for the
  same attempt, the policy is not asked, and in this order:
  1. the target, calldata, value and gas limit must be the record's
     (`replacement-changes-transaction`);
  2. its spender must still be listed in today's configuration: a listed
     Aerodrome router, the Permit2 a listed Universal Router names, or
     for Permit2's own approval that router
     (`approval-spender-not-listed`). The record proves the approval was
     validated with a swap once; a router taken off the list since gets
     no further signature, not even the stored one. A whole bundle sent
     again is refused the same way, by the policy;
  3. the trade's fee ceiling and gas cap (`fee-ceiling`, `gas-cap`);
  4. the same intent again, already signed, returns what is stored. The
     swap's deadline is not looked at: nothing new is signed;
  5. anything that asks the key needs the swap's deadline still ahead
     (`approval-swap-deadline-passed`): after it the swap cannot execute,
     so no new signature is made for its approval, and the way on is the
     cancel at that nonce. That covers a fee increase, and the same
     intent claimed and never signed (the key did not answer), which is
     signed now only while the deadline is ahead. For a fee increase
     both fees must be higher (`replacement-fees-not-higher`), and the
     record is rewritten under its version before the key is asked, the
     hashes signed there before kept.

  If the ledger cannot be read at this step, the request is refused
  (`ledger-unavailable`), a lone swap included: a trade needs the ledger
  anyway.
- **A whole bundle** whose every nonce is held is resolved entry by entry.
  An entry equal to its record is returned as stored, or signed now if it
  was never signed. Any other entry must be a replacement of its record:
  the same attempt (`bundle-nonce-already-claimed` otherwise), the same
  transaction (`replacement-changes-transaction`), both fees higher
  (`replacement-fees-not-higher`). The whole bundle has passed the policy
  first, as any bundle does. Every rewritten record goes in one commit,
  each under its version; a conflict refuses the whole bundle
  (`ledger-conflict`) and nothing is signed. A bundle is still signed whole
  or not at all.
- **What stays refused.** A new lone approval, at a free nonce, to any
  spender: `approval-not-for-its-swap` for a token's approval,
  `not-a-wallet-transaction` for Permit2's, as before. A lone approval at a
  held nonce under another attempt goes to the policy and is refused the
  same way. At a swap's nonce nothing is an approval. A part of a bundle
  sent as a smaller bundle (the Permit2 approval with the swap, without the
  token's approval) is refused by the policy (`approval-not-for-its-swap`):
  once the token's approval has landed, the other two are raised one at a
  time.
- **No budget debit** is written for a replacement, of a bundle or of one
  transaction: the attempt was debited when it was first claimed.

## The status reads

`GET /v1/accounts/{account}/chains/{chainId}/attempts/{attemptId}` finds
the nonce an attempt was claimed at; `GET
/v1/accounts/{account}/chains/{chainId}/nonces/{nonce}` reads a nonce. Both
pass the caller check, read the ledger only (no key, no chain, no policy, no
quote) and write nothing, so the engine can find out what was signed after
a lost response without asking for a signature. An attempt id in the path is
URL-decoded and must be one the intent parser accepts.

Both answer the same fields: `account`, `chainId`, `nonce`, `attemptId`,
`kind` (`approval` or `swap`; an approval also carries `forSwap`, the
nonce and deadline of its swap), `to`, `data`, `value`, `gas`, the current
`maxFeePerGas` and `maxPriorityFeePerGas`, `claimedAt`, `signed` (the
latest signed transaction's `hash` and `raw`, or `null` when it is claimed
and not yet signed), `signedHashes`, `waysOut`, `waysOutMayBeIncomplete`
and `waysOutUnreadable`.
Amounts are decimal strings. A record written before approvals named their
swap reads as `swap`.

- `signedHashes` is complete: every transaction signed at that nonce for
  the attempt, oldest first. A signature is stored on its record before it
  is returned, so none leaves the signer without being on the list.
- `waysOut` (`hash`, `kind`, `signedAt`) is best effort, and
  `waysOutMayBeIncomplete` is always true: a way out is recorded after it
  is signed, only when the ledger answers within its 2 seconds, so a way
  out signed while the ledger could not be reached is not listed.
- `waysOutUnreadable` is true when the list at that nonce exists and
  cannot be read. The read still answers the record, which is the
  complete part, with `waysOut` empty. A record or an index entry that
  cannot be read fails the read (`ledger-inconsistent`).

## Creating the wallet

ADR-003 section 8. The key is made from a seed phrase in the owner's
browser; only the key wrapped to a KMS import job leaves it.

**An account has one of two shapes in the configuration.** Any other mix
refuses the start.

| | It has a key | It is being created |
|---|---|---|
| Fields | `id`, `kind`, `chains`, `address`, `kmsKeyVersion` | `id`, `kind`, `chains`, `kmsCryptoKey` |
| At start | The key must give the address | Nothing is asked of KMS |
| Signs | As its policy allows | Nothing, a way out included: `account-has-no-key` |
| Status reads | From the ledger | 404, as for an empty ledger (the ledger is keyed by the address, and there is none) |
| Creation endpoints | `account-has-a-key` | Work |

`kmsCryptoKey` is the crypto key's name without a version
(`projects/…/locations/…/keyRings/…/cryptoKeys/…`), the key's own name at
most 50 characters. It may not be the key of another account.

**The steps.**

1. The owner creates an empty crypto key: purpose `ASYMMETRIC_SIGN`,
   protection level `HSM`, algorithm `EC_SIGN_SECP256K1_SHA256`, import-only,
   with no first version. The owner grants the service account the creation's
   permissions (below), puts the account in the configuration in its second
   shape, and deploys.
2. The app calls `POST …/import-job` until `state` is `import-job-active`.
   The answer then carries the job's public key and expiry. The first call
   creates the job; the others return it. Google's guide says that a job can
   take a few minutes to become active, and it expires after three days. A
   call within an hour of that expiry, or after it, creates the next one:
   the owner still has the seed's screen to go through.
3. The browser makes the seed, shows it, has some of its words repeated,
   and wraps the key with `wrapPrivateKey(privateKey, the job's public
   key)`. It derives the public key the encoding carries from the private
   key itself.
4. The app calls `POST …/import` with `{ "wrappedKey": base64 }`, and
   nothing else: the signer uses the job it last handed out. A key wrapped
   to that job imports until the job expires.
5. The app reads `GET /v1/accounts/{account}` until `state` is `imported`.
   `keyVersion` then holds the version's full `name`, the `address`
   derived from its public key, and `importedByThisSigner`.
6. **The owner compares that address with the one the seed gives in an
   ordinary wallet**, replaces `kmsCryptoKey` with `address` and
   `kmsKeyVersion` in the configuration, takes the creation's permissions
   away, and deploys. It is an ordinary account from then on.

**The answers.** Both endpoints answer `{ state, importJob, keyVersion }`,
and the account's `GET` answers the same under `creation` beside `id`,
`kind` and `instance`. It has no `address` of its own until one is pinned, so
nothing can take the derived one for a deposit address.

| `state` | Meaning |
|---|---|
| `no-import-job` | None yet, or the last one expired |
| `import-job-pending`, `import-job-active` | `importJob` holds its state, public key (PEM, once active) and expiry |
| `import-pending`, `imported` | `keyVersion` holds the version, its address once imported, and `importedByThisSigner`: true only for the version KMS answered this signer's import with. False for a version that was in the crypto key before, was made outside this service, or showed up after an import that got no answer: the key's audit log says who made it |
| `import-failed` | KMS made the version and could not import into it; `failureReason` is KMS's own. It can be tried again |
| `import-outcome-unknown` | An import was started and KMS shows nothing for it. See below |
| `key-version-not-usable` | The version is disabled, destroyed, or in a state this signer does not know. The owner looks at it |

**Never import twice.** The account's crypto key gets at most one usable
version through this service.

- The import is claimed in the ledger (`wallet-imports/`, one record per
  crypto key) before KMS is asked. Two requests at once: one claims, the
  other gets `ledger-conflict`.
- Nothing is imported while the crypto key holds any version that is not
  `IMPORT_FAILED`. A destroyed one counts: KMS can restore it from its
  original material. So does a state this signer does not know.
- **The same wrapped key again** (a retry, a lost response) reports what
  the crypto key holds and imports nothing. Another wrapped key is refused,
  `import-already-made`. The padding is random, so wrapping the same private
  key again gives another wrapped key: a retry sends the same bytes.
- **An import that failed**, and that KMS answered, can be tried again with
  no edit of the ledger: wrap the key again and send it. KMS has discarded what was sent and numbers
  the next version one higher, so the version to pin may be `…/2`. The signer
  never imports into the failed version, which would need a permission that
  also changes the state of versions.
- **An import that KMS refused** (`import-rejected`: a missing permission, for
  example) made nothing, and may be sent again as it is.
- **A version is this signer's only when KMS answered with it.** After an
  import that got no answer, a version numbered next may be anyone's. A usable
  one is shown with its address and `importedByThisSigner: false`, and blocks
  every further import. A failed one changes nothing: it does not free the
  claim, since the signer's own request could still land.
- **An outcome that stays unknown** (no answer came, and the crypto key holds
  no usable version) is not tried again, however long it has been: the first
  could still land, and Google documents no limit after which it cannot. If the account
  still reads `import-outcome-unknown` after a few minutes, **the owner creates
  a new crypto key, names it in `kmsCryptoKey`, and deploys**; the creation
  starts over on a clean record. The ledger is never edited by hand. The old
  key is left unused, and a version that appears in it later is destroyed.

**What the service account needs.** Read from each method's reference page.

| Permission | On | For | Kept afterwards |
|---|---|---|---|
| `cloudkms.cryptoKeys.get` | the crypto key | that it is import-only, HSM, for signing | no |
| `cloudkms.cryptoKeyVersions.list` | the crypto key | that no usable version exists; the import's state | no |
| `cloudkms.cryptoKeyVersions.create` | the crypto key | the import | **never** |
| `cloudkms.importJobs.create` | the key ring | the import job | **never** |
| `cloudkms.importJobs.get` | the key ring | the job's state and public key | no |
| `cloudkms.importJobs.useToImport` | the key ring | the import | **never** |
| `cloudkms.cryptoKeyVersions.viewPublicKey` | the crypto key | the address; every start | yes |
| `cloudkms.cryptoKeyVersions.useToSign` | the crypto key | signing; not used by the creation | yes |

The predefined role `roles/cloudkms.importer` does not hold
`cryptoKeyVersions.create`, so it is not enough by itself.
`cryptoKeyVersions.update` is asked for only by an import into an existing
version, which this service never does. The fake KMS checks these permissions
on every call, so the tests prove the list against the documentation, not
against the real service.

**What is never written.** The wrapped key and the body of `/import` are in
no log line, no refusal and no document; the ledger holds the wrapped key's
SHA-256.

**To verify on the test instance, with a throwaway test key** (ADR-003, "To
verify at build"): that a secp256k1 key wrapped by a browser imports into an
HSM key. Steps 1 to 5 above with the well-known anvil key
`0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d`, and
step 3 done by `wrapPrivateKey` in the browser the owner uses. Expected:
`imported`, at `…/cryptoKeyVersions/1`, with the address
`0x70997970C51812dc3A010C7d01b50e0d17dc79C8`. If it reads `import-failed`,
its `failureReason` says why. Then pin it, deploy, and sign one testnet
transaction.

## Status codes

200 signed or described; 400 a malformed request, or an attempt id the
intent parser would not accept; 401 no valid identity token; 403 a caller
not on the list; 404 an unknown path, account or chain, or nothing held for
that attempt or at that nonce; 422 a refusal under a rule (a status read
that finds a record it cannot read answers `ledger-inconsistent` here); 503
a status read or a creation call that could not reach the ledger
(`ledger-unavailable`) or Cloud KMS (`key-service-unavailable`); a signing
request refused under the first answers 422, as every refused signature
does; 500 an internal error, nothing signed.

## The quote

A listed token's quote is read on the signer's own node endpoint (section
9's secret), at `latest`, through `ChainCaller`: Uniswap v2 pairs by their
reserves and the 0.3% formula, Aerodrome pools by `getAmountOut`, Uniswap v4
pools by the V4Quoter's `quoteExactInputSingle`. It trusts: the node to
answer honestly for the chain id it reports; the configured pool, quoter and
hooks addresses; the pool's state in the latest block (a pool moved in the
same block, or a sandwich around the trade, is not seen: the tolerance is
the only margin). It does not trust the engine's figures. A fee-on-transfer
token makes the quote overstate what arrives, which refuses rather than
allows. A read that fails, or a chain id that differs, refuses that trade
only.

## The budget

A rolling window per account and chain (`budgets/{address}-{chain}`), a list
of debits `{attemptId, at, microDollars, outcome, hash}`. A buy's debit is
computed before the claim and written in the same Firestore commit as the
nonce claim, with the budget document's version (or "must not exist") as its
precondition. Two concurrent buys read the same version; one commit wins,
the other fails its precondition and is refused as a ledger conflict, to be
asked again against the new total. Tests show both the deterministic case (a
write slipped in before the commit) and two buys sent at once.

What is debited: a buy, that is a reserve asset spent, at its dollar value,
unless the trade is a listed token against its listed pool's other asset,
which is held to the quote instead. What is not: that trade, a sale of an
unlisted token for a reserve asset, and a swap of an unlisted token for
another unlisted token.

**A buy that reverted gets its budget back** (ADR-003 section 5, 2026-12-15;
ADR-002 D27). Each debit has an outcome: `open`, `landed` or `credited`, the
last two with the hash that proved them. A debit written before 2026-12-15
has none and is read as open.

- **The proof.** The nonce record keeps the hash of every transaction
  signed at its nonce for its attempt, fee bumps included, oldest first
  (`signedHashes`). A record written before that holds only the latest
  signed transaction, and is read as if that one's hash were the only one:
  an earlier signature of such a record is not looked up, so it can only
  keep a debit, never credit one. The receipts are read from the signer's
  own node as one batch per lookup: its chain id is checked once, then each
  hash is asked for in its own `eth_getTransactionReceipt` request, in
  parallel. Each answer is read strictly against its own hash: in a block,
  with `status` `0x1` (success) or `0x0` (reverted). Anything else is a
  failed read, and a failed chain id check fails every read of the batch. Read on anvil loaded with Robinhood
  Chain's and Base's states: a reverted swap's receipt has `status: "0x0"`,
  a signature replaced by its fee bump has no receipt, and a success has
  `status: "0x1"` (`test/fork/receipts.test.ts`). The live nodes' answer is
  not read; one that differs is a failed read, and credits nothing.
- **When.** Before a buy is checked against the budget, the open debits of
  the window are looked up: through the attempt index to the buy's nonce
  record, which must be that attempt's, then each hash's receipt. A
  receipt that says success closes the debit as `landed`, for good: it is
  never looked up again, and it counts. Otherwise a receipt that says
  reverted closes it as `credited`, with that hash: it stays on the record
  and no longer counts. Should the node report one success and one revert
  at one nonce, the success wins. What the lookups found is written in the
  buy's own commit, on the version read, so two buys that found one credit
  cannot both spend it: one commits, the other is refused (ledger conflict)
  and, sent again, finds the credit already applied. A buy that is refused
  writes nothing; the next one looks up again.
- **Nothing else credits.** Not a hash with no receipt (absence proves
  nothing), not a nonce the chain shows consumed by a transaction the
  signer cannot name (a cancel, break-glass, the seed), not a receipt for a
  hash the signer did not sign for that buy (its approvals, another buy, a
  stranger), not a record that cannot be read. A buy replaced by a cancel
  keeps its debit until the window rolls.
- **A read that fails** (the node, the ledger's records of the buy) credits
  nothing and refuses nothing: the buy is checked against the budget as if
  the lookup had not been made.
- **The bound.** At most 16 open debits (`MAX_DEBITS_LOOKED_UP`), the
  newest first, and 32 receipts (`MAX_RECEIPT_READS`) per request, shared
  across those debits round robin: one hash per debit per pass, each
  debit's newest hash first. So one buy bumped many times cannot take the
  reads from the others. Per request that is one chain id check and at
  most 32 receipt requests. A debit is open only until its buy is mined,
  so a handful are open at once; the bound stops a window full of tiny
  buys, or one buy bumped many times, from turning each request into
  hundreds of reads. A debit or hash past the bound is not looked up, and
  the debit keeps counting.
- **The time limit.** The whole lookup (the ledger reads of the buys'
  records and the batch of receipts) has its own limit of 2.5 seconds
  (`LOOKUP_TIME_LIMIT_MS`), not the 10 seconds of a general node read. Two
  round trips to a healthy node take well under a second; a node that
  hangs delays a buy, or the account view, by no more than the limit. When
  it runs out, the reads still pending are aborted and count as failed:
  the lookup's findings are dropped, nothing is credited, and the buy is
  checked as if no lookup had been made. The lookup writes nothing, so a
  read that answers later changes nothing.
- **The residual.** The receipt is read at the latest block, like the
  quote. A reorganisation that turns a reverted buy into a landed one after
  its credit lets that buy through twice. On the first chains only the
  sequencer could bring that about. Before this wallet is enabled on
  Ethereum the credit waits for a finalized block (not built).

## Left for later

- Exact-out swaps; multi-hop v4 paths; v4's SETTLE and TAKE with open
  deltas; WRAP_ETH and UNWRAP_WETH; Aerodrome's native-coin and
  fee-on-transfer entry points.
- A Uniswap v3 pool kind for listed tokens (v3 swaps are read, but only an
  unlisted token's buy or sale can go through one).
- Universal Router 2.0 and 2.2 on Base, which carry most of its traffic.
- The short-average check against the quote.
- An end-to-end run of the service itself on a fork.

## Not built: transactions are not counted

Fees are bounded per transaction, and transactions are not counted, trades
or ways out (ADR-003 section 5, "Fees are bounded per transaction, and
transactions are not counted"; owner, 2026-12-11). Each transaction is held
to its chain's fee bounds (choice 7); nothing bounds how many are signed.
Fees counted in the budget, a fee allowance per window and a count per hour
were considered and dropped; section 5 gives the reasons.
