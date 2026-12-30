// `Row is` on the Cash tab (#440): what the log says for a line, and that undo finds the line by it after a person added,
// removed or moved others. Where the words don't name one line, undo keeps the change and says so. Synthetic data only.

import type { sheets_v4 } from "googleapis/build/src/apis/sheets/v4";
import { describe, expect, it } from "vitest";
import { cell } from "../src/sandbox/fakes/sheets";
import { toSheetsSerial } from "../src/shared/dates";
import type { CellInfo, CellValue, CellWrite } from "../src/shared/sheet-cells";
import { changeWords } from "../src/shared/undo/words";
import { type CashRun, cashRun, filled } from "./helpers/cash-log";
import { cashLine } from "./helpers/finance-sheets";
import { DEMO_PROGRAM } from "./helpers/log-rows";

const text = (t: string): CellValue => ({ kind: "text", text: t });
const CLEAR: CellValue = { kind: "clear" };

const FIRST = () => cashLine("05.01.2027", "Demo Bank", "€80.00", "CASH WITHDRAW", "", "€80.00");
const KIOSK = () => cashLine("09.01.2027", "Demo Kiosk", "€8.00", "", "CASH PAYMENT drinks", "€72.00");
const BAKERY = () => cashLine("09.01.2027", "Demo Bakery", "€8.00", "", "CASH PAYMENT", "€72.00", "N/A");
const OPENING = () => cashLine("01.01.2027", "", "", "", "CASH CARRIED OVER", "€0.00");

/** Writes a new line's Date, Vendor and Amount, and its Receipt, as one change. */
const newLine = (row: number, date: CellValue, vendor: CellValue, amount: CellValue): CellWrite[] =>
  [date, vendor, amount].map((value, col) => ({ row, col, value })).concat({ row, col: 6, value: text("N/A") });

/** `Row is` of each row the Cash tab logged. */
const rowsIs = async (run: CashRun): Promise<string[]> =>
  (await run.log()).rows.filter((r) => r.tab === run.name).map((r) => r.rowIs);

