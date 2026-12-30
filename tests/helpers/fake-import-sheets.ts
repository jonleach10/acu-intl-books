// The bank import tests' sheet helpers. The fake sheet moved to src/sandbox/fakes/sheets.ts, where it is
// the one fake sheet every tool uses; it is re-exported here so the old import path still works.

import { EMPTY_CELL, type CellInfo } from "../../src/shared/google/sheets";
import { cell } from "../../src/sandbox/fakes/sheets";

export { cell, FakeSheets, headerRow, MONTH_HEADERS, RANGE_ALL, type FakeTab } from "../../src/sandbox/fakes/sheets";

/** An existing sheet row: Date and Amount as the sheet stores them. */
export function sheetRow(date: string, vendor: string, euros: number, category = "", details = "", reference = ""): CellInfo[] {
  const [d, m, y] = date.split(".").map(Number);
  const serial = Date.UTC(y!, m! - 1, d!) / 86_400_000 + 25_569;
  return [cell(date, serial), cell(vendor), cell(`€${euros.toFixed(2)}`, euros), cell(category), cell(details), EMPTY_CELL, cell(reference)];
}
