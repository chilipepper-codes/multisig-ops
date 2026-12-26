# Architecture Decision Records

Short records of decisions that are expensive to revisit — the "why" that stops
future contributors (human or agent) from relitigating settled questions. Add one
when a change makes a choice that constrains future work; amend (don't rewrite)
when a decision is superseded. Format: Context / Decision / Consequences.

| ADR | Decision |
|---|---|
| [001](001-custody-design.md) | Wrench-resistant self-custody for the trading book: one funded Safe per EVM chain with Zodiac Roles and a Delay on it, a guard contract in front of every swap and range-order open reading a token registry the home key can add to behind a Delay, the same Safe on HyperEVM as the Hyperliquid account through CoreWriter with API wallets for trading, a Cloud KMS key for the app's executions; Solana proposed, not decided. Amended in place by ADR-002 |
| [002](002-security-review.md) | The security review of 2026-11: the one-key bound did not hold as written, and what changed. A swap floor with a fallback through the reference pool, one-sided bands by depth against a short average, a price-feed check with fallback, the loss lock in place of the fixed buy notional, references that add and never replace, the factory list, weak references for Uniswap v4, bridge and Kraken limits, the Hyperliquid action check, a one-key veto and pause, the bootstrap contract, the verifier page, the live key in its own project; with the measurements, what was not taken and the accepted residuals |
| [003](003-signer-build.md) | Proposed: how the signer is built in phase 2. TypeScript on Cloud Run with `viem` as its only runtime dependency and Google's APIs called over REST; router calldata read by strict templates, each proved on a fork; the ledger of signed nonces and the unlisted-token budget in Firestore, in the signer's own project; the live instance deployed by the owner alone; the wallet's key wrapped in the browser and imported into the HSM; audit alerts and the break-glass script |
