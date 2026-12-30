import { describe, expect, it } from "vitest";
import { parseRefundRows } from "../src/tools/amazon-receipts/amazon/order-page";

// Order 306-5550002-0000002: €10.38 items + €1.97 tax refunded in full.
const rows = [
  { label: "Item(s) refund", value: "\n    €10.38\n" },
  { label: "Tax refund", value: "\n    €1.97\n" },
  { label: "Refund Total", value: "\n€12.35\n" },
];

describe("parseRefundRows", () => {
  it("reads the items, tax and total of a refund in cents", () => {
    expect(parseRefundRows(rows)).toEqual({ itemsCents: 1038, taxCents: 197, totalCents: 1235 });
  });

  it("does not depend on row order or label spacing and case", () => {
    const shuffled = [rows[2]!, { label: " Item(s)  Refund ", value: "€10.38" }, { label: "TAX REFUND", value: "€1.97" }];
    expect(parseRefundRows(shuffled).totalCents).toBe(1235);
  });

  it("rejects a label it does not know instead of guessing", () => {
    expect(() => parseRefundRows([...rows, { label: "Shipping refund", value: "€1.00" }])).toThrow(/Unknown refund row/);
  });

  it("rejects a missing row", () => {
    expect(() => parseRefundRows(rows.slice(0, 2))).toThrow(/incomplete/);
    expect(() => parseRefundRows([])).toThrow(/no rows/);
  });

  it("rejects a repeated row", () => {
    expect(() => parseRefundRows([...rows, rows[0]!])).toThrow(/appears twice/);
  });

  it("rejects an amount it cannot read, such as a German-format price", () => {
    expect(() => parseRefundRows([rows[0]!, rows[1]!, { label: "Refund Total", value: "12,35 €" }])).toThrow(/no amount/);
  });

  it("rejects amounts that do not add up to the total", () => {
    expect(() => parseRefundRows([rows[0]!, rows[1]!, { label: "Refund Total", value: "€12.36" }])).toThrow(/not the total/);
  });
});
