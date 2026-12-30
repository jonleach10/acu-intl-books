// Receipts waiting on Claude: the kind 5 lines ("Waiting to Read Too Long") a run raises, changes and
// resolves, and Keep Waiting. Pure.
// A line holds only its scan's file ID, its Wait from (the one "waiting since") and its state. Why
// Claude is unavailable is worked out from the status when the page is read, never stored (the line's Holds is {}).

import { addDays, compareDates, formatDate, parseDate } from "../dates";
import { CLAUDE_TEXT, claudeOff, type ClaudeStatus } from "./claude-status";

/**
 * A scan this run left for Claude, and why: Claude was off for the run, or stopped answering during it. The same
 * shape as `WaitingScan` from `readScans`, declared here separately.
 */
export interface WaitingScanIn {
  fileId: string;
  why: "claude-off" | "claude-failed";
}

/** How a scan stopped waiting this run: read (by free reading or Claude), held before reading, or gone from the inbox. */
export type SettledHow = keyof typeof CLAUDE_TEXT.resolved;

export interface SettledScan {
  fileId: string;
  how: SettledHow;
}

/** Waiting until Wait from plus the program's days; Needs You from that day, or at once while Claude is off. */
export type WaitState = "waiting" | "needs-you";

/** A kind 5 line: the Key is `5/file:<fileId>`. Wait from is DD.MM.YYYY. */
export interface WaitLine {
  fileId: string;
  waitFrom: string;
  state: WaitState;
}

export interface ResolvedLine {
  fileId: string;
  how: SettledHow;
  /** The line's How, as the list shows it. */
  words: string;
}

export interface WaitingInput {
  /** This run's scans left for Claude. */
  waiting: readonly WaitingScanIn[];
  /** This run's scans that stopped waiting. One that also waited counts as settled. */
  settled: readonly SettledScan[];
  /** The open kind 5 lines. */
  open: readonly WaitLine[];
  /** Claude's status at this run. */
  status: ClaudeStatus;
  /** DD.MM.YYYY. */
  today: string;
  /** Settings' Wait for Claude (days). */
  waitForClaudeDays: number;
}

export interface WaitingPlan {
  /** New lines. */
  raise: WaitLine[];
  /** Open lines whose state changes; Wait from never changes here. */
  update: WaitLine[];
  resolve: ResolvedLine[];
}

/**
 * The kind 5 changes for one run. Claude is off for a scan when the status is off (not signed in, not installed or
 * support's account; not answering isn't off), or when the run left the scan with why "claude-off".
 * - A new waiting scan gets a line from today: Needs You at once when Claude is off for it, else Waiting.
 * - An open line keeps its Wait from. It turns Needs You when its days are up, or when Claude is off for its scan,
 *   and stays Needs You when Claude comes back on: the run's retry resolves it once Claude reads its scan.
 * - A settled scan resolves its open line, with its words.
 */
export function planWaiting(input: WaitingInput): WaitingPlan {
  const today = parseDate(input.today);
  const settled = new Map(input.settled.map((s) => [s.fileId, s.how]));
  const openIds = new Set(input.open.map((l) => l.fileId));
  const statusOff = claudeOff(input.status);
  const ranWithout = new Set(input.waiting.filter((s) => s.why === "claude-off").map((s) => s.fileId));
  const offFor = (fileId: string): boolean => statusOff || ranWithout.has(fileId);

  const resolve: ResolvedLine[] = [];
  const update: WaitLine[] = [];
  for (const open of input.open) {
    const waitFrom = parseDate(open.waitFrom);
    const how = settled.get(open.fileId);
    if (how !== undefined) {
      resolve.push({ fileId: open.fileId, how, words: CLAUDE_TEXT.resolved[how] });
      continue;
    }
    const due = compareDates(today, addDays(waitFrom, input.waitForClaudeDays)) >= 0;
    if (open.state === "waiting" && (offFor(open.fileId) || due)) {
      update.push({ fileId: open.fileId, waitFrom: open.waitFrom, state: "needs-you" });
    }
  }

  const raise: WaitLine[] = [];
  const raised = new Set<string>();
  for (const scan of input.waiting) {
    if (settled.has(scan.fileId) || openIds.has(scan.fileId) || raised.has(scan.fileId)) continue;
    raised.add(scan.fileId);
    const state: WaitState = offFor(scan.fileId) || input.waitForClaudeDays <= 0 ? "needs-you" : "waiting";
    raise.push({ fileId: scan.fileId, waitFrom: formatDate(today), state });
  }

  return { raise, update, resolve };
}

/**
 * Keep Waiting, the admin's action on a kind 5 line: Wait from becomes today and the line waits the program's days
 * again. Refused while Claude is off, since waiting can't get the receipt read; offered while
 * Claude is signed in but not answering, since a retry can work.
 */
export function keepWaiting(
  line: WaitLine,
  status: ClaudeStatus,
  today: string,
): { ok: true; line: WaitLine } | { ok: false; reason: string } {
  if (claudeOff(status)) return { ok: false, reason: CLAUDE_TEXT.keepWaitingOff };
  return { ok: true, line: { fileId: line.fileId, waitFrom: formatDate(parseDate(today)), state: "waiting" } };
}
