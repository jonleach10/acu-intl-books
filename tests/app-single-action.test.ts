// A single action (#465): a change the admin clicks, logged, with no run and no lock. Test-only actions, through the
// app's own wiring on the fakes; the item actions have their own (app-item-actions.test.ts). Synthetic data only.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { QUIT_WHILE_SAVING } from "../src/app/server/lifetime";
import { NO_LOCK_TAB } from "../src/app/server/runs";
import {
  type ActionResult,
  CELL_CHANGED,
  CHECK_WRITE,
  NOTHING_SAVED,
  PARTLY_SAVED,
  type SeenAt,
  type SingleAction,
  singleAction,
} from "../src/app/server/single-action";
import { UNEXPECTED_ERROR } from "../src/app/server/told";
import { FakeMacText } from "../src/sandbox/fakes/mac-text";
import { memoryScanDisk } from "../src/sandbox/fakes/scan-disk";
import { cell } from "../src/sandbox/fakes/sheets";
import { lastRun } from "../src/shared/log/read";
import { PROBLEM_WORDS } from "../src/shared/problem-report/codes";
import { RUN_LOCK_TAB } from "../src/shared/run-lock/record";
import type { SheetsPorts } from "../src/shared/ports";
import { planUndo, type UndoNow } from "../src/shared/undo/plan";
import { VERSION } from "../src/shared/version";
import {
  ADMIN,
  atLook,
  type Built,
  buildApp,
  demoFakes,
  events,
  FINANCE,
  gate,
  JANUARY,
  line,
  lockRecord,
  plantSupportRun,
  post,
  readLog,
  TOOL,
} from "./helpers/app-context";
import { cashLine } from "./helpers/finance-sheets";
import { logRows } from "./helpers/log-rows";
import { fileEdges, REPO_ROOT, sourceFiles } from "./helpers/source-imports";

/** Columns of the demo month tab. */
const CATEGORY = 3;
const RECEIPT = 5;

const seenAt = (col: number, seen: string, row = 1): SeenAt => ({
  where: "Finance sheet",
  tab: JANUARY,
  row,
  col,
  seen,
});

async function write(sheets: SheetsPorts, col: number, text: string, row = 1, tab = JANUARY): Promise<void> {
  const { sheetId } = (await sheets.listTabs()).find((t) => t.title === tab)!;
  await sheets.writeCells(sheetId, [{ row, col, value: { kind: "text", text } }]);
}

/** Sets the first bank line's Category to Travel, which showed `seen` to the admin. */
const setCategory = (seen: string, over: Partial<SingleAction<null, string>> = {}): SingleAction<null, string> => ({
  why: "The admin set the Category",
  click: "Setting a Category or Tag",
  check: async () => ({ go: null, seen: [seenAt(CATEGORY, seen)] }),
  write: async ({ ports, sheets, overwrite }) => {
    await ports.under("category", "The admin set the Category", () => write(sheets, CATEGORY, "Travel"), overwrite);
    return "set";
  },
  ...over,
});

/** The app with a month of two bank lines: Groceries, and a bank fee with no receipt mark yet. */
async function build(on = demoFakes()): Promise<Built> {
  const built = buildApp({ on });
  await built.fakes
    .sheet(FINANCE)
    .addMonth(JANUARY, [
      line("06.01.2026", "Demo Market", "€12.34", "Groceries"),
      line("07.01.2026", "Demo Bank", "€3.00", "Bank Fees"),
    ]);
  return built;
}

const shows = ({ fakes }: Built, col: number, row = 1): string => fakes.sheet(FINANCE).cellAt(JANUARY, row, col).text;

/** Nothing was written in either spreadsheet and no log was made. */
async function expectUntouched({ fakes, toolFolder }: Built): Promise<void> {
  expect(fakes.sheet(FINANCE).writes).toEqual([]);
  expect([fakes.sheet(TOOL).writes, fakes.sheet(TOOL).batches]).toEqual([[], []]);
  expect(await fakes.drive.findSpreadsheet(toolFolder, "Log 2026")).toBeNull();
}

/** Once every read the fakes can answer has been answered: they take microtasks only. */
const answered = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

/** Runs Mark rows that need no receipt to its end, as the admin's Start does. */
async function wholeRun({ app }: Built): Promise<string> {
  const res = await post(app, "/api/runs", { kind: "mark-no-receipt" });
  expect(res.status).toBe(202);
  const { runId } = (await res.json()) as { runId: string };
  await events(app, runId);
  return runId;
}

