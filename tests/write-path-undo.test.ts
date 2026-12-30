// Undo's marks on the write path: every row a taken-back change logs names it in Undoes, a change undo keeps gets one
// `undo` row and nothing else, and no other run, tool or screen fills the column. On the fakes; synthetic data.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { SpreadsheetTarget } from "../src/shared/config";
import { LOG_COLUMNS, LOG_KINDS, LOG_TAB } from "../src/shared/log/format";
import { groupLog, parseLog } from "../src/shared/log/read";
import { adminOverwrite } from "../src/shared/write-path/admin-overwrite";
import { type LogRunContext, UNDONE_WHOLE, withLog, WriteRefused } from "../src/shared/write-path/run";
import { fakePorts } from "../src/sandbox/fakes/ports";
import { cell } from "../src/sandbox/fakes/sheets";
import { DEMO_PERSON, DEMO_PROGRAM, demoContext, logRows, toolSpreadsheetIn } from "./helpers/log-rows";
import { REPO_ROOT, sourceFiles } from "./helpers/source-imports";

const FINANCE: SpreadsheetTarget = { id: "demo-test-copy", isProduction: false, label: "the test copy" };
const OCTOBER = "(10) October 2026";
const UNDO = "20261116-100400-c3d4e5";
const TAKEN = "20261114-152005-a1b2c3-7";
const KEPT = "20261114-152005-a1b2c3-8";
const WHY = "The admin undid a change";
const MESSAGE = "18c0123456789abc";

async function setUp(over: Partial<LogRunContext> = {}, at = "2026-11-16T09:04:00.000Z") {
  const fakes = fakePorts(DEMO_PROGRAM, { now: new Date(at), person: DEMO_PERSON });
  const { toolFolder, tool } = await toolSpreadsheetIn(fakes);
  const inbox = fakes.drive.addPath(["2026 Demo Finances", "Demo scans"]);
  const month = fakes.drive.addPath(["2026 Demo Finances", "(10) October 2026 Receipts"]);
  fakes.drive.addScan(month, "scan-1", "Example Shop.pdf", "m1");
  fakes.disk.writeFileSync("/demo/combined.pdf", new TextEncoder().encode("%PDF demo"));
  fakes.gmail.labels.set("Receipts", [MESSAGE]);
  const october = await fakes
    .sheet(FINANCE.id)
    .addMonth(OCTOBER, [
      [cell("01.10.2026"), cell("Example Shop"), cell("€12.50"), cell("Groceries"), cell("Lunch"), cell("")],
    ]);
  const logged = withLog(fakes, demoContext(tool, { run: UNDO, via: "app", why: WHY, holdsLock: false, ...over }));
  const rows = async (year = 2026) => logRows(fakes, toolFolder, year);
  return { fakes, toolFolder, tool, inbox, month, october, logged, rows, sheet: await logged.openSheets(FINANCE) };
}

const category = (text: string) => ({ row: 1, col: 3, value: { kind: "text" as const, text } });
const SEEN = adminOverwrite([{ tab: OCTOBER, row: 1, col: 3, seen: "Groceries" }]);

