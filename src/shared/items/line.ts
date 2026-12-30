// A needs-attention item as one line of the tool spreadsheet: its columns, a line as cells and cells as lines. Pure.
//
// The tool spreadsheet stores this, so columns are only ever added at the right. They are found by name, and one this
// version doesn't know is ignored. A line whose kind or key it can't read comes back as unknown: the two Macs can run
// different versions, and nothing on the tab may be lost or taken for another item.
//
// No bank identifier is stored here: every text a person or a record gave is scrubbed as it is written, and again as it is
// read, since a person can type in the tab. Google's IDs in Key and Holds keep a bare run of digits.

import { scrubBankIds } from "../bank-ids";
import { type CalendarDate, formatDate } from "../dates";
import { localIso } from "../run-lock/record";
import { type CellInfo, findHeader } from "../sheet-cells";
import { readDate } from "./bank-lines";
import { formatHolds, type Held, parseHolds } from "./holds";
import { formatKey, type ItemKey, parseKey } from "./key";
import { KINDS, type Kinds } from "./kinds";

/** The tool spreadsheet's tab that keeps the lines. */
export const ITEMS_TAB = "Needs attention";

/** The columns, in the order a new tab has them. */
export const ITEM_COLUMNS = [
  "Key",
  "Kind",
  "Month",
  "Added",
  "What",
  "Where",
  "Wait from",
  "Label",
  "Resolved",
  "Resolved by",
  "How",
  "Change",
  "Dismissed because",
  "Holds",
] as const;
export type ItemColumn = (typeof ITEM_COLUMNS)[number];

export interface YearMonth {
  year: number;
  month: number;
}

/** The fields that can change on a line, or are plain texts on it. */
export interface LineFields {
  /** Null for an item in no month. */
  month: YearMonth | null;
  /** ISO 8601 with an offset, as `localIso` gives it. */
  added: string;
  what: string;
  where: string;
  /** The day its wait counts from; null when it has none. */
  waitFrom: CalendarDate | null;
  label: string;
  /** ISO 8601 with an offset; blank while the item is open. */
  resolved: string;
  /** The person, as `whoAmI` names them, or a Run ID. */
  resolvedBy: { person: string } | { run: string } | null;
  how: string;
  /** The ID of the log's change that resolved it. */
  change: string;
  dismissedBecause: string;
}

export interface LineToWrite extends LineFields {
  key: ItemKey;
  holds: object | null;
}

/** What a run says of an item it found. */
export type FoundItem = Pick<LineToWrite, "key" | "month" | "what" | "where" | "waitFrom" | "holds">;

export interface StoredLine extends LineFields {
  known: true;
  /** 1-based, as the sheet shows it. */
  row: number;
  key: ItemKey;
  holds: Held;
}

/** A line whose kind or key this version can't read. */
export interface UnknownLine {
  known: false;
  /** 1-based, as the sheet shows it. */
  row: number;
  /** Each column's text as the tab has it, not scrubbed: never show it or log it. */
  cells: Record<ItemColumn, string>;
}

export type ItemLine = StoredLine | UnknownLine;

/** The line for an item a run found: open, with no label. */
export function newLine(item: FoundItem, added: string): LineToWrite {
  const { key, month, what, where, waitFrom, holds } = item;
  return {
    key,
    month,
    added,
    what,
    where,
    waitFrom,
    label: "",
    resolved: "",
    resolvedBy: null,
    how: "",
    change: "",
    dismissedBecause: "",
    holds,
  };
}

/** Every cell of a line, by column. */
export function lineTexts(line: LineToWrite, kinds: Kinds = KINDS): Record<ItemColumn, string> {
  const { key, holds, ...fields } = line;
  return {
    Key: formatKey(key, kinds),
    Kind: String(key.kind),
    ...(cellTexts(fields) as Record<Exclude<ItemColumn, "Key" | "Kind" | "Holds">, string>),
    Holds: formatHolds(holds, kinds.get(key.kind)?.holds),
  };
}

