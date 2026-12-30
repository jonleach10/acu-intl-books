// A planned rule change made by an admin's single action, while somebody moves the rows or the columns of the tab by
// hand. A test-only action makes it, so that its plan can be held back, through the app's own wiring on the fakes. Three
// moments: before the action plans, between its plan and its last look at the cells, and between that look and the write.
// The app's own action, with the bank lines it fills, is in app-change-rule.test.ts. Synthetic data only.

import { describe, expect, it } from "vitest";
import { type ActionResult, CELL_CHANGED, singleAction } from "../src/app/server/single-action";
import { cell } from "../src/sandbox/fakes/sheets";
import { parseDate } from "../src/shared/dates";
import { planRuleChange, type RuleChange, type RulePlan } from "../src/shared/rules/edit";
import { readRuleTabs, type RulesSheetsPort } from "../src/shared/rules/load";
import { GRID, type RuleTab } from "../src/shared/rules/read";
import { ruleLines } from "../src/shared/rules/rows";
import { CATEGORIES_HEADERS, CATEGORIES_TAB } from "../src/shared/settings";
import { buildUpdateCellsRequest, type CellInfo } from "../src/shared/sheet-cells";
import { atLook, buildApp, readLog, TOOL } from "./helpers/app-context";
import { CATEGORIES, type Rows, rulesNow, tabCells } from "./helpers/rule-tabs";

const TABS = ["Vendors", "Credits", "Tags"] as const;
type Planned = Extract<RulePlan, { ok: true }>;
type Grid = CellInfo[][];

/** CAFE, on row 3, is the rule that is changed. Its neighbours leave the same cells blank. */
const ROWS: Rows = {
  Vendors: [
    { "Bank text starts with": "EXAMPLE BOOKS", Vendor: "Example Books" },
    { "Bank text starts with": "EXAMPLE CAFE", Vendor: "Example Cafe" },
    { "Bank text starts with": "EXAMPLE GYM", Vendor: "Example Gym" },
  ],
  Tags: [
    { Tag: "Events", "Vendor rule": "EXAMPLE BOOKS" },
    { Tag: "Term 1", "Vendor rule": "EXAMPLE CAFE" },
  ],
};

async function build() {
  const built = buildApp();
  const { fakes } = built;
  const tool = fakes.sheet(TOOL);
  const { tabs } = rulesNow(ROWS);
  for (const tab of TABS)
    await tool.addTab(
      tab,
      tabs[GRID[tab]].map((r) => [...r]),
    );
  await tool.addTab(CATEGORIES_TAB, tabCells(CATEGORIES_HEADERS, CATEGORIES));

  const read = async (from: RulesSheetsPort) => ({
    ...(await readRuleTabs(from))!,
    settings: { otherCreditsCategory: "Other income" },
  });
  const plan = async (change: RuleChange, from: RulesSheetsPort = tool): Promise<Planned> => {
    const p = planRuleChange(await read(from), change, { today: parseDate("23.12.2026") });
    if (!p.ok) throw new Error(p.refusals[0]!.sentence);
    return p;
  };
  /** The rule as the admin's screen shows it. */
  const cafe = ruleLines("Vendors", tabs.vendors)!.lines[1]!;
  const rule = { id: cafe.id!, shows: cafe.shows };

  /** Carries out the planned change as a single action, naming every cell the plan names. */
  const act = (planned: (from: RulesSheetsPort) => Promise<Planned>): Promise<ActionResult<null>> =>
    singleAction<Planned, null>(built.ctx, {
      why: "The admin changed a vendor rule",
      click: "Changing a rule",
      check: async ({ ports, targets }) => {
        const p = await planned(await ports.openSheets(targets.tool));
        const seen = [...p.cells, ...p.alsoSeen].map((c) => ({ where: "Tool spreadsheet" as const, ...c }));
        return { go: p, seen };
      },
      write: async ({ ports, targets, overwrite }, p) => {
        const sheets = await ports.openSheets(targets.tool);
        const ids = new Map((await sheets.listTabs()).map((t) => [t.title, t.sheetId]));
        const requests = p.cells.map((c) => buildUpdateCellsRequest(ids.get(c.tab)!, c));
        const body = () => sheets.batchUpdate(requests);
        await ports.under("rule", "The admin changed a vendor rule", body, overwrite);
        return null;
      },
    });
  /** Runs `then` once the action has had its last look at the cells, before it writes: at its last look at the lock. */
  const afterTheLook = (then: () => void): void => atLook(fakes, 2, then);

  const grid = (tab: RuleTab): Grid => tool.tab(tab).grid;
  const texts = () => new Map(TABS.map((t) => [t, grid(t).map((r) => r.map((c) => c.text))] as const));
  /** Each cell that differs from `before`, by the rule its row holds and its column's header as they are now. */
  const written = (before: ReturnType<typeof texts>): string[] =>
    TABS.flatMap((tab) =>
      grid(tab).flatMap((r, row) =>
        r.flatMap((c, col) =>
          c.text === (before.get(tab)![row]?.[col] ?? "")
            ? []
            : [`${tab} ${row + 1}, ${r[0]!.text}: ${grid(tab)[0]![col]!.text} = ${c.text === "" ? "(blank)" : c.text}`],
        ),
      ),
    );
  return { ...built, plan, rule, act, afterTheLook, grid, texts, written };
}
type Build = Awaited<ReturnType<typeof build>>;

