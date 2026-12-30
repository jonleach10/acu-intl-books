// The log as the Runs screen lists it: runs and the admin's single changes together, newest first, each in plain words.
// Pure: it takes the logs as the reader groups them, and the run the lock record names, and writes nothing.
//
// - The order is the reader's: a row's place in the log, never a run ID.
// - Every text from the log is scrubbed of bank identifiers again, since a person can edit the log by hand. No string
//   holds a row number, and a command-line run never names its tool.

import { scrubBankIds, scrubReportText } from "../bank-ids";
import { shownWhy } from "../log/import-why";
import { lastRun, type LogChange, type LogGroups, type LogRow, type LogRun } from "../log/read";
import { isImportedRow, isReportSent } from "./handlers";
import { changeWords, describeChange, keptWords, timeWords, when, type WordsProgram } from "./words";

/** What stands beside an entry. A run that isn't finished is Going Now or Stopped. */
export type HistoryTag = "Last Run" | "Undo" | "Going Now" | "Stopped" | "Changed Nothing";

/** A run, or a change the admin made on its own. Every string is ready to show. */
export interface HistoryEntry {
  /** Its run ID: what names it to the next page and to its changes. Never shown. */
  id: string;
  kind: "run" | "change";
  /** What it was: a run's own words, or what a single change did. */
  what: string;
  /** "15.12.2026, 18:01 to 18:03", "15.12.2026, from 18:01" while it goes, or "01.01.2026, until 00:02" with no start. */
  when: string;
  /** "The admin (admin@example.org), in the app". */
  who: string;
  /** Set for a run from the command line, which only support uses. */
  fromCommandLine?: true;
  /** How a run ended, in words; null for a single change, which is made at once. */
  ended: string | null;
  tags: HistoryTag[];
}

export interface HistoryChange {
  /** Its Change ID: what names it to its undo. Never shown. */
  id: string;
  /** "18:01", with its date before it when that isn't the day the run began. */
  time: string;
  what: string;
  why: string;
  /** "Undone on 16.12.2026 at 09:12", "Its undo on ... didn't finish", or null while it stands. */
  undone: string | null;
  /**
   * Why it can never be undone, when its own rows say so: an undo's change, a bank import's, or a report sent to
   * support. Null for any other. What else keeps a change depends on the sheet as it is now, which only an undo's
   * preview reads.
   */
  noUndo: string | null;
  /** Set when that undo broke off: a part of the change may be back, or nothing. */
  undoUnfinished?: true;
}

/** A line of a run's changes: one change, or the rest of its kind, counted. */
export type HistoryLine =
  | ({ kind: "change" } & HistoryChange)
  /** "Marked 12 more rows as needing no receipt", and the changes it counts. */
  | { kind: "more"; words: string; changes: HistoryChange[] };

export interface HistoryOptions {
  program: WordsProgram;
  /** The run that holds the run lock, by its ID; null when none does. */
  going: string | null;
}

/** How a run that didn't finish is told. */
export const STOPPED = "Stopped before the end. What it did is kept.";
export const GOING_NOW = "Still going. This list fills in when it ends.";
/** What a run was when the log with its start, which says so, isn't one of the two read. */
export const START_UNREAD = "A run whose start isn't in this year's or last year's log";

export const IMPORT_NOT_YET = "A bank import can't be undone yet. Call support.";
/** Never that the report is in Google Drive: its row is logged first, and the upload can fail after it. */
export const REPORT_STAYS = "Sending a report to support can't be undone. Undo never deletes a file.";
export const UNDO_STOPPED = "The undo of the last run stopped before the end. What it put back so far stays.";

/** The last run, with its changes and what the log says of undoing it. */
export interface HistoryLastRun {
  entry: HistoryEntry;
  lines: HistoryLine[];
  /** How many runs that ended after it changed nothing. */
  nothingAfter: number;
  /** Why Undo Last Run can't be used on it, whatever the sheet shows now; null when a preview can say. */
  noUndo: string | null;
  /** Says that the newest undo of it stopped with changes left to put back; null when none did. */
  undoStopped: string | null;
}

/** How many entries a page holds. */
export const PAGE = 20;

/** Changes of one kind are grouped from this many on, showing the first two. */
const GROUP_FROM = 4;
const GROUP_SHOWS = 2;

