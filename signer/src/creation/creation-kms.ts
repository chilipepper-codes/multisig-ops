// What the wallet's creation needs from Cloud KMS (ADR-003 section 8), behind
// an interface: the REST client is kms/kms-rest-creation.ts. Every method
// throws when KMS cannot be reached or its answer fails a check.

/** The import method: the key is wrapped directly with RSA-OAEP and SHA-256, with no second wrapping key. */
export const IMPORT_METHOD = "RSA_OAEP_4096_SHA256";

/** The size of what that method produces: one block of a 4096-bit RSA key. */
export const WRAPPED_KEY_BYTES = 512;

export interface ImportJob {
  readonly name: string;
  readonly state: "PENDING_GENERATION" | "ACTIVE" | "EXPIRED";
  /** Present only while the job is active, as KMS gives it. */
  readonly publicKeyPem: string | undefined;
  /** RFC 3339; undefined when KMS has not set it. */
  readonly expireTime: string | undefined;
}

export interface KeyVersion {
  readonly name: string;
  /** Its number, the last part of its name. KMS numbers a key's versions in sequence. */
  readonly number: number;
  /** As KMS names it. A state this code does not know is treated as one that could become usable. */
  readonly state: string;
  readonly importFailureReason: string | undefined;
}

export type ImportOutcome =
  | { readonly result: "created"; readonly version: KeyVersion }
  /** Certain that nothing was imported: the request was not sent, or KMS refused it. */
  | { readonly result: "rejected"; readonly reason: string };

export interface CreationKms {
  /** Whether the crypto key is an import-only HSM key for signing. */
  isKeyForImport(): Promise<boolean>;
  /** Every version of the crypto key, whatever its state. */
  versions(): Promise<readonly KeyVersion[]>;
  /** The job by that id in the crypto key's key ring; undefined when there is none. */
  importJob(id: string): Promise<ImportJob | undefined>;
  /** Creates it; undefined when another request has just created one by that id. */
  createImportJob(id: string): Promise<ImportJob | undefined>;
  /**
   * Imports into the crypto key as a new version. Throws when the outcome is
   * unknown: the version may exist, or may still appear.
   */
  importWrappedKey(importJobName: string, wrappedKey: Uint8Array): Promise<ImportOutcome>;
  /** An enabled version's public key, a PEM SubjectPublicKeyInfo. */
  publicKeyPem(versionName: string): Promise<string>;
}