describe("a change taken back", () => {
  it("names the change it takes back on every row it logs: cells, files, folders, labels and file properties", async () => {
    const { logged, sheet, october, inbox, month, rows } = await setUp();

    await logged.takeBack(
      TAKEN,
      WHY,
      async () => {
        await sheet.writeCells(october.sheetId, [category("Office")]);
        const drive = await logged.openDrive();
        await drive.moveFile("scan-1", {
          from: month,
          to: inbox,
          name: "Example Shop.pdf",
          properties: { "scan.target": "none" },
        });
        await drive.setProperties("scan-1", { "scan.v": "none" });
        const made = await drive.createFolder(inbox, "Duplicates");
        await drive.upload({
          folderId: made,
          name: "Example Shop (2).pdf",
          localPath: "/demo/combined.pdf",
          mimeType: "application/pdf",
        });
        await drive.createSpreadsheet(made, "Example sheet");
        const gmail = await logged.openGmail();
        const label = await gmail.ensureLabel("Receipts/New");
        await gmail.modifyLabels(MESSAGE, { add: [label], remove: ["INBOX"] });
        await sheet.addTab("Example tab");
        await sheet.batchUpdate([
          {
            appendCells: {
              sheetId: october.sheetId,
              rows: [{ values: [{ userEnteredValue: { stringValue: "02.10.2026" } }] }],
              fields: "userEnteredValue",
            },
          },
        ]);
      },
      SEEN,
    );

    const changes = (await rows()).filter((r) => r.Kind !== "log made");
    expect(new Set(changes.map((r) => r.Kind))).toEqual(
      new Set([
        "cell",
        "file moved",
        "file properties",
        "folder made",
        "file uploaded",
        "spreadsheet made",
        "label",
        "tab added",
        "row added",
      ]),
    );
    expect(new Set(changes.map((r) => r.Undoes))).toEqual(new Set([TAKEN]));
    // One change, however many calls it took.
    expect(new Set(changes.map((r) => r.Change))).toEqual(new Set([`${UNDO}-1`]));
  });

  it("keeps the mark on the row that says what landed differs", async () => {
    const { fakes, logged, sheet, october, rows } = await setUp();
    fakes.sheet(FINANCE.id).onRead = (title, count, grid) => {
      if (title === OCTOBER && count === 2) grid[1]![3] = cell("Office.");
    };

    await logged.takeBack(TAKEN, WHY, () => sheet.writeCells(october.sheetId, [category("Office")]), SEEN);

    const cells = (await rows()).filter((r) => r.Kind === "cell");
    expect(cells.map((r) => [r["New value"], r.Undoes])).toEqual([
      ["Office", TAKEN],
      ["Office.", TAKEN],
    ]);
  });

  it("changes only the cells it names, while each still shows what was seen, and else none of the call's", async () => {
    const { fakes, logged, sheet, october, rows } = await setUp();
    const receipt = { row: 1, col: 5, value: { kind: "text" as const, text: "N/A" } };
    const details = { row: 1, col: 4, value: { kind: "clear" as const } };
    const grid = fakes.sheet(FINANCE.id).tab(OCTOBER).grid;
    grid[1]![3] = cell("Travel");
    const before = structuredClone(grid);

    const take = () => sheet.writeCells(october.sheetId, [receipt, category("Office"), details]);
    await expect(logged.takeBack(TAKEN, WHY, take, SEEN)).rejects.toThrow(WriteRefused);

    expect(logged.refused().map((r) => [r.column, r.reason])).toEqual([
      ["Category", "changed since you looked"],
      ["Details", "filled"],
    ]);
    // Any other write would have filled the empty Receipt.
    expect([await rows(), grid]).toEqual([[], before]);
    await sheet.writeCells(october.sheetId, [receipt, details]);
    expect(grid[1]!.map((c) => c.text).slice(4)).toEqual([before[1]![4]!.text, "N/A"]);
  });

  it("is said to be back whole by a row of its own Change, in one append, and only what was logged as taken back", async () => {
    const { logged, sheet, october, rows } = await setUp();
    await logged.takeBack(TAKEN, WHY, () => sheet.writeCells(october.sheetId, [category("Office")]), SEEN);
    await logged.logUndone([TAKEN, KEPT]);

    const undo = (await rows()).filter((r) => r.Kind === "undo");
    expect(undo.map((r) => [r.Undoes, r.Change, r.Why])).toEqual([[TAKEN, `${UNDO}-1`, UNDONE_WHOLE]]);
  });

  it("ends with its body: a write after it, or beside another change's, isn't marked", async () => {
    const { logged, sheet, october, rows } = await setUp();
    const receipt = { row: 1, col: 5, value: { kind: "text" as const, text: "N/A" } };
    await logged.takeBack(TAKEN, WHY, () => Promise.reject(new Error("Sheets is down")), SEEN).catch(() => undefined);

    await sheet.writeCells(october.sheetId, [receipt]);
    await logged.takeBack(TAKEN, WHY, () => sheet.writeCells(october.sheetId, [category("Office")]), SEEN);
    await logged.takeBack(
      KEPT,
      WHY,
      () => sheet.writeCells(october.sheetId, [{ row: 1, col: 4, value: { kind: "clear" } }]),
      adminOverwrite([{ tab: OCTOBER, row: 1, col: 4, seen: "Lunch" }]),
    );

    expect((await rows()).filter((r) => r.Kind === "cell").map((r) => [r.Column, r.Change, r.Undoes])).toEqual([
      ["Receipt", `${UNDO}-1`, ""],
      ["Category", `${UNDO}-2`, TAKEN],
      ["Details", `${UNDO}-3`, KEPT],
    ]);
  });

  it("refuses to take back a change with no ID, before anything is written", async () => {
    const { logged, sheet, october, rows } = await setUp();

    await expect(
      logged.takeBack("", WHY, () => sheet.writeCells(october.sheetId, [category("Office")]), SEEN),
    ).rejects.toThrow("needs the change");
    await expect(logged.logKept([{ undoes: "", why: "Changed by hand in the sheet since the run" }])).rejects.toThrow(
      "needs the change",
    );

    expect(await rows()).toEqual([]);
  });

  it("is read back as an undo, and its change as undone", async () => {
    const { fakes, toolFolder, logged, sheet, october } = await setUp();
    await logged.takeBack(TAKEN, WHY, () => sheet.writeCells(october.sheetId, [category("Office")]), SEEN);
    await logged.logKept([{ undoes: KEPT, why: "Changed by hand in the sheet since the run" }]);

    const id = (await fakes.drive.findSpreadsheet(toolFolder, "Log 2026"))!;
    const undo = (await fakes.sheet(id).readCells(LOG_TAB)).slice(1).map((r) => r.map((c) => c.text));
    // The two changes, as the run that made them logged them: copies of the undo's row, under its own IDs.
    const made = [TAKEN, KEPT].map((change) =>
      LOG_COLUMNS.map((c, i) =>
        c === "Change" ? change : c === "Run" ? "20261114-152005-a1b2c3" : c === "Undoes" ? "" : undo[1]![i]!,
      ),
    );
    const groups = groupLog(parseLog([...made, ...undo], 2026));

    expect(groups.runs.map((r) => [r.kind, r.isUndo])).toEqual([
      ["single action", false],
      ["single action", true],
    ]);
    expect(groups.changes.get(TAKEN)!.undoneBy.map((r) => r.kind)).toEqual(["cell"]);
    expect(groups.changes.get(KEPT)!.undoneBy).toEqual([]);
    expect(groups.changes.get(KEPT)!.keptBy.map((r) => r.why)).toEqual(["Changed by hand in the sheet since the run"]);
  });
});

