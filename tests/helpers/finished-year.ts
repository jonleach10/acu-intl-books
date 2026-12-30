// A 2025 beside a test's open year: a finance sheet with something in it for everything the app writes, a file in its
// receipts inbox, and its row in the list of finance sheets, finished or not. Made-up data only.

import { cell, type FakeSheets } from "../../src/sandbox/fakes/sheets";
import { receiptsInboxPath, resolveDriveTarget } from "../../src/shared/config";
import { parseDate } from "../../src/shared/dates";
import { FINANCE_SHEETS_TAB, OPENED_HEADERS } from "../../src/shared/finance-sheets/list";
import type { RowSubject } from "../../src/shared/items/key";
import { type Built, PROGRAM, TOOL } from "./app-context";
import { cashLine } from "./finance-sheets";
import type { On } from "./finance-sheet-ways";
import { bank, HEADERS } from "./line-app";
import { placeTestCopies } from "./settings";

export const LAST = "demo-2025";
export const MARCH = "(3) March 2025";
export const APRIL = "(4) April 2025";
export const FINISHED_ON = "20.02.2026";

const on2025 = (tab: string, date: string, cents: number): RowSubject => ({
  type: "row",
  tab,
  date: parseDate(date),
  cents,
  place: 1,
});
/** With no Category, on row 2 of March. */
export const CAFE = on2025(MARCH, "03.03.2025", 2220);
/** With no receipt, on row 3. */
export const BAKERY = on2025(MARCH, "05.03.2025", 1443);
/** A bank fee that a run would mark, on row 4. */
export const FEE_ROW = 3;

const RECEIPT = HEADERS.indexOf("Receipt");
const without = (row: ReturnType<typeof bank>) => row.with(RECEIPT, cell(""));
const LINES = () => [
  without(bank("03.03.2025", "Example Cafe", "€22.20")),
  without(bank("05.03.2025", "Example Bakery", "€14.43", "Groceries", "Events")),
  without(bank("15.03.2025", "Demo Bank", "€4.40", "Bank Fees")),
  bank("20.03.2025", "Example Kiosk", "€8.88", "Travel"),
];

/** Adds 2025 to what the test has already: finished, or with "" still open. */
export async function add2025({ fakes }: On, finishedOn = FINISHED_ON): Promise<FakeSheets> {
  const last = fakes.sheet(LAST);
  const header = () => HEADERS.map((h) => cell(h));
  await last.addTab(MARCH, [header(), ...LINES()]);
  await last.addTab(APRIL, [header(), bank("02.04.2025", "Example Books", "€5.55", "Books")]);
  await last.addTab("Cash", [cashLine("04.03.2025", "Demo Market", "€22.22", "", "CASH PAYMENT", "", "Paper")]);
  placeTestCopies(fakes.drive, PROGRAM, LAST);
  fakes.drive.addPath(receiptsInboxPath(PROGRAM, resolveDriveTarget(PROGRAM, {}), 2025));
  fakes
    .sheet(TOOL)
    .tab(FINANCE_SHEETS_TAB)
    .grid.push(["2025", LAST, finishedOn].map((t) => cell(t)));
  return last;
}

/** Writes 2025's Finished on, as the admin's finish does. */
export function finish2025({ fakes }: Pick<Built, "fakes">, on = FINISHED_ON): void {
  const { grid } = fakes.sheet(TOOL).tab(FINANCE_SHEETS_TAB);
  grid.find((r) => r[0]?.text === "2025")![2] = cell(on);
}

const listOf = ({ fakes }: Pick<Built, "fakes">) => fakes.sheet(TOOL).tab(FINANCE_SHEETS_TAB).grid;
const rowOf2025 = (built: Pick<Built, "fakes">) => listOf(built).find((r) => r[0]?.text === "2025")!;

/** Adds the three columns at the tab's right end, as support does once. */
export const addOpenColumns = (built: Pick<Built, "fakes">): void =>
  void listOf(built)[0]!.push(...OPENED_HEADERS.map((h) => cell(h)));

/** Opens a month of 2025, or with "" closes it, straight in the tab: as another Mac does in the middle of a click. */
export function openElsewhere(built: Pick<Built, "fakes">, tab: string): void {
  const texts = tab === "" ? ["", "", ""] : [tab, "01.11.2026", "Another Admin (other@example.org)"];
  texts.forEach((text, i) => (rowOf2025(built)[3 + i] = cell(text)));
}

/** What the year's row says of the open month: its tab, since when, by whom. */
export const openIn = (built: Pick<Built, "fakes">): string[] =>
  [3, 4, 5].map((col) => rowOf2025(built)[col]?.text ?? "");

/** All that is in the sheet, and every write it ever had. */
export const allOf = (sheet: FakeSheets) =>
  structuredClone([sheet.tabs.map((t) => [t.title, t.grid]), sheet.writes, sheet.batches]);
