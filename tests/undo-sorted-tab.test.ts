// A tab with no Date, Vendor and Amount, such as the vendor rules': a person can sort it, and the log holds only the row's
// number, unless the change logged the cells that name the row. Undo then acts on the row with that name, wherever it
// is, and keeps every other change. Through the real write path, on the fakes. Synthetic data only.

import { describe, expect, it } from "vitest";
import { ITEM_COLUMNS, ITEMS_TAB } from "../src/shared/items/line";
import { groupLog, parseLog } from "../src/shared/log/read";
import { LogStore } from "../src/shared/log/store";
import {
  CREDITS_HEADERS,
  CREDITS_TAB,
  TAGS_HEADERS,
  TAGS_TAB,
  VENDORS_HEADERS,
  VENDORS_TAB,
} from "../src/shared/rules/tabs";
import { CATEGORIES_HEADERS, CATEGORIES_TAB, SETTINGS_HEADERS, SETTINGS_TAB } from "../src/shared/settings";
import type { CellInfo, CellWrite } from "../src/shared/sheet-cells";
import { planUndo } from "../src/shared/undo/plan";
import { ROW_NAMES } from "../src/shared/undo/row-names";
import { keptWords } from "../src/shared/undo/words";
import { adminOverwrite } from "../src/shared/write-path/admin-overwrite";
import { withLog } from "../src/shared/write-path/run";
import { fakePorts } from "../src/sandbox/fakes/ports";
import { cell } from "../src/sandbox/fakes/sheets";
import { DEMO_PERSON, DEMO_PROGRAM, demoContext, toolSpreadsheetIn } from "./helpers/log-rows";
import { waitsForRealWork } from "./helpers/real-work";

waitsForRealWork("Up to 600 drawn tabs in a test, each changed and undone through the real write path");

const HEADERS: Record<string, readonly string[]> = {
  [VENDORS_TAB]: VENDORS_HEADERS,
  [CREDITS_TAB]: CREDITS_HEADERS,
  [TAGS_TAB]: TAGS_HEADERS,
  [SETTINGS_TAB]: SETTINGS_HEADERS,
  [CATEGORIES_TAB]: CATEGORIES_HEADERS,
  [ITEMS_TAB]: ITEM_COLUMNS,
};
type Row = Record<string, string>;

const UNSURE = (tab: string) => `Can't be sure which row of the tool spreadsheet's ${tab} tab this was:`;
const NOT_NAMED = (tab: string) => `${UNSURE(tab)} The log doesn't name it, and the tab may have been sorted since`;
const GONE = (tab: string) =>
  `Can't find the row in the tool spreadsheet's ${tab} tab: It was changed or removed since`;
const TWO = (tab: string) => `${UNSURE(tab)} More than one shows the same name`;
const MOVED = (tab: string) => `${UNSURE(tab)} A later change may have changed which row has its name`;
const SAME = (tab: string) =>
  `Can't tell two of its rows in the tool spreadsheet's ${tab} tab apart: Both lead to the same row now`;
const BY_HAND = "Changed by hand in the sheet since the run";
const NOBODY = "Changed since the run, by hand or by another change";

