# ADR-003: How the signer is built (phase 2)

**Status:** proposed, 2026-12-04. Draft for the owner's read; nothing is built
until it is agreed. It takes the four build choices discussed with the owner
that day and turns ADR-001's signer and ADR-002 D22 and D26 into something
an agent can build. Security-critical: all of it.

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
     dependency tree. Cloud Run is the owner's; the language is the
     reviewer's recommendation after the owner's question, to confirm.
  2. Router calldata is read by strict templates, one per router, with a
     fixed list of routers. No helper contract. The owner agreed while
     taking the guard to stand behind it; it does not for this wallet
     (section 7), so this too is to confirm.
  3. The signer's state lives in Firestore, in the signer's own project
     (owner: Cloud SQL has no free tier).
  4. The live instance is deployed by the owner alone, from the owner's
     machine. No CI identity exists in that project (owner).
- **Three pull requests**, each read by the owner before any merge
  ("Slices" below).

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

- `POST /v1/sign`: an intent in, a signed transaction or a refusal out. A
  refusal carries the rule's name and a sentence for the owner.
- `GET /v1/accounts/{account}`: the wallet's address, its destinations, its
  routers and listed tokens, and what is left of its budget. The app shows
  the deposit address only once a destination exists (D26).
- `POST /v1/accounts/{account}/import-job` and `POST
  /v1/accounts/{account}/import`: the wallet's creation, below.

### 4. Signing with KMS

Facts read from Google's documentation on 2026-12-04:

- The algorithm is `EC_SIGN_SECP256K1_SHA256`, available at the HSM
  protection level only.
- KMS accepts a Keccak digest: "provide a Keccak hash value and use the SHA
  digest algorithm with the same length". So keccak256 of the unsigned
  transaction goes in `digest.sha256`.
- The signature comes back DER-encoded and already in low-S form.
- KMS returns no recovery id. The signer tries both values, recovers the
  address, and keeps the one that gives the wallet's own address (the
  documentation is silent on this; it follows from ECDSA).
- The request and the response carry CRC32C checksums, which the signer sets
  and verifies.

Only EIP-1559 transactions are signed. The wallet's address is derived once
from the key's public key and kept in the configuration check at startup.

### 5. Never send twice: the ledger

One Firestore document per (account, chain, nonce), created with the
precondition "must not exist", which Firestore applies atomically. It holds
the attempt id, a hash of the intent, the fees, and the signed transaction.

- **The same intent again** returns the stored signed transaction. KMS is not
  asked twice.
- **A replacement** is signed only at the same nonce, for the same attempt,
  with the same target, calldata and value, and higher fees.
- **A different attempt at a nonce already claimed** is refused, except a
  cancel (below).
- **An attempt already signed at one nonce is not signed at another** while
  the first nonce is unconsumed on chain. The signer reads the account's
  nonce from the chain to tell; if it cannot read it, it refuses.
- **The budget** is one document per account and window, changed in a
  Firestore transaction (serializable, by Firestore's own guarantee). It is
  debited when a buy is signed, whether or not the transaction later lands.
- The claim and the debit are written before KMS is asked. A crash in between
  leaves a claimed record, and the same intent then completes it.

Firestore's free tier (1 GiB, 50,000 reads and 20,000 writes a day, one
database per project, the `(default)` one) is far above this load.

### 6. The trading wallet's policy

The signer classifies an intent from its target, calldata and value alone,
then applies the first rule that matches.

**Always signed: the way out.** These read no price, no token list, no
router list, no budget and no chain state.

| Intent | Recognised by |
|---|---|
| Transfer of the native coin to a destination | Empty calldata, target on the destination list |
| Transfer of any token to a destination | `transfer(to, amount)` with `to` on the destination list, no value |
| An approval set back to zero | `approve(spender, 0)`, no value |
| Cancelling a stuck transaction | Target is the wallet itself, no value, empty calldata, at a nonce the ledger already holds, with higher fees |

**Signed under the trading rules.**

- **An approval** for the exact amount of one swap, to a listed router (or,
  where the router pulls through Permit2, to Permit2 and then from Permit2
  to the router). The approval is sent with the swap it serves, in one
  request, and is signed only if that swap passes.
