// The error the Google wrappers throw when sign-in needs fixing, and how an API error reads in a log.
// Pure: it loads neither googleapis nor anything that reaches Google, so a run function the sandbox
// calls can catch an AuthError or describe an error. google/auth.ts and google/sheets.ts re-export it.

import { PlainError } from "./plain-error";

export class AuthError extends Error {
  override name = "AuthError";
}

/** The person left a box empty on Google's page, so the sign-in lacks a permission the app asks for. It isn't kept. */
export class MissingPermissionError extends AuthError {
  override name = "MissingPermissionError";
  constructor() {
    super("Google didn't give the app everything it needs. Sign in again, and select every box on Google's page.");
  }
}

/**
 * The name given for the shared drive finds none this account can see, or more than one: no drive was opened. Its text
 * says so and names the drive as Settings do, so support knows which setting to look at.
 */
export class SharedDriveNameError extends PlainError {
  override name = "SharedDriveNameError";
}

/** The first of those two: this account sees no drive of that name. Google lists only what an account may see. */
export class SharedDriveNotSeenError extends SharedDriveNameError {}

/** A folder holds two spreadsheets of the name looked for, so neither can be taken. */
export class SameNameError extends Error {
  override name = "SameNameError";
  constructor(
    readonly fileName: string,
    readonly folderId: string,
  ) {
    super(`More than one spreadsheet named "${fileName}" in the same folder`);
  }
}

/** A folder holds two folders of the name looked for, so neither can be taken. */
export class SameFolderNameError extends Error {
  override name = "SameFolderNameError";
  constructor(readonly folderName: string) {
    super(`More than one folder named "${folderName}" in the same parent`);
  }
}

/**
 * Drive refused to make a file or folder because something has its ID already: that something can be in the trash, or
 * elsewhere by now. Only those two calls throw it, so a 409 from any other, such as the log's append, is told from it.
 */
export class IdTakenError extends Error {
  override name = "IdTakenError";
  readonly status = 409;
}

/**
 * True when Google refused a call for a per-minute quota: status or code 429, or the quota words in the
 * message. Google refuses such a call before doing anything, so sending it again is safe, a write too.
 */
export function isRateLimited(err: unknown): boolean {
  const e = err as { status?: unknown; code?: unknown; message?: unknown } | null;
  if (typeof e !== "object" || e === null) return false;
  if (Number(e.status) === 429 || Number(e.code) === 429) return true;
  return (
    typeof e.message === "string" &&
    // Drive answers its own with a 403 and these words, spaces and all; the daily one too, so it's never read as no access.
    /Quota exceeded|(rate|daily) ?limit ?exceeded|Too Many Requests/i.test(e.message)
  );
}

/**
 * True when Google answered a write with a refusal, so nothing in it was applied: a 4xx (a batch applies whole or not
 * at all), a sign-in it doesn't take, or the wrapper giving up on the per-minute limit. False when it isn't known: a 5xx, a
 * timeout (408 too) or a lost connection may come after the write was applied.
 */
export function refusedByGoogle(err: unknown): boolean {
  if (isRateLimited(err) || err instanceof AuthError) return true;
  const e = err as { status?: unknown; code?: unknown; cause?: unknown } | null;
  if (typeof e !== "object" || e === null) return false;
  const status = Number(e.status ?? e.code);
  if (status >= 400 && status < 500) return status !== 408;
  return isRateLimited(e.cause);
}

/** What `read` gives, or null when Google says there is no such thing. */
export async function unlessGone<T>(read: () => Promise<T>): Promise<T | null> {
  try {
    return await read();
  } catch (err) {
    if (isGone(err)) return null;
    throw err;
  }
}

/** Google answers 404 for it: it was deleted for good, or this account may not see it. */
function isGone(err: unknown): boolean {
  if (typeof err !== "object" || err === null) return false;
  const { status, code } = err as { status?: unknown; code?: unknown };
  return [status, code].some((s) => String(s) === "404");
}

/** Google answered a read of several tabs, but not for a tab of just this name. */
export class NoTabInAnswer extends Error {
  constructor(title: string) {
    super(`Google's answer has no tab named "${title}"`);
  }
}

/** A read failed as one of a tab that isn't there does: by a 400 or with a NoTabInAnswer. A 400 can mean more than that. */
export function maybeNoTab(err: unknown): boolean {
  const { status, code } = (err ?? {}) as { status?: unknown; code?: unknown };
  return Number(status ?? code) === 400 || err instanceof NoTabInAnswer;
}

/**
 * What `read` gives, or null when one of the tabs it reads isn't there. The tabs are listed only after a read that failed
 * as one of a missing tab does, by a 400 or with a NoTabInAnswer: tabs that are there cost no request of their own, and a
 * limit that is spent, for which the wrapper has waited a minute already, isn't met a second time.
 */
export async function unlessNoTab<T>(
  sheets: { listTabs(): Promise<readonly { title: string }[]> },
  titles: readonly string[],
  read: () => Promise<T>,
): Promise<T | null> {
  try {
    return await read();
  } catch (err) {
    if (!maybeNoTab(err)) throw err;
    const there = new Set((await sheets.listTabs()).map((t) => t.title));
    if (titles.every((title) => there.has(title))) throw err;
    return null;
  }
}

/** The words Google's sign-in gives for a refusal, as it sends them back to an app. */
const SIGN_IN_REASON =
  /(?<![\w-])(access_denied|admin_policy_enforced|deleted_client|invalid_client|invalid_grant|invalid_request|invalid_scope|server_error|temporarily_unavailable|unauthorized_client)(?![\w-])/;

/** Why Google refused a sign-in, as one of its own fixed words, or null. Nothing else of the error's text comes along. */
export function signInReason(err: unknown): string | null {
  const e = err as { message?: unknown; response?: { data?: { error?: unknown } | null } | null } | null;
  for (const said of [e?.response?.data?.error, e?.message]) {
    const reason = typeof said === "string" ? SIGN_IN_REASON.exec(said) : null;
    if (reason !== null) return reason[1]!;
  }
  return null;
}

/** An API error as "<status> <message>", for logs; the message carries the API's reason. */
export function describeApiError(err: unknown): string {
  const e = err as { status?: unknown; code?: unknown; message?: unknown } | null;
  if (typeof e !== "object" || e === null) return String(err);
  const status = e.status ?? e.code;
  const message = typeof e.message === "string" ? e.message : String(err);
  return status === undefined ? message : `${String(status)} ${message}`;
}
