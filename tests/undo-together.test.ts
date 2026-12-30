// What undo leaves alone, and what it takes back together: an item line a change added, rows added elsewhere, and the
// changes of one single action. The planner and its words, on rows built with `buildLogRow`. Synthetic data only.

import { describe, expect, it } from "vitest";
import { buildLogRow, type Exact, type LogEntry } from "../src/shared/log/format";
import { groupLog, type LogGroups, parseLog } from "../src/shared/log/read";
import { ITEM_COLUMNS, ITEMS_TAB } from "../src/shared/items/line";
import type { CellInfo } from "../src/shared/sheet-cells";
import { IMPORT_LEDGER } from "../src/shared/undo/handlers";
import { planUndo, type UndoNow, type UndoPlan, undoReads } from "../src/shared/undo/plan";
import { describeChange, keptWords } from "../src/shared/undo/words";
import { cell, headerRow } from "../src/sandbox/fakes/sheets";
import { LEDGER_TAB } from "../src/tools/import-bank-statement/ledger";
import { UNDONE_WHOLE } from "../src/shared/write-path/run";
import { DEMO_PERSON, DEMO_PROGRAM } from "./helpers/log-rows";

const ACTION = "20261116-100400-c3d4e5";
const UNDO = "20261117-090000-d4e5f6";
const RUN = "20261114-152005-a1b2c3";
const OCT = "(10) October 2026";
const TOOL = "Tool spreadsheet" as const;

const text = (t: string): Exact => ({ kind: "text", text: t });
const EMPTY: Exact = { kind: "empty" };

/** October's lines: each vendor on a row of its own, from row 2. */
const VENDORS = ["Example Books", "Example Shop", "Example Market"];
const rowIs = (n: number) => `1${n}.10.2026 · ${VENDORS[n]!} · €24.9${n}`;

function entry(n: number, over: Partial<LogEntry> = {}): LogEntry {
  return {
    time: new Date("2026-11-16T09:04:00.000Z"),
    offsetMinutes: 60,
    run: ACTION,
    person: DEMO_PERSON,
    why: "Category from the vendor rule: EXAMPLE",
    change: `${ACTION}-${n}`,
    kind: "cell",
    where: "Finance sheet",
    via: "app",
    version: "0.1.0",
    ...over,
  };
}
/** Change `n` fills the Category of October's line `n - 1`. */
const fill = (n: number, over: Partial<LogEntry> = {}): LogEntry =>
  entry(n, {
    tab: OCT,
    row: n + 1,
    column: "Category",
    rowIs: rowIs(n - 1),
    oldExact: EMPTY,
    newExact: text("Books"),
    ...over,
  });
/** One cell of a line change `n` added to the Needs attention tab, on row 5. */
const itemCell = (n: number, column: string, value: string, over: Partial<LogEntry> = {}): LogEntry =>
  entry(n, {
    kind: "row added",
    where: TOOL,
    tab: ITEMS_TAB,
    row: 5,
    column,
    oldExact: EMPTY,
    newExact: text(value),
    ...over,
  });

const logOf = (...entries: LogEntry[]): LogGroups => groupLog(parseLog(entries.map(buildLogRow), 2026));

/** October now, with each line's Category; and any other tab. */
function nowWith(categories: string[], tabs: Record<string, CellInfo[][]> = {}): UndoNow {
  const october = [
    headerRow(),
    ...categories.map((c, i) => [cell(`1${i}.10.2026`), cell(VENDORS[i]!), cell(`€24.9${i}`), cell(c)]),
  ];
  const all: Record<string, CellInfo[][]> = { [`Finance sheet/${OCT}`]: october, ...tabs };
  return {
    cells: (where, tab) => all[`${where}/${tab}`] ?? null,
    file: () => null,
    labels: () => null,
    labelId: () => null,
    testCopy: true,
    inboxes: [],
    folderGone: () => false,
    duplicatesTwice: () => false,
    monthFolder: () => true,
  };
}
const pick = (groups: LogGroups, ...ns: number[]) => ns.map((n) => groups.changes.get(`${ACTION}-${n}`)!);
const told = (plan: UndoPlan) => ({
  undone: plan.undo.map((c) => c.n),
  kept: plan.kept.map((k) => [k.change.n, keptWords(k.reason, DEMO_PROGRAM)]),
  untouched: plan.untouched.map((c) => c.n),
});

const PART = "Part of the same change as Example Books, 10.10.2026, €24.90, October";
const BY_HAND = "Changed by hand in the sheet since the run";

