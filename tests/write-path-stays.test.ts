// Cells a change names and doesn't write (`stays`): the write path compares them just before a write to their tab, so a
// row or a column that moved gets nobody else's change, and logs the ones undo needs. A write that names none, as every
// tool's does, looks only at the cells it writes. On the fakes; synthetic data.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { SpreadsheetTarget } from "../src/shared/config";
import { type CellInfo, type CellWrite, buildUpdateCellsRequest } from "../src/shared/sheet-cells";
import { adminOverwrite, type SeenCell } from "../src/shared/write-path/admin-overwrite";
import { withLog, WriteRefused } from "../src/shared/write-path/run";
import { fakePorts } from "../src/sandbox/fakes/ports";
import { cell } from "../src/sandbox/fakes/sheets";
import { DEMO_PERSON, DEMO_PROGRAM, DEMO_RUN, demoContext, logRows, toolSpreadsheetIn } from "./helpers/log-rows";
import { REPO_ROOT, sourceFiles } from "./helpers/source-imports";

const FINANCE: SpreadsheetTarget = { id: "demo-test-copy", isProduction: false, label: "the test copy" };
const OCTOBER = "(10) October 2026";
const CATEGORY = 3;
const WHY = "Category from the vendor rule: EXAMPLE";

const line = (date: string, vendor: string, amount: string) => [date, vendor, amount, "", "", ""].map((t) => cell(t));

async function setUp() {
  const fakes = fakePorts(DEMO_PROGRAM, { now: new Date("2026-11-14T14:20:05.000Z"), person: DEMO_PERSON });
  const { toolFolder, tool } = await toolSpreadsheetIn(fakes);
  const finance = fakes.sheet(FINANCE.id);
  const { sheetId } = await finance.addMonth(OCTOBER, [
    line("01.10.2026", "Demo Shop", "€12.50"),
    line("02.10.2026", "Demo Market", "€7.20"),
    line("03.10.2026", "Demo Cafe", "€4.10"),
  ]);
  const rules = await fakes
    .sheet(tool.id)
    .addTab("Vendors", [
      ["Bank text", "Vendor", "Off"].map((t) => cell(t)),
      [cell("DEMO SHOP"), cell("Demo Shop"), cell("")],
      [cell("2024", 2024), cell("Demo Year"), cell("")],
    ]);
  const logged = withLog(fakes, demoContext(tool));
  const { grid } = finance.tab(OCTOBER);
  const seen = (row: number, cols: number[], stays?: SeenCell["stays"]): SeenCell[] =>
    cols.map((col) => ({ tab: OCTOBER, row, col, seen: grid[row]?.[col]?.text ?? "", ...(stays && { stays }) }));
  /** A line's date, vendor and amount, and the header cells over them and the Category. */
  const words = (row: number) => seen(row, [0, 1, 2], "compared");
  const headers = seen(0, [0, 1, 2, CATEGORY], "compared");
  const rows = async () => (await logRows(fakes, toolFolder)).filter((r) => r.Kind === "cell");
  const categories = () => finance.tab(OCTOBER).grid.map((r) => r[CATEGORY]?.text ?? "");
  return {
    fakes,
    logged,
    sheet: await logged.openSheets(FINANCE),
    toolSheet: await logged.openSheets(tool),
    ruleGrid: () => fakes.sheet(tool.id).tab("Vendors").grid,
    rulesId: rules.sheetId,
    sheetId,
    grid,
    words,
    headers,
    rows,
    categories,
  };
}
const fill = (row: number, text = "Books"): CellWrite => ({ row, col: CATEGORY, value: { kind: "text", text } });
const SINCE = "changed since you looked";

