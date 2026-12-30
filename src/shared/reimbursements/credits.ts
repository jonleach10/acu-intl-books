// Which month rows are credits (money in), told by the bank's sign. Pure. The month tabs hold positive amounts,
// but the Import ledger keeps each imported row's signed amount. A month row and its ledger rows meet on tab,
// booking date, amount (the ledger's made positive) and vendor.
//
// A row whose ledger rows are all positive is a credit; all negative, a debit. A row whose ledger rows disagree is
// neither ("split"), and is counted. A row with no ledger row (typed before imports started) falls back to today's
// rule: the PAYMENT category, or an Amount written "plus …". Credits found that way are counted, so a report can
// say how many credits were told without the bank's sign.

import { scrubBankIds } from "../bank-ids";
import { type CalendarDate, formatDate } from "../dates";
import type { MonthRow } from "./month-rows";

/** An Import ledger row, as far as the join needs it. The ledger's own reader gives these fields. */
export interface LedgerEntry {
  tab: string;
  bookingDate: CalendarDate | null;
  /** Signed: negative for a debit. */
  amountCents: number | null;
  vendor: string;
}

export type Sign = "credit" | "debit" | "split";

/** What a month row and its ledger rows meet on. The amount is positive. */
export type JoinedRow = Pick<MonthRow, "tab" | "date" | "amountCents" | "vendor">;

export interface ToldRow {
  row: MonthRow;
  sign: Sign;
  /** Told from the ledger's signed amount; false when the row had no ledger row and today's rule told it. */
  bySign: boolean;
}

export interface Credits {
  /** Every row given, in the order given. */
  rows: ToldRow[];
  /** Credits told by today's rule, with no ledger row. */
  creditsWithoutSign: number;
  /** Rows whose ledger rows disagree on the sign. */
  splitRows: number;
}

const CREDIT_CATEGORY = "payment";

/** What the ledger alone says of a month row: null when it has no line for it. */
export function ledgerSigns(ledger: readonly LedgerEntry[]): (row: JoinedRow) => Sign | null {
  const signs = new Map<string, Set<boolean>>();
  for (const l of ledger) {
    if (l.bookingDate === null || l.amountCents === null || l.vendor.trim() === "") continue;
    const key = joinKey(l.tab, l.bookingDate, Math.abs(l.amountCents), l.vendor);
    const set = signs.get(key) ?? new Set<boolean>();
    set.add(l.amountCents > 0);
    signs.set(key, set);
  }
  return (row) => {
    if (row.date === null || row.amountCents === null) return null;
    const found = signs.get(joinKey(row.tab, row.date, row.amountCents, row.vendor));
    if (found === undefined) return null;
    return found.size > 1 ? "split" : found.has(true) ? "credit" : "debit";
  };
}

export function tellCredits(rows: readonly MonthRow[], ledger: readonly LedgerEntry[]): Credits {
  const signOf = ledgerSigns(ledger);
  const told = rows.map((row): ToldRow => {
    const sign = signOf(row);
    if (sign !== null) return { row, sign, bySign: true };
    const credit = row.plus || row.category.trim().toLowerCase() === CREDIT_CATEGORY;
    return { row, sign: credit ? "credit" : "debit", bySign: false };
  });
  return {
    rows: told,
    creditsWithoutSign: told.filter((t) => t.sign === "credit" && !t.bySign).length,
    splitRows: told.filter((t) => t.sign === "split").length,
  };
}

/** The tool spreadsheet's record holds each vendor without its bank identifiers, and the month tab with them. */
function joinKey(tab: string, date: CalendarDate, cents: number, vendor: string): string {
  return [tab.trim(), formatDate(date), cents, scrubBankIds(vendor).trim().toLowerCase()].join("\u0000");
}
