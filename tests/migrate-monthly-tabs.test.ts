import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "csv-parse/sync";
import { describe, expect, it } from "vitest";
import { findHeader } from "../src/shared/google/sheets";
import { columnLetter, findIssues, vendorsMatch, type Columns } from "../src/tools/migrate-monthly-tabs/issues";
import { findSections, inferYear, monthFromName } from "../src/tools/migrate-monthly-tabs/sections";

const COLUMNS = ["Date", "Vendor", "Amount", "Category", "Details", "Receipt"] as const;
const SIX = [0, 1, 2, 3, 4, 5];

const fixture: string[][] = parse(readFileSync(join(import.meta.dirname, "fixtures/sheet-synthetic.csv"), "utf8"), {
  relaxColumnCount: true,
});
const header = findHeader(fixture, COLUMNS);
const cols = header.columns as unknown as Columns;
const sections = findSections(fixture, header.rowIndex, cols.Date, SIX);
const issues = findIssues(fixture, header.rowIndex, cols, sections, 2026);
/** Issues for a 1-based source line, as "kind: message". */
const at = (line: number) => issues.filter((i) => i.sourceRow === line - 1).map((i) => `${i.kind}: ${i.message}`);

describe("findSections on the made-up year's tab", () => {
  it("finds January to June in order", () => {
    expect(sections.map((s) => [s.month, s.dividerRow + 1])).toEqual([
      [1, 2],
      [2, 7],
      [3, 15],
      [4, 24],
      [5, 32],
      [6, 36],
    ]);
  });

  it("runs each section to the next divider, and the last to the end", () => {
    expect(sections[0]).toEqual({ month: 1, dividerRow: 1, start: 2, end: 6 });
    expect(sections.at(-1)).toEqual({ month: 6, dividerRow: 35, start: 36, end: fixture.length });
  });

  it("infers the year", () => {
    expect(inferYear(fixture, sections, cols.Date)).toBe(2026);
    expect(() => inferYear([["soon"]], [{ month: 1, dividerRow: 0, start: 0, end: 1 }], 0)).toThrow(
      "No valid dates found, so the year isn't known.",
    );
  });
});

describe("findSections errors", () => {
  const head = [...COLUMNS];
  it("rejects entries before the first divider", () => {
    expect(() => findSections([head, ["01.01.2026", "X", "€1.00"], ["January"]], 0, 0, SIX)).toThrow(
      /before the first/,
    );
  });
  it("rejects months out of order or repeated", () => {
    expect(() => findSections([head, ["March"], ["February"]], 0, 0, SIX)).toThrow(/out of order/);
    expect(() => findSections([head, ["March"], ["March"]], 0, 0, SIX)).toThrow(/out of order/);
  });
  it("rejects a sheet without dividers", () => {
    expect(() => findSections([head, ["01.01.2026"]], 0, 0, SIX)).toThrow(/No month divider/);
  });
  it("reads month names case-insensitively", () => {
    expect(monthFromName(" july ")).toBe(7);
    expect(monthFromName("Juli")).toBeNull();
  });
});

describe("findIssues on the made-up year's tab", () => {
  it("flags dates with the wrong year and blank dates", () => {
    expect(at(18)).toContain("wrong-month: Date 09.03.2025 is outside March 2026");
    expect(at(16)).toContain("blank-date: Date is blank");
    expect(at(6)).toContain("blank-date: Date is blank");
  });

  it("flags dates outside the section month", () => {
    expect(at(22)).toContain("wrong-month: Date 26.02.2026 is outside March 2026");
  });

  it("flags the free-text amount", () => {
    expect(at(13)).toContain('bad-amount: Amount "12 to 15 euros" is not a number');
  });

  it("flags receipts in the Details column", () => {
    expect(at(19)).toContain(
      "receipt-in-details: Details holds what looks like a receipt: Amazon_€88.80_11.03.2026.pdf",
    );
    expect(at(21)).not.toContainEqual(expect.stringContaining("receipt-in-details")); // "CASH PAYMENT"
  });

  it("flags a receipt from another vendor (row 34) and a wrong amount (row 35)", () => {
    expect(at(34)).toContain(
      'receipt-vendor: Receipt Papiermuster_€39.96_13.05.2026.pdf names "Papiermuster" but the vendor is "Amazon"',
    );
    expect(at(35)).toContain("receipt-amount: Receipt Amazon_€72.15_20.05.2026.pdf says €72.15, row is €73.26");
  });

  it("accepts shared invoices whose rows add up, and reports those that do not", () => {
    expect([10, 11, 12].flatMap(at)).toEqual([]); // €166.50 over 3 rows, sums exactly
    expect(at(20)).not.toContainEqual(expect.stringContaining("receipt-amount")); // €19.98+€5.55
    expect(at(27)).toContain(
      "receipt-amount: Receipt Amazon_€61.05_08.04.2026.pdf says €61.05, row is €15.54 (file is on 3 rows totalling €44.40)",
    );
  });

  it("accepts loose vendor spellings", () => {
    expect(vendorsMatch("Blumen Beispiel OHG", "BlumenBeispiel")).toBe(true);
    expect(vendorsMatch("Werkstatt Fiktiv", "Fiktivladen")).toBe(true);
    expect(vendorsMatch("XY.EXAMPLE", "X&Y")).toBe(true);
    expect(vendorsMatch("Papiermuster Musterstadt", "ShopPapiermuster")).toBe(true);
    expect(vendorsMatch("Fiktiv Garten/Beispielweg", "Kaufmuster")).toBe(false);
  });

  it("flags stray values outside the six columns, including on divider rows", () => {
    expect(at(33)).toContain('stray-value: Values outside the six columns: L="seen"');
    // G is the first column after the six, and S the sheet's last.
    expect(at(7)).toEqual([
      'stray-value: February divider row has extra values (G="new", S="end"); they will not be copied',
    ]);
  });

  it("flags two rows alike, in one month's section or in two", () => {
    expect(at(25)).toContainEqual(expect.stringMatching(/^possible-duplicate: 2 rows on 02\.04\.2026 for €31\.08/));
    // The second one was entered again under March.
    expect(at(14)).toContainEqual(
      expect.stringMatching(/^possible-duplicate: 2 rows on 26\.02\.2026 for €77\.70 .*source rows 14, 22$/),
    );
  });

  it("flags a row with no date that is like one just before its month, or just after", () => {
    expect(at(16)).toContainEqual(
      expect.stringMatching(/^possible-duplicate: Werkzeug Beispiel €77\.70 .*February row 14/),
    );
    expect(at(6)).toContainEqual(expect.stringMatching(/^possible-duplicate: Amazon €4\.44 .*February row 8/));
  });

  it("does not flag genuine repeat purchases that each have their own receipt", () => {
    expect([8, 9].flatMap(at)).toEqual([]); // 2 × €4.44 on 03.02 with (1) and (2)
  });

  it("names columns", () => {
    expect([0, 8, 25, 26, 27].map(columnLetter)).toEqual(["A", "I", "Z", "AA", "AB"]);
  });
});
