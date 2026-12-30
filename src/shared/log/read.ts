// Reading the log back. Pure: it takes the rows `LogPort.read()` gives, a year's log at a time, and
// writes nothing. Undo, the changed-since check, the stopped import and the problem report
// read the log through it.
//
// - A row is read by column position, as `LOG_COLUMNS` has them. A column added later at the right is ignored, and
//   a missing one reads as blank (Sheets leaves off a row's empty cells at the right).
// - Each row keeps its place: its log's year and its index under the header. Every ordering here uses it, never a
//   Run ID or the Time column: Run IDs are local time to the second, which repeats at the autumn clock change.
// - A caller reads this year's log and last year's through `LogStore.find`, which never makes one, parses each with
//   its year, and groups them together: a run that started on 31.12 goes on in the new year's log.

import { LABEL_MADE_WHY } from "../write-path/gmail";
import { LANDED_DIFFERENTLY, UNDONE_WHOLE } from "../write-path/run";
import { fileIdIn, LOG_COLUMNS } from "./format";

/** Whys a row gives for itself, never its Change's. */
const ROW_OWN_WHYS = new Set([LANDED_DIFFERENTLY, LABEL_MADE_WHY, UNDONE_WHOLE]);

/** Where a row is: its year's log, and its index under the header, from 0. */
export interface LogPlace {
  year: number;
  index: number;
}

/** One log row, read back. Every column is the text the log holds, except `row` and `masked`. */
export interface LogRow {
  place: LogPlace;
  time: string;
  run: string;
  person: string;
  why: string;
  tab: string;
  /** 1-based, as the sheet showed it; null when blank. */
  row: number | null;
  column: string;
  oldValue: string;
  newValue: string;
  what: string;
  from: string;
  to: string;
  change: string;
  /** One of `LOG_KINDS`, or a Kind a later version added. */
  kind: string;
  where: string;
  via: string;
  rowIs: string;
  oldExact: string;
  newExact: string;
  masked: boolean;
  undoes: string;
  version: string;
}

type TextField = Exclude<keyof LogRow, "place" | "row" | "masked">;

/** Each column's field. */
const FIELDS: Record<(typeof LOG_COLUMNS)[number], TextField | "row" | "masked"> = {
  Time: "time",
  Run: "run",
  Person: "person",
  Why: "why",
  Tab: "tab",
  Row: "row",
  Column: "column",
  "Old value": "oldValue",
  "New value": "newValue",
  What: "what",
  From: "from",
  To: "to",
  Change: "change",
  Kind: "kind",
  Where: "where",
  Via: "via",
  "Row is": "rowIs",
  "Old (exact)": "oldExact",
  "New (exact)": "newExact",
  Masked: "masked",
  Undoes: "undoes",
  Version: "version",
};

/** Whether `a` is before `b` in the logs: an earlier year, or the same year higher up. */
export function isBefore(a: LogPlace, b: LogPlace): boolean {
  return a.year !== b.year ? a.year < b.year : a.index < b.index;
}

function byPlace(a: { place: LogPlace }, b: { place: LogPlace }): number {
  return isBefore(a.place, b.place) ? -1 : isBefore(b.place, a.place) ? 1 : 0;
}

/** Every row sharing one Change ID: the unit undo works on. */
export interface LogChange {
  id: string;
  /** The Run ID it belongs to. */
  run: string;
  /** Its number in the run, after the Change ID's last hyphen. */
  n: number;
  /**
   * Its Why: its first row's that isn't a follow-up (`LANDED_DIFFERENTLY`) or a label made (`LABEL_MADE_WHY`), which
   * are the row's own reasons, not the Change's. The first row's when every row is one of those.
   */
  why: string;
  /** Its rows, in log order. Keyed rows aren't always together in the log. */
  rows: LogRow[];
  /** Its first row's place. */
  first: LogPlace;
  /** Each cell, file and message it wrote, in the order it first wrote them. */
  targets: LogTarget[];
  /**
   * Rows of a Change that name it in Undoes and aren't `undo` rows: an undo took it back. Empty while it stands. A row
   * of no Change (a run row, a year's `log made` row) is neither this nor `keptBy`.
   */
  undoneBy: LogRow[];
  /** One of the `undo` rows that name it says that all of it is back. Without, an undo of it broke off part-way. */
  undoneWhole: boolean;
  /** The other `undo` rows that name it: a past undo kept it, and said why. These don't undo it. */
  keptBy: LogRow[];
}

