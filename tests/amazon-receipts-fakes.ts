// Builders and test data shared by the amazon-receipts run and validation tests. Synthetic data only.
// Columns are Date, Vendor, Amount, Category, Details, Receipt (0 to 5).
// The fakes moved to src/sandbox/fakes/; they are re-exported here so the old import path still works.

import type { CalendarDate } from "../src/shared/dates";
import type { DriveTarget, SpreadsheetTarget } from "../src/shared/config";
import type { CellInfo } from "../src/shared/google/sheets";
import { cell } from "../src/sandbox/fakes/sheets";
import type { DocumentItems } from "../src/tools/amazon-receipts/invoices/items";
import type { AmazonTransaction } from "../src/tools/amazon-receipts/amazon/transactions";
import type { LoadedDocument } from "../src/tools/amazon-receipts/run";
import { driveFileUrl } from "../src/tools/amazon-receipts/sheet-writes";

export { FakeAmazon, summaryDownload } from "../src/sandbox/fakes/amazon";
export { FakeDrive } from "../src/sandbox/fakes/drive";
export { FakeMerge } from "../src/sandbox/fakes/merge";
export { cell, FakeSheets, HEADER, sheetRow, type RowSpec } from "../src/sandbox/fakes/sheets";

export const JULY = "(7) July 2026";
export const AUGUST = "(8) August 2026";
export const O1 = "302-0000000-0000001";
export const O2 = "302-0000000-0000002";
export const O3 = "302-0000000-0000003";
export const D01 = "D01-0000000-0000009";
export const D01_B = "D01-0000000-0000008";
export const YEAR_FOLDER = "2026 Demo Finances";
export const JULY_FOLDER = "(7) July Receipts";

export const folderPath = (_year: number, month: number): string[] => [YEAR_FOLDER, "TEST", `(${month}) ${month === 7 ? "July" : "August"} Receipts`];

export const TEST_SHEET: SpreadsheetTarget = { id: "copy", isProduction: false, label: "test copy copy" };
export const TEST_DRIVE: DriveTarget = { testFolder: "TEST", isProduction: false, label: "test folder TEST" };

export function d(day: number, month = 7): CalendarDate {
  return { year: 2026, month, day };
}

export function filledCell(fileId: string): CellInfo {
  return cell("@", { chipUris: [driveFileUrl(fileId)] });
}

export function tx(o: { day?: number; month?: number; cents?: number; orderIds?: string[]; kind?: "charge" | "refund"; descriptor?: string } = {}): AmazonTransaction {
  const kind = o.kind ?? "charge";
  const cents = o.cents ?? 8316;
  return {
    date: d(o.day ?? 8, o.month ?? 7),
    amountCents: kind === "charge" ? -cents : cents,
    kind,
    orderIds: o.orderIds ?? [O1],
    descriptor: o.descriptor ?? "AMZN Mktp DE",
    paymentMethod: "COMMERZBANK AG •••000",
  };
}

export function inv(
  orderId: string,
  id: string,
  totalCents: number | null,
  kind: "invoice" | "credit-note" = "invoice",
  items?: DocumentItems | null,
): LoadedDocument {
  const doc: LoadedDocument = { id, orderId, kind, totalCents, localPath: `/dl/${orderId}/${kind}-${id}.pdf` };
  return items === undefined ? doc : { ...doc, items };
}

/** The summary as the order listing returns it: not downloaded yet. */
export function summaryListing(orderId: string): LoadedDocument {
  return { id: "order-summary", orderId, kind: "order-summary", totalCents: null, localPath: null };
}
