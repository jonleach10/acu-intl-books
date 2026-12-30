// The starting sheet, with the tabs and columns of docs/architecture.md: month tabs named
// "(N) Month YYYY" under their header row, a hidden Template the import copies for a new month, the
// hidden Import ledger as the import makes it but with no rows yet, and the Cash tab. Pure.
//
// The import's own module for the ledger reaches the Sheets wrapper, so the ledger's labels and header are
// written out here; a test checks them against the real ones.

import { type CalendarDate, formatDate, toSheetsSerial } from "../../shared/dates";
import type { ColumnValidation } from "../../shared/google/sheets";
import { formatMoney } from "../../shared/money";
import { EMPTY_CELL, type CellInfo } from "../../shared/sheet-cells";
import { monthTabTitle } from "../../shared/tabs";
import type { DemoTab, StartingSheet } from "./types";

/**
 * A month tab's columns, in order (docs/architecture.md), with Tag after Category:
 * the import needs Tag on the Template, and every month tab has it.
 */
export const MONTH_HEADERS = ["Date", "Vendor", "Amount", "Category", "Tag", "Details", "Receipt", "Reference"];
export const TEMPLATE_TAB = "Template";
export const LEDGER_TAB = "Import ledger";
/** The ledger's header row, as the import writes it (ledger.ts LEDGER_HEADER). */
export const LEDGER_HEADER = [
  "Fingerprint",
  "Booking date",
  "Amount",
  "Vendor",
  "Tab",
  "Imported at",
  "Source",
  "Purchased",
];
export const CASH_TAB = "Cash";

/** One row of the cash book. */
export interface CashLine {
  date: CalendarDate;
  vendor: string;
  /** Positive: a withdrawal adds it, a payment takes it away. */
  amountCents: number;
  kind: "withdrawal" | "payment";
  /** For a payment, after "CASH PAYMENT". */
  details: string;
  /** What column G shows; "" for none. */
  receipt: string;
}

export interface SheetSpec {
  year: number;
  /** Month tabs that exist before the import; the import makes the others from Template. */
  existingMonths: number[];
  categories: string[];
  importStart: CalendarDate;
  /** The full IBAN; the ledger shows only its last four characters. */
  account: string;
  cash: CashLine[];
}

export function startingSheet(spec: SheetSpec): StartingSheet {
  const dropdown: ColumnValidation = { options: [...spec.categories], ranges: [{ startRow: 1, endRow: 1000 }] };
  const none: ColumnValidation = { options: [], ranges: [] };
  const header = (): CellInfo[] => MONTH_HEADERS.map((h) => text(h));
  const tabs: DemoTab[] = [
    ...spec.existingMonths.map((month) => ({
      title: monthTabTitle(spec.year, month),
      hidden: false,
      grid: [header()],
      validation: dropdown,
    })),
    { title: TEMPLATE_TAB, hidden: true, grid: [header()], validation: dropdown },
    {
      title: LEDGER_TAB,
      hidden: true,
      grid: [
        [text("Imports start"), text(formatDate(spec.importStart))],
        [text("Account"), text(`…${spec.account.slice(-4)}`)],
        [],
        LEDGER_HEADER.map((h) => text(h)),
      ],
      validation: none,
    },
    { title: CASH_TAB, hidden: false, grid: cashGrid(spec.cash), validation: none },
  ];
  return { tabs };
}

/** No header row. A Date, B Vendor, C Amount, D Category, E Details, F running balance, G receipt. */
function cashGrid(lines: readonly CashLine[]): CellInfo[][] {
  let balance = 0;
  return lines.map((line) => {
    balance += line.kind === "withdrawal" ? line.amountCents : -line.amountCents;
    return [
      { ...EMPTY_CELL, text: formatDate(line.date), numberValue: toSheetsSerial(line.date) },
      text(line.vendor),
      amountCell(line.amountCents),
      text(line.kind === "withdrawal" ? "CASH WITHDRAW" : ""),
      text(line.kind === "payment" ? `CASH PAYMENT ${line.details}` : line.details),
      amountCell(balance),
      text(line.receipt),
    ];
  });
}

function text(s: string): CellInfo {
  return { ...EMPTY_CELL, text: s };
}

/** An amount as the sheet has it: its text, and the number under it. */
export function amountCell(cents: number): CellInfo {
  return { ...EMPTY_CELL, text: formatMoney(cents), numberValue: cents / 100 };
}
