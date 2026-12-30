// Undo of a change to one of two bank lines that look the same: it is taken back on its own line, or kept. Through the
// real write path, on the fakes. Synthetic data only.

import { describe, expect, it } from "vitest";
import { cell } from "../src/sandbox/fakes/sheets";
import type { CellInfo, CellValue } from "../src/shared/sheet-cells";
import type { UndoPlan } from "../src/shared/undo/plan";
import { keptWords } from "../src/shared/undo/words";
import { drawWorld, play, type Played, type Verdict, type World } from "./helpers/equal-line-worlds";
import { DEMO_PROGRAM } from "./helpers/log-rows";
import { type MonthLog, monthLog, type RowWrite } from "./helpers/month-log";
import { forAllAsync } from "./helpers/property";

const [VENDOR, CATEGORY, DETAILS, RECEIPT] = [1, 3, 4, 5] as const;
const ALIKE =
  "Can't tell which row this was, since another has or had the same date, vendor and amount: Ask support to correct it";
const BY_HAND = "Changed by hand in the sheet since the run";

const line = (date: string, vendor: string, ...rest: string[]): CellInfo[] =>
  [date, vendor, "€3.50", ...rest, "", "", ""].slice(0, 6).map((t) => cell(t));
/** A coffee: two of these look the same. The rest is its Category, Details and Receipt. */
const coffee = (...rest: string[]) => line("05.10.2026", "Demo Cafe", ...rest);
const shop = () => line("01.10.2026", "Demo Shop", "Food");
const market = () => line("09.10.2026", "Demo Market", "Food");
const added = () => line("02.10.2026", "Added by hand", "Travel");

const text = (t: string): CellValue => ({ kind: "text", text: t });
const chip = (id: string): CellValue => ({ kind: "fileChip", uri: `https://drive.google.com/file/d/${id}/view` });
const set = (row: number, col: number, value: CellValue | string): RowWrite => ({
  row,
  cells: [{ col, value: typeof value === "string" ? text(value) : value }],
});

/** Each step's row now, and why each change is kept. */
const told = (plan: UndoPlan) => ({
  rows: plan.steps.map((s) => (s.kind === "cell" ? s.row : s.kind)),
  kept: plan.kept.map((k) => keptWords(k.reason, DEMO_PROGRAM)),
});
const column = ({ grid }: MonthLog, col: number): string[] => grid.slice(1).map((r) => r[col]?.text ?? "");

/** Coffees on rows 2 and 3, each marked by one run, a change each. */
async function marked(...lines: CellInfo[][]) {
  const month = await monthLog([shop(), coffee(), coffee(), market(), ...lines]);
  const [first, second] = await month.writeAs("run", [[set(2, RECEIPT, "N/A")], [set(3, RECEIPT, "N/A")]]);
  return { month, first: first!, second: second! };
}

