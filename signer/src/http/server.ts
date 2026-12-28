// The service's surface over Node's own http module (ADR-003 section 3):
//   POST /v1/sign               one intent or a bundle in; signed transactions
//                               or a refusal out
//   GET  /v1/accounts/{account} the wallet's address, and per chain its
//                               destinations, fee bounds, routers, listed
//                               tokens and the budget left in the window
//   GET  /v1/accounts/{account}/chains/{chainId}/attempts/{attemptId}
//   GET  /v1/accounts/{account}/chains/{chainId}/nonces/{nonce}
//                               what the ledger holds for an attempt, or at
//                               a nonce: the transaction, its current fees,
//                               the latest signed transaction, every hash
//                               signed there for it, and the ways out
//                               recorded there (best effort). Read from the
//                               ledger alone: no key, no chain, no quote.
//   POST /v1/accounts/{account}/import-job
//   POST /v1/accounts/{account}/import
//                               the wallet's creation (section 8): the import
//                               job, and the import of the wrapped key. Both
//                               refuse once the account has a key. While an
//                               account is being created, its GET answers how
//                               far the creation is instead.
// Every call passes the caller check first.
//
// Status codes: 200 signed or described; 400 a malformed request (an attempt
// id the intent parser would not accept); 401 no valid identity token; 403 a
// caller not on the list; 404 an unknown path, account or chain, or nothing
// held for that attempt or at that nonce; 422 a refusal under a rule; 503 a
// status read or a creation call that could not reach the ledger or KMS (the
// refusals `ledger-unavailable` and `key-service-unavailable`; a signing request refused under that rule answers
// 422, as every refusal of a signature does); 500 an internal error (nothing
// signed).

import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { CallerCheck } from "../auth/caller-check.js";
import { MAX_IMPORT_BODY_BYTES, parseImportRequest } from "../creation/import-request.js";
import { ATTEMPT_ID, parseSignRequest } from "../intent.js";
import type { Logger } from "../log.js";
import { isRefusal, refuse, type Refusal, type Rule } from "../refusal.js";
import type { SignerService } from "../service.js";
import { InvalidInput } from "../strict-json.js";

/** A bundle of three intents with large calldata fits well inside this. */
export const MAX_BODY_BYTES = 256 * 1024;

export function createSignerServer(service: SignerService, callers: CallerCheck, logger: Logger): Server {
  return createServer((request, response) => {
    handle(request, response, service, callers).catch((error: unknown) => {
      logger.warn("internal-error", { error: error instanceof Error ? error.message : "unknown" });
      send(response, 500, { error: "internal-error" });
    });
  });
}

async function handle(
  request: IncomingMessage,
  response: ServerResponse,
  service: SignerService,
  callers: CallerCheck,
): Promise<void> {
  const path = new URL(request.url ?? "/", "http://signer.invalid").pathname;
  const accountMatch = /^\/v1\/accounts\/([a-z][a-z0-9-]{0,62})$/.exec(path);
  const statusMatch = /^\/v1\/accounts\/([a-z][a-z0-9-]{0,62})\/chains\/([1-9][0-9]{0,15})\/(attempts|nonces)\/([^/]+)$/.exec(path);
  const creationMatch = /^\/v1\/accounts\/([a-z][a-z0-9-]{0,62})\/(import-job|import)$/.exec(path);
  const route =
    request.method === "POST" && path === "/v1/sign"
      ? "sign"
      : request.method === "GET" && accountMatch !== null
        ? "account"
        : request.method === "GET" && statusMatch !== null
          ? "status"
          : request.method === "POST" && creationMatch !== null
            ? "creation"
            : undefined;
  if (route === undefined) {
    request.resume();
    send(response, 404, { error: "not-found" });
    return;
  }

  const caller = await callers.check(request.headers.authorization);
  if (isRefusal(caller)) {
    request.resume();
    send(response, caller.rule === "caller-not-allowed" ? 403 : 401, caller);
    return;
  }

  if (route === "status") {
    await answerStatus(response, service, statusMatch as RegExpExecArray);
    return;
  }

  if (route === "creation") {
    await answerCreation(request, response, service, creationMatch as RegExpExecArray);
    return;
  }

  if (route === "account") {
    const id = (accountMatch as RegExpExecArray)[1] as string;
    const creation = service.creation(id);
    if (creation !== undefined && !isRefusal(creation)) {
      sendRead(response, await creation.view());
      return;
    }
    const view = await service.account(id);
    send(response, view === undefined ? 404 : 200, view ?? { error: "not-found" });
    return;
  }

  const body = await readJsonBody(request, MAX_BODY_BYTES);
  if (body.result === "refused") {
    send(response, 400, body);
    return;
  }
  let intents;
  try {
    intents = parseSignRequest(body.json);
  } catch (error) {
    if (error instanceof InvalidInput) {
      send(response, 400, refuse("malformed-request", error.message));
      return;
    }
    throw error;
  }
  const result = await service.sign(intents);
  if (isRefusal(result)) send(response, 422, result);
  else send(response, 200, result);
}

