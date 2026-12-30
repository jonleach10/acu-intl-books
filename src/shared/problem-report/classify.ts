// What went wrong, from an error. It reads the error's class, HTTP status, Node code and kind only.
// The one look at the message is through isRateLimited, which answers yes or no, so no code ever carries text.
// The codes that don't come from an error (Settings, the tool spreadsheet, a restart, Amazon, the admin's own
// report) are given by whoever records the problem.

import { isRateLimited } from "../google-errors";
import { PlainError } from "../plain-error";
import type { Outcome } from "../run-steps";
import type { ProblemCode } from "./codes";
import { cleanError, cleanForLog, errorFacts, MAX_CAUSES } from "./frames";

/** Node's codes for a network that isn't there or doesn't answer, by how their names start. */
const NETWORK_CODE = /^E(NET|HOST|CONN|AI_|NOTFOUND$|TIMEDOUT$|SOCKETTIMEDOUT$|ADDRNOTAVAIL$)/;
/** What Node was doing when it failed: looking a name up, or connecting. */
const NETWORK_CALL = /^(getaddrinfo|connect|query[A-Z]\w*)$/;

/**
 * Whether a request got no answer at all, by what kind of error it is, so a code not known here still counts: node-fetch
 * throws a FetchError, Google's client wraps it in an error that has its request and no response, and Node's own names
 * the call that failed.
 */
function gotNoAnswer(err: unknown): boolean {
  if (typeof err !== "object" || err === null) return false;
  const e = err as { name?: unknown; syscall?: unknown; config?: { url?: unknown } | null; response?: unknown };
  if (e.name === "FetchError") return true;
  if (typeof e.syscall === "string" && NETWORK_CALL.test(e.syscall)) return true;
  return typeof e.config === "object" && e.config !== null && "url" in e.config && e.response == null;
}

/** The problem code for an error a run, or a read, ended with. A run that lost its lock is `lock-lost`, whatever threw. */
export function classifyError(err: unknown, outcome: Outcome): ProblemCode {
  if (outcome === "lost-lock") return "lock-lost";
  // The app's own sentence isn't an answer of Google's, whatever code it carries: Amazon's lost connections come so.
  if (err instanceof PlainError) return "step-failed";
  const facts = errorFacts(err);
  if (facts.class === "AuthError") return "google-signed-out";
  // The class is in sheet-cells.ts; its name is all this needs.
  if (facts.class === "HeaderNotFoundError") return "sheet-layout";
  // Before the status: Google refuses a quota with 403 as well as 429.
  if (isRateLimited(err)) return "google-busy";
  if (facts.status === 403 || facts.status === 404) return "google-no-access";
  if (facts.status !== null) return facts.status >= 500 ? "google-unreachable" : "step-failed";
  if ((facts.code !== null && NETWORK_CODE.test(facts.code)) || gotNoAnswer(err)) return "google-unreachable";
  return "step-failed";
}

/** The error's code, from it or the first cause that has one, and the error that gave it. */
export function codeOf(err: unknown, outcome: Outcome): { code: ProblemCode; error: unknown } {
  let at: unknown = err;
  for (let depth = 0; depth < MAX_CAUSES && typeof at === "object" && at !== null; depth++) {
    const code = classifyError(at, outcome);
    if (code !== "step-failed") return { code, error: at };
    at = (at as { cause?: unknown }).cause;
  }
  return { code: classifyError(err, outcome), error: err };
}

/**
 * An error in the server's log, when no problem is kept for it: its code, class, status and Node code, and where in the
 * app's own code it was thrown. Never its text. An error of no known kind that wraps another names the innermost too: the
 * log's store wraps Drive's. `root` is the folder the code is in (cleanError).
 */
export function errorForLog(err: unknown, root: string): string {
  const { code } = codeOf(err, "failed");
  const facts = factsForLog(err, root);
  return code === "step-failed" ? facts : `${code} ${facts}`;
}

/** The same without the code, for a line that names it already. */
export function factsForLog(err: unknown, root: string): string {
  const { code, error } = codeOf(err, "failed");
  const line = cleanForLog(cleanError(error, root));
  if (code !== "step-failed") return line;
  let inner = err;
  for (let depth = 1; depth < MAX_CAUSES; depth++) inner = (inner as { cause?: unknown } | null)?.cause ?? inner;
  return inner === err ? line : `${line}, from ${cleanForLog(cleanError(inner, root))}`;
}
