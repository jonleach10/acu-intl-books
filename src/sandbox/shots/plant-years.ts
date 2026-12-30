// What the scenes of two open years start from: the demo on 12 January 2027, with a December in its own sheet and a small
// finance sheet for 2027 beside it, both in the list. It is only here: the seed's month has one sheet. Made up.

import { CASH_TAB } from "../../shared/cash-book/layout";
import { fillTemplate, monthFolderPath, resolveDriveTarget } from "../../shared/config";
import {
  FINANCE_SHEETS_HEADERS,
  FINANCE_SHEETS_TAB,
  financeSheetRows,
  OPENED_HEADERS,
} from "../../shared/finance-sheets/list";
import type { Program } from "../../shared/program";
import { monthTabTitle } from "../../shared/tabs";
import { TEMPLATE_TAB } from "../../tools/import-bank-statement/sheet-plan";
import { V } from "../demo-data/bookings";
import { MONTH_HEADERS } from "../demo-data/sheet";
import type { FakePorts } from "../fakes/ports";
import { cell, type FakeSheets } from "../fakes/sheets";
import type { MadeReceipt } from "./plant-receipts";

const NEXT_YEARS_SHEET = "sandbox-sheet-2027";
const TODAY = new Date("2027-01-12T09:00:00.000Z");
const RECEIPT = cell("Receipt", { chipUris: ["https://drive.google.com/file/d/sandbox-new-year/view"] });
const NONE = cell("");
const NOT_NEEDED = cell("N/A");

type Line = [date: string, vendor: string, amount: string, category: string, receipt: typeof NONE];

/** One bank fee in each month is still to be marked by a run. */
const DECEMBER: readonly Line[] = [
  ["18.12.2026", "Muster Buchhandlung", "€34.90", "Office Supplies", RECEIPT],
  ["22.12.2026", "Fiktiv Stationers", "€15.60", "Office Supplies", NONE],
  ["29.12.2026", "Beispiel Bakery", "€8.40", "Groceries", RECEIPT],
  ["29.12.2026", "Musterbank Geldautomat", "€120.00", "CASH WITHDRAW", NOT_NEEDED],
  ["30.12.2026", "Musterbank", "€9.90", "Bank Fees", NONE],
];
const JANUARY: readonly Line[] = [
  ["04.01.2027", "Beispiel Bakery", "€6.80", "Groceries", RECEIPT],
  ["04.01.2027", "Musterbank", "€9.90", "Bank Fees", NONE],
  ["05.01.2027", "Musterbank Geldautomat", "€60.00", "CASH WITHDRAW", NOT_NEEDED],
  ["07.01.2027", "Beispiel Books", "€27.90", "", RECEIPT],
  ["08.01.2027", "Fiktiv Stationers", "€15.60", "Office Supplies", NONE],
];

/**
 * Cash tab lines: Date, Vendor, Amount, Category, Details, running balance, receipt. The first takes all that the demo's
 * autumn left, so that December's cash is the oldest there is: €60.00 of it is spent before New Year and €40.00 after it.
 */
const CASH_2026 = [
  ["30.09.2026", "Muster Wochenmarkt", "€76.60", "", "CASH PAYMENT", "", "Paper receipt"],
  ["29.12.2026", "Musterbank Geldautomat", "€120.00", "CASH WITHDRAW", "", "€120.00", ""],
  ["30.12.2026", "Beispiel Bakery", "€60.00", "", "CASH PAYMENT cakes", "€60.00", "Paper receipt"],
];
const CASH_2027 = [
  ["01.01.2027", "", "", "", "CASH CARRIED OVER", "€0.00", ""],
  ["02.01.2027", "Muster Wochenmarkt", "€40.00", "", "CASH PAYMENT fruit", "-€40.00", "Paper receipt"],
  ["05.01.2027", "Musterbank Geldautomat", "€60.00", "CASH WITHDRAW", "", "€20.00", ""],
];
const cashCells = (lines: readonly string[][]) => lines.map((line) => line.map((text) => cell(text)));

const HEADER = () => MONTH_HEADERS.map((h) => cell(h));
/** Date, Vendor, Amount, Category, Tag, Details, Receipt, Reference. */
const rowOf = ([date, vendor, amount, category, receipt]: Line) => [
  ...[date, vendor, amount, category, "", ""].map((t) => cell(t)),
  receipt,
  cell(""),
];

export async function plantNewYear(ports: FakePorts, financeId: string, tool: FakeSheets): Promise<void> {
  const finance = ports.sheet(financeId);
  await ports.clock.advance(TODAY.getTime() - ports.clock.now().getTime());
  await finance.addTab(monthTabTitle(2026, 12), [HEADER(), ...DECEMBER.map(rowOf)]);
  finance.tab(CASH_TAB).grid.push(...cashCells(CASH_2026));
  const { drive } = ports;
  const testFolder = drive.files.find((f) => f.id === financeId)!.folderId;
  drive.placeSpreadsheet(testFolder, NEXT_YEARS_SHEET, "Demo finance sheet 2027");
  const next = ports.sheet(NEXT_YEARS_SHEET);
  await next.addTab(monthTabTitle(2027, 1), [HEADER(), ...JANUARY.map(rowOf)]);
  await next.addTab(CASH_TAB, cashCells(CASH_2027));
  tool
    .tab(FINANCE_SHEETS_TAB)
    .grid.push(["2027", `https://docs.google.com/spreadsheets/d/${NEXT_YEARS_SHEET}/edit`, ""].map((t) => cell(t)));
}