/** One tab of the tool spreadsheet, and the admin's changes to it, each logged as the app would log it. */
async function tabWith(tab: string, rows: Row[]) {
  const header = HEADERS[tab] ?? ["Name", "Value"];
  const gridOf = (list: Row[]): CellInfo[][] => [
    header.map((c) => cell(c)),
    ...list.map((r) => header.map((c) => cell(r[c] ?? ""))),
  ];
  const fakes = fakePorts(DEMO_PROGRAM, { now: new Date("2026-12-23T09:00:00Z"), person: DEMO_PERSON });
  const { tool } = await toolSpreadsheetIn(fakes);
  const sheet = fakes.sheet(tool.id);
  const { sheetId } = await sheet.addTab(tab, gridOf(rows));
  let clicks = 0;

  /** Changes cells of some rows (1 is the first under the header) in one Change. A blank value clears its cell. */
  const changeRows = async (
    rowsNow: [at: number, values: Row][],
    why = "Change a vendor rule",
    undoes?: string,
    allBack = true,
  ) => {
    const grid = sheet.tab(tab).grid;
    const writes = rowsNow.flatMap(([row, values]) =>
      Object.entries(values).map(([column, text]): CellWrite => {
        const value = text === "" ? ({ kind: "clear" } as const) : ({ kind: "text", text } as const);
        return { row, col: header.indexOf(column), value };
      }),
    );
    const seen = writes.map(({ row, col }) => ({ tab, row, col, seen: grid[row]?.[col]?.text ?? "" }));
    // Each is a single action of its own, as each of the admin's clicks is.
    const run = `20261223-10000${clicks++}-a1b2c3`;
    const ports = withLog(fakes, demoContext(tool, { run, holdsLock: false, via: "app" }));
    const open = await ports.openSheets(tool);
    const write = () => open.writeCells(sheetId, writes);
    if (undoes === undefined) await ports.under("rule", why, write, adminOverwrite(seen));
    else {
      await ports.takeBack(undoes, why, write, adminOverwrite(seen));
      if (allBack) await ports.logUndone([undoes]);
    }
    expect(ports.refused()).toEqual([]);
    return `${run}-1`;
  };

  return {
    changeRows,
    change: (at: number, values: Row, why?: string, undoes?: string) => changeRows([[at, values]], why, undoes),
    /** The tab as a person leaves it: sorted, edited by hand, or with other headers. */
    byHand(list: Row[], headers: readonly string[] = header) {
      const [, ...lines] = gridOf(list);
      sheet.tab(tab).grid = [headers.map((c) => cell(c)), ...lines];
    },
    /** What undoing every change, or only one, would write, by the first cell of the row it writes to, and what it keeps. */
    async undo(where: (row: CellInfo[]) => string = (row) => row[0]?.text ?? "", only?: string) {
      const store = new LogStore({ drive: fakes.drive, openSpreadsheet: async (id) => fakes.sheet(id) }, tool.id);
      const groups = groupLog(parseLog(await (await store.find(2026))!.read(), 2026));
      const grid = await sheet.readCells(tab);
      const changes = [...groups.changes.values()].filter((c) => only === undefined || c.id === only);
      const plan = planUndo(changes, groups, {
        cells: (w, t) => (w === "Tool spreadsheet" && t === tab ? grid : null),
        file: () => null,
        labels: () => null,
        labelId: () => null,
        testCopy: true,
        inboxes: [],
        folderGone: () => false,
        duplicatesTwice: () => false,
        monthFolder: () => true,
      });
      return {
        steps: plan.steps.flatMap((s) =>
          s.kind === "cell" ? [[where(grid[s.row]!), s.column, s.value.kind === "text" ? s.value.text : ""]] : [],
        ),
        kept: plan.kept.map((k) => keptWords(k.reason, DEMO_PROGRAM)),
      };
    },
  };
}

const rule = (text: string, category = "Books"): Row => ({
  "Bank text starts with": text,
  Vendor: text,
  Category: category,
});
const BOOKS = rule("EXAMPLE BOOKS");
const CAFE = rule("EXAMPLE CAFE", "Food");
const CLINIC = rule("EXAMPLE CLINIC", "Health");

