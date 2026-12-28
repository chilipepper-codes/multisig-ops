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
- **Changed on 2026-12-15** (owner; ADR-002 D27): an unlisted token is
  signed against another unlisted token (section 6), and a buy whose
  transaction reverted gets its budget back (section 5).
- **Decided on 2026-12-23** (owner; ADR-002 D30, D33, D34, D38), after the
  owner read pull requests 3 to 7. None of it is in those pull requests:
  1. **A bundle's approvals are replaced like its swap, and an attempt's
     status is read without a signature** (D33). The owner found that a
     fee increase for an approval alone, and for a whole bundle, was
     refused. Fixed in a pull request of its own on top of this one,
     which carries the change to section 5 and its tests.
  2. **The lighter policy of section 6 is superseded by the guard's
     trading checks, applied when signing** (D30). Section 6 describes
     what is built and in force; section 6b specifies what replaces it,
     in phase 2b.
  3. **A paper request is evaluated by the same policy against a paper
     ledger, and no signature is made** (D38; section 6b, phase 2b).
  4. **The wallet's freeze** is a flag in the ledger the signer reads
     when signing a trade (D34; section 6b, phase 2b). The instant stop
     that exists today is unchanged: the owner revokes the service's
     permission on the key (section 11).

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
  routers and listed tokens, and what is left of its budget. The app shows
  the deposit address only once a destination exists (D26).
- `POST /v1/accounts/{account}/import-job` and `POST
  /v1/accounts/{account}/import`: the wallet's creation (section 8). Both
  refuse once the account has a key. While an account is being created,
  `GET /v1/accounts/{account}` answers how far the creation is, and
  nothing is signed for it.

**Added by the decisions of 2026-12-23**, each in the pull request or
phase named:

- `GET /v1/accounts/{account}/chains/{chainId}/attempts/{attemptId}` and
  `GET /v1/accounts/{account}/chains/{chainId}/nonces/{nonce}` (D33; the
  pull request on top of this one): what the ledger holds for an attempt
  or a nonce. For each nonce: whether it is a swap or an approval of one,
  the transaction signed there now, and the hash of every transaction
  signed there for the attempt, with the ways out recorded at that nonce
  as far as they were recorded. They read the ledger only: no quote, no
  chain, no KMS, and they change nothing.
- `POST /v1/evaluate` (D38; phase 2b): the body of `/v1/sign` with
  `"mode": "paper"`. The answer is `would-sign` with what each limit has
  left, or the refusal a live request would get. It never reaches the
  KMS client and returns no signature and no raw transaction.
