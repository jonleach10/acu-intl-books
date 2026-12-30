// tool-setup gives config.json's finance sheet its year's row in the Finance sheets tab (door 1), on the fakes. Each year's
// folder has its own config.json, so the set-up runs once from each. Synthetic data only.

import { describe, expect, it } from "vitest";
import { fakePorts } from "../src/sandbox/fakes/ports";
import { cell } from "../src/sandbox/fakes/sheets";
import type { SpreadsheetTarget } from "../src/shared/config";
import {
  FINANCE_SHEETS_HEADERS,
  FINANCE_SHEETS_TAB,
  OPENED_HEADERS,
  readFinanceSheets,
} from "../src/shared/finance-sheets/list";
import type { CliRun } from "../src/shared/run-lock/cli";
import { logRun, runLogged } from "../src/shared/write-path/cli";
import { buildToolSetupReport, toolSetupSummaryLine } from "../src/tools/tool-setup/report";
import { runToolSetup } from "../src/tools/tool-setup/run";
import { logRows } from "./helpers/log-rows";
import { TEST_PROGRAM } from "./helpers/program";

const HEADER = [...FINANCE_SHEETS_HEADERS];
const [OLD, NEW] = ["demo-finance-2026", "demo-finance-2027"];
const link = (id: string) => `https://docs.google.com/spreadsheets/d/${id}`;
const RUN = "20261115-100000-a1b2c3";
const LOCKED: CliRun = {
  lockLine: `taken (run ${RUN})`,
  shouldStop: () => false,
  runId: RUN,
  person: "The admin (admin@example.org)",
};

/** A tool spreadsheet set up without --from-config, a finance sheet for each of two years, and the set-up from either's folder. */
async function setUp() {
  const ports = fakePorts(TEST_PROGRAM);
  ports.drive.addPath(["2026 Demo Finances", "TEST"]);
  for (const title of ["Template", "Cash", "(9) September 2026", "(10) October 2026"])
    await ports.sheet(OLD).addTab(title);
  for (const title of ["Template", "Cash", "(1) January 2027"]) await ports.sheet(NEW).addTab(title);
  const options = {
    dryRun: false,
    production: false,
    folderName: "Finance tool",
    parentPath: ["2026 Demo Finances", "TEST"],
    fromConfig: null,
    knownId: null as string | null,
    driveRoot: TEST_PROGRAM,
  };
  const first = await runToolSetup({ drive: ports.drive, openSheets: async (sid) => ports.sheet(sid) }, options);
  const id = first.spreadsheet.id!;
  const tool: SpreadsheetTarget = { id, isProduction: false, label: "the test tool spreadsheet" };
  const run = async (finance: string | null, over: { dryRun?: boolean; shouldStop?: () => boolean } = {}) => {
    const { dryRun = false, shouldStop } = over;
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
            ...(finance === null
              ? {}
              : {
                  financeSheetFrom: {
                    spreadsheetId: finance,
                    // Its tab names are all it can read.
                    openFinanceSheet: async () => ({ listTabs: () => ports.sheet(finance).listTabs() }),
                  },
                }),
            ...(shouldStop ? { shouldStop } : {}),
            keys,
          },
          { ...options, dryRun, knownId: id },
        ),
      toolSetupSummaryLine,
    );
    return result;
  };
  const grid = () => ports.sheet(id).tab(FINANCE_SHEETS_TAB).grid;
  const text = () => grid().map((r) => HEADER.map((_, c) => r[c]?.text ?? ""));
  const logged = async () =>
    (await logRows(ports, (await ports.drive.parentOf(id))!)).filter((r) => r.Tab === FINANCE_SHEETS_TAB);
  return { ports, first, run, grid, text, logged };
}