/**
 * What a row wrote: a cell by Where, Tab, Row and Column; a file or folder by its ID; a message by its ID; a file's
 * public property by the file's ID and the key, so a property row never stands for the file's move.
 */
export type TargetOf =
  | { kind: "cell"; key: string; where: string; tab: string; row: number; column: string }
  | { kind: "file" | "message"; key: string; id: string }
  | { kind: "property"; key: string; id: string; column: string };

/** One target of a Change, and the Change's rows for it. */
export type LogTarget = TargetOf & {
  /** The Change's first row for it: its Old is what to put back. */
  first: LogRow;
  /** The Change's newest row for it: its New is what the Change left there (a follow-up row, a second chip). */
  newest: LogRow;
};

/** Kinds whose What is a file or folder, `<name> (<id>)`, and whose row writes the file itself. */
const FILE_KINDS = new Set(["file uploaded", "file moved", "folder made", "spreadsheet made", "log made"]);

/**
 * What a row wrote, or null for a row with no target: a run row, a tab added, a label made, the ledger's summary row.
 * Two rows with one `key` wrote the same thing.
 */
export function targetOf(row: LogRow): TargetOf | null {
  if ((row.kind === "cell" || row.kind === "row added") && row.row !== null && row.column !== "") {
    const { where, tab, column } = row;
    return { kind: "cell", key: [where, tab, row.row, column].join("\u0000"), where, tab, row: row.row, column };
  }
  if (FILE_KINDS.has(row.kind)) {
    const id = itemId(row.what);
    return id === null ? null : { kind: "file", key: id, id };
  }
  if (row.kind === "file properties") {
    const id = itemId(row.what);
    if (id === null || row.column === "") return null;
    return { kind: "property", key: [id, row.column].join("\u0000"), id, column: row.column };
  }
  if (row.kind === "label") {
    const id = itemId(row.what);
    return id === null ? null : { kind: "message", key: id, id };
  }
  return null;
}

/**
 * Google's ID in a What: the last bracket's, `<name> (<id>)`, since a name can hold " (2)"; a bare ID (a message) as it
 * is; null when blank. A masked name leaves the ID whole.
 */
export function itemId(what: string): string | null {
  const text = what.trim();
  if (text === "") return null;
  return /\(([^()]+)\)$/.exec(text)?.[1] ?? text;
}

/** A folder's ID in a From or To, `<path> [<id>]`; null when it names no folder (a label row's names). */
export function folderId(text: string): string | null {
  return /\[([^[\]]+)\]$/.exec(text.trim())?.[1] ?? null;
}

/** The rows of one Run ID: a run, which holds the lock and writes run rows, or a single action, which writes none. */
export interface LogRun {
  id: string;
  kind: "run" | "single action";
  /** Its first row's place: runs are ordered by it. */
  first: LogPlace;
  /** Null for a single action, and for a run whose start is in a year's log that wasn't read. */
  started: LogRow | null;
  finished: LogRow | null;
  /** A run with no `run finished` row: it stopped part-way, or its last row couldn't be logged. */
  stopped: boolean;
  /** An undo: at least one row carries Undoes, and every Change row does. Undo Last Run passes it over. */
  isUndo: boolean;
  /** Its Changes, by number. */
  changes: LogChange[];
  /** Every row of its Run ID, in log order. */
  rows: LogRow[];
}

export interface LogGroups {
  /** Runs and single actions, by their first row's place. */
  runs: LogRun[];
  /** Every Change, by its ID. */
  changes: ReadonlyMap<string, LogChange>;
  /** Every row, in log order. */
  rows: LogRow[];
}

/**
 * The logs' rows as runs, single actions and Changes. Pass every year read, in any order: rows are put in log order
 * first, so a run that started in last year's log and went on in this year's is one run. One that started in a log
 * before the ones passed is a run too, with no `started`.
 */