describe("a single action", () => {
  it("logs its change under an ID of its own, by the signed-in person, Via app, with the version", async () => {
    const built = await build();

    const result = await singleAction(built.ctx, setCategory("Groceries"));

    expect(result).toEqual({ status: 200, value: "set", refused: [] });
    expect(shows(built, CATEGORY)).toBe("Travel");
    const rows = await logRows(built.fakes, built.toolFolder);
    expect(rows.map((r) => r.Kind)).toEqual(["log made", "cell"]);
    const [, row] = rows;
    expect(row).toMatchObject({
      Person: ADMIN,
      Via: "app",
      Version: VERSION,
      Why: "The admin set the Category",
      "Old value": "Groceries",
      "New value": "Travel",
      "Row is": "06.01.2026 · Demo Market · €12.34",
    });
    expect(row!.Run).toMatch(/^\d{8}-\d{6}-[0-9a-f]{6}$/);
    expect(row!.Change).toBe(`${row!.Run}-1`);
  });

  it("logs before it writes", async () => {
    const built = await build();
    await singleAction(built.ctx, setCategory("Groceries"));
    const log = await built.fakes.drive.findSpreadsheet(built.toolFolder, "Log 2026");
    expect(built.fakes.spreadsheets.journal.map((e) => e.id)).toEqual([log, log, FINANCE]);
  });

  it("is a single action when the log is read back, never a run, and never the last run", async () => {
    const built = await build();
    const runId = await wholeRun(built);
    await singleAction(built.ctx, setCategory("Groceries"));
    const log = await readLog(built.fakes, built.toolFolder);
    expect(log.runs.map((r) => [r.kind, r.stopped, r.started === null])).toEqual([
      ["run", false, false],
      ["single action", false, true],
    ]);
    expect(lastRun(log)?.id).toBe(runId);
  });

  it("is one too when midnight on New Year's Eve falls between its reads and its write", async () => {
    const built = await build(demoFakes(new Date(2026, 11, 31, 23, 59, 30)));
    const slow = setCategory("Groceries", {
      check: async () => {
        await built.fakes.clock.advance(60_000);
        return { go: null, seen: [seenAt(CATEGORY, "Groceries")] };
      },
    });
    expect((await singleAction(built.ctx, slow)).status).toBe(200);
    // Only the new year's log is read, as next year's undo may.
    const { runs } = await readLog(built.fakes, built.toolFolder, 2027);
    expect(runs.map((r) => r.kind)).toEqual(["single action"]);
  });

  it("goes in the new year's log when midnight comes after the old year's was found", async () => {
    const built = await build(demoFakes(new Date(2026, 11, 31, 23, 59, 30)));
    expect((await singleAction(built.ctx, setCategory("Groceries"))).status).toBe(200); // Makes the old year's log.
    const waiting = gate();
    const whoAmI = built.fakes.whoAmI.bind(built.fakes);
    built.fakes.whoAmI = async () => {
      await waiting.opened;
      return whoAmI();
    };
    const click = singleAction(built.ctx, setCategory("Travel"));
    await answered();
    await built.fakes.clock.advance(60_000);
    waiting.open();
    expect((await click).status).toBe(200);
    const kinds = async (year: number) =>
      (await readLog(built.fakes, built.toolFolder, year)).runs.map((r) => [r.kind, r.changes.length]);
    expect([await kinds(2026), await kinds(2027)]).toEqual([[["single action", 1]], [["single action", 1]]]);
  });

  it("never writes the lock's record", async () => {
    const built = await build();
    await singleAction(built.ctx, setCategory("Groceries"));
    expect(built.fakes.sheet(TOOL).writes).toEqual([]);
    expect(lockRecord(built.fakes).run).toBe("");
  });

  it("changes the finance sheet and the tool spreadsheet as one Change", async () => {
    const built = await build();
    await built.fakes.sheet(TOOL).addTab("Demo items", [[cell("Key"), cell("Resolved")], [cell("one")]]);
    const result = await singleAction(
      built.ctx,
      setCategory("Groceries", {
        check: async () => ({
          go: null,
          seen: [
            seenAt(CATEGORY, "Groceries"),
            { where: "Tool spreadsheet", tab: "Demo items", row: 1, col: 1, seen: "" },
          ],
        }),
        write: async ({ ports, sheets, targets, overwrite }) => {
          const tool = await ports.openSheets(targets.tool);
          await ports.under(
            "both",
            "Both",
            async () => {
              await write(sheets, CATEGORY, "Travel");
              await write(tool, 1, "yes", 1, "Demo items");
            },
            overwrite,
          );
          return "both";
        },
      }),
    );
    expect(result.status).toBe(200);
    const { runs } = await readLog(built.fakes, built.toolFolder);
    expect(runs[0]!.changes.map((c) => c.rows.map((r) => r.where))).toEqual([["Finance sheet", "Tool spreadsheet"]]);
  });
});

describe("the guard", () => {
  /** An action that would go ahead, whose write must not be reached. Its check may be: it only reads. */
  function unreached() {
    const written = vi.fn();
    return { written, action: setCategory("Groceries", { write: written }) };
  }

  it("answers 422 while Settings need fixing, read again for this click", async () => {
    const built = await build();
    // Settings were good a moment ago, so a request alone would answer from the last read.
    expect((await built.ctx.settings.read({ fresh: true })).problem).toBeNull();
    const settings = built.fakes.sheet(TOOL).tab("Settings").grid;
    settings.find((r) => r[0]!.text === "Signer")![1] = cell("");

    const { action, written } = unreached();
    expect(await singleAction(built.ctx, action)).toEqual({
      status: 422,
      body: { error: expect.stringContaining("Signer: Fill in its Value.") },
    });
    await answered();
    expect(written).not.toHaveBeenCalled();
    await expectUntouched(built);
  });

  it("answers 409, naming the run, while any run holds the lock", async () => {
    const built = await build();
    plantSupportRun(built.fakes);
    const { action, written } = unreached();
    expect(await singleAction(built.ctx, action)).toEqual({
      status: 409,
      body: {
        error: expect.stringMatching(
          /^A run is going on another Mac: Fill categories, started by Support S .* Try again when it/,
        ),
        runGoing: true,
      },
    });
    await answered();
    expect(written).not.toHaveBeenCalled();
    await expectUntouched(built);
  });

  it("answers 422 when nobody can say whether a run is going: no Run lock tab, or it can't be read", async () => {
    const built = await build();
    const tool = built.fakes.sheet(TOOL);
    tool.onRead = (title) => {
      if (title === RUN_LOCK_TAB) throw new Error("Sheets is down");
    };
    const { action, written } = unreached();
    expect(await singleAction(built.ctx, action)).toEqual({
      status: 422,
      body: { error: PROBLEM_WORDS["tool-unread"].stuck, problemId: expect.any(String) },
    });
    tool.onRead = null;
    tool.tabs = tool.tabs.filter((t) => t.title !== RUN_LOCK_TAB);
    expect(await singleAction(built.ctx, action)).toEqual({ status: 422, body: { error: NO_LOCK_TAB } });
    await answered();
    expect(written).not.toHaveBeenCalled();
    await expectUntouched(built);
  });

  it("keeps Quit waiting until the click is done", async () => {
    const built = await build();
    const { open, opened } = gate();
    const reached = gate();
    const action = singleAction(
      built.ctx,
      setCategory("Groceries", {
        write: async () => {
          reached.open();
          await opened;
          return "done";
        },
      }),
    );
    await reached.opened;
    expect(built.ctx.lifetime.quit()).toEqual({ status: 409, error: QUIT_WHILE_SAVING });
    open();
    await action;
    expect(built.ctx.lifetime.quit()).toEqual({ status: 202 });
  });
});