describe("lines written together, a Change each (`seeing`)", () => {
  it("each joins the Change its cell was assigned, with one read before and one after", async () => {
    const { fakes, logged, sheet, sheetId, words, headers, rows } = await setUp();
    for (const row of [1, 2]) logged.assign(`line ${row}`, WHY, { cells: [{ tab: OCTOBER, row }] });
    const seen = adminOverwrite([...headers, ...words(1), ...words(2)]);

    await logged.seeing(seen, () => sheet.writeCells(sheetId, [fill(1), fill(2)]));

    expect((await rows()).map((r) => [r.Row, r.Change, r.Why])).toEqual([
      ["2", `${DEMO_RUN}-1`, WHY],
      ["3", `${DEMO_RUN}-2`, WHY],
    ]);
    expect(fakes.sheet(FINANCE.id).reads.get(OCTOBER)).toBe(2);
  });

  it("leaves a line whose own words changed alone, and writes the others", async () => {
    const { logged, sheet, sheetId, grid, words, headers, rows, categories } = await setUp();
    const seen = adminOverwrite([...headers, ...words(1), ...words(2)]);
    grid[1]![1] = cell("Demo Shop Two");

    await logged.seeing(seen, () => sheet.writeCells(sheetId, [fill(1), fill(2)]));

    expect(categories()).toEqual(["Category", "", "Books", ""]);
    expect(logged.refused()).toEqual([
      { where: "Finance sheet", tab: OCTOBER, row: 2, column: "Category", reason: SINCE },
    ]);
    expect(await rows()).toHaveLength(1);
  });

  it.each<[string, (grid: CellInfo[][]) => void]>([
    ["a header cell that changed", (g) => void (g[0]![CATEGORY] = cell("Notes"))],
    ["a column put in", (g) => g.forEach((r, i) => r.splice(CATEGORY, 0, cell(i === 0 ? "Notes" : "")))],
  ])("writes none of them for %s", async (_what, move) => {
    const { logged, sheet, sheetId, grid, words, headers, rows } = await setUp();
    const seen = adminOverwrite([...headers, ...words(1), ...words(2)]);
    move(grid);
    const before = structuredClone(grid);

    await logged.seeing(seen, () => sheet.writeCells(sheetId, [fill(1), fill(2)]));

    expect([grid, await rows()]).toEqual([before, []]);
    expect(logged.refused().map((r) => [r.row, r.reason])).toEqual([
      [2, SINCE],
      [3, SINCE],
    ]);
  });

  it("gives no leave to change a filled cell, and is over once its body is", async () => {
    const { logged, sheet, sheetId, grid, words, categories } = await setUp();
    grid[1]![CATEGORY] = cell("Travel");
    const seen = adminOverwrite(words(1));
    await logged.seeing(seen, () => sheet.writeCells(sheetId, [fill(1)]));
    expect(logged.refused().map((r) => r.reason)).toEqual(["filled"]);

    grid[2]![1] = cell("Moved");
    await sheet.writeCells(sheetId, [fill(2)]);
    expect(categories()).toEqual(["Category", "Travel", "Books", ""]);
  });

  it("isn't put inside a keyed change, which names its own cells", async () => {
    const { logged, words } = await setUp();
    const inside = logged.under("k", WHY, () => logged.seeing(adminOverwrite(words(1)), async () => {}));
    await expect(inside).rejects.toThrow("A keyed change names its own cells");
  });
});

describe("a cell named as holding nothing (`holdsNothing`)", () => {
  const toFill = (row: number): SeenCell => ({ tab: OCTOBER, row, col: CATEGORY, seen: "", holdsNothing: true });
  const HELD: [string, CellInfo][] = [
    ["the start of the text", cell("Boo")],
    ["a formula that shows nothing", cell("", { formula: true })],
    ["a number that shows nothing", cell("", 0)],
    ["a link that shows nothing", cell("", { links: ["https://example.org/"] })],
  ];

  it.each(HELD)("is refused when it holds %s, with writeCells and in a batch", async (_what, held) => {
    const { logged, sheet, sheetId, grid, rows } = await setUp();
    grid[1]![CATEGORY] = held;
    const seen = adminOverwrite([toFill(1), toFill(2)]);
    await logged.seeing(seen, () => sheet.writeCells(sheetId, [fill(1), fill(2)]));
    const batch = () => sheet.batchUpdate([buildUpdateCellsRequest(sheetId, fill(1))]);
    await expect(logged.under("k", WHY, batch, adminOverwrite([toFill(1)]))).rejects.toThrow(WriteRefused);
    expect([grid[1]![CATEGORY], grid[2]![CATEGORY]!.text]).toEqual([held, "Books"]);
    expect(logged.refused().map((r) => [r.row, r.reason])).toEqual([
      [2, SINCE],
      [2, SINCE],
    ]);
    expect(await rows()).toHaveLength(1);
  });

  it.each(HELD.slice(0, 3))("is written over as before by a write that doesn't name it so: %s", async (_what, held) => {
    const { sheet, sheetId, grid, categories } = await setUp();
    grid[1]![CATEGORY] = held;
    await sheet.writeCells(sheetId, [fill(1)]);
    expect(categories()[1]).toBe("Books");
  });

  it("is named by the app's rule change, for a finished year's open month, by the admin's own filings, and by new Cash lines and their undo, alone", () => {
    const naming = sourceFiles("src").filter((f) =>
      /holdsNothing: true/.test(readFileSync(join(REPO_ROOT, f), "utf8")),
    );
    expect(naming.sort()).toEqual([
      "src/app/server/change-rule.ts",
      "src/app/server/open-month.ts",
      // The row below a new Cash line that goes: a line there would count from it.
      "src/shared/undo/carry-out.ts",
      // Receipt, and an empty Details.
      "src/tools/receipts-inbox/by-hand.ts",
      // The cells of a new Cash line, and its Receipt.
      "src/tools/receipts-inbox/cash.ts",
    ]);
  });
});

