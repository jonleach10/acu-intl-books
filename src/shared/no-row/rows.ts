// A receipt with no row: the bank lines the admin may choose from. Pure. Pick a Row suggests open rows
// in its own window (a receipt ± 10 days, an invoice its usual window) whose vendor agrees or whose
// amount is within 20% of the total, and searches every row a person may name. Copy of a Filed Receipt offers
// the filled rows `file` would call a copy, and searches every filled row with a Drive file. The vendor rule
// and the windows are `match.ts`'s, called, never copied. Each choice is put in words for a screen: date,
// vendor, amount and month, never a row number.

import { addDays, type CalendarDate, compareDates, daysBetween, MONTH_NAMES } from "../dates";
import {
  type DateFormat,
  formatDateIn,
  formatIncomingIn,
  formatMoneyIn,
  type MoneyFormat,
  tryParseMoneyIn,
} from "../program-format";
import { parseMonthTab } from "../tabs";
import type { AliasTable } from "../../tools/import-bank-statement/aliases";
import { vendorsAgree, windowOf } from "../../tools/receipts-inbox/match";
import { type InboxSheetRow, openRows, targetRows } from "../../tools/receipts-inbox/rows";

/** What the panel knows of the receipt. Local, so it needs no ReadReceipt. */
export interface NoRowReceipt {
  vendor: string;
  amountCents: number;
  date: CalendarDate;
  kind: "receipt" | "invoice";
}

/** How the program shows money and dates: a Program has both. */
export type ShowFormat = { readonly moneyFormat: MoneyFormat; readonly dateFormat: DateFormat };

/** A bank line in words. Never a row number. */
export interface RowWords {
  date: string;
  vendor: string;
  amount: string;
  /** The month tab's month, by name. */
  month: string;
}

export interface RowChoice {
  row: InboxSheetRow;
  words: RowWords;
  vendorAgrees: boolean;
  /** The bank line's amount is the receipt's total. */
  exact: boolean;
  /** A row only a person may name: an Amazon row or money in. */
  mark: "amazon" | "money-in" | null;
}

/** Pick a Row's window for a receipt, either side of its date. */
export const PICK_ROW_DAYS = 10;
export const MAX_SUGGESTIONS = 20;
export const MAX_SEARCH = 50;

/** Pick a Row's window: a receipt ± 10 days; an invoice `windowOf`'s, 7 days before to 60 after. */
export function pickRowWindow(r: NoRowReceipt): { from: CalendarDate; to: CalendarDate } {
  return r.kind === "invoice"
    ? windowOf(r)
    : { from: addDays(r.date, -PICK_ROW_DAYS), to: addDays(r.date, PICK_ROW_DAYS) };
}

/** Open rows in Pick a Row's window whose vendor agrees or whose amount is within 20% of the total, best first. */
export function pickRowSuggestions(
  r: NoRowReceipt,
  rows: readonly InboxSheetRow[],
  aliases: AliasTable,
  f: ShowFormat,
): RowChoice[] {
  const window = pickRowWindow(r);
  return openRows(rows)
    .filter((row) => inWindow(row.date, window))
    .map((row) => choice(row, r, aliases, f))
    .filter((c) => c.vendorAgrees || withinFifth(c.row.amountCents, r.amountCents))
    .sort(byFit(r))
    .slice(0, MAX_SUGGESTIONS);
}

/** Every row a person may name (Amazon rows and money in marked) that the query finds, best first. */
export function searchRows(
  query: string,
  r: NoRowReceipt,
  rows: readonly InboxSheetRow[],
  aliases: AliasTable,
  f: ShowFormat,
): RowChoice[] {
  return search(query, r, targetRows(rows), aliases, f);
}

/** The filled rows Copy of a Filed Receipt may name: a Drive file in the Receipt cell, the same amount, `windowOf`'s window, the vendor agreeing. */
export function copyRows(
  r: NoRowReceipt,
  rows: readonly InboxSheetRow[],
  aliases: AliasTable,
  f: ShowFormat,
): RowChoice[] {
  const window = windowOf(r);
  return filledWithFile(rows)
    .filter((row) => !row.targetOnly && row.amountCents === r.amountCents && inWindow(row.date, window))
    .map((row) => choice(row, r, aliases, f))
    .filter((c) => c.vendorAgrees)
    .sort(byFit(r))
    .slice(0, MAX_SUGGESTIONS);
}

