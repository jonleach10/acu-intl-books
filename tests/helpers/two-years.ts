// The app at the start of January with 2026's finance sheet and 2027's, one import record in the tool spreadsheet, and a bank
// file with lines of both, for the tests of the import and its preview over the year end. Synthetic data only.

import type { CsvBooking } from "../../src/sandbox/demo-data/bank-csv";
import { cell, type FakeSheets } from "../../src/sandbox/fakes/sheets";
import { parseDate } from "../../src/shared/dates";
import { commerzbank } from "../../src/tools/import-bank-statement/formats/commerzbank";
import { fingerprint, LEDGER_TAB } from "../../src/tools/import-bank-statement/ledger";
import { FINANCE, PROGRAM, TOOL } from "./app-context";
import { booking, csv, OLD, PENDING, record, type Spec, type World, world } from "./bank-import";
import { type ListRow, listSheets, placeTestCopies } from "./settings";

export const NEXT = "demo-2027";
export const NEXT_TARGET = { id: NEXT, isProduction: false, label: "test copy" };
export const DECEMBER = "(12) December 2026";
export const JANUARY = "(1) January 2027";
const BOTH: ListRow[] = [
  [2026, FINANCE],
  [2027, NEXT],
];
export const FINISHED: ListRow[] = [
  [2026, FINANCE, "03.01.2027"],
  [2027, NEXT],
];

export const XMAS = booking("28.12.2026", "EXAMPLE SHOP 12", -1250);
export const FEE_2026 = booking("31.12.2026", "EXAMPLE BANK", -250);
/** Used on 30.12 and booked on 02.01. */
export const USED_IN_DECEMBER = {
  ...booking("02.01.2027", "EXAMPLE SHOP 9", -700),
  valueDate: parseDate("30.12.2026"),
};
export const FEE_2027 = booking("04.01.2027", "EXAMPLE BANK", -250);
/** Newest first, as the bank gives them. */
export const YEAR_END = [PENDING, FEE_2027, USED_IN_DECEMBER, FEE_2026, XMAS, OLD];

export interface TwoYears extends World {
  next: FakeSheets;
}

/** Both years' sheets as they stand on 05.01.2027: December has no month tab yet, January has an empty one. */
export async function twoYears({
  list = BOTH,
  app,
}: { list?: readonly ListRow[] } & Pick<Spec, "app"> = {}): Promise<TwoYears> {
  const w = await world({ app });
  await w.fakes.clock.advance(Date.parse("2027-01-05T09:00:00.000Z") - w.fakes.now().getTime());
  const next = w.fakes.sheet(NEXT);
  const { grid, validation } = w.finance.tab("Template");
  await next.addMonth(JANUARY, [], validation);
  await next.addTab("Template", structuredClone(grid), { hidden: true, validation });
  w.finance.tabs = w.finance.tabs.filter((t) => t.title !== LEDGER_TAB);
  await w.tool.addTab(LEDGER_TAB, record());
  placeTestCopies(w.fakes.drive, PROGRAM, NEXT);
  // The file is kept in the folder of its last booking's year, which support makes by hand.
  w.fakes.drive.addPath(["2027 Demo Finances", "Demo test"]);
  await listSheets(w.fakes, TOOL, ...list);
  return { ...w, next };
}

/** The import record's lines as the importer would write them for these bookings, one of each. */
export function recorded(w: TwoYears, ...bookings: CsvBooking[]): void {
  const { booked, account } = commerzbank.parse(csv(...bookings));
  for (const row of booked) {
    const tab = row.bookingDate.year === 2026 ? DECEMBER : JANUARY;
    recordLine(w, tab, fingerprint(commerzbank.id, account, row));
  }
}

/** A line of the record for a month tab, and for none of the file's bookings unless its fingerprint is given. */
export function recordLine(w: TwoYears, tab: string, print = "a1b2"): void {
  w.tool.tab(LEDGER_TAB).grid.push([print, "", "", "", tab].map((t) => cell(t)));
}