describe("a rule changed with the cell that names it logged", () => {
  /** The writer logs the rule's bank text again beside the cell it changed, as it was. */
  const named = async () => {
    const tab = await tabWith(VENDORS_TAB, [BOOKS, CAFE, CLINIC]);
    await tab.change(1, { "Bank text starts with": "EXAMPLE BOOKS", Category: "Office" });
    return tab;
  };
  const changed = { ...BOOKS, Category: "Office" };
  const UNDONE = { steps: [["EXAMPLE BOOKS", "Category", "Books"]], kept: [] };

  it("is undone where it stands, and where a sort took it", async () => {
    const tab = await named();
    expect(await tab.undo()).toEqual(UNDONE);

    tab.byHand([CLINIC, CAFE, changed]);
    expect(await tab.undo()).toEqual(UNDONE);
  });

  it("is undone on its own row when another row, now at its number, holds the same Category", async () => {
    const tab = await named();
    tab.byHand([{ ...CAFE, Category: "Office" }, changed, CLINIC]);
    expect(await tab.undo()).toEqual(UNDONE);
  });

  it("is kept when its own row was edited, though the row now at its number holds the value it left", async () => {
    const tab = await named();
    tab.byHand([{ ...CAFE, Category: "Office" }, { ...BOOKS, Category: "Travel" }, CLINIC]);
    expect(await tab.undo()).toEqual({ steps: [], kept: ["Changed by hand in the sheet since the run"] });
  });

  it("is kept when its name was changed or its row removed, or when two rows have the name", async () => {
    const tab = await named();
    tab.byHand([{ ...changed, "Bank text starts with": "EXAMPLE BOOKSHOP" }, CAFE, CLINIC]);
    expect(await tab.undo()).toEqual({ steps: [], kept: [GONE(VENDORS_TAB)] });
    tab.byHand([{ ...CAFE, Category: "Office" }, CLINIC]);
    expect(await tab.undo()).toEqual({ steps: [], kept: [GONE(VENDORS_TAB)] });
    tab.byHand([changed, CAFE, changed]);
    expect(await tab.undo()).toEqual({ steps: [], kept: [TWO(VENDORS_TAB)] });
  });

  it("is kept when a later logged change took its name from it, or gave it to another row", async () => {
    const LATER = "Changed by the admin on 23.12.2026 at 10:00: A later rule";
    // Renamed by the app and then edited by hand, so the rename stays; another row has the old name now.
    const renamed = await named();
    await renamed.change(1, { "Bank text starts with": "EXAMPLE BOOKSHOP", Vendor: "New" }, "A later rule");
    renamed.byHand([changed, { ...changed, "Bank text starts with": "EXAMPLE BOOKSHOP", Vendor: "By hand" }]);
    expect(await renamed.undo()).toEqual({ steps: [], kept: ["Changed by hand in the sheet since the run", LATER] });

    // Its own row removed by hand, and a rule of the same name added by the app and edited since.
    const again = await named();
    await again.change(4, { ...changed, Vendor: "New" }, "A later rule");
    again.byHand([CAFE, { ...changed, Vendor: "By hand" }]);
    // The later rule didn't change this one, so the reason doesn't name it.
    expect(await again.undo()).toEqual({ steps: [], kept: [BY_HAND, MOVED(VENDORS_TAB)] });
  });

  it("is found again once an earlier undo took a later rename back", async () => {
    const tab = await named();
    const rename = await tab.change(1, { "Bank text starts with": "EXAMPLE BOOKSHOP" });
    await tab.change(1, { "Bank text starts with": "EXAMPLE BOOKS" }, "Undo", rename);
    tab.byHand([CAFE, changed]);

    expect(await tab.undo()).toEqual({
      ...UNDONE,
      kept: ["An undo can't be undone", "Already undone on 23.12.2026 at 10:00"],
    });
  });

  it("is kept while the undo of a later rename was only tried: another row may have its name by now", async () => {
    const tab = await named();
    const only = `20261223-100000-a1b2c3-1`;
    const rename = await tab.change(1, { "Bank text starts with": "EXAMPLE BOOKSHOP" }, "A later rule");
    await tab.changeRows([[1, { "Bank text starts with": "EXAMPLE BOOKS" }]], "Undo", rename, false);
    tab.byHand([changed, { ...changed, "Bank text starts with": "EXAMPLE BOOKSHOP" }]);

    expect(await tab.undo(undefined, only)).toEqual({
      steps: [],
      kept: ["Changed by the admin on 23.12.2026 at 10:00: A later rule"],
    });
  });

  it("is kept when a later change set the same value again after a person had put the old one back", async () => {
    const tab = await named();
    const older = `20261223-100000-a1b2c3-1`;
    tab.byHand([CAFE, BOOKS]);
    await tab.change(2, { "Bank text starts with": "EXAMPLE BOOKS", Category: "Office" }, "Set it again");
    expect(await tab.undo(undefined, older)).toEqual({
      steps: [],
      kept: ["Changed by the admin on 23.12.2026 at 10:00: Set it again"],
    });
  });

  it("is undone though later changes set other rules, to the same Category or without naming them", async () => {
    const tab = await named();
    const older = `20261223-100000-a1b2c3-1`;
    await tab.change(2, { "Bank text starts with": "EXAMPLE CAFE", Category: "Office" });
    await tab.change(3, { Category: "Travel" });
    expect(await tab.undo(undefined, older)).toEqual(UNDONE);
  });

  it("is found by the name an earlier step of the same undo gives back", async () => {
    const tab = await named();
    await tab.change(1, { "Bank text starts with": "EXAMPLE BOOKSHOP" });
    tab.byHand([CAFE, CLINIC, { ...changed, "Bank text starts with": "EXAMPLE BOOKSHOP" }]);

    expect(await tab.undo()).toEqual({
      steps: [
        ["EXAMPLE BOOKSHOP", "Bank text starts with", "EXAMPLE BOOKS"],
        ["EXAMPLE BOOKSHOP", "Category", "Books"],
      ],
      kept: [],
    });
  });

  it("undoes only the later change of a rule the app added, whose adding gave the name", async () => {
    const tab = await tabWith(VENDORS_TAB, [CAFE]);
    await tab.change(2, BOOKS);
    const later = await tab.change(2, { "Bank text starts with": "EXAMPLE BOOKS", Category: "Office" });
    tab.byHand([changed, CAFE]);

    expect(await tab.undo(undefined, later)).toEqual(UNDONE);
  });

  it("doesn't see that another cell of the rule was edited since: only the name and the changed cell are logged", async () => {
    const tab = await named();
    tab.byHand([CAFE, { ...changed, Vendor: "By hand" }]);
    expect(await tab.undo()).toEqual(UNDONE);
  });

  it("is kept when two of its rows had one name and only one of them is left", async () => {
    const tab = await tabWith(VENDORS_TAB, [BOOKS, CAFE, { ...BOOKS, Category: "Travel" }]);
    const office = { "Bank text starts with": "EXAMPLE BOOKS", Category: "Office" };
    await tab.changeRows([
      [1, office],
      [3, office],
    ]);
    tab.byHand([CAFE, changed]);
    expect(await tab.undo()).toEqual({ steps: [], kept: [SAME(VENDORS_TAB)] });
  });
});

