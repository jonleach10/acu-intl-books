// sandbox:run's log step (#52b step 11, #52c step 10): every finance-sheet cell a step changed has a row in the log,
// and the log's rows counted by Kind and Where. Synthetic cells and rows only.

import { describe, expect, it } from "vitest";
import { buildLogRow, type LogEntry, type LogKind, type LogWhere } from "../src/shared/log/format";
import type { CellInfo } from "../src/shared/sheet-cells";
import {
  allLogged,
  buildLogReport,
  checkCoverage,
  logCounts,
  snapshotSheet,
  type Snapshot,
  type StepCoverage,
  together,
} from "../src/sandbox/log-check";
import { generateDemoData } from "../src/sandbox/demo-data/generate";
import { loadSheet } from "../src/sandbox/demo-data/load";
import { FakeSheets } from "../src/sandbox/fakes/sheets";
import { runFillCategories } from "../src/tools/fill-categories/run";
import { runImport } from "../src/tools/import-bank-statement/run";
import { TEST_PROGRAM } from "./helpers/program";

const cell = (text: string): CellInfo => ({ text, links: [], chipUris: [], numberValue: null });
const grid = (...rows: string[][]): CellInfo[][] => rows.map((r) => r.map(cell));
const snap = (tabs: Record<string, CellInfo[][]>): Snapshot => new Map(Object.entries(tabs));

const HEADER = ["Date", "Vendor", "Amount", "Receipt"];
const MONTH = "(10) October 2026";

function row(kind: LogKind, where: LogWhere, more: Partial<LogEntry> = {}): string[] {
  return buildLogRow({
    time: new Date("2026-10-31T12:00:00Z"),
    offsetMinutes: 0,
    run: "20261031-120000-000001",
    person: "The demo admin (admin@example.org)",
    why: "A synthetic change",
    change: "20261031-120000-000001-1",
    kind,
    where,
    via: "CLI test",
    version: "0.0.0",
    ...more,
  });
}

describe("checkCoverage", () => {
  const before = snap({ [MONTH]: grid(HEADER, ["01.10.2026", "Muster Markt", "€5.00", ""]) });

  it("counts nothing changed when the sheet is the same before and after", () => {
    expect(checkCoverage(before, before, [])).toEqual({ changed: 0, unlogged: [], tabsUnlogged: [] });
  });

  it("finds a cell logged as a cell row with its tab, row and header", () => {
    const after = snap({ [MONTH]: grid(HEADER, ["01.10.2026", "Muster Markt", "€5.00", "N/A"]) });
    const log = [row("cell", "Finance sheet", { tab: MONTH, row: 2, column: "Receipt" })];
    expect(checkCoverage(before, after, log)).toEqual({ changed: 1, unlogged: [], tabsUnlogged: [] });
  });

  it("names a changed cell the log has no row for, by tab, row and header", () => {
    const after = snap({ [MONTH]: grid(HEADER, ["01.10.2026", "Muster Markt", "€5.00", "N/A"]) });
    const log = [row("cell", "Finance sheet", { tab: MONTH, row: 2, column: "Vendor" })];
    expect(checkCoverage(before, after, log).unlogged).toEqual([{ tab: MONTH, row: 2, column: "Receipt" }]);
  });

  it("doesn't take a Drive or tool spreadsheet row for a finance-sheet cell", () => {
    const after = snap({ [MONTH]: grid(HEADER, ["01.10.2026", "Muster Markt", "€5.00", "N/A"]) });
    const log = [
      row("cell", "Tool spreadsheet", { tab: MONTH, row: 2, column: "Receipt" }),
      row("file moved", "Drive", { tab: MONTH, row: 2, column: "Receipt" }),
    ];
    expect(checkCoverage(before, after, log).unlogged).toEqual([{ tab: MONTH, row: 2, column: "Receipt" }]);
  });

  it("takes a row added row for each cell of an appended row", () => {
    const after = snap({
      [MONTH]: grid(HEADER, ["01.10.2026", "Muster Markt", "€5.00", ""], ["02.10.2026", "Beispiel Bäckerei", "€4.30"]),
    });
    const log = ["Date", "Vendor", "Amount"].map((column) =>
      row("row added", "Finance sheet", { tab: MONTH, row: 3, column }),
    );
    expect(checkCoverage(before, after, log)).toEqual({ changed: 3, unlogged: [], tabsUnlogged: [] });
  });

  it("takes a summarised tab's one row added row, with no row number, for every cell in it", () => {
    const after = snap({ ...Object.fromEntries(before), "Import ledger": grid(["Key", "Date"], ["k1", "01.10.2026"]) });
    const log = [
      row("tab added", "Finance sheet", { tab: "Import ledger" }),
      row("row added", "Finance sheet", { tab: "Import ledger", newValue: "2 lines" }),
    ];
    expect(checkCoverage(before, after, log)).toEqual({ changed: 4, unlogged: [], tabsUnlogged: [] });
  });

  it("counts a month tab made from the Template from the Template's cells, and wants its tab added row", () => {
    const withTemplate = snap({ ...Object.fromEntries(before), Template: grid(HEADER) });
    const november = "(11) November 2026";
    const after = snap({
      ...Object.fromEntries(withTemplate),
      [november]: grid(HEADER, ["03.11.2026", "Muster Markt", "€7.00"]),
    });
    const rows = ["Date", "Vendor", "Amount"].map((column) =>
      row("row added", "Finance sheet", { tab: november, row: 2, column }),
    );

    expect(checkCoverage(withTemplate, after, rows)).toEqual({ changed: 3, unlogged: [], tabsUnlogged: [november] });
    expect(checkCoverage(withTemplate, after, [row("tab added", "Finance sheet", { tab: november }), ...rows])).toEqual(
      { changed: 3, unlogged: [], tabsUnlogged: [] },
    );
  });

  it("sees a chip put in a cell whose text stays the same", () => {
    const chipped: CellInfo = { ...cell(""), chipUris: ["https://drive.google.com/file/d/demo-file-1/view"] };
    const after = snap({
      [MONTH]: [HEADER.map(cell), [cell("01.10.2026"), cell("Muster Markt"), cell("€5.00"), chipped]],
    });
    expect(checkCoverage(before, after, []).unlogged).toEqual([{ tab: MONTH, row: 2, column: "Receipt" }]);
  });
});

