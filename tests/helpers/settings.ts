// A filled Settings tab on the fakes (#51 step 7): what support fills in once, for the app's tests. The program's own
// values, as tool-setup --from-config would write them, and demo text for what config.json doesn't hold. Synthetic data.

import type { FakeDrive } from "../../src/sandbox/fakes/drive";
import type { FakePorts } from "../../src/sandbox/fakes/ports";
import { cell } from "../../src/sandbox/fakes/sheets";
import { fillTemplate } from "../../src/shared/config";
import { FINANCE_SHEETS_HEADERS, FINANCE_SHEETS_TAB } from "../../src/shared/finance-sheets/list";
import type { Program } from "../../src/shared/program";
import { SETTINGS_TAB, settingValuesFrom, settingsRows } from "../../src/shared/settings";

/** Demo values for the settings config.json has none for, and for the legal name, which most tests' configs leave out. */
export const DEMO_SETTINGS: Readonly<Record<string, string>> = {
  "Program name": "Demo program",
  "Legal name": "Demo Program GmbH",
  "Bank statements folder": "Bank statements",
  "Missing Receipt Form limit": "€100.00",
  Signer: "The admin",
  "Blank form": "demo-blank-form",
  "Support name": "Support",
  "Support email": "support@example.org",
  "Other credits category": "Other income",
};

/** A row of the Finance sheets tab: the year, the sheet's ID or link, and the day the year was finished. */
export type ListRow = readonly [year: number | string, sheet: string, finishedOn?: string];

/** Gives the tool spreadsheet `toolId` a Finance sheets tab with these rows, in place of the one it has. */
export async function listSheets(
  fakes: Pick<FakePorts, "sheet">,
  toolId: string,
  ...rows: readonly ListRow[]
): Promise<void> {
  const tool = fakes.sheet(toolId);
  tool.tabs = tool.tabs.filter((t) => t.title !== FINANCE_SHEETS_TAB);
  await tool.addTab(
    FINANCE_SHEETS_TAB,
    [FINANCE_SHEETS_HEADERS, ...rows.map(([year, sheet, finishedOn = ""]) => [String(year), sheet, finishedOn])].map(
      (r) => r.map((text) => cell(text)),
    ),
  );
}

/** Puts finance sheets in the program's test folder, where the app looks before it opens a test copy's. */
export function placeTestCopies(drive: FakeDrive, program: Program, ...ids: string[]): void {
  const { testDriveFolder, yearFolderTemplate } = program;
  if (testDriveFolder === null) return;
  const folder = drive.addPath([fillTemplate(yearFolderTemplate, 2026, 1), testDriveFolder]);
  for (const id of ids)
    if (!drive.files.some((f) => f.id === id)) drive.placeSpreadsheet(folder, id, `Demo finance sheet ${id}`);
}

/**
 * Adds a Settings tab to the tool spreadsheet `toolId`, filled from the program (as the test copy's), the demo
 * values, then `overrides` by setting name ("" leaves a Value blank), and a Finance sheets tab that names the program's
 * test copy for 2026. With `drive`, both spreadsheets get a Drive file when they have none, as every real one has: the
 * app asks Drive which drive the tool spreadsheet is on, and whether the finance sheet is in the test folder.
 */
export async function fillSettings(
  fakes: Pick<FakePorts, "sheet"> & Partial<Pick<FakePorts, "drive">>,
  toolId: string,
  program: Program,
  overrides: Readonly<Record<string, string>> = {},
): Promise<void> {
  if (fakes.drive && !fakes.drive.files.some((f) => f.id === toolId)) {
    const folder = "Demo tool (test copy)";
    fakes.drive.placeSpreadsheet(fakes.drive.addPath([folder]), toolId, `${folder} – settings and state`);
  }
  if (fakes.drive) placeTestCopies(fakes.drive, program, program.testSpreadsheetId ?? program.spreadsheetId);
  const fromProgram = settingValuesFrom(program, { isProduction: false });
  const rows = settingsRows().map((row, i) => {
    if (i === 0) return row;
    const name = row[0]!;
    const value = overrides[name] ?? (fromProgram[name] || DEMO_SETTINGS[name] || row[1]!);
    return [name, value, row[2]!];
  });
  // Both tabs are there as soon as the call returns, so a caller need not wait for it.
  await Promise.all([
    fakes.sheet(toolId).addTab(
      SETTINGS_TAB,
      rows.map((r) => r.map((text) => cell(text))),
    ),
    listSheets(fakes, toolId, [2026, program.testSpreadsheetId ?? program.spreadsheetId]),
  ]);
}
