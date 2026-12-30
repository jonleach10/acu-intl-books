// The log names the Cash tab's columns by the tab's fixed layout (#440), so undo finds the cell that was written. The tab
// has no header row: its first line is a line like any other. When the cells show that a column was added or removed,
// a write is refused with a sentence and nothing is logged. Synthetic data only.

import type { sheets_v4 } from "googleapis/build/src/apis/sheets/v4";
import { describe, expect, it } from "vitest";
import { cell } from "../src/sandbox/fakes/sheets";
import { checkCoverage, snapshotSheet } from "../src/sandbox/log-check";
import { cashCellOutOfPlace } from "../src/shared/cash-book/layout";
import { LOG_COLUMNS } from "../src/shared/log/format";
import { formatMoneyIn, parseMoneyFormat } from "../src/shared/program-format";
import { type CellInfo, type CellValue, HeaderNotFoundError } from "../src/shared/sheet-cells";
import { keptWords } from "../src/shared/undo/words";
import { findColumn } from "../src/shared/write-path/columns";
import { WriteRefused } from "../src/shared/write-path/run";
import { cashRun, filled, type Over } from "./helpers/cash-log";
import { cashLine } from "./helpers/finance-sheets";
import { DEMO_PROGRAM } from "./helpers/log-rows";

const text = (t: string): CellValue => ({ kind: "text", text: t });
const CHIP_URI = "https://drive.google.com/file/d/demo-receipt/view";
const OVER: Over[] = ["the view", "the sheet alone"];

/** Stored in the log for good: a change here loses every cash change already logged. */
const NAMES = ["Date", "Vendor", "Amount", "Category", "Details", "Balance", "Receipt"];

const FIRST = () => cashLine("05.01.2027", "Demo Bank", "€80.00", "CASH WITHDRAW", "", "€80.00");
const SECOND = () => cashLine("09.01.2027", "Demo Kiosk", "€8.00", "", "CASH PAYMENT drinks", "€72.00", "N/A");
/** A new year's first line: no amount yet. */
const OPENING = () => cashLine("01.01.2027", "", "", "", "CASH CARRIED OVER", "€0.00");

/** What a person's added column does to every line. */
const addColumn = (grid: CellInfo[][], at: number) => grid.forEach((row) => row.splice(at, 0, cell("")));

describe.each(OVER)("a write to the Cash tab, over %s", (over) => {
  it("to a later line's balance is undone there, when the first line's amount and balance are equal", async () => {
    const run = await cashRun([FIRST(), cashLine("09.01.2027", "Demo Bank", "€100.00", "CASH WITHDRAW")], over);
    const before = filled(run.grid);
    await run.write(1, 5, text("€100.00"));

    const plan = await run.plan();
    expect(plan.kept).toEqual([]);
    expect(plan.steps).toMatchObject([{ kind: "cell", tab: run.name, row: 1, col: 5, column: "Balance" }]);
    await run.undo(plan);
    expect(filled(run.grid)).toEqual(before);
  });

  it.each<[string, () => CellInfo[][]]>([
    ["an empty tab", () => []],
    ["only an opening line", () => [OPENING()]],
    ["lines", () => [FIRST(), SECOND()]],
  ])("logs each column's own name on a tab with %s", async (_what, lines) => {
    const run = await cashRun(lines(), over);
    const row = run.grid.length;
    const values = ["10.01.2027", "Demo Shop", "€5.00", "Groceries", "CASH PAYMENT", "€67.00", "N/A"];
    await run.sheets.writeCells(
      run.sheetId,
      values.map((v, col) => ({ row, col, value: text(v) })),
    );
    const rows = await run.cellRows();
    expect(rows.map((r) => [r.tab, r.row, r.column, r.newValue])).toEqual(
      values.map((v, i) => [run.name, row + 1, NAMES[i], v]),
    );
    const plan = await run.plan();
    expect(plan.steps.map((s) => s.kind === "cell" && [s.row, s.col])).toEqual(values.map((_, col) => [row, col]));
  });

  it("is found again after the opening line gets its amount, by hand", async () => {
    const run = await cashRun([OPENING(), SECOND()], over);
    await run.write(1, 2, text("€9.00"));
    run.grid[0]![2] = cell("€72.00", 72);
    run.grid[0]![5] = cell("€72.00", 72);

    const plan = await run.plan();
    expect(plan.steps).toMatchObject([{ row: 1, col: 2, column: "Amount", value: { kind: "text", text: "€8.00" } }]);
  });

  it("that empties a cell at the right edge is undone, though the tab now reads narrower", async () => {
    const run = await cashRun([cashLine("05.01.2027", "Demo Kiosk", "€8.00", "", "", "", "N/A")], over);
    await run.write(0, 6, { kind: "clear" });
    // Google leaves off the empty cells at a row's right.
    run.grid[0]!.length = 3;

    const plan = await run.plan();
    expect(plan.kept).toEqual([]);
    expect(plan.steps).toMatchObject([{ row: 0, col: 6, column: "Receipt", value: { kind: "text", text: "N/A" } }]);
  });
});

