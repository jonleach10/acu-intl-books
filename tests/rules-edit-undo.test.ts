// A planned rule change through the real write path and undo's planner: what the write is handed is enough to make the
// change, to refuse it when a cell moved on, and to take it back. On the in-memory sheets. Synthetic data only.

import { describe, expect, it } from "vitest";
import { fakePorts } from "../src/sandbox/fakes/ports";
import { cell, type FakeSheets } from "../src/sandbox/fakes/sheets";
import { parseDate } from "../src/shared/dates";
import { groupLog, parseLog } from "../src/shared/log/read";
import { LogStore } from "../src/shared/log/store";
import { planRuleChange, type RuleChange, type RulePlan } from "../src/shared/rules/edit";
import { readRuleTabs } from "../src/shared/rules/load";
import { GRID, type RuleTab } from "../src/shared/rules/read";
import { ruleLines } from "../src/shared/rules/rows";
import { VENDORS_HEADERS } from "../src/shared/rules/tabs";
import { CATEGORIES_HEADERS, CATEGORIES_TAB } from "../src/shared/settings";
import { buildUpdateCellsRequest } from "../src/shared/sheet-cells";
import { planUndo, type UndoStep } from "../src/shared/undo/plan";
import { adminOverwrite, type SeenCell } from "../src/shared/write-path/admin-overwrite";
import { withLog, WriteRefused } from "../src/shared/write-path/run";
import { DEMO_PERSON, DEMO_PROGRAM, demoContext, toolSpreadsheetIn } from "./helpers/log-rows";
import { CATEGORIES, type Rows, rulesNow, tabCells } from "./helpers/rule-tabs";

const TABS = ["Vendors", "Credits", "Tags"] as const;
const SETTINGS = { otherCreditsCategory: "Other income" };
const ROWS: Rows = {
  Vendors: [
    { "Bank text starts with": "EXAMPLE BOOKS", Vendor: "Example Books", Category: "Books" },
    { "Bank text starts with": "EXAMPLE CLINIC", "Don't offer again": "Yes" },
  ],
  Tags: [{ Tag: "Events", "Vendor rule": "example books" }],
};

async function build() {
  const fakes = fakePorts(DEMO_PROGRAM, { now: new Date("2026-12-23T09:00:00Z"), person: DEMO_PERSON });
  const { tool } = await toolSpreadsheetIn(fakes);
  const sheet = fakes.sheet(tool.id);
  const { tabs } = rulesNow(ROWS);
  for (const tab of TABS)
    await sheet.addTab(
      tab,
      tabs[GRID[tab]].map((r) => [...r]),
    );
  await sheet.addTab(CATEGORIES_TAB, tabCells(CATEGORIES_HEADERS, CATEGORIES));
  const ports = withLog(fakes, demoContext(tool, { holdsLock: false, why: "A vendor rule" }));
  const now = async () => ({ ...(await readRuleTabs(sheet))!, settings: SETTINGS });

  const plan = async (change: RuleChange) => {
    const p = planRuleChange(await now(), change, { today: parseDate("23.12.2026") });
    if (!p.ok) throw new Error(p.refusals[0]!.sentence);
    return p;
  };
  /** Writes as the app's action does: every cell of the plan is named in the overwrite, one batch for them all. */
  const write = (cells: Written[], seen: SeenCell[]) =>
    ports.under(
      "rule",
      "Change a vendor rule",
      async () => {
        const logged = await ports.openSheets(tool);
        const ids = new Map((await logged.listTabs()).map((t) => [t.title, t.sheetId]));
        await logged.batchUpdate(cells.map((c) => buildUpdateCellsRequest(ids.get(c.tab)!, c)));
      },
      adminOverwrite(seen),
    );
  const make = (p: Planned) => write(p.cells, [...p.cells, ...p.alsoSeen]);
  const undo = async (): Promise<Extract<UndoStep, { kind: "cell" }>[]> => {
    const store = new LogStore({ drive: fakes.drive, openSpreadsheet: async (id) => fakes.sheet(id) }, tool.id);
    const groups = groupLog(parseLog(await (await store.find(2026))!.read(), 2026));
    const grids = new Map(await Promise.all(TABS.map(async (t) => [t as string, await sheet.readCells(t)] as const)));
    const planned = planUndo([...groups.changes.values()], groups, {
      cells: (where, t) => (where === "Tool spreadsheet" ? (grids.get(t) ?? null) : null),
      file: () => null,
      labels: () => null,
      labelId: () => null,
      testCopy: true,
      inboxes: [],
      folderGone: () => false,
      duplicatesTwice: () => false,
      monthFolder: () => true,
    });
    kept = planned.kept.map((k) => k.reason.kind);
    return planned.steps.filter((s) => s.kind === "cell");
  };
  /** Why the last undo planned kept a change. */
  let kept: string[] = [];
  const takeBack = async (steps: Awaited<ReturnType<typeof undo>>): Promise<void> => {
    for (const s of steps) {
      const cell = { tab: s.tab as RuleTab, row: s.row, col: s.col, value: s.value as Written["value"] };
      await write([cell], [{ ...s, seen: "text" in s.seen ? s.seen.text : "" }]);
    }
  };
  return { sheet, now, plan, make, undo, takeBack, ports, kept: () => kept };
}
type Planned = Extract<RulePlan, { ok: true }>;
type Written = Pick<Planned["cells"][number], "tab" | "row" | "col" | "value">;

