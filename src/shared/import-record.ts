// The import record's reader: the hidden "Import ledger" tab, one row per imported sheet row. Pure. The import writes the
// tab and owns its format (src/tools/import-bank-statement/ledger.ts); what else needs to read it reads it here.

import { type CalendarDate, fromSheetsSerial, tryParseDate } from "./dates";
import { tryParseMoney } from "./money";
import { type CellInfo, findHeader } from "./sheet-cells";

export const LEDGER_TAB = "Import ledger";
export const LEDGER_HEADER = [
  "Fingerprint",
  "Booking date",
  "Amount",
  "Vendor",
  "Tab",
  "Imported at",
  "Source",
  "Purchased",
] as const;

/** The columns a ledger must have; Purchased was added later and is not required to read one. */
const REQUIRED_HEADER = LEDGER_HEADER.slice(0, 7);

/** A purchase date and time: "HH:MM:SS", or "HH:MM" on pending rows. */
export interface PurchasedAt {
  date: CalendarDate;
  time: string;
}

export interface LedgerRow {
  fingerprint: string;
  bookingDate: CalendarDate | null;
  amountCents: number | null;
  tab: string;
  /** The vendor written to the month tab at import; "" when blank. */
  vendor: string;
  /** When the card was used, from Purchased; null when the column is missing, blank or unreadable. */
  purchased: PurchasedAt | null;
}

export interface Ledger {
  exists: boolean;
  start: CalendarDate | null;
  /** The last four characters of the account, without the ellipsis. */
  accountTail: string | null;
  rows: LedgerRow[];
}

/** Reads the ledger tab; null (no tab) gives an empty ledger. Throws if the header is missing. */
export function readLedger(cells: readonly (readonly CellInfo[])[] | null): Ledger {
  if (cells === null) return { exists: false, start: null, accountTail: null, rows: [] };

  const labelled = (label: string): CellInfo | undefined => cells.find((r) => r[0]?.text.trim() === label)?.[1];
  const account = labelled("Account")?.text.replace("…", "").trim();

  const header = findHeader(
    cells.map((r) => r.map((c) => c.text)),
    REQUIRED_HEADER,
  );
  const col = header.columns;
  const purchasedCol = (cells[header.rowIndex] ?? []).findIndex((c) => c.text.trim().toLowerCase() === "purchased");
  const rows = cells.slice(header.rowIndex + 1).flatMap((r): LedgerRow[] => {
    const fp = r[col.Fingerprint!]?.text.trim();
    if (!fp) return [];
    const amount = r[col.Amount!];
    return [
      {
        fingerprint: fp,
        bookingDate: readDate(r[col["Booking date"]!]),
        amountCents:
          amount?.numberValue != null ? Math.round(amount.numberValue * 100) : tryParseMoney(amount?.text ?? ""),
        tab: r[col.Tab!]?.text.trim() ?? "",
        vendor: r[col.Vendor!]?.text.trim() ?? "",
        purchased: purchasedCol < 0 ? null : readPurchased(r[purchasedCol]?.text ?? ""),
      },
    ];
  });
  return { exists: true, start: readDate(labelled("Imports start")), accountTail: account || null, rows };
}

/** "DD.MM.YYYY HH:MM:SS" (or HH:MM), as ledgerRowCells writes it; anything else is null. */
function readPurchased(text: string): PurchasedAt | null {
  const m = /^(\S+) (\d{2}:\d{2}(?::\d{2})?)$/.exec(text.trim());
  const date = m ? tryParseDate(m[1]!) : null;
  return date ? { date, time: m![2]! } : null;
}

function readDate(cell: CellInfo | undefined): CalendarDate | null {
  if (!cell) return null;
  return tryParseDate(cell.text) ?? (cell.numberValue !== null ? fromSheetsSerial(cell.numberValue) : null);
}
