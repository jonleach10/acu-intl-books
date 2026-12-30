import { describe, expect, it } from "vitest";
import { EMPTY_CELL, type CellInfo } from "../src/shared/google/sheets";
import { openRows, readInboxRows, targetRows } from "../src/tools/receipts-inbox/rows";

const TAB = "(10) October 2025";
const text = (t: string, numberValue: number | null = null): CellInfo => ({ ...EMPTY_CELL, text: t, numberValue });

// Date, Vendor, Amount, Category, Details, Receipt. Money in shows as "+€30.00" (number format "+€"#,##0.00).
const cells: CellInfo[][] = [
  ["Date", "Vendor", "Amount", "Category", "Details", "Receipt"].map((h) => text(h)),
  [text("07.10.2025"), text("Kaufmuster"), text("€26.00", 26), text("Food/Drinks"), EMPTY_CELL, EMPTY_CELL],
  [text("09.10.2025"), text("Amazon"), text("€52.90", 52.9), text("Supplies"), EMPTY_CELL, EMPTY_CELL],
  [text("14.10.2025"), text("Amazon refund"), text("+€30.00", 30.00), text("Refund"), EMPTY_CELL, EMPTY_CELL],
];

describe("readInboxRows", () => {
  it("by default leaves out Amazon rows and cannot read a money-in amount", () => {
    const rows = readInboxRows(TAB, cells, "Amazon");
    expect(rows.map((r) => [r.vendor, r.amountCents, r.targetOnly])).toEqual([
      ["Kaufmuster", 2600, undefined],
      ["Amazon refund", 0, undefined],
    ]);
  });

  it("for named rows also reads Amazon rows and money in, each one only a person may name", () => {
    const rows = readInboxRows(TAB, cells, "Amazon", { forTargets: true });
    expect(rows.map((r) => [r.vendor, r.amountCents, r.targetOnly])).toEqual([
      ["Kaufmuster", 2600, undefined],
      ["Amazon", 5290, "amazon"],
      ["Amazon refund", 3000, "money-in"],
    ]);
    expect(openRows(rows).map((r) => r.vendor)).toEqual(["Kaufmuster"]);
    expect(targetRows(rows).map((r) => r.vendor)).toEqual(["Kaufmuster", "Amazon", "Amazon refund"]);
  });
});
