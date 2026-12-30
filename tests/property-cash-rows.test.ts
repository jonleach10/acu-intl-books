// A property of `Row is` on the Cash tab (#440): after a person added, removed and moved lines above and below, undo writes
// the line the change wrote and no other, or keeps the change. The lines share dates, vendors, amounts and receipts, and
// some share all of them. Synthetic data only.

import { describe, expect, it } from "vitest";
import { cell } from "../src/sandbox/fakes/sheets";
import { exactOf, formatExact } from "../src/shared/log/format";
import { type CellInfo, type CellValue, EMPTY_CELL } from "../src/shared/sheet-cells";
import { adminOverwrite } from "../src/shared/write-path/admin-overwrite";
import { cashRun } from "./helpers/cash-log";
import { forAllAsync, type Gen } from "./helpers/property";

/** What each column may hold, A to G: few values, so lines often share them. */
const TEXTS = [
  ["05.01.2027", "09.01.2027", "09.01.2027", ""],
  ["Demo Kiosk", "Demo Bakery", "Demo Bakery", "Demo · Shop", ""],
  ["€8.00", "€9.00", "€8.00", ""],
  ["", "Groceries"],
  ["CASH PAYMENT", "CARD FEE", ""],
  ["€72.00", "€8.00", ""],
  ["N/A", "N/A", ""],
] as const;

type Edit = { add: CellInfo[]; at: number } | { remove: number } | { move: number; to: number };

interface World {
  lines: CellInfo[][];
  row: number;
  /** One change: these cells of the row, by column. */
  cells: { col: number; value: CellValue }[];
  edits: Edit[];
}

const drawLine = (g: Gen): CellInfo[] =>
  TEXTS.map((texts, col) => {
    const text = g.pick(texts);
    return col === 2 && text !== "" && g.bool(0.3) ? cell(text, Number(text.slice(1))) : cell(text);
  });

function drawWorld(g: Gen): World {
  const lines = g.array(1, 5, drawLine);
  const cells = TEXTS.flatMap((texts, col) => {
    if (!g.bool(0.35)) return [];
    const text = g.pick(texts);
    const value: CellValue = text === "" ? { kind: "clear" } : { kind: "text", text };
    return [{ col, value }];
  });
  return {
    lines,
    row: g.int(0, lines.length),
    cells: cells.length > 0 ? cells : [{ col: 6, value: { kind: "text", text: "N/A" } }],
    edits: g.array(0, 4, (h): Edit => {
      const kind = h.pick(["add", "add", "remove", "move"]);
      if (kind === "add") return { add: h.bool(0.3) ? structuredClone(h.pick(lines)) : drawLine(h), at: h.int(0, 6) };
      return kind === "remove" ? { remove: h.int(0, 6) } : { move: h.int(0, 6), to: h.int(0, 6) };
    }),
  };
}

const at = (line: readonly CellInfo[], col: number): CellInfo => line[col] ?? EMPTY_CELL;
/** What a cell holds. Not what it shows: the fake keeps a number's format by its place, so a moved line loses it. */
const exact = (c: CellInfo): string => formatExact(exactOf(c)!);
const sameWords = (a: readonly CellInfo[], b: readonly CellInfo[]): boolean =>
  [0, 1, 2].every((col) => at(a, col).text === at(b, col).text);

