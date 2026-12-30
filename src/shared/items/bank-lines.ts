// How a key points at a bank line, and finds it again in the month tab's cells. Pure. A row number moves when the sheet
// is edited, so a line is known by its tab, date, amount and place among equal lines, counted from the top.
//
// The place holds as long as lines are only added at the end, which is all the import does. A person who inserts, deletes
// or sorts a line by hand, or a fixed date or amount, moves the place of every equal line below it: its key then finds
// the line now in that place, or none.

import { type CalendarDate, formatDate, tryParseDate } from "../dates";
import { scrubBankIds } from "../bank-ids";
import type { Money } from "../program-format";
import { readDateCell } from "../settings";
import { type CellInfo, findHeader } from "../sheet-cells";
import type { RowSubject } from "./key";

type Cells = readonly (readonly CellInfo[])[];
type ReadMoney = Pick<Money, "tryParse" | "moneyIn">;

const COLUMNS = ["Date", "Vendor", "Amount"] as const;

/** Money in, as a person types it: "plus €5.00". */
const PLUS = /^plus\b\s*/i;

/** A bank line and its subject; null when its date or amount can't be read, and then it is no line's equal either. */
export interface BankLineSubject {
  /** 1-based, as the sheet shows it. */
  row: number;
  subject: RowSubject | null;
}

/**
 * Every bank line of a month tab, a row with a date or a vendor, with its subject. Throws a HeaderNotFoundError when the
 * tab's columns aren't there, so that a changed layout never reads as lines that are gone.
 */
export function bankLineSubjects(tab: string, cells: Cells, money: ReadMoney): BankLineSubject[] {
  const header = findHeader(
    cells.map((r) => r.map((c) => c.text)),
    COLUMNS,
  );
  const at = (row: readonly CellInfo[], name: (typeof COLUMNS)[number]): CellInfo | undefined =>
    row[header.columns[name]!];
  const seen = new Map<string, number>();
  const lines: BankLineSubject[] = [];
  for (const [i, row] of cells.entries()) {
    if (i <= header.rowIndex) continue;
    const dateCell = at(row, "Date");
    if (!dateCell?.text.trim() && !at(row, "Vendor")?.text.trim()) continue;
    const date = readDate(dateCell);
    const cents = centsOf(at(row, "Amount"), money);
    if (date === null || cents === null) {
      lines.push({ row: i + 1, subject: null });
      continue;
    }
    const equal = `${formatDate(date)}|${cents}`;
    const place = (seen.get(equal) ?? 0) + 1;
    seen.set(equal, place);
    lines.push({ row: i + 1, subject: { type: "row", tab, date, cents, place } });
  }
  return lines;
}

/**
 * The 1-based row of the subject's bank line in the tab, or null when the tab has no such line. `tab` is compared as a key
 * stores it, scrubbed.
 */
export function findBankLine(subject: RowSubject, tab: string, cells: Cells, money: ReadMoney): number | null {
  if (scrubBankIds(subject.tab) !== scrubBankIds(tab)) return null;
  const date = formatDate(subject.date);
  const line = bankLineSubjects(tab, cells, money).find(
    ({ subject: s }) =>
      s !== null && s.cents === subject.cents && s.place === subject.place && formatDate(s.date) === date,
  );
  return line?.row ?? null;
}

/** A date cell's date, typed `DD.MM.YYYY` or entered as a date; null when it is neither or has no four-digit year. */
export function readDate(cell: CellInfo | undefined): CalendarDate | null {
  const date = readDateCell(cell);
  return date === null || date === "unreadable" ? null : tryParseDate(formatDate(date));
}

/** An amount without its sign: month tabs hold money in and out as positive amounts, and only its look tells which. */
function centsOf(cell: CellInfo | undefined, money: ReadMoney): number | null {
  const amount = readAmount(cell, money);
  return amount === null ? null : Math.abs(amount.cents);
}

/** An Amount cell's cents as written, and whether it shows money in ("plus €5.00", "+€5.00"); null when it isn't one. */
export function readAmount(cell: CellInfo | undefined, money: ReadMoney): { cents: number; moneyIn: boolean } | null {
  const text = (cell?.text ?? "").trim();
  const cents = money.tryParse(text.replace(PLUS, "")) ?? money.moneyIn(text, cell?.numberValue ?? null);
  if (cents === null || !Number.isSafeInteger(cents)) return null;
  return { cents, moneyIn: PLUS.test(text) || text.startsWith("+") };
}
