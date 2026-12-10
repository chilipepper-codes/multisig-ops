// Cloud KMS request and response fixtures.
//
// WRITTEN FROM GOOGLE'S DOCUMENTATION (the REST reference of
// cryptoKeyVersions.asymmetricSign and cryptoKeyVersions.getPublicKey, read
// 2026-12-04), NOT CAPTURED FROM A LIVE CALL. The field names and the
// int64-as-string encoding are the documented ones; the values are computed
// here from anvil's key 0. ADR-003 "To verify at build" proves them against
// the real KMS on the test instance.

export const KEY_VERSION =
  "projects/signer-test-project/locations/europe-west1/keyRings/signer/cryptoKeys/trading/cryptoKeyVersions/1";

export function getPublicKeyResponse(pem: string, pemCrc32c: string): Record<string, unknown> {
  return {
    pem,
    algorithm: "EC_SIGN_SECP256K1_SHA256",
    pemCrc32c,
    name: KEY_VERSION,
    protectionLevel: "HSM",
  };
}

export function asymmetricSignResponse(signatureBase64: string, signatureCrc32c: string): Record<string, unknown> {
  return {
    signature: signatureBase64,
    signatureCrc32c,
    verifiedDigestCrc32c: true,
    name: KEY_VERSION,
    protectionLevel: "HSM",
  };
}