describe("a cell that no longer shows what the admin saw", () => {
  it.each([
    ["changed", "Groceries", "Utilities"],
    ["emptied", "Groceries", ""],
    ["filled", "", "Utilities"],
  ])("%s since: 409 with what it shows now, nothing logged and nothing written", async (_how, seen, now) => {
    const built = await build();
    built.fakes.sheet(FINANCE).tab(JANUARY).grid[1]![CATEGORY] = cell(now);
    const action = setCategory(seen);
    const written = vi.spyOn(action, "write");

    expect(await singleAction(built.ctx, action)).toEqual({
      status: 409,
      body: {
        error: CELL_CHANGED,
        changed: [{ where: "Finance sheet", tab: JANUARY, row: 2, column: "Category", now }],
        saved: false,
      },
    });
    expect(written).not.toHaveBeenCalled();
    await expectUntouched(built);
  });

  it("is told for a cell of the tool spreadsheet too, and only the changed cells are named", async () => {
    const built = await build();
    await built.fakes.sheet(TOOL).addTab("Demo items", [
      [cell("Key"), cell("Label")],
      [cell("one"), cell("Asked the bank")],
    ]);
    const result = await singleAction(
      built.ctx,
      setCategory("Groceries", {
        check: async () => ({
          go: null,
          seen: [
            seenAt(CATEGORY, "Groceries"),
            { where: "Tool spreadsheet", tab: "Demo items", row: 1, col: 1, seen: "" },
          ],
        }),
      }),
    );
    expect(result).toMatchObject({
      status: 409,
      body: { changed: [{ where: "Tool spreadsheet", tab: "Demo items", column: "Label", now: "Asked the bank" }] },
    });
    await expectUntouched(built);
  });

  it("is left alone when it was emptied after the click's own look, just before the write", async () => {
    const built = await build();
    const { fakes } = built;
    atLook(fakes, 2, () => void (fakes.sheet(FINANCE).tab(JANUARY).grid[1]![CATEGORY] = cell("")));

    expect(await singleAction(built.ctx, setCategory("Groceries"))).toEqual({
      status: 409,
      body: {
        error: CELL_CHANGED,
        changed: [{ where: "Finance sheet", tab: JANUARY, row: 2, column: "Category", now: "" }],
        saved: false,
      },
    });
    expect(shows(built, CATEGORY)).toBe("");
    await expectUntouched(built);
  });

  it("may be written twice by the click itself, as when a dropped chip is replaced by a link", async () => {
    const built = await build();
    const attach: SingleAction<null, string> = {
      why: "The admin attached a receipt",
      click: "Filing a receipt",
      check: async () => ({ go: null, seen: [seenAt(RECEIPT, "")] }),
      write: async ({ ports, sheets, overwrite }) => {
        await ports.under(
          "attach",
          "The admin attached a receipt",
          async () => {
            await write(sheets, RECEIPT, "@"); // What Google leaves of a chip it dropped.
            const { sheetId } = (await sheets.listTabs()).find((t) => t.title === JANUARY)!;
            const link = { kind: "hyperlink", url: "https://example.org/r/1", label: "Demo.pdf" } as const;
            await sheets.writeCells(sheetId, [{ row: 1, col: RECEIPT, value: link }]);
          },
          overwrite,
        );
        return "attached";
      },
    };
    expect(await singleAction(built.ctx, attach)).toEqual({ status: 200, value: "attached", refused: [] });
    expect(shows(built, RECEIPT)).toBe("Demo.pdf");
  });

  it("may not be written twice by the click when the second write is a batch", async () => {
    const built = await build();
    const twice: SingleAction<null, string> = {
      why: "The admin chose a Category",
      click: "Setting a Category or Tag",
      check: async () => ({ go: null, seen: [seenAt(CATEGORY, "Groceries")] }),
      write: async ({ ports, sheets, overwrite }) => {
        await ports.under(
          "choose",
          "The admin chose a Category",
          async () => {
            await write(sheets, CATEGORY, "Fuel");
            const { sheetId } = (await sheets.listTabs()).find((t) => t.title === JANUARY)!;
            const start = { sheetId, rowIndex: 1, columnIndex: CATEGORY };
            const rows = [{ values: [{ userEnteredValue: { stringValue: "Travel" } }] }];
            await sheets.batchUpdate([{ updateCells: { start, rows, fields: "userEnteredValue" } }]);
          },
          overwrite,
        );
        return "chosen";
      },
    };
    expect(await singleAction(built.ctx, twice)).toMatchObject({ status: 409, body: { saved: true } });
    expect(shows(built, CATEGORY)).toBe("Fuel");
  });

  it("passes when the cell is as it was seen, empty or filled", async () => {
    const built = await build();
    const receipt: SingleAction<null, string> = {
      why: "The admin marked it",
      click: "Setting a Category or Tag",
      check: async () => ({ go: null, seen: [seenAt(RECEIPT, "")] }),
      write: async ({ sheets }) => {
        await write(sheets, RECEIPT, "N/A");
        return "marked";
      },
    };
    expect((await singleAction(built.ctx, receipt)).status).toBe(200);
    expect((await singleAction(built.ctx, setCategory("Groceries"))).status).toBe(200);
    expect([shows(built, RECEIPT), shows(built, CATEGORY)]).toEqual(["N/A", "Travel"]);
  });
});

describe("a cash cell, on a tab with no header row", () => {
  /** The tab's name in the view over the finance sheets, and in its own sheet. */
  const [CASH, OWN_NAME] = ["Cash 2026", "Cash"];
  const [AMOUNT, CASH_RECEIPT] = [2, 6];
  const KIOSK_IS = "09.01.2026 · Demo Kiosk · €8.00";
  const cashSeen = (col: number, seen: string): SeenAt => ({ where: "Finance sheet", tab: CASH, row: 1, col, seen });

  /** The app with a Cash tab whose first line has an equal amount and balance. */
  async function withCash(): Promise<Built> {
    const built = await build();
    await built.fakes
      .sheet(FINANCE)
      .addTab(OWN_NAME, [
        cashLine("05.01.2026", "Demo Bank", "€80.00", "CASH WITHDRAW", "", "€80.00"),
        cashLine("09.01.2026", "Demo Kiosk", "€8.00", "", "CASH PAYMENT", "€72.00"),
      ]);
    return built;
  }
  const cash = ({ fakes }: Built) => fakes.sheet(FINANCE).tab(OWN_NAME).grid;

  /** Writes the second line's cells, each as a Change of its own. */
  const setCash = (seen: SeenAt[], ...cells: [col: number, to: string][]): SingleAction<null, string> => ({
    why: "The admin changed a cash line",
    click: "Setting a Category or Tag",
    check: async () => ({ go: null, seen }),
    write: async ({ ports, sheets, overwrite }) => {
      for (const [col, to] of cells) {
        await ports.under(`cash ${col}`, "The admin changed it", () => write(sheets, col, to, 1, CASH), overwrite);
      }
      return "set";
    },
  });

  it("is logged under its column's own name, with the line's words", async () => {
    const built = await withCash();
    const action = setCash([cashSeen(CASH_RECEIPT, "")], [CASH_RECEIPT, "N/A"]);
    expect(await singleAction(built.ctx, action)).toEqual({ status: 200, value: "set", refused: [] });
    const [, row] = await logRows(built.fakes, built.toolFolder);
    expect(row).toMatchObject({ Tab: CASH, Column: "Receipt", "Row is": KIOSK_IS, "New value": "N/A", Undoes: "" });
  });

  it.each([
    ["changed", "€72.00", "€70.00"],
    ["emptied", "€72.00", ""],
    ["filled", "", "€70.00"],
  ])("%s since: 409 under that name, nothing logged and nothing written", async (_how, seen, now) => {
    const built = await withCash();
    cash(built)[1]![5] = cell(now);
    expect(await singleAction(built.ctx, setCash([cashSeen(5, seen)], [5, "€71.00"]))).toEqual({
      status: 409,
      body: {
        error: CELL_CHANGED,
        changed: [{ where: "Finance sheet", tab: CASH, row: 2, column: "Balance", now }],
        saved: false,
      },
    });
    await expectUntouched(built);
  });

  it("changed after the click's own look, just before the write: the same 409, and what it shows now", async () => {
    const built = await withCash();
    const { fakes } = built;
    const whoAmI = fakes.whoAmI.bind(fakes);
    fakes.whoAmI = async () => {
      cash(built)[1]![5] = cell("€70.00");
      return whoAmI();
    };
    expect(await singleAction(built.ctx, setCash([cashSeen(5, "€72.00")], [5, "€71.00"]))).toEqual({
      status: 409,
      body: {
        error: CELL_CHANGED,
        changed: [{ where: "Finance sheet", tab: CASH, row: 2, column: "Balance", now: "€70.00" }],
        saved: false,
      },
    });
    await expectUntouched(built);
  });

  it("given a value its column can't hold says so, not that the cell changed since", async () => {
    const built = await withCash();
    const action = setCash([cashSeen(AMOUNT, "€8.00")], [AMOUNT, "eight euros"]);
    expect(await singleAction(built.ctx, action)).toEqual({
      status: 502,
      body: {
        error: `Can't write that to the Cash 2026 tab: C2 wouldn't be an amount, but column C is for Amount. ${NOTHING_SAVED}`,
        saved: false,
        problemId: expect.any(String),
      },
    });
    await expectUntouched(built);
  });

  it("on a tab with a column added says which cell shows it", async () => {
    const built = await withCash();
    for (const line of cash(built)) line.splice(3, 0, cell(""));
    const result = await singleAction(built.ctx, setCash([cashSeen(AMOUNT, "€8.00")], [AMOUNT, "€9.00"]));
    expect(result).toEqual({
      status: 502,
      body: {
        error: expect.stringContaining("G1 is an amount, but column G is for Receipt"),
        saved: false,
        problemId: expect.any(String),
      },
    });
    await expectUntouched(built);
  });

  it("is undone with the action's other changes, on the line as it was named before each", async () => {
    const built = await withCash();
    const seen = [cashSeen(CASH_RECEIPT, ""), cashSeen(AMOUNT, "€8.00")];
    await singleAction(built.ctx, setCash(seen, [CASH_RECEIPT, "N/A"], [AMOUNT, "€9.00"]));
    // A person adds a line above.
    cash(built).splice(1, 0, cashLine("07.01.2026", "Demo Bakery", "€3.00"));

    const groups = await readLog(built.fakes, built.toolFolder);
    const [older, newer] = groups.runs[0]!.changes;
    const now: UndoNow = {
      cells: (_where, tab) => (tab === CASH ? cash(built) : null),
      file: () => null,
      labels: () => null,
      labelId: () => null,
      testCopy: true,
      inboxes: [],
      folderGone: () => false,
      duplicatesTwice: () => false,
      monthFolder: () => true,
    };
    // Naming either brings in the other.
    for (const change of [older!, newer!]) {
      const plan = planUndo([change], groups, now);
      expect(plan.kept).toEqual([]);
      expect(plan.steps).toMatchObject([
        { change: newer!.id, row: 2, column: "Amount", value: { kind: "text", text: "€8.00" } },
        { change: older!.id, row: 2, column: "Receipt", value: { kind: "clear" } },
      ]);
    }
  });
});

