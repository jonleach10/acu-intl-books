// The Cash tab's layout, pure: the cash book in the finance sheet. cash-balance has a reader of its own
// (src/tools/cash-balance/balance.ts), which goes by the kinds here.
//
// No header row. A Date, B Vendor, C Amount, D Category, E Details, F running balance, G receipt. A withdrawal has
// the program's cash withdrawal Category in D; a payment has Details starting CASH PAYMENT; the card fee inside a
// withdrawal's bank amount has a line of its own with Details CARD FEE; a new year's first line has Details CASH CARRIED
// OVER.

import { DATE_FORMATS, tryParseDateIn } from "../program-format";
import { type CellInfo, isCellEmpty } from "../sheet-cells";

/** The tab's name, matched exactly. */
export const CASH_TAB = "Cash";

/**
 * Whether a tab is laid out as `CASH_COLUMNS`: the Cash tab, by its own name or with its sheet's year, as the view over
 * the open finance sheets names it. Exact, unlike duplicate-scan's `isCashTab`, which finds a tab to read.
 */
export function hasCashLayout(title: string): boolean {
  return CASH_TITLE.test(title);
}

const CASH_TITLE = /^Cash(?: (\d{4}))?$/;

/** The year of the sheet a Cash tab is in, as the view names it; null for a tab named `Cash` alone. */
export function cashTabYear(title: string): number | null {
  const year = CASH_TITLE.exec(title)?.[1];
  return year === undefined ? null : Number(year);
}

/** Each column's position, 0-based. */
export const CASH_COLUMNS = {
  date: 0,
  vendor: 1,
  amount: 2,
  category: 3,
  details: 4,
  balance: 5,
  receipt: 6,
} as const;

/** Each column's name in the log. Log rows are kept for good, so a name here never changes, wherever its column goes. */
const LOG_NAMES: Record<keyof typeof CASH_COLUMNS, string> = {
  date: "Date",
  vendor: "Vendor",
  amount: "Amount",
  category: "Category",
  details: "Details",
  balance: "Balance",
  receipt: "Receipt",
};

/** The running balance's name in the log, and the receipt's. */
export const CASH_BALANCE = LOG_NAMES.balance;
export const CASH_RECEIPT = LOG_NAMES.receipt;

/** The names by position, from column A. */
export const CASH_COLUMN_NAMES: readonly string[] = Object.entries(CASH_COLUMNS)
  .sort(([, a], [, b]) => a - b)
  .map(([key]) => LOG_NAMES[key as keyof typeof CASH_COLUMNS]);

/** A cell that shows the tab's columns aren't where the layout has them. `row` and `col` are 0-based. */
export interface CashOutOfPlace {
  row: number;
  col: number;
  what: "date" | "amount" | "not an amount" | "filled";
}

/**
 * The first cell out of place, row by row; null when every cell fits. Nothing on the tab says what a column is, so an
 * added or removed one shows only in what it moved: a date in Vendor, words, a date or a chip where an amount goes, an
 * amount in Category or Receipt, a number in Category, nothing but an amount in Details, or anything past Receipt. Date
 * says nothing: a person may type one many ways. In Details, an amount with letters beside it may be a foreign one.
 */
export function cashCellOutOfPlace(cells: readonly (readonly CellInfo[])[]): CashOutOfPlace | null {
  // By index: a batch's working copy may have no row yet between two it holds.
  for (let row = 0; row < cells.length; row++) {
    for (const [col, cell] of (cells[row] ?? []).entries()) {
      const what = isCellEmpty(cell) ? null : outOfPlace(col, cell);
      if (what !== null) return { row, col, what };
    }
  }
  return null;
}

function outOfPlace(col: number, cell: CellInfo): CashOutOfPlace["what"] | null {
  switch (col) {
    case CASH_COLUMNS.date:
      return null;
    case CASH_COLUMNS.vendor:
      return isDateCell(cell) ? "date" : null;
    case CASH_COLUMNS.amount:
    case CASH_COLUMNS.balance:
      return fitsAmount(cell) ? null : "not an amount";
    case CASH_COLUMNS.category:
      // No Category is a number, and a whole one just written may show as money once the sheet formats it.
      return isAmount(cell) || cell.numberValue !== null ? "amount" : null;
    case CASH_COLUMNS.details:
      return isAmount(cell) && letters(cell.text) === 0 ? "amount" : null;
    case CASH_COLUMNS.receipt:
      return isAmount(cell) ? "amount" : null;
    default:
      return "filled";
  }
}