describe("the reason a rule's change is kept, when its row moved since", () => {
  const NAME = "Bank text starts with";
  const LATER = "Changed by the admin on 23.12.2026 at 10:00: A later rule";
  const office = { ...BOOKS, Category: "Office" };
  /** Books changed on row 1, then the tab sorted, with Books under Cafe. */
  const sorted = async () => {
    const tab = await tabWith(VENDORS_TAB, [BOOKS, CAFE]);
    const id = await tab.change(1, { [NAME]: "EXAMPLE BOOKS", Category: "Office" });
    tab.byHand([CAFE, office]);
    return { tab, reason: async () => (await tab.undo(undefined, id)).kept };
  };

  it("doesn't blame a later change to the rule that is at its old number now", async () => {
    const { tab, reason } = await sorted();
    await tab.change(1, { [NAME]: "EXAMPLE CAFE", Category: "Travel" }, "A later rule");
    tab.byHand([CAFE, { ...BOOKS, Category: "By hand" }]);
    expect(await reason()).toEqual([BY_HAND]);
  });

  it("names the app's own later change of the same rule, on the row it had then", async () => {
    const { tab, reason } = await sorted();
    await tab.change(2, { [NAME]: "EXAMPLE BOOKS", Category: "Travel" }, "A later rule");
    expect(await reason()).toEqual([LATER]);
  });

  it("names nobody when a later change to the column doesn't say which rule it was", async () => {
    const { tab, reason } = await sorted();
    await tab.change(1, { Category: "Travel" }, "A later rule");
    tab.byHand([
      { ...CAFE, Category: "Travel" },
      { ...BOOKS, Category: "By hand" },
    ]);
    expect(await reason()).toEqual([NOBODY]);
  });

  it("names nobody when the rule had another name for a while, under which a change may have been its own", async () => {
    const { tab, reason } = await sorted();
    const rename = await tab.change(2, { [NAME]: "EXAMPLE BOOKSHOP" });
    await tab.change(2, { [NAME]: "EXAMPLE BOOKSHOP", Category: "Travel" }, "A later rule");
    await tab.change(2, { [NAME]: "EXAMPLE BOOKS" }, "Undo", rename);
    expect(await reason()).toEqual([NOBODY]);
  });

  it("doesn't blame a later change that wrote the cell as it was", async () => {
    const { tab, reason } = await sorted();
    await tab.change(2, { ...office, Vendor: "New" }, "A later rule");
    tab.byHand([CAFE, { ...office, Vendor: "New", Category: "By hand" }]);
    expect(await reason()).toEqual([BY_HAND]);
  });

  it("names nobody when a later change logged only part of a tag rule's name", async () => {
    const events = (vendor: string, months: string): Row => ({ Tag: "Events", "Vendor rule": vendor, Months: months });
    const tab = await tabWith(TAGS_TAB, [events("EXAMPLE BOOKS", ""), events("EXAMPLE CAFE", "")]);
    const id = await tab.change(1, events("EXAMPLE BOOKS", "Sep"));
    // It may be this rule's Tag that changed, or the other one's.
    await tab.change(2, { Tag: "Trips" }, "A later rule");
    expect((await tab.undo(undefined, id)).kept).toEqual([MOVED(TAGS_TAB)]);
  });
});

