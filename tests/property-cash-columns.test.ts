// Properties of how the log names columns (#440): whatever a Cash tab's lines hold, each undo puts back the cell that was
// written and touches no other, also after a person changed the first line or added or removed a column. And every
// other tab keeps the names it had. Synthetic data only.

import { describe, expect, it } from "vitest";
import { cell } from "../src/sandbox/fakes/sheets";
import { exactOf, formatExact } from "../src/shared/log/format";
import { type CellInfo, type CellValue, EMPTY_CELL } from "../src/shared/sheet-cells";
import { columnName, findColumn } from "../src/shared/write-path/columns";
import { cashRun, filled } from "./helpers/cash-log";
import { forAll, forAllAsync, type Gen } from "./helpers/property";

/** Few amounts, so an amount and a balance are often equal. */
const AMOUNTS = ["€80.00", "€100.00", "€8.40", "€0.00"];
const chip = (id: string) => `https://drive.google.com/file/d/${id}/view`;

/** What each column may hold, A to G. */
const VALUES: CellValue[][] = [
  ["01.01.2027", "05.01.2027", "09.01.2027"].map((text) => ({ kind: "text", text })),
  ["Demo Bank", "Demo Kiosk 24", "4242", "CARD FEE"].map((text) => ({ kind: "text", text })),
  [...AMOUNTS.map((text): CellValue => ({ kind: "text", text })), { kind: "number", value: 80 }],
  ["CASH WITHDRAW", "Groceries"].map((text) => ({ kind: "text", text })),
  ["CASH PAYMENT drinks", "CARD FEE", "CASH CARRIED OVER", "USD 9.10"].map((text) => ({ kind: "text", text })),
  [...AMOUNTS.map((text): CellValue => ({ kind: "text", text })), { kind: "number", value: 80 }],
  [
    { kind: "text", text: "N/A" },
    { kind: "fileChip", uri: chip("demo-a") },
    { kind: "fileChip", uri: chip("demo-b") },
    { kind: "hyperlink", url: chip("demo-c"), label: "Demo.pdf" },
  ],
];

/** The cell as the fake sheet shows it once written. */
function cellFor(value: CellValue): CellInfo {
  switch (value.kind) {
    case "text":
      return cell(value.text);
    case "number":
      return cell("€80.00", value.value);
    case "clear":
      return EMPTY_CELL;
    case "fileChip":
      return cell("@", { chipUris: [value.uri] });
    case "hyperlink":
      return cell(value.label, { links: [value.url] });
  }
}
const same = (a: CellInfo | undefined, b: CellInfo | undefined): boolean =>
  JSON.stringify(exact(a)) === JSON.stringify(exact(b));
const exact = (c: CellInfo | undefined): string => formatExact(exactOf(c ?? EMPTY_CELL)!);

interface Write {
  row: number;
  col: number;
  value: CellValue;
}
interface World {
  /** Every line has a vendor of its own, which nothing changes: its words name it. Else lines may share all their words. */
  named: boolean;
  lines: CellInfo[][];
  writes: Write[];
  /** A person's own changes to the first line afterwards, by column. */
  firstLine: Write[];
  /** The change undone alone. */
  one: number;
}

const drawValue = (g: Gen, col: number, empty = 0.15): CellValue =>
  g.bool(empty) ? { kind: "clear" } : g.pick(VALUES[col]!);

function drawWorld(g: Gen): World {
  const named = g.bool();
  const sparse = g.pick([0.1, 0.4, 0.8]);
  const lines = g.array(named ? 1 : 0, 4, (h) => VALUES.map((_, col) => cellFor(drawValue(h, col, sparse))));
  if (named) lines.forEach((line, i) => (line[1] = cell(`Demo Shop ${i}`)));
  const writes = g.array(1, 6, (h): Write => {
    const col = named ? h.pick([0, 2, 3, 4, 5, 6]) : h.int(0, 6);
    return { row: h.int(0, named ? lines.length - 1 : lines.length + 1), col, value: drawValue(h, col) };
  });
  const firstLine = g.array(0, 3, (h): Write => {
    const col = h.int(named ? 3 : 0, 6);
    return { row: 0, col, value: drawValue(h, col) };
  });
  return { named, lines, writes, firstLine, one: g.int(0, writes.length - 1) };
}

function put(grid: CellInfo[][], row: number, col: number, value: CellInfo): void {
  while (grid.length <= row) grid.push([]);
  while (grid[row]!.length <= col) grid[row]!.push(EMPTY_CELL);
  grid[row]![col] = value;
}

