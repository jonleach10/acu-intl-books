import { describe, expect, it } from "vitest";
import { EMPTY_CELL, type CellInfo } from "../src/shared/google/sheets";
import { markNoReceiptTab, planNoReceipt } from "../src/tools/receipts-inbox/no-receipt";
import type { ChangeKeys } from "../src/shared/write-path/changes";

// Synthetic data only. Columns are Date, Vendor, Amount, Category, Details, Receipt (0 to 5).
const TAB = "(6) June 2026";
const DETAILS = 4;
const RECEIPT = 5;

function cell(text: string, extra: Partial<CellInfo> = {}): CellInfo {
  return { ...EMPTY_CELL, text, ...extra };
}

function sheetRow(o: { category?: string; details?: string; receipt?: CellInfo; vendor?: string } = {}): CellInfo[] {
  return [
    cell("16.06.2026"),
    cell(o.vendor ?? "Commerzbank"),
    cell("€2.75"),
    cell(o.category ?? ""),
    cell(o.details ?? ""),
    o.receipt ?? EMPTY_CELL,
  ];
}

/** Header at row 0, so the first data row is row 1. */
function grid(...rows: CellInfo[][]): CellInfo[][] {
  return [["Date", "Vendor", "Amount", "Category", "Details", "Receipt"].map((n) => cell(n)), ...rows];
}

describe("planNoReceipt", () => {
  it("writes N/A and the reason for each of the three categories", () => {
    const cells = grid(
      sheetRow({ category: "Bank Fees" }),
      sheetRow({ category: "CASH WITHDRAW" }),
      sheetRow({ category: "PAYMENT" }),
    );
    const { writes, marks } = planNoReceipt(TAB, cells);
    expect(writes).toEqual([
      { row: 1, col: RECEIPT, value: { kind: "text", text: "N/A" } },
      { row: 1, col: DETAILS, value: { kind: "text", text: "No receipt needed: bank fee" } },
      { row: 2, col: RECEIPT, value: { kind: "text", text: "N/A" } },
      { row: 2, col: DETAILS, value: { kind: "text", text: "No receipt needed: cash withdrawal" } },
      { row: 3, col: RECEIPT, value: { kind: "text", text: "N/A" } },
      { row: 3, col: DETAILS, value: { kind: "text", text: "No receipt needed: payment in" } },
    ]);
    expect(marks.map((m) => [m.rowIndex, m.reason, m.detailsWritten])).toEqual([
      [1, "bank fee", true],
      [2, "cash withdrawal", true],
      [3, "payment in", true],
    ]);
  });

  it("leaves a Details text that is already there alone, and reports the row", () => {
    const { writes, marks } = planNoReceipt(TAB, grid(sheetRow({ category: "Bank Fees", details: "Annual card fee" })));
    expect(writes).toEqual([{ row: 1, col: RECEIPT, value: { kind: "text", text: "N/A" } }]);
    expect(marks[0]).toMatchObject({ detailsWritten: false, detailsFound: "Annual card fee" });
  });

  it("writes N/A and 'refund' for a refund, whichever way the Category is capitalised", () => {
    const { writes, marks } = planNoReceipt(
      TAB,
      grid(sheetRow({ category: "refund" }), sheetRow({ category: "Refund" })),
    );
    expect(writes).toEqual([
      { row: 1, col: RECEIPT, value: { kind: "text", text: "N/A" } },
      { row: 1, col: DETAILS, value: { kind: "text", text: "No receipt needed: refund" } },
      { row: 2, col: RECEIPT, value: { kind: "text", text: "N/A" } },
      { row: 2, col: DETAILS, value: { kind: "text", text: "No receipt needed: refund" } },
    ]);
    expect(marks.map((m) => [m.rowIndex, m.category, m.reason])).toEqual([
      [1, "refund", "refund"],
      [2, "Refund", "refund"],
    ]);
  });

  it("leaves alone rows with a receipt, another Category or no Category", () => {
    const cells = grid(
      sheetRow({ category: "Bank Fees", receipt: cell("@", { chipUris: ["https://drive.google.com/file/d/x/view"] }) }),
      sheetRow({ category: "Bank Fees", receipt: cell("N/A") }),
      sheetRow({ category: "Refund", receipt: cell("N/A") }),
      sheetRow({ category: "Food/Drinks" }),
      sheetRow({ category: "" }),
    );
    expect(planNoReceipt(TAB, cells)).toEqual({ writes: [], marks: [] });
  });

  it("reads the row's vendor, date and amount into the mark for the report", () => {
    const { marks } = planNoReceipt(TAB, grid(sheetRow({ category: "PAYMENT", vendor: "Anna Beispiel" })));
    expect(marks[0]).toMatchObject({
      tab: TAB,
      rowIndex: 1,
      vendor: "Anna Beispiel",
      dateText: "16.06.2026",
      amountText: "€2.75",
      category: "PAYMENT",
    });
  });

  it("finds the header under a title row", () => {
    const cells = [[cell("Household 2026")], ...grid(sheetRow({ category: "Bank Fees" }))];
    expect(planNoReceipt(TAB, cells).writes[0]).toMatchObject({ row: 2 });
  });
});

// #52b §2.6, #55 Q14 (a): one Change per marked row, so undo works row by row; its Receipt and Details share it.
describe("markNoReceiptTab: one Change per row in the log", () => {
  it("assigns each marked row's cells to a key of its own, with the reason as its Why", async () => {
    const calls: string[] = [];
    const keys: ChangeKeys = {
      assign: (key, why, what) =>
        calls.push(`${key} | ${why} | ${(what.cells ?? []).map((c) => `${c.tab}:${c.row}`).join(",")}`),
      under: (_key, _why, body) => body(() => ""),
    };
    const cells = grid(
      sheetRow({ category: "Bank Fees" }),
      sheetRow({ category: "Groceries" }),
      sheetRow({ category: "PAYMENT" }),
    );
    const written: number[] = [];

    await markNoReceiptTab(
      { readCells: async () => cells, writeCells: async (_id, writes) => void written.push(writes.length) },
      { title: TAB, sheetId: 7 },
      { dryRun: false, keys },
    );

    expect(calls).toEqual([
      `${TAB}:1 | No receipt needed: bank fee | ${TAB}:1`,
      `${TAB}:3 | No receipt needed: payment in | ${TAB}:3`,
    ]);
    expect(written).toEqual([4]);
  });
});