const TEXTS = {
  added: "Added",
  what: "What",
  where: "Where",
  label: "Label",
  resolved: "Resolved",
  how: "How",
  dismissedBecause: "Dismissed because",
} as const satisfies Partial<Record<keyof LineFields, ItemColumn>>;

/** The cells of the fields given, and no others: to change a line. A cleared field's cell is blank. */
export function cellTexts(fields: Partial<LineFields>): Partial<Record<ItemColumn, string>> {
  const texts: Partial<Record<ItemColumn, string>> = {};
  for (const name of Object.keys(TEXTS) as (keyof typeof TEXTS)[]) {
    const text = fields[name];
    if (text !== undefined) texts[TEXTS[name]] = scrubBankIds(text);
  }
  if (fields.month !== undefined) texts.Month = fields.month === null ? "" : monthText(fields.month);
  if (fields.waitFrom !== undefined) texts["Wait from"] = fields.waitFrom === null ? "" : formatDate(fields.waitFrom);
  if (fields.resolvedBy !== undefined) texts["Resolved by"] = resolvedByText(fields.resolvedBy);
  if (fields.change !== undefined) texts.Change = scrubUnless(CHANGE_ID, fields.change);
  return texts;
}

/** The texts as a row for a tab with this header row, each under its own column; a column it doesn't know is blank. */
export function rowOf(texts: Partial<Record<ItemColumn, string>>, header: readonly string[]): string[] {
  const { columns } = findHeader([header], ITEM_COLUMNS);
  const row = header.map(() => "");
  for (const column of ITEM_COLUMNS) row[columns[column]!] = texts[column] ?? "";
  return row;
}

/**
 * Every line of the tab, in its order. A row with nothing in any of the columns is skipped. Throws a HeaderNotFoundError
 * when a column is missing.
 */
export function readLines(cells: readonly (readonly CellInfo[])[], kinds: Kinds = KINDS): ItemLine[] {
  const header = findHeader(
    cells.map((r) => r.map((c) => c.text)),
    ITEM_COLUMNS,
  );
  const lines: ItemLine[] = [];
  for (const [i, row] of cells.entries()) {
    if (i <= header.rowIndex) continue;
    const at = (column: ItemColumn): CellInfo | undefined => row[header.columns[column]!];
    if (ITEM_COLUMNS.every((c) => (at(c)?.text ?? "").trim() === "")) continue;
    lines.push(readLine(i + 1, at, kinds));
  }
  return lines;
}

function readLine(row: number, at: (column: ItemColumn) => CellInfo | undefined, kinds: Kinds): ItemLine {
  const raw = (column: ItemColumn): string => at(column)?.text ?? "";
  const text = (column: ItemColumn): string => scrubBankIds(raw(column));
  const key = parseKey(raw("Key").trim(), kinds);
  if (key === null || raw("Kind").trim() !== String(key.kind)) {
    const cells = Object.fromEntries(ITEM_COLUMNS.map((c) => [c, raw(c)])) as Record<ItemColumn, string>;
    return { known: false, row, cells };
  }
  return {
    known: true,
    row,
    key,
    month: readMonth(raw("Month")),
    added: text("Added"),
    what: text("What"),
    where: text("Where"),
    waitFrom: readDate(at("Wait from")),
    label: text("Label"),
    resolved: text("Resolved"),
    resolvedBy: readResolvedBy(raw("Resolved by")),
    how: text("How"),
    change: scrubUnless(CHANGE_ID, raw("Change")),
    dismissedBecause: text("Dismissed because"),
    holds: parseHolds(raw("Holds"), kinds.get(key.kind)?.holds),
  };
}

export type LineState = "open" | "closed" | "dismissed";

/** Dismissed is closed with the admin's reason. A label changes nothing. */
export function stateOf(line: Pick<LineFields, "resolved" | "dismissedBecause">): LineState {
  if (line.resolved.trim() === "") return "open";
  return line.dismissedBecause.trim() === "" ? "closed" : "dismissed";
}