describe("a single action's changes are undone together", () => {
  const rule = logOf(fill(1), fill(2), fill(3));
  const all = pick(rule, 1, 2, 3);

  it("undoes them all, the first one last, when none changed since", () => {
    expect(told(planUndo(all, rule, nowWith(["Books", "Books", "Books"])))).toEqual({
      undone: [3, 2, 1],
      kept: [],
      untouched: [],
    });
  });

  it("keeps them all when the first is kept, and says what each is part of", () => {
    const plan = planUndo(all, rule, nowWith(["Office", "Books", "Books"]));

    expect(plan.steps).toEqual([]);
    expect(told(plan)).toEqual({
      undone: [],
      kept: [
        [3, PART],
        [2, PART],
        [1, BY_HAND],
      ],
      untouched: [],
    });
  });

  it("keeps only the later change that differs, and undoes the others", () => {
    expect(told(planUndo(all, rule, nowWith(["Books", "Office", "Books"])))).toEqual({
      undone: [3, 1],
      kept: [[2, BY_HAND]],
      untouched: [],
    });
  });

  it("takes in the action's other changes when only some are named, and reads what they need", () => {
    const some = pick(rule, 2);

    expect(told(planUndo(some, rule, nowWith(["Books", "Books", "Books"]))).undone).toEqual([3, 2, 1]);
    expect(planUndo(some, rule, nowWith(["Office", "Books", "Books"])).steps).toEqual([]);

    const apart = logOf(fill(1, { tab: "(9) September 2026" }), fill(2));
    expect(undoReads(pick(apart, 2), apart).tabs.map((t) => t.tab)).toEqual([OCT, "(9) September 2026"]);
  });

  it("keeps the first when a kept later change wrote over it, and so all of them", () => {
    const over = logOf(
      fill(1),
      fill(2),
      fill(3, { row: 2, rowIs: rowIs(0), oldExact: text("Books"), newExact: text("Travel") }),
    );

    const plan = planUndo(pick(over, 1, 2, 3), over, nowWith(["Office", "Books"]));

    expect(plan.steps).toEqual([]);
    expect(told(plan).kept.map(([n]) => n)).toEqual([3, 2, 1]);
  });

  it("checks an older change again once a newer action is kept whole", () => {
    // The run filled line 2 and the admin's action then changed it. The action's first change was edited by hand since,
    // so nothing of it is undone, and the run's cell still holds the action's value.
    const older = { run: RUN, change: `${RUN}-1`, why: "Vendor rule: Office" };
    const start = entry(1, { ...older, kind: "run started", where: TOOL, change: "" });
    const groups = logOf(
      start,
      fill(2, { ...older, newExact: text("Office") }),
      fill(1),
      fill(2, { oldExact: text("Office") }),
    );
    const both = [groups.changes.get(`${RUN}-1`)!, ...pick(groups, 1, 2)];

    const kept = planUndo(both, groups, nowWith(["Travel", "Books"]));
    const undone = planUndo(both, groups, nowWith(["Books", "Books"]));

    expect(kept.steps).toEqual([]);
    expect(kept.kept.map((k) => k.reason.kind)).toEqual([
      "part of a kept change",
      "changed by hand",
      "changed by a later change",
    ]);
    expect(undone.kept).toEqual([]);
    expect(undone.steps.map((s) => s.change)).toEqual([`${ACTION}-2`, `${ACTION}-1`, `${RUN}-1`]);
  });

  it("goes on with the rest once the first was undone, as when an undo stopped or a line was put right since", () => {
    const undone = fill(1, {
      run: UNDO,
      change: `${UNDO}-1`,
      undoes: `${ACTION}-1`,
      oldExact: text("Books"),
      newExact: EMPTY,
    });
    const groups = logOf(fill(1), fill(2), fill(3), undone);

    const plan = planUndo(pick(groups, 1, 2, 3), groups, nowWith(["", "Books", "Office"]));

    expect(told(plan)).toEqual({
      undone: [2],
      kept: [
        [3, BY_HAND],
        [1, "Already undone on 16.11.2026 at 10:04"],
      ],
      untouched: [],
    });
  });

  it("tells a later change that was undone, or that is an undo, as what it is", () => {
    const back = { run: UNDO, change: `${UNDO}-1`, undoes: `${ACTION}-2`, oldExact: text("Books"), newExact: EMPTY };
    const allBack = entry(1, { ...back, kind: "undo", where: TOOL, why: UNDONE_WHOLE, oldExact: null, newExact: null });
    const groups = logOf(fill(1), fill(2), fill(2, back), allBack);

    const plan = planUndo(pick(groups, 1, 2), groups, nowWith(["Office", ""]));

    expect(told(plan).kept).toEqual([
      [2, "Already undone on 16.11.2026 at 10:04"],
      [1, BY_HAND],
    ]);
  });

  it("offers no later change whose undo was only tried while the first one is kept", () => {
    const tried = { run: UNDO, change: `${UNDO}-1`, undoes: `${ACTION}-2`, oldExact: text("Books"), newExact: EMPTY };
    const groups = logOf(fill(1), fill(2), fill(2, tried));

    const plan = planUndo(pick(groups, 1, 2), groups, nowWith(["Office", "Books"]));

    expect(plan.steps).toEqual([]);
    expect(told(plan).kept).toEqual([
      [2, PART],
      [1, BY_HAND],
    ]);
  });

  it("holds for a single action only: a run's changes are each undone or kept alone", () => {
    const start = entry(1, { kind: "run started", where: TOOL, change: "", why: "Fill categories" });
    const run = logOf(start, fill(1), fill(2), fill(3));

    expect(told(planUndo(pick(run, 1, 2, 3), run, nowWith(["Office", "Books", "Books"])))).toEqual({
      undone: [3, 2],
      kept: [[1, BY_HAND]],
      untouched: [],
    });
    expect(told(planUndo(pick(run, 2), run, nowWith(["Books", "Books", "Books"]))).undone).toEqual([2]);
  });

  it("gives another digest when anything it read on the way changes, though the plan is the same", () => {
    const digest = (now: UndoNow) => planUndo(all, rule, now).digest;
    const kept = nowWith(["Office", "Books", "Books"]);

    expect(digest(kept)).toBe(digest(nowWith(["Office", "Books", "Books"])));
    expect(digest(kept)).not.toBe(digest(nowWith(["Office", "Books", "Travel"])));
  });
});

