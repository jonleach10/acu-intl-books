// The one write path, run (#52 §5): a run's ports wrapped by `withLog` log every change to the finance sheet and
// the tool spreadsheet in the year's log before writing it, refuse filled cells, and write `run started` and
// `run finished` for every run that holds the lock (Q15 (b), R1). On the fakes; synthetic data.

import { describe, expect, it } from "vitest";
import { LOG_COLUMNS, LOG_TAB } from "../src/shared/log/format";
import { parseConfig, type SpreadsheetTarget } from "../src/shared/config";
import { type Program, programFromConfig } from "../src/shared/program";
import { NoLogYetError, withLog, type LogRunContext } from "../src/shared/write-path/run";
import { cell, headerRow } from "../src/sandbox/fakes/sheets";
import { fakePorts, type FakePorts } from "../src/sandbox/fakes/ports";
import { EMPTY_CELL, type CellInfo } from "../src/shared/sheet-cells";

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

/** A month row: date, vendor, amount, Category, Details, Receipt. */
function line(date: string, vendor: string, amount: string, category = "", receipt = ""): CellInfo[] {
  return [cell(date), cell(vendor), cell(amount), cell(category), cell(""), cell(receipt)];
}

async function setUp(over: Partial<LogRunContext> = {}, now = "2026-11-14T14:20:05.000Z") {
  const fakes = fakePorts(PROGRAM, { now: new Date(now), person: "The admin (admin@example.org)" });
  const toolFolder = fakes.drive.addPath(["2026 Demo Finances", "Demo tool (test copy)"]);
  const toolId = await fakes.drive.createSpreadsheet(toolFolder, "Demo tool (test copy) – settings and state");
  await fakes
    .sheet(FINANCE.id)
    .addMonth(OCTOBER, [
      line("01.10.2026", "Demo Bank", "€4.40", "Bank Fees"),
      line("02.10.2026", "Demo Shop", "€12.50"),
    ]);
  const context: LogRunContext = {
    run: RUN,
    person: "The admin (admin@example.org)",
    via: "CLI receipts-inbox mark-no-receipt",
    version: "0.1.0",
    why: "receipts-inbox mark-no-receipt",
    holdsLock: true,
    toolSpreadsheet: { id: toolId, isProduction: false, label: "the test copy's tool spreadsheet" },
    // Central European winter time, whatever zone the test runs in.
    offsetMinutes: () => 60,
    ...over,
  };
  const logged = withLog(fakes, context);
  return { fakes, logged, toolFolder, toolId };
}

/** The year's log rows, keyed by column, under the header. */
async function logRows(fakes: FakePorts, toolFolder: string, year = 2026): Promise<Record<string, string>[]> {
  const id = await fakes.drive.findSpreadsheet(toolFolder, `Log ${year}`);
  if (id === null) return [];
  const grid = await fakes.sheet(id).readCells(LOG_TAB);
  return grid.slice(1).map((r) => Object.fromEntries(LOG_COLUMNS.map((c, i) => [c, r[i]?.text ?? ""])));
}

const receipt = (row: number, text: string) => ({ row, col: 5, value: { kind: "text" as const, text } });

