# ADR-003: How the signer is built (phase 2)

**Status:** proposed 2026-12-04; its choices settled with the owner on
2026-12-10 (the summary lists them), and waiting for the owner's read of
this record before it merges. It turns ADR-001's signer and ADR-002 D22 and
D26 into something an agent can build. Security-critical: all of it.

What the signer must sign and refuse is already decided (ADR-001, "The signer
service"; ADR-002 D22 and D26; story 27). This record decides how it is
built, and nothing in it changes those rules.

## Summary

- **What it is.** One small service, the only identity allowed to ask Cloud
  KMS to sign. The engine in portfolio-tools sends it an intent and gets back
  a signed transaction or a refusal with its reason. The engine broadcasts.
- **Phase 2 builds it for one account kind:** the trading wallet
  (portfolio-tools' `kms-eoa`). Nothing on chain bounds that wallet, so the
  signer's policy is the only line, and the signer sees a transaction, not
  its result.
- **Four choices** (2026-12-04):
  1. TypeScript on Node, as a Cloud Run service, with a deliberately small
     dependency tree (owner: Cloud Run, 2026-12-04; the language and the
     single runtime dependency, 2026-12-10).
  2. Router calldata is read by strict templates, one per router, with a
     fixed list of routers. No helper contract (owner, 2026-12-10,
     knowing that no guard stands behind a template for this wallet,
     section 7).
  3. The signer's state lives in Firestore, in the signer's own project
     (owner: Cloud SQL has no free tier).
  4. The live instance is deployed by the owner alone, from the owner's
     machine. No CI identity exists in that project (owner).
- **Three pull requests**, each read by the owner before any merge
  ("Slices" below).
- **Settled with the owner on 2026-12-10**, each marked where it stands:
  the language, the templates, where the wallet is created, the live-price
  residual, the approval with every slice, the two refusals of
  token-to-token swaps, and the stuck-transaction rule. One reading is put
  to the owner in section 5: that a way out is signed even when the ledger
  cannot be reached.

## Context: the problems

1. **The signer is the only line for this wallet.** There is no guard and no
   Roles policy behind it. If it misreads a router's calldata, nothing
   catches it.
2. **Every package in its runtime can ask the key to sign.** Counted from the
   npm registry on 2026-12-04: `viem` pulls 13 packages, Google's KMS client
   71, Google's Firestore client 74.
3. **Its state is part of its security.** Whoever can edit the ledger can
   reset the budget for unlisted tokens.
4. **Whoever can deploy it can make it sign anything.** The deploy identity
   is as sensitive as the key.
5. **No rule may strand the wallet's funds** (the owner's condition, D26).
6. **The wallet's key is made in a browser** and imported, so that it has a
   seed (owner, 2026-11-26).

## Decision

### 1. Language, runtime and dependencies

- TypeScript on Node 22, one Cloud Run service, scale to zero.
- **Runtime dependencies: `viem` and nothing else.** It gives transaction
  encoding, keccak, ABI decoding and the secp256k1 maths (through the audited
  `@noble` libraries).
- **No Google client library.** KMS and Firestore are called over their REST
  APIs with Node's own `fetch`, with an access token from the metadata
  server. The HTTP server is Node's own `http` module.
- Versions pinned by the lockfile; dependency install scripts off; the image
  built from a base image pinned by digest; the image holds production
  dependencies only.
- Go was considered: it needs a curve library too, would not be clearly
  smaller, and adds a second toolchain.

### 2. Components and what each is responsible for

| Component | Where | Responsible for |
|---|---|---|
| Engine (executor) | portfolio-tools | Builds each intent, picks the nonce and fees, calls the signer, broadcasts what comes back, records the outcome. Never holds a key |
| Signer service | this repo, `signer/` | Authenticates the caller; classifies the intent; applies the account's policy; keeps the ledger; asks KMS to sign; assembles the signed transaction |
| Ledger | Firestore, signer's project | One record per (account, chain, nonce); the budget spent per window |
| Key | Cloud KMS, HSM, signer's project | Signs a 32-byte digest. Usable only by the signer's service account, and by the owner's identity for break-glass |
| Configuration | this repo, deployed by the owner | Routers, destinations, listed tokens with their pools and tolerances, the budget. The app cannot change it |
| Break-glass script | this repo, `scripts/` | Lets the owner sign with the key from their own identity, without the service |

```mermaid
sequenceDiagram
    participant E as Engine (portfolio-tools)
    participant S as Signer (Cloud Run)
    participant L as Ledger (Firestore)
    participant C as Chain (RPC, signer's own)
    participant K as Cloud KMS (HSM)
    E->>S: intent (attempt id, chain, account, to, data, value, gas, fees, nonce) + identity token
    S->>S: caller allowed? intent well formed? classify (exit, approval, swap, cancel, other)
    alt a swap of a listed token
        S->>C: quote from the token's listed pool
        C-->>S: amount out
    end
    S->>L: claim (account, chain, nonce) for this attempt, debit the budget (one transaction)
    L-->>S: claimed, or already held by another attempt
    S->>K: asymmetricSign(keccak256 of the unsigned transaction)
    K-->>S: signature (DER, low S)
    S->>S: find the recovery id, assemble the signed transaction
    S->>L: store the signed transaction on the record
    S-->>E: signed transaction, or a refusal naming its rule
    E->>C: broadcast
```

### 3. The service's surface

All calls need a Google-signed identity token. Cloud Run refuses anything
else before the service runs, and the service checks the token's account
against its own list as well.

- `POST /v1/sign`: one intent, or a bundle of intents at consecutive nonces
  (an approval with the swap it serves, section 6), in; signed transactions
  or a refusal out. A refusal carries the rule's name and a sentence for the
  owner. A bundle is signed whole or not at all.
- `GET /v1/accounts/{account}`: the wallet's address, its destinations, its
  routers and listed tokens, what is left of its budget, and the ways out
  signed in the last hour with their limit (section 5). The app shows
  the deposit address only once a destination exists (D26).
- `POST /v1/accounts/{account}/import-job` and `POST
  /v1/accounts/{account}/import`: the wallet's creation (section 8). Both
  refuse once the account has a key.

The signer signs transactions only. It never signs typed data or a message,
so a router command that carries a signed permit cannot be served and its
template refuses it.

### 4. Signing with KMS

Facts read from Google's documentation on 2026-12-04:

- The algorithm is `EC_SIGN_SECP256K1_SHA256`, available at the HSM
  protection level only.
- KMS accepts a Keccak digest: "provide a Keccak hash value and use the SHA
  digest algorithm with the same length". So keccak256 of the unsigned
  transaction goes in `digest.sha256`.
- The signature comes back DER-encoded and, by the documentation, already
  in low-S form. The signer does not rely on that: it normalises a high S
  itself, since a high-S signature cannot be broadcast.
- KMS returns no recovery id. The signer tries both values, recovers the
  address, and keeps the one that gives the wallet's own address (the
  documentation is silent on this; it follows from ECDSA). If neither does,
  it refuses and signs nothing.
