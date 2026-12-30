// The log's format: one row per changed cell, file or label, in a yearly `Log <year>`
// spreadsheet in the Tool folder. The format never changes: columns are only ever added at the right; none
// is renamed, reordered or reused. Pure: no Google, so the sandbox and its fakes can use it.
//
// Bank identifiers never reach the log (ADR 0002): every text a person wrote or a record holds goes through
// `scrubBankIds` before the row is built. When that changes a value, its exact form is left blank, so undo
// can't restore a value it never saw, and `Masked` says so. An ID Google gave the run (a file, folder,
// message or label ID, a chip's file ID, and a chip cell's own Drive URL) goes through `scrubGoogleId` instead,
// which keeps a bare digit run: undo needs the ID whole. What the tool itself wrote in three columns of an item's line stays
// whole too (`isItemsOwn`), and so does a problem report's file name, of exactly the app's own form (`isReportFile`).

import { scrubBankIds, scrubGoogleId } from "../bank-ids";
import { localIso } from "../run-lock/record";
import type { CellInfo } from "../sheet-cells";

/** Columns A to V. The ticket's twelve come first, in its order. */
export const LOG_COLUMNS = [
  "Time",
  "Run",
  "Person",
  "Why",
  "Tab",
  "Row",
  "Column",
  "Old value",
  "New value",
  "What",
  "From",
  "To",
  "Change",
  "Kind",
  "Where",
  "Via",
  "Row is",
  "Old (exact)",
  "New (exact)",
  "Masked",
  "Undoes",
  "Version",
] as const;

export const LOG_KINDS = [
  "cell",
  "row added",
  "tab added",
  "file uploaded",
  "file moved",
  "file properties",
  "folder made",
  "spreadsheet made",
  "log made",
  "label",
  "run started",
  "run finished",
  "undo",
] as const;
export type LogKind = (typeof LOG_KINDS)[number];

export const LOG_WHERE = ["Finance sheet", "Tool spreadsheet", "Drive", "Gmail"] as const;
export type LogWhere = (typeof LOG_WHERE)[number];

/** The one tab in each log spreadsheet. */
export const LOG_TAB = "Log";

/** A year's log spreadsheet, found by this exact name in the Tool folder. */
export function logName(year: number): string {
  return `Log ${year}`;
}

/** The unit undo works on: every row of one change shares it. `n` rises within a run. */
export function changeId(run: string, n: number): string {
  if (!Number.isInteger(n) || n < 1) throw new Error(`A change number starts at 1, not ${n}`);
  return `${run}-${n}`;
}

/** What a cell held, typed, so undo can put it back: shown text loses chips, links and numbers. */
export type Exact =
  | { kind: "empty" }
  | { kind: "text"; text: string }
  | { kind: "number"; value: number }
  | { kind: "chip"; fileId: string }
  | { kind: "link"; url: string; label: string };

export function formatExact(exact: Exact): string {
  switch (exact.kind) {
    case "empty":
      return "empty";
    case "text":
      return `text:${exact.text}`;
    case "number":
      return `number:${exact.value}`;
    case "chip":
      return `chip:${exact.fileId}`;
    case "link":
      // A URL holds no space, so the first space ends it.
      return `link:${exact.url} ${exact.label}`;
  }
}

export function parseExact(text: string): Exact {
  if (text === "empty") return { kind: "empty" };
  const colon = text.indexOf(":");
  const kind = colon < 0 ? "" : text.slice(0, colon);
  const rest = text.slice(colon + 1);
  switch (kind) {
    case "text":
      return { kind: "text", text: rest };
    case "number": {
      const value = Number(rest);
      if (rest === "" || !Number.isFinite(value)) break;
      return { kind: "number", value };
    }
    case "chip":
      if (rest === "") break;
      return { kind: "chip", fileId: rest };
    case "link": {
      const space = rest.indexOf(" ");
      if (space <= 0) break;
      return { kind: "link", url: rest.slice(0, space), label: rest.slice(space + 1) };
    }
  }
  throw new Error(`Not a log exact value: "${text}"`);
}

/**
 * A cell's exact form, or null when it holds what the form can't: a chip that isn't a Drive file. Undo
 * then skips that change and lists it.
 */