describe("a batch that writes below a tab's last line", () => {
  // The rows between aren't there yet, on the Cash tab or on any other.
  it.each([
    ["Cash", "Balance"],
    ["(1) January 2027", "Receipt"],
  ])("is logged on %s under %s", async (title, name) => {
    const run = await cashRun([FIRST()]);
    const { sheetId } = run.finance.tab(title);
    const rows = [{ values: [{ userEnteredValue: { stringValue: "8.40" } }] }];
    const start = { sheetId, rowIndex: 5, columnIndex: 5 };
    await run.sheets.batchUpdate([{ updateCells: { start, rows, fields: "userEnteredValue" } }]);
    expect((await run.cellRows()).map((r) => [r.tab, r.row, r.column])).toEqual([[title, 6, name]]);
  });

  it("may give the balance as a formula", async () => {
    const run = await cashRun([FIRST()]);
    const formulaValue = "=SUM(F1,-C2)";
    const start = { sheetId: run.sheetId, rowIndex: 1, columnIndex: 5 };
    const rows = [{ values: [{ userEnteredValue: { formulaValue } }] }];
    // The fake sheet can't work the formula out, and says so once the write path has let it through and logged it.
    await expect(
      run.sheets.batchUpdate([{ updateCells: { start, rows, fields: "userEnteredValue" } }]),
    ).rejects.toThrow("The fake sheet can't work out the formula");
    // The second row: the write failed, and the cell is empty.
    expect((await run.cellRows()).map((r) => [r.column, r.newValue])).toEqual([
      ["Balance", formulaValue],
      ["Balance", ""],
    ]);
  });
});

describe("a column a person added", () => {
  // Each place, and the first cell in reading order that is out of place then.
  const PLACES: [number, string][] = [
    [0, "B1 is a date"],
    [1, "C1 isn't an amount"],
    [2, "D1 is an amount"],
    [3, "G1 is an amount"],
    [4, "G1 is an amount"],
    [5, "G1 is an amount"],
    [6, "H2 isn't empty"],
  ];

  it.each(PLACES)("before column number %i: a write is refused, saying %s, and nothing is logged", async (at, why) => {
    const run = await cashRun([FIRST(), SECOND()], "the view");
    addColumn(run.grid, at);
    const before = filled(run.grid);

    const refused = run.sheets.writeCells(run.sheetId, [{ row: 2, col: 1, value: text("Demo Shop") }]);
    await expect(refused).rejects.toThrow(
      new RegExp(
        `^Can't write to the Cash 2027 tab: Its columns don't look right\\. ${why}, but [^.]+\\. ` +
          "Ask support to look for a column that was added or removed, or to correct that cell\\.$",
      ),
    );
    // The problem report knows a changed layout by this class.
    await expect(refused).rejects.toBeInstanceOf(HeaderNotFoundError);
    expect(await run.changeRows()).toEqual([]);
    expect(filled(run.grid)).toEqual(before);
  });

  it.each(PLACES)(
    "before column number %i: an older change is kept, saying %s, and undone once it's gone",
    async (at, why) => {
      const run = await cashRun([FIRST(), SECOND()], "the view");
      const before = filled(run.grid);
      await run.write(1, 5, text("€80.00"));
      addColumn(run.grid, at);

      const kept = await run.plan();
      expect(kept.steps).toEqual([]);
      expect(kept.kept.map((k) => keptWords(k.reason, DEMO_PROGRAM))).toEqual([
        expect.stringMatching(new RegExp(`^Can't find the Balance column: ${why}, but [\\x20-\\x7e]+$`)),
      ]);

      run.grid.forEach((row) => row.splice(at, 1));
      await run.undo(await run.plan());
      expect(filled(run.grid)).toEqual(before);
    },
  );

  it.each(PLACES)("before column number %i: no name finds a column", (at) => {
    const grid = [FIRST(), SECOND()];
    expect(NAMES.map((name) => findColumn("Cash", grid, 1, name))).toEqual([0, 1, 2, 3, 4, 5, 6]);
    addColumn(grid, at);
    expect(NAMES.map((name) => findColumn("Cash", grid, 1, name))).toEqual(NAMES.map(() => null));
  });

  it("refuses a batch too, before anything is logged or written", async () => {
    const run = await cashRun([FIRST(), SECOND()]);
    addColumn(run.grid, 3);
    const before = filled(run.grid);
    const rows = [{ values: [{ userEnteredValue: { stringValue: "10.01.2027" } }] }];
    for (const request of [
      { appendCells: { sheetId: run.sheetId, rows, fields: "userEnteredValue" } },
      { updateCells: { start: { sheetId: run.sheetId, rowIndex: 4 }, rows, fields: "userEnteredValue" } },
    ]) {
      await expect(run.sheets.batchUpdate([request])).rejects.toThrow("G1 is an amount, but column G is for Receipt");
    }
    expect(await run.changeRows()).toEqual([]);
    expect(filled(run.grid)).toEqual(before);
  });
});