/** Every run and single change the logs hold, newest first. */
export function history(groups: LogGroups, opts: HistoryOptions): HistoryEntry[] {
  const last = lastRunOf(groups, opts);
  return groups.runs.map((run) => entryOf(run, last, opts)).reverse();
}

/**
 * The newest entries, or the ones after the entry `before` names, and whether there are more after them. Null when the
 * list doesn't hold that entry.
 */
export function historyPage(
  entries: readonly HistoryEntry[],
  before: string | null,
): { entries: HistoryEntry[]; more: boolean } | null {
  const at = before === null ? -1 : entries.findIndex((e) => e.id === before);
  if (before !== null && at === -1) return null;
  const end = at + 1 + PAGE;
  return { entries: entries.slice(at + 1, end), more: entries.length > end };
}

/** One entry and its changes, in the order they were made; null when the logs don't hold it. */
export function historyChanges(
  groups: LogGroups,
  id: string,
  opts: HistoryOptions,
): { entry: HistoryEntry; lines: HistoryLine[] } | null {
  const run = groups.runs.find((r) => r.id === id);
  if (run === undefined) return null;
  return { entry: entryOf(run, lastRunOf(groups, opts), opts), lines: linesOf(run, opts.program) };
}

/**
 * The entry marked Last Run, with its changes, wherever it is in the list, and how many runs that ended after it
 * changed nothing. Null when no run that ended changed anything.
 */
export function historyLastRun(groups: LogGroups, opts: HistoryOptions): HistoryLastRun | null {
  const last = lastRunOf(groups, opts);
  if (last === null) return null;
  const after = groups.runs.slice(groups.runs.indexOf(last) + 1);
  return {
    entry: entryOf(last, last, opts),
    lines: linesOf(last, opts.program),
    nothingAfter: after.filter((run) => run.kind === "run" && changedNothing(run, opts)).length,
    noUndo: last.changes.some(isImport) ? IMPORT_NOT_YET : null,
    undoStopped: undoStopped(last, after, opts) ? UNDO_STOPPED : null,
  };
}

/**
 * Whether the newest undo run of the last run stopped and left something it hadn't got to. A change it kept, and said so,
 * isn't left. While any run goes nobody can say: it may be the undo that finishes this.
 */
function undoStopped(last: LogRun, after: readonly LogRun[], opts: HistoryOptions): boolean {
  if (after.some((run) => isGoing(run, opts))) return false;
  const undo = after.findLast(
    (run) => run.kind === "run" && last.changes.some((c) => c.undoneBy.some((row) => row.run === run.id)),
  );
  return undo?.stopped === true && last.changes.some((c) => !c.undoneWhole && c.keptBy.length === 0);
}

function isImport(change: LogChange): boolean {
  return change.rows.some(isImportedRow);
}

/** Why a change can never be undone, by its own rows alone. The planner undoes none of them either, whatever is there now. */
function noUndoOf(change: LogChange, program: WordsProgram): string | null {
  if (isImport(change)) return IMPORT_NOT_YET;
  if (isReportSent(change)) return REPORT_STAYS;
  const isUndo = change.rows.every((r) => r.undoes !== "") || change.rows.some((r) => r.kind === "undo");
  return isUndo ? keptWords({ kind: "an undo" }, program) : null;
}

/** It ended and changed nothing. With its start unread, what it did before the rows read isn't known. */
function changedNothing(run: LogRun, opts: HistoryOptions): boolean {
  return !isGoing(run, opts) && run.changes.length === 0 && !startUnread(run);
}

/** The run is going: the lock record names it, and it hasn't said it finished. The log alone calls it stopped. */
function isGoing(run: LogRun, opts: HistoryOptions): boolean {
  return run.stopped && run.id === opts.going;
}

/** The last run, passing over one still going: it is the last run once it ends. */
function lastRunOf(groups: LogGroups, opts: HistoryOptions): LogRun | null {
  return lastRun(groups, { skip: (run) => isGoing(run, opts) });
}

