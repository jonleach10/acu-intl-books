import { describe, expect, it } from "vitest";
import { toSheetsSerial, type CalendarDate } from "../src/shared/dates";
import { EMPTY_CELL, type CellInfo } from "../src/shared/google/sheets";
import type { DriveTarget, SpreadsheetTarget } from "../src/shared/config";
import { monthTabTitle } from "../src/shared/tabs";
import {
  checkLiveTargets,
  collectionStart,
  inScope,
  matchSet,
  pendingRows,
  readAmazonRows,
  receiptFileId,
  type AmazonSheetRow,
} from "../src/tools/amazon-receipts/sheet-rows";

// Synthetic data only.
const JULY = "(7) July 2026";
const HEADER = ["Date", "Vendor", "Amount", "Category", "Details", "Receipt"];

function cell(text: string, extra: Partial<CellInfo> = {}): CellInfo {
  return { ...EMPTY_CELL, text, ...extra };
}

function gridRow(o: { date?: CellInfo; vendor?: string; amount?: string; category?: string; receipt?: CellInfo; reference?: string } = {}): CellInfo[] {
  const row = [o.date ?? cell("08.07.2026"), cell(o.vendor ?? "Amazon"), cell(o.amount ?? "€83.16"), cell(o.category ?? ""), cell(""), o.receipt ?? EMPTY_CELL];
  return o.reference === undefined ? row : [...row, cell(o.reference)];
}

function grid(rows: CellInfo[][], withReference = false): CellInfo[][] {
  return [[...HEADER, ...(withReference ? ["Reference"] : [])].map((n) => cell(n)), ...rows];
}

function date(day: number, month = 7, year = 2026): CalendarDate {
  return { year, month, day };
}

function row(o: Partial<AmazonSheetRow> & { day?: number; month?: number } = {}): AmazonSheetRow {
  const month = o.month ?? 7;
  return {
    tab: o.tab ?? monthTabTitle(2026, month),
    rowIndex: o.rowIndex ?? 1,
    tabYear: 2026,
    tabMonth: o.tabMonth ?? month,
    date: o.date === undefined ? date(o.day ?? 8, month) : o.date,
    amountCents: o.amountCents ?? 8316,
    category: "",
    hasReceipt: o.hasReceipt ?? false,
    orderId: null,
    dateText: o.dateText ?? "",
    amountText: o.amountText ?? "",
    receiptFileId: null,
  };
}

describe("readAmazonRows", () => {
  it("keeps only rows whose trimmed Vendor is the vendor, with 0-based indexes and the tab's year and month", () => {
    const cells = grid([gridRow(), gridRow({ vendor: "  Amazon " }), gridRow({ vendor: "Frischmuster" }), gridRow({ vendor: "Amazon Prime" })]);
    const { rows } = readAmazonRows(JULY, cells, "Amazon");
    expect(rows.map((r) => r.rowIndex)).toEqual([1, 2]);
    expect(rows[0]).toMatchObject({ tab: JULY, tabYear: 2026, tabMonth: 7, amountCents: 8316, date: date(8) });
  });

  it("reads the date from text or from a serial number, and a blank date gives null", () => {
    const serial = toSheetsSerial(date(9));
    const cells = grid([
      gridRow({ date: cell("08.07.2026") }),
      gridRow({ date: cell("Jul 9", { numberValue: serial }) }),
      gridRow({ date: cell("") }),
      gridRow({ date: cell("tomorrow") }),
    ]);
    const { rows } = readAmazonRows(JULY, cells, "Amazon");
    expect(rows.map((r) => r.date)).toEqual([date(8), date(9), null, null]);
    expect(rows[3]!.dateText).toBe("tomorrow");
  });

  it("sets hasReceipt for a chip, a link or text, and not for an empty cell", () => {
    const cells = grid([
      gridRow({ receipt: cell("@", { chipUris: ["https://drive.google.com/file/d/x/view"] }) }),
      gridRow({ receipt: cell("", { links: ["https://example.com"] }) }),
      gridRow({ receipt: cell("receipt.pdf") }),
      gridRow(),
    ]);
    expect(readAmazonRows(JULY, cells, "Amazon").rows.map((r) => r.hasReceipt)).toEqual([true, true, true, false]);
  });

  it("puts an amount it cannot parse in badAmounts, not rows", () => {
    const cells = grid([gridRow({ amount: "about 20" }), gridRow({ amount: "€5.00" })]);
    const { rows, badAmounts } = readAmazonRows(JULY, cells, "Amazon");
    expect(rows.map((r) => r.amountCents)).toEqual([500]);
    expect(badAmounts).toHaveLength(1);
    expect(badAmounts[0]).toMatchObject({ rowIndex: 1, amountText: "about 20", amountCents: 0 });
  });

  it("fills orderId from a Reference column when the value looks like an order ID, else null", () => {
    const withColumn = readAmazonRows(JULY, grid([gridRow({ reference: " 302-0000000-0000001 " }), gridRow({ reference: "see mail" }), gridRow({ reference: "D01-0000000-0000002" })], true), "Amazon");
    expect(withColumn.rows.map((r) => r.orderId)).toEqual(["302-0000000-0000001", null, "D01-0000000-0000002"]);

    const without = readAmazonRows(JULY, grid([gridRow()]), "Amazon");
    expect(without.rows[0]!.orderId).toBeNull();
  });
});

