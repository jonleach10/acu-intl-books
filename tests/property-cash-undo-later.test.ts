// A property of undo on the Cash tab while runs, the admin's own clicks, a person's edits and undos follow one another in
// any order: an undo changes only the cells its change wrote, on that change's own line, and never one that a later change
// has written since. Lines share dates, vendors, amounts and receipts, are removed, and are made again. An undo may break
// off before its write or after it. A person types only what nothing else holds: what they type again can't be told from
// what a run wrote. Synthetic data only.
//
// It is a net under the named cases in app-undo-cash.test.ts, and not one of its own. It does find an undo that wipes what
// a later change set again. It seldom or never draws: another line given the words of a removed one, a line's words taken
// back by an undone correction, two lines written under one number, a person's edit in the middle of a write, or a write
// that was logged and failed. It covers no other tab, no files and no reasons.

import { describe, expect, it } from "vitest";
import { cell } from "../src/sandbox/fakes/sheets";
import { type CellInfo, type CellValue, EMPTY_CELL } from "../src/shared/sheet-cells";
import { cashRun, filled } from "./helpers/cash-log";
import { forAllAsync, type Gen } from "./helpers/property";

/** What each column may hold, A to G. */
const TEXTS = [
  ["05.01.2027"],
  ["Demo Kiosk", "Demo Bakery"],
  ["€8.00", "€9.00"],
  ["", "Groceries"],
  ["CASH PAYMENT", ""],
  ["€72.00", ""],
  ["N/A", ""],
] as const;
const WORDS = [0, 1, 2];
/** The columns a change writes on a line that is there. So few that later changes and hands often meet the same cell. */
const WRITTEN = [1, 2, 3, 6, 6];

type Write = { row: number; cells: { col: number; to: string }[]; who: "run" | "click" };
type Act =
  | { write: Write }
  /** A new line, on the first blank one. */
  | { make: Omit<Write, "row"> }
  /** What an earlier change wrote, on its line again, or on a blank one when a person removed that. */
  | { repeat: number; who: Write["who"] }
  | { undo: number; stops: "never" | "before its write" | "after its write" }
  | { hand: "add" | "remove" | "move" | "reword" | "clear"; row: number; to: number };

const drawAct = (g: Gen): Act => {
  const who = g.pick(["run", "click"] as const);
  const kind = g.pick(["write", "write", "repeat", "repeat", "make", "undo", "undo", "hand", "hand", "hand"]);
  if (kind === "write") {
    const cols = [...new Set(g.array(1, 2, (h) => h.pick(WRITTEN)))];
    return { write: { row: g.int(0, 2), cells: cols.map((col) => ({ col, to: g.pick(TEXTS[col]!) })), who } };
  }
  if (kind === "make") return { make: { cells: [0, 1, 2, 6].map((col) => ({ col, to: g.pick(TEXTS[col]!) })), who } };
  if (kind === "repeat") return { repeat: g.int(0, 3), who };
  if (kind === "undo") {
    return { undo: g.int(0, 3), stops: g.pick(["never", "never", "before its write", "after its write"]) };
  }
  return {
    hand: g.pick(["add", "remove", "remove", "move", "reword", "clear", "clear"]),
    row: g.int(0, 2),
    to: g.int(0, 2),
  };
};

const value = (text: string): CellValue => (text === "" ? { kind: "clear" } : { kind: "text", text });
const at = (line: readonly CellInfo[], col: number): string => (line[col] ?? EMPTY_CELL).text;
const wordsOf = (line: readonly CellInfo[]): string => WORDS.map((col) => at(line, col)).join("|");

