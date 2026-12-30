// A month tab with a Tag column between Category and Details must not confuse any tool that reads the
// tabs: every tool finds columns by header name. One test group per tool, run on the pure planners.

import { describe, expect, it } from "vitest";
import { EMPTY_CELL, type CellInfo } from "../src/shared/google/sheets";
import { checkTabWrites, planTabWrites, type RowToWrite } from "../src/tools/amazon-receipts/sheet-writes";
import { readAmazonRows } from "../src/tools/amazon-receipts/sheet-rows";
import { planCashBalance } from "../src/tools/cash-balance/balance";
import { scanDuplicates } from "../src/tools/duplicate-scan/scan";
import { buildGapExport } from "../src/tools/gap-export/export";
import { planNoReceipt } from "../src/tools/receipts-inbox/no-receipt";
import { openRows, readInboxRows } from "../src/tools/receipts-inbox/rows";

const TAB = "(6) June 2026";
const HEADER = ["Date", "Vendor", "Amount", "Category", "Tag", "Details", "Receipt", "Reference"];
// Column numbers with the Tag column in: Tag 4, Details 5, Receipt 6, Reference 7.
const TAG = 4;
const DETAILS = 5;
const RECEIPT = 6;

const text = (t: string, chip?: string): CellInfo => ({ ...EMPTY_CELL, text: t, chipUris: chip ? [chip] : [] });
const chip = (id: string) => `https://drive.google.com/file/d/${id}/view`;

/** A sheet row: Date, Vendor, Amount, Category, Tag, Details, Receipt (chip when `receiptChip`), Reference. */
function row(date: string, vendor: string, amount: string, category: string, tag: string, details: string, receiptChip = "", reference = ""): CellInfo[] {
  return [text(date), text(vendor), text(amount), text(category), text(tag), text(details), receiptChip ? text("@", chip(receiptChip)) : EMPTY_CELL, text(reference)];
}
const grid = (...rows: CellInfo[][]): CellInfo[][] => [HEADER.map((h) => text(h)), ...rows];

describe("a Tag column between Category and Details: receipts-inbox", () => {
  const cells = grid(
    row("05.06.2026", "Bakery", "€10.00", "Food", "Book club", "buns"),
    row("06.06.2026", "Shop", "€6.00", "Supplies", "", "", "f1"),
    row("07.06.2026", "Amazon", "€9.70", "House Items", "", "", "", "302-1234567-1234567"),
    row("08.06.2026", "Bank", "€7.00", "Bank Fees", "Field trips, Book club", ""),
  );

  it("file: reads the rows and points receiptCol at Receipt, not at Tag or Details", () => {
    const rows = readInboxRows(TAB, cells, "Amazon");
    expect(rows.map((r) => [r.vendor, r.category, r.amountCents, r.hasReceipt, r.receiptCol])).toEqual([
      ["Bakery", "Food", 1000, false, RECEIPT],
      ["Shop", "Supplies", 600, true, RECEIPT],
      ["Bank", "Bank Fees", 700, false, RECEIPT],
    ]);
    expect(rows[1]!.receiptFileId).toBe("f1");
    expect(openRows(rows).map((r) => r.vendor)).toEqual(["Bakery", "Bank"]);
  });

  it("file: the sheet write lands in Receipt and keeps Category, Tag and Details", () => {
    const [bakery] = readInboxRows(TAB, cells, "Amazon");
    const todo: RowToWrite = {
      row: { tab: TAB, rowIndex: bakery!.rowIndex, date: bakery!.date, amountCents: bakery!.amountCents, category: bakery!.category, hasReceipt: false },
      vendor: "Bakery",
      category: null,
      file: { id: "f9", name: "Bakery_€10.00_05.06.2026.pdf" },
      note: null,
    };
    const { writes, outcomes } = planTabWrites([todo], cells, "chip");
    expect(outcomes[0]!.status).toBe("filled");
    expect(writes).toEqual([{ row: 1, col: RECEIPT, value: { kind: "fileChip", uri: chip("f9") } }]);
  });

  it("mark-no-receipt: writes N/A to Receipt and the reason to Details, never to Tag", () => {
    const { writes, marks } = planNoReceipt(TAB, cells);
    expect(marks.map((m) => m.vendor)).toEqual(["Bank"]);
    expect(writes).toEqual([
      { row: 4, col: RECEIPT, value: { kind: "text", text: "N/A" } },
      { row: 4, col: DETAILS, value: { kind: "text", text: "No receipt needed: bank fee" } },
    ]);
    expect(writes.some((w) => w.col === TAG)).toBe(false);
  });
});

