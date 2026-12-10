# The signer service

The only identity allowed to ask Cloud KMS to sign. The engine in
portfolio-tools sends it an intent and gets back a signed transaction or a
refusal naming its rule. The specification is
[ADR-003](../docs/decisions/003-signer-build.md); this release is its first
slice, "the core". Security-critical: the owner reads every line before it
merges.

## What this release does

- `POST /v1/sign`: one intent, or a bundle of up to three at consecutive
  nonces, signed whole or not at all.
- `GET /v1/accounts/{account}`: the wallet's address and, per chain, its
  destinations and fee bounds (for trades and for ways out).
- Signs the **ways out** of section 6 (a native or token transfer to a
  destination, an approval set back to zero, a cancel) for the trading
  wallet, whatever the ledger and the chain say.
- **Refuses every trade** with `trades-not-built`: the trading policy is the
  next slice. The never-send-twice rules for trades are built and tested,
  through a test policy that allows trades.

## Layout

| Path | What it is |
|---|---|
| `src/main.ts` | Entry point on Cloud Run: reads the environment, wires the real parts |
| `src/start.ts` | Builds the service; refuses to start if a key's address is not the configured one |
| `src/config.ts` | The instance's configuration, validated by hand (section 9) |
| `src/intent.ts` | The request body read into intents, strictly; the hashes the ledger keeps |
| `src/strict-json.ts` | The validation helpers both of the above use |
| `src/refusal.ts` | Every rule's name and its sentence for the owner |
| `src/service.ts` | The order of the checks: shape, way out, policy, ceiling, ledger, key |
| `src/http/server.ts` | The two endpoints over Node's `http` |
| `src/auth/caller-check.ts` | The caller check's interface |
| `src/auth/google-id-token.ts` | Google identity token verified with Node's crypto; the callers' list |
| `src/policy/policy.ts` | The seam a policy plugs into: way out, allowed trade, or refusal |
| `src/policy/ways-out.ts` | Section 6's first table |
| `src/policy/trading-wallet.ts` | The trading wallet's policy as far as this release goes |
| `src/policy/policies.ts` | Which policy an account kind is held to |
| `src/rules/never-send-twice.ts` | Section 5's rules for trades |
| `src/ledger/store.ts` | The ledger's storage interface: create-if-absent, replace-if-unchanged, all or none |
| `src/ledger/records.ts` | What the ledger holds, and under which document ids |
| `src/ledger/firestore-store.ts` | That interface over Firestore's REST API |
| `src/ledger/way-out-record.ts` | A way out recorded after it is signed |
| `src/chain/nonce-reader.ts` | The chain's nonce for the account, over JSON-RPC |
| `src/kms/signing-key.ts` | The key's interface: public key, sign a digest |
| `src/kms/kms-rest.ts` | That interface over Cloud KMS's REST API |
| `src/kms/der.ts` | The DER signature read strictly; low-S normalisation |
| `src/kms/public-key.ts` | The PEM public key read strictly; its address |
| `src/signing/sign-transaction.ts` | The signed EIP-1559 transaction's assembly and the recovery id |
| `src/google/*.ts` | CRC32C, the metadata server's access token, Google error bodies |
| `config/test-instance.example.json` | An example configuration with anvil's addresses |
| `test/` | Hermetic tests; `test/support/` holds the fakes, `test/fixtures/` the documented shapes |

## Running it

```sh
pnpm install --frozen-lockfile
pnpm gate        # lint, typecheck, tests with coverage, build
```

Runtime dependency: `viem`, nothing else. Install scripts are off (`.npmrc`).

The process reads `SIGNER_CONFIG` (the configuration file's path), `PORT`,
and `SIGNER_NODE_ENDPOINT_<chainId>` for each configured chain (the
deployment fills it from the secret the configuration names). It refuses to
start on an invalid configuration, a missing endpoint, or a key whose
address is not the configured one.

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
   again for an earlier, lower-fee version is refused.
6. **A bundle** holds at most three intents (two approvals through Permit2
   and the swap), for one account and chain, at consecutive ascending
   nonces, each with its own attempt id (ADR-014: one attempt per
   transaction). A bundle is either claimed whole at free nonces or asked
   again exactly as it was; a replacement is sent on its own. A way out is
   never inside a bundle.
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
    Run may throttle the CPU once the response is sent.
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
16. **The configuration's trade fields** (routers, listed tokens, reserve
    assets, the budget) are not read by this release, so they are refused
    as unknown fields until the trading policy adds them.