describe("a column a person removed, on a tab with no receipts yet", () => {
  const lines = () => [FIRST(), SECOND().slice(0, 6)];

  it.each([
    ["Date", 0],
    ["Vendor", 1],
    ["Amount", 2],
    ["Category", 3],
    ["Details", 4],
  ])("%s: a write is refused, and an older change is kept", async (_name, at) => {
    const run = await cashRun(lines());
    await run.write(1, 5, { kind: "clear" });
    run.grid.forEach((row) => row.splice(at, 1));

    const plan = await run.plan();
    expect(plan.steps).toEqual([]);
    expect(plan.kept.map((k) => k.reason.kind)).toEqual(["column not found"]);
    await expect(run.write(1, 5, text("€72.00"))).rejects.toThrow("don't look right");
  });
});

describe("a write that would itself look like a moved column", () => {
  it.each<[string, number, CellValue, string]>([
    ["a date in Vendor", 1, text("09.01.2027"), "B3 would be a date"],
    ["words in Amount", 2, text("eight euros"), "C3 wouldn't be an amount"],
    ["an amount in Category", 3, text("€8.00"), "D3 would be an amount"],
    ["a whole number in Category, which may show as money", 3, { kind: "number", value: 8 }, "D3 would be an amount"],
    ["nothing but an amount in Details", 4, text("€8.00"), "E3 would be an amount"],
    ["a chip in Balance", 5, { kind: "fileChip", uri: CHIP_URI }, "F3 wouldn't be an amount"],
    ["an amount in Receipt", 6, { kind: "number", value: 8.4 }, "G3 would be an amount"],
    ["anything past Receipt", 7, text("a note"), "H3 wouldn't be empty"],
  ])("is refused, since no later write or undo could then trust the columns: %s", async (_what, col, value, why) => {
    const run = await cashRun([FIRST(), SECOND()]);
    const before = filled(run.grid);
    const refused = run.sheets.writeCells(run.sheetId, [{ row: 2, col, value }]);
    await expect(refused).rejects.toBeInstanceOf(WriteRefused);
    await expect(refused).rejects.toThrow(`Can't write that to the Cash tab: ${why}`);
    expect(await run.changeRows()).toEqual([]);
    expect(filled(run.grid)).toEqual(before);
  });

  it("is refused in a batch too", async () => {
    const run = await cashRun([FIRST()]);
    const rows = [{ values: [{}, { userEnteredValue: { stringValue: "09.01.2027" } }] }];
    await expect(
      run.sheets.batchUpdate([{ appendCells: { sheetId: run.sheetId, rows, fields: "userEnteredValue" } }]),
    ).rejects.toThrow("Can't write that to the Cash tab: B2 would be a date");
    expect(await run.changeRows()).toEqual([]);
  });

  const CHIP: sheets_v4.Schema$CellData = {
    userEnteredValue: { stringValue: "@" },
    chipRuns: [{ startIndex: 0, chip: { richLinkProperties: { uri: CHIP_URI } } }],
  };
  const NUMBER: sheets_v4.Schema$CellData = { userEnteredValue: { numberValue: 8 } };
  it.each<[string, number, sheets_v4.Schema$CellData, string]>([
    ["a chip in Amount", 2, CHIP, "C2 wouldn't be an amount"],
    ["a chip in Balance", 5, CHIP, "F2 wouldn't be an amount"],
    ["a whole number in Category", 3, NUMBER, "D2 would be an amount"],
  ])("is refused in a batch, appended or not: %s", async (_what, col, data, why) => {
    const run = await cashRun([FIRST()]);
    const { sheetId } = run;
    const fields = "userEnteredValue,chipRuns";
    const start = { sheetId, rowIndex: 1, columnIndex: col };
    const line = [...Array.from({ length: col }, () => ({})), data];
    for (const request of [
      { updateCells: { start, rows: [{ values: [data] }], fields } },
      { appendCells: { sheetId, rows: [{ values: line }], fields } },
    ]) {
      await expect(run.sheets.batchUpdate([request])).rejects.toThrow(why);
    }
    expect(await run.changeRows()).toEqual([]);
  });

  it("isn't one when a batch puts the chip in Receipt", async () => {
    const run = await cashRun([FIRST()]);
    const start = { sheetId: run.sheetId, rowIndex: 0, columnIndex: 6 };
    const fields = "userEnteredValue,chipRuns";
    await run.sheets.batchUpdate([{ updateCells: { start, rows: [{ values: [CHIP] }], fields } }]);
    expect(run.grid[0]![6]!.chipUris).toEqual([CHIP_URI]);
  });
});