describe("an action's own check", () => {
  it("refuses with its status and body, with nothing written", async () => {
    const built = await build();
    const body = { error: "This item is no longer open.", item: null };
    const action = setCategory("Groceries", { check: async () => ({ refuse: { status: 404, body } }) });
    expect(await singleAction(built.ctx, action)).toEqual({ status: 404, body });
    await expectUntouched(built);
  });

  it("can't write", async () => {
    const built = await build();
    const action = setCategory("Groceries", {
      check: async ({ sheets }) => {
        await write(sheets, CATEGORY, "Travel");
        return { go: null, seen: [] };
      },
    });
    expect(await singleAction(built.ctx, action)).toEqual({
      status: 502,
      body: { error: `${CHECK_WRITE}. ${NOTHING_SAVED}`, saved: false, problemId: expect.any(String) },
    });
    await expectUntouched(built);
  });
});

describe("a write that goes wrong", () => {
  it("writes nothing when the log can't be reached", async () => {
    const built = await build();
    built.fakes.drive.parentOf = async () => {
      throw new Error("Drive is down"); // The Tool folder, and so the log, can't be found.
    };
    const result = await singleAction(built.ctx, setCategory("Groceries"));
    expect(result).toEqual({
      status: 502,
      body: { error: expect.stringContaining(NOTHING_SAVED), saved: false, problemId: expect.any(String) },
    });
    expect(shows(built, CATEGORY)).toBe("Groceries");
    expect(built.fakes.sheet(FINANCE).writes).toEqual([]);
    expect(built.served).toEqual([
      expect.stringMatching(
        /^Single action: unexpected \(problem \w+\) Error at src\/shared\/log\/store\.ts:\d+.*, from Error at src\//,
      ),
    ]);
  });

  it("names the folder when two logs have the year's name", async () => {
    const built = await build();
    for (let i = 0; i < 2; i++) await built.fakes.drive.createSpreadsheet(built.toolFolder, "Log 2026");
    const result = await singleAction(built.ctx, setCategory("Groceries"));
    expect(result).toMatchObject({
      status: 502,
      body: { error: expect.stringContaining('holds more than one log named "Log 2026"'), saved: false },
    });
    expect(shows(built, CATEGORY)).toBe("Groceries");
  });

  it("says that part of it may be saved once a row was logged", async () => {
    const built = await build();
    built.fakes.sheet(FINANCE).throwOnTab = JANUARY;
    expect(await singleAction(built.ctx, setCategory("Groceries"))).toEqual({
      status: 502,
      body: { error: `${UNEXPECTED_ERROR} ${PARTLY_SAVED}`, saved: true, problemId: expect.any(String) },
    });
  });

  it("gives back a filled cell it left alone because the action never named it", async () => {
    const built = await build();
    const action = setCategory("Groceries", {
      write: async ({ sheets }) => {
        await write(sheets, CATEGORY, "Travel", 2);
        return "tried";
      },
    });
    const result: ActionResult<string> = await singleAction(built.ctx, action);
    expect(result).toMatchObject({
      status: 200,
      value: "tried",
      refused: [{ tab: JANUARY, row: 3, column: "Category", reason: "filled" }],
    });
    expect(shows(built, CATEGORY, 2)).toBe("Bank Fees");
  });
});

