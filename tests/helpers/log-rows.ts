// The year's log as a test reads it, and a tool spreadsheet in the fake Drive for the log to sit beside (#52b §3).
// Synthetic data only.

import { parseConfig, type SpreadsheetTarget } from "../../src/shared/config";
import { LOG_COLUMNS, LOG_TAB } from "../../src/shared/log/format";
import { type Program, programFromConfig } from "../../src/shared/program";
import type { LogRunContext } from "../../src/shared/write-path/run";
import type { FakePorts } from "../../src/sandbox/fakes/ports";

export const DEMO_PROGRAM: Program = programFromConfig(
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

export const DEMO_RUN = "20261114-152005-a1b2c3";
export const DEMO_PERSON = "The admin (admin@example.org)";
export const TOOL_FOLDER_PATH = ["2026 Demo Finances", "Demo tool (test copy)"] as const;

/** A tool spreadsheet made in the fake Drive, in its own folder, and a run context that names it. */
export async function toolSpreadsheetIn(
  fakes: FakePorts,
  folderPath: readonly string[] = TOOL_FOLDER_PATH,
): Promise<{ toolFolder: string; tool: SpreadsheetTarget }> {
  const toolFolder = fakes.drive.addPath(folderPath);
  const id = await fakes.drive.createSpreadsheet(toolFolder, "Demo tool (test copy) – settings and state");
  return { toolFolder, tool: { id, isProduction: false, label: "the test tool spreadsheet" } };
}

/** A logged run's context, on the test tool spreadsheet, in Central European winter time. */
export function demoContext(tool: SpreadsheetTarget, over: Partial<LogRunContext> = {}): LogRunContext {
  return {
    run: DEMO_RUN,
    person: DEMO_PERSON,
    via: "CLI receipts-inbox file",
    version: "0.1.0",
    why: "File receipts",
    holdsLock: true,
    toolSpreadsheet: tool,
    offsetMinutes: () => 60,
    ...over,
  };
}

/** The year's log rows, keyed by column, under the header; none when the log isn't there. */
export async function logRows(fakes: FakePorts, toolFolder: string, year = 2026): Promise<Record<string, string>[]> {
  const id = await fakes.drive.findSpreadsheet(toolFolder, `Log ${year}`);
  if (id === null) return [];
  const grid = await fakes.sheet(id).readCells(LOG_TAB);
  return grid.slice(1).map((r) => Object.fromEntries(LOG_COLUMNS.map((c, i) => [c, r[i]?.text ?? ""])));
}
