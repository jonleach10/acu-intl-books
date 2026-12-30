// A stopped import, the pure part. An import writes its month-tab rows first and its Import ledger lines
// after, each batch logged before it is applied, so a run can stop with the rows in and the ledger lines
// not. Importing again then would import those rows twice. This works out whether every import finished.
// Pure: `runImport` asks its caller for this year's and last year's log, read through `LogStore.find` from the plain
// ports, groups them with `groupLog`, and reads the ledger tab.
//
// - The import's Change Why names its file and its `Imported at`: `importWhy` builds it, `readImportWhy`
//   reads it back (shared/log/import-why.ts). `IMPORT_WHY` stays its prefix, so an import is found by prefix.
// - An import is every Change with one `Imported at`, since that is all a ledger line says of the import it came from.
//   So a file for two years, or two files in one run, are right as one Change or as several: between the two years the
//   rows and lines are equal, and the second goes on.
// - Every import in the logs that added rows to the finance sheet is checked, not only the newest: a finished one after
//   a stopped one doesn't finish it. One that added none (refused, or stopped before its rows) has nothing to finish.
//   One whose Why is `IMPORT_WHY` alone is passed over: an older version made it, in one write, so it can't be half in.
//   A longer Why with no time was changed by hand, and is refused: `import-time-lost`.
// - One an undo took back whole counts as having no rows. So when its ledger lines are still there it is refused: they
//   would hide its bank lines from every later import. One whose undo broke off is refused whatever the counts say: nobody
//   knows which of its rows are left.
// - Finishing a stopped import (finish-import.ts) adds the lines it lacks. Where none of a month tab's rows landed, it
//   logs that instead (`neverLandedWhy`), and the rows logged there before then no longer count. That row names the tab
//   and the import's time, and has no Undoes: the years of a file can be one Change, and one of them may have landed.
// - Its rows are the distinct Tab and Row of its `row added` rows on the finance sheet, as logged (logged first, so
//   a batch that failed after its log append counts too: Finish diffs against the sheet). Its ledger lines are the
//   ledger's lines with its `Imported at`, exactly. Equal: clear. Different: refused, `last-import-stopped`.
// - An import whose rows were logged but never landed looks here like one whose rows are in without their lines. Both
//   are refused, since the log can't tell them apart, and the message says only what the log and the ledger hold.

import { readImportWhy, readNeverLandedWhy } from "../../shared/log/import-why";
import { isBefore, type LogChange, type LogGroups, type LogPlace, type LogRow } from "../../shared/log/read";
import { findHeader, type CellInfo } from "../../shared/sheet-cells";
import { LEDGER_TAB } from "./ledger";

export { importWhy, readImportWhy, type ImportWhy } from "../../shared/log/import-why";

/**
 * Each ledger line's `Imported at` text, in order; none when there is no tab (null). A row with no fingerprint isn't
 * a line, as `readLedger` reads it. Throws when the header is missing, as `readLedger` does.
 */
export function ledgerImportedAts(cells: readonly (readonly CellInfo[])[] | null): string[] {
  if (cells === null) return [];
  const header = findHeader(
    cells.map((r) => r.map((c) => c.text)),
    ["Fingerprint", "Imported at"],
  );
  const fingerprint = header.columns.Fingerprint!;
  const importedAt = header.columns["Imported at"]!;
  return cells
    .slice(header.rowIndex + 1)
    .filter((r) => (r[fingerprint]?.text.trim() ?? "") !== "")
    .map((r) => r[importedAt]?.text.trim() ?? "");
}

/** A month-tab row an import logged, before it was written. */
export interface LoggedRow {
  tab: string;
  /** Where it was to land, 1-based. */
  row: number;
  /** Its first cell's place in the log. */
  place: LogPlace;
  /** What each cell was to show, by its column's name in small letters. The log takes bank identifiers out. */
  shows: ReadonlyMap<string, string>;
}

/** An import that added month-tab rows, as the logs have it. */
export interface LoggedImport {
  changes: string[];
  sources: string[];
  /** Null for an older version's, whose Why names no time. */
  importedAt: string | null;
  /** The rows that count: none of an import that was undone, nor of a tab they never reached. */
  rows: LoggedRow[];
  /** The month tabs it made. */
  tabsMade: string[];
  /** Its ledger lines went to the finance sheet with its rows, in one write: it landed whole or not at all. */
  oneWrite: boolean;
  /** An undo of it began and didn't say that all of it is back. */
  undoBrokeOff: boolean;
}

/** An import the check found stopped. */
export interface StoppedImport {
  /** Its Change IDs, in log order: Finish logs under its own key, but names these. */
  changes: string[];
  /** Its exports' masked names, each once. */
  sources: string[];
  /** Its `Imported at`, the ISO text the ledger holds. */
  importedAt: string;
  /** The month-tab rows it added, as logged. */
  rows: number;
  /** The ledger's lines with its `Imported at`. */
  ledgerLines: number;
}

export type StoppedImportCheck =
  | { kind: "clear" }
  /** `stopped` is the oldest one; `message` says how many there are. */
  | { kind: "refused"; refusal: "last-import-stopped"; message: string; stopped: StoppedImport }
  | { kind: "refused"; refusal: "import-time-lost"; message: string };

const TIME_LOST =
  "An earlier import's log rows no longer say when it ran, so it isn't known whether it finished. Nothing was imported this time. Call support.";

/**
 * Whether every import in the log finished: its month-tab rows against the ledger's lines with its `Imported at`.
 * `ledgerImportedAt` is every ledger line's `Imported at` (`ledgerImportedAts`), and `oldestYear` the oldest year whose
 * log was read. An import from before it is passed over: rows of its own may be in a log that wasn't read, as when a run
 * went on past midnight on New Year's Eve, and it was checked while both were.
 */