function entryOf(run: LogRun, last: LogRun | null, opts: HistoryOptions): HistoryEntry {
  const going = isGoing(run, opts);
  const from = startOf(run);
  const tags: HistoryTag[] = [];
  if (run === last) tags.push("Last Run");
  if (run.isUndo) tags.push("Undo");
  if (going) tags.push("Going Now");
  else if (run.stopped) tags.push("Stopped");
  if (changedNothing(run, opts)) tags.push("Changed Nothing");
  return {
    // A run ID starts with its date, eight digits, which the bank rule takes: the report's rule keeps a whole run ID.
    id: scrubReportText(run.id),
    kind: run.kind === "run" ? "run" : "change",
    what: whatOf(run, opts.program),
    when: scrubBankIds(timesOf(run, from, going, opts.program)),
    who: `${clean(from.person)}, ${from.via === "app" ? "in the app" : "from the command line"}`,
    ...(from.via === "app" ? {} : { fromCommandLine: true as const }),
    ended: endedOf(run, going),
    tags,
  };
}

/** A run that began in a log older than the ones read: only its later rows, and its ending, are known. */
function startUnread(run: LogRun): boolean {
  return run.kind === "run" && run.started === null;
}

/** Its `run started` row, or the first row there is: a single change's, or a run's whose start is unread. */
function startOf(run: LogRun): LogRow {
  return run.started ?? run.rows[0]!;
}

function whatOf(run: LogRun, program: WordsProgram): string {
  if (startUnread(run)) return START_UNREAD;
  if (run.started !== null) return clean(run.started.why);
  const [first, ...others] = run.changes;
  // A year's log made, and its first entry never logged.
  if (first === undefined) return clean(startOf(run).why);
  const words = changeWords(first, program);
  if (others.length === 0) return words;
  return `${words}, and ${others.length} more ${others.length === 1 ? "change" : "changes"}`;
}

function endedOf(run: LogRun, going: boolean): string | null {
  if (run.finished !== null) return clean(run.finished.why);
  if (run.kind !== "run") return null;
  return going ? GOING_NOW : STOPPED;
}

function timesOf(run: LogRun, from: LogRow, going: boolean, program: WordsProgram): string {
  const start = timeWords(from, program);
  if (start === null) return from.time;
  if (going) return `${start.day}, from ${start.time}`;
  // A stopped run's end is the last thing it logged.
  const end = run.kind === "run" ? timeWords(run.finished ?? run.rows.at(-1)!, program) : null;
  if (startUnread(run) && end !== null) return `${end.day}, until ${end.time}`;
  if (end === null || (end.day === start.day && end.time === start.time)) return `${start.day}, ${start.time}`;
  return `${start.day}, ${start.time} to ${end.day === start.day ? "" : `${end.day}, `}${end.time}`;
}

/** Its changes by number. The third and later of a kind with four or more are one line, where the third was made. */
function linesOf(run: LogRun, program: WordsProgram): HistoryLine[] {
  const day = startUnread(run) ? null : (timeWords(startOf(run), program)?.day ?? null);
  const kinds = new Map<string, { more: (n: number) => string; changes: HistoryChange[] }>();
  const placed = run.changes.map((c) => {
    const { words, kind, more } = describeChange(c, program);
    const change = changeOf(c, words, day, program);
    const same = kinds.get(kind) ?? { more, changes: [] };
    kinds.set(kind, same);
    return { change, same, at: same.changes.push(change) - 1 };
  });
  return placed.flatMap(({ change, same, at }): HistoryLine[] => {
    if (same.changes.length < GROUP_FROM || at < GROUP_SHOWS) return [{ kind: "change", ...change }];
    if (at > GROUP_SHOWS) return [];
    const rest = same.changes.slice(GROUP_SHOWS);
    return [{ kind: "more", words: same.more(rest.length), changes: rest }];
  });
}

function changeOf(change: LogChange, what: string, day: string | null, program: WordsProgram): HistoryChange {
  const row = change.rows[0]!;
  const at = timeWords(row, program);
  const by = change.undoneBy[0];
  return {
    // Its run's ID and a number, so the run's rule.
    id: `${scrubReportText(change.run)}-${change.n}`,
    time: at !== null && at.day === day ? at.time : scrubBankIds(when(row, program)),
    what,
    why: clean(shownWhy(change.why)),
    noUndo: noUndoOf(change, program),
    ...(by !== undefined && !change.undoneWhole ? { undoUnfinished: true as const } : {}),
    undone:
      by === undefined
        ? null
        : change.undoneWhole
          ? `Undone on ${scrubBankIds(when(by, program))}`
          : `Its undo on ${scrubBankIds(when(by, program))} didn't finish`,
  };
}

function clean(text: string): string {
  return scrubBankIds(text.trim());
}