describe("what `Row is` holds for a cash line", () => {
  it.each<[string, () => CellInfo[][], number, number, CellValue, string]>([
    ["a line there already", () => [FIRST(), KIOSK()], 1, 6, text("N/A"), "09.01.2027 · Demo Kiosk · €8.00"],
    ["the tab's first line", () => [FIRST(), KIOSK()], 0, 4, text("a note"), "05.01.2027 · Demo Bank · €80.00"],
    ["a word that changes, as it was", () => [KIOSK()], 0, 2, text("€9.00"), "09.01.2027 · Demo Kiosk · €8.00"],
    ["a word that is cleared, as it was", () => [KIOSK()], 0, 1, CLEAR, "09.01.2027 · Demo Kiosk · €8.00"],
    ["a word that was empty, as written", () => [OPENING()], 0, 2, text("€9.00"), "01.01.2027 ·  · €9.00"],
    ["the opening line", () => [OPENING(), KIOSK()], 0, 5, text("€5.00"), "01.01.2027 ·  · "],
    ["no date", () => [cashLine("", "Demo Kiosk", "€8.00")], 0, 6, text("N/A"), " · Demo Kiosk · €8.00"],
    ["no vendor", () => [cashLine("09.01.2027", "", "€8.00")], 0, 6, text("N/A"), "09.01.2027 ·  · €8.00"],
    ["no amount", () => [cashLine("09.01.2027", "Demo Kiosk")], 0, 6, text("N/A"), "09.01.2027 · Demo Kiosk · "],
    ["none of the three", () => [cashLine("", "", "", "", "a note")], 0, 6, text("N/A"), ""],
    ["a line another shares all three with", () => [KIOSK(), FIRST(), KIOSK()], 2, 6, text("N/A"), ""],
    [
      "one that shares them once written",
      () => [KIOSK(), cashLine("09.01.2027", "Demo Kiosk", "€9.00")],
      1,
      2,
      text("€8.00"),
      "",
    ],
    [
      "one that shared them until written",
      () => [KIOSK(), KIOSK()],
      1,
      2,
      text("€9.00"),
      "09.01.2027 · Demo Kiosk · €8.00",
    ],
  ])("%s", async (_what, lines, row, col, value, rowIs) => {
    const run = await cashRun(lines());
    await run.write(row, col, value);
    expect(await rowsIs(run)).toEqual([rowIs]);
  });

  it("a new line whose own write fills all three: what it writes, on every row", async () => {
    const run = await cashRun([FIRST()]);
    await run.sheets.writeCells(run.sheetId, newLine(1, text("10.01.2027"), text("Demo Shop"), text("€5.00")));
    expect(await rowsIs(run)).toEqual(Array(4).fill("10.01.2027 · Demo Shop · €5.00"));
  });

  it("a new line written as numbers: the date as a date, the amount as the number, before the sheet formats it", async () => {
    const run = await cashRun([FIRST()]);
    const date: CellValue = { kind: "number", value: toSheetsSerial({ year: 2027, month: 1, day: 10 }) };
    await run.sheets.writeCells(run.sheetId, newLine(1, date, text("Demo Shop"), { kind: "number", value: 5 }));
    expect(new Set(await rowsIs(run))).toEqual(new Set(["10.01.2027 · Demo Shop · 5"]));
  });

  const CELLS: sheets_v4.Schema$CellData[] = [
    {
      userEnteredValue: { numberValue: toSheetsSerial({ year: 2027, month: 1, day: 10 }) },
      userEnteredFormat: { numberFormat: { type: "DATE" } },
    },
    { userEnteredValue: { stringValue: "Demo Shop" } },
    { userEnteredValue: { numberValue: 5 }, userEnteredFormat: { numberFormat: { type: "CURRENCY" } } },
  ];
  const fields = "userEnteredValue,userEnteredFormat.numberFormat";
  it.each<[string, (sheetId: number) => sheets_v4.Schema$Request]>([
    ["appended", (sheetId) => ({ appendCells: { sheetId, rows: [{ values: CELLS }], fields } })],
    [
      "written cell by cell",
      (sheetId) => ({ updateCells: { start: { sheetId, rowIndex: 1 }, rows: [{ values: CELLS }], fields } }),
    ],
  ])("a batch's new line, %s: the whole line's words on every row", async (_how, request) => {
    const run = await cashRun([FIRST()]);
    await run.sheets.batchUpdate([request(run.sheetId)]);
    expect(await rowsIs(run)).toEqual(Array(3).fill("10.01.2027 · Demo Shop · €5.00"));
  });

  it("two new lines that share all three: neither has any", async () => {
    const run = await cashRun([FIRST()]);
    const [date, vendor, amount] = [text("10.01.2027"), text("Demo Shop"), text("€5.00")];
    await run.sheets.writeCells(
      run.sheetId,
      [1, 2].flatMap((row) => newLine(row, date, vendor, amount)),
    );
    expect(new Set(await rowsIs(run))).toEqual(new Set([""]));
  });

  it("a write refused for a filled cell doesn't count: the line still shares its words", async () => {
    const run = await cashRun([KIOSK(), KIOSK()]);
    await run.sheets.writeCells(run.sheetId, [
      { row: 1, col: 2, value: text("€9.00") },
      { row: 1, col: 6, value: text("N/A") },
    ]);
    expect(run.ports.refused()).toMatchObject([{ row: 2, column: "Amount" }]);
    expect(await rowsIs(run)).toEqual([""]);
  });

  it("a number and a text that show one amount are one word", async () => {
    const numbered = [cell("09.01.2027"), cell("Demo Kiosk"), cell("€8.00", 8)];
    const run = await cashRun([KIOSK(), numbered]);
    await run.write(1, 6, text("N/A"));
    expect(await rowsIs(run)).toEqual([""]);
  });

  it("names the line in the undo's words", async () => {
    const run = await cashRun([FIRST(), KIOSK()]);
    await run.write(1, 6, text("N/A"));
    const [change] = [...(await run.log()).changes.values()];
    expect(changeWords(change!, DEMO_PROGRAM)).toBe("Marked Demo Kiosk, 09.01.2027, €8.00 as needing no receipt");
  });
});

