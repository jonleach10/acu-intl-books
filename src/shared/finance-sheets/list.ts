// The list of finance sheets, one a year: the tool spreadsheet's Finance sheets tab, and the questions the rest of the
// code asks it. A bank line goes to the sheet of its booking date's year, so nobody decides line by line. Pure: it
// takes the tab's cells as readCells returns them, and opens nothing. tool-setup makes the tab and adds each year's row;
// the app reads it with Settings (program-source.ts) and opens what it names (open.ts), and the copy of the import records
// reads it (tools/ledger-copy).
//
// - One error anywhere gives no list at all. Half a list would answer "no sheet" for the year whose row has the error.
// - No sentence quotes a cell: a sheet's link pasted into the wrong column would put its ID in the sentence.

import type { CalendarDate } from "../dates";
import { readDateCell, spreadsheetIdOf } from "../settings";
import { type CellInfo, findHeader, normaliseHeader } from "../sheet-cells";
import { parseMonthTab } from "../tabs";

/** The tab's name in the tool spreadsheet. */
export const FINANCE_SHEETS_TAB = "Finance sheets";
export const FINANCE_SHEETS_HEADERS = ["Year", "Finance sheet", "Finished on"] as const;

/**
 * Which month of a finished year is open for changes: three more columns, at the tab's right end, which only the app reads
 * and fills. Support adds them once. Without them no month can be opened, and nothing else is different.
 */
export const OPENED_HEADERS = ["Open month", "Opened on", "Opened by"] as const;

/** The month of a finished year that is open for changes. */
export interface OpenedMonth {
  /** Its tab's title in the year's finance sheet: "(3) March 2025". */
  tab: string;
  /** Null when the cell doesn't say. */
  on: CalendarDate | null;
  /** The person, as the log names them. */
  by: string;
}

/** One year's finance sheet. */
export interface FinanceSheet {
  year: number;
  spreadsheetId: string;
  /** Null while the year is open. */
  finishedOn: CalendarDate | null;
  /**
   * Only of a finished year, for a reader that asked: null while no month of it is open. Absent when the tab doesn't have
   * the three columns.
   */
  opened?: OpenedMonth | null;
  /** Beside an absent `opened`, when the tab has some of the three headers: what is wrong with them. */
  openedToFix?: HeadersToFix;
}

/** Those of the three headers that the tab doesn't have, and those it has more than once. */
export interface HeadersToFix {
  missing: string[];
  twice: string[];
}

export interface ListOptions {
  /** Reads which months are open for changes too. */
  opened?: boolean;
}

/** Something wrong in the tab. Every one is an error. */
export interface FinanceSheetsProblem {
  /** 1-based, as the sheet shows it; null for the tab as a whole. */
  row: number | null;
  /** A sentence naming the row. It never holds a sheet ID. */
  message: string;
}

/** The list, oldest year first, with at least one open year; or everything to fix before there is one. */
export type FinanceSheetsRead =
  { ok: true; list: readonly FinanceSheet[] } | { ok: false; problems: FinanceSheetsProblem[] };

/** From 1000, as dates.ts reads a year. */
const YEAR = /^[1-9]\d{3}$/;

/** Reads the Finance sheets tab's cells by header name. A row whose three cells are blank is skipped. */
export function readFinanceSheets(cells: readonly (readonly CellInfo[])[], opts: ListOptions = {}): FinanceSheetsRead {
  const rows = financeSheetRows(cells, opts);
  if (rows === null) {
    return refused(
      `The ${FINANCE_SHEETS_TAB} tab needs one header row with Year, Finance sheet and Finished on, each once, in its first 10 rows.`,
    );
  }
  const { list, problems } = rows;
  if (problems.length > 0) return { ok: false, problems };
  if (list.length === 0) return refused(`The ${FINANCE_SHEETS_TAB} tab has no finance sheet. Call support.`);
  if (openSheets(list).length === 0) return refused(`The ${FINANCE_SHEETS_TAB} tab has no open year. Call support.`);
  return { ok: true, list: list.sort((a, b) => a.year - b.year) };
}

