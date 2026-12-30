// Two years' finance sheets as a copy leaves them: the same tabs in the same order, so the same tab numbers, and the
// same names but for the month tabs. Synthetic data only.

import { cell, FakeSheets, headerRow } from "../../src/sandbox/fakes/sheets";
import type { CellInfo } from "../../src/shared/sheet-cells";
import { monthTabTitle } from "../../src/shared/tabs";
import { LEDGER_HEADER, LEDGER_TAB } from "../../src/tools/import-bank-statement/ledger";

export const DECEMBER = "(12) December 2026";
export const JANUARY = "(1) January 2027";

/** A bank line on a month tab: no receipt, and a Category that needs one unless another is given. */
export const bankLine = (date: string, vendor: string, amount: string, category = "Groceries"): CellInfo[] =>
  [date, vendor, amount, category, "", "", ""].map((t) => cell(t));

/** A line of the Cash tab: Date, Vendor, Amount, Category, Details, running balance, receipt. */
export const cashLine = (...texts: string[]): CellInfo[] => Array.from({ length: 7 }, (_, i) => cell(texts[i] ?? ""));

export interface YearSheet {
  month: number;
  lines?: CellInfo[][];
  cash?: CellInfo[][];
}

/** Fills a fake sheet with a year's tabs: Template, one month, Cash, the old hidden Import ledger and Reimbursements. */
export async function fillYear(sheets: FakeSheets, year: number, spec: YearSheet): Promise<FakeSheets> {
  await sheets.addTab("Template", [headerRow()], { hidden: true });
  await sheets.addMonth(monthTabTitle(year, spec.month), spec.lines ?? []);
  await sheets.addTab(
    "Cash",
    spec.cash ?? [cashLine(`02.${String(spec.month).padStart(2, "0")}.${year}`, "Demo Bank")],
  );
  await sheets.addTab(LEDGER_TAB, [LEDGER_HEADER.map((h) => cell(h)), [cell(`old record of ${year}`)]], {
    hidden: true,
  });
  await sheets.addTab("Reimbursements", [[cell(`owed in ${year}`)]]);
  return sheets;
}

/** Every tab's cells, for comparing a sheet with how it was. */
export const cellsOf = (sheets: FakeSheets): Record<string, CellInfo[][]> =>
  structuredClone(Object.fromEntries(sheets.grids));