/** The status reads: 200 with the view, 404 when nothing is held, 503 when the ledger cannot be read. */
async function answerStatus(response: ServerResponse, service: SignerService, match: RegExpExecArray): Promise<void> {
  const [, account, chain, by, key] = match as unknown as [string, string, string, "attempts" | "nonces", string];
  const chainId = Number(chain);
  if (!Number.isSafeInteger(chainId)) {
    send(response, 404, { error: "not-found" });
    return;
  }
  let view;
  if (by === "attempts") {
    let attemptId: string;
    try {
      attemptId = decodeURIComponent(key);
    } catch {
      attemptId = "";
    }
    if (!ATTEMPT_ID.test(attemptId)) {
      send(response, 400, refuse("malformed-request", "Not an attempt id."));
      return;
    }
    view = await service.attemptStatus(account, chainId, attemptId);
  } else {
    if (!/^(?:0|[1-9][0-9]{0,15})$/.test(key) || !Number.isSafeInteger(Number(key))) {
      send(response, 404, { error: "not-found" });
      return;
    }
    view = await service.nonceStatus(account, chainId, Number(key));
  }
  sendRead(response, view);
}

/**
 * The wallet's creation. An account that has its key is refused before the
 * body is read, and the body of an import is never logged or quoted.
 */
async function answerCreation(
  request: IncomingMessage,
  response: ServerResponse,
  service: SignerService,
  match: RegExpExecArray,
): Promise<void> {
  const creation = service.creation(match[1] as string);
  if (creation === undefined || isRefusal(creation) || match[2] === "import-job") {
    request.resume(); // the import job takes no body
    sendRead(response, creation === undefined || isRefusal(creation) ? creation : await creation.importJob());
    return;
  }
  const body = await readJsonBody(request, MAX_IMPORT_BODY_BYTES);
  if (body.result === "refused") {
    send(response, 400, body);
    return;
  }
  let wrappedKey;
  try {
    wrappedKey = parseImportRequest(body.json);
  } catch (error) {
    if (!(error instanceof InvalidInput)) throw error;
    send(response, 400, refuse("malformed-request", error.message));
    return;
  }
  sendRead(response, await creation.importKey(wrappedKey));
}

/** 404 for nothing, 503 when the ledger or KMS cannot be reached, 422 for any other refusal, else 200. */
function sendRead(response: ServerResponse, view: object | undefined): void {
  if (view === undefined) send(response, 404, { error: "not-found" });
  else if (isRefusal(view)) send(response, UNREACHABLE.includes(view.rule) ? 503 : 422, view);
  else send(response, 200, view);
}

const UNREACHABLE: readonly Rule[] = ["ledger-unavailable", "key-service-unavailable"];

async function readJsonBody(request: IncomingMessage, maximumBytes: number): Promise<{ result: "read"; json: unknown } | Refusal> {
  if (!(request.headers["content-type"] ?? "").startsWith("application/json")) {
    request.resume();
    return refuse("malformed-request", "The body must be application/json.");
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > maximumBytes) {
      request.resume();
      return refuse("malformed-request", "The body is too large.");
    }
    chunks.push(chunk);
  }
  try {
    return { result: "read", json: JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown };
  } catch {
    return refuse("malformed-request", "The body is not JSON.");
  }
}

function send(response: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body);
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(text),
    "Cache-Control": "no-store",
  });
  response.end(text);
}
