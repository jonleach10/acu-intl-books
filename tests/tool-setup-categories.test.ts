// tool-setup fills an empty Categories tab from the finance sheet's Category dropdown, once (door 1), on the fakes.
// Synthetic data only.

import { describe, expect, it } from "vitest";
import { fakePorts } from "../src/sandbox/fakes/ports";
import { cell, headerRow } from "../src/sandbox/fakes/sheets";
import type { SpreadsheetTarget } from "../src/shared/config";
import { NO_RECEIPT } from "../src/shared/no-receipt";
import type { CliRun } from "../src/shared/run-lock/cli";
import { CATEGORIES_HEADERS, readCategories } from "../src/shared/settings";
import { logRun, runLogged } from "../src/shared/write-path/cli";
import type { CategorySource } from "../src/tools/tool-setup/categories";
import { buildToolSetupReport, toolSetupSummaryLine } from "../src/tools/tool-setup/report";
import { runToolSetup, type ToolSetupOptions } from "../src/tools/tool-setup/run";
import { logRows } from "./helpers/log-rows";
import { TEST_PROGRAM } from "./helpers/program";

const FINANCE = "demo-finance";
const OPTIONS = ["Groceries", "CASH WITHDRAW", "House Items", "Refund", "Bank Fees", "refund", "Travel"];
const HEADER = [...CATEGORIES_HEADERS];
/** The rows those options give: Refund's second spelling has none. */
const ROWS = [
  ["Groceries", "", "", ""],
  ["CASH WITHDRAW", "Debit", "cash withdrawal", ""],
  ["House Items", "Both", "", ""],
  ["Refund", "", "refund", ""],
  ["Bank Fees", "", "bank fee", ""],
  ["Travel", "", "", ""],
];
const RUN = "20261115-100000-a1b2c3";
const LOCKED: CliRun = {
  lockLine: `taken (run ${RUN})`,
  shouldStop: () => false,
  runId: RUN,
  person: "The admin (admin@example.org)",
};

/** A tool spreadsheet set up without --from-config, and a finance sheet whose Template has the dropdown. */
async function setUp(options: string[] = OPTIONS) {
  const ports = fakePorts(TEST_PROGRAM);
  ports.drive.addPath(["2026 Demo Finances", "TEST"]);
  const finance = ports.sheet(FINANCE);
  await finance.addTab("Template", [headerRow()], {
    hidden: true,
    validation: { options, ranges: [{ startRow: 1, endRow: 1000 }] },
  });
  const opened: string[] = [];
  /** The columns whose dropdown was read: the fake gives a tab's one dropdown whatever the column. */
  const columns: number[] = [];
  const source: CategorySource = {
    openFinanceSheet: async () => {
      opened.push(FINANCE);
      return {
        listTabs: () => finance.listTabs(),
        readCells: (title: string) => finance.readCells(title),
        readValidation: (title: string, column: number) => {
          columns.push(column);
          return finance.readValidation(title);
        },
      };
    },
    program: TEST_PROGRAM,
  };
  const setupOptions = (over: Partial<ToolSetupOptions> = {}): ToolSetupOptions => ({
    dryRun: false,
    production: false,
    folderName: "Finance tool",
    parentPath: ["2026 Demo Finances", "TEST"],
    fromConfig: null,
    knownId: null,
    driveRoot: TEST_PROGRAM,
    ...over,
  });
  const id = (await runToolSetup({ drive: ports.drive, openSheets: async (sid) => ports.sheet(sid) }, setupOptions()))
    .spreadsheet.id!;
  const tool: SpreadsheetTarget = { id, isProduction: false, label: "the test tool spreadsheet" };
  const run = async (over: { dryRun?: boolean; from?: CategorySource | null; shouldStop?: () => boolean } = {}) => {
    const { dryRun = false, from = source, shouldStop } = over;
    const logging = logRun(ports, dryRun ? { ...LOCKED, runId: null, person: null } : LOCKED, {
      via: "CLI tool-setup",
      why: "Set up the tool spreadsheet",
      dryRun,
      toolSpreadsheet: tool,
      version: "0.1.0",
      offsetMinutes: () => 60,
    });
    const { result } = await runLogged(
      logging,
      async (p, keys) =>
        runToolSetup(
          {
            drive: await p.openDrive(),
            openSheets: (sid) => p.openSheets({ ...tool, id: sid }),
            ...(from ? { categoriesFrom: from } : {}),
            ...(shouldStop ? { shouldStop } : {}),
            keys,
          },
          setupOptions({ dryRun, knownId: id }),
        ),
      toolSetupSummaryLine,
    );
    return result;
  };
  const sheet = ports.sheet(id);
  const text = () => sheet.tab("Categories").grid.map((r) => HEADER.map((_, c) => r[c]?.text ?? ""));
  const logged = async () =>
    (await logRows(ports, (await ports.drive.parentOf(id))!)).filter((r) => r.Tab === "Categories");
  return { ports, finance, opened, columns, source, run, id, sheet, text, logged };
}

