// The CLI's side of the write path (#52b §2.1): `logRun` decides whether a run is logged, and every entry point
// goes through it, so each does the same. A dry run, a run with no tool spreadsheet and a run that took no lock
// aren't logged, and say why. A logged run writes `run started` and `run finished` even when nothing changes
// (Q15 (b)), and none when its body throws. On the fakes; synthetic data.

import { describe, expect, it } from "vitest";
import { parseConfig, type SpreadsheetTarget, toolSpreadsheetFor } from "../src/shared/config";
import { LOG_COLUMNS, LOG_TAB } from "../src/shared/log/format";
import { type Program, programFromConfig } from "../src/shared/program";
import type { CliRun } from "../src/shared/run-lock/cli";
import { VERSION } from "../src/shared/version";
import { MarkdownReport } from "../src/shared/report";
import { NO_KEYS } from "../src/shared/write-path/changes";
import { addLogSection, logLines, logRun, runLogged } from "../src/shared/write-path/cli";
import { fakePorts, type FakePorts } from "../src/sandbox/fakes/ports";
import { cell } from "../src/sandbox/fakes/sheets";

const PROGRAM: Program = programFromConfig(
  parseConfig({
    spreadsheetId: "demo-finance-sheet",
    testSpreadsheetId: "demo-test-copy",
    sharedDriveName: "Demo drive",
    testDriveFolder: "Demo test",
    yearFolderTemplate: "{year} Demo Finances",
    monthFolderTemplate: "({n}) {month} {year} Receipts",
    vendorName: "Amazon",
    reportsDir: "/demo/reports",
  }),
);

const FINANCE: SpreadsheetTarget = { id: "demo-test-copy", isProduction: false, label: "the test copy" };
const OCTOBER = "(10) October 2026";
const RUN = "20261114-152005-a1b2c3";
const PERSON = "The admin (admin@example.org)";

const locked: CliRun = { lockLine: `taken (run ${RUN})`, shouldStop: () => false, runId: RUN, person: PERSON };
const dryRun: CliRun = {
  lockLine: "not taken (dry run or read-only)",
  shouldStop: () => false,
  runId: null,
  person: null,
};
const noLockTab: CliRun = {
  lockLine: "not taken (no Run lock tab yet)",
  shouldStop: () => false,
  runId: null,
  person: null,
};

async function setUp(year = 2026) {
  const fakes = fakePorts(PROGRAM, { now: new Date(`${year}-11-14T14:20:05.000Z`), person: PERSON });
  const toolFolder = fakes.drive.addPath([`${year} Demo Finances`, "Demo tool (test copy)"]);
  const toolId = await fakes.drive.createSpreadsheet(toolFolder, "Demo tool (test copy) – settings and state");
  await fakes.sheet(FINANCE.id).addMonth(OCTOBER, [[cell("01.10.2026"), cell("Demo Bank"), cell("€4.40"), cell("")]]);
  const tool: SpreadsheetTarget = { id: toolId, isProduction: false, label: "the test tool spreadsheet" };
  return { fakes, toolFolder, tool };
}

async function logRows(fakes: FakePorts, toolFolder: string, year = 2026): Promise<Record<string, string>[]> {
  const id = await fakes.drive.findSpreadsheet(toolFolder, `Log ${year}`);
  if (id === null) return [];
  const grid = await fakes.sheet(id).readCells(LOG_TAB);
  return grid.slice(1).map((r) => Object.fromEntries(LOG_COLUMNS.map((c, i) => [c, r[i]?.text ?? ""])));
}

const ctx = (tool: SpreadsheetTarget | null, dryRunFlag = false) => ({
  via: "CLI receipts-inbox mark-no-receipt",
  why: "Mark rows that need no receipt",
  dryRun: dryRunFlag,
  toolSpreadsheet: tool,
  version: "0.1.0",
  offsetMinutes: () => 60,
});

describe("logRun: when a run isn't logged", () => {
  it("a dry run isn't logged, and its report says so", async () => {
    const { fakes, toolFolder, tool } = await setUp();
    const r = logRun(fakes, dryRun, ctx(tool, true));
    expect(r.logged).toBeNull();
    expect(r.ports).toBe(fakes);
    expect(r.notLogged).toBe("Dry run: nothing logged");
    expect(await logRows(fakes, toolFolder)).toEqual([]);
  });

  it("a run with no tool spreadsheet in config.json isn't logged, and says so", async () => {
    const { fakes } = await setUp();
    const r = logRun(fakes, { ...locked, runId: null, person: null }, ctx(null));
    expect(r.logged).toBeNull();
    expect(r.notLogged).toBe("Not logged: config.json names no tool spreadsheet for this target");
  });

  it("a live run that took no run lock isn't logged, and says so", async () => {
    const { fakes, tool } = await setUp();
    const r = logRun(fakes, noLockTab, ctx(tool));
    expect(r.logged).toBeNull();
    expect(r.notLogged).toBe("Not logged: this run took no run lock");
  });
});

