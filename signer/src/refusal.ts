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

  // The trading wallet's policy (section 6).
  "approval-reset-unknown-spender":
    "An approval is set back to zero only for a spender this signer knows on this chain: a listed router, its Permit2, or a spender kept for revoking only. Revoke it where it was made (the seed, in another wallet), or with the break-glass script from your own cloud identity.",
  "not-a-wallet-transaction":
    "Not a transaction this wallet signs: only a way out, an exact approval with the swap it serves, or a swap through a listed router.",
  "approval-not-for-its-swap":
    "An approval is signed only for the exact amount of the swap it serves, to that swap's router (or through Permit2 to it), in one bundle before the swap.",
  "deadline-out-of-range": "The swap's deadline has passed, or is more than an hour away.",
  "listed-token-below-quote":
    "The swap's minimum output is below the signer's own quote from the token's listed pool, less the token's tolerance.",
  "listed-token-against-other-asset":
    "A listed token trades only against its listed pool's other asset, which can price it; go through that asset.",
  "sale-minimum-zero":
    "A sale of an unlisted token, for a reserve asset or for another unlisted token, must carry a minimum output above zero.",
  "budget-exceeded": "This buy of an unlisted token would take the rolling window's spending past the budget.",
  "quote-unavailable":
    "The signer could not read the chain to price this trade (its quote, or ether's or a stablecoin's value); nothing was signed, and every way out still signs.",

  // The router templates (section 7).
  "router-not-listed": "The swap's target is not a router listed for this chain.",
  "call-not-allowed": "The call is not the swap function this router's template reads.",
  "calldata-not-canonical":
    "The calldata is not the exact, canonical encoding the template reads (trailing bytes, unusual offsets or padding).",
  "command-not-allowed":
    "The swap carries a command or action the template does not sign: only one exact-in swap, and a sweep back to the wallet.",
  "more-than-one-swap": "The calldata holds more than one swap; the signer signs one swap per transaction.",
  "recipient-not-wallet": "Something in the swap pays out to an address other than the wallet itself.",
  "swap-not-readable":
    "The swap's parts do not fit together as the template requires (amounts, tokens, settlement, hooks' data, route or pool factory).",
  "value-not-matching": "The native coin sent with the swap is not exactly the amount the swap spends from it.",

  // Never send twice (section 5).
  "fee-ceiling": "The trade's maximum fee per gas is above this chain's ceiling for trades.",
  "gas-cap": "The trade's gas limit is above this chain's cap for trades.",
  "nonce-held-by-another-trade": "Another trade is already signed or claimed at this nonce.",
  "replacement-changes-transaction":
    "A replacement must keep the target, calldata, value and gas limit of the transaction it replaces.",
  "replacement-fees-not-higher":
    "A replacement must raise both the maximum fee and the priority fee of the transaction it replaces.",
  "approval-swap-deadline-passed":
    "The swap this approval was signed for is past its deadline and can no longer execute, so nothing new is signed for the approval (no higher fees, and no first signature if it was claimed and never signed); cancel at that nonce instead.",
  "approval-spender-not-listed":
    "This approval's spender is no longer a router listed for this chain, or its Permit2, so the approval is not signed again; cancel at that nonce, and set the approval back to zero if it landed.",
  "bundle-nonce-already-claimed":
    "Some of this bundle's nonces are already held, or held by another attempt; a bundle is signed whole at free nonces, or again at the nonces it holds, each transaction as it was or with higher fees.",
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

  // Creating the wallet (section 8).
  "account-has-no-key":
    "This account is still being created: no address and no key version are pinned for it in this signer's configuration, so nothing is signed for it.",
  "account-has-a-key": "This account already has its key; a wallet is created once, and nothing is imported for it any more.",
  "crypto-key-not-for-import":
    "The configured crypto key is not an import-only HSM key for signing; create one as the README's creation steps say, and name it in the configuration.",
  "import-job-not-active":
    "There is no active import job for this account (none yet, still being generated, or expired); ask for the import job, wait until it is active, and wrap the key to its public key.",
  "import-jobs-used-up":
    "Every import job this signer makes for one crypto key has expired; name a new crypto key in the configuration.",
  "import-already-made":
    "The account's crypto key already holds a key version that is or could become usable, and it did not come from this request; nothing was imported. Read the account to see it.",
  "import-outcome-unknown":
    "An import was started and Cloud KMS shows no result for it, so it could still succeed and a second one is never sent. Read the account again in a few minutes; if nothing has appeared, start over with a new crypto key in the configuration.",
  "import-rejected": "Cloud KMS refused the import request; nothing was imported, and it may be sent again.",
  "key-service-unavailable":
    "Cloud KMS could not be asked about this wallet's creation, or its answer failed a check; ask again.",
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