describe("a batch that names cells it leaves as they are", () => {
  const off = (sheetId: number, row: number) =>
    buildUpdateCellsRequest(sheetId, { row, col: 2, value: { kind: "text", text: "14.11.2026" } });
  /** The rule on this row as the change names it: the cell it writes, the rest of the row, and a header cell. */
  const rule = (grid: CellInfo[][], row: number) =>
    adminOverwrite([
      { tab: "Vendors", row, col: 2, seen: "" },
      { tab: "Vendors", row, col: 0, seen: grid[row]![0]!.text, stays: "logged" },
      { tab: "Vendors", row, col: 1, seen: grid[row]![1]!.text, stays: "logged" },
      { tab: "Vendors", row: 0, col: 2, seen: "Off", stays: "compared" },
    ]);

  it("logs the ones undo needs, old and new the same, and writes none of them", async () => {
    const { fakes, logged, toolSheet, rulesId, ruleGrid, rows } = await setUp();
    const number = ruleGrid()[2]![0];

    await logged.under("rule", WHY, () => toolSheet.batchUpdate([off(rulesId, 2)]), rule(ruleGrid(), 2));

    expect((await rows()).map((r) => [r.Column, r["Old (exact)"], r["New (exact)"], r.Change])).toEqual([
      ["Off", "empty", "text:14.11.2026", `${DEMO_RUN}-1`],
      ["Bank text", "number:2024", "number:2024", `${DEMO_RUN}-1`],
      ["Vendor", "text:Demo Year", "text:Demo Year", `${DEMO_RUN}-1`],
    ]);
    expect(ruleGrid()[2]![0]).toEqual(number);
    expect(fakes.spreadsheets.journal.at(-1)!.requests).toHaveLength(1);
  });

  it.each<[string, (grid: CellInfo[][]) => void, string[]]>([
    ["another rule on its row", (g) => void g.splice(1, 2, g[2]!, g[1]!), ["Bank text", "Vendor"]],
    ["another column under it", (g) => g.forEach((r, i) => r.splice(2, 0, cell(i === 0 ? "Notes" : ""))), ["C"]],
  ])("is refused whole for %s, though the cell it writes shows the same", async (_what, move, columns) => {
    const { logged, toolSheet, rulesId, ruleGrid, rows } = await setUp();
    const seen = rule(ruleGrid(), 1);
    move(ruleGrid());
    const before = structuredClone(ruleGrid());

    const write = logged.under("rule", WHY, () => toolSheet.batchUpdate([off(rulesId, 1)]), seen);

    await expect(write).rejects.toThrow(WriteRefused);
    expect([ruleGrid(), await rows()]).toEqual([before, []]);
    expect(logged.refused().map((r) => [r.column, r.reason])).toEqual(columns.map((c) => [c, SINCE]));
  });
});

describe("a write that names no such cell", () => {
  it("is made though the rest of its row and the header changed, with writeCells and in a batch", async () => {
    const { logged, sheet, sheetId, grid, categories } = await setUp();
    const named = adminOverwrite([{ tab: OCTOBER, row: 1, col: CATEGORY, seen: "" }]);
    grid[0]![0] = cell("Day");
    grid[1]![1] = cell("Demo Shop Two");
    await sheet.writeCells(sheetId, [fill(2)]);
    await sheet.batchUpdate([buildUpdateCellsRequest(sheetId, fill(3))]);
    await logged.under("k", WHY, () => sheet.writeCells(sheetId, [fill(1)]), named);
    expect(categories()).toEqual(["Category", "Books", "Books", "Books"]);
    expect(logged.refused()).toEqual([]);
  });
});
