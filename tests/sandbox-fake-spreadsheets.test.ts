// FakeSpreadsheets (#51): the fake sheets by spreadsheet ID, so a test or the sandbox holds a finance sheet, a
// tool spreadsheet and, later, a log side by side. Synthetic data only.

import { describe, expect, it } from "vitest";
import { fakePorts } from "../src/sandbox/fakes/ports";
import { cell, FakeSheets } from "../src/sandbox/fakes/sheets";
import { FakeSpreadsheets } from "../src/sandbox/fakes/spreadsheets";
import { settingsRows, SETTINGS_TAB } from "../src/shared/settings";
import { TEST_PROGRAM } from "./helpers/program";

describe("FakeSpreadsheets", () => {
  it("keeps a finance sheet and a tool spreadsheet apart, each by its ID", async () => {
    const spreadsheets = new FakeSpreadsheets();
    await spreadsheets.sheet("demo-finance-sheet").addTab("(6) June 2026", [[cell("Date")]]);
    await spreadsheets.sheet("demo-tool").addTab(
      SETTINGS_TAB,
      settingsRows().map((r) => r.map((t) => cell(t))),
    );

    expect(spreadsheets.ids()).toEqual(["demo-finance-sheet", "demo-tool"]);
    expect(spreadsheets.sheet("demo-finance-sheet").titles()).toEqual(["(6) June 2026"]);
    expect(spreadsheets.sheet("demo-tool").titles()).toEqual(["Settings"]);
    expect(spreadsheets.sheet("demo-tool")).toBe(spreadsheets.sheet("demo-tool"));
  });

  it("makes a spreadsheet empty on first use, and says which it holds", () => {
    const spreadsheets = new FakeSpreadsheets();
    expect(spreadsheets.has("demo-log")).toBe(false);
    expect(spreadsheets.sheet("demo-log").titles()).toEqual([]);
    expect(spreadsheets.has("demo-log")).toBe(true);
  });

  it("adds a given spreadsheet under a new ID, and refuses an ID it holds", () => {
    const spreadsheets = new FakeSpreadsheets();
    const given = new FakeSheets();
    expect(spreadsheets.add("demo-tool", given)).toBe(given);
    expect(spreadsheets.sheet("demo-tool")).toBe(given);
    expect(() => spreadsheets.add("demo-tool")).toThrow("A spreadsheet with ID demo-tool already exists");
  });
});

describe("fakePorts: one registry of spreadsheets", () => {
  it("opens each target's sheet from its registry", async () => {
    const ports = fakePorts(TEST_PROGRAM);
    const tool = ports.spreadsheets.add("demo-tool");
    expect(await ports.openSheets({ id: "demo-tool", isProduction: false, label: "test tool spreadsheet" })).toBe(tool);
    expect(ports.sheet("copy")).toBe(ports.spreadsheets.sheet("copy"));
  });

  it("shows a file chip by the name its file had when it was written, until it is written again", async () => {
    const { drive, ...ports } = fakePorts(TEST_PROGRAM);
    const file = drive.putFile(drive.addPath(["Demo"]), "Scan 1.pdf", Buffer.from("x"));
    const sheet = ports.sheet("copy");
    const { sheetId } = await sheet.addTab("(1) January 2026", [[cell("Receipt")]]);
    const uri = `https://drive.google.com/file/d/${file.id}/view`;
    const write = () => sheet.writeCells(sheetId, [{ row: 1, col: 0, value: { kind: "fileChip", uri } }]);
    const shown = async () => (await sheet.readCells("(1) January 2026"))[1]![0];

    await write();
    file.name = "Demo Shop.pdf";
    expect(await shown()).toMatchObject({ text: "Scan 1.pdf", chipUris: [uri] });
    await write();
    expect(await shown()).toMatchObject({ text: "Demo Shop.pdf", chipUris: [uri] });
  });
});