describe("logRun: a logged run", () => {
  it("logs with the lock's run ID, the person and Via, and its writes go through the path", async () => {
    const { fakes, toolFolder, tool } = await setUp();
    const r = logRun(fakes, locked, ctx(tool));
    expect(r.notLogged).toBeNull();
    expect(r.logged).not.toBeNull();
    expect(r.ports).toBe(r.logged);

    await r.logged!.start();
    const sheet = await r.ports.openSheets(FINANCE);
    const tab = (await sheet.listTabs()).find((t) => t.title === OCTOBER)!;
    await sheet.writeCells(tab.sheetId, [{ row: 1, col: 3, value: { kind: "text", text: "Bank Fees" } }]);
    await r.logged!.finish("1 row marked");

    const rows = await logRows(fakes, toolFolder);
    expect(rows.map((x) => x.Kind)).toEqual(["log made", "run started", "cell", "run finished"]);
    for (const row of rows.slice(1)) {
      expect(row).toMatchObject({ Run: RUN, Person: PERSON, Via: "CLI receipts-inbox mark-no-receipt" });
    }
    expect(rows[1]!.Why).toBe("Mark rows that need no receipt");
    expect(rows[3]!.Why).toBe("1 row marked");
  });

  it("writes run started and run finished even when the run changes nothing (Q15 (b))", async () => {
    const { fakes, toolFolder, tool } = await setUp();
    const r = logRun(fakes, locked, ctx(tool));
    await r.logged!.start();
    await r.logged!.finish("Nothing to mark");
    expect((await logRows(fakes, toolFolder)).map((x) => x.Kind)).toEqual(["log made", "run started", "run finished"]);
    expect(r.logged!.rowsLogged()).toBe(2);
  });

  it("logsMade is 1 for the year's first run and 0 once its log exists", async () => {
    const { fakes, tool } = await setUp();
    const first = logRun(fakes, locked, ctx(tool));
    expect(first.logged!.logsMade()).toBe(0);
    await first.logged!.start();
    await first.logged!.finish("done");
    expect(first.logged!.logsMade()).toBe(1);

    const second = logRun(fakes, { ...locked, runId: "20261114-160000-d4e5f6" }, ctx(tool));
    await second.logged!.start();
    await second.logged!.finish("done");
    expect(second.logged!.logsMade()).toBe(0);
  });
});

describe("runLogged: an entry point's run on the path", () => {
  const markOctober = async (ports: FakePorts | Awaited<ReturnType<typeof logRun>>["ports"], col: number) => {
    const sheet = await ports.openSheets(FINANCE);
    const tab = (await sheet.listTabs()).find((t) => t.title === OCTOBER)!;
    await sheet.writeCells(tab.sheetId, [{ row: 1, col, value: { kind: "text", text: "N/A" } }]);
    return 1;
  };

  it("writes run started before the body and run finished with the body's words after it", async () => {
    const { fakes, toolFolder, tool } = await setUp();
    const logging = logRun(fakes, locked, ctx(tool));
    let kindsAtBody: string[] = [];
    const { result, log } = await runLogged(
      logging,
      async (ports, keys) => {
        kindsAtBody = (await logRows(fakes, toolFolder)).map((x) => x.Kind ?? "");
        expect(keys).toBe(logging.logged);
        return markOctober(ports, 3);
      },
      (marked) => `Marked ${marked} row`,
    );
    expect(result).toBe(1);
    expect(kindsAtBody).toEqual(["log made", "run started"]);
    const rows = await logRows(fakes, toolFolder);
    expect(rows.map((x) => x.Kind)).toEqual(["log made", "run started", "cell", "run finished"]);
    expect(rows[3]!.Why).toBe("Marked 1 row");
    expect(log).toEqual({
      summaryRows: [
        ["Log rows", 3],
        ["Refused (filled cell)", 0],
      ],
      refused: [],
      notes: [],
    });
  });

  it("counts a refused filled cell and lists it", async () => {
    const { fakes, tool } = await setUp();
    const { log } = await runLogged(
      logRun(fakes, locked, ctx(tool)),
      (ports) => markOctober(ports, 1),
      () => "done",
    );
    expect(log.summaryRows).toEqual([
      ["Log rows", 2],
      ["Refused (filled cell)", 1],
    ]);
    expect(log.refused).toEqual([{ where: "Finance sheet", tab: OCTOBER, row: 2, column: "Vendor", reason: "filled" }]);
  });

  it("a run that isn't logged gets the plain ports and no keys, no Summary rows, and says why", async () => {
    const { fakes, toolFolder, tool } = await setUp();
    const { log } = await runLogged(
      logRun(fakes, dryRun, ctx(tool, true)),
      async (ports, keys) => {
        expect(ports).toBe(fakes);
        expect(keys).toBe(NO_KEYS);
        return 0;
      },
      () => "nothing",
    );
    expect(log).toEqual({ summaryRows: [], refused: [], notes: ["Dry run: nothing logged"] });
    expect(await logRows(fakes, toolFolder)).toEqual([]);
  });

  it("a run that stopped, which its words say by being null, gets no run finished row and a note", async () => {
    const { fakes, toolFolder, tool } = await setUp();
    const { log } = await runLogged(
      logRun(fakes, locked, ctx(tool)),
      async () => ({ fatal: "The file has no rows." }),
      (r) => (r.fatal ? null : "done"),
    );
    expect((await logRows(fakes, toolFolder)).map((x) => x.Kind)).toEqual(["log made", "run started"]);
    expect(log.notes).toEqual(["The run stopped before it finished, so the log has no run finished row for it"]);
    expect(log.summaryRows).toEqual([
      ["Log rows", 1],
      ["Refused (filled cell)", 0],
    ]);
  });

  it("a body that throws leaves no run finished row", async () => {
    const { fakes, toolFolder, tool } = await setUp();
    await expect(
      runLogged(
        logRun(fakes, locked, ctx(tool)),
        async () => {
          throw new Error("stopped part-way");
        },
        () => "done",
      ),
    ).rejects.toThrow("stopped part-way");
    expect((await logRows(fakes, toolFolder)).map((x) => x.Kind)).toEqual(["log made", "run started"]);
  });

  it("a run finished row that can't be logged is a note, not a failure: the run's writes are made", async () => {
    const { fakes, tool } = await setUp();
    const logging = logRun(fakes, locked, ctx(tool));
    const broken = {
      ...logging,
      logged: {
        ...logging.logged!,
        finish: async () => {
          throw new Error("Quota exceeded");
        },
      },
    };
    const { result, log } = await runLogged(
      broken,
      async () => 7,
      () => "done",
    );
    expect(result).toBe(7);
    expect(log.notes).toEqual(["The run finished, but its run finished row couldn't be logged: Quota exceeded"]);
  });
});

