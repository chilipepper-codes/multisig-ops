// The body of POST /v1/accounts/{account}/import: { "wrappedKey": base64 },
// and nothing else. The import job is the account's own, which the signer
// knows. A refusal here never quotes what was sent.

import { asObject, exactFields, InvalidInput } from "../strict-json.js";
import { WRAPPED_KEY_BYTES } from "./creation-kms.js";

/** The one field, in base64, with room to spare. */
export const MAX_IMPORT_BODY_BYTES = 2048;

export function parseImportRequest(json: unknown): Uint8Array {
  const raw = asObject(json, "the import request");
  exactFields(raw, ["wrappedKey"], "the import request");
  const text = raw.wrappedKey;
  const bytes = typeof text === "string" ? Buffer.from(text, "base64") : undefined;
  // Node's decoder skips what is not base64, so the text must also be what the bytes encode to.
  if (bytes?.length !== WRAPPED_KEY_BYTES || bytes.toString("base64") !== text) {
    throw new InvalidInput(`wrappedKey must be ${WRAPPED_KEY_BYTES} bytes in base64`);
  }
  return new Uint8Array(bytes);
}