describe("checkCoverage: the tool spreadsheet, around a click on an item", () => {
  const TAB = "Needs attention";
  const before = snap({ [TAB]: grid(["Key", "Label"], ["3/file:scan-1", ""]) });
  const after = snap({ [TAB]: grid(["Key", "Label"], ["3/file:scan-1", "Ask Someone"]) });
  const labelled = (where: LogWhere) => [row("cell", where, { tab: TAB, row: 2, column: "Label" })];

  it("takes only the tool spreadsheet's own rows, and tells a cell without one", () => {
    const check = (log: string[][]) => checkCoverage(before, after, log, "Tool spreadsheet");
    expect(check(labelled("Tool spreadsheet"))).toEqual({ changed: 1, unlogged: [], tabsUnlogged: [] });
    expect(check(labelled("Finance sheet")).unlogged).toEqual([{ tab: TAB, row: 2, column: "Label" }]);
  });

  it("adds several clicks up, keeping each cell without a row", () => {
    const none = checkCoverage(before, after, [], "Tool spreadsheet");
    const good = checkCoverage(before, after, labelled("Tool spreadsheet"), "Tool spreadsheet");
    expect(together([good, none, good])).toEqual({ ...none, changed: 3 });
    expect(allLogged([{ step: 12, name: "Clicks", coverage: together([good, none]) }])).toBe(false);
  });
});

describe("checkCoverage: what steps 4 and 5 write (#52c)", () => {
  const header = ["Date", "Vendor", "Amount", "Receipt", "Category", "Tag", "Details"];
  const before = snap({ [MONTH]: grid(header, ["01.10.2026", "Muster Markt", "€5.00", "", "", "", ""]) });
  const filled = (receipt: CellInfo): Snapshot =>
    snap({
      [MONTH]: [
        header.map(cell),
        [
          cell("01.10.2026"),
          cell("Muster Markt"),
          cell("€5.00"),
          receipt,
          cell("Food"),
          cell("Party"),
          cell("Two items"),
        ],
      ],
    });
  const chip: CellInfo = { ...cell(""), chipUris: ["https://drive.google.com/file/d/demo-file-1/view"] };

  it("takes fill-categories' Category and Tag cells, and the Amazon chip and Details, each by its cell row", () => {
    const log = [
      row("file uploaded", "Drive", { change: "20261031-120000-000001-1" }),
      ...["Receipt", "Category", "Tag", "Details"].map((column) =>
        row("cell", "Finance sheet", { tab: MONTH, row: 2, column }),
      ),
    ];
    expect(checkCoverage(before, filled(chip), log)).toEqual({ changed: 4, unlogged: [], tabsUnlogged: [] });
  });

  it("names the one cell a step changed without a row, even when the rest of its row is logged", () => {
    const log = ["Receipt", "Category", "Details"].map((column) =>
      row("cell", "Finance sheet", { tab: MONTH, row: 2, column }),
    );
    expect(checkCoverage(before, filled(chip), log).unlogged).toEqual([{ tab: MONTH, row: 2, column: "Tag" }]);
  });
});