- `POST /v1/accounts/{account}/chains/{chainId}/outcomes` (D38; phase
  2b), paper mode only: the paper executor reports a simulated slice's
  outcome (received amount, or reverted), which settles its paper
  reservation as a receipt settles a live one.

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
- **Fees are bounded per transaction, and transactions are not counted**
  (owner, 2026-12-11). The cap and the ceiling bound one transaction, a
  trade or a way out. Nothing bounds how many: on this wallet the budget
  counts the dollars spent on unlisted tokens, a sale and a trade of a
  listed token debit nothing, and a thousand small trades each pass. (The
  limits that count transactions are the guard's, on the Safe.) Three
  bounds on the number were considered and dropped:
  - fees counted in the rolling budget of section 6: not buildable, since
    the budget is in dollars and every trade would then need ether's
    price, and a budget used up by buys would refuse the sales of what
    was bought;
  - a fee allowance per window in the native coin, debited in the claim's
    commit: the owner first agreed to it, then asked whether a bound per
    transaction was not enough;
  - a count of transactions per hour in the service's memory, for trades
    and for ways out. The count of ways out was built (100 an hour) and
    taken out again before any merge.

  Why none is kept. The bound per transaction has to leave room for a fee
  spike, so it sits far above a normal fee; a count high enough for a busy
  wallet, times that bound, is a sum too large to mean anything, while a
  wallet that sends hundreds of transactions an hour can still reach the
  count and be refused for a reason that has nothing to do with its funds.
  A count on ways out alone protects nothing, because the same fees can be
  burned through small trades. A count kept in memory also holds the
  service to one instance, and the app would have to show it. And it would
  not touch the worse attacks this design already accepts: whoever
  controls the app can sell unlisted holdings for too little and push a
  listed pool before asking for a signature (section 6). Those take money;
  burning fees destroys it, and pays nobody on Base or Robinhood Chain,
  where fees go to the chain's own sequencer.

  **The residual, accepted.** A compromised app can burn the wallet's
  native coin in fees, and the reserve it first swaps into the native
  coin on a listed pair, as fast as the chain takes transactions, each
  within its bound. Nobody gains by it on the first chains.

  For later, recorded so that it is not rediscovered. On Ethereum a block
  builder is paid the tip, so before this wallet is enabled there a
  transaction's tip gets its own cap, which needs no counter. For a
  public release the owner's idea is a security level chosen when the
  wallet is created; its unit should be money, a fee budget per day in
  the native coin, which a busy wallet on a cheap chain never reaches,
  and it must not be changeable by the app alone, or a compromised app
  raises it.
- **A way out has its own fee bound** (owner, 2026-12-10). Without any
  bound, a compromised app could spend the wallet's native coin on fees in
  one transaction, with a cancel that carries a huge fee. Tokens and
  stablecoins are not touched; the native coin is, and that includes
  proceeds if sales are made into ether. So a way out has its own ceiling
  and gas cap, per chain, set well above the trade's, in the
  configuration. It is a fixed number read at start, not a figure computed
  from prices, which is the kind of check the owner accepts on a way out
  (below). Past it, the owner signs with break-glass or uses the seed.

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
the attempt id, a hash of the intent, the fees, the signed transaction, and
the hash of every transaction signed at that nonce for it, fee bumps
included (2026-12-15: the credit below needs them).
A bundle's documents are created in one commit, all or none.

- **The same intent again** returns the stored signed transaction. KMS is not
  asked twice.
- **A replacement** is signed only at the same nonce, for the same attempt,
  with the same target, calldata and value, and higher fees. In a bundle each
  transaction is replaced on its own; replacing the swap does not need the
  approval again.
- **An approval is replaced on its own too** (owner, 2026-12-23; ADR-002
  D33). As first built it could not be. The policy refuses an approval
  that arrives without its swap, rightly, since it cannot tell which swap
  it is for; so a fee increase for the token's approval alone came back
  `approval-not-for-its-swap`, for Permit2's approval alone
  `not-a-wallet-transaction`, and a stuck approval could not be hurried.
  The ledger knows what the policy cannot. When a bundle is first
  claimed, each approval's record names the swap it was validated with:
  that swap's nonce and deadline. A request of one intent is then looked
  up in the ledger before the policy is asked:
  - its nonce holds an approval's record for the same attempt: it is that
    approval again or its replacement, and the policy is not asked. The
    target, calldata, value and gas must be the record's
    (`replacement-changes-transaction`); **its spender must still be
    listed today** (`approval-spender-not-listed`: the record proves it
    was validated once, not that the configuration still approves it, so
    a router taken off the list gets no further signature); the trade
    fee ceiling and gas cap apply; the same intent again, already
    signed, returns what is stored; anything that asks the key (a fee
    increase, which needs both fees higher, or the same intent claimed
    and never signed) needs **the swap's deadline still ahead**
    (`approval-swap-deadline-passed`): after it the swap cannot execute,
    so no new signature is made for its approval, and the way on is the
    cancel at that nonce;
  - anything else (a free nonce, a swap's record, a record of another
    attempt) goes to the policy as before. **A new approval on its own is
    still refused**, to any spender, and so is the held approval with
    another spender or amount. Nothing is signed here that was not
    validated with a swap before.
- **A bundle is replaced as a bundle.** A bundle whose every nonce is held
  passes the policy whole, as a first request does, and then each entry is
  the same intent as its record or a replacement of it by the same
  attempt (`bundle-nonce-already-claimed` for another attempt's nonce).
  The rewritten records go in one commit, each under its version: all or
  none. A bundle with some nonces held and some free stays refused. The
  bundle must still be whole: the swap with exactly its approvals. Once
  an approval has landed, the rest is raised one transaction at a time.
- **No replacement is debited:** the attempt was debited when it was
  first claimed.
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
- **A buy that reverted gets its budget back** (owner, 2026-12-15; ADR-002
  D27). The debit is still made at signing: the signer cannot wait for the
  result. It is taken off again on one proof only: the signer's own node
  returns a receipt for a transaction the signer signed for that buy, and
  the receipt says it reverted.
  - Why that is proof. A reverted transaction changes nothing but the
    nonce and the fee paid. A nonce is mined once, so no other signature
    of the same buy (a fee bump) can land after it. That is why the record
    keeps the hash of every transaction signed at its nonce, not only the
    last.
  - Nothing else credits. Not a transaction the node does not know:
    absence proves nothing. Not a nonce the chain shows consumed by a
    transaction the signer cannot name. A buy replaced by a cancel keeps
    its debit until the window rolls: that is rare, and proving it would
    make a rule depend on the record of a way out, which no rule reads.
  - When. Before a buy is checked against the budget, the debits of the
    window that are neither credited nor known to have landed are looked
    up. A receipt that says the buy landed closes its debit for good, so
    it is not looked up again. A credited debit stays on the record, with
    the hash that proved it, and no longer counts. The budget reported by
    `GET /v1/accounts/{account}` is what a buy would find: it does the
    same lookups and writes nothing.
  - A read that fails credits nothing, and refuses nothing that would
    have passed without it. A receipt is read strictly: for that hash, in
    a block, with a status of success or reverted; anything else is a
    failed read. Should the node report one success and one revert at
    one nonce, the buy counts as landed.
  - The work is bounded: at most 16 open debits are looked up per
    request, the newest first, and 32 receipts, shared across them one
    hash per debit in turn, so that one buy bumped many times cannot take
    the reads from the others. The node's chain id is checked once for
    all of them. The lookup has its own time limit of 2.5 seconds; past
    it, the reads still pending count as failed. A debit past the bound
    keeps counting.
  - The credit trusts the signer's own node, as the quote does: a node
    that lies about receipts gives the budget back at will.
  - Why. A slippage revert is routine on a thin token. Its retry is a new
    attempt and is debited again, so a buy that reverted twice used three
    times its size of the budget.
  - The residual. The receipt is read at the latest block, like the
    quote. A reorganisation that turns a reverted buy into a landed one
    after its credit lets that buy through twice. On the first chains
    only the sequencer could bring that about. Before this wallet is
    enabled on Ethereum the credit waits for a finalized block.
- The claim and the debit are written before KMS is asked. A crash in between
  leaves a claimed record, and the same intent then completes it.
- **A way out is recorded after it is signed, when the ledger can be
  reached.** If it takes a nonce a trade holds, it replaces that trade on
  chain when its fees are higher, and the record says so. Each is also
  listed in one document per nonce, written in the same commit, so that a
  status read can show the ways out at a nonce.
- **What was signed can be read back** (owner, 2026-12-23; ADR-002 D33):
  `GET /v1/accounts/{account}/chains/{chainId}/attempts/{attemptId}` and
  `.../nonces/{nonce}` (section 3). They answer from the ledger alone:
  no key, no chain, no policy, no quote, and they write nothing. Each
  transaction of a bundle is its own attempt, so a slice is read by its
  attempts; an approval's answer names its swap's nonce and deadline.
  - **The list of signed hashes is complete for trades.** A signature is
    stored on its record before it is returned; one whose storing failed
    is not returned, and the same request then completes the record. So
    "the nonce is consumed and none of these hashes has a receipt" proves
    that no transaction of the attempt landed.
  - **The list of ways out is best effort**, and the answer says so: a
    way out signed while the ledger could not be reached is not on it.
    That is the price of signing a way out without the ledger, which
    stands. The engine therefore confirms a cancel on chain (the nonce
    consumed, no receipt for a hash of the attempt), never from this
    list alone. A list that cannot be read does not fail the read: the
    record is answered with no ways out and a flag that says so.
  - A nonce that holds no trade's record answers "not found", even if a
    way out was recorded there. A record written before approvals named
    their swap reads as a swap and is never replaced as an approval.

Firestore's free tier (1 GiB, 50,000 reads and 20,000 writes a day, one
database per project, the `(default)` one) is far above this load.

### 6. The trading wallet's policy

The signer classifies an intent from its target, calldata and value alone,
then applies the first rule that matches.

**Always signed: the way out.** These read no price, no token list, no
budget, no chain state and no ledger (section 5). They
depend on three things only: the caller check, the configuration loaded at
start, and KMS.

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
  - *An unlisted token sold* for a reserve asset, or swapped for another
    unlisted token: passes on the app's minimum, which must be above zero.
    Nothing is debited: no reserve asset is spent.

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

  **A token against a token** (owner, 2026-12-10 and 2026-12-15). A listed
  token against anything but its pool's other asset stays refused. It is
  what makes the quote mean something: otherwise a listed token would
  leave unpriced through an unlisted pair. The cost is two swaps where one
  would do; for a public release the app is to offer that swap and cut it
  into two legs itself (portfolio-tools' roadmap), and the signer's rule
  does not change for it.

  An unlisted token against another unlisted token was refused too, until
  2026-12-15, since what is spent cannot be valued. That refusal bounded
  nothing (ADR-002 D27). An unlisted holding can already be sold for a
  reserve asset through any pool the app names, at any minimum above
  zero, so its whole value was within a compromised app's reach either
  way; swapping it for the attacker's coin loses that holding and no
  more. Reserve assets still leave only through a buy, which the budget
  counts. What the refusal cost was two swaps, the second a buy that used
  the budget: moving from one unlisted token to another spent the budget
  meant to bound a compromised app.
- **Anything else** is refused: "not a transaction this wallet signs".

**A check that cannot run refuses that trade and nothing else** (D26). If
the quote, the chain read, the ledger or a template cannot be read, the swap
is refused with the reason, and every way out above still signs.

**The quote is the pool's live price, not an average: an accepted
residual** (owner, 2026-12-10; closed by section 6b once phase 2b is
built, for pools that keep a history). D26 calls this policy the guard's checks,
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

### 6b. The guard's trading checks, applied when signing (owner, 2026-12-23; ADR-002 D30; build phase 2b, not built)

Section 6 is what pull requests 3 to 7 built. The owner's decision of
2026-12-23 replaces its trading rules, and only those: the ways out, the
approvals, the templates, the ledger's never-send-twice rules, the fee
bounds and the wallet's creation stand as they are. The aim is that the
trading wallet meets what the Safe will meet through the guard, so that
the whole trading experience can be tested with this wallet. Why, and
what the wallet still does not test, is ADR-002 D30.

**The rule that replaces "the listed-token quote and the budget".** A
swap that passed its template is checked as the guard checks it
(ADR-001, "The guard"), in this order, and the first failure is the
refusal:

| Check | What the signer reads | Refusal |
|---|---|---|
| The wallet is not frozen | The freeze flag for the wallet and chain, in the ledger | `frozen` |
| The token bought is listed, or the buy fits the allowance | Configuration; the allowance's rolling total | `allowance-exceeded` (today's `budget-exceeded`, renamed) |
| The token given or received has a reference this trade can be priced by | Configuration: up to three references per token, each a pool with its kind and tier, as the registry holds them | `no-reference-for-pair` (today's refusal of a listed token against anything but its pool's other asset) |
| The floor (D1) | The best live quote for this size across the token's deep references, at the latest block | `below-floor`: the minimum is under the quote less the floor's tolerance |
| The band (D3) | The reference pool's time-weighted price over the tier's averaging period, from the pool's own oracle | `past-band`: the minimum is further from the average than the band allows, on the side that hurts |
| The feed (D4) | The token's Chainlink feed where one is assigned, with its freshness and its agreement with the average | `past-feed`; a feed that is stale or disagrees is dropped, as in the guard |
| A weak reference (D9): a pool with no history | The live quote for the trade's own size, the hook included | `below-floor`; no band applies; a buy counts against the weak-reference limit |
| The new-token and weak-reference buy limits (D6) | Their rolling totals | `new-token-limit`, `weak-reference-limit` |
| The loss lock (D5, D32) | The window's total of shortfalls and reservations, and the measured book | `loss-lock`: a buy whose worst case would take the total past the percentage; with the lock tripped, a buy, and a stablecoin-to-stablecoin swap that is not a protected conversion |
| The protected conversion (D37) | Both stablecoins' feeds, their ages, the sequencer feed where the chain has one, the pool's average | `conversion-no-trusted-price`, `conversion-below-feed-rate`, `conversion-total` |
| The deadline | The swap's own deadline in its calldata | `deadline-too-far`: more than the chain's limit ahead, two minutes by default |

The names are the guard's revert reasons too: one vocabulary, kept in the
scenario list below, so the app explains a refusal the same way whichever
path made it.

**Which check a pool gets is the guard's rule, not a choice made here.**
A v3-style pool with enough history gets the band against its average. A
pool with none, a Uniswap v4 pool or a v2-style one, is a weak reference:
the live quote for the trade's own size, no band, and the weak-reference
buy limit. On the first chains most listed pools are of the second kind,
as they will be for the Safe.

**The checks bear on the minimum in the calldata.** The router enforces
the minimum, so what holds for the minimum holds for the result. The
signer never sees the result when it signs; ADR-002 D30's table lists
each place where that differs from the guard and what is done about it.
In short:

- **No fallback.** The guard swaps through the reference pool itself
  when the route pays less than the floor. The signer refuses with
  `below-floor`, and the engine routes through the reference pool. A
  swap signed at a passing minimum that the route then misses reverts,
  and the engine retries: gas is lost where the guard would have rescued
  the trade.
- **Signing time, not execution time.** The average and the feed are
  read when signing. The deadline limit bounds how stale they can be at
  inclusion. A fee increase is signed only if the same minimum still
  passes against a fresh read.
- **Worst case first, actual afterwards.** The loss lock and every limit
  count a signed swap at once, at its worst case: the value given less
  the value of the minimum, at reference prices, for the loss lock; the
  value given, for the limits.

**Pending and settled, in the ledger.** Each signed swap adds a
reservation to the wallet's limits document, in the commit that claims
its nonce: attempt, nonce, the value given, the worst-case shortfall,
which limits it counts against, the token received and the time. A
reservation is settled on the next trade of the wallet and when the
account is read, by the receipts of every hash signed for the attempt
(the lookups of section 5's credit, with their bounds):

| What the chain shows | The reservation becomes |
|---|---|
| A hash of the attempt mined and successful | The actual shortfall: the value given less the value received, at the reference price of the signing; the received amount is the sum of the token's transfers to the wallet in that receipt. The limits keep the value given |
| A hash of the attempt mined and reverted | Nothing: released from the loss lock and from every limit |
| The nonce consumed, and no hash of the attempt has a receipt, on two reads a block apart | Nothing: released |
| The received amount cannot be read (the native coin, which leaves no transfer log) | The worst case, kept |
| Anything else, a failed read included | The worst case, kept; it ages out of the window after three days |

So a pending transaction can make the signer refuse a buy the guard
would have passed, never the reverse.

**The measured book** is a stored total per wallet and chain. When a
trade is checked and the total is over a day old, or on the owner's
refresh from the app, the signer recounts the wallet's reserve assets
and listed tokens at reference prices, a weak-reference token at its
pool's live quote for the whole balance. A lower count replaces the
total at once; a higher one only when the total is over a day old. A way
out never touches the ledger, so a sweep lowers the book at the next
recount.

**The freeze** (D34). A flag per wallet and chain in the ledger. Set: no
trade is signed, a protective one included, and every way out is still
signed. The app sets it with one call. It is cleared only from the
signer's own project by the owner, and the signer honours a clearing
only once the configured unfreeze delay has passed since it was
requested, three days by default. A transaction signed before the
freeze can land until its deadline: the residual the owner accepts.

**Change control is not mirrored.** The references, tiers, bands,
limits and feeds are the signer's configuration, in the registry's
shape and with its defaults, deployed by the owner. No key and no delay
stand in for the Safe's ceremonies here.

**Paper mode** (D38). `POST /v1/evaluate` runs this section's code path
with two differences: every record it reads and writes is in a paper
namespace of the ledger (paper nonce claims, paper reservations, paper
limits, a paper book seeded from the paper account's balances), and the
service stops before the KMS client. The paper namespace is keyed apart
from the live one, so a live request cannot read it and a paper request
cannot claim a live nonce or use live room. The paper executor reports
each simulated outcome, which settles the paper reservation. The
refusal a paper order shows is the refusal the live order would get.

**One scenario list, two paths.** `scenarios/trading-checks.json`
holds, for each case, the pool state, the trade and the expected
answer: passes, or the refusal's name. The signer runs it on a fork in
phase 2b. The guard runs the same file on a fork in phases 4 and 5. A
case whose answers differ between the two says why, by the row of
ADR-002 D30's table. The first cases:

- *allowed:* a sale and a buy inside the band; a sale above the average
  and a buy below it, whatever the gap; a sale of a weak-reference token
  at its live quote; a buy that fits the room left under the loss lock;
  a sale with the lock tripped; a sale of a token into ether with the
  lock tripped; a protected conversion with the lock tripped; a buy of
  an unlisted token under the allowance; every way out, with the wallet
  frozen and with every limit used;
- *must fail:* a minimum under the floor; a sale more than the band
  under the average, and a buy more than the band over it; the same
  against a fresh feed; a buy past the loss lock's room, and any buy
  with the lock tripped; a second buy signed while the first is pending
  that would only fit if the first were not counted; a stablecoin swap
  with the lock tripped and a stale feed, a missing feed, a feed at
  zero, a rate below the feeds' less the tolerance, or the conversion
  total used; a buy past the new-token limit and past the weak-reference
  limit; any trade with the wallet frozen; a fee increase after the
  average moved past the minimum; a deadline past the limit;
- *differs by path:* a route that pays less than the floor (the guard
  falls back and the trade passes; the signer refuses `below-floor`); a
  swap sent through a contract (the guard refuses; not applicable to
  the wallet).

**To verify when 2b is built:** that the signer's read of a v3-style
pool's average and of each feed equals the guard adapter's read at the
same fork block; the received amount read from a receipt for each
router and pool kind the templates allow; what the extra reads cost a
signature in time, against the engine's slice interval.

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

**How it is built (2026-12-26).** The record above did not say how the
service runs for an account that has no key yet, since the configuration
names an address and a key version and the start refuses when they do not
agree. Settled by the supervising session at the build, for the owner's
read:

- **An account has one of two shapes in the configuration.** It has a key
  (`address` and `kmsKeyVersion`, as before), or it is being created
  (`kmsCryptoKey`, the name of an empty import-only key, and no address).
  Any other mix refuses the start.
- **An account being created signs nothing**, a way out included
  (`account-has-no-key`): it has no address, so there is nothing to
  strand. Nothing is asked of KMS about it at the start, so the other
  accounts work whatever state its key is in.
- **The signer reports the address, the owner pins it.** After the import,
  the account's read gives the key version's full name and the address
  derived from its public key. The owner compares that address with the
  one the seed gives in an ordinary wallet, writes `address` and
  `kmsKeyVersion` into the configuration, and deploys. That deploy is
  also the one that takes the import permissions away, and from it on
  both creation endpoints answer `account-has-a-key`. The derived address
  is never returned as the account's own `address`, so nothing can show
  it as a deposit address before it is pinned.
- **The alternative not taken:** the signer starts using the key as soon
  as it is imported, with no second deploy. Then no deploy of the owner's
  pins the address the wallet signs for, and section 9's check (the key
  must give the configured address) has nothing to compare with.
- **Never import twice.** The account's crypto key gets at most one usable
  version through the service. The import is claimed in the ledger
  (`wallet-imports/`, one record per crypto key, holding the wrapped
  key's SHA-256 and never the wrapped key) before KMS is asked. Nothing
  is imported while the key holds any version that is not
  `IMPORT_FAILED`. The same wrapped bytes sent again report what became
  of the first request; other bytes are refused (`import-already-made`).
- **A failed import is tried again** with the key wrapped again and no
  edit of the ledger, when KMS answered the request with the version
  that then failed. KMS numbers the next version one higher, so the
  version the owner pins is the one the signer reports, not always
  version 1.
- **An import whose outcome is unknown is never sent again** (no answer
  came): the first could still land, and Google documents no time after
  which it cannot. The way on is a new crypto key named in the
  configuration, and a deploy. A crash between the claim and the call
  to KMS ends the same way.
- **A version is this signer's only when KMS answered with it**
  (review, 2026-12-28). The first build took the next version number
  after an unanswered claim for the signer's own. Two things followed,
  both reproduced on the fake KMS: a version imported by someone else
  was shown as the signer's, and a failed version imported by someone
  else freed the claim, so a second import could go out while the first
  might still land. Now a claim with no answer owns no version. A
  usable version that shows up is shown, with its address, as not known
  to be the signer's, and blocks every further import as any version
  does. A failed one changes nothing: the outcome stays unknown. The
  cost is one case: an import that failed in KMS and whose answer was
  also lost now needs a new crypto key, where it could be tried again
  before. What tells the owner who imported a version is the key's
  audit log, which names the caller. (A release once the
  claim's import job has expired, three days later, would also be safe;
  it is not built, since a new key is quicker.)
- **Import jobs** are named after the crypto key and numbered; the usable
  one is the newest while it lasts, so two requests at once make one job
  and nothing about jobs is recorded. A job within an hour of its expiry
  is no longer handed out, since the owner still has the seed's screen to
  go through; a key already wrapped to it imports until it expires.
- **The wrapping** is one file with no dependency
  (`signer/src/creation/wrap-private-key.ts`: the PKCS #8 encoding by
  hand, then RSA-OAEP with SHA-256 through WebCrypto). It takes the
  private key alone and derives the public key the encoding carries, so
  no caller can pass one that belongs to another key. The service never
  calls it; the app is to use that same file, and the tests import a key
  wrapped by it into a fake KMS that holds a real RSA key and unwraps.
- **The account's read says whether this signer made the import**
  (`importedByThisSigner`, from its ledger): true only for the version
  KMS answered this signer's request with. A version that was in the
  crypto key before, was made outside the service, or showed up after a
  request that got no answer, is shown as false, so the owner has more
  than the address to go by, and is never told more than is known.
- **Permissions.** The service account needs, only while a wallet is
  being created: `cloudkms.cryptoKeyVersions.create`,
  `cloudkms.cryptoKeys.get` and `cloudkms.cryptoKeyVersions.list` on the
  crypto key, and `cloudkms.importJobs.create`, `.get` and `.useToImport`
  on the key ring. The predefined importer role lacks the first, so a
  custom role holds exactly these. It is never given
  `cloudkms.cryptoKeyVersions.update`.

Facts read from Google's KMS reference on 2026-12-26: for
`RSA_OAEP_4096_SHA256` the wrapped key goes in the `wrappedKey` field,
"wrapped with the publicKey using RSAES-OAEP with SHA-256, MGF1 with
SHA-256, and an empty label", and is "PKCS#8-encoded DER"; an import
without a named version creates "a new version … assigned the next
sequential id"; a job's public key is "only returned if state is ACTIVE";
a failed version's reason is in `importFailureReason`; a job "may take a
few minutes" to become active. The pages show no checksum field on these
calls, and are silent on how soon a new version is listed.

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
the key. An account being created names its crypto key instead of an
address and a key version (section 8). Per chain: the routers with their template, the destinations, the
listed tokens (token, pool, pool kind, tolerance), the reserve assets, the
budget and its window, the fee ceiling and gas cap for trades and for ways
out, the spenders kept for revoking only,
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

**As built (2026-12-26), `infra/signer/` and `signer/Dockerfile`:**

- **The image** is built by the owner on their machine and pushed to the
  project's Artifact Registry; the service is deployed by digest, never
  by a tag. No Cloud Build: its service account would be one more
  identity able to change what signs. Base images are pinned by digest,
  the final image has no shell and runs as a non-root user, and two
  builds of one commit give one digest. The instance's configuration
  file is part of the image, so the digest pins the code and the rules
  together.
- **Custom roles, because the predefined ones carry more.** The service
  account holds: sign and read-public-key on each wallet key (the key's
  whole policy, and the key ring's, so a grant added by hand on either
  is removed by the next deploy);
  get, create and update on the ledger's documents, held to the one
  database by a condition, with no delete and no list (a deleted record
  is a nonce that can be signed again); and read on each node endpoint's
  secret. The engine's service account holds the invoker role. Nobody
  else is granted anything.
- **The creation window is one configuration value** that names the key a
  wallet is being created in. Only then does the service account hold
  the import permissions of section 8, on that key and on the key ring;
  removing the value takes them away. The wallet keys are a list, so a
  second key, for an import whose outcome stayed unknown, is one added
  line. A key is never removed: destroying it destroys the wallet.
- **The first deploy creates everything but the service**, since there is
  no image and no secret value yet. A node endpoint's secret is pinned
  by its version number, never `latest`, so that another endpoint is a
  deploy.
- **The live configuration file** is committed like the test instance's
  (section 9): it holds the project's id, the service account's address
  and the wallet's address, and no secret.
- The program is tested with Pulumi's mocks (the exact list of grants
  with the window closed and open, no public member anywhere, the key's
  algorithm and protection, the alert filters against the method names
  of Google's audit pages), in CI without credentials. It has not been
  applied to a real project.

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
  project; any new revision of the service.
- The freeze stays a runbook entry (ADR-001): revoke the service account's
  permission on the key, or disable the key version.
- Break-glass: a script that signs a transaction with the key from the
  owner's own identity. Rehearsed on the test key, and once on the live
  wallet with a small amount before it is funded (D26).

**As built (2026-12-26):**

- **Audit logs.** Read from Google's pages: a KMS signature is a Data
  Access entry of type DATA_READ; Firestore's writes are Data Access
  entries of type DATA_WRITE, configured under Datastore's service name,
  and the older v1beta1 `Commit` and `BatchWrite` are listed under
  DATA_READ. So both types are turned on for both services, with no
  identity exempted. Creating an import job and importing a key version
  are Admin Activity entries, which are always written. That the entries
  look so in a real project is the runbook's alert test, to be run once
  before the wallet is funded.
- **Seven alerts, not five**, each to an SMS channel and an e-mail channel
  (Google does not count SMS as fully reliable). The ledger's alert
  fires on any Firestore method that is not a known read, by any
  identity but the signer, so a way of writing nobody listed is caught.
  The key alert takes every change KMS records as Admin Activity, not
  only a new version or import job: a disabled version enabled again
  undoes the freeze, and a version destroyed is the wallet's key gone.
  The revision alert covers every Cloud Run service, job and worker
  pool, since any of them could run as the signer. The sixth is on any
  change Monitoring or Logging records as Admin Activity (an alert, a
  channel, a sink, an exclusion, a log bucket): whoever can change those
  silences the others. Its own removal may not be delivered, so the
  runbook keeps a monthly look. The seventh is on a token or signature
  asked in the name of the signer's service account (the Service Account
  Credentials API, which Google logs whatever the audit configuration
  says): someone acting as that account is the signer to every other
  log, and a grant inherited from a folder or organisation never shows
  in the project's permission alert.
- **Limits read:** a policy sends at most one notification every five
  minutes, and Google stops at 20 a day for each. Someone acting as the
  signer's service account looks like the signer in the key's and the
  ledger's logs; the permission, deploy and token alerts show how they
  got there.
- **The two freezes are not equal.** Revoking the grant is undone by the
  next deploy with a refresh, and does not stop an identity that holds
  the project's Owner role. Disabling the key version survives a deploy,
  stops everyone, break-glass included, and can be undone by whoever
  holds Owner. The runbook does both and deploys nothing while frozen.
  Either freeze also stops the signer's own ways out; the seed is then
  the way out.
- **Funds leave a frozen wallet with the seed, never by enabling the key
  again** (review and owner, 2026-12-28). The first runbook took them
  out with break-glass, the version enabled again and the signer still
  revoked. Nothing proved that the revocation had taken effect, and a
  deploy puts the grant back, so that step could hand the key back to a
  compromised signer. The seed goes on a device that never held the
  Google account or the project, and the wallet is replaced afterwards.
  Break-glass is for a signer that is down or refuses, with nothing
  suspected. The alternative, a frozen state in the Pulumi program that
  keeps the signer revoked across deploys, was not built: the seed is
  simpler and does not depend on Google at all. A deploy while frozen
  (to put an alert back) waits until the version shows disabled, and
  the revocation is run again after it.
- **Every command on the key takes it from the configuration's pinned
  `kmsKeyVersion`** (review, 2026-12-28). The first runbook named the
  crypto key `trading` in the freeze, its check, the undo and
  break-glass, while a wallet started again after an import of unknown
  outcome is in `trading-2`: the freeze would have stopped an empty key.
  The runbook now reads the key version, the key and the address from
  `signer/config/live.json`, the commands stop when they are not set,
  the freeze's check lists every version of every key in the ring, and
  `signer/scripts/pinned-key.ts` asks KMS that each pinned version gives
  its wallet's address (it reads the public key, and signs nothing).
  The freeze is rehearsed with the wallet in a second key.
- **Break-glass** (`signer/scripts/break-glass.ts`) signs one EIP-1559
  transaction with the owner's own access token, shows it decoded, asks
  for a typed confirmation in a terminal, refuses when the key does not
  give the wallet's address, and prints the signed transaction without
  sending it. It reads no configuration of the signer, so a broken one
  cannot block it. An account that holds the Owner role can already
  sign, so the grant for the rehearsal changes nothing for it; the
  runbook covers both cases.
- An HSM key version costs about 2.50 dollars a month (Google's pricing
  page, 2026-12-26).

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
3. **Creation and operations**, in two pull requests: the import job and
   the import of the browser-wrapped key (section 8); and the
   deployment side, which is the image, the break-glass script, the
   Pulumi program with the audit configuration and the alerts, and the
   runbook (deploy, create the wallet, list a token, add a destination,
   freeze, break-glass).

Added on 2026-12-23, each a pull request the owner reads:

- **Approval replacement and attempt status** (ADR-002 D33): on top of
  slice 2's review branch, before slice 3.
- **2b. The guard's trading checks, the freeze flag and the paper
  evaluation** (section 6b; ADR-002 D30, D34, D38): after slice 3, so
  that the wallet can be created and used under the lighter policy
  first. Its own pull requests: the references and the average's read;
  the limits, the loss lock and the reservations; the conversion and
  the feeds; the freeze; the paper namespace and `/v1/evaluate`; the
  scenario list on a fork.

## Tests

- **Hermetic:** a fake KMS holding an anvil key; the ledger behind a small
  interface with an in-memory implementation; template vectors captured from
  real transactions of each router; every refusal in a must-fail list; one
  property stated as a test: with at least one destination, a way out signs
  whatever the lists, the quote, the budget and the ledger hold, and with
  the chain and Firestore both unreachable. Its only dependencies are the
  caller check, the configuration loaded at start, and KMS. And the
  credit's must-fail list (section 5): no credit for a transaction the
  node does not know, for a receipt that says it landed, for a hash the
  signer did not sign for that buy, for a consumed nonce with no receipt
  of ours, or when the read fails; a fee bump's earlier signature that
  landed keeps the debit. And for the replacements of 2026-12-23: the
  three refusals the owner met, reproduced against the code before the
  fix; an approval raised alone, of each kind; a whole bundle raised; a
  bundle that landed in part, raised one transaction at a time; a lost
  response (the same request again returns the stored signature, the key
  asked once); a restart on the same ledger; two concurrent fee
  increases, one of which gets `ledger-conflict`; and what stays
  refused: a new approval alone at a free nonce and at a held one, the
  held approval with another spender or amount, another attempt at the
  nonce, a fee increase past the swap's deadline, past the ceiling, a
  held approval whose router was taken off the list since (on a restart
  with the changed configuration), a first signature for a claimed
  approval past its swap's deadline, and a bundle with some nonces held
  and some free. The status reads are
  shown to make no key, chain or quote call and no write. And for the
  wallet's creation: a known anvil key, wrapped by the file the browser
  runs, imported into a fake KMS that holds a real RSA-4096 key, unwraps
  with it, refuses what does not parse as a secp256k1 key and checks the
  permission of each call, gives that key's known address, and the
  service restarted with the address pinned and the import permissions
  gone signs a transaction that recovers to it; a retry, a lost
  response, two requests at once and a restart never import twice; a
  failed import is tried again; an unknown outcome is never sent again,
  and neither a usable nor a failed version that shows up after it is
  taken for the signer's;
  the wrapped key is in no log line and no document.
- **Fork:** an anvil fork pinned to a block, run from a committed state dump
  with no node key in CI: each template's reading against what the router
  does (section 7); and a bundle left unmined, each of its transactions
  raised alone and broadcast over the original, after which the raised
  ones are mined in nonce order, the originals have no receipt, and the
  swap paid at least its minimum (Universal Router through Permit2 on
  Robinhood Chain's state, Aerodrome on Base's).
- **Against the real services, on the test instance only:** the Firestore
  preconditions and transaction, the KMS signature and its recovery, the
  import of a browser-wrapped key. These are the facts marked below.
- No agent action touches a mainnet or a real key.

## To verify at build

- That a secp256k1 key imports into an HSM key with `RSA_OAEP_4096_SHA256`
  from a browser, on the test key. Google's pages support it only when read
  together, and are silent on what browsers offer. Still open on
  2026-12-26: the wrapping ran in Node's WebCrypto against a fake KMS,
  not in a browser against the real one. The step that proves it is in
  the signer's README ("Creating the wallet"). With it: that a first
  import works without `cloudkms.cryptoKeyVersions.update`, which
  Google's audit page lists for the method, and the error statuses KMS
  returns for a refused import.
- The error Firestore returns when the "must not exist" precondition fails.
- That Firestore's data writes appear in the audit log once turned on, and
  under which entry type. Read from the documentation on 2026-12-26
  (section 11): Data Access, DATA_WRITE. Still to see in a real project:
  the runbook's alert test.
- That each of the seven alerts fires once, on the live project, before the
  wallet is funded. One filter rests on a method name Google's page does
  not give (a bucket's policy change).
- That the ledger's role (get, create and update on documents, no delete)
  is enough for the signer's preconditioned writes. No page says so.
- That Cloud Run's own runtime does not raise the seventh alert: the
  service is given its token by the platform, and whether that is ever
  written as a Service Account Credentials entry was not read. To see on
  the first deploy.
- That the recovery id search and the low-S normalisation hold on signatures
  from the real KMS, on the test key.
- The Universal Router's command encoding for v2, v3 and v4 exact-in swaps
  and its Permit2 path, and Aerodrome's router, read from the deployed
  contracts on a fork. Nothing about them is taken from memory.
- How many transactions a slice takes where a router pulls through Permit2
  (expected: two approvals and the swap). The approval is made with every
  slice whatever the count (section 6). A signed permit in the router's
  calldata is not an option: the signer signs no typed data (section 3).
- What an HSM key costs a month. Read on 2026-12-26: about 2.50 dollars
  for a key version.
- How each first chain's node reports a reverted swap in its receipt (the
  status field and its value), read on the fork; the credit rests on it.
  Read on 2026-12-15 on anvil loaded with Robinhood Chain's and Base's
  states: a reverted swap's receipt has status `0x0`, a success `0x1`,
  and a signature replaced by its fee bump has no receipt
  (`signer/test/fork/receipts.test.ts`). A live node's answer was not
  read; one that differs fails the strict read and credits nothing.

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
  moment the wallet is created takes it (section 8). And one of
  2026-12-15: a reorganisation after a reverted buy was credited lets that
  buy through twice (section 5).
- ADR-001's signer paragraph, ADR-002 D26 and story 27 are amended in the
  same pull request with what this record adds to the rules.