- **A swap** through a listed router, whose calldata matches that router's
  template exactly, with the wallet as the recipient. Then:
  - *A listed token* (bought or sold, with its pool): the minimum output
    must be at least the signer's own quote from that pool at the latest
    block, less the token's tolerance. The signer reads the chain itself for
    this, through its own node endpoint.
  - *An unlisted token bought* with a reserve asset (the chain's
    stablecoins, ether and wrapped ether, named in the configuration): the
    amount spent, in dollars, counts against the budget for the window.
    Ether is valued through its own listed pool.
  - *An unlisted token sold* for a reserve asset: passes on the app's
    minimum, which must be above zero.
  - *An unlisted token swapped for another unlisted token*: refused, since
    what is spent cannot be valued. It goes through a reserve asset. (A
    choice of this record.)
- **Anything else** is refused: "not a transaction this wallet signs".

**A check that cannot run refuses that trade and nothing else** (D26). If
the quote, the chain read or a template cannot be read, the swap is refused
with the reason, and every way out above still signs.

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

- The app makes a seed phrase in the owner's browser, shows it once, derives
  the key, and wraps it to the public key of a KMS import job. Only the
  wrapped key leaves the browser (owner, 2026-11-26 and 2026-11-27).
- Import method: `RSA_OAEP_4096_SHA256`. The key, in PKCS #8 DER, is wrapped
  directly with RSA-OAEP and SHA-256, with no second wrapping key. A browser
  can do that with its built-in cryptography; the PKCS #8 encoding of a
  secp256k1 key is built by hand, since browsers do not handle that curve.
- An import job expires three days after it is created.
- The signer creates the import job, hands out its public key, and imports
  the wrapped key into a key marked import-only. Its service account holds
  the import permissions on that one key ring.
- **The owner checks the address before funding it:** the address the signer
  reports must be the one the seed gives in an ordinary wallet. The creation
  screen asks for this, and the first manual test of phase 2 is a small
  round trip in and out (D26).

### 9. Configuration

One file per instance in this repository, validated at startup; the service
refuses to start on an unknown field or a wallet address that does not match
the key. Per chain: the routers with their template, the destinations, the
listed tokens (token, pool, pool kind, tolerance), the reserve assets, the
budget and its window, and the name of the secret holding the node endpoint.
Changing it is a deploy by the owner.

### 10. Two instances, and who deploys each

- **The live instance** runs in the signer's own cloud project with the live
  key. A Pulumi program in this repository (`infra/signer/`) describes the
  project: the key ring, the service account, the Cloud Run service, the
  Firestore database, the secret, the audit configuration and the alerts.
  The owner applies it from their own machine. No workflow, in either
  repository, has an identity in that project.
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
- Alerts to the owner's phone: a signature made by any identity but the
  signer's service account; any change of permissions in the project; any
  new revision of the service.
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
3. **Creation and operations.** The import; the break-glass script; the
   Pulumi program with the audit configuration and the alerts; the runbook
   (deploy, list a token, add a destination, freeze, break-glass).

## Tests

- **Hermetic:** a fake KMS holding an anvil key; the ledger behind a small
  interface with an in-memory implementation; template vectors captured from
  real transactions of each router; every refusal in a must-fail list; one
  property stated as a test: with at least one destination, no state of the
  lists, the quote, the budget or the ledger makes a way out refuse.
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
- The Universal Router's command encoding for v2, v3 and v4 exact-in swaps
  and its Permit2 path, and Aerodrome's router, read from the deployed
  contracts on a fork. Nothing about them is taken from memory.
- Whether three transactions a slice (two approvals and the swap) are
  acceptable where a router pulls through Permit2, or whether the approval
  to Permit2 is made once for the order's whole amount. The second widens
  "an exact approval for one swap" and would be the owner's call.
- What an HSM key costs a month. Not read.

## Consequences

- The signer duplicates a little of the engine: a single-pool quote and the
  routers' calldata, read independently. That is the point: it does not
  trust what the engine built.
- A new router costs a signer release and the owner's read.
- The test instance and the live one can drift if the pinned commit and the
  owner's deploy differ; the app shows each instance's version.
- The residuals are those of D26 and story 27, unchanged.