describe("tool-setup fills an empty Categories tab", () => {
  it("with one row for each option of Template's Category dropdown, in its order, which the tab's reader takes whole", async () => {
    const w = await setUp();
    expect(w.text()).toEqual([HEADER]);
    const before = structuredClone(w.finance.tabs);

    const result = await w.run();

    expect(w.text()).toEqual([HEADER, ...ROWS]);
    expect(result.categoriesAdded).toEqual(ROWS.map((r) => r[0]));
    expect(result.problems).toEqual([]);
    expect(w.columns).toEqual([headerRow().findIndex((c) => c.text === "Category")]);
    const read = readCategories(w.sheet.tab("Categories").grid);
    expect(read.problems).toEqual([]);
    expect(read.categories.map((c) => [c.name, c.usedFor, c.noReceiptBecause, c.turnedOffOn])).toEqual([
      ["Groceries", "both", null, null],
      ["CASH WITHDRAW", "debit", "cash withdrawal", null],
      ["House Items", "both", null, null],
      ["Refund", "both", "refund", null],
      ["Bank Fees", "both", "bank fee", null],
      ["Travel", "both", null, null],
    ]);
    // The finance sheet is only read.
    expect([w.finance.writes, w.finance.batches, w.finance.tabs]).toEqual([[], [], before]);
  });

  it("gives every Category mark-no-receipt knows its reason", async () => {
    const names = Object.keys(NO_RECEIPT);
    const w = await setUp(names);
    await w.run();
    const reasons = new Map(readCategories(w.sheet.tab("Categories").grid).categories.map((c) => [c.name, c]));
    for (const name of names.filter((n) => n !== "Refund"))
      expect(reasons.get(name)!.noReceiptBecause).toBe(NO_RECEIPT[name]);
  });

  it("names in the report the option it left out, and counts the rows in the Summary and the closing line", async () => {
    const w = await setUp();
    const result = await w.run();

    expect(result.categoriesLeftOut).toEqual([{ option: "refund", sameAs: "Refund" }]);
    const report = buildToolSetupReport(result, { today: "2026-11-15", label: "test copy" }).toString();
    expect(report).toMatch(/\| Categories rows added\s*\| 6/);
    expect(report).toContain("- refund (the row is Refund)");
    expect(toolSetupSummaryLine(result)).toContain(
      "0 Settings row(s), 0 Finance sheets row(s) and 6 Categories row(s)",
    );
  });

  it("logs each row as a Change of its own", async () => {
    const w = await setUp();
    await w.run();

    const rows = await w.logged();
    const changes = [...new Set(rows.map((r) => r.Change))];
    expect(changes).toHaveLength(ROWS.length);
    expect(changes.map((c) => rows.filter((r) => r.Change === c).map((r) => [r.Column, r["New value"]]))).toEqual(
      ROWS.map((row) => HEADER.flatMap((h, i) => (row[i] === "" ? [] : [[h, row[i]]]))),
    );
    expect(new Set(rows.map((r) => [r.Kind, r.Where, r.Why].join(" | ")))).toEqual(
      new Set(["cell | Tool spreadsheet | A Category from the finance sheet's dropdown"]),
    );
  });

  it("adds nothing the second time, and doesn't open the finance sheet", async () => {
    const w = await setUp();
    await w.run();
    const [after, opened] = [w.text(), w.opened.length];

    const again = await w.run();

    expect([again.categoriesAdded, again.categoriesLeftOut, again.problems]).toEqual([[], [], []]);
    expect(w.text()).toEqual(after);
    expect(w.opened).toHaveLength(opened);
  });

  it.each([
    ["a Category somebody typed", ["Travel", "", "", ""]],
    ["only a note in the last column", ["", "", "", "later"]],
  ])("leaves a tab with any row alone: %s", async (_what, row) => {
    const w = await setUp();
    w.sheet.tab("Categories").grid.push(row.map((t) => cell(t)));

    const result = await w.run();

    expect(w.text()).toEqual([HEADER, row]);
    expect(result.categoriesAdded).toEqual([]);
    expect(w.opened).toEqual([]);
  });

  it("finds its place by the header, where somebody moved it and its columns", async () => {
    const w = await setUp(["CASH WITHDRAW"]);
    w.sheet.tab("Categories").grid = [
      [cell("The program's Categories")],
      ["Turned off on", "Category", "No receipt needed because", "Used for"].map((t) => cell(t)),
    ];

    await w.run();

    expect(w.sheet.tab("Categories").grid[2]!.map((c) => c.text)).toEqual([
      "",
      "CASH WITHDRAW",
      "cash withdrawal",
      "Debit",
    ]);
  });

  it("leaves a tab whose header has lost a column alone, and says so", async () => {
    const w = await setUp();
    w.sheet.tab("Categories").grid[0]![1] = cell("Used");

    const result = await w.run();

    expect(w.sheet.tab("Categories").grid).toHaveLength(1);
    expect(result.categoriesAdded).toEqual([]);
    expect(result.problems).toEqual([
      "The Categories tab's header has no Used for. Add it by hand: the app can't read the tab.",
    ]);
  });

  it("leaves a tab whose header has a column twice alone, and says so", async () => {
    const w = await setUp();
    w.sheet.tab("Categories").grid[0]!.push(cell("Category "));

    const result = await w.run();

    expect(result.categoriesAdded).toEqual([]);
    expect(result.problems).toEqual([
      "The Categories tab's header has Category more than once. Keep one: the app can't read the tab.",
    ]);
  });

  it("does nothing to it without --from-config", async () => {
    const w = await setUp();
    const result = await w.run({ from: null });
    expect(w.text()).toEqual([HEADER]);
    expect(result.categoriesAdded).toEqual([]);
  });

  it("a dry run says the same rows and writes nothing", async () => {
    const w = await setUp();
    const writes = w.sheet.writes.length;

    const result = await w.run({ dryRun: true });

    expect(result.categoriesAdded).toEqual(ROWS.map((r) => r[0]));
    expect(w.text()).toEqual([HEADER]);
    expect(w.sheet.writes).toHaveLength(writes);
    expect(await w.logged()).toEqual([]);
  });

  it("fills a tab it makes in the same run", async () => {
    const w = await setUp();
    w.sheet.tabs = w.sheet.tabs.filter((t) => t.title !== "Categories");

    const result = await w.run();

    expect(result.tabsAdded).toEqual(["Categories"]);
    expect(w.text()).toEqual([HEADER, ...ROWS]);
  });

  it("a run told to stop before them adds none, says none, and the next run adds them", async () => {
    const w = await setUp();

    const stopped = await w.run({ shouldStop: () => true });

    expect(w.text()).toEqual([HEADER]);
    expect([stopped.categoriesAdded, stopped.categoriesLeftOut]).toEqual([[], []]);
    expect((await w.run()).categoriesAdded).toHaveLength(ROWS.length);
  });

  it("writes them all at once, so a write that fails leaves none", async () => {
    const w = await setUp();
    w.sheet.throwOnTab = "Categories";
    await expect(w.run()).rejects.toThrow("Sheets is down");
    expect(w.text()).toEqual([HEADER]);
    w.sheet.throwOnTab = null;
    const before = w.sheet.writes.length;

    await w.run();

    expect(w.sheet.writes.slice(before).filter((c) => c.title === "Categories")).toHaveLength(1);
  });
});

describe("with no dropdown to take them from, tool-setup writes no Category and says why", () => {
  const starts = "The Categories tab got no rows: ";

  it.each([[[]], [["", "  "]]])("a Category column with no list, or only blank options (%j)", async (options) => {
    const w = await setUp(options);
    const result = await w.run();
    expect(result.problems).toEqual([
      `${starts}The Category column of the finance sheet's Template tab has no dropdown list.`,
    ]);
    expect(w.text()).toEqual([HEADER]);
  });

  it("no Template tab, and a Template without a Category column", async () => {
    const w = await setUp();
    w.finance.tab("Template").grid = [[cell("Date")]];
    expect((await w.run()).problems).toEqual([`${starts}The finance sheet's Template tab has no Category column.`]);
    w.finance.tabs = [];
    expect((await w.run({ dryRun: true })).problems).toEqual([`${starts}The finance sheet has no Template tab.`]);
    expect(w.text()).toEqual([HEADER]);
  });

  it("but a finance sheet that can't be read stops the run", async () => {
    const w = await setUp();
    const from: CategorySource = {
      ...w.source,
      openFinanceSheet: async () => {
        throw new Error("Sheets is down");
      },
    };
    await expect(w.run({ from })).rejects.toThrow("Sheets is down");
  });
});