describe("undo of a cash change, after a person", () => {
  const kept = async (run: CashRun) => {
    const plan = await run.plan();
    expect(plan.steps).toEqual([]);
    return plan.kept.map((k) => k.reason.kind);
  };

  it.each<[string, (grid: CellInfo[][]) => void, number]>([
    ["added a line above that shows the same value", (g) => g.splice(1, 0, BAKERY()), 2],
    ["added a line below that shows the same value", (g) => g.splice(2, 0, BAKERY()), 1],
    ["removed the line above", (g) => g.splice(0, 1), 0],
    ["moved the line up", (g) => g.unshift(...g.splice(1, 1)), 0],
  ])("%s, clears the line it wrote", async (_what, edit, row) => {
    const run = await cashRun([FIRST(), KIOSK()]);
    await run.write(1, 6, text("N/A"));
    const line = run.grid[1]!;
    edit(run.grid);
    const others = structuredClone(run.grid.filter((l) => l !== line));

    const plan = await run.plan();
    expect(plan.kept).toEqual([]);
    expect(plan.steps).toMatchObject([{ row, col: 6 }]);
    await run.undo(plan);
    expect(line[6]!.text).toBe("");
    expect(run.grid.filter((l) => l !== line)).toEqual(others);
  });

  it("moved a line the change made, clears it where it is now", async () => {
    const run = await cashRun([FIRST(), KIOSK()]);
    await run.sheets.writeCells(run.sheetId, newLine(2, text("10.01.2027"), text("Demo Shop"), text("€5.00")));
    run.grid.splice(1, 0, BAKERY());
    const before = filled([FIRST(), BAKERY(), KIOSK()]);

    const plan = await run.plan();
    expect(plan.steps.map((s) => s.kind === "cell" && [s.row, s.col])).toEqual([0, 1, 2, 6].map((col) => [3, col]));
    await run.undo(plan);
    expect(filled(run.grid)).toEqual(before);
  });

  it("removed the line, keeps the change", async () => {
    const run = await cashRun([FIRST(), KIOSK(), BAKERY()]);
    await run.write(1, 6, text("N/A"));
    run.grid.splice(1, 1);
    expect(await kept(run)).toEqual(["row not found"]);
  });

  it("added a line that shares all three, keeps the change: it can't tell which", async () => {
    const run = await cashRun([FIRST(), KIOSK()]);
    await run.write(1, 6, text("N/A"));
    run.grid.splice(1, 0, KIOSK());
    expect(await kept(run)).toEqual(["row not certain"]);
  });

  it("removed one of two lines that shared all three when it was written, keeps the change", async () => {
    // The line left may be the other one, and it shows the same value.
    const twin = [...KIOSK().slice(0, 6), cell("N/A")];
    const run = await cashRun([FIRST(), twin, KIOSK()]);
    await run.write(2, 6, text("N/A"));
    run.grid.splice(2, 1);
    expect(await kept(run)).toEqual(["row not certain"]);
  });

  it("left a line with none of the three as it was, keeps the change", async () => {
    const run = await cashRun([FIRST(), cashLine("", "", "", "", "a note")]);
    await run.write(1, 6, text("N/A"));
    expect(await kept(run)).toEqual(["row not certain"]);
  });

  it("changed a word the change wrote, keeps the whole change", async () => {
    const run = await cashRun([FIRST()]);
    await run.sheets.writeCells(run.sheetId, newLine(1, text("10.01.2027"), text("Demo Shop"), text("€5.00")));
    run.grid[1]![2] = cell("€6.00");
    expect(await kept(run)).toEqual(["changed by hand"]);
  });
});