describe("a run that starts beside a click", () => {
  /** The admin marks the bank fee's Receipt by hand; the run would mark it N/A. */
  const markFee = (over: Partial<SingleAction<null, string>> = {}): SingleAction<null, string> => ({
    why: "The admin marked the row",
    click: "Setting a Category or Tag",
    check: async () => ({ go: null, seen: [seenAt(RECEIPT, "", 2)] }),
    write: async ({ ports, sheets, overwrite }) => {
      await ports.under("mark", "The admin marked the row", () => write(sheets, RECEIPT, "by hand", 2), overwrite);
      return "marked";
    },
    ...over,
  });

  it("while the click reads: the click asks again just before it writes, and is refused", async () => {
    const built = await build();
    // The first look at the lock has found it free by then.
    const looked = gate();
    atLook(built.fakes, 1, looked.open);
    const mark = markFee({
      check: async () => {
        await looked.opened;
        plantSupportRun(built.fakes);
        return { go: null, seen: [seenAt(RECEIPT, "", 2)] };
      },
    });
    const written = vi.spyOn(mark, "write");
    const result = await singleAction(built.ctx, mark);
    expect(result).toMatchObject({ status: 409, body: { error: expect.stringContaining("A run is going") } });
    expect(built.fakes.sheet(TOOL).reads.get(RUN_LOCK_TAB)).toBe(2);
    expect(written).not.toHaveBeenCalled();
    await expectUntouched(built);
  });

  it.each<[string, (fakes: Built["fakes"], until: Promise<void>) => void]>([
    [
      "who is signed in",
      (fakes, until) => {
        const whoAmI = fakes.whoAmI.bind(fakes);
        fakes.whoAmI = async () => (await until, whoAmI());
      },
    ],
    [
      "where the log is",
      ({ drive }, until) => {
        const parentOf = drive.parentOf.bind(drive);
        drive.parentOf = async (id) => (await until, parentOf(id));
      },
    ],
  ])("while the click still waits to hear %s: its last look at the lock comes after that", async (_what, hold) => {
    const built = await build();
    const { open, opened } = gate();
    hold(built.fakes, opened);
    const click = singleAction(built.ctx, markFee());
    await answered();
    plantSupportRun(built.fakes);
    open();
    expect(await click).toMatchObject({ status: 409, body: { error: expect.stringContaining("A run is going") } });
    await expectUntouched(built);
  });

  it("writes nothing for two seconds after it claims the lock, so a quick click is done by then", async () => {
    const built = await build();
    const { fakes } = built;
    const times: Record<string, number[]> = { [TOOL]: [], [FINANCE]: [] };
    for (const id of [TOOL, FINANCE]) {
      const sheet = fakes.sheet(id);
      const writeCells = sheet.writeCells.bind(sheet);
      sheet.writeCells = async (...args) => {
        times[id]!.push(fakes.now().getTime());
        return writeCells(...args);
      };
    }
    await wholeRun(built);
    const [claimed] = times[TOOL]!;
    const [marked] = times[FINANCE]!;
    expect(marked! - claimed!).toBeGreaterThanOrEqual(2_000);
  });

  it("after that, and fills the cell first: the click leaves it and says what it shows now", async () => {
    const built = await build();
    const mark = markFee();
    const result = await singleAction(
      built.ctx,
      markFee({
        write: async (open, checked) => {
          await wholeRun(built);
          return mark.write(open, checked);
        },
      }),
    );
    expect(result).toEqual({
      status: 409,
      body: {
        error: CELL_CHANGED,
        changed: [{ where: "Finance sheet", tab: JANUARY, row: 3, column: "Receipt", now: "N/A" }],
        saved: false,
      },
    });
    expect(shows(built, RECEIPT, 2)).toBe("N/A");
    // The click changed nothing, so only the run is in the log.
    const { runs } = await readLog(built.fakes, built.toolFolder);
    expect(runs.map((r) => r.kind)).toEqual(["run"]);
  });

  it("and the click fills the cell first: the run leaves it", async () => {
    const built = await build();
    expect((await singleAction(built.ctx, markFee())).status).toBe(200);
    await wholeRun(built);
    expect(shows(built, RECEIPT, 2)).toBe("by hand");
  });

  it("between the click's last read of the cell and its write: the later value stands, and the log has both", async () => {
    const built = await build();
    await wholeRun(built); // Makes the log.
    built.fakes.sheet(FINANCE).tab(JANUARY).grid[2] = line("07.01.2026", "Demo Bank", "€3.00", "Bank Fees");
    const log = built.fakes.sheet((await built.fakes.drive.findSpreadsheet(built.toolFolder, "Log 2026"))!);
    const append = log.batchUpdate.bind(log);
    let first = true;
    log.batchUpdate = async (requests) => {
      await append(requests);
      if (!first) return;
      first = false;
      await wholeRun(built); // The click has read the cell and logged its row, and hasn't written yet.
    };

    expect((await singleAction(built.ctx, markFee())).status).toBe(200);

    expect(shows(built, RECEIPT, 2)).toBe("by hand");
    const rows = (await logRows(built.fakes, built.toolFolder)).filter((r) => r.Column === "Receipt");
    expect(rows.slice(1).map((r) => [r["Old value"], r["New value"]])).toEqual([
      ["", "by hand"],
      ["", "N/A"],
    ]);
  });

  it("between two writes of one click: the first is kept and the answer says that part was saved", async () => {
    const built = await build();
    const result = await singleAction(
      built.ctx,
      markFee({
        check: async () => ({ go: null, seen: [seenAt(CATEGORY, "Groceries"), seenAt(RECEIPT, "", 2)] }),
        write: async (open, checked) => {
          await setCategory("Groceries").write(open, checked);
          await wholeRun(built);
          return markFee().write(open, checked);
        },
      }),
    );
    expect(result).toMatchObject({
      status: 409,
      body: { error: `${CELL_CHANGED} ${PARTLY_SAVED}`, changed: [{ column: "Receipt", now: "N/A" }], saved: true },
    });
    expect(shows(built, CATEGORY)).toBe("Travel");
  });
});