export function checkStoppedImport(
  log: LogGroups,
  ledgerImportedAt: readonly string[],
  oldestYear = -Infinity,
): StoppedImportCheck {
  if (timeLost(log)) return { kind: "refused", refusal: "import-time-lost", message: TIME_LOST };
  const all = stoppedImports(log, ledgerImportedAt, oldestYear);
  const oldest = all[0];
  if (oldest === undefined) return { kind: "clear" };
  const { changes, sources, importedAt, rows, ledgerLines } = oldest;
  const stopped = { changes, sources, importedAt, rows: rows.length, ledgerLines };
  return { kind: "refused", refusal: "last-import-stopped", message: stoppedMessage(stopped, all.length), stopped };
}

/** Every import that the check finds stopped, the oldest first, by the same rules. */
export function stoppedImports(
  log: LogGroups,
  ledgerImportedAt: readonly string[],
  oldestYear: number,
): (LoggedImport & { importedAt: string; ledgerLines: number })[] {
  return loggedImports(log)
    .flatMap((i) => {
      const { importedAt } = i;
      if (importedAt === null || new Date(importedAt).getFullYear() < oldestYear) return [];
      const ledgerLines = ledgerImportedAt.filter((at) => at === importedAt).length;
      return ledgerLines === i.rows.length && !i.undoBrokeOff ? [] : [{ ...i, importedAt, ledgerLines }];
    })
    .sort((a, b) => (a.importedAt < b.importedAt ? -1 : 1));
}

/** Says only what the log and the ledger hold: the rows may never have reached the sheet. */
function stoppedMessage(s: StoppedImport, count: number): string {
  const which = `${s.sources.join(" and ")} at ${s.importedAt}`;
  const rows = `${s.rows} ${s.rows === 1 ? "row" : "rows"}`;
  const lines = `${s.ledgerLines} ${s.ledgerLines === 1 ? "line" : "lines"} for ${s.rows === 1 ? "it" : "them"}`;
  const start =
    count === 1
      ? `An earlier import, ${which}, may not have finished: it`
      : `${count} earlier imports may not have finished. The oldest, ${which},`;
  return `${start} logged ${rows} for the month tabs, and the import record has ${lines}. Nothing was imported this time. Call support.`;
}

/** Whether an import that added month-tab rows and stands has a Why whose time someone took out of the log. */
function timeLost(log: LogGroups): boolean {
  return [...log.changes.values()].some(
    (c) => readImportWhy(c.why)?.kind === "lost" && !c.undoneWhole && monthRowsAdded(c).length > 0,
  );
}

/**
 * Every import that added month-tab rows, one an undo took back too: the Changes with one `Imported at` are one, and each
 * that names no time is one by itself.
 */
export function loggedImports(log: LogGroups): LoggedImport[] {
  const letGo = neverLanded(log);
  const byTime = new Map<string, LoggedImport>();
  for (const change of log.changes.values()) {
    const why = readImportWhy(change.why);
    if (why === null || why.kind === "lost") continue;
    const added = monthRowsAdded(change);
    if (added.length === 0) continue;
    const importedAt = why.kind === "named" ? why.importedAt : null;
    const key = importedAt ?? change.id;
    const one = byTime.get(key) ?? {
      changes: [],
      sources: [],
      importedAt,
      rows: [],
      tabsMade: [],
      oneWrite: false,
      undoBrokeOff: false,
    };
    byTime.set(key, one);
    one.changes.push(change.id);
    if (why.kind === "named" && !one.sources.includes(why.source)) one.sources.push(why.source);
    one.oneWrite ||= change.rows.some((r) => isRowAdded(r) && r.tab === LEDGER_TAB);
    if (change.undoneWhole) continue;
    one.undoBrokeOff ||= change.undoneBy.length > 0;
    one.tabsMade.push(...change.rows.filter((r) => r.kind === "tab added").map((r) => r.tab));
    one.rows.push(...added.filter((r) => !letGo.some((l) => letsGo(l, importedAt, r))));
  }
  return [...byTime.values()];
}

interface NeverLanded {
  tab: string;
  importedAt: string;
  place: LogPlace;
}

/** Every row that says that a stopped import's rows never reached a tab. */
function neverLanded(log: LogGroups): NeverLanded[] {
  return log.rows.flatMap((row) => {
    if (row.kind !== "row added" || row.where !== "Tool spreadsheet" || row.tab !== LEDGER_TAB) return [];
    const why = readNeverLandedWhy(row.why);
    return why === null ? [] : [{ ...why, place: row.place }];
  });
}

function letsGo(l: NeverLanded, importedAt: string | null, row: LoggedRow): boolean {
  return l.importedAt === importedAt && l.tab === row.tab && isBefore(row.place, l.place);
}

const isRowAdded = (row: LogRow): boolean => row.kind === "row added" && row.where === "Finance sheet";

/** A Change's `row added` rows on the finance sheet by their Tab and Row, the ledger's own row left out. */
function monthRowsAdded(change: LogChange): LoggedRow[] {
  const rows = new Map<string, LoggedRow & { shows: Map<string, string> }>();
  for (const logged of change.rows) {
    const { tab, row, column, newValue, place } = logged;
    if (!isRowAdded(logged) || tab === LEDGER_TAB || row === null) continue;
    const key = `${tab}\u0000${row}`;
    const one = rows.get(key) ?? { tab, row, place, shows: new Map<string, string>() };
    rows.set(key, one);
    one.shows.set(column.trim().toLowerCase(), newValue);
  }
  return [...rows.values()];
}