describe("the Finance sheets tab", () => {
  it("is made with its three columns and no row, when nothing names a finance sheet", async () => {
    const w = await setUp();
    expect(w.first.tabsAdded).toContain(FINANCE_SHEETS_TAB);
    expect(w.text()).toEqual([HEADER]);
    expect([w.first.financeSheetAdded, w.first.problems]).toEqual([null, []]);
    expect((await w.run(null)).financeSheetAdded).toBeNull();
    expect(w.text()).toEqual([HEADER]);
  });

  it("gets config.json's finance sheet with its year, then the next folder's beside it, and nothing a third time", async () => {
    const w = await setUp();
    expect(await w.run(OLD)).toMatchObject({ financeSheetAdded: 2026, problems: [] });
    expect(w.text()).toEqual([HEADER, ["2026", link(OLD), ""]]);
    expect(await w.run(NEW)).toMatchObject({ financeSheetAdded: 2027, problems: [] });
    const both = [HEADER, ["2026", link(OLD), ""], ["2027", link(NEW), ""]];
    expect(w.text()).toEqual(both);
    for (const finance of [OLD, NEW])
      expect(await w.run(finance)).toMatchObject({ financeSheetAdded: null, problems: [] });
    expect(w.text()).toEqual(both);
    expect(readFinanceSheets(w.grid())).toEqual({
      ok: true,
      list: [
        { year: 2026, spreadsheetId: OLD, finishedOn: null },
        { year: 2027, spreadsheetId: NEW, finishedOn: null },
      ],
    });
    for (const finance of [OLD, NEW]) {
      const { writes, batches } = w.ports.sheet(finance);
      expect([writes, batches]).toEqual([[], []]);
    }
  });

  it("logs each row as one change with its reason", async () => {
    const w = await setUp();
    await w.run(OLD);
    await w.run(NEW);
    const rows = await w.logged();
    expect(rows.map((r) => [r.Column, r["New value"], r.Why])).toEqual([
      ["Year", "2026", "A year's finance sheet, from config.json"],
      ["Finance sheet", link(OLD), "A year's finance sheet, from config.json"],
      ["Year", "2027", "A year's finance sheet, from config.json"],
      ["Finance sheet", link(NEW), "A year's finance sheet, from config.json"],
    ]);
    expect(new Set(rows.slice(0, 2).map((r) => r.Change)).size).toBe(1);
  });

  it("takes the next year when the only one listed is finished, in columns someone moved", async () => {
    const w = await setUp();
    w.grid().splice(
      0,
      w.grid().length,
      ["Finished on", "Notes", "Finance sheet", "Year"].map((t) => cell(t)),
      [cell("31.01.2027"), cell("closed by hand"), cell(OLD), cell("2026")],
    );
    expect(await w.run(NEW)).toMatchObject({ financeSheetAdded: 2027, problems: [] });
    expect(w.grid()[2]!.map((c) => c?.text ?? "")).toEqual(["", "", link(NEW), "2027"]);
  });

  it("gets the same row, and nothing else, once the tab has the app's three columns too", async () => {
    const [plain, wide] = [await setUp(), await setUp()];
    const opened = ["(3) March 2025", "12.01.2026", "Demo Admin"];
    const finished = ["2025", "demo-finance-2025", "20.02.2026"];
    plain.grid().push(finished.map((t) => cell(t)));
    wide.grid()[0]!.push(...OPENED_HEADERS.map((t) => cell(t)));
    wide.grid().push([...finished, ...opened].map((t) => cell(t)));

    const [without, beside] = [await plain.run(OLD), await wide.run(OLD)];
    expect(beside).toEqual(without);
    expect(beside).toMatchObject({ financeSheetAdded: 2026, problems: [] });
    expect(wide.text()).toEqual(plain.text());
    const beyond = wide.grid().map((r) => r.slice(3).map((c) => c?.text ?? ""));
    expect(beyond.slice(0, 2)).toEqual([[...OPENED_HEADERS], opened]);
    expect((beyond[2] ?? []).every((t) => t === "")).toBe(true);
  });

  it("goes under everything on the tab, a note in another column too", async () => {
    const w = await setUp();
    w.grid().push(
      [],
      ["", "", "", "", "Ask support before a change here"].map((t) => cell(t)),
    );
    await w.run(OLD);
    expect(w.text()).toEqual([HEADER, ["", "", ""], ["", "", ""], ["2026", link(OLD), ""]]);
    expect(w.grid()[2]![4]!.text).toBe("Ask support before a change here");
  });

  it("a dry run writes nothing and counts the same, and a run told to stop adds none and says so", async () => {
    const w = await setUp();
    const dry = await w.run(OLD, { dryRun: true });
    expect([dry.financeSheetAdded, w.text()]).toEqual([2026, [HEADER]]);
    const report = buildToolSetupReport(dry, { today: "2026-11-15", label: "test copy" }).toString();
    expect(report).toContain("| Finance sheets rows added | 1 |");
    expect(report).toContain("Would add: 2026, with config.json's finance sheet.");
    expect(toolSetupSummaryLine(dry)).toContain("1 Finance sheets row(s)");

    expect((await w.run(OLD, { shouldStop: () => true })).financeSheetAdded).toBeNull();
    expect(w.text()).toEqual([HEADER]);
  });
});

describe("a finance sheet that gets no row", () => {
  /** Runs it, and checks that the tab stays as it was and that no sentence holds an ID. */
  async function refused(w: Awaited<ReturnType<typeof setUp>>, finance: string, ...problems: string[]) {
    const before = structuredClone(w.grid());
    const result = await w.run(finance);
    expect(result).toMatchObject({ financeSheetAdded: null, problems });
    expect(w.grid()).toEqual(before);
    expect(result.problems.join(" ")).not.toContain("demo-finance");
  }

  it("has no month tab, or tabs of two years", async () => {
    const w = await setUp();
    await w.ports.sheet("demo-finance-none").addTab("Template");
    await refused(
      w,
      "demo-finance-none",
      "The Finance sheets tab got no row: config.json's finance sheet has no month tab, so its year isn't known.",
    );
    await w.ports.sheet(OLD).addTab("(1) January 2027");
    await refused(
      w,
      OLD,
      "The Finance sheets tab got no row: config.json's finance sheet has month tabs from 2026 and 2027, and each year needs a sheet of its own.",
    );
  });

  it("is of a year that is there with another sheet, or is there under another year", async () => {
    const w = await setUp();
    await w.run(OLD);
    await w.ports.sheet("demo-finance-copy").addTab("(3) March 2026");
    await refused(
      w,
      "demo-finance-copy",
      "The Finance sheets tab got no row: 2026 is there with another finance sheet than config.json's.",
    );
    w.grid()[1]![0] = cell("2025");
    await refused(
      w,
      OLD,
      "The Finance sheets tab got no row: config.json's finance sheet is there under 2025, but its month tabs are from 2026.",
    );
  });

  it("is refused while the tab has something to fix, which it names", async () => {
    const w = await setUp();
    w.grid().push(["", link(NEW), ""].map((t) => cell(t)));
    await refused(w, OLD, "Finance sheets: Row 2, Year: Fill it in.");
    w.grid()[0]![0] = cell("Jahr");
    await refused(w, OLD, "The Finance sheets tab's header has no Year. Add it by hand: the app can't read the tab.");
  });
});