describe("the reads a click sends together", () => {
  type Check = SingleAction<null, string>["check"];
  const GONE = { status: 404, body: { error: "This item is no longer open." } } as const;
  const never = (): Promise<never> => new Promise(() => {});
  const failing = async (): Promise<never> => {
    throw new Error("Sheets is down");
  };
  const CHECKS: [string, Check][] = [
    ["refuses", async () => ({ refuse: GONE })],
    ["fails", failing],
    ["never answers", never],
    ["finds a cell that changed", async () => ({ go: null, seen: [seenAt(CATEGORY, "Utilities")] })],
  ];
  /** Settings were read a moment ago, as on every request, so a click sends its reads beside its own read of them. */
  const openedBefore = async (built: Built): Promise<void> => {
    expect((await built.ctx.settings.read({ fresh: true })).problem).toBeNull();
  };
  const setting = ({ fakes }: Built, name: string, value: string): void => {
    const { grid } = fakes.sheet(TOOL).tab("Settings");
    grid.find((r) => r[0]!.text === name)![1] = cell(value);
  };

  it.each(CHECKS)("the lock's answer wins when the check %s while a run is going", async (_what, check) => {
    for (const before of [false, true]) {
      const built = await build();
      if (before) await openedBefore(built);
      plantSupportRun(built.fakes);
      expect(await singleAction(built.ctx, setCategory("Groceries", { check }))).toMatchObject({
        status: 409,
        body: { error: expect.stringContaining("A run is going on another Mac") },
      });
      await answered();
      await expectUntouched(built);
    }
  });

  it.each(CHECKS)("Settings' answer wins when the check %s and a run is going", async (_what, check) => {
    const built = await build();
    await openedBefore(built);
    setting(built, "Signer", "");
    plantSupportRun(built.fakes);
    expect(await singleAction(built.ctx, setCategory("Groceries", { check }))).toMatchObject({
      status: 422,
      body: { error: expect.stringContaining("Signer: Fill in its Value.") },
    });
    await answered();
    await expectUntouched(built);
  });

  it.each([
    ["refusal", CHECKS[0]![1], 404],
    ["changed cell", CHECKS[3]![1], 409],
  ])("the check's %s wins over an account and a log that can't be read", async (_what, check, status) => {
    const built = await build();
    built.fakes.whoAmI = failing;
    built.fakes.drive.parentOf = failing;
    expect((await singleAction(built.ctx, setCategory("Groceries", { check }))).status).toBe(status);
    await expectUntouched(built);
  });

  it("writes nothing when Google doesn't say who is signed in", async () => {
    const built = await build();
    built.fakes.whoAmI = failing;
    expect(await singleAction(built.ctx, setCategory("Groceries"))).toMatchObject({
      status: 502,
      body: { saved: false },
    });
    await expectUntouched(built);
  });

  it("a click that never got its check's answer holds up neither the next click nor Quit", async () => {
    const built = await build();
    plantSupportRun(built.fakes);
    expect((await singleAction(built.ctx, setCategory("Groceries", { check: never }))).status).toBe(409);
    built.fakes.sheet(TOOL).tab(RUN_LOCK_TAB).grid.splice(1, 1);
    expect((await singleAction(built.ctx, setCategory("Groceries"))).status).toBe(200);
    expect(built.ctx.lifetime.quit()).toEqual({ status: 202 });
  });

  it("asks the check once while Settings are as they were last read", async () => {
    const built = await build();
    await openedBefore(built);
    const action = setCategory("Groceries");
    const check = vi.spyOn(action, "check");
    expect((await singleAction(built.ctx, action)).status).toBe(200);
    expect(check).toHaveBeenCalledTimes(1);
  });

  const SEEN = (over: { program: { signer: string | null }; itemLabels: readonly string[] }) =>
    [over.program.signer, ...over.itemLabels].join(", ");
  it.each<[string, (built: Built) => unknown, string]>([
    ["the program", (b) => setting(b, "Signer", "Somebody else"), "Somebody else, Ask Someone, Waiting for the Vendor"],
    ["the labels", (b) => setting(b, "Item labels", "Next Week"), "The admin, Next Week"],
    ["the tabs", (b) => b.fakes.sheet(TOOL).addTab("Notes"), "The admin, Ask Someone, Waiting for the Vendor"],
  ])("throws them away when %s changed since the last read, and goes by the fresh ones", async (_what, change, now) => {
    const built = await build();
    await openedBefore(built);
    await change(built);
    const asked: string[] = [];
    const result = await singleAction<string, string>(built.ctx, {
      why: "The admin set the Category",
      click: "Setting a Category or Tag",
      check: async (work) => {
        const on = SEEN(work);
        // The first answer would refuse the click, and must not count.
        if (asked.push(on) === 1) return { refuse: GONE };
        return { go: on, seen: [seenAt(CATEGORY, "Groceries")] };
      },
      write: async (_work, checked) => checked,
    });
    expect(result).toEqual({ status: 200, value: now, refused: [] });
    expect(asked).toHaveLength(2);
  });

  it("writes on the fresh program's ports, not on those of the last read", async () => {
    const on = demoFakes();
    const made: (string | null)[] = [];
    const built = buildApp({ on, ports: (program) => (made.push(program.signer), on.fakes) });
    await on.fakes.sheet(FINANCE).addMonth(JANUARY, [line("06.01.2026", "Demo Market", "€12.34", "Groceries")]);
    await openedBefore(built);
    setting(built, "Signer", "Somebody else");
    const action = setCategory("Groceries");
    const written = vi.spyOn(action, "write");
    expect((await singleAction(built.ctx, action)).status).toBe(200);
    expect(written.mock.calls[0]![0].program.signer).toBe("Somebody else");
    expect(made.at(-1)).toBe("Somebody else");
  });

  it("compares a cell with the check's own look where it asked for one, and else with a read made after it", async () => {
    const click = async (own: "looked" | "gave what it read" | false) => {
      const built = await build();
      const finance = built.fakes.sheet(FINANCE);
      const action = setCategory("Groceries", {
        check: async ({ sheets, look, looked }) => {
          const grid = own === "looked" ? await look("Finance sheet", JANUARY) : await sheets.readCells(JANUARY);
          if (own === "gave what it read") looked("Finance sheet", JANUARY, grid);
          const seen = [seenAt(CATEGORY, grid[1]![CATEGORY]!.text)];
          finance.tab(JANUARY).grid[1]![CATEGORY] = cell("Utilities");
          return { go: null, seen };
        },
      });
      const written = vi.spyOn(action, "write");
      const { status } = await singleAction(built.ctx, action);
      expect(shows(built, CATEGORY)).toBe("Utilities");
      await expectUntouched(built);
      return { status, reachedTheWrite: written.mock.calls.length > 0 };
    };
    // Either way the cell is left: the write path reads it again just before it would write.
    expect(await click("looked")).toEqual({ status: 409, reachedTheWrite: true });
    expect(await click("gave what it read")).toEqual({ status: 409, reachedTheWrite: true });
    expect(await click(false)).toEqual({ status: 409, reachedTheWrite: false });
  });

  it("refuses a cell that differs from the check's own look, before anything of the write", async () => {
    const built = await build();
    const action = setCategory("Groceries", {
      check: async ({ look }) => {
        await look("Finance sheet", JANUARY);
        return { go: null, seen: [seenAt(CATEGORY, "Utilities")] };
      },
    });
    const written = vi.spyOn(action, "write");
    expect(await singleAction(built.ctx, action)).toMatchObject({
      status: 409,
      body: { changed: [{ column: "Category", now: "Groceries" }], saved: false },
    });
    expect(written).not.toHaveBeenCalled();
    expect(built.fakes.sheet(FINANCE).reads.get(JANUARY)).toBe(1);
  });

  it("signs in again for the next click when one nobody waited for failed", async () => {
    const on = demoFakes();
    const ports = vi.fn(() => on.fakes);
    const built = buildApp({ on, ports });
    plantSupportRun(on.fakes);
    const click = async (): Promise<number> => {
      const before = ports.mock.calls.length;
      expect((await singleAction(built.ctx, setCategory("Groceries"))).status).toBe(409);
      await answered();
      built.ctx.portsFor(built.ctx.settings.latest());
      return ports.mock.calls.length - before;
    };
    await openedBefore(built);
    const good = await click();
    on.fakes.whoAmI = failing;
    expect([good, await click()]).toEqual([0, 1]);
  });

  it("asks the check only once the lock was found free, so what a run changed as it ended isn't missed", async () => {
    const built = await build();
    await openedBefore(built);
    const tool = built.fakes.sheet(TOOL);
    const readCells = tool.readCells.bind(tool);
    const { open, opened } = gate();
    let first = true;
    tool.readCells = async (title, range) => {
      // The first look at the lock is slow, as when Google makes a request wait.
      if (title === RUN_LOCK_TAB && first) {
        first = false;
        await opened;
      }
      return readCells(title, range);
    };
    plantSupportRun(built.fakes);
    const action = setCategory("Groceries");
    const check = vi.spyOn(action, "check");
    const click = singleAction(built.ctx, action);
    await answered();
    expect(check).not.toHaveBeenCalled();
    // The run changes the cell and lets go of the lock, so both looks find it free.
    built.fakes.sheet(FINANCE).tab(JANUARY).grid[1]![CATEGORY] = cell("Utilities");
    tool.tab(RUN_LOCK_TAB).grid.splice(1, 1);
    open();
    expect(await click).toMatchObject({ status: 409, body: { changed: [{ now: "Utilities" }], saved: false } });
    await expectUntouched(built);
  });

  it("never leaves a failure that nobody takes, whichever answer wins", async () => {
    const untaken: unknown[] = [];
    const note = (err: unknown): void => void untaken.push(err);
    process.on("unhandledRejection", note);
    try {
      const late: Check = async () => {
        await answered();
        return failing();
      };
      const settle: Record<string, (built: Built) => void> = {
        "a run is going": ({ fakes }) => plantSupportRun(fakes),
        "Settings need fixing": (built) => setting(built, "Signer", ""),
        "Settings changed": (built) => setting(built, "Signer", "Somebody else"),
        "the check answers first": () => {},
      };
      for (const [what, change] of Object.entries(settle)) {
        for (const check of [failing, late]) {
          const built = await build();
          await openedBefore(built);
          change(built);
          built.fakes.whoAmI = failing;
          built.fakes.drive.parentOf = failing;
          const { status } = await singleAction(built.ctx, setCategory("Groceries", { check }));
          expect([what, status]).toEqual([what, { "a run is going": 409, "Settings need fixing": 422 }[what] ?? 502]);
          for (let i = 0; i < 5; i++) await answered();
        }
      }
      expect(untaken).toEqual([]);
    } finally {
      process.off("unhandledRejection", note);
    }
  });
});