describe("a rule changed with its whole row logged, the other cells as they were", () => {
  const whole = (over: Row): Row => ({ ...Object.fromEntries(VENDORS_HEADERS.map((c) => [c, ""])), ...BOOKS, ...over });

  it("is undone wherever its row is, writing only the cell that changed", async () => {
    const tab = await tabWith(VENDORS_TAB, [BOOKS, CAFE]);
    await tab.change(1, whole({ "Turned off on": "23.12.2026" }));
    tab.byHand([CAFE, { ...BOOKS, "Turned off on": "23.12.2026" }]);

    expect(await tab.undo()).toEqual({ steps: [["EXAMPLE BOOKS", "Turned off on", ""]], kept: [] });
  });

  it("is kept when any cell of the rule was edited since, also one the change left alone", async () => {
    const tab = await tabWith(VENDORS_TAB, [BOOKS, CAFE]);
    await tab.change(1, whole({ Category: "Office" }));
    tab.byHand([CAFE, { ...BOOKS, Category: "Office", "Credit category": "Other income" }]);

    expect(await tab.undo()).toEqual({ steps: [], kept: ["Changed by hand in the sheet since the run"] });
  });
});

describe("a rule changed with only its number logged", () => {
  it("is kept, sorted or not: nothing in the log tells which row it was", async () => {
    const tab = await tabWith(VENDORS_TAB, [BOOKS, CAFE, CLINIC]);
    await tab.change(1, { Category: "Office" });
    expect(await tab.undo()).toEqual({ steps: [], kept: [NOT_NAMED(VENDORS_TAB)] });

    tab.byHand([{ ...CAFE, Category: "Office" }, { ...BOOKS, Category: "Travel" }, CLINIC]);
    expect(await tab.undo()).toEqual({ steps: [], kept: [NOT_NAMED(VENDORS_TAB)] });
  });

  it("is kept when it was turned off, whose date many rows can share", async () => {
    const tab = await tabWith(VENDORS_TAB, [BOOKS, CAFE]);
    await tab.change(1, { "Turned off on": "23.12.2026" });
    expect((await tab.undo()).kept).toEqual([NOT_NAMED(VENDORS_TAB)]);
  });
});

describe("a new rule", () => {
  it("names itself: every cell it filled is cleared on its own row, wherever a sort took it", async () => {
    const tab = await tabWith(VENDORS_TAB, [BOOKS, CAFE]);
    await tab.change(3, CLINIC);
    tab.byHand([CLINIC, { ...BOOKS, Vendor: "EXAMPLE CLINIC", Category: "Health" }, CAFE]);

    expect(await tab.undo()).toEqual({
      steps: ["Bank text starts with", "Vendor", "Category"].map((c) => ["EXAMPLE CLINIC", c, ""]),
      kept: [],
    });
  });
});

