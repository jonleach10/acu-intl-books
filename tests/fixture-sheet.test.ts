// Runs the shared parsers over a made-up export of one tab that holds a year (tests/fixtures/README.md).

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "csv-parse/sync";
import { describe, expect, it } from "vitest";
import { tryParseDate } from "../src/shared/dates";
import { findHeader } from "../src/shared/google/sheets";
import { tryParseMoney } from "../src/shared/money";

const rows: string[][] = parse(readFileSync(join(import.meta.dirname, "fixtures/sheet-synthetic.csv"), "utf8"), {
  relaxColumnCount: true,
});
const COLUMNS = ["Date", "Vendor", "Amount", "Category", "Details", "Receipt"] as const;
const { rowIndex, columns: col } = findHeader(rows, COLUMNS);
const body = rows.slice(rowIndex + 1).map((r, i) => ({ line: rowIndex + i + 2, cells: r }));
const entries = body.filter(({ cells }) => (cells[col.Amount!] ?? "").trim() !== "");
const amazon = entries.filter(({ cells }) => cells[col.Vendor!] === "Amazon");

describe("a year's tab, exported", () => {
  it("finds the header despite trailing empty columns", () => {
    expect(rowIndex).toBe(0);
    expect(col).toEqual({ Date: 0, Vendor: 1, Amount: 2, Category: 3, Details: 4, Receipt: 5 });
  });

  it("parses every amount except one free-text entry, and none is negative", () => {
    const bad = entries.filter(({ cells }) => {
      const cents = tryParseMoney(cells[col.Amount!]!);
      return cents === null || cents < 0;
    });
    expect(bad.map((e) => `${e.line}: ${e.cells[col.Amount!]}`)).toEqual(["13: 12 to 15 euros"]);
  });

  it("marks refunds only through Category, in either case", () => {
    const refunds = entries.filter(({ cells }) => /^refund$/i.test(cells[col.Category!] ?? ""));
    expect(refunds.map((e) => e.line)).toEqual([30, 31]);
  });

  it("has Amazon rows with valid dates, except a blank one and one of the wrong year", () => {
    const badDates = amazon
      .filter(({ cells }) => tryParseDate(cells[col.Date!]!)?.year !== 2026)
      .map(({ line, cells }) => `${line}: ${JSON.stringify(cells[col.Date!])}`);
    expect(badDates).toEqual([
      '6: ""',
      '18: "09.03.2025"',
    ]);
  });

  it("encodes the row amount in Amazon receipt filenames, except on shared invoices and one that is wrong", () => {
    const named = amazon.filter(({ cells }) => /^Amazon_€/.test(cells[col.Receipt!] ?? ""));
    const differ = named.filter(({ cells }) => {
      const m = /^Amazon_(€[\d,]+\.\d{2})_/.exec(cells[col.Receipt!]!);
      return !m || tryParseMoney(m[1]!) !== tryParseMoney(cells[col.Amount!]!);
    });
    expect(named).toHaveLength(8);
    // Lines 10-12 and 27-29 are shared invoices (the filename carries the invoice total); 35 is wrong.
    expect(differ.map((e) => e.line)).toEqual([10, 11, 12, 27, 28, 29, 35]);
  });
});
