// Every refusal names its rule and carries a sentence for the owner
// (ADR-003 section 3). The rules are listed here, once, so that the must-fail
// list in the tests can check that each one has its own case.

export const RULES = {
  // The caller (section 3).
  "caller-unauthenticated": "The request carried no valid Google-signed identity token for this service.",
  "caller-not-allowed": "The caller's account is not on this signer's list of callers.",

  // The request's shape (sections 3 and 4).
  "malformed-request": "The request is not a well-formed intent or bundle of intents.",
  "unknown-account": "This signer holds no account by that name.",
  "unknown-chain": "This account is not configured for that chain.",
  "fees-inconsistent": "The priority fee is above the maximum fee, which no EIP-1559 transaction can carry.",
  "bundle-too-large": "A bundle holds at most three transactions: up to two approvals and the swap they serve.",
  "bundle-mixed": "Every transaction of a bundle must be for the same account and chain.",
  "bundle-not-consecutive": "A bundle's transactions must be at consecutive nonces, in order.",
  "bundle-attempts-not-distinct": "Each transaction of a bundle must carry its own attempt id.",
  "way-out-in-bundle": "A way out is signed on its own, never inside a bundle.",

  // A way out's own fee bound (section 5; owner, 2026-12-10): configuration only.
  "way-out-fee-bound":
    "This way out's maximum fee per gas or gas limit is above this chain's bound for ways out. Send it again within the bound; past it, sign it with the break-glass script from your own cloud identity, or restore the wallet from its seed.",

  // The policy (section 6; this release builds only the ways out).
  "trades-not-built":
    "This release of the signer signs only the ways out (transfers to a destination, an approval set to zero, a cancel); trades come with the trading policy.",

  // Never send twice (section 5).
  "fee-ceiling": "The trade's maximum fee per gas is above this chain's ceiling for trades.",
  "gas-cap": "The trade's gas limit is above this chain's cap for trades.",
  "nonce-held-by-another-trade": "Another trade is already signed or claimed at this nonce.",
  "replacement-changes-transaction":
    "A replacement must keep the target, calldata, value and gas limit of the transaction it replaces.",
  "replacement-fees-not-higher":
    "A replacement must raise both the maximum fee and the priority fee of the transaction it replaces.",
  "bundle-nonce-already-claimed":
    "Some of this bundle's nonces are already held; a bundle is signed whole at free nonces, or again exactly as it was.",
  "attempt-at-another-nonce":
    "This attempt is already held at another nonce, and an attempt is signed at one nonce only; a trade resumed at a new nonce needs a new attempt id.",
  "trade-at-another-nonce":
    "This trade is already signed at another nonce that the chain has not consumed yet; it is not signed at a second one.",
  "chain-nonce-unavailable":
    "The signer could not read the account's nonce from the chain, which it needs to sign this trade.",
  "ledger-unavailable": "The signer could not read or write its ledger, which it needs to sign this trade.",
  "ledger-conflict": "Another request changed the ledger at the same time; nothing was signed, and the same intent may be sent again.",
  "ledger-inconsistent": "The ledger holds an index entry without its record; nothing is signed until the owner looks at it.",

  // Signing with KMS (section 4).
  "key-unavailable": "The key could not be asked to sign, or its answer failed a check; nothing was signed.",
  "signature-not-recoverable":
    "The key's signature does not recover to the account's own address with either recovery id; nothing was returned.",
} as const;

export type Rule = keyof typeof RULES;

export interface Refusal {
  readonly result: "refused";
  readonly rule: Rule;
  readonly reason: string;
}

export function refuse(rule: Rule, detail?: string): Refusal {
  const sentence = RULES[rule];
  return { result: "refused", rule, reason: detail === undefined ? sentence : `${sentence} ${detail}` };
}

export function isRefusal(value: unknown): value is Refusal {
  return typeof value === "object" && value !== null && (value as { result?: unknown }).result === "refused";
}