/** Runs the writes, each a change of its own. Gives what each cell held just before its write. */
async function written(w: World) {
  const run = await cashRun(structuredClone(w.lines));
  const was: CellInfo[] = [];
  for (const { row, col, value } of w.writes) {
    was.push(structuredClone(run.grid[row]?.[col] ?? EMPTY_CELL));
    await run.write(row, col, value);
  }
  // One row each, in the order written, whatever it wrote.
  expect((await run.cellRows()).map((r) => r.row)).toEqual(w.writes.map((x) => x.row + 1));
  return { run, was };
}

describe("a logged write to the Cash tab", () => {
  it("is undone in the cell it wrote and touches no other, one change alone or all of them", async () => {
    let undone = 0;
    let kept = 0;
    await forAllAsync({ seed: 440, runs: 200 }, drawWorld, async (w) => {
      const { run, was } = await written(w);
      const touched = new Set(w.writes.map((x) => `${x.row},${x.col}`));
      const byHand = w.firstLine.filter((x) => !touched.has(`${x.row},${x.col}`));
      for (const { row, col, value } of byHand) put(run.grid, row, col, cellFor(value));
      const after = structuredClone(run.grid);

      // One alone: there, or nowhere. On a line whose words name it still, there when the cell holds what it wrote.
      const { row, col, value } = w.writes[w.one]!;
      const changes = [...(await run.log()).changes.values()];
      const alone = await run.plan([changes[w.one]!]);
      const holds = same(after[row]?.[col], cellFor(value));
      const nothingToDo = same(was[w.one], cellFor(value));
      const there = holds && !nothingToDo ? [[row, col]] : [];
      const steps = alone.steps.map((s) => s.kind === "cell" && [s.row, s.col]);
      const reworded = w.writes.slice(w.one + 1).some((x) => x.row === row && x.col < 3);
      if (w.named && !reworded) {
        expect(steps).toEqual(there);
        expect(alone.kept.map((k) => k.reason.kind)).toEqual(holds ? [] : ["changed by a later change"]);
      } else expect([[], there]).toContainEqual(steps);

      // All: each cell is as it was before its oldest undone write, but for the person's own changes. No other is touched.
      const plan = await run.plan();
      if (w.named) expect(plan.kept).toEqual([]);
      undone += plan.undo.length;
      kept += plan.kept.length;
      await run.undo(plan);
      const expected = structuredClone(after);
      const ids = changes.map((c) => c.id);
      const back = new Set([...plan.undo, ...plan.untouched].map((c) => ids.indexOf(c.id)));
      w.writes.forEach((x, i) => {
        const older = w.writes.slice(0, i).some((y, j) => back.has(j) && y.row === x.row && y.col === x.col);
        if (back.has(i) && !older) put(expected, x.row, x.col, was[i]!);
      });
      expect(filled(run.grid)).toEqual(filled(expected));
    });
    // Both happen, so neither half of this is empty.
    expect(undone).toBeGreaterThan(300);
    expect(kept).toBeGreaterThan(50);
  });

  /** A line with something in every column, as a tab in use has. */
  const FULL_LINE = () => VALUES.map((v) => cellFor(v[0]!));

  it("is kept after a person added one to three columns or removed one, on a tab with a full line", async () => {
    const draw = (g: Gen) => ({
      w: drawWorld(g),
      // The last column removed moves nothing, so it isn't told; the next property covers a tab like that.
      change: g.bool(0.3) ? { remove: g.int(0, 5) } : { add: g.int(1, 3), at: g.int(0, 6), note: g.pick(["", "ok"]) },
    });
    await forAllAsync({ seed: 441, runs: 250 }, draw, async ({ w, change }) => {
      const { run } = await written({ ...w, writes: [w.writes[0]!] });
      run.grid.push(FULL_LINE());
      for (const line of run.grid) {
        while (line.length < 7) line.push(EMPTY_CELL);
        if (change.remove !== undefined) line.splice(change.remove, 1);
        else line.splice(change.at, 0, ...Array.from({ length: change.add }, () => cell(change.note)));
      }
      const plan = await run.plan();
      expect(plan.steps).toEqual([]);
      expect(plan.kept.map((k) => k.reason.kind)).toEqual(["column not found"]);
    });
  });

  it("that put a value there is never undone in another cell after a person added columns, on any tab", async () => {
    const draw = (g: Gen) => ({ w: drawWorld(g), at: g.int(0, 6), count: g.int(1, 3) });
    let kept = 0;
    let undone = 0;
    await forAllAsync({ seed: 444, runs: 500 }, draw, async ({ w, at, count }) => {
      const write = w.writes.find((x) => x.value.kind !== "clear");
      if (write === undefined) return;
      const { run } = await written({ ...w, writes: [write] });
      const { row, col } = write;
      for (const line of run.grid) {
        while (line.length < 7) line.push(EMPTY_CELL);
        line.splice(at, 0, ...Array.from({ length: count }, () => EMPTY_CELL));
      }
      const plan = await run.plan();
      kept += plan.kept.length;
      undone += plan.steps.length;
      expect(plan.steps.filter((s) => s.kind !== "cell" || s.row !== row || s.col !== col || col >= at)).toEqual([]);
    });
    // Both happen, so neither half of this is empty.
    expect(kept).toBeGreaterThan(50);
    expect(undone).toBeGreaterThan(20);
  });

  it("is refused, with nothing logged, once a column was added on a tab with a full line", async () => {
    const draw = (g: Gen) => ({ w: drawWorld(g), at: g.int(0, 6), col: g.int(0, 6) });
    await forAllAsync({ seed: 442, runs: 150 }, draw, async ({ w, at, col }) => {
      const run = await cashRun([...structuredClone(w.lines), FULL_LINE()]);
      for (const line of run.grid) line.splice(at, 0, EMPTY_CELL);
      const before = filled(run.grid);
      const value = VALUES[col]![0]!;
      await expect(run.sheets.writeCells(run.sheetId, [{ row: 9, col, value }])).rejects.toThrow("don't look right");
      expect(await run.changeRows()).toEqual([]);
      expect(filled(run.grid)).toEqual(before);
    });
  });
});

