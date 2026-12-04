# multisig-ops

The custody layer for a trading book: policies as code for Safe + Zodiac Roles
on EVM chains and on HyperEVM, where the same Safe is the Hyperliquid
account through CoreWriter, the hardware-held key
the portfolio tracker's execution engine trades with, and the fork test suite
that proves what each policy allows and refuses.

**Start here:** [`docs/stories.md`](docs/stories.md) — the user stories
the custody layer must satisfy, each with the mechanism that satisfies it
and the residual the owner accepted, with the table of what a key holder
can still take — then
[`docs/decisions/001-custody-design.md`](docs/decisions/001-custody-design.md)
— the design, what it meets, what it does not, and what is verified before any
real funds move — then
[`docs/decisions/002-security-review.md`](docs/decisions/002-security-review.md)
— the security review of 2026-11: what changed in the design and why —
then [`docs/roadmap.md`](docs/roadmap.md) for the build
phases, how the build runs, and what is queued without a decision
(Solana). Build sessions read [`CLAUDE.md`](CLAUDE.md) first.

## Rules

- **No secrets in the repo.** Keys live in hardware (Ledgers, Cloud KMS);
  nothing here holds or derives one.
- **Agents never hold any real key and never run against mainnet.** Fork
  and testnet only, where they may use the test key. Nothing in this
  repository places a real order or moves real
  funds; the owner does that, by hand, with the owner's keys.
- **Security-critical changes wait for the owner.** Contract code, the
  signer, the Roles policy and the setup plan are read by the owner
  before any merge.
- **A policy change ships with its fork tests**: every allowed call passes, the
  must-fail list reverts, before and after.

## Layout (planned)

- `docs/stories.md` — the user stories: the spec the policies and the fork
  suite are measured against.
- `docs/decisions/` — ADRs (this is the canon; design rationale lives here).
- `policies/` — the Roles policies per chain, as code.
- `contracts/` — the guard (ADR-001), the one contract in front of every
  swap and range-order open, with its pool adapters; the registry it reads
  (the whitelisted set and its references, the bands, the limits and the
  pause), which the home key can
  add to behind a Delay; the approver, the one module that grants the
  guard its exact approvals; and the bootstrap contract that installs
  the Delay at a Safe's creation. Their fork tests sit under `test/` with the
  policies'.
- `scripts/` — Safe deployment at the same address per chain, policy apply
  and verify (reads the modifier's own events; no subgraph needed), the
  Hyperliquid account's CoreWriter policy and its testnet checks.
- `verifier/` — the standalone read-only page that checks a new Safe
  without trusting the app (ADR-002 D21).
- `signer/` — the KMS signer service the execution engine calls; the
  live one runs in a cloud project of its own, a test instance in dev.
- `test/` — the fork suite.
