// A payment the bank gives again in other words. The import record knows a payment by its exact text, so with the text
// changed it looks new, and would go in a second time. What tells it: the record has a line of the same date and amount
// that the file no longer has. Pure.

import { addDays, type CalendarDate, compareDates, formatDate } from "../../shared/dates";
import type { BankRow } from "./bank-format";
import type { Ledger, LedgerDiff } from "./ledger";

/** From this many on the bank has changed how it words payments, not one payment: the file is refused, not noted. */
export const TOO_MANY_IN_OTHER_WORDS = 5;

export interface OtherWords {
  /** The new rows that look like lines of the record, in file order. */
  rows: BankRow[];
  /**
   * The first day the same file can have to go in: from this day on it has too few of `rows` to be refused. With `later`
   * 0 it isn't one to give anybody: a later file from this day on would silently lack a payment booked late.
   */
  from: CalendarDate;
  /** How many of `rows` that file still has. */
  still: number;
  /** How many of the other new rows that file has. */
  later: number;
  /** The other new rows, that it won't have. */
  left: BankRow[];
}

/** What a file has in other words than the record, as far as date and amount can tell; null when there is nothing. */
export function otherWordsIn(diff: LedgerDiff, ledger: Ledger): OtherWords | null {
  const rows = inOtherWords(diff, ledger);
  if (rows.length === 0) return null;
  const others = diff.toImport.map(({ row }) => row).filter((row) => !rows.includes(row));
  const from = (day: CalendarDate, of: readonly BankRow[]) => of.filter((r) => compareDates(r.bookingDate, day) >= 0);

  const last = rows.map((r) => r.bookingDate).reduce((a, b) => (compareDates(b, a) > 0 ? b : a));
  const after = addDays(last, 1);
  const left = others.filter((r) => compareDates(r.bookingDate, after) < 0);
  if (left.length > 0) {
    // The bank booked these late. A file from their day on brings them in, if that isn't too many of the others again.
    const day = left.map((r) => r.bookingDate).reduce((a, b) => (compareDates(b, a) < 0 ? b : a));
    const still = from(day, rows).length;
    if (still < TOO_MANY_IN_OTHER_WORDS) return { rows, from: day, still, later: from(day, others).length, left: [] };
  }
  return { rows, from: after, still: 0, later: others.length - left.length, left };
}

function inOtherWords({ toImport, alreadyImported }: LedgerDiff, ledger: Ledger): BankRow[] {
  const key = (date: CalendarDate, cents: number) => `${formatDate(date)}|${cents}`;
  // By day and signed amount, the record's lines that the file doesn't have.
  const lacking = new Map<string, number>();
  const count = (k: string, n: number) => void lacking.set(k, (lacking.get(k) ?? 0) + n);
  for (const { bookingDate, amountCents } of ledger.rows)
    if (bookingDate !== null && amountCents !== null) count(key(bookingDate, amountCents), 1);
  for (const { bookingDate, amountCents } of alreadyImported) count(key(bookingDate, amountCents), -1);

  const found: BankRow[] = [];
  // From the end: of rows alike, the oldest count as the ones that are in, as in `diffAgainstLedger`.
  for (const { row } of [...toImport].reverse()) {
    const k = key(row.bookingDate, row.amountCents);
    if ((lacking.get(k) ?? 0) <= 0) continue;
    count(k, -1);
    found.push(row);
  }
  return found.reverse();
}
