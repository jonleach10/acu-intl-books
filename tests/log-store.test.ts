// Where the log lives (#52 §3, Q3, Q13): `Log <year>` in the Tool folder, which is the tool spreadsheet's parent.
// Found by its exact name, made with its header and a `log made` row when missing, and only ever appended to.
// On the fakes; synthetic data.

import { describe, expect, it } from "vitest";
import { LOG_COLUMNS, LOG_TAB } from "../src/shared/log/format";
import { LogStore } from "../src/shared/log/store";
import { FakeInboxDrive } from "../src/sandbox/fakes/drive";
import { FakeSpreadsheets } from "../src/sandbox/fakes/spreadsheets";

async function setUp() {
  const spreadsheets = new FakeSpreadsheets();
  const drive = new FakeInboxDrive();
  drive.spreadsheets = spreadsheets;
  const toolFolder = drive.addPath(["2026 Demo Finances", "Demo tool (test copy)"]);
  const toolSpreadsheet = await drive.createSpreadsheet(toolFolder, "Demo tool (test copy) – settings and state");
  const store = new LogStore({ drive, openSpreadsheet: async (id) => spreadsheets.sheet(id) }, toolSpreadsheet);
  return { spreadsheets, drive, toolFolder, toolSpreadsheet, store };
}

const MADE_ROW = (logId: string) => ["2026-11-14T15:20:05+01:00", "run-1", `made ${logId}`];

describe("the log store", () => {
  it("finds the Tool folder as the tool spreadsheet's parent", async () => {
    const { store, toolFolder } = await setUp();

    expect(await store.toolFolder()).toBe(toolFolder);
  });

  it("makes a year's log in the Tool folder, its only tab Log, with the header and the made row first", async () => {
    const { store, drive, spreadsheets, toolFolder } = await setUp();

    const opened = await store.open(2026, MADE_ROW);

    expect(opened.made).toBe(true);
    const id = (await drive.findSpreadsheet(toolFolder, "Log 2026"))!;
    expect(id).not.toBeNull();
    const sheet = spreadsheets.sheet(id);
    expect((await sheet.listTabs()).map((t) => t.title)).toEqual([LOG_TAB]);
    const grid = (await sheet.readCells(LOG_TAB)).map((r) => r.map((c) => c.text));
    expect(grid[0]).toEqual([...LOG_COLUMNS]);
    expect(grid[1]!.slice(0, 3)).toEqual(["2026-11-14T15:20:05+01:00", "run-1", `made ${id}`]);
  });

  it("finds the year's log by its name the next time, and makes no second one", async () => {
    const { store, drive, toolFolder } = await setUp();
    await store.open(2026, MADE_ROW);

    const again = await store.open(2026, MADE_ROW);

    expect(again.made).toBe(false);
    expect((await drive.listFileNames(toolFolder)).filter((n) => n === "Log 2026")).toHaveLength(1);
  });

  it("makes each year its own log", async () => {
    const { store, drive, toolFolder } = await setUp();
    await store.open(2026, MADE_ROW);

    await store.open(2027, MADE_ROW);

    expect((await drive.listFileNames(toolFolder)).filter((n) => n.startsWith("Log "))).toEqual([
      "Log 2026",
      "Log 2027",
    ]);
  });

  it("only finds, and never makes, when asked to find", async () => {
    const { store } = await setUp();

    expect(await store.find(2026)).toBeNull();
  });

  it("appends rows after the last one, keeping a row number as a number, and reads them back", async () => {
    const { store, spreadsheets, drive, toolFolder } = await setUp();
    const { log } = await store.open(2026, MADE_ROW);
    const row = LOG_COLUMNS.map((c) => (c === "Row" ? "14" : c === "Kind" ? "cell" : ""));

    await log.append([row, row]);

    const rows = await log.read();
    expect(rows).toHaveLength(3);
    expect(rows[1]![5]).toBe("14");
    const id = (await drive.findSpreadsheet(toolFolder, "Log 2026"))!;
    expect((await spreadsheets.sheet(id).readCells(LOG_TAB))[2]![5]!.numberValue).toBe(14);
  });

  it("sends a log nothing but appended rows once it is made (never pruned)", async () => {
    const { store, spreadsheets, drive, toolFolder } = await setUp();
    const { log } = await store.open(2026, MADE_ROW);
    const id = (await drive.findSpreadsheet(toolFolder, "Log 2026"))!;
    const before = spreadsheets.sheet(id).batches.length;

    await log.append([LOG_COLUMNS.map(() => "x")]);
    await log.append([LOG_COLUMNS.map(() => "y")]);

    const requests = spreadsheets.sheet(id).batches.slice(before).flat();
    expect(requests.map((r) => Object.keys(r))).toEqual([["appendCells"], ["appendCells"]]);
    expect(spreadsheets.sheet(id).writes).toEqual([]);
  });

  it("refuses two logs of one name in the Tool folder", async () => {
    const { store, drive, toolFolder } = await setUp();
    await drive.createSpreadsheet(toolFolder, "Log 2026");
    await drive.createSpreadsheet(toolFolder, "Log 2026");

    await expect(store.open(2026, MADE_ROW)).rejects.toThrow('More than one spreadsheet named "Log 2026"');
  });

  it("refuses, naming the tool spreadsheet, when Drive can't say where it is", async () => {
    const { drive, spreadsheets } = await setUp();
    const store = new LogStore({ drive, openSpreadsheet: async (id) => spreadsheets.sheet(id) }, "not-in-the-drive");

    await expect(store.open(2026, MADE_ROW)).rejects.toThrow("Couldn't find the Tool folder");
  });
});