const CHANGES: Record<string, (b: Build) => RuleChange> = {
  "turning a rule off": ({ rule }) => ({ do: "turn off", tab: "Vendors", rule }),
  "an edit": ({ rule }) => ({
    do: "edit",
    tab: "Vendors",
    rule,
    fields: { Vendor: "Cafe Two", "Credit category": "Refunds" },
  }),
  "a new rule": () => ({
    do: "add",
    tab: "Vendors",
    fields: { "Bank text starts with": "EXAMPLE NEW", Vendor: "New", "Credit category": "Refunds" },
  }),
};

const blankRow = (): CellInfo[] => Array.from({ length: 7 }, () => cell(""));
/** Each puts another rule on the row the plan names, or another column under it. */
const MOVES: Record<string, (grid: Grid, what: string) => void> = {
  // A new rule's row is the empty one under the last rule, so that is the one swapped with it.
  "rows swapped": (grid, what) => {
    const at = what === "a new rule" ? 3 : 2;
    grid.splice(at, 2, grid[at + 1] ?? blankRow(), grid[at]!);
  },
  "a row inserted": (grid) => void grid.splice(1, 0, blankRow()),
  "a row deleted": (grid) => void grid.splice(1, 1),
  "a column inserted": (grid) => grid.forEach((r, i) => r.splice(2, 0, cell(i === 0 ? "Notes" : ""))),
};
const CASES = Object.keys(CHANGES).flatMap((what) => Object.keys(MOVES).map((move) => [what, move] as const));

describe("a rule tab somebody moves before the action plans", () => {
  it.each(CASES)("%s, %s: the change is made to the rule the admin saw, wherever it is now", async (what, move) => {
    const b = await build();
    const change = CHANGES[what]!(b);
    MOVES[move]!(b.grid("Vendors"), what);
    const before = b.texts();

    expect(await b.act((from) => b.plan(change, from))).toEqual({ status: 200, value: null, refused: [] });

    const rows = new Set(b.written(before).map((w) => w.replace(/^Vendors \d+, (.*?):.*/, "$1")));
    expect([...rows]).toEqual([what === "a new rule" ? "EXAMPLE NEW" : "EXAMPLE CAFE"]);
    const columns = b.written(before).map((w) => w.replace(/^.*?: /, ""));
    expect(columns).toEqual(
      {
        "turning a rule off": ["Turned off on = 23.12.2026"],
        "an edit": ["Vendor = Cafe Two", "Credit category = Refunds"],
        "a new rule": ["Bank text starts with = EXAMPLE NEW", "Vendor = New", "Credit category = Refunds"],
      }[what],
    );
  });
});