- The request and the response carry CRC32C checksums, which the signer sets
  and verifies.

Only EIP-1559 transactions are signed. The wallet's address is derived once
from the key's public key and kept in the configuration check at startup.

### 5. Never send twice: the ledger

**The rule in one line** (the owner's wording, 2026-12-10): never the same
transaction at two nonces. One intent has one nonce. At that nonce the
signer signs the same intent again with higher fees, a cancel, or a way
out, and nothing else.

**A stuck transaction is retried, then shown** (owner, 2026-12-10). A
wallet's transactions land in nonce order, so one stuck transaction holds
back everything after it, and the only way past is another transaction at
the same nonce.

- The engine raises the fees of a stuck transaction by itself, at the same
  nonce, in steps, up to a ceiling. This holds for a TWAP's slices and for
  a swap placed by hand.
- At the ceiling the order pauses and the app says so, with a cancel
  button. The cancel is a transfer of nothing to the wallet itself at that
  nonce with higher fees: a way out, always signed.
- The signer holds the ceiling too, per chain, in its configuration: a
  trade whose fees exceed it is refused, so a compromised app cannot burn
  the wallet's gas through the retries. The ceiling does not apply to a way
  out. (The signer's own ceiling was the reviewer's addition; the owner
  agreed to it on 2026-12-10.)
- **What the ceiling must cover** (found in the review of the core,
  2026-12-10). A ceiling on the fee per unit of gas does not bound what a
  transaction can pay: the gas limit is the engine's to set as well. So a
  trade also has a cap on its gas limit, per chain (built in slice 2). The
  cap and the ceiling bound one transaction; they do not bound how many.
- **Open: how many transactions' fees** (found in the build of slice 2,
  2026-12-10; put to the owner). The first answer written here was that a
  trade's fees count in the rolling budget of section 6. It cannot be built
  that way: the budget is in dollars, so every trade would need ether's
  price, a plain sale included, which today reads nothing; and a budget
  used up by buys would then refuse the sales of what was bought, until
  the window moves. Proposed instead: fees have their own allowance per
  window, per chain, counted in the native coin and set in the
  configuration. Each trade's transaction counts for its gas limit times
  its maximum fee when it is first signed, a replacement for the increase,
  in the same commit as the claim. No price is read, and a buy cannot
  block a sale.

  The owner's reply (2026-12-10): yes to counting fees in the native coin,
  then a question, whether a bound per transaction is not enough, since
  other controls keep the wallet from transacting without end. The bound
  per transaction exists (the cap and the ceiling above). The other
  controls do not: on this wallet the budget counts the dollars spent on
  unlisted tokens, a sale and a trade of a listed token debit nothing, and
  a thousand small trades each pass. The limits that count transactions are
  the guard's, on the Safe, not here. So the number still needs a bound,
  and there are two: the allowance above, or a count of trade transactions
  per hour kept in memory, the mechanism now used for the ways out (below).
  The count is simpler and cannot fail; its bound is looser (the count
  times one transaction's cap times its ceiling). Recommended: the count.
  Still the owner's to choose; neither is built.
- **A way out has its own fee bound** (owner, 2026-12-10). Without any
  bound, a compromised app could spend the wallet's native coin on fees in
  one transaction, with a cancel that carries a huge fee. Tokens and
  stablecoins are not touched; the native coin is, and that includes
  proceeds if sales are made into ether. So a way out has its own ceiling
  and gas cap, per chain, set well above the trade's, in the
  configuration. It is a fixed number read at start, not a figure computed
  from prices, which is the kind of check the owner accepts on a way out
  (below). Past it, the owner signs with break-glass or uses the seed.
- **Ways out are counted** (found in the review of slice 2; owner,
  2026-12-10). The bound above is per transaction. Nothing bounded their
  number, and a way out reads no ledger, so none can be counted there. A
  compromised app can ask for approval resets or token transfers on a
  contract of its own that uses up the whole gas limit (the signer cannot
  tell a token from any other contract), each paying the way out's gas cap
  times its fee ceiling, one after another, until the native coin is gone.
  The fees go to whoever builds the block: on Base and Robinhood Chain the
  chain's own sequencer, so nobody gains and the loss is the wallet's
  native coin; on Ethereum a block builder can be the attacker. Tokens and
  stablecoins are not touched.

  So the signer counts them, in memory: at most `wayOutMaxPerHour` ways
  out per wallet and chain in any rolling hour, a number in the
  configuration. Every kind counts (a transfer to a destination, an
  approval reset, a cancel). The count reads no ledger, no chain and no
  price, so it cannot fail. Past it a way out is refused with the rule
  `way-out-count-reached` and the time at which the next one is free;
  until then the owner signs with break-glass or uses the seed. A request
  that got no signature (KMS did not answer) does not count. A restart of
  the service empties the count, and two instances would each keep their
  own, so the service runs as one instance (the Pulumi program pins it,
  slice 3).

  What the count is and is not. It limits a rate: the worst hour costs the
  count times the way out's gas cap times its fee ceiling, which gives the
  alert (section 11) and the freeze the time to act. It is not a cap on
  the loss: a wallet holding less native coin than that worst hour is
  emptied of it within the hour all the same. The number is set large
  enough that it never stops a real evacuation (a transfer and a reset for
  every token held, the native coin, the cancels): the owner asked for a
  large number, and 100 is the first value.

  The count is shown (owner, 2026-12-10). `GET /v1/accounts/{account}`
  returns, per chain, how many ways out were signed in the last hour and
  the limit (`wayOutCount: { signedInLastHour, maxPerHour }`), and the app
  shows both on the wallet (portfolio-tools'
  roadmap, phase 2).

**The chain counts the nonces, not the ledger.** The engine picks each
nonce from the chain. The ledger is not a counter: it only records which
intent the signer signed at which nonce, to refuse a second trade at one
nonce and one trade at two. So the signer cannot be "behind" in a way that
matters. When the chain's nonce has moved past a record, by a transaction
of ours or not (the break-glass script, or the seed used in another
wallet), that nonce is consumed. An attempt of ours that was not the one
mined is dropped, its order pauses and says why (ADR-014), and what the
owner resumes is a new attempt at a new nonce, which the signer signs
because the old nonce is consumed. To tell, the signer reads the account's
nonce from the chain; if it cannot, it refuses that trade and nothing else.

**These rules bind trades, not the way out.** D26 puts "no rule can strand
the wallet's funds" above everything else, and says a way out needs no
chain read. So a way out (section 6) is recognised first and signed without
consulting the ledger, the chain or Firestore: it signs when Firestore is
unreachable, and at a nonce a stuck trade holds, which it then replaces.
The rules below apply to approvals and swaps.

*What the owner meant by "nothing stops the way out"* (2026-12-10): the
risk controls, which are computed from outside input such as prices and
carry complex logic. A simple check is not excluded, and the owner asked
whether the nonce check could then bind a way out too. It stays left out
(agreed with the owner, 2026-12-10), for two reasons that are not about
its complexity.

- It would protect nothing. The rule exists so that a trade does not run
  twice. A way out signed twice sends more of the wallet to the owner's own
  listed address, resets an approval that is already zero, or cancels
  again.
- It would add two things that can be down. The ledger is Firestore and
  the nonce comes from a node; with the check, a way out would be refused
  whenever either cannot be reached. And the check as written would refuse
  the cancel itself, which by design takes a nonce a trade holds.

What does bind a way out is what the signer holds by itself: the caller
check, the destination list, the exact shape of the calldata, and its fee
bound.

One Firestore document per (account, chain, nonce), created with the
precondition "must not exist", which Firestore applies atomically. It holds
the attempt id, a hash of the intent, the fees, and the signed transaction.
A bundle's documents are created in one commit, all or none.

- **The same intent again** returns the stored signed transaction. KMS is not
  asked twice.
- **A replacement** is signed only at the same nonce, for the same attempt,
  with the same target, calldata and value, and higher fees. In a bundle each
  transaction is replaced on its own; replacing the swap does not need the
  approval again.
- **A different trade at a nonce already claimed** is refused.
- **A trade already signed at one nonce is not signed at another** while the
  first nonce is unconsumed on chain (above).
- **A bundle that lands in part** (the approval in, the swap not) leaves an
  approval for one swap's exact amount to a listed router. Setting it back
  to zero is a way out and always signs.
- **The budget** is debited once per attempt, when a buy is first signed,
  whether or not the transaction later lands; a replacement is not debited
  again. The window is rolling: the sum of the debits of the trailing
  window, kept in one document per account and changed in a Firestore
  transaction (serializable, by Firestore's own guarantee). A fixed window
  would let twice the budget through across its boundary.
- The claim and the debit are written before KMS is asked. A crash in between
  leaves a claimed record, and the same intent then completes it.
- **A way out is recorded after it is signed, when the ledger can be
  reached.** If it takes a nonce a trade holds, it replaces that trade on
  chain when its fees are higher, and the record says so.

Firestore's free tier (1 GiB, 50,000 reads and 20,000 writes a day, one
database per project, the `(default)` one) is far above this load.

### 6. The trading wallet's policy

The signer classifies an intent from its target, calldata and value alone,
then applies the first rule that matches.

**Always signed: the way out.** These read no price, no token list, no
budget, no chain state and no ledger (section 5). They
depend on four things only: the caller check, the configuration loaded at
start, the count of ways out the service keeps in its own memory
(section 5), and KMS.

| Intent | Recognised by |
|---|---|
| Transfer of the native coin to a destination | Empty calldata, target on the destination list |
| Transfer of any token to a destination | `transfer(to, amount)` with `to` on the destination list, no value |
| An approval set back to zero | `approve(spender, 0)`, no value, for a spender the signer knows (below) |
| Cancelling a stuck transaction | Target is the wallet itself, no value, empty calldata, at any nonce (it need not be one the ledger holds: the stuck transaction may have come from break-glass) |

**The approval reset is signed for known spenders only** (found in the
review of the core; owner, 2026-12-10). The signer sees a target address
and calldata; it cannot see what kind of contract the target is. The app
only ever resets approvals on tokens, but the question is what a
compromised app could have signed: the same bytes sent to an NFT contract
mean "approve this address for token number 0" (ERC-721 uses the same
function), which hands over that NFT if the wallet holds it. This wallet
sets no approval on an NFT and holds none by design (range positions are
the Safe's path), and Uniswap's position NFTs number from 1, so the
exposure was an NFT numbered 0 that reached the wallet some other way.
Telling an ERC-20 from an NFT needs a read of the contract, which a way out
must not depend on, and which the contract itself answers.

So the reset is a way out only when its spender is one the signer knows,
from the configuration loaded at start, for that chain:

- a listed router;
- Permit2, as named by a listed router;
- an address on the chain's `revokeOnlySpenders` list: routers taken off
  the list since, kept so that what was approved to them can still be
  revoked. Taking a router off the list means moving its address here (the
  runbook, slice 3).

Those are the only spenders this system ever approves, and an NFT approved
to one of them is of no use to a thief. A reset for any other spender is
refused with the rule `approval-reset-unknown-spender`. An approval made
outside the signer, with the seed in another wallet, is revoked from that
wallet or with break-glass.

**Signed under the trading rules.**

- **An approval** for the exact amount of one swap, to a listed router (or,
  where the router pulls through Permit2, to Permit2 and then from Permit2
  to the router, both as transactions). The approval is sent with the swap
  it serves, as one bundle, and is signed only if that swap passes. A TWAP
  approves with every slice, never once for the order's whole amount
  (owner, 2026-12-10): a standing approval for the whole order would tell
  the chain what is about to be sold.
- **A swap** through a listed router, whose calldata matches that router's
  template exactly, with the wallet as the recipient. Then:
  - *A listed token against its listed pool's other asset* (bought or
    sold, whatever the route): the minimum output must be at least the
    signer's own quote from that pool for that amount at the latest block,
    less the token's tolerance. The signer reads the chain itself for this,
    through its own node endpoint.
  - *A listed token against anything else* (an unlisted token, another
    listed token, an asset that is not its pool's other side): refused. The
    listed pool cannot price it. It goes through the pool's other asset.
  - *An unlisted token bought* with a reserve asset (the chain's
    stablecoins, ether and wrapped ether, named in the configuration): the
    amount spent, in dollars, counts against the budget for the window.
    Ether is valued through its own listed pool.
  - *An unlisted token sold* for a reserve asset: passes on the app's
    minimum, which must be above zero.
  - *An unlisted token swapped for another unlisted token*: refused, since
    what is spent cannot be valued. It goes through a reserve asset.

  **A reserve asset that is also listed** (clarified in the review of
  slice 2, 2026-12-10). Ether has to be listed, since it is valued through
  its own listed pool, and it is a reserve asset. Against its pool's other
  asset it is held to the quote, like any listed token. Against a token
  that is not listed it is a reserve asset: spent, it is a buy that counts
  against the budget, valued through its pool; received for an unlisted
  token, it is that token's sale. The refusal of "a listed token against
  anything else" holds for a listed token that is not a reserve asset,
  whatever is on the other side. A reserve asset spent for another reserve
  asset that is not its pool's other side also counts against the budget.

  **Two listed tokens** (same review). A trade is held to the quote when
  one token's listed pool holds exactly this pair, even if the other token
  is listed against something else: a token listed against ether trades
  against ether on its own pool's quote, although ether's own pool is
  against a stablecoin. Where each token is listed against the other, the
  minimum must meet both pools' floors.

  Both refusals of a token against a token are kept (owner, 2026-12-10).
  The cost is two swaps where one would do. For a public release the app
  is to offer a token-to-token swap and cut it into two legs through a
  stablecoin or ether itself (portfolio-tools' roadmap); the signer's rule
  does not change for it.
- **Anything else** is refused: "not a transaction this wallet signs".

**A check that cannot run refuses that trade and nothing else** (D26). If
the quote, the chain read, the ledger or a template cannot be read, the swap
is refused with the reason, and every way out above still signs.

**The quote is the pool's live price, not an average: an accepted
residual** (owner, 2026-12-10). D26 calls this policy the guard's checks,
mirrored. The guard pairs its floor with a band against the pool's short
average (D3), which is what stops a pushed pool. A quote "at the latest
block" does not: whoever controls the engine can push the listed pool, ask
for the signature while the quote reflects the push, and trade back
afterwards. ADR-014 records this for pools with no history; it holds for
every listed pool. Phase 2 records it as the residual. The short-average
check for v3-style pools (with ADR-002 D10's slot count) is added in a later
release, when such a pool is first listed: the first venues (Uniswap v4 on
Robinhood Chain, Uniswap v2 and Aerodrome on Base) keep no usable history,
so it would protect none of them.

### 7. Router templates

A template is code: one decoder per router, which either reads the whole
calldata into (token in, amount in, token out, minimum out, recipient,
deadline) or refuses. Unknown commands, trailing bytes, more than one swap,
a recipient that is not the wallet: all refused. Router addresses per chain
are configuration.

The first templates (roadmap, phase 2): Uniswap's Universal Router, for
Uniswap v2, v3 and v4 swaps of an exact amount in, hooked v4 pools included;
and Aerodrome's router on Base.

**Supporting a new router, or a router's new version, is a new release of
the signer**, read and deployed by the owner. Nothing on chain changes.

**Nothing backs a template** (the owner asked, 2026-12-04, whether the guard
checks the outcome anyway: it does not, for this wallet). So each template
must be proved, on a fork, against what the router does:

- for every swap the template accepts, executed on the fork, the wallet
  receives at least the minimum the template read and gives up at most the
  amount in it read, and nothing goes to another address;
- a must-fail list of calldata the template must refuse: a second swap
  hidden behind the first, another recipient, a fee-on-top command, a sweep
  to another address, a wrong chain's router, trailing bytes.

### 8. Creating the wallet: the seed and the import

What is fixed (owner, 2026-11-26 and 2026-11-27): the key is made from a
seed phrase in the owner's browser, the seed is shown once, and only the
key wrapped to a KMS import job leaves the browser.

Facts (Google's documentation, 2026-12-04): import method
`RSA_OAEP_4096_SHA256` wraps the key, in PKCS #8 DER, directly with RSA-OAEP
and SHA-256, with no second wrapping key; an import job expires three days
after it is created. The PKCS #8 encoding of a secp256k1 key is built by
hand, since browsers do not handle that curve.

**The wallet is created in the app** (owner, 2026-12-10). The app is built
with an eye on a public release, and this wallet is meant to feel like a
browser wallet used without a hardware key: the software that makes the
seed is trusted at that moment, as it is there. Whoever wants more uses the
Safe with hardware keys. A standalone creation page with the import under
the owner's own cloud identity was proposed in review and not taken.

- The signer creates the import job, hands its public key to the app's
  creation screen, and imports the wrapped key into a key marked
  import-only.
- The signer's service account holds the import permission only while a
  wallet is being created: the owner grants it for the creation and revokes
  it afterwards, and the import endpoints refuse once the account has a
  key. (A release to other users needs a standing permission and its own
  rules: that is the ADR the roadmap already asks for.)
- **The creation flow has the owner back the seed up** (owner,
  2026-12-10): after the seed is shown, the screen asks for some of its
  words again before the wrapped key is sent, as wallets do. So there is
  always a way to take the funds out through another wallet app, whatever
  happens to the signer, the cloud project or this app. Using it puts the
  key in that app's software: from then on the wallet is no longer held by
  the HSM alone, so it is a last resort, after which the funds are moved to
  a new wallet.
- **The owner checks the address before funding it:** the address the signer
  reports must be the one the seed gives in an ordinary wallet, and the
  first manual test of phase 2 is a small round trip in and out (D26).
- New key versions and import jobs in the project raise an alert (section
  11).

**The residual, accepted with that choice.** At the moment of creation the
app serves the page that holds the seed and relays the import job's public
key. A compromised app at that moment takes the whole wallet, by changing
the page or by handing the browser a wrapping key of its own; the address
check does not catch the second, since the address is the same, and
checking the import job's attestation in that page would not help, since
the same app serves the code that checks. This is outside the bound D26
gives a compromised app (the budget), and story 27 names only a trojan in
the browser. It holds for the moment of creation only: afterwards the key
is in the HSM and no longer in a browser, which is where this wallet is
stronger than a browser wallet. What bounds it is what the wallet is funded
with.

**Later, for a public release:** a browser extension would move that trust
from the server, which can change the page at any load, to a published
build, which changes only by a release. It is not the same as a page the
app serves. Not built now.

### 9. Configuration

One file per instance in this repository, validated at startup; the service
refuses to start on an unknown field or a wallet address that does not match
the key. Per chain: the routers with their template, the destinations, the
listed tokens (token, pool, pool kind, tolerance), the reserve assets, the
budget and its window, the fee ceiling and gas cap for trades and for ways
out, the number of ways out per hour, the spenders kept for revoking only,
and the name of the secret holding the node endpoint.
Changing it is a deploy by the owner.

### 10. Two instances, and who deploys each

- **The live instance** runs in the signer's own cloud project with the live
  key. A Pulumi program in this repository (`infra/signer/`) describes the
  project: the key ring, the service account, the Cloud Run service, the
  Firestore database, the secret, the audit configuration and the alerts.
  The owner applies it from their own machine. No workflow, in either
  repository, has an identity in that project. Pulumi's state is kept in a
  bucket in the signer's own project, not in Pulumi's cloud, which would
  put a third party's account in the trust path. The node endpoint's value
  is put in the secret by hand; the program holds the secret's name only.
- **The test instance** runs in the tracker's dev project with a test key,
  for testnets and forks. It is the same code at a pinned commit of this
  repository, built and deployed by portfolio-tools' dev deploy.
- The live signer never holds the test key and the test instance never holds
  the live one.
- **Who may call them.** The engine's service account holds the invoker role
  on each. The signer also checks the caller's account against its
  configuration.

### 11. Alerts and the freeze

- KMS signatures are Data Access audit entries, which are off by default.
  The Pulumi program turns them on for KMS in the signer's project.
- Firestore's writes are logged the same way, and turned on too: whoever
  can edit the ledger can reset the budget. (That Firestore writes are Data
  Access entries, off by default, was not read from the documentation: to
  verify.)
- Alerts to the owner's phone: a signature made by any identity but the
  signer's service account; a write to the ledger by any identity but that
  one; a new key version or import job; any change of permissions in the
  project; any new revision of the service; a way out refused for the
  count (section 5), read from the service's log.
- The freeze stays a runbook entry (ADR-001): revoke the service account's
  permission on the key, or disable the key version.
- Break-glass: a script that signs a transaction with the key from the
  owner's own identity. Rehearsed on the test key, and once on the live
  wallet with a small amount before it is funded (D26).

### 12. The owner's deploy identity (recommended, the owner's to decide)

The owner asked (2026-12-04) how to harden the setup against a trojan on
their machine. From Google's documentation:

- The gcloud CLI asks for the second factor at sign-in only. It then keeps a
  token on disk, which is what a trojan takes. The console's
  re-authentication for sensitive actions does not cover the CLI.
- A session length can be set for the CLI, from one hour, with a security
  key required to sign in again. It needs an organisation; Cloud Identity
  Free includes it.
- The project's Owner role includes the permission to sign with the key.

Recommended, in order of value:

1. A separate Google account for the signer's project, used from a separate
   device and never signed in on the daily machine.
2. That account in a Cloud Identity organisation on a domain the owner
   holds, with the CLI's session set to one hour and a security key.
3. A hardware security key as its only second factor.
4. `gcloud auth revoke` after each deploy.
5. The alerts of section 11, from the first day.

Later, as ADR-001 already lists: binding the key to an attested container
image. That runs on Confidential VMs, not on Cloud Run, so it would change
the runtime.

## Slices

Each is a pull request into the phase branch, and each waits for the owner's
read.

1. **The core.** The repository's tooling; the KMS client and the signed
   transaction's assembly; the ledger and the never-send-twice rules; the
   service's surface and the caller check; a fake KMS and an in-memory
   ledger for tests.
2. **The trading wallet's policy.** The ways out; approvals; the templates
   for the Universal Router and Aerodrome's router with their fork proofs
   and must-fail lists; the listed-token quote; the budget.
3. **Creation and operations.** The import job and the import of the
   browser-wrapped key (section 8); the break-glass script; the
   Pulumi program with the audit configuration and the alerts; the runbook
   (deploy, list a token, add a destination, freeze, break-glass).

## Tests

- **Hermetic:** a fake KMS holding an anvil key; the ledger behind a small
  interface with an in-memory implementation; template vectors captured from
  real transactions of each router; every refusal in a must-fail list; one
  property stated as a test: with at least one destination, a way out signs
  whatever the lists, the quote, the budget and the ledger hold, and with
  the chain and Firestore both unreachable. Its only dependencies are the
  caller check, the configuration loaded at start, and KMS.
- **Fork:** an anvil fork pinned to a block, run from a committed state dump
  with no node key in CI: each template's reading against what the router
  does (section 7).
- **Against the real services, on the test instance only:** the Firestore
  preconditions and transaction, the KMS signature and its recovery, the
  import of a browser-wrapped key. These are the facts marked below.
- No agent action touches a mainnet or a real key.

## To verify at build

- That a secp256k1 key imports into an HSM key with `RSA_OAEP_4096_SHA256`
  from a browser, on the test key. Google's pages support it only when read
  together, and are silent on what browsers offer.
- The error Firestore returns when the "must not exist" precondition fails.
- That Firestore's data writes appear in the audit log once turned on, and
  under which entry type.
- That the recovery id search and the low-S normalisation hold on signatures
  from the real KMS, on the test key.
- The Universal Router's command encoding for v2, v3 and v4 exact-in swaps
  and its Permit2 path, and Aerodrome's router, read from the deployed
  contracts on a fork. Nothing about them is taken from memory.
- How many transactions a slice takes where a router pulls through Permit2
  (expected: two approvals and the swap). The approval is made with every
  slice whatever the count (section 6). A signed permit in the router's
  calldata is not an option: the signer signs no typed data (section 3).
- What an HSM key costs a month. Not read.

## Consequences

- The signer duplicates a little of the engine: a single-pool quote and the
  routers' calldata, read independently. That is the point: it does not
  trust what the engine built.
- A new router costs a signer release and the owner's read.
- The test instance and the live one can drift if the pinned commit and the
  owner's deploy differ; the app shows each instance's version.
- The residuals are those of D26 and story 27, with two this record makes
  explicit and the owner accepted on 2026-12-10: a listed token's check is
  against the pool's live price (section 6), and a compromised app at the
  moment the wallet is created takes it (section 8).
- ADR-001's signer paragraph, ADR-002 D26 and story 27 are amended in the
  same pull request with what this record adds to the rules.