describe("a change undo keeps", () => {
  it("is one undo row with the reason and the change, and nothing else is written", async () => {
    const { fakes, toolFolder, logged, rows } = await setUp();
    const before = structuredClone(fakes.sheet(FINANCE.id).tab(OCTOBER).grid);

    await logged.logKept([{ undoes: KEPT, why: "Changed by hand in the sheet since the run" }]);

    const [made, kept, ...more] = await rows();
    expect(more).toEqual([]);
    expect(made!.Kind).toBe("log made");
    expect(Object.fromEntries(Object.entries(kept!).filter(([, text]) => text !== ""))).toEqual({
      Time: "2026-11-16T10:04:00+01:00",
      Run: UNDO,
      Person: DEMO_PERSON,
      Why: "Changed by hand in the sheet since the run",
      Change: `${UNDO}-1`,
      Kind: "undo",
      Where: "Tool spreadsheet",
      Via: "app",
      Undoes: KEPT,
      Version: "0.1.0",
    });
    const logId = (await fakes.drive.findSpreadsheet(toolFolder, "Log 2026"))!;
    expect(new Set(fakes.spreadsheets.journal.map((j) => j.id))).toEqual(new Set([logId]));
    expect(fakes.sheet(FINANCE.id).tab(OCTOBER).grid).toEqual(before);
    expect(logged.rowsLogged()).toBe(1);
  });

  it("is a change of its own, also inside a change taken back", async () => {
    const { logged, sheet, october, rows } = await setUp();

    await logged.takeBack(
      TAKEN,
      WHY,
      async () => {
        await sheet.writeCells(october.sheetId, [category("Office")]);
        await logged.logKept([{ undoes: KEPT, why: "Changed by hand in the sheet since the run" }]);
      },
      SEEN,
    );

    expect((await rows()).slice(1).map((r) => [r.Kind, r.Change, r.Undoes])).toEqual([
      ["cell", `${UNDO}-1`, TAKEN],
      ["undo", `${UNDO}-2`, KEPT],
    ]);
  });
});