describe("a change to one of two equal bank lines", () => {
  it("is undone on its own line when nothing moved", async () => {
    const { month, first, second } = await marked();

    expect(told(await month.plan([first]))).toEqual({ rows: [2], kept: [] });
    await month.undo(await month.plan([second]));

    expect(column(month, RECEIPT)).toEqual(["", "N/A", "", ""]);
    // The other one can still be undone after it.
    expect(told(await month.plan([first]))).toEqual({ rows: [2], kept: [] });
  });

  it.each<[string, (grid: CellInfo[][]) => void]>([
    ["added above both", (grid) => void grid.splice(1, 0, added())],
    ["removed above both", (grid) => void grid.splice(1, 1)],
    ["added between them", (grid) => void grid.splice(3, 0, added())],
  ])("is kept, with the reason, once a line was %s", async (_what, move) => {
    const { month, first, second } = await marked();
    move(month.grid);

    for (const id of [first, second]) expect(told(await month.plan([id]))).toEqual({ rows: [], kept: [ALIKE] });
  });

  it("is kept when its own line was removed, though only the other one is left", async () => {
    const { month, second } = await marked();
    month.grid.splice(3, 1);

    expect(told(await month.plan([second]))).toEqual({ rows: [], kept: [ALIKE] });
  });

  it("is kept when they differ in a cell the log has nothing of: a sort may have swapped them", async () => {
    const month = await monthLog([shop(), coffee("", "Two cups"), coffee("", "One cup")]);
    const [first] = await month.writeAs("run", [[set(2, RECEIPT, "N/A")], [set(3, RECEIPT, "N/A")]]);
    month.grid.push(...month.grid.splice(2, 1));

    expect(told(await month.plan([first!]))).toEqual({ rows: [], kept: [ALIKE] });
  });

  it("is undone when they differ only in what the log left at each row", async () => {
    const month = await monthLog([shop(), coffee(), coffee()]);
    await month.writeAs("run", [[set(2, DETAILS, "Two cups")], [set(3, DETAILS, "One cup")]]);
    const [, second] = await month.writeAs("run", [[set(2, RECEIPT, "N/A")], [set(3, RECEIPT, "N/A")]]);

    expect(told(await month.plan([second!]))).toEqual({ rows: [3], kept: [] });
    month.grid.push(...month.grid.splice(2, 1));
    expect(told(await month.plan([second!]))).toEqual({ rows: [], kept: [ALIKE] });
  });

  it("is kept when the other one held the same before the log did", async () => {
    const month = await monthLog([shop(), coffee("", "", "N/A"), coffee()]);
    const [change] = await month.writeAs("click", [[set(3, RECEIPT, "N/A")]]);

    expect(told(await month.plan([change!]))).toEqual({ rows: [], kept: [ALIKE] });
  });

  it("is kept when its vendor was the change, and both lines got the new one", async () => {
    const month = await monthLog([shop(), coffee(), coffee()]);
    const [, second] = await month.writeAs("run", [[set(2, VENDOR, "Demo Bakery")], [set(3, VENDOR, "Demo Bakery")]]);
    expect(told(await month.plan([second!]))).toEqual({ rows: [3], kept: [] });
    month.grid.splice(1, 0, added());

    expect(told(await month.plan([second!]))).toEqual({ rows: [], kept: [ALIKE] });
  });
});

describe("a change whose value only one of the equal lines holds", () => {
  it("is undone while it is at its number", async () => {
    const month = await monthLog([shop(), coffee(), coffee()]);
    const [change] = await month.writeAs("click", [[set(2, RECEIPT, "N/A")]]);

    expect(told(await month.plan([change!]))).toEqual({ rows: [2], kept: [] });
  });

  it.each([
    ["the row it was on shows another line", 2],
    ["the other line has its number now", 3],
  ])("is kept once %s", async (_what, row) => {
    const month = await monthLog([shop(), coffee(), coffee(), market()]);
    const [change] = await month.writeAs("click", [[set(row, RECEIPT, "N/A")]]);
    month.grid.splice(1, 0, added());

    expect(told(await month.plan([change!]))).toEqual({ rows: [], kept: [ALIKE] });
  });

  it("is undone wherever it is when the other line is gone", async () => {
    const month = await monthLog([shop(), coffee(), coffee()]);
    const [change] = await month.writeAs("click", [[set(2, RECEIPT, "N/A")]]);
    month.grid.splice(3, 1);
    month.grid.splice(1, 0, added());

    expect(told(await month.plan([change!]))).toEqual({ rows: [3], kept: [] });
  });

  it("is kept when its own line was cleared: the other one may have held it all along", async () => {
    const month = await monthLog([shop(), coffee(), coffee("", "", "N/A")]);
    const [change] = await month.writeAs("click", [[set(2, RECEIPT, "N/A")]]);
    month.grid[2]![RECEIPT] = cell("");

    expect(told(await month.plan([change!]))).toEqual({ rows: [], kept: [ALIKE] });
  });

  it("is kept once lines moved, also when it is a receipt's file", async () => {
    const month = await monthLog([shop(), coffee(), coffee()]);
    const [first, second] = await month.writeAs("run", [
      [set(2, RECEIPT, chip("scan-a"))],
      [set(3, RECEIPT, chip("scan-b"))],
    ]);
    expect(told(await month.plan([second!]))).toEqual({ rows: [3], kept: [] });
    month.grid.splice(1, 0, added());

    for (const id of [first!, second!]) expect(told(await month.plan([id]))).toEqual({ rows: [], kept: [ALIKE] });
  });

  it("is kept as changed by hand when neither holds it", async () => {
    const month = await monthLog([shop(), coffee(), coffee()]);
    const [change] = await month.writeAs("click", [[set(2, RECEIPT, "N/A")]]);
    month.grid[2]![RECEIPT] = cell("Asked for it");

    expect(told(await month.plan([change!]))).toEqual({ rows: [], kept: [BY_HAND] });
  });
});