describe("a logged write to the finance sheet", () => {
  it("logs each cell, with the run, the person and the row in plain words, then writes it", async () => {
    const { fakes, logged, toolFolder } = await setUp();
    const sheet = await logged.openSheets(FINANCE);
    const tab = (await sheet.listTabs()).find((t) => t.title === OCTOBER)!;

    await sheet.writeCells(tab.sheetId, [receipt(1, "N/A")]);

    const rows = await logRows(fakes, toolFolder);
    expect(rows.map((r) => r.Kind)).toEqual(["log made", "cell"]);
    expect(rows[1]).toMatchObject({
      Time: "2026-11-14T15:20:05+01:00",
      Run: RUN,
      Person: "The admin (admin@example.org)",
      Why: "receipts-inbox mark-no-receipt",
      Tab: OCTOBER,
      Row: "2",
      Column: "Receipt",
      "Old value": "",
      "New value": "N/A",
      Change: `${RUN}-1`,
      Where: "Finance sheet",
      Via: "CLI receipts-inbox mark-no-receipt",
      "Row is": "01.10.2026 · Demo Bank · €4.40",
      "Old (exact)": "empty",
      "New (exact)": "text:N/A",
      Version: "0.1.0",
    });
    expect(fakes.sheet(FINANCE.id).tab(OCTOBER).grid[1]![5]!.text).toBe("N/A");
  });

  it("appends the log rows before the finance write (Q1)", async () => {
    const { fakes, logged, toolFolder } = await setUp();
    const sheet = await logged.openSheets(FINANCE);
    const tab = (await sheet.listTabs()).find((t) => t.title === OCTOBER)!;

    await sheet.writeCells(tab.sheetId, [receipt(1, "N/A")]);

    const logId = (await fakes.drive.findSpreadsheet(toolFolder, "Log 2026"))!;
    expect(fakes.spreadsheets.journal.map((j) => j.id)).toEqual([logId, logId, FINANCE.id]);
  });

  it("writes nothing when the log can't be appended to, and says why", async () => {
    const { fakes, logged, toolFolder } = await setUp();
    // The year's log is there, and refuses appends.
    await logged.change("Make the log", async () => {
      const sheet = await logged.openSheets(FINANCE);
      const tab = (await sheet.listTabs()).find((t) => t.title === OCTOBER)!;
      await sheet.writeCells(tab.sheetId, [receipt(1, "N/A")]);
    });
    const logId = (await fakes.drive.findSpreadsheet(toolFolder, "Log 2026"))!;
    fakes.sheet(logId).throwOnBatch = new Error("Sheets is down");
    const sheet = await logged.openSheets(FINANCE);
    const tab = (await sheet.listTabs()).find((t) => t.title === OCTOBER)!;

    await expect(sheet.writeCells(tab.sheetId, [receipt(2, "N/A")])).rejects.toThrow("Sheets is down");

    expect(fakes.sheet(FINANCE.id).tab(OCTOBER).grid[2]![5]!.text).toBe("");
  });

  it("refuses a filled cell, writes the rest, and lists the refusal for the report", async () => {
    const { fakes, logged, toolFolder } = await setUp();
    const sheet = await logged.openSheets(FINANCE);
    const tab = (await sheet.listTabs()).find((t) => t.title === OCTOBER)!;

    await sheet.writeCells(tab.sheetId, [
      { row: 1, col: 3, value: { kind: "text", text: "Office" } },
      receipt(2, "N/A"),
    ]);

    expect(fakes.sheet(FINANCE.id).tab(OCTOBER).grid[1]![3]!.text).toBe("Bank Fees");
    expect(fakes.sheet(FINANCE.id).tab(OCTOBER).grid[2]![5]!.text).toBe("N/A");
    expect(logged.refused()).toEqual([
      expect.objectContaining({ tab: OCTOBER, row: 2, column: "Category", reason: "filled" }),
    ]);
    expect((await logRows(fakes, toolFolder)).filter((r) => r.Kind === "cell").map((r) => r.Column)).toEqual([
      "Receipt",
    ]);
  });

  it("adds a row when what landed differs from what it logged, as a chip that fell back to a link", async () => {
    const { fakes, logged, toolFolder } = await setUp();
    const finance = fakes.sheet(FINANCE.id);
    finance.onRead = (title, count, grid) => {
      // The re-read after the write: Sheets shows a link where the chip was asked for.
      if (title === OCTOBER && count === 2)
        grid[2]![5] = { ...EMPTY_CELL, text: "Receipt", links: ["https://example.org/r/1"] };
    };
    const sheet = await logged.openSheets(FINANCE);
    const tab = (await sheet.listTabs()).find((t) => t.title === OCTOBER)!;

    await sheet.writeCells(tab.sheetId, [
      { row: 2, col: 5, value: { kind: "fileChip", uri: "https://drive.google.com/file/d/demo-file-1/view" } },
    ]);

    const cells = (await logRows(fakes, toolFolder)).filter((r) => r.Kind === "cell");
    expect(cells.map((r) => [r["New (exact)"], r.Change])).toEqual([
      ["chip:demo-file-1", `${RUN}-1`],
      ["link:https://example.org/r/1 Receipt", `${RUN}-1`],
    ]);
    expect(cells[1]!.Why).toBe("What landed differs from what was written");
  });

  it("logs rows a batch appends, one row per cell, and a tab it adds", async () => {
    const { fakes, logged, toolFolder } = await setUp();
    const sheet = await logged.openSheets(FINANCE);
    const tab = (await sheet.listTabs()).find((t) => t.title === OCTOBER)!;

    await sheet.batchUpdate([
      {
        appendCells: {
          sheetId: tab.sheetId,
          fields: "userEnteredValue",
          rows: [
            {
              values: [
                { userEnteredValue: { stringValue: "03.10.2026" } },
                { userEnteredValue: { stringValue: "Demo Cafe" } },
                { userEnteredValue: { numberValue: 4.2 } },
              ],
            },
          ],
        },
      },
      { addSheet: { properties: { title: "(11) November 2026" } } },
    ]);

    const rows = (await logRows(fakes, toolFolder)).filter((r) => r.Kind !== "log made");
    expect(rows.map((r) => [r.Kind, r.Tab, r.Row, r.Column, r["New (exact)"]])).toEqual([
      ["row added", OCTOBER, "4", "Date", "text:03.10.2026"],
      ["row added", OCTOBER, "4", "Vendor", "text:Demo Cafe"],
      ["row added", OCTOBER, "4", "Amount", "number:4.2"],
      ["tab added", "(11) November 2026", "", "", ""],
    ]);
    expect(fakes.sheet(FINANCE.id).titles()).toContain("(11) November 2026");
  });

  // As import-bank-statement's sheetCells sends a row: Date a date serial and Amount a number, each with its format.
  it("logs an appended date and amount as the sheet shows them, and the row in plain words", async () => {
    const { fakes, logged, toolFolder } = await setUp();
    const sheet = await logged.openSheets(FINANCE);
    const tab = (await sheet.listTabs()).find((t) => t.title === OCTOBER)!;

    await sheet.batchUpdate([
      {
        appendCells: {
          sheetId: tab.sheetId,
          fields: "userEnteredValue,userEnteredFormat.numberFormat",
          rows: [
            {
              values: [
                {
                  userEnteredValue: { numberValue: 46298 },
                  userEnteredFormat: { numberFormat: { type: "DATE", pattern: "dd.mm.yyyy" } },
                },
                { userEnteredValue: { stringValue: "Demo Cafe" } },
                {
                  userEnteredValue: { numberValue: 4.2 },
                  userEnteredFormat: { numberFormat: { type: "CURRENCY", pattern: '"€"#,##0.00' } },
                },
              ],
            },
          ],
        },
      },
    ]);

    const landed = fakes.sheet(FINANCE.id).tab(OCTOBER).grid[3]!;
    const rowIs = `${landed[0]!.text} · Demo Cafe · ${landed[2]!.text}`;
    expect(rowIs).toBe("03.10.2026 · Demo Cafe · €4.20");
    const rows = (await logRows(fakes, toolFolder)).filter((r) => r.Kind === "row added");
    expect(rows.map((r) => [r.Column, r["New value"], r["New (exact)"], r["Row is"]])).toEqual([
      ["Date", "03.10.2026", "number:46298", rowIs],
      ["Vendor", "Demo Cafe", "text:Demo Cafe", rowIs],
      ["Amount", "€4.20", "number:4.2", rowIs],
    ]);
  });

  it("refuses a batch request the path doesn't take yet, before writing or logging anything", async () => {
    const { fakes, logged, toolFolder } = await setUp();
    const sheet = await logged.openSheets(FINANCE);
    const tab = (await sheet.listTabs()).find((t) => t.title === OCTOBER)!;

    await expect(
      sheet.batchUpdate([
        { deleteDimension: { range: { sheetId: tab.sheetId, dimension: "ROWS", startIndex: 1, endIndex: 2 } } },
      ]),
    ).rejects.toThrow("The write path doesn't take deleteDimension");

    expect(await logRows(fakes, toolFolder)).toEqual([]);
    expect(fakes.sheet(FINANCE.id).batches).toEqual([]);
  });

  it("logs a tab added with addTab", async () => {
    const { fakes, logged, toolFolder } = await setUp();
    const sheet = await logged.openSheets(FINANCE);

    await sheet.addTab("Reimbursements");

    expect((await logRows(fakes, toolFolder)).filter((r) => r.Kind === "tab added").map((r) => r.Tab)).toEqual([
      "Reimbursements",
    ]);
  });

  it("logs nothing for reads", async () => {
    const { fakes, logged, toolFolder } = await setUp();
    const sheet = await logged.openSheets(FINANCE);

    await sheet.readCells(OCTOBER);
    await sheet.listTabs();

    expect(await logRows(fakes, toolFolder)).toEqual([]);
    expect(fakes.spreadsheets.journal).toEqual([]);
  });
});