export function groupLog(rows: readonly LogRow[]): LogGroups {
  const sorted = [...rows].sort(byPlace);
  const years = new Set(sorted.map((r) => r.place.year));

  const changes = new Map<string, LogChange>();
  for (const row of sorted) {
    if (row.change === "") continue;
    let change = changes.get(row.change);
    if (change === undefined) {
      change = {
        id: row.change,
        run: row.run,
        n: changeNumber(row.change),
        why: "",
        rows: [],
        first: row.place,
        targets: [],
        undoneBy: [],
        undoneWhole: false,
        keptBy: [],
      };
      changes.set(row.change, change);
    }
    change.rows.push(row);
  }
  for (const row of sorted) {
    // A row of no Change (a run row, a year's `log made` row) undoes nothing, whatever its Undoes says: the write path
    // never fills it there, and an undo is logged as Changes.
    if (row.undoes === "" || row.change === "") continue;
    const undone = changes.get(row.undoes);
    if (undone === undefined) continue;
    if (row.kind === "undo" && row.why === UNDONE_WHOLE) undone.undoneWhole = true;
    else if (row.kind === "undo") undone.keptBy.push(row);
    else undone.undoneBy.push(row);
  }
  for (const change of changes.values()) {
    change.why = (change.rows.find((r) => !ROW_OWN_WHYS.has(r.why)) ?? change.rows[0]!).why;
    change.targets = targetsOf(change.rows);
  }

  const runs = new Map<string, LogRun>();
  for (const row of sorted) {
    let run = runs.get(row.run);
    if (run === undefined) {
      run = {
        id: row.run,
        kind: "single action",
        first: row.place,
        started: null,
        finished: null,
        stopped: false,
        isUndo: false,
        changes: [],
        rows: [],
      };
      runs.set(row.run, run);
    }
    run.rows.push(row);
    if (row.kind === "run started") run.started ??= row;
    if (row.kind === "run finished") run.finished ??= row;
  }
  for (const change of changes.values()) runs.get(change.run)?.changes.push(change);
  for (const run of runs.values()) {
    run.kind = run.started !== null || run.finished !== null || startsUnread(run, years) ? "run" : "single action";
    run.stopped = run.kind === "run" && run.finished === null;
    const changeRows = run.rows.filter((r) => r.change !== "");
    run.isUndo = changeRows.length > 0 && changeRows.every((r) => r.undoes !== "");
    run.changes.sort((a, b) => a.n - b.n);
  }

  return { runs: [...runs.values()], changes, rows: sorted };
}

/**
 * Whether a run began in a year's log that isn't among the `years` read: its Run ID, made as it began, has an earlier
 * year than its first row's log. A single action isn't taken for one: it logs its first row as it begins.
 */
function startsUnread(run: LogRun, years: ReadonlySet<number>): boolean {
  const year = Number(/^(\d{4})\d{4}-\d{6}-/.exec(run.id)?.[1] ?? run.first.year);
  return year < run.first.year && !years.has(year);
}

/**
 * The last run: the newest run, by its first row's place, that changed something and isn't an undo. Any Via
 * counts, so support's CLI runs do too, and so does a stopped run. `skip` passes over other runs as well: the
 * undo of an import, once it says how one is told.
 */
export function lastRun(groups: LogGroups, opts: { skip?: (run: LogRun) => boolean } = {}): LogRun | null {
  for (let i = groups.runs.length - 1; i >= 0; i--) {
    const run = groups.runs[i]!;
    if (run.kind !== "run" || run.changes.length === 0 || run.isUndo || opts.skip?.(run)) continue;
    return run;
  }
  return null;
}

/**
 * The single actions' Changes since a run started, newest first: the admin's changes after the last run. `runId`
 * null gives every single action's. Refuses a Run ID the log doesn't hold.
 */
export function changesSince(groups: LogGroups, runId: string | null): LogChange[] {
  let after: LogPlace | null = null;
  if (runId !== null) {
    const run = groups.runs.find((r) => r.id === runId);
    if (run === undefined) throw new Error(`The log holds no run ${runId}`);
    after = run.first;
  }
  return groups.runs
    .filter((r) => r.kind === "single action")
    .flatMap((r) => r.changes)
    .filter((c) => after === null || isBefore(after, c.first))
    .sort((a, b) => (isBefore(a.first, b.first) ? 1 : isBefore(b.first, a.first) ? -1 : 0));
}