/** The tab's rows, and what is wrong with them. */
export interface FinanceSheetRows {
  /** In the tab's order; without the rows that have no year or no sheet. */
  list: FinanceSheet[];
  problems: FinanceSheetsProblem[];
  /** Each column's place, 0-based, and the header's row. */
  columns: Record<(typeof FINANCE_SHEETS_HEADERS)[number], number>;
  headerRow: number;
}

/** The tab row by row, for the set-up step too, which adds a year to a tab that has none open; null with no header row. */
export function financeSheetRows(
  cells: readonly (readonly CellInfo[])[],
  opts: ListOptions = {},
): FinanceSheetRows | null {
  let header;
  try {
    header = findHeader(
      cells.map((r) => r.map((c) => c.text)),
      FINANCE_SHEETS_HEADERS,
    );
  } catch {
    return null;
  }
  const { columns, rowIndex } = header;
  const openedAt = opts.opened ? openedColumns(cells[rowIndex]!) : null;
  const openedToFix = opts.opened ? headersToFix(cells[rowIndex]!) : null;

  const problems: FinanceSheetsProblem[] = [];
  const list: FinanceSheet[] = [];
  const yearRows = new Map<number, number>();
  const sheetRows = new Map<string, number>();
  for (let i = rowIndex + 1; i < cells.length; i++) {
    const row = i + 1;
    const at = (name: (typeof FINANCE_SHEETS_HEADERS)[number]): CellInfo | undefined => cells[i]![columns[name]!];
    const yearText = at("Year")?.text.trim() ?? "";
    const sheetText = at("Finance sheet")?.text.trim() ?? "";
    const finishedOn = readDateCell(at("Finished on"));
    if (yearText === "" && sheetText === "" && finishedOn === null) continue;

    const error = (message: string): void => void problems.push({ row, message });
    const year = YEAR.test(yearText) ? Number(yearText) : null;
    const spreadsheetId = spreadsheetIdOf(sheetText);
    if (yearText === "") error(`Row ${row}, Year: Fill it in.`);
    else if (year === null) error(`Row ${row}, Year: It isn't a four-digit year, such as 2027.`);
    if (sheetText === "") error(`Row ${row}, Finance sheet: Fill it in.`);
    else if (spreadsheetId === null)
      error(`Row ${row}, Finance sheet: It is neither a finance sheet link nor a spreadsheet ID.`);
    if (finishedOn === "unreadable") error(`Row ${row}, Finished on: It isn't a date written DD.MM.YYYY.`);
    // A year is finished once it is over. A time or an amount in the cell reads as a date in 1899 or 1900, so it stops here.
    else if (year !== null && finishedOn !== null && finishedOn.year <= year)
      error(`Row ${row}, Finished on: It isn't a date after ${year} ended.`);

    // Repeats, also of a row with an error, so everything to fix shows at once.
    const sameYear = year === null ? undefined : yearRows.get(year);
    const sameSheet = spreadsheetId === null ? undefined : sheetRows.get(spreadsheetId);
    if (sameYear !== undefined) error(`${year} is in rows ${sameYear} and ${row}: Keep one.`);
    if (sameSheet !== undefined && sameSheet !== sameYear)
      error(`Rows ${sameSheet} and ${row} name the same finance sheet: Each year has its own.`);
    if (year !== null && sameYear === undefined) yearRows.set(year, row);
    if (spreadsheetId !== null && sameSheet === undefined) sheetRows.set(spreadsheetId, row);

    if (year !== null && spreadsheetId !== null && finishedOn !== "unreadable") {
      const opened = openedAt ? { opened: openedIn(cells[i]!, openedAt, year) } : openedToFix ? { openedToFix } : {};
      list.push({ year, spreadsheetId, finishedOn, ...(finishedOn === null ? {} : opened) });
    }
  }
  return { list, problems, columns: columns as FinanceSheetRows["columns"], headerRow: rowIndex };
}