describe("the step 4 log check on the demo data (#173)", () => {
  it("fails when fill-categories fills the planted row's Category with no log row", async () => {
    const data = await generateDemoData({ seed: 1 });
    const sheets = new FakeSheets();
    await loadSheet(sheets, data.sheet);
    await runImport(
      { sheets, log: () => {} },
      {
        fileName: data.bank.fileName,
        text: data.bank.text,
        aliases: data.aliases,
        program: { ...TEST_PROGRAM, vendorName: data.config.vendorName },
        start: null,
        dryRun: false,
        target: { id: "sandbox", isProduction: false, label: "sandbox sheet" },
        now: new Date(data.config.now),
      },
    );

    // Step 4, straight on the sheet: it fills, and nothing logs it.
    const before = await snapshotSheet(sheets);
    const result = await runFillCategories(
      { openSheets: async () => sheets, log: () => {} },
      {
        fileName: data.bank.fileName,
        text: data.bank.text,
        aliases: data.aliases,
        vendorName: data.config.vendorName,
        maxDays: 5,
        dryRun: false,
        sheetLabel: "sandbox sheet",
        today: "2026-11-02",
      },
    );
    const coverage = checkCoverage(before, await snapshotSheet(sheets), []);

    const b = data.planted.find((p) => p.id === "category-filled")!.bank[0]!;
    const row = result.empty.find((r) => r.dateText === b.date && r.vendor === b.vendor && r.amountText === b.amount)!;
    expect(coverage.unlogged).toContainEqual({ tab: row.tab, row: row.rowIndex + 1, column: "Category" });
    const steps: StepCoverage[] = [{ step: 4, name: "Fill categories", coverage }];
    expect(allLogged(steps)).toBe(false);
    const report = buildLogReport("02.11.2026", [], steps).toString();
    expect(report).toContain("All logged: NO.");
    expect(report).toContain(`Step 4: ${row.tab} row ${row.rowIndex + 1} Category`);
  });
});

describe("buildLogReport", () => {
  const coverage = (step: number, name: string): StepCoverage => ({
    step,
    name,
    coverage: { changed: 1, unlogged: [], tabsUnlogged: [] },
  });

  it("names the steps it checked, and no longer says steps 4 and 5 log nothing", () => {
    const steps = [
      coverage(3, "Import the bank CSV"),
      coverage(4, "Fill categories"),
      coverage(5, "Amazon receipts"),
      coverage(8, "File"),
      coverage(12, "The app's run"),
    ];
    const report = buildLogReport("31.10.2026", [], steps).toString();
    expect(report).toContain("against the rows logged in between: steps 3, 4, 5, 8 and 12.");
    expect(report).not.toContain("aren't on the write path");
    expect(report).toContain("All logged: yes.");
  });
});

describe("logCounts", () => {
  it("counts the log's rows by Kind and Where, in the log's order of kinds", () => {
    const log = [
      row("label", "Gmail"),
      row("cell", "Finance sheet"),
      row("run started", "Tool spreadsheet"),
      row("cell", "Finance sheet"),
      row("file uploaded", "Drive"),
    ];
    expect(logCounts(log)).toEqual([
      { kind: "cell", where: "Finance sheet", rows: 2 },
      { kind: "file uploaded", where: "Drive", rows: 1 },
      { kind: "label", where: "Gmail", rows: 1 },
      { kind: "run started", where: "Tool spreadsheet", rows: 1 },
    ]);
  });
});