describe("a change that wrote two rows which can't be told apart now", () => {
  it("is kept, also in a month tab: two lines with the same words, and one was removed", () => {
    const groups = logOf(fill(1), fill(1, { row: 3, oldExact: text("Travel") }));
    const both = planUndo(pick(groups, 1), groups, nowWith(["Books"]));

    expect(both.steps).toEqual([]);
    expect(both.kept.map((k) => k.reason.kind)).toEqual(["rows alike"]);
  });

  it("is undone when each still has a row of its own", () => {
    const groups = logOf(fill(1), fill(1, { row: 3, rowIs: rowIs(1), oldExact: text("Travel") }));
    expect(planUndo(pick(groups, 1), groups, nowWith(["Books", "Books"])).steps).toHaveLength(2);
  });
});

describe("what a kept change's part of is told by", () => {
  const partOf = (first: Partial<LogEntry>) => {
    const groups = logOf(entry(1, first));
    return keptWords({ kind: "part of a kept change", first: groups.changes.get(`${ACTION}-1`)! }, DEMO_PROGRAM);
  };

  it.each<[string, Partial<LogEntry>, string]>([
    ["its row", { tab: OCT, row: 2, column: "Category", rowIs: rowIs(0) }, PART],
    [
      "its tab, for a row with no words of its own",
      { where: TOOL, tab: "Vendors", row: 7, column: "Category" },
      "Part of the same change as a row in the Vendors tab",
    ],
    [
      "its file",
      { kind: "file moved", where: "Drive", what: { name: "Example Shop.pdf", id: "scan-1" } },
      "Part of the same change as Example Shop.pdf",
    ],
    ["nothing it can name", { kind: "label", where: "Gmail", what: { id: "msg-1" } }, "Part of a change that is kept"],
  ])("%s", (_what, first, words) => {
    expect(partOf(first)).toBe(words);
  });

  it("never by a row number, nor with a bank identifier somebody typed in the log", () => {
    const groups = logOf(entry(1, { where: TOOL, tab: "Vendors", row: 17, column: "Category" }));
    const first = groups.changes.get(`${ACTION}-1`)!;
    const typed = { ...first, rows: [{ ...first.rows[0]!, tab: "DE00 1234 5678 9012 3456 78" }] };

    expect(keptWords({ kind: "part of a kept change", first }, DEMO_PROGRAM)).not.toContain("17");
    expect(keptWords({ kind: "part of a kept change", first: typed }, DEMO_PROGRAM)).not.toContain("1234");
  });
});

