// The Cash tab's reader, pure: its lines from the cells read, by the same rules as cash-balance's parseCashTab. A line
// counts when its Amount can be read; amounts are taken whole, whatever their sign. One whose Amount is there and can't be
// read is in `unreadCashLines`, never left out without a word.

import { type CalendarDate, fromSheetsSerial, tryParseDate } from "../dates";
import { tryParseMoney } from "../money";
import type { Program } from "../program";
import { type CellInfo, isCellEmpty } from "../sheet-cells";
import { receiptFileId } from "../../tools/amazon-receipts/sheet-rows";
import { CASH_COLUMNS as C, type CashLineKind, cashLineKind, isDateCell } from "./layout";

/** One line of the Cash tab. */
export interface CashLine {
  /** The sheet's row number, 1-based. */
  row: number;
  /** Null when the Date can be read neither as text nor as a Sheets serial. */
  date: CalendarDate | null;
  vendor: string;
  /** Whole cents, never below 0. */
  cents: number;
  kind: CashLineKind;
  details: string;
  /** F, the running balance, as the sheet shows it. */
  balanceShown: string;
  /** G has a chip, a link or any text. */
  hasReceipt: boolean;
  /** The Drive file G's chip or link points at. */
  receiptFileId: string | null;
}

/** A cash line whose amount is there and can't be read. Its texts are the sheet's own, so they are scrubbed to show. */
export interface UnreadAmount {
  /** The sheet's row number, 1-based. */
  row: number;
  /** Null when the Date can't be read either. */
  date: CalendarDate | null;
  vendor: string;
  /** What the Amount cell shows. */
  shows: string;
}

type Cells = readonly (readonly CellInfo[])[];
type CashProgram = Pick<Program, "cashWithdrawalCategory">;

/** A date with two digits for its year, or a time: what `isDateCell` takes for money, since it ends like cents. */
const SHOWN_AS_WHEN = /\d{1,2}([./-])\d{1,2}\1\d{2}(?!\d)|\d:\d{2}/;

/**
 * The cents of a cash amount's cell, with its sign: what it shows, else the number it holds, however the sheet shows that
 * ("12.50 €"). Null when nothing is there. A number shown as a date or a time is none: "12.5" typed where that is a day.
 */
export function readCashAmount(cell: CellInfo | undefined): number | null | "unreadable" {
  const text = (cell?.text ?? "").trim();
  const shown = tryParseMoney(text);
  if (shown !== null) return shown;
  const number = cell?.numberValue ?? null;
  const held = number === null || SHOWN_AS_WHEN.test(text) || isDateCell(cell!) ? null : tryParseMoney(number);
  return held ?? (text === "" ? null : "unreadable");
}

export function readCashBook(cells: Cells, program: CashProgram): CashLine[] {
  const lines: CashLine[] = [];
  cells.forEach((r, i) => {
    const cents = readCashAmount(r[C.amount]);
    if (cents === null || cents === "unreadable") return;
    lines.push({
      row: i + 1,
      date: dateOf(r[C.date]),
      vendor: textAt(r, C.vendor),
      cents: Math.abs(cents),
      kind: kindOf(r, program),
      details: textAt(r, C.details),
      balanceShown: textAt(r, C.balance),
      hasReceipt: !isCellEmpty(r[C.receipt]),
      receiptFileId: receiptFileId(r[C.receipt]),
    });
  });
  return lines;
}

/**
 * The withdrawals, payments and card fees that `readCashBook` leaves out. The opening line is `unreadOpeningLines`'s, and
 * any other line counts nowhere.
 */
export function unreadCashLines(cells: Cells, program: CashProgram): UnreadAmount[] {
  return unreadOf(["withdrawal", "payment", "fee"], cells, program);
}

/** By itself, since it counts only while the year before isn't open, and from a day of its own (`openingDate`). */
export function unreadOpeningLines(cells: Cells, program: CashProgram): UnreadAmount[] {
  return unreadOf(["opening"], cells, program);
}

function unreadOf(kinds: readonly CashLineKind[], cells: Cells, program: CashProgram): UnreadAmount[] {
  return cells.flatMap((r, i) =>
    readCashAmount(r[C.amount]) === "unreadable" && kinds.includes(kindOf(r, program))
      ? [{ row: i + 1, date: dateOf(r[C.date]), vendor: textAt(r, C.vendor), shows: textAt(r, C.amount) }]
      : [],
  );
}

function kindOf(row: readonly CellInfo[], program: CashProgram): CashLineKind {
  return cashLineKind(textAt(row, C.category), textAt(row, C.details), program.cashWithdrawalCategory);
}

function textAt(row: readonly CellInfo[], column: number): string {
  return (row[column]?.text ?? "").trim();
}

/** A Date cell as `DD.MM.YYYY` text, else as the Sheets serial it holds; null when neither is a date. */
export function dateOf(cell: CellInfo | undefined): CalendarDate | null {
  if (!cell) return null;
  return tryParseDate(cell.text) ?? (cell.numberValue !== null ? fromSheetsSerial(cell.numberValue) : null);
}