describe("a rule tab somebody moves between the plan and the action's last look", () => {
  it.each(CASES.filter(([what, move]) => !(what === "a new rule" && move === "a row deleted")))(
    "%s, %s: 409, with nothing logged and nothing written",
    async (what, move) => {
      const b = await build();
      const p = await b.plan(CHANGES[what]!(b));
      MOVES[move]!(b.grid("Vendors"), what);
      const before = b.texts();

      const result = await b.act(async () => p);

      expect(result).toMatchObject({ status: 409, body: { error: CELL_CHANGED, saved: false } });
      expect(b.written(before)).toEqual([]);
      expect((await readLog(b.fakes, b.toolFolder)).runs).toEqual([]);
    },
  );

  it("a new rule, a row deleted: its row is still empty, so it goes there, with a blank row above it", async () => {
    const b = await build();
    const p = await b.plan(CHANGES["a new rule"]!(b));
    MOVES["a row deleted"]!(b.grid("Vendors"), "a new rule");
    const before = b.texts();
    expect((await b.act(async () => p)).status).toBe(200);
    expect(b.written(before)).toEqual([
      "Vendors 5, EXAMPLE NEW: Bank text starts with = EXAMPLE NEW",
      "Vendors 5, EXAMPLE NEW: Vendor = New",
      "Vendors 5, EXAMPLE NEW: Credit category = Refunds",
    ]);
  });

  it("a new rule: refuses when somebody typed beside its empty row, in a column of their own", async () => {
    const b = await build();
    b.grid("Vendors").forEach((r, i) => r.push(cell(i === 0 ? "Notes" : "")));
    const p = await b.plan(CHANGES["a new rule"]!(b));
    b.grid("Vendors").push([...blankRow(), cell("ask support")]);
    expect(await b.act(async () => p)).toMatchObject({ status: 409, body: { changed: [{ row: 5, column: "Notes" }] } });
  });

  it("a new bank text: refuses when only the Tags tab moved, its rows or its columns", async () => {
    for (const move of ["rows", "columns"]) {
      const b = await build();
      const { rule } = b;
      const p = await b.plan({ do: "edit", tab: "Vendors", rule, fields: { "Bank text starts with": "EXAMPLE BAR" } });
      const tags = b.grid("Tags");
      if (move === "rows") tags.splice(1, 2, tags[2]!, tags[1]!);
      else tags.forEach((r, i) => r.splice(3, 0, cell(i === 0 ? "Notes" : "")));
      const before = b.texts();
      expect(await b.act(async () => p)).toMatchObject({ status: 409, body: { saved: false } });
      expect(b.written(before)).toEqual([]);
    }
  });
});

// The write path compares every cell the action named with its own read, also those the change leaves as they are: a cell
// to write often shows the same on the row that is there now, a blank one above all.
describe("a rule tab somebody moves between the action's last look and the write", () => {
  const moved = async (b: Build, change: RuleChange, what: string, move: string) => {
    let before = b.texts();
    b.afterTheLook(() => {
      MOVES[move]!(b.grid("Vendors"), what);
      before = b.texts();
    });
    const result = await b.act((from) => b.plan(change, from));
    return { result, written: b.written(before), runs: (await readLog(b.fakes, b.toolFolder)).runs };
  };
  const REFUSED = {
    result: { status: 409, body: { error: CELL_CHANGED, saved: false } },
    written: [],
    runs: [],
  };

  it.each(CASES.filter(([what, move]) => !(what === "a new rule" && move === "a row deleted")))(
    "%s, %s: 409, with nothing logged and nothing written",
    async (what, move) => {
      const b = await build();
      expect(await moved(b, CHANGES[what]!(b), what, move)).toMatchObject(REFUSED);
    },
  );

  it("a new rule, a row deleted: its row is still empty, so it goes there", async () => {
    const b = await build();
    const { result, written } = await moved(b, CHANGES["a new rule"]!(b), "a new rule", "a row deleted");
    expect([result.status, written.length]).toEqual([200, 3]);
    expect(written.every((w) => w.startsWith("Vendors 5, EXAMPLE NEW:"))).toBe(true);
  });

  it("turning a rule on, rows swapped: never turns on another rule that was turned off the same day", async () => {
    const b = await build();
    for (const row of [2, 3]) b.grid("Vendors")[row]![6] = cell("01.10.2026");
    const { lines } = ruleLines("Vendors", b.grid("Vendors"))!;
    const rule = { id: lines[1]!.id!, shows: lines[1]!.shows };
    expect(await moved(b, { do: "turn on", tab: "Vendors", rule }, "turning a rule on", "rows swapped")).toMatchObject(
      REFUSED,
    );
  });
});