describe("changes", () => {
  it("are numbered in order within the run, one per write unless grouped (R6)", async () => {
    const { fakes, logged, toolFolder } = await setUp();
    const sheet = await logged.openSheets(FINANCE);
    const tab = (await sheet.listTabs()).find((t) => t.title === OCTOBER)!;

    await sheet.writeCells(tab.sheetId, [receipt(1, "N/A")]);
    await logged.change("Filed: exact amount, one open row", async () => {
      await sheet.writeCells(tab.sheetId, [{ row: 2, col: 4, value: { kind: "text", text: "Order 1" } }]);
      await sheet.writeCells(tab.sheetId, [receipt(2, "Demo Shop_€12.50_02.10.2026.pdf")]);
    });

    const cells = (await logRows(fakes, toolFolder)).filter((r) => r.Kind === "cell");
    expect(cells.map((r) => [r.Change, r.Why])).toEqual([
      [`${RUN}-1`, "receipts-inbox mark-no-receipt"],
      [`${RUN}-2`, "Filed: exact amount, one open row"],
      [`${RUN}-2`, "Filed: exact amount, one open row"],
    ]);
  });
});

describe("where a change is logged", () => {
  it("names the tool spreadsheet when a run writes there", async () => {
    const { fakes, logged, toolFolder, toolId } = await setUp();
    await fakes.sheet(toolId).addTab("Settings", [headerRow(["Setting", "Value"]), [cell("Signer"), cell("")]]);
    const tool = await logged.openSheets({ id: toolId, isProduction: false, label: "tool" });
    const settings = (await tool.listTabs()).find((t) => t.title === "Settings")!;

    await tool.writeCells(settings.sheetId, [{ row: 1, col: 1, value: { kind: "text", text: "The admin" } }]);

    expect((await logRows(fakes, toolFolder)).find((r) => r.Kind === "cell")).toMatchObject({
      Where: "Tool spreadsheet",
      Tab: "Settings",
      Column: "Value",
    });
  });

  it("goes in the log of the year the change happened, made once, with its making as its first row (Q2)", async () => {
    const { fakes, logged, toolFolder } = await setUp({}, "2026-12-31T22:59:00.000Z");
    const sheet = await logged.openSheets(FINANCE);
    const tab = (await sheet.listTabs()).find((t) => t.title === OCTOBER)!;

    await sheet.writeCells(tab.sheetId, [receipt(1, "N/A")]);
    await fakes.clock.advance(2 * 60_000);
    await sheet.writeCells(tab.sheetId, [receipt(2, "N/A")]);
    await sheet.writeCells(tab.sheetId, [{ row: 2, col: 4, value: { kind: "text", text: "Note" } }]);

    expect((await logRows(fakes, toolFolder, 2026)).map((r) => r.Kind)).toEqual(["log made", "cell"]);
    const next = await logRows(fakes, toolFolder, 2027);
    expect(next.map((r) => r.Kind)).toEqual(["log made", "cell", "cell"]);
    expect(next[0]).toMatchObject({ Where: "Drive", Run: RUN, Time: "2027-01-01T00:01:00+01:00" });
    expect(next[0]!.What).toMatch(/^Log 2027 \(sheet\d+\)$/);
  });
});