describe("undo of a cash change, after a person added, removed and moved lines", () => {
  it("writes the line the change wrote and no other, or keeps the change", { timeout: 30_000 }, async () => {
    const seen = { undone: 0, undoneElsewhere: 0, gone: 0, shared: 0, copies: 0 };
    await forAllAsync({ seed: 445, runs: 1000 }, drawWorld, async ({ lines, row, cells, edits }) => {
      const run = await cashRun(structuredClone(lines));
      const before = structuredClone(run.grid[row] ?? []);
      await run.ports.under(
        "write",
        "A cash write",
        () =>
          run.sheets.writeCells(
            run.sheetId,
            cells.map((c) => ({ row, ...c })),
          ),
        adminOverwrite(cells.map((c) => ({ tab: run.name, row, col: c.col, seen: at(before, c.col).text }))),
      );
      // The fake keeps a line's cells in one array, so the array is the line, wherever it goes.
      const written = run.grid[row]!;
      const named = (await run.cellRows()).every((r) => r.rowIs !== "");

      const added = new Set<CellInfo[]>();
      for (const e of edits) {
        const { grid } = run;
        if ("add" in e) {
          const line = structuredClone(e.add);
          added.add(line);
          grid.splice(e.at, 0, line);
        } else if ("remove" in e) grid.splice(e.remove, 1);
        else grid.splice(e.to, 0, ...grid.splice(e.move, 1));
      }
      const there = run.grid.indexOf(written);
      const all = [...run.grid];
      const was = structuredClone(all);

      const plan = await run.plan();
      const targets = new Set(plan.steps.map((s) => all[s.kind === "cell" ? s.row : -1]!));
      // What no log can tell: the line is gone, and a person typed the same date, vendor and amount on a new one.
      const copy = there < 0 && targets.size === 1 && [...targets].every((t) => added.has(t) && sameWords(t, written));
      if (copy) {
        seen.copies++;
        return;
      }
      for (const target of targets) expect(all.indexOf(target)).toBe(there);

      await run.undo(plan);
      all.forEach((line, i) => {
        for (let col = 0; col < 7; col++) {
          const undone = line === written && plan.steps.some((s) => s.kind === "cell" && s.col === col);
          expect(exact(at(line, col))).toBe(exact(undone ? at(before, col) : at(was[i]!, col)));
        }
      });

      // It keeps no change it can tell the line of.
      const shared = there >= 0 && was.some((line, i) => i !== there && sameWords(line, was[there]!));
      if (named && there >= 0 && !shared) expect(plan.kept).toEqual([]);

      seen.undone += plan.undo.length;
      if (plan.undo.length > 0 && there !== row) seen.undoneElsewhere++;
      if (there < 0) seen.gone++;
      if (plan.kept.some((k) => k.reason.kind === "row not certain")) seen.shared++;
    });
    // Each happens, so no part of this is empty.
    expect(seen.undone).toBeGreaterThan(300);
    expect(seen.undoneElsewhere).toBeGreaterThan(100);
    expect(seen.gone).toBeGreaterThan(50);
    expect(seen.shared).toBeGreaterThan(100);
    // The open case is rare, and none of the others hides in it.
    expect(seen.copies).toBeLessThan(20);
  });
});

describe("undo of one of several cash changes, none made by hand", () => {
  it("writes the line that change wrote and no other, or keeps the change", { timeout: 30_000 }, async () => {
    const seen = { undone: 0, later: 0, elsewhere: 0 };
    interface Writes {
      lines: CellInfo[][];
      writes: { row: number; col: number; text: string }[];
      pick: number;
    }
    const draw = (g: Gen): Writes => ({
      lines: g.array(1, 3, drawLine),
      writes: g.array(2, 9, (h) => {
        const col = h.pick([0, 1, 1, 2, 2, 6]);
        return { row: h.int(0, 3), col, text: h.pick(TEXTS[col]!) };
      }),
      pick: g.int(0, 8),
    });
    await forAllAsync({ seed: 446, runs: 600 }, draw, async ({ lines, writes, pick }) => {
      const run = await cashRun(structuredClone(lines));
      // Each write is a change of its own, logged in this order. The line is its array in the fake, wherever it goes.
      const wrote: { line: CellInfo[]; col: number }[] = [];
      for (const { row, col, text } of writes) {
        await run.write(row, col, text === "" ? { kind: "clear" } : { kind: "text", text });
        wrote.push({ line: run.grid[row]!, col });
      }
      const changes = [...(await run.log()).changes.values()];
      expect(changes).toHaveLength(wrote.length);
      const change = changes[pick % changes.length]!;
      const { line, col } = wrote[pick % changes.length]!;

      const plan = await run.plan([change]);
      for (const s of plan.steps) expect(s).toMatchObject({ kind: "cell", row: run.grid.indexOf(line), col });

      seen.undone += plan.undo.length;
      if (plan.kept.some((k) => k.reason.kind === "changed by a later change")) seen.later++;
      const same = run.grid.some((other) => other !== line && sameWords(other, line));
      if (same) seen.elsewhere++;
    });
    expect(seen.undone).toBeGreaterThan(150);
    expect(seen.later).toBeGreaterThan(100);
    expect(seen.elsewhere).toBeGreaterThan(30);
  });
});