describe("the log's first row of a year", () => {
  it.each<[string, (s: Awaited<ReturnType<typeof setUp>>) => Promise<void>]>([
    [
      "a cell put back",
      ({ logged, sheet, october }) =>
        logged.takeBack(TAKEN, WHY, () => sheet.writeCells(october.sheetId, [category("Office")]), SEEN),
    ],
    [
      "a change kept",
      ({ logged }) => logged.logKept([{ undoes: KEPT, why: "Changed by hand in the sheet since the run" }]),
    ],
  ])("never carries Undoes when %s is the first thing logged", async (_what, first) => {
    const s = await setUp({}, "2027-01-02T09:00:00.000Z");

    await first(s);

    const rows = await s.rows(2027);
    expect(rows.map((r) => [r.Kind, r.Undoes !== ""])).toEqual([
      ["log made", false],
      [rows[1]!.Kind, true],
    ]);
  });
});

describe("outside an undo", () => {
  it("no row has Undoes, whichever way its write is grouped", async () => {
    const { logged, sheet, october, inbox, month, rows } = await setUp({ holdsLock: true });
    const clear = { row: 1, col: 4, value: { kind: "clear" as const } };

    await logged.start();
    logged.assign("scan-1", "Filed", { cells: [{ tab: OCTOBER, row: 1 }], files: ["scan-1"] });
    await sheet.writeCells(october.sheetId, [{ row: 1, col: 5, value: { kind: "text", text: "N/A" } }]);
    await (await logged.openDrive()).moveFile("scan-1", { from: month, to: inbox, name: "Example Shop.pdf" });
    await logged.under("k", WHY, () => sheet.writeCells(october.sheetId, [category("Office")]), SEEN);
    await logged.under(
      "l",
      WHY,
      () => sheet.writeCells(october.sheetId, [clear]),
      adminOverwrite([{ tab: OCTOBER, row: 1, col: 4, seen: "Lunch" }]),
    );
    await logged.change(WHY, () => sheet.addTab("Example tab"));
    await (await logged.openGmail()).modifyLabels(MESSAGE, { add: [], remove: ["INBOX"] });
    await logged.finish("Done");

    const all = await rows();
    expect(all.map((r) => r.Kind)).toEqual([
      "log made",
      "run started",
      "cell",
      "file moved",
      "cell",
      "cell",
      "tab added",
      "label",
      "run finished",
    ]);
    expect(new Set(all.map((r) => r.Undoes))).toEqual(new Set([""]));
  });

  it("the log's columns and kinds are the ones it had", () => {
    expect(LOG_COLUMNS.join(", ")).toBe(
      "Time, Run, Person, Why, Tab, Row, Column, Old value, New value, What, From, To, Change, Kind, Where, Via, Row is, Old (exact), New (exact), Masked, Undoes, Version",
    );
    expect(LOG_KINDS.join(", ")).toBe(
      "cell, row added, tab added, file uploaded, file moved, file properties, folder made, spreadsheet made, log made, label, run started, run finished, undo",
    );
  });
});