/** A scan an undo took off its row, and the row, so no run files it there again by itself. */
export interface UndoneFiling {
  fileId: string;
  /** The filing's Change. */
  change: string;
  /** The Change that undid it. */
  undoneBy: string;
  /** The row it was taken off: its tab, its row as logged, and the row in words to find it after rows move. */
  tab: string;
  row: number;
  rowIs: string;
}

/**
 * Each file an undone filing had moved, while it's still off its row (for the auto-file rule and scan decisions). A filing
 * is a Change with a `file moved` row and a finance-sheet cell. It drops out once a later `file moved` row puts the
 * file in the folder the filing had moved it to: Put It Back, or a run filing it there again. In the order they
 * were undone.
 *
 * A month's folder holds the receipts of all its rows, so such a move can also be onto another row. `unfiled` is the files
 * the caller sees off every row now, by ID: whatever put one of them back, it was taken off again since, perhaps outside
 * the app, so none of its undone filings drops out.
 *
 * A filing that broke off after its cell has no `file moved` row for each scan, so a file its cells pointed at is listed
 * too: the scan, or the combined file, whose pages the log may not name. Nothing says where it was to go, so it never
 * drops out.
 */
export function undoneFilings(groups: LogGroups, unfiled: ReadonlySet<string> = new Set()): UndoneFiling[] {
  const undone: { at: LogPlace; filings: UndoneFiling[] }[] = [];
  for (const change of groups.changes.values()) {
    const by = change.undoneBy[0];
    const cells = change.targets.flatMap((t) => (t.kind === "cell" && t.where === "Finance sheet" ? [t] : []));
    const [cell] = cells;
    if (by === undefined || cell === undefined) continue;
    const filings: UndoneFiling[] = [];
    const row = { change: change.id, undoneBy: by.change, tab: cell.tab, row: cell.row, rowIs: cell.first.rowIs };
    const moved = change.targets.flatMap((t) => (t.kind === "file" && t.newest.kind === "file moved" ? [t] : []));
    for (const target of moved) {
      const filedTo = folderId(target.newest.to);
      const putBack = groups.rows.some(
        (r) =>
          !unfiled.has(target.id) &&
          isBefore(by.place, r.place) &&
          r.kind === "file moved" &&
          itemId(r.what) === target.id &&
          filedTo !== null &&
          folderId(r.to) === filedTo,
      );
      if (!putBack) filings.push({ fileId: target.id, ...row });
    }
    const pointedAt = new Set(cells.flatMap((t) => fileIdIn(t.newest.newExact) ?? []));
    for (const fileId of pointedAt) if (!moved.some((t) => t.id === fileId)) filings.push({ fileId, ...row });
    undone.push({ at: by.place, filings });
  }
  return undone.sort((a, b) => byPlace({ place: a.at }, { place: b.at })).flatMap((u) => u.filings);
}

/** A Change's targets, in first-written order, each with its first and newest row. `rows` are in log order. */
export function targetsOf(rows: readonly LogRow[]): LogTarget[] {
  const targets = new Map<string, LogTarget>();
  for (const row of rows) {
    const target = targetOf(row);
    if (target === null) continue;
    const key = `${target.kind}\u0000${target.key}`;
    const known = targets.get(key);
    if (known === undefined) targets.set(key, { ...target, first: row, newest: row });
    else known.newest = row;
  }
  return [...targets.values()];
}

/** The number after a Change ID's last hyphen: Run IDs hold hyphens too. */
function changeNumber(id: string): number {
  const n = Number(id.slice(id.lastIndexOf("-") + 1));
  return Number.isInteger(n) ? n : 0;
}

/** A year's log rows, as `LogPort.read()` gives them, read by column. A blank row is skipped; the rest keep their place. */
export function parseLog(rows: readonly (readonly string[])[], year: number): LogRow[] {
  const read: LogRow[] = [];
  for (const [index, cells] of rows.entries()) {
    if (cells.every((c) => c.trim() === "")) continue;
    const row = { place: { year, index }, row: null, masked: false } as LogRow;
    for (const [i, column] of LOG_COLUMNS.entries()) {
      const text = cells[i] ?? "";
      const field = FIELDS[column];
      if (field === "row") row.row = /^\d+$/.test(text.trim()) ? Number(text.trim()) : null;
      else if (field === "masked") row.masked = text.trim() === "yes";
      else row[field] = text;
    }
    read.push(row);
  }
  return read;
}
