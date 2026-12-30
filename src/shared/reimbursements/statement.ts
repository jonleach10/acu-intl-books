// A debtor's statement: their open reimbursable charges and the total, as rows and as CSV, for the admin to send
// themselves. Pure. Dates and money are in the program's formats; every text goes through scrubBankIds, so a
// statement carries no bank identifier out of the sheet (ADR 0002).

import { scrubBankIds } from "../bank-ids";
import { MONTH_NAMES, compareDates } from "../dates";
import { type DateFormat, type MoneyFormat, formatDateFor, formatMoneyFor } from "../program-format";
import { parseMonthTab } from "../tabs";
import type { Line } from "./format";
import { debtorKey, spellingFor } from "./owed-by";

export interface StatementProgram {
  readonly moneyFormat: MoneyFormat;
  readonly dateFormat: DateFormat;
}

export interface StatementRow {
  date: string;
  vendor: string;
  amount: string;
  /** The charge's month, "October 2026", or its tab's title when the tab isn't a month tab. */
  month: string;
  notes: string;
}

export interface Statement {
  /** The debtor as the tab first spells them. */
  owedBy: string;
  /** Oldest first. */
  rows: StatementRow[];
  totalCents: number;
  total: string;
  /** Date, Vendor, Amount, Month, Notes, a row per charge, then the total row; CRLF line ends. */
  csv: string;
}

export const STATEMENT_COLUMNS = ["Date", "Vendor", "Amount", "Month", "Notes"] as const;

/** The open lines of the debtor `owedBy` names (by debtorKey), and their total. */
export function statementFor(owedBy: string, lines: readonly Line[], program: StatementProgram): Statement {
  const key = debtorKey(owedBy);
  const open = lines
    .filter((l) => l.state === "open" && debtorKey(l.owedBy) === key)
    .sort((a, b) => compareDates(a.date, b.date) || a.sheetRow - b.sheetRow);
  const rows = open.map((l): StatementRow => ({
    date: scrubBankIds(formatDateFor(program, l.date)),
    vendor: scrubBankIds(l.vendor),
    amount: scrubBankIds(formatMoneyFor(program, l.amountCents)),
    month: scrubBankIds(monthOf(l.tab)),
    notes: scrubBankIds(l.notes),
  }));
  const totalCents = open.reduce((s, l) => s + l.amountCents, 0);
  const total = scrubBankIds(formatMoneyFor(program, totalCents));
  const csv = [
    STATEMENT_COLUMNS,
    ...rows.map((r) => [r.date, r.vendor, r.amount, r.month, r.notes]),
    ["Total", "", total, "", ""],
  ]
    .map((cells) => `${cells.map(csvField).join(",")}\r\n`)
    .join("");
  return { owedBy: scrubBankIds(spellingFor(owedBy, lines)), rows, totalCents, total, csv };
}

function monthOf(tab: string): string {
  const m = parseMonthTab(tab);
  return m ? `${MONTH_NAMES[m.month - 1]} ${m.year}` : tab;
}

/**
 * One CSV field. A text that a spreadsheet would read as a formula (starting =, +, - or @) gets a leading
 * apostrophe; a field with a comma, a quote or a line break is quoted, its quotes doubled.
 */
function csvField(text: string): string {
  const safe = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
  return /[",\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}
