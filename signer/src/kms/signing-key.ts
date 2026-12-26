// What the signer needs from a key: its public key, and a signature over a
// 32-byte digest. Two implementations: Cloud KMS over REST (kms-rest.ts), and
// a fake holding an anvil test key for tests (test/support/fake-key.ts), which
// answers in the same forms.

export interface SigningKey {
  /** The public key as KMS gives it: a PEM SubjectPublicKeyInfo. */
  publicKeyPem(): Promise<string>;
  /** Signs a 32-byte digest and returns the DER-encoded ECDSA signature. */
  signDigest(digest: Uint8Array): Promise<Uint8Array>;
}