describe("many changes taken back in one write", () => {
  const OTHER = "20261114-152005-a1b2c3-9";
  /** A second line under the first, and both changes: two cells of the first, one of the second. */
  async function two() {
    const world = await setUp();
    const grid = world.fakes.sheet(FINANCE.id).tab(OCTOBER).grid;
    grid.push([cell("02.10.2026"), cell("Example Cafe"), cell("€4.00"), cell("Travel"), cell(""), cell("")]);
    const seen = adminOverwrite([
      { tab: OCTOBER, row: 1, col: 3, seen: "Groceries" },
      { tab: OCTOBER, row: 1, col: 4, seen: "Lunch" },
      { tab: OCTOBER, row: 2, col: 3, seen: "Travel" },
    ]);
    const clear = (row: number, col: number) => ({ row, col, value: { kind: "clear" as const } });
    const at = (row: number) => ({ cells: [{ tab: OCTOBER, row }] });
    const back = [
      { undoes: TAKEN, why: "The first", ...at(1) },
      { undoes: OTHER, why: "The second", ...at(2) },
    ];
    const write = () => world.sheet.writeCells(world.october.sheetId, [clear(1, 3), clear(1, 4), clear(2, 3)]);
    return { ...world, grid, seen, back, write };
  }

  it("gives each its own Change, Why and mark, with one read before and one after", async () => {
    const { fakes, logged, seen, back, write, rows } = await two();
    await logged.takeBackEach(back, write, seen);
    expect(logged.refused()).toEqual([]);
    await logged.logUndone([TAKEN, OTHER]);
    const all = (await rows()).filter((r) => r.Kind !== "log made");
    expect(all.map((r) => [r.Kind, r.Row, r.Why, r.Change, r.Undoes])).toEqual([
      ["cell", "2", "The first", `${UNDO}-1`, TAKEN],
      ["cell", "2", "The first", `${UNDO}-1`, TAKEN],
      ["cell", "3", "The second", `${UNDO}-2`, OTHER],
      ["undo", "", UNDONE_WHOLE, `${UNDO}-1`, TAKEN],
      ["undo", "", UNDONE_WHOLE, `${UNDO}-2`, OTHER],
    ]);
    expect(fakes.sheet(FINANCE.id).reads.get(OCTOBER)).toBe(2);
  });

  it("keeps a change whole when one of its cells changed since, and takes the others back", async () => {
    const { logged, seen, back, write, rows, grid } = await two();
    grid[1]![4] = cell("Dinner");
    await logged.takeBackEach(back, write, seen);
    expect(logged.refused().map((r) => [r.row, r.column])).toEqual([[2, "Details"]]);
    expect(grid.slice(1).map((r) => r.slice(3, 5).map((c) => c.text))).toEqual([
      ["Groceries", "Dinner"],
      ["", ""],
    ]);
    expect((await rows()).filter((r) => r.Kind === "cell").map((r) => r.Undoes)).toEqual([OTHER]);
  });

  it("takes no two changes on one row, whose cells it couldn't tell apart", async () => {
    const { logged, seen, back, write, grid } = await two();
    const before = structuredClone(grid);
    const same = back.map((b) => ({ ...b, cells: back[0]!.cells }));
    await expect(logged.takeBackEach(same, write, seen)).rejects.toThrow("name one row");
    expect(grid).toEqual(before);
  });
});

describe("what reaches the marks", () => {
  it("is the app's undo and what carries it out, so no other route, run or tool can log one", () => {
    const allowed = ["src/app/server/undo.ts", "src/shared/undo/carry-out.ts", "src/shared/write-path/run.ts"];
    const naming = [...sourceFiles("src"), ...sourceFiles("scripts")].filter((f) =>
      /\b(takeBack|takeBackEach|logKept)\b/.test(readFileSync(join(REPO_ROOT, f), "utf8")),
    );
    expect(naming.sort()).toEqual(allowed);
    // And only the app carries one out: a tool that did would be an undo from the command line.
    const carriers = sourceFiles("src/tools").filter((f) =>
      /undo\/carry-out|UndoWriter/.test(readFileSync(join(REPO_ROOT, f), "utf8")),
    );
    expect(carriers).toEqual([]);
  });
});