export function exactOf(cell: CellInfo): Exact | null {
  const chip = cell.chipUris[0];
  if (chip !== undefined) {
    const fileId = driveFileId(chip);
    return fileId === null ? null : { kind: "chip", fileId };
  }
  const link = cell.links[0];
  if (link !== undefined) return { kind: "link", url: link, label: cell.text };
  if (cell.numberValue !== null) return { kind: "number", value: cell.numberValue };
  if (cell.text === "") return { kind: "empty" };
  return { kind: "text", text: cell.text };
}

/** The Drive file a cell's exact form points at, by a chip or a link; null when it names none. */
export function fileIdIn(exact: string): string | null {
  const [, kind, value] = /^(chip|link):(\S+)/.exec(exact) ?? [];
  if (value === undefined) return null;
  return kind === "chip" ? value : driveFileId(value);
}

/** The file ID in a Drive link: "/file/d/<id>/view" or "open?id=<id>". */
function driveFileId(uri: string): string | null {
  let url: URL;
  try {
    url = new URL(uri);
  } catch {
    return null;
  }
  if (url.hostname !== "drive.google.com" && url.hostname !== "docs.google.com") return null;
  const inPath = /\/d\/([^/]+)/.exec(url.pathname)?.[1];
  return inPath ?? url.searchParams.get("id");
}

/**
 * A folder in a row: its path to read, and its ID to move back to after a rename. The ID is Google's, so it
 * keeps a digit run.
 */
export interface LogFolder {
  path: string;
  id: string;
}

/** A file, folder or message in `What`: its name when it has one, and Google's ID for it. */
export interface LogItem {
  name?: string;
  id: string;
}

/** One change, before it becomes a row. */
export interface LogEntry {
  time: Date;
  /** This Mac's offset from UTC, in minutes, at `time`. */
  offsetMinutes: number;
  run: string;
  /** "Name (email)", from `whoAmI`. */
  person: string;
  /** Plain words: the rule that decided it, or the admin's reason. */
  why: string;
  change: string;
  kind: LogKind;
  where: LogWhere;
  /** `app`, or `CLI <tool> <command>`, as the run lock has it. */
  via: string;
  /** The CLI's or the app's version. */
  version: string;
  tab?: string;
  /** 1-based, as the sheet showed it. */
  row?: number;
  /** The header's name, since columns can move. */
  column?: string;
  /** As the cell showed it; for `file moved`, the file's name before and after. */
  oldValue?: string;
  newValue?: string;
  /** Files and labels: the file's name and ID, `<name> (<id>)`, or the message ID. */
  what?: string | LogItem;
  /** Folders for a move (path and ID), or the labels removed and added. */
  from?: LogFolder | string;
  to?: LogFolder | string;
  /** The row in plain words, `DD.MM.YYYY · vendor · amount`, to find it after rows move. */
  rowIs?: string;
  oldExact?: Exact | null;
  newExact?: Exact | null;
  /** The change this row takes back. */
  undoes?: string;
}

/** The items' tab, as items/line.ts names it, which can't be imported here without a cycle. */
export const ITEMS_TAB_LOGGED = "Needs attention";
/** `YYYYMMDD-HHMMSS-<hex>`, a time there is: a longer number, or one that is no time, is somebody else's reference. */
const RUN_ID = String.raw`20\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])-(?:[01]\d|2[0-3])[0-5]\d[0-5]\d-[0-9a-f]{6}`;
const REPORT_FILE = new RegExp(`^${RUN_ID}(?:-error)?\\.txt$`);

/**
 * Whether a name is exactly a problem report's file or its error's (reportFileNames). The bank rule takes the run ID in
 * it for a long number, so the log, and whoever shows it, keeps such a name whole. Any other name is scrubbed.
 */
export function isReportFile(name: string): boolean {
  return REPORT_FILE.test(name);
}

