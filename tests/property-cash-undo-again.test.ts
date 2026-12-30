// A property of an undo of a cash change that broke off, before its cells were written or after, and is then done again:
// whatever lines a person added, removed and moved in between, it writes the line the change wrote and no other, or keeps
// the change. The lines share dates, vendors, amounts and receipts, before the change and after it. Synthetic data only.

import { describe, expect, it } from "vitest";
import { cell } from "../src/sandbox/fakes/sheets";
import { type CellInfo, type CellValue, EMPTY_CELL } from "../src/shared/sheet-cells";
import { adminOverwrite } from "../src/shared/write-path/admin-overwrite";
import { cashRun, filled } from "./helpers/cash-log";
import { forAllAsync, type Gen } from "./helpers/property";

/** What each column may hold, A to G: few values, so lines often share them, the old ones of a change and the new. */
const TEXTS = [
  ["05.01.2027", "09.01.2027", ""],
  ["Demo Kiosk", "Demo Bakery", ""],
  ["€8.00", "€9.00", ""],
  ["", "Groceries"],
  ["CASH PAYMENT", ""],
  ["€72.00", ""],
  ["N/A", ""],
] as const;
const WORDS = [0, 1, 2];

type Edit =
  { add: CellInfo[]; at: number } | { copy: number; at: number } | { remove: number } | { move: number; to: number };

interface World {
  lines: CellInfo[][];
  row: number;
  /** One change: these cells of the row, by column. */
  cells: { col: number; to: string }[];
  stops: "before its write" | "after its write";
  edits: Edit[];
}

const drawLine = (g: Gen): CellInfo[] => TEXTS.map((texts) => cell(g.pick(texts)));

function drawWorld(g: Gen): World {
  const lines = g.array(1, 4, drawLine);
  const cells = TEXTS.flatMap((texts, col) => (g.bool(0.4) ? [{ col, to: g.pick(texts) }] : []));
  return {
    lines,
    row: g.int(0, lines.length),
    cells: cells.length > 0 ? cells : [{ col: 6, to: "N/A" }],
    stops: g.pick(["before its write", "after its write"]),
    edits: g.array(0, 3, (h): Edit => {
      const kind = h.pick(["add", "copy", "remove", "move"]);
      if (kind === "add") return { add: drawLine(h), at: h.int(0, 5) };
      if (kind === "copy") return { copy: h.int(0, 4), at: h.int(0, 5) };
      return kind === "remove" ? { remove: h.int(0, 5) } : { move: h.int(0, 5), to: h.int(0, 5) };
    }),
  };
}

const value = (text: string): CellValue => (text === "" ? { kind: "clear" } : { kind: "text", text });
const at = (line: readonly CellInfo[], col: number): string => (line[col] ?? EMPTY_CELL).text;
const sameWords = (a: readonly CellInfo[], b: readonly CellInfo[]): boolean =>
  WORDS.every((col) => at(a, col) === at(b, col));

describe("an undo of a cash change, done again after it broke off", () => {
  it("writes the line the change wrote and no other, or keeps the change", { timeout: 30_000 }, async () => {
    const seen = { finished: 0, elsewhere: 0, wasBack: 0, kept: 0, retyped: 0 };
    await forAllAsync({ seed: 534, runs: 1500 }, drawWorld, async ({ lines, row, cells, stops, edits }) => {
      const run = await cashRun(structuredClone(lines));
      const before = structuredClone(run.grid[row] ?? []);
      await run.ports.under(
        "write",
        "A cash write",
        () =>
          run.sheets.writeCells(
            run.sheetId,
            cells.map(({ col, to }) => ({ row, col, value: value(to) })),
          ),
        adminOverwrite(cells.map(({ col }) => ({ tab: run.name, row, col, seen: at(before, col) }))),
      );
      // The fake keeps a line's cells in one array, so the array is the line, wherever it goes.
      const written = run.grid[row]!;
      const after = structuredClone(written);
      const first = await run.plan();
      if (first.undo.length === 0) return;
      await run.breakOff(first, stops);
      const isBack = stops === "after its write";

      const added = new Set<CellInfo[]>();
      const { grid } = run;
      for (const e of edits) {
        if ("add" in e || "copy" in e) {
          const line = "add" in e ? structuredClone(e.add) : structuredClone(grid[e.copy] ?? after);
          added.add(line);
          grid.splice(e.at, 0, line);
        } else if ("remove" in e) grid.splice(e.remove, 1);
        else grid.splice(e.to, 0, ...grid.splice(e.move, 1));
      }
      const all = [...grid];
      const there = all.indexOf(written);

      const plan = await run.plan([(await run.log()).changes.get(first.undo[0]!.id)!]);
      const targets = new Set(plan.steps.map((s) => all[s.kind === "cell" ? s.row : -1]!));
      // What no log can tell: the line is gone or blank, and a person typed the same one, with all the change left there.
      const nameless = there < 0 || WORDS.every((col) => at(written, col) === "");
      if (nameless && [...targets].some((t) => added.has(t) && sameWords(t, after))) {
        seen.retyped++;
        return;
      }
      for (const target of targets) expect(all.indexOf(target)).toBe(there);
      // What the first undo put back is never written again.
      if (isBack) expect(plan.steps).toEqual([]);

      const expected = structuredClone(all);
      for (const s of plan.steps) if (s.kind === "cell") expected[s.row]![s.col] = cell(at(before, s.col));
      await run.undo(plan);
      expect(filled(grid)).toEqual(filled(expected));
      if (plan.undo.length > 0) expect(filled([grid[there]!])).toEqual(filled([before]));

      // It keeps no change it can tell the line of, when nothing was written.
      const shares = (words: readonly CellInfo[]) => all.some((line, i) => i !== there && sameWords(line, words));
      if (!isBack && there >= 0 && !shares(after) && !shares(before)) expect(plan.kept).toEqual([]);

      seen.finished += plan.undo.length;
      if (plan.undo.length > 0 && there !== row) seen.elsewhere++;
      if (isBack && plan.kept.some((k) => k.reason.kind === "already undone")) seen.wasBack++;
      if (plan.kept.some((k) => k.reason.kind !== "already undone")) seen.kept++;
    });
    // Each happens, so no part of this is empty.
    expect(seen.finished).toBeGreaterThan(150);
    expect(seen.elsewhere).toBeGreaterThan(40);
    expect(seen.wasBack).toBeGreaterThan(100);
    expect(seen.kept).toBeGreaterThan(100);
    // The open case is rare, and none of the others hides in it.
    expect(seen.retyped).toBeLessThan(40);
  });
});