describe("both equal lines, undone together", () => {
  const both = (value: string) => [set(2, CATEGORY, value), set(3, CATEGORY, value)];

  it("one change that wrote them alike puts both back, and is kept once they moved", async () => {
    const month = await monthLog([shop(), coffee("Fuel"), coffee("Rent"), market()]);
    const [change] = await month.writeAs("run", [both("Food")]);
    month.grid.splice(1, 0, added());
    expect(told(await month.plan([change!]))).toEqual({ rows: [], kept: [ALIKE] });
    month.grid.splice(1, 1);

    await month.undo(await month.plan([change!]));

    expect(column(month, CATEGORY)).toEqual(["Food", "Fuel", "Rent", "Food"]);
  });

  it("a run that filled each as a change of its own puts both back, also when they differ elsewhere", async () => {
    const month = await monthLog([shop(), coffee("", "Two cups"), coffee("", "One cup")]);
    const run = await month.writeAs("run", [[set(2, CATEGORY, "Food")], [set(3, CATEGORY, "Food")]]);

    await month.undo(await month.plan(run));

    expect(column(month, CATEGORY)).toEqual(["Food", "", ""]);
  });

  it("such a run keeps both once they moved, and never only one", async () => {
    const month = await monthLog([shop(), coffee(), coffee()]);
    const run = await month.writeAs("run", [[set(2, CATEGORY, "Food")], [set(3, CATEGORY, "Food")]]);
    month.grid.splice(1, 0, added());

    expect(told(await month.plan(run))).toEqual({ rows: [], kept: [ALIKE, ALIKE] });
  });

  it("neither gets the other's old Category, when a sort swapped two that had different ones", async () => {
    const month = await monthLog([shop(), coffee("Fuel", "Two cups"), coffee("Rent", "One cup")]);
    const run = await month.writeAs("run", [[set(2, CATEGORY, "Food")], [set(3, CATEGORY, "Food")]]);
    month.grid.push(...month.grid.splice(2, 1));

    expect(told(await month.plan(run))).toEqual({ rows: [], kept: [ALIKE, ALIKE] });
  });

  it.each([
    ["the first that is written", 3],
    ["the last", 2],
  ])("neither is written when %s was edited after the undo was planned", async (_which, row) => {
    const month = await monthLog([shop(), coffee("", "Two cups"), coffee("", "One cup")]);
    const run = await month.writeAs("run", [[set(2, RECEIPT, "N/A")], [set(3, RECEIPT, "N/A")]]);
    const plan = await month.plan(run);
    expect(told(plan).rows).toEqual([3, 2]);
    month.grid[row]![RECEIPT] = cell("Asked for it");
    const before = column(month, RECEIPT);

    await expect(month.undo(plan)).rejects.toThrow("didn't go back whole");
    expect(column(month, RECEIPT)).toEqual(before);
  });

  it("neither is put back this way when one of them has to be kept for another reason", async () => {
    const month = await monthLog([shop(), coffee("", "Two cups"), coffee("", "One cup"), market()]);
    // One change marks a coffee and another line, whose mark was edited since.
    const run = await month.writeAs("run", [
      [set(2, RECEIPT, "N/A"), set(4, CATEGORY, "Travel")],
      [set(3, RECEIPT, "N/A")],
    ]);
    expect((await month.plan(run)).steps).toHaveLength(3);
    month.grid[4]![CATEGORY] = cell("Rent");

    expect((await month.plan(run)).steps).toEqual([]);
  });
});