/** Every filled row whose receipt is a Drive file (never `N/A`) that the query finds, best first. */
export function searchFilledRows(
  query: string,
  r: NoRowReceipt,
  rows: readonly InboxSheetRow[],
  aliases: AliasTable,
  f: ShowFormat,
): RowChoice[] {
  return search(query, r, filledWithFile(rows), aliases, f);
}

/**
 * A bank line in the program's formats, with its tab's month by name. Money in shows with a leading "+", as the
 * sheet shows it. A date or amount that can't be read shows as the cell has it.
 */
export function rowWords(row: InboxSheetRow, f: ShowFormat): RowWords {
  const tab = parseMonthTab(row.tab);
  return {
    date: row.date ? formatDateIn(f.dateFormat, row.date) : row.dateText.trim(),
    vendor: row.vendor,
    amount: amountWords(row, f),
    month: tab ? MONTH_NAMES[tab.month - 1]! : row.tab,
  };
}

/** `amountCents` is 0 when the amount can't be read (InboxSheetRow): then the cell's text, never "€0.00". */
function amountWords(row: InboxSheetRow, f: ShowFormat): string {
  if (row.amountCents === 0) return row.amountText.trim();
  return row.targetOnly === "money-in"
    ? formatIncomingIn(f.moneyFormat, row.amountCents)
    : formatMoneyIn(f.moneyFormat, row.amountCents);
}

/** `|row − total| × 5 ≤ total`, in integer cents: within 20% either way. */
function withinFifth(rowCents: number, totalCents: number): boolean {
  return Math.abs(rowCents - totalCents) * 5 <= totalCents;
}

function inWindow(date: CalendarDate | null, window: { from: CalendarDate; to: CalendarDate }): date is CalendarDate {
  return date !== null && compareDates(date, window.from) >= 0 && compareDates(date, window.to) <= 0;
}

/** Filled rows with a good date and amount whose Receipt cell points at a Drive file. */
function filledWithFile(rows: readonly InboxSheetRow[]): (InboxSheetRow & { date: CalendarDate })[] {
  return rows.filter(
    (row): row is InboxSheetRow & { date: CalendarDate } =>
      row.hasReceipt && row.receiptFileId !== null && row.date !== null && row.amountCents > 0,
  );
}

function choice(row: InboxSheetRow, r: NoRowReceipt, aliases: AliasTable, f: ShowFormat): RowChoice {
  return {
    row,
    words: rowWords(row, f),
    vendorAgrees: vendorsAgree(r.vendor, row.vendor, aliases),
    exact: row.amountCents === r.amountCents,
    mark: row.targetOnly ?? null,
  };
}

function search(
  query: string,
  r: NoRowReceipt,
  rows: readonly InboxSheetRow[],
  aliases: AliasTable,
  f: ShowFormat,
): RowChoice[] {
  const q = query.trim();
  if (q === "") return [];
  const name = strip(q);
  const cents = tryParseMoneyIn(f.moneyFormat, q);
  const needle = q.toLowerCase();
  return rows
    .map((row) => choice(row, r, aliases, f))
    .filter(
      (c) =>
        (name !== "" && strip(c.row.vendor).includes(name)) ||
        (cents !== null && cents === c.row.amountCents) ||
        c.words.amount.toLowerCase().includes(needle) ||
        (c.row.date !== null && c.words.date.includes(needle)),
    )
    .sort(byFit(r))
    .slice(0, MAX_SEARCH);
}

/** The vendor's exact amount; then the vendor; then the amount nearest the total; then the nearest date; then tab and row. */
function byFit(r: NoRowReceipt): (a: RowChoice, b: RowChoice) => number {
  const rank = (c: RowChoice): number => (c.vendorAgrees && c.exact ? 0 : c.vendorAgrees ? 1 : 2);
  const off = (c: RowChoice): number => Math.abs(c.row.amountCents - r.amountCents);
  const days = (c: RowChoice): number =>
    c.row.date === null ? Number.MAX_SAFE_INTEGER : Math.abs(daysBetween(r.date, c.row.date));
  return (a, b) =>
    rank(a) - rank(b) ||
    off(a) - off(b) ||
    days(a) - days(b) ||
    compareTabs(a.row.tab, b.row.tab) ||
    a.row.rowIndex - b.row.rowIndex;
}

/** Month tabs in calendar order; anything else by title after them. */
function compareTabs(a: string, b: string): number {
  const x = parseMonthTab(a);
  const y = parseMonthTab(b);
  if (x && y) return x.year - y.year || x.month - y.month;
  if (x || y) return x ? -1 : 1;
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Lower case, letters and digits only, as `match.ts`'s private strip does. */
function strip(name: string): string {
  return name.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
}