describe("a tag rule, named by its Tag and its Vendor rule together", () => {
  const events = (vendor: string, months = ""): Row => ({ Tag: "Events", "Vendor rule": vendor, Months: months });
  const byVendor = (row: CellInfo[]) => row[1]!.text;

  it("is found by both", async () => {
    const tab = await tabWith(TAGS_TAB, [events("EXAMPLE BOOKS"), events("EXAMPLE CAFE")]);
    await tab.change(1, events("EXAMPLE BOOKS", "Sep"));
    tab.byHand([events("EXAMPLE CAFE", "Sep"), events("EXAMPLE BOOKS", "Sep")]);

    expect(await tab.undo(byVendor)).toEqual({ steps: [["EXAMPLE BOOKS", "Months", ""]], kept: [] });
  });

  it("is still found after a later change to another rule with the same tag", async () => {
    const tab = await tabWith(TAGS_TAB, [events("EXAMPLE BOOKS"), events("EXAMPLE CAFE")]);
    await tab.change(1, events("EXAMPLE BOOKS", "Sep"));
    await tab.change(2, { Tag: "Trips", "Vendor rule": "EXAMPLE CAFE", Months: "Oct" });
    tab.byHand([events("EXAMPLE BOOKS", "Sep"), { Tag: "Trips", "Vendor rule": "EXAMPLE CAFE", Months: "Nov" }]);

    expect(await tab.undo(byVendor)).toEqual({
      steps: [["EXAMPLE BOOKS", "Months", ""]],
      kept: ["Changed by hand in the sheet since the run"],
    });
  });

  it("is kept when only one of them was logged, though just one row shows it now", async () => {
    const tab = await tabWith(TAGS_TAB, [events("EXAMPLE BOOKS"), events("")]);
    await tab.change(1, { Tag: "Trips" });
    tab.byHand([{ Tag: "Trips" }, events("EXAMPLE BOOKS")]);

    expect(await tab.undo(byVendor)).toEqual({ steps: [], kept: [NOT_NAMED(TAGS_TAB)] });
  });

  it("is found with a blank Vendor rule when the blank was logged too", async () => {
    const tab = await tabWith(TAGS_TAB, [events("EXAMPLE BOOKS")]);
    await tab.change(2, events(""));
    tab.byHand([events(""), events("EXAMPLE BOOKS")]);

    expect(await tab.undo(byVendor)).toEqual({ steps: [["", "Tag", ""]], kept: [] });
  });
});

describe("a setting", () => {
  const setting = (name: string, value: string): Row => ({ Setting: name, Value: value });

  it("is found by the name in its change's Why, and kept without one", async () => {
    const rows = [setting("Money format", "x"), setting("Duplicates folder", "Duplicates")];
    const told = await tabWith(SETTINGS_TAB, rows);
    await told.change(2, { Value: "x" }, "Settings: the Duplicates folder");
    told.byHand([setting("Duplicates folder", "x"), setting("Money format", "x")]);
    expect(await told.undo()).toEqual({ steps: [["Duplicates folder", "Value", "Duplicates"]], kept: [] });

    const untold = await tabWith(SETTINGS_TAB, rows);
    await untold.change(2, { Value: "x" }, "Filled from config.json");
    expect(await untold.undo()).toEqual({ steps: [], kept: [NOT_NAMED(SETTINGS_TAB)] });
  });

  it("is kept when its change wrote two settings and the Why names one: it can't say whose each value is", async () => {
    const tab = await tabWith(SETTINGS_TAB, [
      setting("Inbox folder", "Demo inbox"),
      setting("Duplicates folder", "Duplicates"),
    ]);
    await tab.changeRows(
      [
        [1, { Value: "x" }],
        [2, { Value: "x" }],
      ],
      "Settings: the Duplicates folder",
    );
    expect(await tab.undo()).toEqual({ steps: [], kept: [NOT_NAMED(SETTINGS_TAB)] });
  });

  it("is kept when the Why names a longer setting than the row that ends the same", async () => {
    const tab = await tabWith(SETTINGS_TAB, [setting("Test folder", "a")]);
    await tab.change(1, { Value: "b" }, "Settings: the Test folder");
    tab.byHand([setting("folder", "b")]);
    expect(await tab.undo()).toEqual({ steps: [], kept: [GONE(SETTINGS_TAB)] });
  });
});