describe("an undo that broke off on one of two equal lines", () => {
  it.each(["before its write", "after its write"] as const)("can be finished when it stopped %s", async (stops) => {
    const { month, first, second } = await marked();
    await month.breakOff(await month.plan([second]), stops);

    const again = await month.plan([second]);
    expect(again.steps).toHaveLength(stops === "before its write" ? 1 : 0);
    if (stops === "before its write") await month.undo(again);

    expect(column(month, RECEIPT)).toEqual(["", "N/A", "", ""]);
    expect(told(await month.plan([first]))).toEqual({ rows: [2], kept: [] });
  });
});

describe("whatever a person did to the month since", () => {
  /** Every change alone, and every run whole. */
  const plans = async ({ month, made, runs }: Played): Promise<UndoPlan[]> => {
    const asked = [...made.map((m) => [m.id]), ...runs.filter((ids) => ids.length > 1)];
    const log = await month.log();
    return Promise.all(asked.map((ids) => month.plan(ids, log)));
  };

  it("an undo writes to its own line among equal ones, or to none", { timeout: 60_000 }, async () => {
    const seen: Record<Verdict | "undone" | "alike", number> = {
      right: 0,
      swapped: 0,
      untold: 0,
      wrong: 0,
      undone: 0,
      alike: 0,
    };
    const check = (played: Played, plan: UndoPlan): void => {
      const verdict = played.judge(plan);
      seen[verdict]++;
      if (plan.undo.length > 0) seen.undone++;
      if (plan.kept.some((k) => k.reason.kind === "rows alike")) seen.alike++;
      expect(verdict).not.toBe("wrong");
      // Lines keep their order when one is added or removed, so only a sort or a drag can swap two.
      if (verdict === "swapped") expect(played.reordered).toBe(true);
    };
    // Changes that are there still, on their own line, and of those the ones kept because the lines look the same.
    const safe = { all: 0, kept: 0 };
    await forAllAsync({ seed: 5861, runs: 1500 }, drawWorld(true), async (world) => {
      const played = await play(world, check);
      for (const plan of await plans(played)) check(played, plan);
      const log = await played.month.log();
      for (const { id, tried } of played.made) {
        if (tried || !played.isWhole(id)) continue;
        safe.all++;
        const { kept } = await played.month.plan([id], log);
        if (kept.some((k) => k.change.id === id && k.reason.kind === "rows alike")) safe.kept++;
      }
    });
    // The price, in worlds where most equal lines hold something from before the log.
    expect(safe.kept).toBeLessThan(safe.all / 2);
    expect(seen.undone).toBeGreaterThan(1000);
    expect(seen.alike).toBeGreaterThan(300);
    // What no log can tell: its own line was cleared or removed, and an equal one held the same from before the log. It
    // stays rare, though these worlds have far more such lines than a real month.
    expect(seen.untold).toBeLessThan(seen.undone / 50);
  });

  it(
    "a run that filled equal lines is undone whole when nothing moved and only they hold it",
    { timeout: 60_000 },
    async () => {
      let runs = 0;
      const still = (w: World): World => ({ ...w, acts: w.acts.filter((a) => "fill" in a) });
      await forAllAsync({ seed: 5863, runs: 400 }, drawWorld(true), async (world) => {
        const played = await play(still(world));
        const { month } = played;
        const log = await month.log();
        for (const ids of played.runs) {
          const cells = played.made.filter((m) => ids.includes(m.id)).flatMap((m) => m.cells);
          const { col } = cells[0]!;
          const own = cells.map((c) => c.line);
          const equal = own.filter((l) => l[VENDOR]!.text === "Demo Cafe");
          const value = equal[0]?.[col]?.text;
          const another = month.grid.some(
            (l) => l[VENDOR]!.text === "Demo Cafe" && !own.includes(l) && l[col]!.text === value,
          );
          if (equal.length < 2 || another) continue;
          runs++;
          expect((await month.plan(ids, log)).kept).toEqual([]);
        }
      });
      expect(runs).toBeGreaterThan(100);
    },
  );

  it("no change is kept for looking the same when no two lines do", { timeout: 60_000 }, async () => {
    await forAllAsync({ seed: 5862, runs: 500 }, drawWorld(false), async (world) => {
      for (const plan of await plans(await play(world))) {
        expect(plan.kept.filter((k) => k.reason.kind === "rows alike")).toEqual([]);
      }
    });
  });
});
