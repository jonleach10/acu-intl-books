// demo:setup's starting sheet (#338): the one batchUpdate that turns a new spreadsheet, with Google's one empty tab,
// into the sandbox's starting sheet, applied here to the fake sheet. Synthetic data only: the sandbox's generator.

import { describe, expect, it } from "vitest";
import { startingSheetRequests } from "../scripts/demo-setup/sheet";
import { generateDemoData } from "../src/sandbox/demo-data/generate";
import { FakeInboxDrive } from "../src/sandbox/fakes/drive";
import type { FakeSheets } from "../src/sandbox/fakes/sheets";

async function newSpreadsheet(): Promise<FakeSheets> {
  const drive = new FakeInboxDrive();
  return drive.spreadsheets.sheet(await drive.createSpreadsheet(drive.driveId, "Demo finances (test copy)"));
}

describe("startingSheetRequests", () => {
  it("makes the sandbox's starting sheet: its tabs in order, hidden ones hidden, every cell and each dropdown", async () => {
    const { sheet } = await generateDemoData({ seed: 1 });
    const fake = await newSpreadsheet();

    await fake.batchUpdate(startingSheetRequests(sheet, await fake.listTabs()));

    expect(fake.titles()).toEqual(sheet.tabs.map((t) => t.title));
    for (const tab of sheet.tabs) {
      expect(fake.tab(tab.title).hidden, tab.title).toBe(tab.hidden);
      expect(fake.tab(tab.title).grid, tab.title).toEqual(tab.grid);
      expect(await fake.readValidation(tab.title), tab.title).toEqual(tab.validation);
    }
  });

  it("writes a date as a date and money as money, in the formats the import writes them", async () => {
    const { sheet } = await generateDemoData({ seed: 1 });
    const fake = await newSpreadsheet();

    const requests = startingSheetRequests(sheet, await fake.listTabs());

    const formats = requests
      .flatMap((r) => r.updateCells?.rows ?? [])
      .flatMap((row) => row.values ?? [])
      .flatMap((cell) => (cell.userEnteredFormat?.numberFormat ? [cell.userEnteredFormat.numberFormat] : []));
    expect(new Set(formats.map((f) => JSON.stringify(f)))).toEqual(
      new Set([
        JSON.stringify({ type: "DATE", pattern: "dd.mm.yyyy" }),
        JSON.stringify({ type: "CURRENCY", pattern: '"€"#,##0.00' }),
      ]),
    );
  });

  it("puts the dropdown on each tab's own Category column", async () => {
    const { sheet } = await generateDemoData({ seed: 1 });
    const fake = await newSpreadsheet();

    const requests = startingSheetRequests(sheet, await fake.listTabs());

    const columns = requests.flatMap((r) =>
      r.setDataValidation
        ? [[r.setDataValidation.range!.startColumnIndex, r.setDataValidation.range!.endColumnIndex]]
        : [],
    );
    expect(columns.length).toBeGreaterThan(0);
    const category = sheet.tabs[0]!.grid[0]!.findIndex((c) => c.text === "Category");
    expect(columns.every(([start, end]) => start === category && end === category + 1)).toBe(true);
  });

  it("refuses a spreadsheet that isn't new: it never writes over tabs that are there", async () => {
    const { sheet } = await generateDemoData({ seed: 1 });
    const fake = await newSpreadsheet();
    await fake.addTab("Something", []);
    const twoTabs = await fake.listTabs();

    expect(() => startingSheetRequests(sheet, [])).toThrow(/new spreadsheet/);
    expect(() => startingSheetRequests(sheet, twoTabs)).toThrow(/new spreadsheet/);
  });
});