describe("any other tab, or a row that can't be named", () => {
  it("keeps the change on a tab whose rows undo has no names for", async () => {
    const tab = await tabWith("Example tab", [{ Name: "a", Value: "1" }]);
    await tab.change(1, { Name: "b", Value: "2" });
    expect(await tab.undo()).toEqual({ steps: [], kept: [NOT_NAMED("Example tab")] });
  });

  it("keeps a change whose name was cleared: blank rows would all match it", async () => {
    const tab = await tabWith(VENDORS_TAB, [BOOKS, CAFE]);
    await tab.change(1, { "Bank text starts with": "", Category: "" });
    expect(await tab.undo()).toEqual({ steps: [], kept: [NOT_NAMED(VENDORS_TAB)] });
  });

  it("keeps a change whose name held a bank identifier, which the log has masked", async () => {
    const typed = rule("DE00 1234 5678 9012 3456 78");
    const tab = await tabWith(VENDORS_TAB, [typed, CAFE]);
    await tab.change(1, { Category: "Office", "Bank text starts with": typed["Bank text starts with"]! });
    expect(await tab.undo()).toEqual({ steps: [], kept: [NOT_NAMED(VENDORS_TAB)] });
  });

  it("says which column is gone when the one that names the rows was renamed", async () => {
    const tab = await tabWith(VENDORS_TAB, [BOOKS]);
    await tab.change(1, { "Bank text starts with": "EXAMPLE BOOKS", Category: "Office" });
    tab.byHand([{ ...BOOKS, Category: "Office" }], ["Bank text", ...VENDORS_HEADERS.slice(1)]);
    expect((await tab.undo()).kept).toEqual([
      "Can't find the Bank text starts with column: It was renamed, moved or removed",
    ]);
  });
});

