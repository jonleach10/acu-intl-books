// Made-up months for the tests of undo among equal bank lines: runs and clicks write, a person adds, removes, sorts and
// edits lines, and undos come in between. The world knows which line each change wrote, wherever that line is by now, and
// judges a plan by it. Synthetic data only.

import { cell } from "../../src/sandbox/fakes/sheets";
import { type CellInfo, type CellValue, EMPTY_CELL } from "../../src/shared/sheet-cells";
import type { UndoPlan } from "../../src/shared/undo/plan";
import { type MonthLog, monthLog } from "./month-log";
import type { Gen } from "./property";

const [CATEGORY, DETAILS, RECEIPT] = [3, 4, 5] as const;
const WRITTEN = [CATEGORY, RECEIPT, RECEIPT, DETAILS] as const;

type Hand = "add" | "remove" | "sort" | "move" | "clear" | "type";
type Act =
  /** Fills a column on some lines: a change each, or one change for all. "a file" gives each line a receipt of its own. */
  | {
      fill: "one coffee" | "the coffees" | "every line";
      at: number;
      col: number;
      to: string;
      each: boolean;
      run: boolean;
    }
  | { hand: Hand; at: number; to: number; col: number }
  | { undo: number; stops: "never" | "before its write" | "after its write" };

export interface World {
  coffees: string[][];
  others: number;
  /** Whether the coffees share their words. */
  equal: boolean;
  acts: Act[];
}

const drawFill = (g: Gen): Act => {
  const col = g.pick(WRITTEN);
  const to =
    col === CATEGORY ? g.pick(["Food", "Travel"]) : col === DETAILS ? "Team" : g.pick(["N/A", "N/A", "a file"]);
  const fill = g.pick(["one coffee", "the coffees", "the coffees", "every line"] as const);
  return { fill, at: g.int(0, 2), col, to, each: g.bool(0.7), run: g.bool(0.7) };
};
const drawAct = (g: Gen): Act => {
  const kind = g.pick(["fill", "fill", "hand", "hand", "undo"]);
  if (kind === "fill") return drawFill(g);
  if (kind === "undo") {
    return { undo: g.int(0, 5), stops: g.pick(["never", "never", "before its write", "after its write"]) };
  }
  const hand = g.pick(["add", "add", "remove", "sort", "move", "clear", "type"] as const);
  return { hand, at: g.int(0, 5), to: g.int(0, 5), col: g.pick(WRITTEN) };
};
export const drawWorld =
  (equal: boolean) =>
  (g: Gen): World => ({
    coffees: g.array(2, 3, (h) => [h.pick(["", "", "Food"]), h.pick(["", "", "Team"]), h.pick(["", "", "", "N/A"])]),
    others: g.int(1, 3),
    equal,
    acts: [drawFill(g), ...g.array(1, 5, drawAct)],
  });

type Line = CellInfo[];
interface Wrote {
  line: Line;
  col: number;
  was: CellInfo;
  before: string | undefined;
}
interface Made {
  id: string;
  cells: Wrote[];
  /** An undo of it was started: whether it still counts isn't this world's to say. */
  tried: boolean;
}

/** "swapped": the sheet holds the same lines as it should, but two that were alike in every cell stand the other way. */
export type Verdict = "right" | "swapped" | "untold" | "wrong";

export interface Played {
  month: MonthLog;
  made: Made[];
  /** The changes of each run or click. */
  runs: string[][];
  /** Whether a person sorted the lines or dragged one. */
  reordered: boolean;
  judge(plan: UndoPlan): Verdict;
  /** Whether each cell a change wrote is there still, on its own line, as the change left it. */
  isWhole(id: string): boolean;
}

const chipOf = (id: string): CellInfo => ({
  ...EMPTY_CELL,
  text: "@",
  chipUris: [`https://drive.google.com/file/d/${id}/view`],
});
const shown = (c: CellInfo | undefined): string => c?.chipUris[0] ?? c?.text ?? "";
const written = (v: CellValue): string => (v.kind === "fileChip" ? v.uri : v.kind === "text" ? v.text : "");

