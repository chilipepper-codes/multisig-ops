// Who may call the signer (ADR-003 sections 3 and 10). Cloud Run refuses a
// request without a valid Google-signed identity token before the service
// runs; the service checks the token again and checks its account against its
// own list. Behind a small interface: the Google identity token check
// (google-id-token.ts), and a fake in tests.

import type { Refusal } from "../refusal.js";

export interface CallerAllowed {
  readonly result: "allowed";
  readonly caller: string;
}

export interface CallerCheck {
  /** `authorization` is the request's Authorization header, if any. */
  check(authorization: string | undefined): Promise<CallerAllowed | Refusal>;
}