describe("from a route", () => {
  it("gives an answer the route sends as it is", async () => {
    const built = buildApp({
      routes: (app, ctx) =>
        app.post("/api/demo/category", async (c) => {
          const { seen } = await c.req.json<{ seen: string }>();
          const result = await singleAction(ctx, setCategory(seen));
          return result.status === 200 ? c.json({ value: result.value }) : c.json(result.body, result.status);
        }),
    });
    await built.fakes.sheet(FINANCE).addMonth(JANUARY, [line("06.01.2026", "Demo Market", "€12.34", "Groceries")]);

    const stale = await post(built.app, "/api/demo/category", { seen: "Utilities" });
    expect([stale.status, await stale.json()]).toEqual([
      409,
      { error: CELL_CHANGED, changed: [expect.objectContaining({ now: "Groceries" })], saved: false },
    ]);
    const good = await post(built.app, "/api/demo/category", { seen: "Groceries" });
    expect([good.status, await good.json()]).toEqual([200, { value: "set" }]);
  });
});

describe("two clicks at once in one app", () => {
  it("go one after the other, so a double click writes once and the second is told", async () => {
    const built = await build();
    const both = await Promise.all([
      singleAction(built.ctx, setCategory("Groceries")),
      singleAction(built.ctx, setCategory("Groceries")),
    ]);
    expect(both.map((r) => r.status)).toEqual([200, 409]);
    expect(built.fakes.sheet(FINANCE).writes).toHaveLength(1);
    // Two at once on the year's first change would otherwise make two logs, and then no run can start.
    expect(built.fakes.drive.files.filter((f) => f.name === "Log 2026")).toHaveLength(1);
  });

  it("don't hold up the next one when the first fails", async () => {
    const built = await build();
    const failing = setCategory("Groceries", {
      check: async () => {
        throw new Error("Sheets is down");
      },
    });
    const both = await Promise.all([
      singleAction(built.ctx, failing),
      singleAction(built.ctx, setCategory("Groceries")),
    ]);
    expect(both.map((r) => r.status)).toEqual([502, 200]);
  });
});