/** Why an item's line can't be changed when the tab has two with its Key and Added. */
export const LINE_TWICE =
  "This item's line is on the Needs attention tab of the tool spreadsheet twice. Call support to have one taken out.";

/** The item reads as open, and no screen shows what was typed. The sheet's own text is never repeated here. */
export const TYPED_IN_ITS_LINE =
  "This item is open, but its line in the tool spreadsheet has something under Resolved, Resolved by, How, Change or Dismissed because. Read it on the Needs attention tab and clear it, then try again.";

/** Whether somebody typed in the closing cells of an open item's line, which closing it would write over. */
export function isTypedIn({ resolvedBy, how, change, dismissedBecause }: StoredLine): boolean {
  return resolvedBy !== null || [how, change, dismissedBecause].some((t) => t.trim() !== "");
}

/**
 * Each key's newest line, which decides the item's state, by the key's text. It goes by Added, so a person can sort the
 * tab; the lower of two with the same one, and any line before one whose Added can't be read. Added is a Mac's clock, and
 * two Macs' clocks can disagree, so the store gives a new line a later one than every line its key has. Unknown lines are
 * left out.
 */
export function newestByKey(lines: readonly ItemLine[], kinds: Kinds = KINDS): Map<string, StoredLine> {
  const newest = new Map<string, StoredLine>();
  for (const line of lines) {
    if (!line.known) continue;
    const key = formatKey(line.key, kinds);
    const last = newest.get(key);
    if (last === undefined || isNewer(line, last)) newest.set(key, line);
  }
  return newest;
}

function isNewer(line: StoredLine, than: StoredLine): boolean {
  const [a, b] = [addedAt(line.added), addedAt(than.added)];
  return a === b ? line.row > than.row : a > b;
}

/**
 * An Added's instant in milliseconds; before every other when it isn't a time with an offset, as `addedNow` or `localIso`
 * gives it, or is one there isn't, such as a month 13.
 */
export function addedAt(added: string): number {
  const at = ISO_TIME.test(added) ? Date.parse(added) : NaN;
  return Number.isNaN(at) ? -Infinity : at;
}

const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?(?:Z|[+-]\d{2}:\d{2})$/;

/**
 * The Added of a line made now, to the millisecond. Key and Added tell a line from every other, so two Macs that add a
 * line for one item within a second must not give it the same.
 */
export function addedNow(now: Date, offsetMinutes: number): string {
  const text = localIso(now, offsetMinutes);
  return `${text.slice(0, 19)}.${String(now.getMilliseconds()).padStart(3, "0")}${text.slice(19)}`;
}

const MONTH = /^([1-9]\d{3})-(0[1-9]|1[0-2])$/;

function monthText({ year, month }: YearMonth): string {
  return `${year}-${String(month).padStart(2, "0")}`;
}

/** A Month cell, such as "2026-07"; null when it is blank or anything else. */
export function readMonth(text: string): YearMonth | null {
  const m = MONTH.exec(text.trim());
  return m ? { year: Number(m[1]), month: Number(m[2]) } : null;
}

/** The run lock's Run ID and the log's change ID: both start with a date's eight digits, which the scrub would take. */
const RUN_ID = /^\d{8}-\d{6}-[0-9a-f]{6}$/;
const CHANGE_ID = /^\d{8}-\d{6}-[0-9a-f]{6}-[1-9]\d{0,6}$/;

function scrubUnless(ours: RegExp, text: string): string {
  return ours.test(text) ? text : scrubBankIds(text);
}

function resolvedByText(by: LineFields["resolvedBy"]): string {
  if (by === null) return "";
  return "run" in by ? `run ${scrubUnless(RUN_ID, by.run)}` : scrubBankIds(by.person);
}

function readResolvedBy(text: string): LineFields["resolvedBy"] {
  if (text.trim() === "") return null;
  const run = text.startsWith("run ") ? text.slice(4) : "";
  return RUN_ID.test(run) ? { run } : { person: scrubBankIds(text) };
}