describe("logLines", () => {
  it("gives the counts, the notes and each refused cell as console lines", () => {
    expect(
      logLines({
        summaryRows: [
          ["Log rows", 2],
          ["Refused (filled cell)", 1],
        ],
        refused: [{ where: "Finance sheet", tab: OCTOBER, row: 2, column: "Vendor", reason: "filled" }],
        notes: ["a note"],
      }),
    ).toEqual([
      "Log rows: 2",
      "Refused (filled cell): 1",
      "a note",
      `Refused: Finance sheet ${OCTOBER} row 2 Vendor, already filled`,
    ]);
  });
});

describe("addLogSection", () => {
  it("lists refused cells with their reason", () => {
    const report = addLogSection(new MarkdownReport(), {
      summaryRows: [
        ["Log rows", 2],
        ["Refused (filled cell)", 1],
      ],
      refused: [{ where: "Finance sheet", tab: OCTOBER, row: 2, column: "Vendor", reason: "filled" }],
      notes: [],
    }).toString();
    expect(report).toContain("## Refused (filled cell)");
    expect(report).toContain(`| Finance sheet | ${OCTOBER} | 2 | Vendor | already filled |`);
  });

  it("gives the not-logged line, and no table when nothing was refused", () => {
    const report = addLogSection(new MarkdownReport(), {
      summaryRows: [],
      refused: [],
      notes: ["Dry run: nothing logged"],
    }).toString();
    expect(report).toContain("## Log");
    expect(report).toContain("Dry run: nothing logged");
    expect(report).not.toContain("Refused");
  });
});

describe("toolSpreadsheetFor", () => {
  const config = (extra: Record<string, unknown>) =>
    parseConfig({
      spreadsheetId: "demo-finance-sheet",
      testSpreadsheetId: "demo-test-copy",
      sharedDriveName: "Demo drive",
      testDriveFolder: "Demo test",
      yearFolderTemplate: "{year} Demo Finances",
      monthFolderTemplate: "({n}) {month} {year} Receipts",
      vendorName: "Amazon",
      reportsDir: "/demo/reports",
      ...extra,
    });

  it("is null when config.json names no tool spreadsheet for the target", () => {
    expect(toolSpreadsheetFor(config({}), { production: false })).toBeNull();
    expect(toolSpreadsheetFor(config({ testToolSpreadsheetId: "demo-test-tool" }), { production: true })).toBeNull();
  });

  it("is the target's tool spreadsheet otherwise", () => {
    const both = config({ toolSpreadsheetId: "demo-tool", testToolSpreadsheetId: "demo-test-tool" });
    expect(toolSpreadsheetFor(both, { production: false })?.id).toBe("demo-test-tool");
    expect(toolSpreadsheetFor(both, { production: true })?.id).toBe("demo-tool");
  });
});

describe("VERSION", () => {
  it("is package.json's version", () => {
    expect(VERSION).toMatch(/^\d+\.\d+\.\d+/);
  });
});