describe("scope", () => {
  const rows = [
    row({ tab: JULY, month: 7, day: 1, rowIndex: 1 }),
    row({ tab: JULY, month: 7, day: 20, rowIndex: 2 }),
    row({ tab: JULY, month: 7, date: null, rowIndex: 3 }),
    row({ tab: "(6) June 2026", month: 6, day: 25, rowIndex: 1 }),
    row({ tab: "(6) June 2026", month: 6, date: null, rowIndex: 2 }),
  ];
  const at = (scope: Parameters<typeof inScope>[1]) => rows.filter((r) => inScope(r, scope)).map((r) => `${r.tab}:${r.rowIndex}`);

  it("limits to --tab", () => {
    expect(at({ tab: JULY, since: null })).toEqual([`${JULY}:1`, `${JULY}:2`, `${JULY}:3`]);
  });

  it("drops rows before --since but keeps bad-date rows of a tab that ends on or after it", () => {
    expect(at({ tab: null, since: date(10) })).toEqual([`${JULY}:2`, `${JULY}:3`]);
    // June ends on 30.06, so its bad-date row stays; its good row of 25.06 is dropped.
    expect(at({ tab: null, since: date(30, 6) })).toEqual([`${JULY}:1`, `${JULY}:2`, `${JULY}:3`, "(6) June 2026:2"]);
    expect(at({ tab: null, since: date(1, 7) })).toEqual([`${JULY}:1`, `${JULY}:2`, `${JULY}:3`]);
  });

  it("takes everything without --tab and --since", () => {
    expect(at({ tab: null, since: null })).toHaveLength(5);
  });

  it("lists pending rows: in scope, no receipt, good date", () => {
    const list = [row({ day: 3 }), row({ day: 4, hasReceipt: true }), row({ date: null })];
    expect(pendingRows(list, { tab: null, since: null })).toEqual([list[0]]);
  });
});

describe("collectionStart and matchSet", () => {
  it("starts 7 days before the oldest pending date, or 2 x window days when that is more", () => {
    expect(collectionStart([row({ day: 20 }), row({ day: 14 })], 3)).toEqual(date(7));
    expect(collectionStart([row({ day: 20 })], 5)).toEqual(date(10));
  });

  it("is null when nothing is pending", () => {
    expect(collectionStart([], 3)).toBeNull();
  });

  it("drops good rows dated before start + window days and keeps in-scope bad-date rows", () => {
    const old = row({ day: 8, rowIndex: 1 }); // before start + 3
    const edge = row({ day: 10, rowIndex: 2 }); // exactly start + 3
    const later = row({ day: 25, rowIndex: 3, hasReceipt: true });
    const bad = row({ date: null, rowIndex: 4 });
    const otherTab = row({ month: 6, date: null, rowIndex: 5 });
    const set = matchSet([old, edge, later, bad, otherTab], { tab: JULY, since: null }, date(7), 3);
    expect(set).toEqual([edge, later, bad]);
  });
});

describe("checkLiveTargets", () => {
  const test = { sheet: { id: "t", isProduction: false, label: "test copy t" } satisfies SpreadsheetTarget, drive: { testFolder: "T", isProduction: false, label: "test folder T" } satisfies DriveTarget };
  const prod = { sheet: { id: "p", isProduction: true, label: "PRODUCTION" } satisfies SpreadsheetTarget, drive: { testFolder: null, isProduction: true, label: "PRODUCTION" } satisfies DriveTarget };

  it("refuses a live production sheet or Drive without --production", () => {
    expect(() => checkLiveTargets({ ...test, sheet: prod.sheet, production: false }, false)).toThrow(/Refusing to write to PRODUCTION without --production/);
    expect(() => checkLiveTargets({ ...test, drive: prod.drive, production: false }, false)).toThrow(/Refusing to write to PRODUCTION/);
  });

  it("allows a dry run, test plus test, and --production", () => {
    expect(() => checkLiveTargets({ ...prod, production: false }, true)).not.toThrow();
    expect(() => checkLiveTargets({ ...test, production: false }, false)).not.toThrow();
    expect(() => checkLiveTargets({ ...prod, production: true }, false)).not.toThrow();
  });

  it("with realFolders allows the real folders for a sheet that is not production", () => {
    expect(() => checkLiveTargets({ sheet: test.sheet, drive: prod.drive, production: false, realFolders: true }, false)).not.toThrow();
  });

  it("refuses realFolders with the production sheet: that is what --production is for", () => {
    const refusal = "The real month folders are for a sheet other than production; for production pass --production.";
    expect(() => checkLiveTargets({ ...prod, production: false, realFolders: true }, false)).toThrow(refusal);
    expect(() => checkLiveTargets({ ...prod, production: false, realFolders: true }, true)).toThrow(refusal);
  });
});

describe("receiptFileId", () => {
  it("reads the file id from a Drive file chip", () => {
    expect(receiptFileId(cell("@", { chipUris: ["https://drive.google.com/file/d/1AbC-d_9xYz/view"] }))).toBe("1AbC-d_9xYz");
  });

  it("falls back to a link, in the /d/ and the ?id= shapes", () => {
    expect(receiptFileId(cell("Amazon_€7.77_13.07.2026.pdf", { links: ["https://drive.google.com/file/d/1Link_d/view?usp=sharing"] }))).toBe("1Link_d");
    expect(receiptFileId(cell("receipt", { links: ["https://drive.google.com/open?id=1Open-Id"] }))).toBe("1Open-Id");
  });

  it("is null for text only, a non-Drive link, or an empty cell", () => {
    expect(receiptFileId(cell("see Details"))).toBeNull();
    expect(receiptFileId(cell("order", { links: ["https://www.amazon.de/your-orders/order-details?orderID=302-0000000-0000001"] }))).toBeNull();
    expect(receiptFileId(undefined)).toBeNull();
  });
});