describe("a line added to the Needs attention tab", () => {
  const items = [
    ITEM_COLUMNS.map((c) => cell(c)),
    ...Array.from({ length: 3 }, () => [cell("x")]),
    [cell("receipt-wait:1"), cell("2")],
  ];
  const now = (category: string) => nowWith([category], { [`${TOOL}/${ITEMS_TAB}`]: items });

  it("is left as it is, and the rest of its change is undone", () => {
    const groups = logOf(fill(1), itemCell(1, "Key", "receipt-wait:1"), itemCell(1, "Kind", "2"));

    const plan = planUndo(pick(groups, 1), groups, now("Books"));

    expect(told(plan)).toEqual({ undone: [1], kept: [], untouched: [] });
    expect(plan.steps.map((s) => s.kind === "cell" && [s.tab, s.column])).toEqual([[OCT, "Category"]]);
  });

  it("is left with the cells its own change filled on it later", () => {
    const later = { kind: "cell" as const };
    const groups = logOf(
      itemCell(1, "Key", "receipt-wait:1"),
      itemCell(1, "Kind", "2"),
      itemCell(1, "Label", "Ask someone", later),
      itemCell(1, "Kind", "3", { ...later, oldExact: text("2") }),
      fill(1),
    );

    expect(told(planUndo(pick(groups, 1), groups, now("Books")))).toEqual({ undone: [1], kept: [], untouched: [] });
  });

  it("is nothing to undo by itself, also logged as one row, and never holds back its action", () => {
    const alone = logOf(itemCell(1, "Key", "receipt-wait:1"));
    const counted = logOf(entry(1, { kind: "row added", where: TOOL, tab: ITEMS_TAB, newValue: "2 lines" }));
    const first = logOf(itemCell(1, "Key", "receipt-wait:1"), fill(2));

    expect(told(planUndo(pick(alone, 1), alone, nowWith([]))).untouched).toEqual([1]);
    expect(told(planUndo(pick(counted, 1), counted, nowWith([]))).untouched).toEqual([1]);
    expect(told(planUndo(pick(first, 1, 2), first, nowWith(["", "Books"])))).toEqual({
      undone: [2],
      kept: [],
      untouched: [1],
    });
  });
});

describe("imported rows", () => {
  const added = (over: Partial<LogEntry>) => entry(1, { kind: "row added", row: 2, column: "Date", ...over });
  const reason = (over: Partial<LogEntry>) => {
    const groups = logOf(added(over));
    return told(planUndo(pick(groups, 1), groups, nowWith([]))).kept[0]?.[1];
  };

  it.each<[string, Partial<LogEntry>, string]>([
    ["a month tab", { tab: OCT }, "Imported rows: Undo the import on its own"],
    [
      "the Import ledger in the finance sheet",
      { tab: LEDGER_TAB, row: undefined, column: undefined, newValue: "4 lines" },
      "Imported rows: Undo the import on its own",
    ],
    [
      "the Import ledger in the tool spreadsheet",
      { where: TOOL, tab: LEDGER_TAB, row: undefined, column: undefined, newValue: "4 lines" },
      "Imported rows: Undo the import on its own",
    ],
    ["the Cash tab", { tab: "Cash" }, "This kind of change can't be undone yet"],
    ["another tab of the tool spreadsheet", { where: TOOL, tab: "Vendors" }, "This kind of change can't be undone yet"],
    [
      "a finance tab named as the items' is",
      { where: "Finance sheet", tab: ITEMS_TAB },
      "This kind of change can't be undone yet",
    ],
  ])("are said of a row added to %s, or not", (_where, over, words) => {
    expect(reason(over)).toBe(words);
  });

  it("knows the ledger by the name the import gives it", () => {
    expect(IMPORT_LEDGER).toBe(LEDGER_TAB);
  });
});

describe("a change that added an item line, in words", () => {
  const words = (...entries: LogEntry[]) => {
    const { words, more } = describeChange(logOf(...entries).changes.get(`${ACTION}-1`)!, DEMO_PROGRAM);
    return [words, more(3)];
  };

  it("is told by what else it did, and is never called an import", () => {
    expect(words(itemCell(1, "Key", "receipt-wait:1"), fill(1))[0]).toBe(
      "Changed Category for Example Books, 10.10.2026, €24.90, October",
    );
  });

  it("is an item added when it did nothing else", () => {
    expect(words(itemCell(1, "Key", "receipt-wait:1"), itemCell(1, "Kind", "2"))).toEqual([
      "Added a needs-attention item",
      "Added 3 more needs-attention items",
    ]);
  });

  it("a row added elsewhere is told by its Why", () => {
    expect(words(entry(1, { kind: "row added", tab: "Cash", row: 4, column: "A", why: "A cash line" }))[0]).toBe(
      "A cash line",
    );
  });
});