/** Gives 2027 what an import needs and the scenes that only look at it don't: a Template, and its folder in Drive. */
export async function readyForImport(ports: FakePorts, program: Program, finance: FakeSheets): Promise<FakeSheets> {
  const next = ports.sheet(NEXT_YEARS_SHEET);
  const { grid, validation } = structuredClone(finance.tab(TEMPLATE_TAB));
  await next.addTab(TEMPLATE_TAB, grid, { hidden: true, validation });
  ports.drive.addPath([fillTemplate(program.yearFolderTemplate, 2027, 1), program.testDriveFolder!]);
  return next;
}

const LAST_YEARS_SHEET = "sandbox-sheet-2025";
type FinishedLine = [...Line, tag?: string];
/** March 2025: a line for each thing its page can say of a receipt. Any other month has three. */
const MARCH: readonly FinishedLine[] = [
  ["03.03.2025", "Fiktiv Software", "€59.94", "Software", RECEIPT],
  ["07.03.2025", "Muster Reisebus", "€238.65", "Travel", RECEIPT, "Excursion"],
  ["10.03.2025", "Muster Museum", "€96.57", "Tickets", RECEIPT, "Excursion"],
  ["11.03.2025", "Beispiel Drogerie", "€14.43", "House Items", cell("by post")],
  ["17.03.2025", "Muster Café", "€21.09", "Events", NONE],
  ["21.03.2025", "Mustermarkt", "€31.08", "Groceries", RECEIPT],
  ["31.03.2025", "Musterbank", "€4.40", "Bank Fees", NOT_NEEDED],
];

/** 2025, finished in February 2026, with its own sheet in the list. Two of its months have a line with no receipt. */
export async function plantFinishedYear(ports: FakePorts, financeId: string, tool: FakeSheets): Promise<FakeSheets> {
  const { drive } = ports;
  const testFolder = drive.files.find((f) => f.id === financeId)!.folderId;
  drive.placeSpreadsheet(testFolder, LAST_YEARS_SHEET, "Demo finance sheet 2025");
  const last = ports.sheet(LAST_YEARS_SHEET);
  for (let month = 1; month <= 12; month++) {
    const on = (day: string) => `${day}.${String(month).padStart(2, "0")}.2025`;
    const lines: readonly FinishedLine[] = [
      [on("04"), "Beispiel Bakery", "€12.21", "Groceries", RECEIPT],
      [on("18"), "Fiktiv Stationers", "€15.54", "Office Supplies", month === 6 ? NONE : RECEIPT],
      [on("28"), "Musterbank", "€4.40", "Bank Fees", NOT_NEEDED],
    ];
    const rows = (month === 3 ? MARCH : lines).map(([date, vendor, amount, category, receipt, tag = ""]) => {
      const row = rowOf([date, vendor, amount, category, receipt]);
      row[MONTH_HEADERS.indexOf("Tag")] = cell(tag);
      return row;
    });
    await last.addTab(monthTabTitle(2025, month), [HEADER(), ...rows]);
  }
  tool
    .tab(FINANCE_SHEETS_TAB)
    .grid.push(
      ["2025", `https://docs.google.com/spreadsheets/d/${LAST_YEARS_SHEET}/edit`, "20.02.2026"].map((t) => cell(t)),
    );
  return last;
}

/** The three columns that say which month of a finished year is open for changes, as support adds them once. */
export function addOpenedColumns(tool: FakeSheets): void {
  const { grid } = tool.tab(FINANCE_SHEETS_TAB);
  grid[financeSheetRows(grid)!.headerRow]!.push(...OPENED_HEADERS.map((h) => cell(h)));
}

/** One of the three typed wrong. */
export function misspellOpenedOn(tool: FakeSheets): void {
  const { grid } = tool.tab(FINANCE_SHEETS_TAB);
  const header = grid[financeSheetRows(grid)!.headerRow]!;
  header[header.findIndex((c) => c.text === OPENED_HEADERS[1])] = cell("Opend on");
}

/** March 2025's folder in Drive, as the year left it. */
export const addMarchsFolder = ({ drive }: Pick<FakePorts, "drive">, program: Program): void =>
  void drive.addPath(monthFolderPath(program, resolveDriveTarget(program, {}), 2025, 3));

/** The receipt of March 2025's one line that has none, found in a drawer much later. It can't be read. */
export const LATE_RECEIPT: MadeReceipt = {
  from: V.cafe,
  date: "16.03.2025",
  bought: [
    ["Kuchen 3x", "13,32"],
    ["Kaffee 3x", "7,77"],
  ],
  total: "21,09",
  paid: [["Kartenzahlung", "21,09"]],
  lines: [],
};

/** Every year in the list was finished by hand, so none is open. */
export function finishEveryYear(tool: FakeSheets): void {
  const { grid } = tool.tab(FINANCE_SHEETS_TAB);
  const { columns, headerRow } = financeSheetRows(grid)!;
  for (const row of grid.slice(headerRow + 1)) row[columns[FINANCE_SHEETS_HEADERS[2]]] = cell("01.03.2027");
}