describe("what reaches it", () => {
  // Another file here is another way for a click to write: a one-way door, with its own go.
  // What reaches each of them is held by a test of its own below, but for filing a form (receipts-inbox-records.test.ts) and for
  // the Cash tab (app-cash-receipt.test.ts, app-cash-waiting.test.ts).
  it("is only the item actions, undo and their routes, setting a bank line, changing a rule, taking a rule offer, filing a receipt, on a bank line or the Cash tab, or a form, adding cash withdrawals, and opening a month, so no launch, run, tool or other route can write through it", () => {
    const files = [...sourceFiles("src"), ...sourceFiles("scripts")];
    const itself = "src/app/server/single-action.ts";
    expect(files).toContain(itself);
    const naming = files.filter(
      (f) => f !== itself && /single-action|singleAction/.test(readFileSync(join(REPO_ROOT, f), "utf8")),
    );
    expect(naming.sort()).toEqual([
      "src/app/server/cash-card.ts",
      "src/app/server/cash-receipt.ts",
      "src/app/server/cash-waiting.ts",
      "src/app/server/change-rule.ts",
      "src/app/server/file-receipt.ts",
      "src/app/server/forms.ts",
      "src/app/server/item-actions.ts",
      "src/app/server/open-month.ts",
      "src/app/server/routes/items.ts",
      "src/app/server/routes/undo.ts",
      "src/app/server/set-line.ts",
      "src/app/server/take-offer.ts",
      "src/app/server/undo.ts",
    ]);
    // The routes take its sentence and nothing else; what they carry out is one of the three item actions.
    const routes = readFileSync(join(REPO_ROOT, "src/app/server/routes/items.ts"), "utf8");
    expect(routes).toContain('import { CELL_CHANGED } from "../single-action";');
    expect(files.filter((f) => /item-actions/.test(readFileSync(join(REPO_ROOT, f), "utf8")))).toEqual([
      "src/app/server/routes/items.ts",
    ]);
  });

  // It changes a filled Category or Tag cell: a one-way door, open to the admin's click alone.
  it("setting a bank line is reached by its route alone: no other route, run step, tool, script or entry point", () => {
    const door = "src/app/server/set-line.ts";
    expect(sourceFiles("src")).toContain(door);
    const importers = (dir: string) =>
      fileEdges(dir)
        .edges.filter((e) => e.to === door)
        .map((e) => e.from);
    expect([importers("src"), importers("scripts")]).toEqual([["src/app/server/routes/lines.ts"], []]);
    // The planner of what a save writes is the action's alone: the route that reads a line takes the choices only.
    const planners = sourceFiles("src").filter((f) =>
      readFileSync(join(REPO_ROOT, f), "utf8").includes("planValueSet"),
    );
    expect(planners).toEqual([door, "src/shared/rules/set-value.ts"]);
  });

  // It puts a receipt on a bank line: a one-way door.
  it("filing a receipt is reached by its route alone: no other route, run step, tool, script or entry point", () => {
    const door = "src/app/server/file-receipt.ts";
    const files = [...sourceFiles("src"), ...sourceFiles("scripts")];
    const naming = (words: RegExp) => files.filter((f) => words.test(readFileSync(join(REPO_ROOT, f), "utf8")));
    expect(naming(/\bfileReceipt\b/)).toEqual([door, "src/app/server/routes/receipts.ts"]);
    // The pages take what a filing would do, which only reads. A form's click and one on the Cash tab take how it holds the lock
    // and hands over its reads.
    const importers = fileEdges("src").edges.filter((e) => e.to === door);
    const others = ["src/app/server/cash-receipt.ts", "src/app/server/forms.ts"];
    for (const other of others)
      expect(readFileSync(join(REPO_ROOT, other), "utf8")).toMatch(
        /import \{ handingOver, holdingLock(, NOT_ITS_TURN)? \} from "\.\/file-receipt";/,
      );
    expect(importers.map((e) => e.from).sort()).toEqual([
      ...others,
      "src/app/server/receipts.ts",
      "src/app/server/routes/receipts.ts",
    ]);
    const pages = readFileSync(join(REPO_ROOT, "src/app/server/receipts.ts"), "utf8");
    expect(pages).toContain('import { asideOn, type ForClick, offerOn, restOn } from "./file-receipt";');
    const routes = readFileSync(join(REPO_ROOT, "src/app/server/routes/receipts.ts"), "utf8");
    // The second is in `setAsideRoute`, which the test below holds.
    expect(routes.match(/app\.(post|put|patch|delete|all)\("[^"]*"/g)).toEqual([
      'app.post("/api/scans/:id/file"',
      'app.post("/api/scans/:id/set-aside"',
    ]);
  });

  // One click moves a file, may make a folder and closes an item: a one-way door.
  it("setting a receipt aside is reached by its route alone: no other route, run step, tool, script or entry point", () => {
    const files = [...sourceFiles("src"), ...sourceFiles("scripts")];
    const [door, routes] = ["src/app/server/file-receipt.ts", "src/app/server/routes/receipts.ts"];
    const textOf = (f: string) => readFileSync(join(REPO_ROOT, f), "utf8");
    const naming = (words: RegExp) => files.filter((f) => words.test(textOf(f)));
    expect(naming(/\bsetReceiptAside\b/)).toEqual([door, routes]);
    expect(naming(/\bsetAsideRoute\b/)).toEqual([routes]);
    expect(textOf(routes).match(/\bsetAsideRoute\(/g)).toHaveLength(2);
    expect(naming(/canSetAside = true/)).toEqual([routes]);
    const on = demoFakes();
    const { app, ctx } = buildApp({
      on,
      receiptsOnThisMac: { mac: new FakeMacText(), disk: memoryScanDisk(on.fakes.disk) },
    });
    const paths = app.routes.filter((r) => r.method === "POST").map((r) => r.path);
    expect(paths).toContain("/api/scans/:id/file");
    expect(paths.filter((p) => p.endsWith("/set-aside"))).toEqual(["/api/scans/:id/set-aside"]);
    expect(ctx.receipts!.canSetAside).toBe(true);
  });

  // It writes a rule, fills bank lines and stores proposals: a one-way door.
  it("taking a rule offer is reached by its routes and the undo's alone: no run step, tool, script or entry point", () => {
    const door = "src/app/server/take-offer.ts";
    const files = [...sourceFiles("src"), ...sourceFiles("scripts")];
    expect(files).toContain(door);
    const naming = files.filter((f) =>
      /take-offer|takeOffer|stopOffers|closeUndoneProposals/.test(readFileSync(join(REPO_ROOT, f), "utf8")),
    );
    const [lines, undo] = ["src/app/server/routes/lines.ts", "src/app/server/routes/undo.ts"];
    expect(naming.sort()).toEqual([lines, undo, door]);
    // Each of the three has one place that calls it, and undo only ever closes proposals.
    const calls = (file: string, name: string) =>
      readFileSync(join(REPO_ROOT, file), "utf8").split(`await ${name}(`).length - 1;
    expect([calls(lines, "takeOffer"), calls(lines, "stopOffers"), calls(undo, "closeUndoneProposals")]).toEqual([
      1, 1, 1,
    ]);
    expect(readFileSync(join(REPO_ROOT, undo), "utf8")).not.toMatch(/takeOffer|stopOffers/);
    // Nor can another part of the app store a proposal.
    const makers = files.filter((f) => /planProposals/.test(readFileSync(join(REPO_ROOT, f), "utf8")));
    expect(makers).toEqual([door, "src/shared/rules/proposal.ts"]);
  });

  // One click writes a rule and fills many cells of the finance sheets: a one-way door.
  it("changing a rule is reached by its route alone: no other route, run step, tool, script or entry point", () => {
    const door = "src/app/server/change-rule.ts";
    expect(sourceFiles("src")).toContain(door);
    const src = fileEdges("src").edges;
    const importers = (edges: typeof src, to: string) => edges.filter((e) => e.to === to).map((e) => e.from);
    const scripts = fileEdges("scripts").edges;
    // Taking a rule offer writes through it too (the test above).
    const offerDoor = "src/app/server/take-offer.ts";
    expect([importers(src, door).sort(), importers(scripts, door)]).toEqual([
      ["src/app/server/routes/rules.ts", offerDoor],
      [],
    ]);
    // What plans a change is the door's, the preview's and the rule offer's, and those two only read. `seeing`, which writes
    // many lines a Change each, is the door's, and the admin's own filings' (the door above).
    expect(importers(src, "src/app/server/rule-plan.ts").sort()).toEqual([
      door,
      "src/app/server/routes/rules.ts",
      "src/app/server/rule-offer.ts",
      offerDoor,
    ]);
    const saying = (words: RegExp) =>
      sourceFiles("src").filter((f) => words.test(readFileSync(join(REPO_ROOT, f), "utf8")));
    expect(saying(/planRuleChange/)).toEqual(["src/app/server/rule-plan.ts", "src/shared/rules/edit.ts"]);
    const byHand = "src/tools/receipts-inbox/by-hand.ts";
    expect(saying(/\.seeing\(/)).toEqual([door, "src/shared/write-path/run.ts", byHand]);
  });
});
