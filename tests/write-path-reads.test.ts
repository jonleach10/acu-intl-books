// The one write path's Sheets reads (#111 part 2). Sheets allows 60 read requests a minute per person, so a logged
// write reads only what it needs: the tab list and the log's tab once a run, the tab before each write, and only
// the rows written after it. Every method SHEETS_METHODS calls a read is counted, on every spreadsheet the run
// opens, the log's included. On the fakes; synthetic data.

import { describe, expect, it } from "vitest";
import { parseConfig, type SpreadsheetTarget } from "../src/shared/config";
import type { Ports, SheetsPorts } from "../src/shared/ports";
import { type Program, programFromConfig } from "../src/shared/program";
import { SHEETS_METHODS, withLog, type LogRunContext } from "../src/shared/write-path/run";
import { cell } from "../src/sandbox/fakes/sheets";
import { fakePorts } from "../src/sandbox/fakes/ports";
import type { CellInfo } from "../src/shared/sheet-cells";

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

function line(date: string, vendor: string, amount: string): CellInfo[] {
  return [cell(date), cell(vendor), cell(amount), cell(""), cell(""), cell("")];
}

interface Read {
  spreadsheet: string;
  method: string;
  title?: string;
  range?: string;
}

/** The ports, with every Sheets read any spreadsheet makes recorded in order. */
function counting(ports: Ports): { ports: Ports; reads: Read[] } {
  const reads: Read[] = [];
  const openSheets = async (target: SpreadsheetTarget): Promise<SheetsPorts> => {
    const inner = await ports.openSheets(target);
    const wrapped = { ...inner } as Record<string, unknown>;
    for (const [method, kind] of Object.entries(SHEETS_METHODS)) {
      const fn = (inner as unknown as Record<string, (...args: unknown[]) => unknown>)[method]!.bind(inner);
      wrapped[method] =
        kind === "read"
          ? (...args: unknown[]) => {
              reads.push({
                spreadsheet: target.id,
                method,
                ...(typeof args[0] === "string" ? { title: args[0] } : {}),
                ...(typeof args[1] === "string" ? { range: args[1] } : {}),
              });
              return fn(...args);
            }
          : fn;
    }
    return wrapped as unknown as SheetsPorts;
  };
  return { ports: { ...ports, openSheets }, reads };
}

async function setUp() {
  const fakes = fakePorts(PROGRAM, {
    now: new Date("2026-11-14T14:20:05.000Z"),
    person: "The admin (admin@example.org)",
  });
  const toolFolder = fakes.drive.addPath(["2026 Demo Finances", "Demo tool (test copy)"]);
  const toolId = await fakes.drive.createSpreadsheet(toolFolder, "Demo tool (test copy) – settings and state");
  await fakes
    .sheet(FINANCE.id)
    .addMonth(OCTOBER, [
      line("01.10.2026", "Demo Bank", "€4.40"),
      line("02.10.2026", "Demo Shop", "€12.50"),
      line("03.10.2026", "Demo Cafe", "€4.20"),
      line("04.10.2026", "Demo Books", "€18.00"),
    ]);
  const context: LogRunContext = {
    run: "20261114-152005-a1b2c3",
    person: "The admin (admin@example.org)",
    via: "CLI receipts-inbox mark-no-receipt",
    version: "0.1.0",
    why: "receipts-inbox mark-no-receipt",
    holdsLock: true,
    toolSpreadsheet: { id: toolId, isProduction: false, label: "the test copy's tool spreadsheet" },
    offsetMinutes: () => 60,
  };
  const { ports, reads } = counting(fakes);
  const logged = withLog(ports, context);
  // The tool's own lookup of its tab, before the write path's reads are counted.
  const tab = (await (await fakes.openSheets(FINANCE)).listTabs()).find((t) => t.title === OCTOBER)!;
  return { fakes, logged, reads, tab };
}

const receipt = (row: number, text: string) => ({ row, col: 5, value: { kind: "text" as const, text } });

describe("a logged write's Sheets reads", () => {
  it("are four for a run's first write: the tab list, the tab, the new log's tab list, the rows written", async () => {
    const { logged, reads, tab } = await setUp();
    const sheet = await logged.openSheets(FINANCE);

    await sheet.writeCells(tab.sheetId, [receipt(1, "N/A")]);

    expect(reads.map((r) => [r.spreadsheet === FINANCE.id ? "finance" : "log", r.method])).toEqual([
      ["finance", "listTabs"],
      ["finance", "readCells"],
      ["log", "listTabs"],
      ["finance", "readCells"],
    ]);
  });

  it("are two for each later write in the run: the tab before, and only the rows written after", async () => {
    const { logged, reads, tab } = await setUp();
    const sheet = await logged.openSheets(FINANCE);
    await sheet.writeCells(tab.sheetId, [receipt(1, "N/A")]);
    reads.length = 0;

    await sheet.writeCells(tab.sheetId, [receipt(2, "N/A"), receipt(4, "N/A")]);

    expect(reads).toEqual([
      { spreadsheet: FINANCE.id, method: "readCells", title: OCTOBER },
      { spreadsheet: FINANCE.id, method: "readCells", title: OCTOBER, range: "3:5" },
    ]);
  });

  it("share the run's tab list across every opening of the spreadsheet", async () => {
    const { logged, reads, tab } = await setUp();
    await (await logged.openSheets(FINANCE)).writeCells(tab.sheetId, [receipt(1, "N/A")]);
    reads.length = 0;

    await (await logged.openSheets(FINANCE)).writeCells(tab.sheetId, [receipt(2, "N/A")]);

    expect(reads.filter((r) => r.method === "listTabs")).toEqual([]);
  });

  it("find a tab the run added since, with addTab or a batch", async () => {
    const { fakes, logged, tab } = await setUp();
    const sheet = await logged.openSheets(FINANCE);
    await sheet.writeCells(tab.sheetId, [receipt(1, "N/A")]);

    const added = await sheet.addTab("Reimbursements");
    await sheet.writeCells(added.sheetId, [{ row: 0, col: 0, value: { kind: "text", text: "Date" } }]);
    await sheet.batchUpdate([{ addSheet: { properties: { sheetId: 900, title: "(11) November 2026" } } }]);
    await sheet.writeCells(900, [{ row: 0, col: 0, value: { kind: "text", text: "Date" } }]);

    expect(fakes.sheet(FINANCE.id).cellAt("Reimbursements", 0, 0).text).toBe("Date");
    expect(fakes.sheet(FINANCE.id).cellAt("(11) November 2026", 0, 0).text).toBe("Date");
  });

  it("include no tab list for a batch once the run knows it", async () => {
    const { logged, reads, tab } = await setUp();
    const sheet = await logged.openSheets(FINANCE);
    await sheet.writeCells(tab.sheetId, [receipt(1, "N/A")]);
    reads.length = 0;

    await sheet.batchUpdate([
      {
        appendCells: {
          sheetId: tab.sheetId,
          fields: "userEnteredValue",
          rows: [{ values: [{ userEnteredValue: { stringValue: "05.10.2026" } }] }],
        },
      },
    ]);

    expect(reads.filter((r) => r.method === "listTabs")).toEqual([]);
  });

  it("still give the tool a fresh tab list when it asks for one", async () => {
    const { logged, reads, tab } = await setUp();
    const sheet = await logged.openSheets(FINANCE);
    await sheet.writeCells(tab.sheetId, [receipt(1, "N/A")]);
    reads.length = 0;

    await sheet.listTabs();

    expect(reads).toEqual([{ spreadsheet: FINANCE.id, method: "listTabs" }]);
  });
});