describe("whatever a person does to the tab afterwards", () => {
  /** A small seeded generator (mulberry32), so a case that fails can be run again. */
  const random = (seed: number) => {
    let a = seed;
    const next = () => {
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const int = (n: number) => Math.floor(next() * n);
    return { next, int, of: <T>(list: readonly T[]) => list[int(list.length)]! };
  };
  const NAME = "Bank text starts with";
  const CATEGORIES = ["", "Books", "Food"];

  it("undo writes to the row the change wrote, or to none: 600 random tabs", async () => {
    const seen = { undone: 0, kept: 0 };
    for (let seed = 1; seed <= 600; seed++) {
      const r = random(seed);
      // Vendor is the row's mark: nothing here changes it, so it tells which row a step would write to.
      const rows: Row[] = Array.from({ length: 2 + r.int(4) }, (_, i) => ({
        [NAME]: `EXAMPLE ${i}`,
        Vendor: `row ${i}`,
        Category: r.of(CATEGORIES),
        "Turned off on": r.of(["", "23.12.2026"]),
      }));
      const at = r.int(rows.length);
      const own = rows[at]!;
      const tab = await tabWith(
        VENDORS_TAB,
        rows.map((row) => ({ ...row })),
      );
      const change: Row = { Category: r.of(["Office", "Books", "Food"]) };
      if (r.next() < 0.3) change[NAME] = `EXAMPLE NEW ${seed}`;
      const named = r.next() < 0.7;
      const before = { ...own };
      await tab.change(at + 1, named ? { ...change, [NAME]: change[NAME] ?? own[NAME]! } : change);
      Object.assign(own, change);

      // Sorted, and cells edited by hand, a rule's name only to one no other rule had.
      const left = { ...own };
      for (let i = r.int(4); i > 0; i--) {
        const column = r.of([NAME, "Category", "Turned off on"]);
        const value = column === NAME ? `EXAMPLE HAND ${seed} ${i}` : r.of(["Office", "Books", "Food", "23.12.2026"]);
        r.of(rows)[column] = value;
      }
      const edited = [NAME, ...Object.keys(change)].some((column) => own[column] !== left[column]);
      rows.sort(() => r.next() - 0.5);
      if (r.next() < 0.15) rows.splice(r.int(rows.length), 1);
      tab.byHand(rows);

      const { steps, kept } = await tab.undo((row) => row[1]?.text ?? "");
      expect(
        steps.every(([vendor, column, value]) => vendor === own.Vendor && value === before[column!]),
        `tab ${seed}`,
      ).toBe(true);
      const sure = (named || NAME in change) && rows.includes(own) && !edited;
      if (sure) expect(kept, `tab ${seed}`).toEqual([]);
      else expect(steps, `tab ${seed}`).toEqual([]);
      seen[sure ? "undone" : "kept"]++;
    }
    expect(Math.min(seen.undone, seen.kept)).toBeGreaterThan(150);
  });

  it("each step gives a row back a value it had, though rules swap names and share values: 600 random tabs", async () => {
    let steps = 0;
    for (let seed = 1; seed <= 600; seed++) {
      const r = random(seed);
      const rows: Row[] = [0, 1, 2].map((i) => ({ [NAME]: `EXAMPLE ${i}`, Vendor: `row ${i}`, Category: `Old ${i}` }));
      const tab = await tabWith(
        VENDORS_TAB,
        rows.map((row) => ({ ...row })),
      );
      const had = new Map(rows.map((row) => [row.Vendor!, [{ ...row }]]));
      for (let i = 1 + r.int(4); i > 0; i--) {
        const at = r.int(rows.length);
        const row = rows[at]!;
        // A name that is free, so also one another rule had before. The app never gives two rules one name.
        const free = ["EXAMPLE 0", "EXAMPLE 1", "EXAMPLE 2", "EXAMPLE 3"].filter((n) =>
          rows.every((o) => o[NAME] !== n),
        );
        const change: Row = { [NAME]: r.next() < 0.5 ? r.of(free) : row[NAME]!, Category: r.of(["Office", "Books"]) };
        had.get(row.Vendor!)!.push({ ...row });
        await tab.change(at + 1, change);
        Object.assign(row, change);
        if (r.next() < 0.4) {
          rows.sort(() => r.next() - 0.5);
          if (r.next() < 0.3) r.of(rows).Category = "By hand";
          tab.byHand(rows);
        }
      }
      const undo = await tab.undo((row) => row[1]?.text ?? "");
      for (const [vendor, column, value] of undo.steps) {
        const values = had.get(vendor!)!.map((row) => row[column!]);
        expect(values, `tab ${seed}`).toContain(value);
        steps++;
      }
    }
    expect(steps).toBeGreaterThan(600);
  });

  it("a reason names only a change made to that row, and no hand edit where the app made one: 400 random tabs", async () => {
    const seen = { named: 0, byHand: 0, nobody: 0 };
    for (let seed = 1; seed <= 400; seed++) {
      const r = random(seed);
      const rows: Row[] = [0, 1, 2].map((i) => ({ [NAME]: `EXAMPLE ${i}`, Vendor: `row ${i}`, Category: `Old ${i}` }));
      const tab = await tabWith(
        VENDORS_TAB,
        rows.map((row) => ({ ...row })),
      );
      /** Each change: the row it was made to, and whether it changed that row's Category. */
      const made: { id: string; vendor: string; category: boolean }[] = [];
      for (let i = 2 + r.int(4); i > 0; i--) {
        const at = r.int(rows.length);
        const row = rows[at]!;
        const free = [0, 1, 2, 3].map((n) => `EXAMPLE ${n}`).filter((n) => rows.every((o) => o[NAME] !== n));
        const change: Row = { Category: r.of(["Office", "Books", "Food"]) };
        if (r.next() < 0.8) change[NAME] = r.next() < 0.15 ? r.of(free) : row[NAME]!;
        const id = await tab.change(at + 1, change, `Change ${made.length}`);
        made.push({ id, vendor: row.Vendor!, category: change.Category !== row.Category });
        Object.assign(row, change);
        if (r.next() < 0.6) {
          rows.sort(() => r.next() - 0.5);
          if (r.next() < 0.4) r.of(rows).Category = `By hand ${i}`;
          tab.byHand(rows);
        }
      }
      for (const [n, { id, vendor }] of made.entries()) {
        const [why = ""] = (await tab.undo(undefined, id)).kept;
        const by = /: Change (\d+)$/.exec(why)?.[1];
        const what = `tab ${seed}, change ${n}: ${why}`;
        if (by !== undefined) {
          expect(Number(by), what).toBeGreaterThan(n);
          expect(made[Number(by)]!.vendor, what).toBe(vendor);
          seen.named++;
        } else if (why === BY_HAND) {
          expect(
            made.slice(n + 1).filter((m) => m.vendor === vendor && m.category),
            what,
          ).toEqual([]);
          seen.byHand++;
        } else if (why === NOBODY) seen.nobody++;
      }
    }
    expect(Math.min(seen.named, seen.byHand, seen.nobody)).toBeGreaterThan(20);
  });
});

describe("the columns that name a row", () => {
  it("are each a column of that tab", () => {
    expect([...ROW_NAMES.keys()].sort()).toEqual(Object.keys(HEADERS).sort());
    for (const [tab, names] of ROW_NAMES) for (const name of names) expect(HEADERS[tab]).toContain(name);
  });
});