/** The three columns' places, in their order; null when the header doesn't have each of them once. */
function openedColumns(header: readonly CellInfo[]): number[] | null {
  try {
    const { columns } = findHeader([header.map((c) => c.text)], OPENED_HEADERS);
    return OPENED_HEADERS.map((name) => columns[name]!);
  } catch {
    return null;
  }
}

/** Null when each of the three is there once, and when none is: a tab support hasn't added them to has nothing to fix. */
function headersToFix(header: readonly CellInfo[]): HeadersToFix | null {
  const texts = header.map((c) => normaliseHeader(c.text));
  const times = (name: string): number => texts.filter((t) => t === normaliseHeader(name)).length;
  const missing = OPENED_HEADERS.filter((name) => times(name) === 0);
  const twice = OPENED_HEADERS.filter((name) => times(name) > 1);
  const isRight = missing.length + twice.length === 0;
  return isRight || missing.length === OPENED_HEADERS.length ? null : { missing, twice };
}

/** A cell that isn't one of the year's month tabs leaves every month closed. It never stops the list. */
function openedIn(row: readonly CellInfo[], [month, on, by]: readonly number[], year: number): OpenedMonth | null {
  const tab = row[month!]?.text.trim() ?? "";
  if (parseMonthTab(tab)?.year !== year) return null;
  const day = readDateCell(row[on!]);
  return { tab, on: day === "unreadable" ? null : day, by: row[by!]?.text.trim() ?? "" };
}

/** Where a year's row is, 0-based, and what its cells show: those that say which year it is, then the three. */
export interface OpenedCells {
  row: number;
  own: { col: number; text: string }[];
  opened: { col: number; text: string }[];
}

/** For writing which month is open; null when the tab has no such year, or not the three columns. */
export function openedCells(cells: readonly (readonly CellInfo[])[], year: number): OpenedCells | null {
  const rows = financeSheetRows(cells);
  const openedAt = rows && openedColumns(cells[rows.headerRow]!);
  if (!rows || !openedAt) return null;
  const { columns, headerRow } = rows;
  const row = cells.findIndex((r, i) => i > headerRow && r[columns.Year]?.text.trim() === String(year));
  if (row === -1) return null;
  const at = (col: number) => ({ col, text: cells[row]![col]?.text ?? "" });
  return { row, own: FINANCE_SHEETS_HEADERS.map((name) => at(columns[name])), opened: openedAt.map(at) };
}

/** The tab as a whole is wrong. */
function refused(message: string): FinanceSheetsRead {
  return { ok: false, problems: [{ row: null, message }] };
}

/** The sheets of the unfinished years, in the list's order: oldest first. */
export function openSheets(list: readonly FinanceSheet[]): FinanceSheet[] {
  return list.filter((s) => s.finishedOn === null);
}

/** The first year the list has, finished or not; null with no list. */
export function oldestYearOf(list: readonly FinanceSheet[] | null): number | null {
  return list?.[0]?.year ?? null;
}

/** Which sheet takes a date: its year's, unless that year is finished or has no row. */
export type SheetForDate = { kind: "open"; sheet: FinanceSheet } | { kind: "finished" } | { kind: "no sheet" };

/** For a bank line, `date` is its booking date: a card used on 30.12 and booked on 02.01 belongs to the new year. */
export function sheetForDate(list: readonly FinanceSheet[], date: CalendarDate): SheetForDate {
  const sheet = list.find((s) => s.year === date.year);
  if (!sheet) return { kind: "no sheet" };
  return sheet.finishedOn === null ? { kind: "open", sheet } : { kind: "finished" };
}

/**
 * The years whose receipts inboxes to read, newest first: this year's, listed or not, and every unfinished year's,
 * never a finished one's. The command line has no list and keeps `inboxYears` (config.ts). A year's folder may not
 * exist yet: the caller looks.
 */
export function inboxYearsOf(list: readonly FinanceSheet[], today: CalendarDate): number[] {
  const years = new Set([today.year, ...openSheets(list).map((s) => s.year)]);
  return [...years].filter((year) => !list.some((s) => s.year === year && s.finishedOn !== null)).sort((a, b) => b - a);
}