/** The naming before #440, word for word: every tab but Cash keeps it. */
function nameBefore(grid: readonly (readonly CellInfo[])[], row: number, col: number): string {
  for (let r = 0; r < Math.min(row, 10); r++) {
    const cells = grid[r] ?? [];
    if (cells.filter((c) => c.text.trim() !== "").length >= 2) {
      const name = cells[col]?.text.trim() ?? "";
      if (name !== "") return name;
      break;
    }
  }
  let letters = "";
  for (let n = col + 1; n > 0; n = Math.floor((n - 1) / 26))
    letters = String.fromCharCode(65 + ((n - 1) % 26)) + letters;
  return letters;
}

const OTHER_TABS = [
  "(1) January 2027",
  "Template",
  "Template 2027",
  "Import ledger",
  "Reimbursements",
  "Archive – all 2026",
  "Settings",
  "Categories",
  "Run lock",
  "Vendors",
  "Credits",
  "Tags",
  "cash",
  "Cash ",
  "Cash box",
  "Cash 27",
  "Petty Cash 2027",
];

describe("every other tab", () => {
  it("logs the names it logged before, and undo finds the same column", () => {
    const words = ["Date", "Vendor", "Amount", "Receipt", "€80.00", "05.01.2027", " Details ", "", ""];
    const draw = (g: Gen) => ({
      tab: g.pick(OTHER_TABS),
      grid: g.array(0, 13, (h) => h.array(0, 9, (i) => cell(i.pick(words)))),
      row: g.int(0, 14),
    });
    forAll({ seed: 443, runs: 500 }, draw, ({ tab, grid, row }) => {
      const width = Math.max(0, ...grid.slice(0, Math.max(row + 1, 11)).map((r) => r.length));
      const before = Array.from({ length: width }, (_, col) => nameBefore(grid, row, col));
      for (let col = 0; col < 30; col++) expect(columnName(tab, grid, row, col)).toBe(nameBefore(grid, row, col));
      // A batch's working copy, with rows that aren't there yet.
      const gaps: CellInfo[][] = [];
      grid.forEach((cells, r) => {
        if (cells.length % 3 !== 0) gaps[r] = cells;
      });
      for (let col = 0; col < 10; col++) expect(columnName(tab, gaps, row, col)).toBe(nameBefore(gaps, row, col));
      for (const name of new Set([...before, "Nowhere"])) {
        const at = before.indexOf(name);
        expect(findColumn(tab, grid, row, name)).toBe(at < 0 ? null : at);
      }
    });
  });
});
