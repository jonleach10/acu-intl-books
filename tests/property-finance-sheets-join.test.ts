// Properties of the joined view (#435): whatever is written through it, in whatever order, lands in the year it names
// and in no other. The sheets are copies of each other: every tab number is the same in all of them, and so is every
// tab name but the month tabs'. The view's names and numbers never name two tabs. Synthetic data only.

import type { sheets_v4 } from "googleapis/build/src/apis/sheets/v4";
import { describe, expect, it } from "vitest";
import { fakePorts } from "../src/sandbox/fakes/ports";
import { cell, FakeSheets, type SheetsPorts } from "../src/sandbox/fakes/sheets";
import type { SpreadsheetTarget } from "../src/shared/config";
import { joinSheets } from "../src/shared/finance-sheets/join";
import { groupLog, parseLog } from "../src/shared/log/read";
import { LogStore } from "../src/shared/log/store";
import { buildUpdateCellsRequest, type CellInfo } from "../src/shared/sheet-cells";
import { monthTabTitle } from "../src/shared/tabs";
import { planUndo } from "../src/shared/undo/plan";
import { adminOverwrite } from "../src/shared/write-path/admin-overwrite";
import { withLog } from "../src/shared/write-path/run";
import { LEDGER_TAB } from "../src/tools/import-bank-statement/ledger";
import { cellsOf } from "./helpers/finance-sheets";
import { DEMO_PERSON, DEMO_PROGRAM, demoContext, toolSpreadsheetIn } from "./helpers/log-rows";
import { forAllAsync, type Gen } from "./helpers/property";

const RUNS = 200;
/** A logged write's value: any column of a Cash tab takes it, so none is refused. */
const VALUE = "5";
const OTHER_TABS = [
  "Template",
  "Cash",
  "Reimbursements",
  LEDGER_TAB,
  "Cash 2026",
  "Cash 2027",
  "Notes ",
  "Archive – all 2026",
];

interface World {
  years: number[];
  /** Every sheet's tabs, in order. A number stands for that month's tab. */
  tabs: (string | number)[];
  ops: Op[];
}
interface Op {
  how: "write" | "update" | "append";
  /** Which of the years, and which of the tabs. */
  year: number;
  tab: number;
  row: number;
  col: number;
  /** List the tabs again first, or use the numbers of the first listing. */
  relist: boolean;
}

function drawWorld(g: Gen): World {
  const years = [2026, 2027, 2028].filter(() => g.bool(0.8));
  if (years.length < 2) years.splice(0, years.length, 2026, 2027);
  const pool: (string | number)[] = [...OTHER_TABS, 1, 2, 12];
  const tabs: (string | number)[] = [];
  while (pool.length > 0) tabs.push(pool.splice(g.int(0, pool.length - 1), 1)[0]!);
  const ops = g.array(1, 8, (h): Op => ({
    how: h.pick(["write", "update", "append"]),
    year: h.int(0, years.length - 1),
    tab: h.int(0, tabs.length - 1),
    row: h.int(0, 6),
    col: h.int(0, 6),
    relist: h.bool(0.3),
  }));
  return { years: g.bool() ? years : [...years].reverse(), tabs, ops };
}

const ownTitle = (tab: string | number, year: number): string =>
  typeof tab === "number" ? monthTabTitle(year, tab) : tab;
/** The name the view must give, worked out apart from the view. */
const viewName = (tab: string | number, year: number): string =>
  typeof tab === "number" ? monthTabTitle(year, tab) : `${tab} ${year}`;

async function build(
  w: World,
  make: (year: number) => FakeSheets = () => new FakeSheets(),
): Promise<Map<number, FakeSheets>> {
  const sheets = new Map<number, FakeSheets>();
  for (const year of w.years) {
    const sheet = make(year);
    for (const tab of w.tabs) await sheet.addTab(ownTitle(tab, year), [[cell(`${year} ${tab}`), cell("filled")]]);
    sheets.set(year, sheet);
  }
  const [first, ...rest] = [...sheets.values()].map((s) => s.tabs.map((t) => t.sheetId));
  for (const numbers of rest) expect(numbers).toEqual(first);
  return sheets;
}
const viewOf = (sheets: Map<number, FakeSheets>): SheetsPorts =>
  joinSheets([...sheets].map(([year, s]) => ({ year, sheets: s })));
const everyCell = (sheets: Map<number, FakeSheets>) => new Map([...sheets].map(([year, s]) => [year, cellsOf(s)]));

