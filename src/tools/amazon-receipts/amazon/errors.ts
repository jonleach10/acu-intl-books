// Amazon's errors, apart from the session module so code that never opens a browser can use them
// without loading Playwright. The session module re-exports them.

import type { PageKind } from "./pages";

/** What Amazon showed in place of the page asked for: its sign-in, a CAPTCHA, or a page the tools don't know. */
export type SessionErrorKind = Exclude<PageKind, "ok">;

/**
 * Amazon didn't show the page asked for, and `kind` says what it showed. For a sign-in or a CAPTCHA, a person signs in
 * again; a page the tools don't know is support's to look at. The message is for support, and may hold the page's
 * address: the app never shows it.
 */
export class AmazonSessionError extends Error {
  constructor(
    message: string,
    readonly kind: SessionErrorKind,
  ) {
    super(message);
  }
}

const LAPSED: Record<SessionErrorKind, string> = {
  signin: "Amazon asked for a sign-in during the run",
  captcha: "Amazon asked for a CAPTCHA during the run",
  foreign: "Amazon showed an unknown page during the run",
};

/**
 * Turns a result's `sessionLapsed` back into the error the run caught, for a step that has to end on it. Call it last,
 * once the step has kept and counted what the run did. The new error holds the kind and never the page's address.
 */
export function throwIfLapsed(result: { sessionLapsed: SessionErrorKind | null }): void {
  const kind = result.sessionLapsed;
  if (kind !== null) throw new AmazonSessionError(LAPSED[kind], kind);
}
