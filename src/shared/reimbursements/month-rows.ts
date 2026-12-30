// A month tab's rows, as the reimbursement rules read them: date, vendor, amount and category. Pure: it takes the
// tab's cells and the program. Month tabs hold positive amounts; an Amount written "plus …" is today's sign of a
// credit, kept for rows the Import ledger doesn't know (credits.ts).

import { type CalendarDate, fromSheetsSerial, tryParseDate } from "../dates";
import { moneyOf } from "../program-format";
import { type CellInfo, findHeader } from "../sheet-cells";
import type { Grid, TabProgram } from "./format";

export interface MonthRow {
  tab: string;
  /** 1-based, as the sheet shows it. */
  row: number;
  dateText: string;
  date: CalendarDate | null;
  vendor: string;
  amountText: string;
  /** Positive integer cents; null when the Amount isn't an amount in the program's format. */
  amountCents: number | null;
  category: string;
  /** The Amount is written "plus …". */
  plus: boolean;
}

const COLUMNS = ["Date", "Vendor", "Amount", "Category"] as const;
const PLUS = /^plus\b\s*/i;

/** Every row below the header, empty ones too. Throws a HeaderNotFoundError when the header isn't there. */
export function readMonthTab(title: string, cells: Grid, program: TabProgram): MonthRow[] {
  const header = findHeader(
    cells.map((r) => r.map((c) => c.text)),
    COLUMNS,
  );
  const col = header.columns;
  const money = moneyOf(program);
  const rows: MonthRow[] = [];
  for (let i = header.rowIndex + 1; i < cells.length; i++) {
    const r = cells[i]!;
    const text = (name: (typeof COLUMNS)[number]) => (r[col[name]!]?.text ?? "").trim();
    const amountText = text("Amount");
    const plus = PLUS.test(amountText);
    const cents = money.tryParse(plus ? amountText.replace(PLUS, "") : amountText);
    rows.push({
      tab: title,
      row: i + 1,
      dateText: text("Date"),
      date: readDate(r[col.Date!]),
      vendor: text("Vendor"),
      amountText,
      amountCents: cents === null ? null : Math.abs(cents),
      category: text("Category"),
      plus,
    });
  }
  return rows;
}

function readDate(cell: CellInfo | undefined): CalendarDate | null {
  if (!cell) return null;
  return tryParseDate(cell.text) ?? (cell.numberValue !== null ? fromSheetsSerial(cell.numberValue) : null);
}