describe("a Tag column: amazon-receipts", () => {
  const cells = grid(
    row("05.06.2026", "Amazon", "€26.40", "", "Book club", "", "", "302-1234567-1234567"),
    row("06.06.2026", "Amazon", "€17.80", "House Items", "", "old", "f1", "D01-7654321-7654321"),
    row("07.06.2026", "Bakery", "€4.00", "Food", "", ""),
  );

  it("reads the Amazon rows: Category, order ID from Reference and the receipt state", () => {
    const { rows, badAmounts } = readAmazonRows(TAB, cells, "Amazon");
    expect(badAmounts).toEqual([]);
    expect(rows.map((r) => [r.rowIndex, r.category, r.orderId, r.hasReceipt, r.receiptFileId])).toEqual([
      [1, "", "302-1234567-1234567", false, null],
      [2, "House Items", "D01-7654321-7654321", true, "f1"],
    ]);
  });

  it("writes Receipt, Category and Details to the right columns, and the check passes on the result", () => {
    const [first] = readAmazonRows(TAB, cells, "Amazon").rows;
    const todo: RowToWrite = { row: first!, vendor: "Amazon", category: "House Items", file: { id: "f9", name: "x.pdf" }, note: "2 items" };
    const { writes, outcomes } = planTabWrites([todo], cells, "chip");
    expect(writes.map((w) => [w.col, w.value.kind])).toEqual([
      [RECEIPT, "fileChip"],
      [3, "text"],
      [DETAILS, "text"],
    ]);

    const after = grid(row("05.06.2026", "Amazon", "€26.40", "House Items", "Book club", "2 items", "f9", "302-1234567-1234567"));
    expect(checkTabWrites(outcomes, after)).toEqual({ missingReceipts: [], problems: [] });
  });
});

describe("a Tag column: gap-export", () => {
  it("reads Category and Details by header name, and counts the receipts", () => {
    const cells = grid(row("05.06.2026", "Bakery", "€10.00", "Food", "Book club", "buns"), row("06.06.2026", "Shop", "€6.00", "Supplies", "", "", "f1"));
    const out = buildGapExport([{ title: TAB, cells }], { kinds: {}, groups: [] }, new Map());
    expect(out.gaps).toHaveLength(1);
    expect(out.gaps[0]).toMatchObject({ row: 2, vendor: "Bakery", amount: 10, category: "Food", details: "buns" });
    expect(out.months[0]).toMatchObject({ rows: 2, withReceipt: 1, missing: 1 });
  });
});

describe("a Tag column: cash-balance", () => {
  it("finds the CASH WITHDRAW rows of a month tab with a Tag column", () => {
    const cash = [[text("03.06.2026"), text("Bank"), text("€460.00"), text("CASH WITHDRAW"), EMPTY_CELL, text("€460.00")]];
    const monthTab = { title: TAB, cells: grid(row("03.06.2026", "Bank", "€460.00", "CASH WITHDRAW", "", ""), row("04.06.2026", "Shop", "€10.00", "Supplies", "Book club", "")) };
    const result = planCashBalance({ cashCells: cash, monthTabs: [monthTab], manifest: [] });
    expect(result.skippedTabs).toEqual([]);
    expect(result.missingOnCashTab).toEqual([]);
    expect(result.totals.withdrawnCents).toBe(46000);
  });
});

describe("a Tag column: duplicate-scan", () => {
  const folder = (files: { id: string; name: string }[]) => [{ path: "2026 / (6) June 2026", year: 2026, month: 6, files }];

  it("guesses the rows for an unlinked file by amount and date, and reads each row's Receipt", () => {
    const cells = grid(row("05.06.2026", "Bakery", "€10.00", "Food", "Book club", ""), row("05.06.2026", "Other", "€10.00", "Food", "", "", "f2"));
    const scan = scanDuplicates(folder([{ id: "f1", name: "Bakery_€10.00_05.06.2026.pdf" }]), [{ title: TAB, cells }]);
    expect(scan.skippedTabs).toEqual([]);
    expect(scan.unlinked).toHaveLength(1);
    expect(scan.unlinked[0]!.guesses).toMatchObject([
      { tab: TAB, row: 2, receipt: "empty" },
      { tab: TAB, row: 3, receipt: "other" },
    ]);
  });

  it("reads the Receipt chips for twice-linked files", () => {
    const cells = grid(row("05.06.2026", "Bakery", "€10.00", "Food", "Book club", "", "f1"), row("06.06.2026", "Bakery", "€10.00", "Food", "", "", "f1"));
    const scan = scanDuplicates(folder([{ id: "f1", name: "Bakery_€10.00_05.06.2026.pdf" }]), [{ title: TAB, cells }]);
    expect(scan.unlinked).toEqual([]);
    expect(scan.linkedTwice.map((l) => l.rows)).toEqual([[{ tab: TAB, row: 2 }, { tab: TAB, row: 3 }]]);
  });
});