describe("undo of several cash changes to one line", () => {
  it("names the later change when it rewrote a word the older one wrote", async () => {
    const run = await cashRun([FIRST()]);
    await run.sheets.writeCells(run.sheetId, newLine(1, text("10.01.2027"), text("Demo Shop"), text("€5.00")));
    await run.write(1, 2, text("€6.00"));
    const [older] = [...(await run.log()).changes.values()];
    const plan = await run.plan([older!]);
    expect(plan.steps).toEqual([]);
    expect(plan.kept.map((k) => k.reason.kind)).toEqual(["changed by a later change"]);
  });

  it("keeps the older one when a later change reworded its line and another line took the words", async () => {
    const run = await cashRun([KIOSK()]);
    await run.write(0, 6, text("N/A"));
    await run.write(0, 2, text("€9.00"));
    await run.sheets.writeCells(run.sheetId, newLine(1, text("09.01.2027"), text("Demo Kiosk"), text("€8.00")));
    const [older] = [...(await run.log()).changes.values()];
    const plan = await run.plan([older!]);
    expect(plan.steps).toEqual([]);
    expect(plan.kept.map((k) => k.reason)).toMatchObject([
      { kind: "changed by a later change", row: { column: "Amount" } },
    ]);
  });

  it("keeps it too when the older one made the line", async () => {
    const run = await cashRun([FIRST()]);
    await run.sheets.writeCells(run.sheetId, newLine(1, text("09.01.2027"), text("Demo Bakery"), text("€8.00")));
    const made = [...(await run.log()).changes.values()].at(-1)!;
    await run.write(1, 1, text("Demo Shop"));
    await run.write(2, 0, text("09.01.2027"));
    await run.write(2, 1, text("Demo Bakery"));
    await run.write(2, 2, text("€8.00"));
    await run.write(2, 6, text("N/A"));
    const plan = await run.plan([made]);
    expect(plan.steps).toEqual([]);
    expect(plan.kept.map((k) => k.reason.kind)).toEqual(["changed by a later change"]);
  });

  it("undoes the older one once the later one that reworded its line is undone, now or before", async () => {
    const run = await cashRun([FIRST(), KIOSK()]);
    const before = filled(run.grid);
    await run.write(1, 6, text("N/A"));
    await run.write(1, 2, text("€9.00"));
    const together = await run.plan();
    expect(together.kept).toEqual([]);
    expect(together.steps).toHaveLength(2);
    await run.undo(together);
    expect(filled(run.grid)).toEqual(before);
  });

  it("finds the older one's line by the amount the newer one puts back, a number the sheet formats", async () => {
    const line = [...KIOSK().slice(0, 2), cell("€8.00", 8)];
    const run = await cashRun([FIRST(), line]);
    const before = filled(run.grid);
    await run.write(1, 6, text("N/A"));
    await run.write(1, 2, { kind: "number", value: 9 });
    expect(run.grid[1]![2]!.text).toBe("€9.00");

    const plan = await run.plan();
    expect(plan.kept).toEqual([]);
    expect(plan.steps).toMatchObject([
      { row: 1, col: 2, value: { kind: "number", value: 8 }, showed: "€8.00" },
      { row: 1, col: 6, value: CLEAR },
    ]);
    await run.undo(plan);
    expect(filled(run.grid)).toEqual(before);
  });

  it("doesn't take another line for the older one's, though they differ by that amount only", async () => {
    const line = (amount: string, n: number) => [...KIOSK().slice(0, 2), cell(amount, n)];
    const run = await cashRun([line("€8.00", 8), line("€7.00", 7)]);
    await run.write(0, 6, text("N/A"));
    await run.write(1, 2, { kind: "number", value: 6 });
    // The first line goes, and the second shows the same receipt.
    run.grid.splice(0, 1);
    run.grid[0]![6] = cell("N/A");

    const plan = await run.plan();
    expect(plan.steps).toMatchObject([{ row: 0, col: 2, value: { kind: "number", value: 7 } }]);
    expect(plan.kept.map((k) => k.reason.kind)).toEqual(["row not found"]);
  });
});
