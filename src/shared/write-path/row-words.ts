// `Row is`, the log's words for a row: `<Date> · <Vendor> · <Amount>`. And, for a Cash tab, how a line gets its words and
// how undo finds it again by them. Pure.
//
// A Cash tab has no header row, so the words come from its layout's positions, on every row. They are logged only when
// they name one line of the tab as the write leaves it. A line with none of the three, or one that shares all three with
// another line, has no `Row is`: from then on nothing in the log could tell it from another, even once the other is gone.
// Undo takes the one line that shows the words. It never goes by the row number, since a person adds and removes lines.
//
// Log rows are kept for good, so what `cashRowIs` logs for a line never changes.

import { scrubBankIds } from "../bank-ids";
import { CASH_COLUMNS } from "../cash-book/layout";
import { formatDate, fromSheetsSerial } from "../dates";
import { type CellInfo, isCellEmpty } from "../sheet-cells";

type Grid = readonly (readonly CellInfo[])[];

/** The row's words, in `Row is`'s order. */
export const ROW_WORDS = ["Date", "Vendor", "Amount"] as const;
export const WORD_SEPARATOR = " · ";

/** Where a Cash line has each word, in the same order. */
const CASH_WORDS = [CASH_COLUMNS.date, CASH_COLUMNS.vendor, CASH_COLUMNS.amount] as const;

/**
 * A Cash line's `Row is`, from the tab before the write and as the whole write leaves it. Each word is what its cell
 * showed before, or what the write puts there when it was empty. An empty one is left empty: `01.01.2027 ·  · `. Null when
 * the words don't name one line.
 */
export function cashRowIs(before: Grid, after: Grid, row: number): string | null {
  const line = after[row] ?? [];
  if (CASH_WORDS.every((col) => isCellEmpty(line[col]))) return null;
  // By index: a batch's working copy may have no row yet between two it holds.
  for (let r = 0; r < after.length; r++) {
    if (r !== row && CASH_WORDS.every((col) => alike(after[r]?.[col], line[col]))) return null;
  }
  return CASH_WORDS.map((col) => {
    const was = before[row]?.[col];
    return isCellEmpty(was) ? written(line[col], col) : was!.text;
  }).join(WORD_SEPARATOR);
}

/** Whether two cells would read the same in the log, or hold one number that a format may show in two ways. */
function alike(a: CellInfo | undefined, b: CellInfo | undefined): boolean {
  if (scrubBankIds(a?.text ?? "") === scrubBankIds(b?.text ?? "")) return true;
  return a?.numberValue != null && a.numberValue === b?.numberValue;
}

/** What a write puts in a word's cell. A date sent as its serial reads as a date. */
function written(cell: CellInfo | undefined, col: number): string {
  const { text = "", numberValue = null } = cell ?? {};
  const isSerial = col === CASH_COLUMNS.date && Number.isInteger(numberValue) && text === String(numberValue);
  return isSerial ? formatDate(fromSheetsSerial(numberValue!)) : text;
}

/** A cell as undo compares it: what it shows, and its exact form as the log keeps it. */
export interface WordNow {
  text: string;
  exact: string;
}

/**
 * The one Cash line that shows the logged words, wherever it is now. `written` holds the exact form of each word the
 * change wrote itself, which the line must hold still, or null for one to leave out; any other word must show what
 * `Row is` says.
 */
export function findCashRow(
  rows: number,
  rowIs: string,
  written: ReadonlyMap<string, string | null>,
  now: (row: number, col: number) => WordNow,
): { row: number } | "none" | "not one" {
  const words = splitRowIs(rowIs);
  if (words === null) return "not one";
  const found: number[] = [];
  for (let row = 0; row < rows; row++) {
    const shows = ROW_WORDS.every((name, i) => {
      const cell = now(row, CASH_WORDS[i]!);
      const own = written.get(name);
      if (own === null) return true;
      return own === undefined ? scrubBankIds(cell.text) === words[i] : own !== "" && cell.exact === own;
    });
    if (shows) found.push(row);
  }
  if (found.length === 0) return "none";
  return found.length === 1 ? { row: found[0]! } : "not one";
}

/** What a Cash line has where its date, vendor and amount are, in `Row is`'s order. `at` gives it for a column. */
export function cashWordsAt<T>(at: (col: number) => T): T[] {
  return CASH_WORDS.map(at);
}

/**
 * Whether the Cash line found at `row` before is there still: the row shows the words it showed then, and no other line
 * does. For a look just before a write: a line added above gives every line below it another row.
 */
export function isCashLineAt(
  rows: number,
  row: number,
  words: readonly WordNow[],
  now: (row: number, col: number) => WordNow,
): boolean {
  const shows = (r: number): boolean =>
    cashWordsAt((col) => now(r, col)).every((w, i) => w.text === words[i]?.text && w.exact === words[i]?.exact);
  for (let r = 0; r < rows; r++) if (r !== row && shows(r)) return false;
  return shows(row);
}

/** `Row is` as its three words; null when it isn't three. A vendor may hold the separator; a date or amount can't. */
export function splitRowIs(rowIs: string): string[] | null {
  const first = rowIs.indexOf(WORD_SEPARATOR);
  const last = rowIs.lastIndexOf(WORD_SEPARATOR);
  if (first < 0 || last === first) return null;
  return [
    rowIs.slice(0, first),
    rowIs.slice(first + WORD_SEPARATOR.length, last),
    rowIs.slice(last + WORD_SEPARATOR.length),
  ];
}