/** The serials of the years 2000 to 2099. */
const isDateSerial = (n: number): boolean => Number.isInteger(n) && n >= 36_526 && n < 73_051;
const isPlainNumber = (text: string): boolean => /^\d+$/.test(text.trim());
const hasCents = (text: string): boolean => /[.,]\d{2}\D*$/.test(text);
const hasCurrencySign = (text: string): boolean => /\p{Sc}/u.test(text);
const letters = (text: string): number => (text.match(/\p{L}/gu) ?? []).length;

/** A date in any program's format, or a number the sheet shows as a date. */
export function isDateCell({ text, numberValue }: CellInfo): boolean {
  if (DATE_FORMATS.some((f) => tryParseDateIn(f, text) !== null)) return true;
  const shownAsNumber = isPlainNumber(text) || hasCents(text) || hasCurrencySign(text);
  return numberValue !== null && isDateSerial(numberValue) && !shownAsNumber;
}

/** A number with at most a currency's three letters, or a bare sign. */
function isShortAmount(text: string): boolean {
  const n = letters(text);
  return n === 0 || (n <= 3 && /\d/.test(text));
}

/**
 * One amount with its cents and any words around it but no other digits: whatever `parseMoneyFormat` takes shows its
 * money so, such as `FCFA 1 234,56`. The write path has no program to ask for its own format.
 */
const hasOneAmount = (text: string): boolean => /^\D*\d+(?:\D\d{3})*[.,]\d{2}\D*$/.test(text);

/** Whether an amount's column may show this. */
function fitsAmount(cell: CellInfo): boolean {
  if (cell.chipUris.length > 0 || isDateCell(cell)) return false;
  // A formula about to be written, which the sheet will work out.
  return cell.text.startsWith("=") || isShortAmount(cell.text) || hasOneAmount(cell.text);
}

/**
 * Surely an amount and nothing else: money with its currency sign or its cents. A whole number may be a vendor or a
 * receipt's number, and more than three letters may be a note.
 */
function isAmount(cell: CellInfo): boolean {
  if (cell.links.length > 0 || cell.chipUris.length > 0 || isDateCell(cell)) return false;
  if (!/\d/.test(cell.text) || !isShortAmount(cell.text)) return false;
  return hasCurrencySign(cell.text) || hasCents(cell.text) || (cell.numberValue !== null && !isPlainNumber(cell.text));
}

/** What a payment's Details start with. */
export const CASH_PAYMENT = "CASH PAYMENT";

/** A payment line fits a cash receipt when its date is at most this many days either side of the receipt's. */
export const CASH_MATCH_DAYS = 3;

/** What a card fee's Details are, in full. */
export const CARD_FEE = "CARD FEE";

/** What the Details of a new year's opening line start with: the cash still not spent when the year before was finished. */
export const CASH_CARRIED_OVER = "CASH CARRIED OVER";

export type CashLineKind = "withdrawal" | "payment" | "fee" | "opening" | "other";

/**
 * A line's kind from its Category and Details, ignoring case and outer spaces: a fee when its Details are CARD FEE and
 * the opening line when they start with CASH CARRIED OVER, whatever its Category; else a withdrawal when its Category is
 * the program's cash withdrawal Category; else a payment when its Details start with CASH PAYMENT; else other.
 */
export function cashLineKind(category: string, details: string, withdrawalCategory: string): CashLineKind {
  const said = details.trim().toLowerCase();
  if (said === CARD_FEE.toLowerCase()) return "fee";
  if (said.startsWith(CASH_CARRIED_OVER.toLowerCase())) return "opening";
  if (category.trim().toLowerCase() === withdrawalCategory.trim().toLowerCase()) return "withdrawal";
  return said.startsWith(CASH_PAYMENT.toLowerCase()) ? "payment" : "other";
}
