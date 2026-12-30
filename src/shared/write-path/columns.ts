// How the log names a cell's column, and how undo finds it again. Pure, and the only place that does either: `findColumn`
// asks `columnName`, so a write and its undo can't disagree.
//
// - A tab with a header row: the column's text there. A column without one: its letter.
// - A Cash tab has no header row, so its names come from its fixed layout (`CASH_COLUMN_NAMES`), whatever its lines hold.
//   Those names mean one column only while each column is where the layout has it, so a write to a Cash tab whose
//   cells show otherwise is refused (`checkColumns`), and undo finds no column there.
//
// Log rows are kept for good: a name given to a column here never changes.

import { CASH_COLUMN_NAMES, cashCellOutOfPlace, type CashOutOfPlace, hasCashLayout } from "../cash-book/layout";
import { PlainError } from "../plain-error";
import { type CellInfo, HeaderNotFoundError } from "../sheet-cells";
import { ColumnsRefused } from "./plan";

type Grid = readonly (readonly CellInfo[])[];

/** The name the log gives this cell's column. `row` and `col` are 0-based. */
export function columnName(tab: string, grid: Grid, row: number, col: number): string {
  return (hasCashLayout(tab) ? CASH_COLUMN_NAMES[col] : headerAbove(grid, row, col)) ?? columnLetters(col);
}

/** The column the log would name `column` for a cell of this row; null when there is none, or it can't be trusted. */
export function findColumn(tab: string, grid: Grid, row: number, column: string): number | null {
  const cash = hasCashLayout(tab);
  if (columnsMoved(tab, grid) !== null) return null;
  // A Cash tab's columns are there even when their cells are empty and Google leaves them off.
  const width = Math.max(
    cash ? CASH_COLUMN_NAMES.length : 0,
    ...grid.slice(0, Math.max(row + 1, 11)).map((r) => r.length),
  );
  for (let c = 0; c < width; c++) if (columnName(tab, grid, row, c) === column) return c;
  return null;
}

/**
 * The cell that shows a Cash tab's columns aren't where its layout has them, in words: "G7 is an amount, but column G is
 * for Receipt". Null when none does, and on every other tab. ASCII-only: undo's reason reaches the log.
 */
export function columnsMoved(tab: string, grid: Grid): string | null {
  const cell = hasCashLayout(tab) ? cashCellOutOfPlace(grid) : null;
  return cell === null ? null : inWords(cell, IS);
}

/**
 * Throws, before anything is logged, when a write to this tab can't be logged under a name that means one column:
 * - a HeaderNotFoundError when the cells already show a Cash tab's columns out of place, so a problem report says that
 *   the sheet's layout changed;
 * - a ColumnsRefused when the write itself would leave them looking so, since no later write or undo could trust them.
 *   `after` gives the tab as the write would leave it, and is asked for a Cash tab only.
 * Each has a PlainError as its cause: the sentence names a cell and never what it holds, so a screen may show it.
 */
export function checkColumns(tab: string, before: Grid, after: () => Grid): void {
  if (!hasCashLayout(tab)) return;
  const now = columnsMoved(tab, before);
  if (now !== null) {
    const why =
      `Can't write to the ${tab} tab: Its columns don't look right. ${now}. ` +
      "Ask support to look for a column that was added or removed, or to correct that cell.";
    throw new HeaderNotFoundError(why, { cause: new PlainError(why) });
  }
  const then = cashCellOutOfPlace(after());
  if (then !== null) {
    const why = `Can't write that to the ${tab} tab: ${inWords(then, WOULD_BE)}.`;
    throw new ColumnsRefused(why, { cause: new PlainError(why) });
  }
}

const IS: Record<CashOutOfPlace["what"], string> = {
  date: "is a date",
  amount: "is an amount",
  "not an amount": "isn't an amount",
  filled: "isn't empty",
};
const WOULD_BE: typeof IS = {
  date: "would be a date",
  amount: "would be an amount",
  "not an amount": "wouldn't be an amount",
  filled: "wouldn't be empty",
};

/** "G7 is an amount, but column G is for Receipt". Never what the cell holds. */
function inWords({ row, col, what }: CashOutOfPlace, words: typeof IS): string {
  const letter = columnLetters(col);
  const last = CASH_COLUMN_NAMES.length - 1;
  const place =
    col > last ? `the tab ends at column ${columnLetters(last)}` : `column ${letter} is for ${CASH_COLUMN_NAMES[col]}`;
  return `${letter}${row + 1} ${words[what]}, but ${place}`;
}

/**
 * The column's header: its cell in the first row above the written one, within the first ten, that has two or more
 * cells filled. Null without one. A batch's working copy may have no row yet between two it holds.
 */
function headerAbove(grid: Grid, row: number, col: number): string | null {
  for (let r = 0; r < Math.min(row, 10); r++) {
    const cells = grid[r] ?? [];
    if (cells.filter((c) => c.text.trim() !== "").length >= 2) return cells[col]?.text.trim() || null;
  }
  return null;
}

function columnLetters(index: number): string {
  let letters = "";
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26))
    letters = String.fromCharCode(65 + ((n - 1) % 26)) + letters;
  return letters;
}