describe("a writer that never makes a year's log", () => {
  const files = (fakes: FakePorts): string[] => fakes.drive.files.map((f) => f.name);

  it("writes nothing while the year has none, or one half made, and leaves that as it is", async () => {
    const { fakes, logged, toolFolder } = await setUp({ holdsLock: false, makesLog: false });
    const drive = await logged.openDrive();
    const before = files(fakes);
    await expect(drive.createFolder(toolFolder, "Demo folder")).rejects.toThrow(NoLogYetError);
    expect(files(fakes)).toEqual(before);

    const half = await fakes.drive.createSpreadsheet(toolFolder, "Log 2026");
    await expect(drive.createFolder(toolFolder, "Demo folder")).rejects.toThrow(NoLogYetError);
    expect(fakes.sheet(half).titles()).toEqual(["Sheet1"]);
    expect(await fakes.drive.findFolder(toolFolder, "Demo folder")).toBeNull();
  });

  it("logs in one that is there, found again after a refusal", async () => {
    const { fakes, logged, toolFolder, toolId } = await setUp({ holdsLock: false, makesLog: false });
    const drive = await logged.openDrive();
    await expect(drive.createFolder(toolFolder, "Demo folder")).rejects.toThrow(NoLogYetError);
    await withLog(fakes, demoRun(toolId)).start();

    await drive.createFolder(toolFolder, "Demo folder");

    expect((await logRows(fakes, toolFolder)).map((r) => r.Kind)).toEqual(["log made", "run started", "folder made"]);
  });

  const demoRun = (id: string): LogRunContext => ({
    run: "20261114-160000-d4e5f6",
    person: "Support S (support@example.org)",
    via: "CLI fill-categories",
    version: "0.1.0",
    why: "Fill categories",
    holdsLock: true,
    toolSpreadsheet: { id, isProduction: false, label: "the test copy's tool spreadsheet" },
    offsetMinutes: () => 60,
  });
});