/** Each filled cell of the rule tabs, by its place. */
const filled = (sheet: FakeSheets): string[] =>
  TABS.flatMap((tab) =>
    sheet
      .tab(tab)
      .grid.flatMap((r, row) => r.flatMap((c, col) => (c.text === "" ? [] : [`${tab} ${row} ${col} ${c.text}`]))),
  );
const refIn = (now: Awaited<ReturnType<Awaited<ReturnType<typeof build>>["now"]>>, tab: RuleTab, at: number) => {
  const line = ruleLines(tab, now.tabs[GRID[tab]])!.lines[at]!;
  return { id: line.id!, shows: line.shows };
};

describe("a planned rule change, written and undone", () => {
  it.each<[string, (now: Parameters<typeof refIn>[0]) => RuleChange]>([
    [
      "a new rule under the last one",
      () => ({
        do: "add",
        tab: "Vendors",
        fields: { "Bank text starts with": "EXAMPLE CAFE", Vendor: "Example Cafe", Category: "Supplies" },
      }),
    ],
    [
      "a flag row filled in",
      () => ({ do: "add", tab: "Vendors", fields: { "Bank text starts with": "EXAMPLE CLINIC", Vendor: "Clinic" } }),
    ],
    [
      "a new bank text, its tag with it, and a Category cleared",
      (now) => ({
        do: "edit",
        tab: "Vendors",
        rule: refIn(now, "Vendors", 0),
        fields: { "Bank text starts with": "EXAMPLE BOOKSHOP", Category: "" },
      }),
    ],
    [
      "a new credit rule, one of whose two names is blank",
      () => ({ do: "add", tab: "Credits", fields: { "Text contains": "bonus", Category: "Refunds" } }),
    ],
    ["a rule turned off", (now) => ({ do: "turn off", tab: "Tags", rule: refIn(now, "Tags", 0) }) as RuleChange],
  ])("%s", async (_what, change) => {
    const { sheet, now, plan, make, undo, takeBack, ports, kept } = await build();
    const before = filled(sheet);
    const p = await plan(change(await now()));

    await make(p);
    expect(ports.refused()).toEqual([]);
    expect(filled(sheet)).not.toEqual(before);

    const steps = await undo();
    expect(kept()).toEqual([]);
    expect(steps).toHaveLength(p.cells.length);
    await takeBack(steps);
    expect(ports.refused()).toEqual([]);
    expect(filled(sheet)).toEqual(before);
  });

  it("leaves a number and a date in the rule's other cells as they are, and is kept once one of them is edited", async () => {
    const { sheet, now, plan, make, undo, takeBack, ports, kept } = await build();
    const books = () => sheet.tab("Vendors").grid[1]!;
    const col = (column: (typeof VENDORS_HEADERS)[number]) => VENDORS_HEADERS.indexOf(column);
    const number = { ...cell("42"), numberValue: 42 };
    const date = { ...cell("01.12.2026"), numberValue: 46357 };
    books()[col("Vendor")] = number;
    books()[col("Turned off on")] = date;
    const p = await plan({
      do: "edit",
      tab: "Vendors",
      rule: refIn(await now(), "Vendors", 0),
      fields: { Category: "Supplies" },
    });
    // The plan has only the text these two show, so writing `alsoSeen` back would turn them into text.
    expect(p.alsoSeen.map((c) => c.seen)).toEqual(expect.arrayContaining(["42", "01.12.2026"]));

    await make(p);
    expect(books()[col("Vendor")]).toEqual(number);
    expect(books()[col("Turned off on")]).toEqual(date);

    // The rule says something else now, though not in a cell the change wrote.
    books()[col("Vendor")] = cell("By hand");
    expect([await undo(), kept()]).toEqual([[], ["changed by hand"]]);

    books()[col("Vendor")] = number;
    await takeBack(await undo());
    expect(ports.refused()).toEqual([]);
    expect(books().map((c) => c.text)).toEqual(["EXAMPLE BOOKS", "42", "Books", "", "", "", "01.12.2026"]);
    expect([books()[col("Vendor")], books()[col("Turned off on")]]).toEqual([number, date]);
  });

  it("is refused by the write path in a cell someone changed in between", async () => {
    const { sheet, now, plan, make, ports } = await build();
    const p = await plan({
      do: "edit",
      tab: "Vendors",
      rule: refIn(await now(), "Vendors", 0),
      fields: { Category: "Supplies" },
    });
    sheet.tab("Vendors").grid[1]![2]!.text = "Travel";
    await expect(make(p)).rejects.toThrow(WriteRefused);
    expect(ports.refused()).toMatchObject([{ tab: "Vendors", row: 2, reason: "changed since you looked" }]);
    expect(sheet.cellAt("Vendors", 1, 2).text).toBe("Travel");
  });
});
