// Pure: reads the non-Amazon rows of a month tab for the receipts inbox. Every row with a Vendor other
// than the Amazon vendor is returned, with or without a receipt and with a good date or not, so the
// report can list what still lacks one; openRows picks the ones the matcher may use. With forTargets,
// Amazon rows and money in ("+€30.00", read from the cell's number) come too, marked targetOnly:
// a person may name them for a scan, but nothing is matched to them by amount.

import { type CalendarDate, fromSheetsSerial, tryParseDate } from "../../shared/dates";
import { type CellInfo, findHeader, isCellEmpty } from "../../shared/sheet-cells";
import { moneyInCents, tryParseMoney } from "../../shared/money";
import { isOldMark } from "../../shared/no-receipt";
import { parseMonthTab } from "../../shared/tabs";
import { receiptFileId } from "../amazon-receipts/sheet-rows";
import type { InboxRow } from "./match";

const COLUMNS = ["Date", "Vendor", "Amount", "Category", "Details", "Receipt"] as const;

export interface InboxSheetRow {
  tab: string;
  rowIndex: number; // 0-based
  date: CalendarDate | null;
  dateText: string;
  /** Absolute value; 0 when the amount cannot be read. */
  amountCents: number;
  amountText: string;
  vendor: string; // trimmed
  category: string; // trimmed
  hasReceipt: boolean;
  /**
   * Its Receipt has an N/A that a run wrote, for a Category the line no longer has. `hasReceipt` is true all the same:
   * no tool fills such a line, and only the admin's own filing in the app may (by-hand.ts).
   */
  oldMark?: true;
  /** The Drive file the Receipt cell points to, when it points to one. */
  receiptFileId: string | null;
  /** 0-based column of Receipt in this tab. */
  receiptCol: number;
  /** Read only with forTargets: an Amazon row or money in, which only a person may name. */
  targetOnly?: "amazon" | "money-in";
}

/** Every row of the tab with a Vendor other than `amazonVendor`; with forTargets, Amazon rows and money in too. */
export function readInboxRows(
  title: string,
  cells: readonly (readonly CellInfo[])[],
  amazonVendor: string,
  opts: { forTargets?: boolean } = {},
): InboxSheetRow[] {
  if (!parseMonthTab(title)) throw new Error(`Not a month tab: "${title}"`);
  const header = findHeader(
    cells.map((r) => r.map((c) => c.text)),
    COLUMNS,
  );
  const col = header.columns as Record<(typeof COLUMNS)[number], number>;

  const rows: InboxSheetRow[] = [];
  for (let rowIndex = header.rowIndex + 1; rowIndex < cells.length; rowIndex++) {
    const r = cells[rowIndex]!;
    const vendor = r[col.Vendor]?.text.trim() ?? "";
    if (vendor === "" || (vendor === amazonVendor && !opts.forTargets)) continue;

    const dateCell = r[col.Date];
    const amountText = r[col.Amount]?.text ?? "";
    const parsed = tryParseMoney(amountText);
    const moneyIn =
      opts.forTargets && parsed === null ? moneyInCents(amountText, r[col.Amount]?.numberValue ?? null) : null;
    const cents = parsed ?? moneyIn;
    const targetOnly = !opts.forTargets
      ? undefined
      : vendor === amazonVendor
        ? "amazon"
        : moneyIn !== null
          ? "money-in"
          : undefined;
    rows.push({
      tab: title,
      rowIndex,
      date: dateCell
        ? (tryParseDate(dateCell.text) ??
          (dateCell.numberValue !== null ? fromSheetsSerial(dateCell.numberValue) : null))
        : null,
      dateText: dateCell?.text ?? "",
      amountCents: cents === null ? 0 : Math.abs(cents),
      amountText,
      vendor,
      category: r[col.Category]?.text.trim() ?? "",
      hasReceipt: !isCellEmpty(r[col.Receipt]),
      receiptFileId: receiptFileId(r[col.Receipt]),
      receiptCol: col.Receipt,
      ...(targetOnly ? { targetOnly } : {}),
      ...(isOldMark(r[col.Receipt], r[col.Category], r[col.Details]) ? { oldMark: true } : {}),
    });
  }
  return rows;
}

/** The rows a receipt may be matched to: no receipt yet, a good date and a positive amount, none targetOnly. */
export function openRows(rows: readonly InboxSheetRow[]): (InboxRow & InboxSheetRow)[] {
  return targetRows(rows).filter((r) => !r.targetOnly);
}

/** The rows a person may name for a scan: the open rows and the targetOnly rows with no receipt yet. */
export function targetRows(rows: readonly InboxSheetRow[]): (InboxRow & InboxSheetRow)[] {
  return rows.filter((r): r is InboxRow & InboxSheetRow => !r.hasReceipt && r.date !== null && r.amountCents > 0);
}