describe("the joined view", () => {
  it("puts every write in the year and tab it names, and changes nothing anywhere else", async () => {
    await forAllAsync({ seed: 435, runs: RUNS }, drawWorld, async (w) => {
      const sheets = await build(w);
      const view = viewOf(sheets);
      const numbersOf = async () => new Map((await view.listTabs()).map((t) => [t.title, t.sheetId]));
      let numbers = await numbersOf();

      for (const [i, op] of w.ops.entries()) {
        if (op.relist) numbers = await numbersOf();
        const year = w.years[op.year]!;
        const tab = w.tabs[op.tab]!;
        const number = numbers.get(viewName(tab, year));
        if (tab === LEDGER_TAB) {
          expect(number).toBeUndefined();
          continue;
        }
        const expected = everyCell(sheets);
        const grid = expected.get(year)![ownTitle(tab, year)]!;
        const written = cell(`write ${i}`);
        const row = op.how === "append" ? grid.length : op.row;
        const col = op.how === "append" ? 0 : op.col;
        put(grid, row, col, written);

        if (op.how === "write")
          await view.writeCells(number!, [{ row, col, value: { kind: "text", text: written.text } }]);
        else await view.batchUpdate([request(op, number!, written.text)]);

        expect(everyCell(sheets)).toEqual(expected);
        // And it reads back from there.
        expect((await view.readCells(viewName(tab, year)))[row]![col]!.text).toBe(written.text);
      }
    });
  });

  it("gives no two tabs one name or one number, the same in every view, and none that a sheet uses", async () => {
    await forAllAsync({ seed: 436, runs: RUNS }, drawWorld, async (w) => {
      const sheets = await build(w);
      const tabs = await viewOf(sheets).listTabs();
      expect(tabs).toHaveLength(w.years.length * (w.tabs.length - 1));
      expect(new Set(tabs.map((t) => t.title)).size).toBe(tabs.length);
      expect(new Set(tabs.map((t) => t.sheetId)).size).toBe(tabs.length);
      const own = new Set([...sheets.values()].flatMap((s) => s.tabs.map((t) => t.sheetId)));
      expect(tabs.filter((t) => own.has(t.sheetId))).toEqual([]);

      const numbers = new Map(tabs.map((t) => [t.title, t.sheetId]));
      for (const [year, s] of sheets) {
        for (const t of await joinSheets([{ year, sheets: s }]).listTabs())
          expect(t.sheetId).toBe(numbers.get(t.title));
      }
    });
  });

  it("under withLog, undoes a write in the tab it was made in, whatever the other years show there", async () => {
    const draw = (g: Gen) => ({ w: drawWorld(g), sameInOthers: g.bool() });
    await forAllAsync({ seed: 437, runs: 60 }, draw, async ({ w, sameInOthers }) => {
      const op = w.ops.find((o) => w.tabs[o.tab] !== LEDGER_TAB);
      if (op === undefined) return;
      const fakes = fakePorts(DEMO_PROGRAM, { now: new Date("2027-01-06T09:00:00Z"), person: DEMO_PERSON });
      const { tool } = await toolSpreadsheetIn(fakes);
      const sheets = await build(w, (year) => fakes.sheet(`sheet-${year}`));
      const year = w.years[op.year]!;
      const tab = w.tabs[op.tab]!;
      // A cell that is empty in every year, below the first row.
      const [row, col] = [op.row + 1, op.col];
      // Undo finds a cash line by its words, so the line has one, the same in every year.
      if (tab === "Cash") for (const s of sheets.values()) put(s.tab(tab).grid, row, col === 1 ? 0 : 1, cell("Demo"));
      if (sameInOthers) {
        for (const [y, s] of sheets) if (y !== year) put(s.tab(ownTitle(tab, y)).grid, row, col, cell(VALUE));
      }
      // The written tab's grid grows to reach the cell, and undo leaves the empty rows.
      const filled = () => new Map([...everyCell(sheets)].map(([y, tabs]) => [y, filledCells(tabs)]));
      const before = filled();

      const finance: SpreadsheetTarget = { id: "the-finance-sheets", isProduction: false, label: "the finance sheets" };
      const view = viewOf(sheets);
      const below = {
        ...fakes,
        openSheets: async (t: SpreadsheetTarget) => (t.id === finance.id ? view : fakes.openSheets(t)),
      };
      const ports = withLog(below, demoContext(tool));
      const logged = await ports.openSheets(finance);
      const name = viewName(tab, year);
      const number = (await logged.listTabs()).find((t) => t.title === name)!.sheetId;
      await logged.writeCells(number, [{ row, col, value: { kind: "text", text: VALUE } }]);
      expect(sheets.get(year)!.cellAt(ownTitle(tab, year), row, col).text).toBe(VALUE);

      const store = new LogStore({ drive: fakes.drive, openSpreadsheet: async (id) => fakes.sheet(id) }, tool.id);
      const groups = groupLog(parseLog(await (await store.find(2027))!.read(), 2027));
      const grids = new Map<string, CellInfo[][]>();
      for (const { title } of await logged.listTabs()) grids.set(title, await logged.readCells(title));
      const plan = planUndo([...groups.changes.values()], groups, {
        cells: (where, t) => (where === "Finance sheet" ? (grids.get(t) ?? null) : null),
        file: () => null,
        labels: () => null,
        labelId: () => null,
        testCopy: true,
        inboxes: [],
        folderGone: () => false,
        duplicatesTwice: () => false,
        monthFolder: () => true,
      });
      expect(plan.kept).toEqual([]);
      expect(plan.steps).toMatchObject([{ kind: "cell", tab: name, row, col }]);

      const seen = adminOverwrite([{ tab: name, row, col, seen: VALUE }]);
      await ports.under(
        "undo",
        "Undo",
        () => logged.writeCells(number, [{ row, col, value: { kind: "clear" } }]),
        seen,
      );
      expect(filled()).toEqual(before);
    });
  });
});

function put(grid: CellInfo[][], row: number, col: number, value: CellInfo): void {
  while (grid.length <= row) grid.push([]);
  while (grid[row]!.length <= col) grid[row]!.push(cell(""));
  grid[row]![col] = value;
}

function request(op: Op, sheetId: number, t: string): sheets_v4.Schema$Request {
  if (op.how === "update") return buildUpdateCellsRequest(sheetId, { ...op, value: { kind: "text", text: t } });
  const rows = [{ values: [{ userEnteredValue: { stringValue: t } }] }];
  return { appendCells: { sheetId, rows, fields: "userEnteredValue" } };
}

/** Each filled cell of a sheet, by tab and place. */
function filledCells(tabs: Record<string, CellInfo[][]>): string[] {
  return Object.entries(tabs).flatMap(([title, grid]) =>
    grid.flatMap((row, r) => row.flatMap((c, i) => (c.text === "" ? [] : [`${title} ${r} ${i} ${c.text}`]))),
  );
}