describe("an undo on the Cash tab, whatever came after the change", () => {
  it(
    "writes only what the change left on its own line, and nothing a later change wrote",
    { timeout: 30_000 },
    async () => {
      const seen = { cells: 0, moved: 0, keptForLater: 0, again: 0, neverKept: 0, asLeft: 0 };
      const draw = (g: Gen) => ({
        lines: g.array(1, 2, (h) => TEXTS.map((texts) => cell(h.pick(texts)))),
        acts: g.array(4, 10, drawAct),
      });
      await forAllAsync({ seed: 4581, runs: 800 }, draw, async ({ lines, acts }) => {
        const run = await cashRun(structuredClone(lines));
        const { grid } = run;
        let typed = 0;
        let tried = false;
        // The fake keeps a line's cells in one array, so the array is the line, wherever it goes. By column, who wrote what
        // it shows: a change's ID, "hand", or nobody.
        const writers = new Map<CellInfo[], (string | undefined)[]>();
        const writersOf = (line: CellInfo[]) => writers.get(line) ?? writers.set(line, []).get(line)!;
        const made: {
          id: string;
          line: CellInfo[];
          row: number;
          cells: { col: number; to: string; was: string; before: string | undefined }[];
          words: string;
          stands: boolean;
        }[] = [];

        const write = async ({ row, cells, who }: Write) => {
          const was = structuredClone(grid[row] ?? []);
          const id = await run.writeAs(
            who,
            row,
            cells.map(({ col, to }) => ({ col, value: value(to) })),
          );
          const line = grid[row]!;
          const by = writersOf(line);
          const wrote = cells.map(({ col, to }) => {
            const one = { col, to, was: at(was, col), before: by[col] };
            if (to !== one.was) by[col] = id;
            return one;
          });
          made.push({ id, line, row, cells: wrote, words: wordsOf(line), stands: true });
        };

        const blankRow = (): number => {
          const blank = grid.findIndex((l) => l.every((c) => c.text === ""));
          return blank < 0 ? grid.length : blank;
        };

        for (const act of acts) {
          if ("write" in act) {
            if (act.write.row < grid.length) await write(act.write);
          } else if ("make" in act) {
            await write({ ...act.make, row: blankRow() });
          } else if ("repeat" in act) {
            const one = made[act.repeat % Math.max(made.length, 1)];
            if (one === undefined) continue;
            const row = grid.indexOf(one.line);
            const words = one.words.split("|").map((to, col) => ({ col, to }));
            const again = one.cells.filter((c) => row >= 0 || !WORDS.includes(c.col));
            await write({
              row: row < 0 ? blankRow() : row,
              cells: row < 0 ? [...words, ...again] : again,
              who: act.who,
            });
          } else if ("hand" in act) {
            const line = grid[act.row % Math.max(grid.length, 1)];
            if (act.hand === "add") {
              const cells = ["01.01.2027", `Typed ${typed++}`, "€1.00", "", "", "", "N/A"].map((t) => cell(t));
              grid.splice(Math.min(act.row, grid.length), 0, cells);
            } else if (line === undefined) continue;
            else if (act.hand === "remove") grid.splice(grid.indexOf(line), 1);
            else if (act.hand === "move") grid.splice(act.to % grid.length, 0, ...grid.splice(grid.indexOf(line), 1));
            else {
              const col = act.hand === "reword" ? 1 : 6;
              if (act.hand === "clear" && at(line, col) === "") continue;
              while (line.length <= col) line.push(EMPTY_CELL);
              line[col] = cell(act.hand === "reword" ? `Typed ${typed++}` : "");
              writersOf(line)[col] = "hand";
            }
          } else if (made.length > 0) {
            const one = made[act.undo % made.length]!;
            const plan = await run.plan([(await run.log()).changes.get(one.id)!]);
            const before = [...grid];
            const was = structuredClone(before);
            const targets = plan.steps.map((s) => {
              if (s.kind !== "cell") throw new Error(`expected a cell step, got ${s.kind}`);
              return { line: grid[s.row]!, col: s.col };
            });
            for (const { line, col } of targets) {
              expect(before.indexOf(line)).toBe(before.indexOf(one.line));
              const writer = writersOf(line)[col];
              // What no log can tell: an undo had put the cell back, lost its last log row, and a person then did by hand
              // what the change had done.
              if (writer === "hand" && !one.stands) seen.asLeft++;
              else expect([col, writer]).toEqual([col, one.id]);
            }

            // It isn't kept when its line is there to be told by its words, and nobody touched it or gave them to another.
            const since = made.slice(made.indexOf(one) + 1).filter((m) => m.stands);
            const alone = grid.filter((l) => wordsOf(l) === one.words).length === 1;
            const untouched = one.cells.every(
              (c) => at(one.line, c.col) === c.to && (c.to === c.was || writersOf(one.line)[c.col] === one.id),
            );
            const quiet = since.every((m) => m.line !== one.line && m.cells.every((c) => !WORDS.includes(c.col)));
            const told = !tried && grid.includes(one.line) && alone && wordsOf(one.line) === one.words;
            if (told && untouched && quiet) {
              const named = (await run.log()).rows.every((r) => r.kind !== "cell" || r.rowIs !== "");
              if (named) {
                expect(plan.kept).toEqual([]);
                seen.neverKept++;
              }
            }
            if (plan.kept.some((k) => k.reason.kind === "changed by a later change")) seen.keptForLater++;
            if (plan.undo.length === 0) continue;
            tried = true;

            if (act.stops === "never") await run.undo(plan);
            else await run.breakOff(plan, act.stops);
            if (act.stops === "before its write") {
              expect(filled(grid)).toEqual(filled(was));
              continue;
            }
            const expected = structuredClone(was);
            for (const { line, col } of targets) {
              const { was: old, before: writer } = one.cells.find((c) => c.col === col)!;
              expected[before.indexOf(line)]![col] = cell(old);
              writersOf(line)[col] = writer;
            }
            expect(filled(grid)).toEqual(filled(expected));
            seen.cells += targets.length;
            if (before.indexOf(one.line) !== one.row) seen.moved++;
            if (made.some((m) => !m.stands && m.line === one.line)) seen.again++;
            one.stands = false;
          }
        }
      });
      // Each happens, so no part of this is empty.
      expect(seen.cells).toBeGreaterThan(200);
      expect(seen.moved).toBeGreaterThan(5);
      expect(seen.keptForLater).toBeGreaterThan(15);
      expect(seen.again).toBeGreaterThan(1);
      expect(seen.neverKept).toBeGreaterThan(100);
      // The open case is rare, and none of the others hides in it.
      expect(seen.asLeft).toBeLessThan(3);
    },
  );
});