const RESOLVED_BY_RUN = new RegExp(`^run ${RUN_ID}$`);
const CHANGE_OF_RUN = new RegExp(String.raw`^${RUN_ID}-[1-9]\d{0,6}$`);
/** A bank line's key up to its amount in cents, which has eight digits from €100,000.00, and what comes after it. */
const ROW_KEY = /^([1-9]\d*\/row:[\s\S]+\|\d{2}\.\d{2}\.\d{4}\|)\d{1,12}((?:\|[1-9]\d*)(?:#[a-z]{7})?)$/;
/** Any other item's key: a file, a month, or a grant of access, with Google's own IDs. */
const OTHER_KEY = /^[1-9]\d*\/(?:file|month|perm):[^\s]+$/;

/**
 * Whether a cell of an item's line holds only what the tool wrote there: the run that resolved it, the Change, or its
 * Key. Undo finds the line by the Key, and can put back only what the log has whole. `formatKey` took the bank identifiers
 * out of a Key as it was made, and its text part is looked at again here: only an amount and Google's own IDs are let by.
 */
function isItemsOwn({ where, tab, column }: LogEntry, text: string): boolean {
  if (where !== "Tool spreadsheet" || tab !== ITEMS_TAB_LOGGED) return false;
  if (column === "Resolved by") return RESOLVED_BY_RUN.test(text);
  if (column === "Change") return CHANGE_OF_RUN.test(text);
  if (column !== "Key") return false;
  const row = ROW_KEY.exec(text);
  if (row !== null) return scrubBankIds(row[1]!) === row[1];
  return OTHER_KEY.test(text) && scrubGoogleId(text) === text;
}

/** One row of the log, as text, columns A to V. */
export function buildLogRow(entry: LogEntry): string[] {
  let masked = false;
  const scrub = (text: string | undefined): string => {
    const clean = scrubBankIds(text ?? "");
    if (clean !== (text ?? "")) masked = true;
    return clean;
  };
  /** Google's ID for a file, folder or message: only the digit-run rule is skipped. */
  const scrubId = (id: string): string => {
    const clean = scrubGoogleId(id);
    if (clean !== id) masked = true;
    return clean;
  };
  /** A chip cell that shows its own Drive URL shows Google's ID, so only the digit-run rule is skipped. */
  const ownChipUrl = (shown: string | undefined, value: Exact | null | undefined): shown is string =>
    shown !== undefined && value?.kind === "chip" && driveFileId(shown) === value.fileId;
  /** What the tool itself wrote in an item's line, which undo needs whole. */
  const ownId = (text: string | undefined): boolean => text !== undefined && isItemsOwn(entry, text);
  const scrubShown = (shown: string | undefined, value: Exact | null | undefined): string => {
    if (ownChipUrl(shown, value)) return scrubId(shown);
    return ownId(shown) ? shown! : scrub(shown);
  };
  /** The exact form, unless its value or its shown text held an identifier. A chip's file ID is Google's. */
  const exact = (value: Exact | null | undefined, shown: string | undefined): string => {
    if (value === undefined || value === null) return "";
    const text = formatExact(value);
    if (value.kind === "text" && value.text === shown && ownId(shown)) return text;
    const held = value.kind === "chip" ? scrubGoogleId(value.fileId) !== value.fileId : scrubBankIds(text) !== text;
    const shownHeld = ownChipUrl(shown, value)
      ? scrubGoogleId(shown) !== shown
      : scrubBankIds(shown ?? "") !== (shown ?? "");
    if (held || shownHeld) {
      masked = true;
      return "";
    }
    return text;
  };
  const folder = (f: LogFolder | string | undefined): string =>
    f === undefined ? "" : typeof f === "string" ? scrub(f) : `${scrub(f.path)} [${scrubId(f.id)}]`;
  const item = (w: string | LogItem | undefined): string => {
    if (w === undefined || typeof w === "string") return scrub(w);
    if (w.name === undefined) return scrubId(w.id);
    return `${isReportFile(w.name) ? w.name : scrub(w.name)} (${scrubId(w.id)})`;
  };

  const cells: Record<(typeof LOG_COLUMNS)[number], string> = {
    Time: localIso(entry.time, entry.offsetMinutes),
    Run: entry.run,
    Person: scrub(entry.person),
    Why: scrub(entry.why),
    Tab: scrub(entry.tab),
    Row: entry.row === undefined ? "" : String(entry.row),
    Column: scrub(entry.column),
    "Old value": scrubShown(entry.oldValue, entry.oldExact),
    "New value": scrubShown(entry.newValue, entry.newExact),
    What: item(entry.what),
    From: folder(entry.from),
    To: folder(entry.to),
    Change: entry.change,
    Kind: entry.kind,
    Where: entry.where,
    Via: scrub(entry.via),
    "Row is": scrub(entry.rowIs),
    "Old (exact)": exact(entry.oldExact, entry.oldValue),
    "New (exact)": exact(entry.newExact, entry.newValue),
    Masked: "",
    Undoes: entry.undoes ?? "",
    Version: entry.version,
  };
  cells.Masked = masked ? "yes" : "";
  return LOG_COLUMNS.map((c) => cells[c]);
}