export async function play(world: World, check: (played: Played, plan: UndoPlan) => void = () => {}): Promise<Played> {
  const other = (i: number): Line => [`0${i + 1}.10.2026`, `Demo Shop ${i}`, "€9.00", "", "", ""].map((t) => cell(t));
  const coffee = (rest: string[], i: number): Line =>
    ["05.10.2026", world.equal ? "Demo Cafe" : `Demo Cafe ${i}`, "€3.50", ...rest].map((t) => cell(t));
  const others = Array.from({ length: world.others }, (_, i) => other(i));
  const month = await monthLog([others[0]!, ...world.coffees.map(coffee), ...others.slice(1)]);
  const { grid } = month;
  // The fake keeps a line's cells in one array, so the array is the line, wherever it goes.
  const writers = new Map<Line, (string | undefined)[]>();
  const by = (line: Line) => writers.get(line) ?? writers.set(line, []).get(line)!;
  const isCoffee = (line: Line) => line[1]!.text.startsWith("Demo Cafe");
  let [files, typed] = [0, 0];

  const played: Played = {
    month,
    made: [],
    runs: [],
    reordered: false,
    isWhole(id) {
      const one = played.made.find((m) => m.id === id)!;
      return one.cells.every(({ line, col }) => grid.includes(line) && by(line)[col] === id);
    },
    judge(plan) {
      const lines = grid.slice(1);
      const is = lines.map((l) => l.map(shown));
      const should = structuredClone(is);
      const writer = lines.map((l) => [...by(l)]);
      let [gone, fromBefore] = [false, false];
      for (const { id } of plan.undo) {
        for (const { line, col, was, before } of played.made.find((m) => m.id === id)!.cells) {
          const at = lines.indexOf(line);
          if (at < 0 || writer[at]![col] !== id) {
            // One that an undo had put back already has nothing to write.
            gone ||= !played.made.find((m) => m.id === id)!.tried;
            continue;
          }
          should[at]![col] = shown(was);
          writer[at]![col] = before;
        }
      }
      for (const s of plan.steps) {
        if (s.kind !== "cell") throw new Error(`expected a cell step, got ${s.kind}`);
        fromBefore ||= by(lines[s.row - 1]!)[s.col] === undefined;
        is[s.row - 1]![s.col] = written(s.value);
      }
      const all = (sheet: string[][]) => JSON.stringify(sheet);
      if (all(is) === all(should)) return "right";
      const sorted = (sheet: string[][]) => JSON.stringify(sheet.map((l) => l.join("|")).sort());
      if (sorted(is) === sorted(should)) return "swapped";
      return gone && fromBefore ? "untold" : "wrong";
    },
  };

  const fill = async (act: Extract<Act, { fill: string }>) => {
    const coffees = grid.slice(1).filter(isCoffee);
    const pool = act.fill === "every line" ? grid.slice(1) : coffees;
    const some = act.fill === "one coffee" ? pool.slice(act.at % Math.max(pool.length, 1)).slice(0, 1) : pool;
    // As the runs do: only what is empty.
    const lines = some.filter((l) => shown(l[act.col]) === "");
    if (lines.length === 0) return;
    const value = (): CellValue =>
      act.to === "a file"
        ? { kind: "fileChip", uri: chipOf(`scan-${files++}`).chipUris[0]! }
        : { kind: "text", text: act.to };
    const writes = lines.map((l) => ({ row: grid.indexOf(l), cells: [{ col: act.col, value: value() }] }));
    const cells = lines.map((line) => ({ line, col: act.col, was: EMPTY_CELL, before: by(line)[act.col] }));
    const ids = await month.writeAs(act.run ? "run" : "click", act.each ? writes.map((w) => [w]) : [writes]);
    for (const [i, id] of ids.entries()) {
      const own = act.each ? [cells[i]!] : cells;
      for (const { line, col } of own) by(line)[col] = id;
      played.made.push({ id, cells: own, tried: false });
    }
    played.runs.push(ids);
  };

  const hand = (act: Extract<Act, { hand: Hand }>) => {
    const row = 1 + (act.at % Math.max(grid.length - 1, 1));
    const line = grid[row];
    played.reordered ||= act.hand === "sort" || act.hand === "move";
    if (act.hand === "add") {
      grid.splice(
        row,
        0,
        ["02.10.2026", `Typed ${typed++}`, "€1.00", "", "", ""].map((t) => cell(t)),
      );
    } else if (line === undefined) return;
    else if (act.hand === "remove") grid.splice(row, 1);
    else if (act.hand === "move") grid.splice(1 + (act.to % (grid.length - 1)), 0, ...grid.splice(row, 1));
    else if (act.hand === "sort") {
      const lines = grid.splice(1);
      grid.push(...lines.sort((a, b) => shown(a[act.col]).localeCompare(shown(b[act.col]))));
    } else {
      if (act.hand === "clear" && shown(line[act.col]) === "") return;
      line[act.col] = cell(act.hand === "clear" ? "" : `Typed ${typed++}`);
      by(line)[act.col] = "hand";
    }
  };

  for (const act of world.acts) {
    if ("fill" in act) await fill(act);
    else if ("hand" in act) hand(act);
    else if (played.made.length > 0) {
      const one = played.made[act.undo % played.made.length]!;
      const plan = await month.plan([one.id]);
      check(played, plan);
      const changes = plan.undo.map(({ id }) => played.made.find((m) => m.id === id)!);
      if (changes.length === 0 || played.judge(plan) !== "right") continue;
      // A single action's changes go together, and one that stops does so in the first.
      if (act.stops === "never") await month.undo(plan);
      else await month.breakOff(plan, act.stops);
      for (const m of act.stops === "never" ? changes : changes.slice(0, 1)) {
        if (act.stops !== "before its write") {
          for (const { line, col, before } of m.cells) if (by(line)[col] === m.id) by(line)[col] = before;
        }
        m.tried = true;
      }
    }
  }
  return played;
}