describe("the Drive the log is on", () => {
  it("is opened once for a whole run, but a failed opening isn't kept: the next row tries again", async () => {
    const { fakes, toolFolder, toolId } = await setUp();
    let opened = 0;
    const ports = {
      ...fakes,
      openDrive: async () => {
        if (++opened === 1) throw new Error("Drive is down");
        return fakes.drive;
      },
    };
    const logged = withLog(ports, {
      run: RUN,
      person: "The admin (admin@example.org)",
      via: "app",
      version: "0.1.0",
      why: "Mark rows that need no receipt",
      holdsLock: true,
      toolSpreadsheet: { id: toolId, isProduction: false, label: "the tool spreadsheet" },
    });
    await expect(logged.start()).rejects.toThrow("Drive is down");
    await logged.start();
    await logged.finish("Marked 0 rows");
    expect(opened).toBe(2);
    expect((await logRows(fakes, toolFolder)).map((r) => r.Kind)).toEqual(["log made", "run started", "run finished"]);
  });
});

describe("run rows (Q15 (b), R1)", () => {
  it("are written for a run that holds the lock, even when it changes nothing", async () => {
    const { fakes, logged, toolFolder } = await setUp();

    await logged.start();
    await logged.finish("0 cells changed");

    const rows = await logRows(fakes, toolFolder);
    expect(rows.map((r) => [r.Kind, r.Why, r.Change])).toEqual([
      ["log made", expect.any(String), ""],
      ["run started", "receipts-inbox mark-no-receipt", ""],
      ["run finished", "0 cells changed", ""],
    ]);
  });

  it("are never written for a single action, so undo can tell it from a run", async () => {
    const { fakes, logged, toolFolder } = await setUp({ holdsLock: false, via: "app" });

    await logged.start();
    await logged.finish("done");

    expect(await logRows(fakes, toolFolder)).toEqual([]);
  });

  it("count every row the run logged, for the report", async () => {
    const { logged } = await setUp();
    const sheet = await logged.openSheets(FINANCE);
    const tab = (await sheet.listTabs()).find((t) => t.title === OCTOBER)!;

    await logged.start();
    await sheet.writeCells(tab.sheetId, [receipt(1, "N/A"), receipt(2, "N/A")]);
    await logged.finish("2 cells changed");

    // The log's own `log made` row isn't the run's.
    expect(logged.rowsLogged()).toBe(4);
  });
});
