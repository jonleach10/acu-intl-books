// New lines on the Cash tab, pure: where they go, their cells in the tab's own forms, and the running balance.
//
// - A line goes right after the tab's last filled row, found from the cells themselves: `readCashBook` leaves out a line whose
//   amount it can't read. So it goes into the empty row an undo left at the end.
// - The balance is a formula that rests on the line above: `=F6-C7` for a payment or a card fee, `=F6+C7` for a withdrawal.
//   The tab's first line has `=C1`. So where a line goes and what it says are worked out from one read, and whoever writes it
//   compares the line above and the empty row once more.
// - The columns are the layout's (layout.ts), for the formula too.
// - The Date is text, as the lines there have it. The Amount is a number, shown as the program's money, and never negative.

import type { sheets_v4 } from "googleapis/build/src/apis/sheets/v4";
import { type CalendarDate, formatDate } from "../dates";
import { type Money } from "../program-format";
import { type CellInfo, EMPTY_CELL, holdsNothing } from "../sheet-cells";
import { toSheetNumber } from "../sheet-number";
import { CASH_COLUMNS as C } from "./layout";
import { readCashAmount } from "./read";

type Grid = readonly (readonly CellInfo[])[];

/** A line to add. An empty text leaves its cell alone. */
export interface LineToAdd {
  kind: "withdrawal" | "payment" | "fee";
  date: CalendarDate;
  vendor: string;
  amountCents: number;
  category: string;
  details: string;
  /** What the receipt column says from the start, such as `N/A`; "" when a receipt's chip comes later, or none does. */
  receipt: string;
}

/** Where lines go on a tab, and what is written there. Rows and columns are 0-based. */
export interface PlacedLines {
  /** Each line's row, in the order given. */
  rows: number[];
  /** All the lines, in one batch: a cell each, so nothing beside them is touched. */
  requests: sheets_v4.Schema$Request[];
  /** The cells the batch fills, all empty now. */
  fills: { row: number; col: number }[];
  /** What tells that the row above is still the line the first balance rests on, and what each cell shows; none for the first. */
  above: { row: number; col: number; seen: string }[];
  /** The tab as the batch leaves it, before the sheet works anything out. */
  after: CellInfo[][];
}

export const CANT_ADD = {
  noBalance:
    "The last line of the Cash tab has no balance that can be read, so a new line can't count from it. Ask support to correct that line.",
  paymentFirst:
    "The Cash tab has no line yet, so a payment can't be its first. Ask support to add the cash it was paid from, as a withdrawal or as cash carried over.",
  noRoom: "The Cash tab has no empty row left under its last line. Ask support to add rows at its end.",
} as const;

/** The tab's last row with anything in it, 0-based, as it is once the cells `isCleared` says are empty; -1 for none. */
export function lastFilledRow(cells: Grid, isCleared: (row: number, col: number) => boolean = () => false): number {
  return cells.findLastIndex((r, row) => r.some((cell, col) => !holdsNothing(cell) && !isCleared(row, col)));
}

/**
 * Places the lines one below the other after the last filled row. `sheetId` is the tab's number, for the requests, and
 * `rowCount` how many rows it has: Google refuses a cell below them.
 */
export function placeLines(
  { sheetId, rowCount, cells }: { sheetId: number; rowCount: number; cells: Grid },
  lines: readonly LineToAdd[],
  money: Pick<Money, "format" | "sheetPattern">,
): { ok: true; placed: PlacedLines } | { ok: false; why: string } {
  const last = lastFilledRow(cells);
  if (last < 0 && lines[0] !== undefined && lines[0].kind !== "withdrawal")
    return { ok: false, why: CANT_ADD.paymentFirst };
  if (last >= 0 && !hasBalance(cells[last]![C.balance])) return { ok: false, why: CANT_ADD.noBalance };
  if (last + lines.length >= rowCount) return { ok: false, why: CANT_ADD.noRoom };

  const placed: PlacedLines = {
    rows: lines.map((_, i) => last + 1 + i),
    requests: [],
    fills: [],
    above:
      last < 0
        ? []
        : [C.date, C.vendor, C.amount, C.balance].map((col) => ({
            row: last,
            col,
            seen: cells[last]![col]?.text ?? "",
          })),
    after: cells.map((r) => [...r]),
  };
  lines.forEach((line, i) => {
    const row = placed.rows[i]!;
    const shows: CellInfo[] = Object.values(C).map(() => EMPTY_CELL);
    for (const { col, data, fields, shown } of cellsOf(line, row, money)) {
      placed.requests.push({
        updateCells: { start: { sheetId, rowIndex: row, columnIndex: col }, rows: [{ values: [data] }], fields },
      });
      placed.fills.push({ row, col });
      shows[col] = shown;
    }
    placed.after[row] = shows;
  });
  return { ok: true, placed };
}

/** `=C1` on the tab's first row, else the balance above with the line's amount added, or taken away. */
export function balanceFormula(kind: LineToAdd["kind"], row: number): string {
  const amount = `${letter(C.amount)}${row + 1}`;
  return row === 0 ? `=${amount}` : `=${letter(C.balance)}${row}${kind === "withdrawal" ? "+" : "-"}${amount}`;
}

interface NewCell {
  col: number;
  data: sheets_v4.Schema$CellData;
  fields: string;
  shown: CellInfo;
}

/** The line's cells that hold something, from the first column on. */
function cellsOf(line: LineToAdd, row: number, { format, sheetPattern }: Pick<Money, "format" | "sheetPattern">) {
  if (line.amountCents <= 0) throw new Error("A Cash line's amount is more than zero");
  const value = "userEnteredValue";
  const text = (col: number, says: string): NewCell[] =>
    says === ""
      ? []
      : [{ col, data: { [value]: { stringValue: says } }, fields: value, shown: { ...EMPTY_CELL, text: says } }];
  const number = toSheetNumber(line.amountCents);
  const formula = balanceFormula(line.kind, row);
  const amount: NewCell = {
    col: C.amount,
    data: {
      [value]: { numberValue: number },
      userEnteredFormat: { numberFormat: { type: "CURRENCY", pattern: sheetPattern } },
    },
    fields: `${value},userEnteredFormat.numberFormat`,
    shown: { ...EMPTY_CELL, text: format(line.amountCents), numberValue: number },
  };
  const balance: NewCell = {
    col: C.balance,
    data: { [value]: { formulaValue: formula } },
    fields: value,
    shown: { ...EMPTY_CELL, text: formula, formula: true },
  };
  return [
    ...text(C.date, formatDate(line.date)),
    ...text(C.vendor, line.vendor),
    amount,
    ...text(C.category, line.category),
    ...text(C.details, line.details),
    balance,
    ...text(C.receipt, line.receipt),
  ];
}

/** Whether a line below can count from it. The opening line's formula shows nothing while its amount is empty. */
function hasBalance(cell: CellInfo | undefined): boolean {
  const cents = readCashAmount(cell);
  return cents === null ? cell?.formula === true : cents !== "unreadable";
}

const letter = (col: number): string => String.fromCharCode("A".charCodeAt(0) + col);
