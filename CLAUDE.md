# CLAUDE.md

Operating guide for sessions building in this repo. Keep it lean; the
design and its reasons live in `docs/decisions/`.

## What this repo is

The custody layer for a trading book: the guard, the registry, the
approver and the bootstrap contract; the Roles policies as code; the Safe
setup plan and the verifier page; the KMS signer service; and the fork
suite that proves what each policy allows and refuses. The execution
engine and the app are in `portfolio-tools`.

## Read first

- `docs/decisions/001-custody-design.md`: the design as it stands.
- `docs/decisions/002-security-review.md`: why it is shaped this way.
  Do not relitigate its decisions in code.
- `docs/stories.md`: the spec. A story without a test is not satisfied.
- `docs/roadmap.md`: the build phases and what each one delivers.

## How the build runs (owner, 2026-11-25)

- Each phase is a chunk the owner can test by hand, end to end: one pull
  request per repository it touches, which the owner reviews, tests and
  merges.
- Agents build smaller pull requests that target the phase branch. The
  supervising session reviews, deploys, tests and merges those. Do not
  merge your own pull request.
- **Security-critical pull requests wait for the owner to read them
  before any merge**: all contract code, the signer, the Roles policy
  and the setup plan. Say so at the top of the pull request body.
- Every pull request body ends with a **Manual testing** section: what
  the owner can check by hand, step by step, with the expected result,
  or why no manual step is needed.
- A change to the design updates ADR-001, the stories and the roadmap in
  the same pull request; a new decision gets its reason in an ADR.

## Security rules

- **No mainnet, no real keys.** Agents work on private forks and
  testnets only, with anvil keys or the test key. Nothing here places a
  real order or moves real funds.
- No secrets in the repo. Keys live in hardware (Ledgers, Cloud KMS).
- A policy or contract change ships with its fork tests: every allowed
  call passes and the must-fail list reverts, before and after.
- Items the design marks "to verify" are proved on a fork or testnet
  before anything depends on them.
