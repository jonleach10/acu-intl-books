// Claude on this Mac: the sign-in check's port, what a check means, whether Claude is on, and every text
// the admin reads about Claude. Types and pure functions only, so any module may import this one. It sends nothing
// and runs nothing. One module may run Claude Code, claude-cli.ts beside this file, and it is still to be written.
// Modelled on the Amazon sign-in (src/shared/amazon/session.ts).

/** What the sign-in check found. The app keeps it from launch until Check Again, and never checks during a run. */
export type ClaudeCheck =
  /** The account only when the check prints it: the app never opens Claude Code's own files. */
  | { state: "signed-in"; account: string | null }
  | { state: "not-signed-in" }
  /** Signed in but not answering, only when the check can tell it apart. */
  | { state: "not-answering" }
  /** Claude Code isn't on this Mac. */
  | { state: "not-installed" };

/** Claude Code's sign-in on this Mac. */
export interface ClaudeSessionPort {
  /**
   * Checks the sign-in. Sends no prompt, no scan and no finance data. It ends by itself, with a time limit of its own:
   * the app sets none, and joins a check that is going rather than start a second.
   */
  check(): Promise<ClaudeCheck>;
}

/** Claude's status as the app uses it: the check, or support's account signed in on the admin's Mac. */
export type ClaudeStatus = ClaudeCheck | { state: "support-account" };

/**
 * The status from a check. Support's sign-in never stays on the admin's Mac, so an account that is Settings'
 * support email, in any case, is support's account, and Claude is off. With no account printed, or no support email,
 * the account is taken as the admin's.
 */
export function claudeStatus(check: ClaudeCheck, supportEmail: string | null): ClaudeStatus {
  if (check.state !== "signed-in" || check.account === null || supportEmail === null) return check;
  const account = normalEmail(check.account);
  return account !== "" && account === normalEmail(supportEmail) ? { state: "support-account" } : check;
}

function normalEmail(email: string): string {
  return email.trim().toLowerCase();
}

/** True only when Claude may read: signed in, with the admin's own account. */
export function claudeOn(status: ClaudeStatus): boolean {
  return status.state === "signed-in";
}

/**
 * True when Claude is off: not signed in, not installed, or support's account. No retry can work until
 * the admin acts, so a waiting receipt is Needs You at once. Signed in but not answering isn't off: a
 * retry can work, so the receipt waits the program's days.
 */
export function claudeOff(status: ClaudeStatus): boolean {
  return status.state === "not-signed-in" || status.state === "not-installed" || status.state === "support-account";
}

/** The Settings line for a status. */
export function claudeStatusText(status: ClaudeStatus): string {
  switch (status.state) {
    case "signed-in": {
      const account = status.account?.trim() ?? "";
      return account === "" ? CLAUDE_TEXT.signedIn : CLAUDE_TEXT.signedInAs(account);
    }
    case "not-signed-in":
      return CLAUDE_TEXT.notSignedIn;
    case "not-answering":
      return CLAUDE_TEXT.notAnswering;
    case "not-installed":
      return CLAUDE_TEXT.notInstalled;
    case "support-account":
      return CLAUDE_TEXT.supportAccount;
  }
}

/**
 * The head line of a receipt waiting to be read (kind 5), worked out from the status when the page is read, never
 * stored. With Claude off it says why. With Claude on, or signed in but not answering (not off), it counts
 * the days since the line's Wait from, which Keep Waiting moves to today.
 */
export function waitingHead(status: ClaudeStatus, daysWaiting: number): string {
  switch (status.state) {
    case "signed-in":
    case "not-answering":
      return CLAUDE_TEXT.notAnsweredFor(daysWaiting);
    case "not-signed-in":
      return CLAUDE_TEXT.headNotSignedIn;
    case "not-installed":
      return CLAUDE_TEXT.headNotInstalled;
    case "support-account":
      return CLAUDE_TEXT.headSupportAccount;
  }
}

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/** Every text the admin reads about Claude. ASCII only, since any of it can reach a run line or the log. */
export const CLAUDE_TEXT = {
  // The Settings line.
  /** From launch, or Check Again, until the check answers. */
  checking: "Claude: checking...",
  signedIn: "Claude: signed in",
  signedInAs: (account: string): string => `Claude: signed in as ${account}`,
  notSignedIn: "Claude: not signed in, months run without it",
  notAnswering: "Claude: not answering, months run without it",
  notInstalled: "Claude Code isn't installed on this Mac, so months run without Claude. Call support.",
  supportAccount:
    "Claude is signed in with support's account. Sign in with your own, so this Mac uses your subscription.",

  // The head line of a receipt waiting to be read (kind 5).
  headNotSignedIn: "Claude isn't signed in on this Mac, so this receipt wasn't read.",
  headNotInstalled: "Claude Code isn't installed on this Mac, so this receipt wasn't read.",
  headSupportAccount: "Claude is signed in with support's account on this Mac, so this receipt wasn't read.",
  notAnsweredFor: (days: number): string =>
    days < 1 ? "Claude hasn't answered today." : `Claude hasn't answered for ${plural(days, "day", "days")}.`,
  /** Keep Waiting can't help while Claude is off. */
  keepWaitingOff: "Keep Waiting is unavailable while Claude is off. Use Type the Details instead.",

  /** A run's line when Claude stops answering during it. */
  runLine: (receipts: number): string =>
    `Claude didn't answer, so ${plural(receipts, "receipt waits", "receipts wait")} for the next run.`,

  /** Stored on a scan Claude failed on in three runs, as an unreadable scan's message. */
  couldntRead: "Claude couldn't read this scan. Type its vendor, total and date.",

  /** How a waiting line was resolved. */
  resolved: {
    read: "Read",
    held: "Held before reading",
    gone: "No longer in the inbox",
  },
} as const;
