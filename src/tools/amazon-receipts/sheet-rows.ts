// Pure: turns month tabs into the rows the matcher sees, picks which of them this run covers, works
// out how far back to collect Amazon transactions, and holds the guard against live production writes.

import { type DriveTarget, RUN_WHERE_ITS_OWN, type SpreadsheetTarget } from "../../shared/config";
import {
  addDays,
  type CalendarDate,
  compareDates,
  daysInMonth,
  fromSheetsSerial,
  tryParseDate,
} from "../../shared/dates";
import { type CellInfo, findHeader, isCellEmpty } from "../../shared/sheet-cells";
import { tryParseMoney } from "../../shared/money";
import { parseMonthTab } from "../../shared/tabs";
import { hasBadDate, type SheetRow } from "./match";

const COLUMNS = ["Date", "Vendor", "Amount", "Category", "Details", "Receipt"] as const;
const ORDER_REFERENCE = /^(?:\d{3}|D01)-\d{7}-\d{7}$/;

/** A sheet row plus the texts the report shows when the date or amount is the problem. */
export interface AmazonSheetRow extends SheetRow {
  dateText: string;
  amountText: string;
  /** The Drive file the Receipt cell points to (receiptFileId), for the validation run. */
  receiptFileId: string | null;
}

export interface Scope {
  tab: string | null;
  since: CalendarDate | null;
}

export interface LiveTargets {
  sheet: SpreadsheetTarget;
  drive: DriveTarget;
  production: boolean;
  /** The real month folders with a sheet that is not production. */
  realFolders?: boolean;
}

/**
 * The Amazon rows of one month tab. A row whose amount cannot be read goes to `badAmounts` (with
 * amountCents 0) instead of `rows`, as does a zero or negative one: naming needs a positive amount.
 */
export function readAmazonRows(
  title: string,
  cells: readonly (readonly CellInfo[])[],
  vendorName: string,
): { rows: AmazonSheetRow[]; badAmounts: AmazonSheetRow[] } {
  const parsed = parseMonthTab(title);
  if (!parsed) throw new Error(`Not a month tab: "${title}"`);

  const texts = cells.map((r) => r.map((c) => c.text));
  const header = hasReferenceColumn(texts) ? findHeader(texts, [...COLUMNS, "Reference"]) : findHeader(texts, COLUMNS);
  const col = header.columns;

  const rows: AmazonSheetRow[] = [];
  const badAmounts: AmazonSheetRow[] = [];
  for (let rowIndex = header.rowIndex + 1; rowIndex < cells.length; rowIndex++) {
    const r = cells[rowIndex]!;
    if (r[col.Vendor!]?.text.trim() !== vendorName) continue;

    const dateCell = r[col.Date!];
    const amountText = r[col.Amount!]?.text ?? "";
    const cents = tryParseMoney(amountText);
    const row: AmazonSheetRow = {
      tab: title,
      rowIndex,
      tabYear: parsed.year,
      tabMonth: parsed.month,
      date: dateCell ? (tryParseDate(dateCell.text) ?? (dateCell.numberValue !== null ? fromSheetsSerial(dateCell.numberValue) : null)) : null,
      amountCents: cents !== null && cents > 0 ? cents : 0,
      category: r[col.Category!]?.text ?? "",
      hasReceipt: !isCellEmpty(r[col.Receipt!]),
      orderId: col.Reference === undefined ? null : referenceOrder(r[col.Reference]),
      dateText: dateCell?.text ?? "",
      amountText,
      receiptFileId: receiptFileId(r[col.Receipt!]),
    };
    (row.amountCents === 0 ? badAmounts : rows).push(row);
  }
  return { rows, badAmounts };
}

/** The Amazon order ID a Reference cell shows, or null: it can also hold a bank reference, or nothing. */
export function referenceOrder(cell: CellInfo | undefined): string | null {
  const reference = cell?.text.trim() ?? "";
  return ORDER_REFERENCE.test(reference) ? reference : null;
}

/** The Drive file id a Receipt cell points to: its chip first, else a link (`/d/<id>` or `?id=<id>`). */
export function receiptFileId(cell: CellInfo | undefined): string | null {
  for (const uri of [...(cell?.chipUris ?? []), ...(cell?.links ?? [])]) {
    if (!/^https:\/\/(drive|docs)\.google\.com\//.test(uri)) continue;
    const id = /\/d\/([\w-]+)/.exec(uri)?.[1] ?? /[?&]id=([\w-]+)/.exec(uri)?.[1];
    if (id) return id;
  }
  return null;
}

function hasReferenceColumn(texts: readonly (readonly string[])[]): boolean {
  return texts.slice(0, 10).some((r) => r.some((t) => t.trim().toLowerCase() === "reference"));
}

/** Whether the scope's tab and first date cover the row. A bad-date row counts when its tab's month ends on or after that date. */
export function inScope(row: SheetRow, scope: Scope): boolean {
  if (scope.tab !== null && row.tab !== scope.tab) return false;
  if (scope.since === null) return true;
  const day = hasBadDate(row) ? { year: row.tabYear, month: row.tabMonth, day: daysInMonth(row.tabYear, row.tabMonth) } : row.date!;
  return compareDates(day, scope.since) >= 0;
}

/** In scope, no receipt yet, and a date that fits the tab. */
export function pendingRows<T extends SheetRow>(rows: readonly T[], scope: Scope): T[] {
  return rows.filter((r) => inScope(r, scope) && !r.hasReceipt && !hasBadDate(r));
}

/** Where to start collecting: before the oldest pending date, with room for the match window. Null when nothing is pending. */
export function collectionStart(pending: readonly SheetRow[], windowDays: number): CalendarDate | null {
  let oldest: CalendarDate | null = null;
  for (const row of pending) {
    if (row.date !== null && (oldest === null || compareDates(row.date, oldest) < 0)) oldest = row.date;
  }
  return oldest === null ? null : addDays(oldest, -Math.max(7, 2 * windowDays));
}

/**
 * The rows to match: every tab, filled or empty, with a good date from `start + windowDays`, plus the
 * in-scope bad-date rows. Older rows are left out because their candidate charges may lie before `start`.
 */
export function matchSet<T extends SheetRow>(rows: readonly T[], scope: Scope, start: CalendarDate, windowDays: number): T[] {
  const from = addDays(start, windowDays);
  return rows.filter((r) => (hasBadDate(r) ? inScope(r, scope) : compareDates(r.date!, from) >= 0));
}

/**
 * Throws when a live run would write to production without --production. A dry run only reads.
 * `realFolders` lets a sheet other than production use the real month folders (a rebuilt sheet).
 */
export function checkLiveTargets(targets: LiveTargets, dryRun: boolean): void {
  if (targets.realFolders && targets.sheet.isProduction) {
    throw new Error(
      targets.sheet.otherSheet
        ? `The real month folders are for a sheet other than production. ${RUN_WHERE_ITS_OWN}`
        : "The real month folders are for a sheet other than production; for production pass --production.",
    );
  }
  if (dryRun || targets.production) return;
  const drive = targets.realFolders ? [] : [targets.drive];
  const production = [targets.sheet, ...drive].filter((t) => t.isProduction).map((t) => t.label);
  if (production.length === 0) return;
  throw new Error(
    `Refusing to write to PRODUCTION without --production (target: ${production.join(", ")}). ` +
      (targets.sheet.otherSheet
        ? RUN_WHERE_ITS_OWN
        : "Add testSpreadsheetId/testDriveFolder to config.json or pass --production."),
  );
}