describe("what a Cash tab may hold where it is", () => {
  it.each<[string, CellInfo[]]>([
    ["numbers in the sheet's formats", [cell("05.01.2027", 46392), cell("Demo"), cell("€8.00", 8), cell("")]],
    ["a vendor that is a number", cashLine("05.01.2027", "4242", "€8.00")],
    ["a vendor typed as a number", [cell("05.01.2027"), cell("4242", 4242), cell("€8.00")]],
    ["a foreign amount in Details", cashLine("05.01.2027", "Demo Shop", "€8.00", "", "USD 9.10", "€72.00")],
    ["another program's money", cashLine("05.01.2027", "Demo Shop", "8,40 kr", "", "", "CHF 1'072.00")],
    ["a zero balance shown as a dash", cashLine("05.01.2027", "Demo Shop", "€8.00", "", "", "€ -")],
    ["words for a date", cashLine("early January", "Demo Shop", "€8.00")],
    ["a receipt's chip", [...cashLine().slice(0, 6), cell("Demo.pdf", { chipUris: [CHIP_URI] })]],
    ["a receipt's link", [...cashLine().slice(0, 6), cell("Demo_€8.40_05.01.2027.pdf", { links: [CHIP_URI] })]],
  ])("%s", async (_what, line) => {
    const run = await cashRun([line, cashLine("20.01.2027", "Demo Office", "€1.00")]);
    await run.write(1, 4, text("CARD FEE"));
    expect((await run.cellRows()).map((r) => r.column)).toEqual(["Details"]);
    expect((await run.plan()).steps).toMatchObject([{ row: 1, col: 4 }]);
  });

  // Every shape of the four parts a Money format has: before, between, the decimal mark, after.
  const AROUND = ["", "€", "$ ", "CHF ", "FCFA ", "US dollars ", "(", "+"];
  const EXAMPLES = AROUND.flatMap((before) =>
    ["", " €", " kr", " FCFA", " złoty polski", ")", " euros,"].flatMap((after) =>
      ["", " ", "\u00a0", ",", ".", "'", "-"].flatMap((between) =>
        [".", ","].map((mark) => `${before}1${between}234${mark}56${after}`),
      ),
    ),
  );
  const FORMATS = EXAMPLES.flatMap((example) => parseMoneyFormat(example) ?? []);

  it("money in every format a program may set, in Amount and Balance", () => {
    expect(FORMATS.length).toBeGreaterThan(500);
    for (const format of FORMATS) {
      for (const cents of [0, 5, 800, 123456, -123456789, 202712]) {
        const shown = formatMoneyIn(format, cents);
        const line = cashLine("05.01.2027", "Demo Kiosk", shown, "", "", shown);
        expect([shown, cashCellOutOfPlace([line])]).toEqual([shown, null]);
      }
    }
  });

  it("but not a vendor or a note in Amount, though it holds a number", () => {
    for (const words of ["Demo Kiosk 24", "CASH PAYMENT", "Invoice 12 of 05.01.2027", "Kiosk 8.4"]) {
      const line = cashLine("05.01.2027", "Demo Kiosk", words);
      expect([words, cashCellOutOfPlace([line])]).toEqual([words, { row: 0, col: 2, what: "not an amount" }]);
    }
  });
});

describe("the sandbox's log check", () => {
  it("finds a cash write's row by the same name", async () => {
    const run = await cashRun([FIRST(), SECOND()]);
    const before = await snapshotSheet(run.finance);
    await run.write(2, 5, text("€72.00"));
    const [logged] = await run.cellRows();
    const row: Partial<Record<(typeof LOG_COLUMNS)[number], string>> = {
      Kind: "cell",
      Where: "Finance sheet",
      Tab: logged!.tab,
      Row: String(logged!.row),
      Column: logged!.column,
    };
    const coverage = checkCoverage(before, await snapshotSheet(run.finance), [LOG_COLUMNS.map((c) => row[c] ?? "")]);
    expect(coverage).toEqual({ changed: 1, unlogged: [], tabsUnlogged: [] });
  });
});
