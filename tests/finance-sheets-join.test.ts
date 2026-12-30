// The joined view (#435): several years' finance sheets as one port. The two fake sheets share every tab number and
// every tab name but the month tabs', as a copied sheet may, so a write that went by the wrong one would land in the
// other year. Properties over random sheets are in property-finance-sheets-join.test.ts. Synthetic data only.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { OAuth2Client } from "google-auth-library";
import type { sheets_v4 } from "googleapis/build/src/apis/sheets/v4";
import { beforeEach, describe, expect, it } from "vitest";
import { fakePorts, type FakePorts } from "../src/sandbox/fakes/ports";
import { cell, FakeSheets, type SheetsPorts } from "../src/sandbox/fakes/sheets";
import { joinSheets } from "../src/shared/finance-sheets/join";
import { googleClients } from "../src/shared/google/clients";
import { Sheets } from "../src/shared/google/sheets";
import { bankLineSubjects } from "../src/shared/items/bank-lines";
import { formatKey } from "../src/shared/items/key";
import { groupLog, type LogGroups, parseLog } from "../src/shared/log/read";
import { LogStore } from "../src/shared/log/store";
import { EURO_MONEY } from "../src/shared/money";
import type { CellInfo, CellWrite } from "../src/shared/sheet-cells";
import { planUndo, type UndoPlan, undoReads } from "../src/shared/undo/plan";
import { adminOverwrite } from "../src/shared/write-path/admin-overwrite";
import { type LoggedPorts, withLog } from "../src/shared/write-path/run";
import { driveFileUrl } from "../src/tools/amazon-receipts/sheet-writes";
import { parseAliasTable } from "../src/tools/import-bank-statement/aliases";
import { LEDGER_HEADER, LEDGER_TAB } from "../src/tools/import-bank-statement/ledger";
import { validateManifest } from "../src/tools/receipts-inbox/manifest";
import { markNoReceipt } from "../src/tools/receipts-inbox/no-receipt";
import { type InboxRunResult, runFile } from "../src/tools/receipts-inbox/run";
import { startGoogleStandIn } from "./google-stand-in";
import { bankLine, cashLine, cellsOf, DECEMBER, fillYear, JANUARY } from "./helpers/finance-sheets";
import { DEMO_PERSON, DEMO_PROGRAM, demoContext, logRows, toolSpreadsheetIn } from "./helpers/log-rows";
import { fileEdges, sourceFiles, REPO_ROOT } from "./helpers/source-imports";

const text = (row: number, col: number, t: string): CellWrite => ({ row, col, value: { kind: "text", text: t } });

let y2026: FakeSheets;
let y2027: FakeSheets;
let view: SheetsPorts;
beforeEach(async () => {
  y2026 = await fillYear(new FakeSheets(), 2026, {
    month: 12,
    lines: [bankLine("28.12.2026", "Demo Market", "€38.27")],
    cash: [cashLine("29.12.2026", "Demo Bank", "€50.00", "CASH WITHDRAW", "", "€50.00")],
  });
  y2027 = await fillYear(new FakeSheets(), 2027, {
    month: 1,
    lines: [bankLine("04.01.2027", "Demo Bakery", "€4.20")],
    cash: [cashLine("05.01.2027", "Demo Bank", "€80.00", "CASH WITHDRAW", "", "€80.00")],
  });
  view = joinSheets([
    { year: 2027, sheets: y2027 },
    { year: 2026, sheets: y2026 },
  ]);
});

const numberOf = async (name: string, port = view): Promise<number> =>
  (await port.listTabs()).find((t) => t.title === name)!.sheetId;
const textAt = (sheets: FakeSheets, tab: string, row: number, col: number): string =>
  sheets.tab(tab).grid[row]?.[col]?.text ?? "";

describe("the tabs", () => {
  it("are the month tabs under their own titles and the others with their year, older sheet first", async () => {
    const tabs = await view.listTabs();
    expect(tabs.map((t) => t.title)).toEqual([
      "Template 2026",
      DECEMBER,
      "Cash 2026",
      "Reimbursements 2026",
      "Template 2027",
      JANUARY,
      "Cash 2027",
      "Reimbursements 2027",
    ]);
    expect(tabs.map((t) => t.index)).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    expect(tabs.filter((t) => t.hidden).map((t) => t.title)).toEqual(["Template 2026", "Template 2027"]);
  });

  it("have the same names and numbers when one sheet is open alone", async () => {
    const both = await view.listTabs();
    const pick = (t: { title: string; sheetId: number }) => [t.title, t.sheetId];
    const alone = await joinSheets([{ year: 2027, sheets: y2027 }]).listTabs();
    expect(alone.map(pick)).toEqual(both.slice(4).map(pick));
  });

  it("each have a number of their own, though both sheets use the same ones", async () => {
    expect(y2026.tabs.map((t) => t.sheetId)).toEqual(y2027.tabs.map((t) => t.sheetId));
    const numbers = (await view.listTabs()).map((t) => t.sheetId);
    expect(new Set(numbers).size).toBe(8);
    expect(numbers.every((n) => Number.isSafeInteger(n) && n < 0)).toBe(true);
  });

  it("are read again on each listTabs, so a new tab shows and can be read", async () => {
    await view.listTabs();
    await y2027.addMonth("(2) February 2027", [bankLine("01.02.2027", "Demo Books", "€3.00")]);
    expect((await view.readCells("(2) February 2027"))[1]![1]!.text).toBe("Demo Books");
    expect((await view.listTabs()).map((t) => t.title)).toContain("(2) February 2027");
  });
});

describe("a read", () => {
  it("reaches the sheet the tab is in, whole or as a range", async () => {
    expect((await view.readCells("Cash 2026"))[0]![0]!.text).toBe("29.12.2026");
    expect((await view.readCells("Cash 2027"))[0]![0]!.text).toBe("05.01.2027");
    expect((await view.readCells(DECEMBER, "B2:C2"))[0]!.map((c) => c.text)).toEqual(["Demo Market", "€38.27"]);
    expect((await view.readCells(JANUARY, "B2:C2"))[0]!.map((c) => c.text)).toEqual(["Demo Bakery", "€4.20"]);
  });

  it("of several tabs gives each under its name here, in the order asked, with one request to each sheet", async () => {
    const asked = ["Cash 2027", DECEMBER, "Cash 2026", JANUARY, "Cash 2027"];
    const one = [];
    for (const title of asked) one.push({ title, cells: await view.readCells(title) });
    const sent: string[][] = [];
    for (const sheets of [y2026, y2027]) {
      const readTabs = sheets.readTabs.bind(sheets);
      sheets.readTabs = async (titles) => (sent.push([...titles]), readTabs(titles));
    }

    expect(await view.readTabs(asked)).toEqual(one);
    expect(sent).toEqual([
      [DECEMBER, "Cash"],
      ["Cash", JANUARY, "Cash"],
    ]);

    sent.length = 0;
    expect((await view.readTabs(["Cash 2026"])).map((t) => t.title)).toEqual(["Cash 2026"]);
    expect(await view.readTabs([])).toEqual([]);
    expect(sent).toEqual([["Cash"]]);
  });

  it("of several tabs, one of them unknown or an old Import ledger, is refused as a read of that one is", async () => {
    await expect(view.readTabs([JANUARY, "Cash"])).rejects.toThrow('No open finance sheet has a tab named "Cash"');
    await expect(view.readTabs([JANUARY, LEDGER_TAB])).rejects.toThrow("The import record is in the tool spreadsheet");
    expect([...y2026.reads, ...y2027.reads]).toEqual([]);
  });

  it("of a dropdown gives the one of its own sheet", async () => {
    y2026.tab("Template").validation = { options: ["Old"], ranges: [{ startRow: 1, endRow: 9 }] };
    y2027.tab("Template").validation = { options: ["New"], ranges: [{ startRow: 1, endRow: 5 }] };
    expect((await view.readValidation("Template 2026", 3)).options).toEqual(["Old"]);
    expect((await view.readValidation("Template 2027", 3)).options).toEqual(["New"]);
  });

  it("of a name without its year is refused, never guessed, even with one sheet open", async () => {
    await expect(view.readCells("Cash")).rejects.toThrow('No open finance sheet has a tab named "Cash"');
    await expect(joinSheets([{ year: 2027, sheets: y2027 }]).readCells("Cash")).rejects.toThrow(/named "Cash"/);
    await expect(view.readValidation("Cash 2028", 3)).rejects.toThrow(/named "Cash 2028"/);
  });
});

describe("a cell write", () => {
  it.each([
    ["Cash 2026", "Cash", 2026],
    ["Cash 2027", "Cash", 2027],
    [DECEMBER, DECEMBER, 2026],
    [JANUARY, JANUARY, 2027],
  ])("to %s lands in its own sheet and leaves the other as it was", async (name, tab, year) => {
    const [mine, other] = year === 2026 ? [y2026, y2027] : [y2027, y2026];
    const before = cellsOf(other);
    await view.writeCells(await numberOf(name), [text(5, 6, "here")]);
    expect(textAt(mine, tab, 5, 6)).toBe("here");
    expect(mine.writes.map((w) => w.title)).toEqual([tab]);
    expect(other.writes).toEqual([]);
    expect(cellsOf(other)).toEqual(before);
  });

  it("by a number a sheet itself uses, or by none, is refused and writes nothing", async () => {
    for (const n of [...y2026.tabs.map((t) => t.sheetId), 0, undefined as unknown as number]) {
      await expect(view.writeCells(n, [text(5, 6, "x")])).rejects.toThrow(`has a tab with the number ${n}`);
    }
    expect([...y2026.writes, ...y2027.writes]).toEqual([]);
  });

  it("by a number another view over the same sheets gave lands in the same tab", async () => {
    const number = await numberOf("Cash 2027", joinSheets([{ year: 2027, sheets: y2027 }]));
    await view.writeCells(number, [text(5, 6, "here")]);
    expect(textAt(y2027, "Cash", 5, 6)).toBe("here");
    expect(y2026.writes).toEqual([]);
  });
});

describe("a batch", () => {
  const append = (sheetId: number, t: string): sheets_v4.Schema$Request => ({
    appendCells: {
      sheetId,
      rows: [{ values: [{ userEnteredValue: { stringValue: t } }] }],
      fields: "userEnteredValue",
    },
  });
  const update = (sheetId: number, t: string): sheets_v4.Schema$Request => ({
    updateCells: {
      start: { sheetId, rowIndex: 0, columnIndex: 6 },
      rows: [{ values: [{ userEnteredValue: { stringValue: t } }] }],
      fields: "userEnteredValue",
    },
  });
  const nothingWritten = () => expect([...y2026.batches, ...y2027.batches]).toEqual([]);

  it("of updateCells and appendCells for one sheet is passed on whole, and the caller's requests aren't changed", async () => {
    const [cash, january] = [await numberOf("Cash 2027"), await numberOf(JANUARY)];
    const clear = {
      updateCells: { range: { sheetId: january, startRowIndex: 1, endRowIndex: 2 }, fields: "userEnteredValue" },
    };
    const requests = [append(cash, "new line"), update(cash, "receipt"), clear];
    const asGiven = structuredClone(requests);
    await view.batchUpdate(requests);

    expect(requests).toEqual(asGiven);
    expect(y2027.batches).toHaveLength(1);
    expect(textAt(y2027, "Cash", 1, 0)).toBe("new line");
    expect(textAt(y2027, "Cash", 0, 6)).toBe("receipt");
    expect(textAt(y2027, JANUARY, 1, 1)).toBe("");
    expect(y2026.batches).toEqual([]);
  });

  it("for two sheets is refused, naming both, and writes nothing to either", async () => {
    const batch = [append(await numberOf("Cash 2027"), "a"), append(await numberOf("Cash 2026"), "b")];
    await expect(view.batchUpdate(batch)).rejects.toThrow("this one names 2026 and 2027");
    nothingWritten();
  });

  it("with any other request is refused by its name, and writes nothing", async () => {
    const cash = await numberOf("Cash 2027");
    const others: [string, sheets_v4.Schema$Request][] = [
      ["deleteSheet", { deleteSheet: { sheetId: cash } }],
      ["addSheet", { addSheet: { properties: { title: "New" } } }],
      ["duplicateSheet", { duplicateSheet: { sourceSheetId: cash } }],
      ["cutPaste", { cutPaste: { source: { sheetId: cash }, destination: { sheetId: cash } } }],
      ["deleteSheet with appendCells", { deleteSheet: { sheetId: 1 }, ...append(cash, "a") }],
      ["an empty request", {}],
      ["appendCells to a table", { appendCells: { ...append(cash, "a").appendCells, tableId: "table-1" } }],
    ];
    for (const [name, request] of others) {
      await expect(view.batchUpdate([append(cash, "first"), request]), name).rejects.toThrow(`don't take ${name}`);
    }
    nothingWritten();
  });

  it("with updateCells that names its tab twice, or not at all, is refused", async () => {
    const [c2026, c2027] = [await numberOf("Cash 2026"), await numberOf("Cash 2027")];
    const twice = { updateCells: { ...update(c2027, "a").updateCells, range: { sheetId: c2026 } } };
    await expect(view.batchUpdate([twice])).rejects.toThrow("one of the two");
    await expect(view.batchUpdate([{ updateCells: { fields: "*" } }])).rejects.toThrow("one of the two");
    await expect(view.batchUpdate([{ updateCells: { start: { rowIndex: 0 }, fields: "*" } }])).rejects.toThrow(
      "the number undefined",
    );
    nothingWritten();
  });

  it("that is empty does nothing, and adding a tab is refused by name", async () => {
    await view.batchUpdate([]);
    nothingWritten();
    await expect(view.addTab("(2) February 2027")).rejects.toThrow('don\'t take addTab ("(2) February 2027")');
    expect([...y2026.titles(), ...y2027.titles()]).not.toContain("(2) February 2027");
  });
});

describe("the old Import ledger tabs", () => {
  it("aren't in the list, and reading one by name is refused, pointing to the tool spreadsheet", async () => {
    expect(y2026.titles()).toContain(LEDGER_TAB);
    expect((await view.listTabs()).filter((t) => t.title.includes(LEDGER_TAB))).toEqual([]);
    await expect(view.readCells(LEDGER_TAB)).rejects.toThrow("The import record is in the tool spreadsheet");
    await expect(view.readValidation(LEDGER_TAB, 0)).rejects.toThrow("The import record is in the tool spreadsheet");
    await expect(view.readCells(`${LEDGER_TAB} 2027`)).rejects.toThrow(/No open finance sheet has a tab named/);
    expect(y2026.reads.get(LEDGER_TAB) ?? 0).toBe(0);
  });

  it("can't be written, by their own number or by the one the view would have made", async () => {
    const own = y2027.tab(LEDGER_TAB).sheetId;
    const made = (await numberOf("Cash 2027")) + y2027.tab("Cash").sheetId - own;
    for (const sheetId of [own, made]) {
      await expect(view.writeCells(sheetId, [text(5, 0, "x")])).rejects.toThrow(/has a tab with the number/);
      await expect(view.batchUpdate([{ appendCells: { sheetId, rows: [], fields: "*" } }])).rejects.toThrow(
        /has a tab with the number/,
      );
    }
    expect([...y2027.writes, ...y2027.batches]).toEqual([]);
  });
});

describe("a sheet the view can't trust", () => {
  it("with a month tab from another year is refused, naming both years and no ID", async () => {
    const swapped = joinSheets([{ year: 2027, sheets: y2026 }]);
    const refusal = `The finance sheet for 2027 has a month tab from 2026, "${DECEMBER}". Call support.`;
    await expect(swapped.listTabs()).rejects.toThrow(new Error(refusal));
    await expect(swapped.readCells("Cash 2027")).rejects.toThrow(refusal);
    await expect(swapped.writeCells(1, [text(0, 0, "x")])).rejects.toThrow(refusal);
    expect(y2026.writes).toEqual([]);
  });

  it("is refused for every later call once a listing finds such a tab", async () => {
    const cash = await numberOf("Cash 2026");
    await y2027.addMonth("(11) November 2026");
    await expect(view.listTabs()).rejects.toThrow(/for 2027 has a month tab from 2026/);
    await expect(view.writeCells(cash, [text(5, 6, "x")])).rejects.toThrow(/for 2027 has a month tab from 2026/);
    expect(y2026.writes).toEqual([]);
  });

  it("with a tab whose name and year would read as a month tab is refused", async () => {
    await y2027.addTab("(3) March");
    await expect(view.listTabs()).rejects.toThrow('The finance sheet for 2027 has a tab named "(3) March"');
  });

  it.each([-1, 2 ** 31, 1.5])("with a tab numbered %s is refused: it could be another year's", async (sheetId) => {
    const listed = await y2027.listTabs();
    y2027.listTabs = async () => [{ ...listed[0]!, sheetId }, ...listed.slice(1)];
    await expect(view.listTabs()).rejects.toThrow(`The finance sheet for 2027 has a tab with the number ${sheetId}`);
  });

  it("is refused when two sheets are for one year, when a year isn't one, and when there is none", () => {
    const twice = [
      { year: 2027, sheets: y2026 },
      { year: 2027, sheets: y2027 },
    ];
    expect(() => joinSheets(twice)).toThrow("Two finance sheets are open for 2027.");
    expect(() => joinSheets([{ year: 27, sheets: y2027 }])).toThrow(`"27" isn't a year.`);
    expect(() => joinSheets([])).toThrow("There is no open finance sheet to read.");
  });

  it("that can't be read fails the whole list: one year is never shown as if it were both", async () => {
    y2026.listTabs = async () => {
      throw new Error("Sheets is down");
    };
    await expect(view.listTabs()).rejects.toThrow("Sheets is down");
  });
});

const CHIP = { kind: "fileChip" as const, uri: driveFileUrl("scan-1") };
const FINANCE = { id: "demo-test-copy", isProduction: false, label: "the finance sheets" };

/** A logged run whose finance sheet is the view. The tool spreadsheet and the log open as they are. */
async function loggedRun(
  run?: string,
): Promise<{ fakes: FakePorts; ports: LoggedPorts; groups: () => Promise<LogGroups> }> {
  const fakes = fakePorts(DEMO_PROGRAM, { now: new Date("2027-01-06T09:00:00Z"), person: DEMO_PERSON });
  const { toolFolder, tool } = await toolSpreadsheetIn(fakes);
  const below = {
    ...fakes,
    openSheets: async (t: typeof FINANCE) => (t.id === FINANCE.id ? view : fakes.openSheets(t)),
  };
  const ports = withLog(below, demoContext(tool, run === undefined ? {} : { run }));
  const groups = async () => {
    const store = new LogStore({ drive: fakes.drive, openSpreadsheet: async (id) => fakes.sheet(id) }, tool.id);
    return groupLog(parseLog(await (await store.find(2027))!.read(), 2027));
  };
  expect(await logRows(fakes, toolFolder, 2027)).toEqual([]);
  return { fakes, ports, groups };
}

/** Plans the undo of every Change in the log from what the view shows now, as a run would. */
async function planFromView(port: SheetsPorts, groups: LogGroups): Promise<UndoPlan> {
  const changes = [...groups.changes.values()];
  const cells = new Map<string, CellInfo[][]>();
  const names = (await port.listTabs()).map((t) => t.title);
  for (const { tab } of undoReads(changes, groups).tabs) {
    if (names.includes(tab)) cells.set(tab, await port.readCells(tab));
  }
  return planUndo(changes, groups, {
    cells: (where, tab) => (where === "Finance sheet" ? (cells.get(tab) ?? null) : null),
    file: () => null,
    labels: () => null,
    labelId: () => null,
    testCopy: true,
    inboxes: [],
    folderGone: () => false,
    duplicatesTwice: () => false,
    monthFolder: () => true,
  });
}

describe("under withLog", () => {
  it("a write to 2027's Cash tab is logged as Cash 2027, and its undo clears that cell and not 2026's", async () => {
    // 2026's cell shows the same receipt, so an undo that looked there would find what it expects and clear it.
    await y2026.writeCells(y2026.tab("Cash").sheetId, [{ row: 0, col: 6, value: CHIP }]);
    const [before2026, before2027] = [cellsOf(y2026), cellsOf(y2027)];
    const { ports, groups } = await loggedRun();
    const sheets = await ports.openSheets(FINANCE);
    await sheets.writeCells(await numberOf("Cash 2027", sheets), [{ row: 0, col: 6, value: CHIP }]);
    expect(y2027.cellAt("Cash", 0, 6).chipUris).toEqual([CHIP.uri]);

    const log = await groups();
    expect(log.rows.filter((r) => r.kind === "cell").map((r) => [r.where, r.tab, r.row, r.column])).toEqual([
      ["Finance sheet", "Cash 2027", 1, "Receipt"],
    ]);

    const plan = await planFromView(sheets, log);
    expect(plan.kept).toEqual([]);
    expect(plan.steps).toMatchObject([{ kind: "cell", tab: "Cash 2027", row: 0, col: 6, value: { kind: "clear" } }]);

    const step = plan.steps[0]!;
    if (step.kind !== "cell" || !("text" in step.seen)) throw new Error("expected a cell read just now");
    const seen = adminOverwrite([{ tab: step.tab, row: step.row, col: step.col, seen: step.seen.text }]);
    const number = await numberOf(step.tab, sheets);
    await ports.under(
      "undo",
      "Undo",
      () => sheets.writeCells(number, [{ row: step.row, col: step.col, value: step.value }]),
      seen,
    );

    expect(ports.refused()).toEqual([]);
    expect(cellsOf(y2027)).toEqual(before2027);
    expect(cellsOf(y2026)).toEqual(before2026);
    expect((await groups()).rows.filter((r) => r.kind === "cell").map((r) => r.tab)).toEqual([
      "Cash 2027",
      "Cash 2027",
    ]);
  });

  it("a row an older version logged as plain Cash is kept, not undone in either year", async () => {
    const { ports, groups } = await loggedRun();
    const sheets = await ports.openSheets(FINANCE);
    await sheets.writeCells(await numberOf("Cash 2027", sheets), [{ row: 0, col: 6, value: CHIP }]);
    const old = groupLog((await groups()).rows.map((r) => (r.tab === "Cash 2027" ? { ...r, tab: "Cash" } : r)));

    const plan = await planFromView(sheets, old);
    expect(plan.steps).toEqual([]);
    expect(plan.kept.map((k) => k.reason.kind)).toEqual(["row not found"]);
  });

  it("the same cell written in both years is two targets, and an appended line is logged under its year", async () => {
    const { ports, groups } = await loggedRun();
    const sheets = await ports.openSheets(FINANCE);
    for (const year of [2026, 2027]) {
      await sheets.writeCells(await numberOf(`Cash ${year}`, sheets), [{ row: 0, col: 6, value: CHIP }]);
    }
    const rows = [{ values: [{ userEnteredValue: { stringValue: "06.01.2027" } }] }];
    await sheets.batchUpdate([
      { appendCells: { sheetId: await numberOf("Cash 2027", sheets), rows, fields: "userEnteredValue" } },
    ]);
    expect(ports.refused()).toEqual([]);
    const log = await groups();
    expect(new Set([...log.changes.values()].flatMap((c) => c.targets.map((t) => t.key))).size).toBe(3);
    expect(log.rows.filter((r) => r.kind === "row added").map((r) => [r.tab, r.row])).toEqual([["Cash 2027", 2]]);
    expect(textAt(y2027, "Cash", 1, 0)).toBe("06.01.2027");
    expect(y2026.tab("Cash").grid).toHaveLength(1);
  });
});

describe("markNoReceipt over the view", () => {
  it("marks rows in both sheets, each in its own", async () => {
    y2026.tab(DECEMBER).grid.push(bankLine("30.12.2026", "Demo Bank", "€4.40", "Bank Fees"));
    y2027.tab(JANUARY).grid.push(bankLine("05.01.2027", "Demo Bank", "€50.00", "CASH WITHDRAW"));
    const marks = await markNoReceipt(view, { dryRun: false });
    expect(marks.map((m) => [m.tab, m.rowIndex, m.reason])).toEqual([
      [DECEMBER, 2, "bank fee"],
      [JANUARY, 2, "cash withdrawal"],
    ]);
    expect([textAt(y2026, DECEMBER, 2, 4), textAt(y2026, DECEMBER, 2, 5)]).toEqual([
      "No receipt needed: bank fee",
      "N/A",
    ]);
    expect([textAt(y2027, JANUARY, 2, 4), textAt(y2027, JANUARY, 2, 5)]).toEqual([
      "No receipt needed: cash withdrawal",
      "N/A",
    ]);
  });
});

describe("runFile over the view", () => {
  const INBOX = ["2026 Demo Finances", "Demo test", "Receipts inbox"];
  const DECEMBER_FOLDER = ["2026 Demo Finances", "Demo test", "(12) December 2026 Receipts"];
  const JANUARY_FOLDER = ["2027 Demo Finances", "Demo test", "(1) January 2027 Receipts"];

  interface Filing {
    result: InboxRunResult;
    /** The folder path the scan is in afterwards. */
    isIn: (path: string[]) => boolean;
  }

  async function file(
    sheets: SheetsPorts,
    read: { vendor: string; amount: string; date: string; kind: "receipt" | "invoice" },
    importRecord?: () => Promise<CellInfo[][]>,
  ): Promise<Filing> {
    const { drive } = fakePorts(DEMO_PROGRAM);
    drive.addScan(drive.addPath(INBOX), "scan-1", "Scan 0001.pdf", "md5-1");
    const scan = { fileId: "scan-1", driveName: "Scan 0001.pdf", md5: "md5-1", localPath: "/demo/scan-1.pdf" };
    const result = await runFile(
      {
        sheets,
        drive,
        mergePdfs: async () => ({ pages: 1, md5: "none" }),
        log: () => undefined,
        ...(importRecord ? { importRecord } : {}),
      },
      {
        dryRun: false,
        manifest: validateManifest({ entries: [{ ...scan, status: "new", read: { ...read, paidBy: "card" } }] }),
        aliases: parseAliasTable({ vendors: [], credits: [], creditDefault: "PAYMENT" }),
        program: DEMO_PROGRAM,
        years: [2026],
        mergedDir: "/demo/merged",
        targets: {
          sheet: FINANCE,
          drive: { testFolder: "Demo test", isProduction: false, label: "test" },
          production: false,
        },
      },
    );
    return { result, isIn: (path) => drive.files.find((f) => f.id === "scan-1")!.folderId === drive.addPath(path) };
  }

  const invoice = { vendor: "Demo Telecom", amount: "€39.90", date: "20.12.2026", kind: "invoice" as const };
  const addMonthlyBill = () => {
    y2026.tab(DECEMBER).grid.push(bankLine("27.12.2026", "Demo Telecom", "€39.90"));
    y2027.tab(JANUARY).grid.push(bankLine("27.01.2027", "Demo Telecom", "€39.90"));
  };

  it("leaves an invoice that fits a line in each year to the admin, and writes nothing", async () => {
    addMonthlyBill();
    const { result, isIn } = await file(view, invoice);
    expect(result.filed).toEqual([]);
    expect(result.needsYou).toMatchObject([
      {
        kind: "ambiguous",
        candidates: [
          { tab: DECEMBER, rowIndex: 2 },
          { tab: JANUARY, rowIndex: 2 },
        ],
      },
    ]);
    expect(isIn(INBOX)).toBe(true);
    expect([...y2026.writes, ...y2027.writes]).toEqual([]);
  });

  it.each([
    ["2026's sheet", 2026, DECEMBER, DECEMBER_FOLDER],
    ["2027's sheet", 2027, JANUARY, JANUARY_FOLDER],
  ])(
    "files that invoice when it sees %s alone, as the raw sheet and as a view of one",
    async (_, year, tab, folder) => {
      addMonthlyBill();
      const sheets = year === 2026 ? y2026 : y2027;
      const raw = await fillYear(new FakeSheets(), year, { month: year === 2026 ? 12 : 1 });
      raw.tab(tab).grid = structuredClone(sheets.tab(tab).grid);
      for (const port of [raw, joinSheets([{ year, sheets }])]) {
        const { result, isIn } = await file(port, invoice);
        expect(result.filed.map((f) => f.row.tab)).toEqual([tab]);
        expect(isIn(folder)).toBe(true);
      }
    },
  );

  it("files a December receipt on its December line, into December's folder", async () => {
    const receipt = { vendor: "Demo Market", amount: "€38.27", date: "27.12.2026", kind: "receipt" as const };
    const before = cellsOf(y2027);
    const { result, isIn } = await file(view, receipt);
    expect(result.problems).toEqual([]);
    expect(result.manifest.entries[0]!.filed).toMatchObject({ tab: DECEMBER, row: 2 });
    expect(y2026.cellAt(DECEMBER, 1, 5).chipUris).toEqual([driveFileUrl("scan-1")]);
    expect(isIn(DECEMBER_FOLDER)).toBe(true);
    expect(cellsOf(y2027)).toEqual(before);
  });

  /** The tool spreadsheet's one import record: a line for each booking date, tab, vendor and time the card was used. */
  const recordOf =
    (...lines: [booked: string, tab: string, vendor: string, purchased: string][]) =>
    async (): Promise<CellInfo[][]> => [
      LEDGER_HEADER.map((h) => cell(h)),
      ...lines.map(([booked, tab, vendor, purchased]) =>
        ["fp", booked, "-€12.00", vendor, tab, "", "demo.csv", purchased].map((t) => cell(t)),
      ),
    ];

  it("tells two December lines of one amount apart by the import record, which holds both years", async () => {
    y2026
      .tab(DECEMBER)
      .grid.push(bankLine("29.12.2026", "Demo Books", "€12.00"), bankLine("30.12.2026", "Demo Books", "€12.00"));
    const receipt = { vendor: "Demo Books", amount: "€12.00", date: "28.12.2026", kind: "receipt" as const };
    const record = recordOf(
      ["29.12.2026", DECEMBER, "Demo Books", "27.12.2026 08:15"],
      ["30.12.2026", DECEMBER, "Demo Books", "28.12.2026 18:40"],
      ["04.01.2027", JANUARY, "Demo Bakery", "02.01.2027 09:00"],
    );
    const { result } = await file(view, receipt, record);
    expect(result.filed.map((f) => [f.row.tab, f.row.rowIndex, f.how])).toEqual([[DECEMBER, 3, "purchase-date"]]);
  });

  it("never gives a line of one year the date of a record line of the other", async () => {
    y2026.tab(DECEMBER).grid.push(bankLine("31.12.2026", "Demo Books", "€12.00"));
    y2027.tab(JANUARY).grid.push(bankLine("02.01.2027", "Demo Books", "€12.00"));
    const receipt = { vendor: "Demo Books", amount: "€12.00", date: "30.12.2026", kind: "receipt" as const };
    // January's line has no record of its own, and December's names January's date under December's tab.
    const record = recordOf(
      ["31.12.2026", DECEMBER, "Demo Books", "31.12.2026 08:15"],
      ["02.01.2027", DECEMBER, "Demo Books", "30.12.2026 18:40"],
    );
    const { result } = await file(view, receipt, record);
    expect(result.filed).toEqual([]);
    expect(result.needsYou.map((n) => n.kind)).toEqual(["ambiguous"]);
  });

  it("tells two years' lines apart by the import record only when the caller hands it over", async () => {
    // One amount and vendor, booked on 31.12 and on 02.01. The card was used for the second on 30.12.
    y2026.tab(DECEMBER).grid.push(bankLine("31.12.2026", "Demo Books", "€12.00"));
    y2027.tab(JANUARY).grid.push(bankLine("02.01.2027", "Demo Books", "€12.00"));
    const receipt = { vendor: "Demo Books", amount: "€12.00", date: "30.12.2026", kind: "receipt" as const };

    const without = await file(view, receipt);
    expect(without.result.needsYou.map((n) => n.kind)).toEqual(["ambiguous"]);
    expect(without.result.ledgerNote).toMatch(/^No Import ledger tab/);

    const record = recordOf(
      ["31.12.2026", DECEMBER, "Demo Books", "31.12.2026 08:15"],
      ["02.01.2027", JANUARY, "Demo Books", "30.12.2026 18:40"],
    );
    const { result, isIn } = await file(view, receipt, record);
    expect(result.filed.map((f) => [f.row.tab, f.how])).toEqual([[JANUARY, "purchase-date"]]);
    expect(isIn(JANUARY_FOLDER)).toBe(true);
    expect(y2026.writes).toEqual([]);
  });
});

describe("a bank line's item key", () => {
  it("differs for two equal lines, one in January 2026 and one in January 2027", async () => {
    const [a, b] = [new FakeSheets(), new FakeSheets()];
    await a.addMonth("(1) January 2026", [bankLine("05.01.2026", "Demo Bakery", "€4.20")]);
    // The second line's year is mistyped, so only the tab tells the two apart.
    await b.addMonth(JANUARY, [bankLine("05.01.2026", "Demo Bakery", "€4.20")]);
    const both = joinSheets([
      { year: 2026, sheets: a },
      { year: 2027, sheets: b },
    ]);
    const keys: string[] = [];
    for (const { title } of await both.listTabs()) {
      const [line] = bankLineSubjects(title, await both.readCells(title), EURO_MONEY);
      keys.push(formatKey({ kind: 1, subject: line!.subject!, fingerprint: null }));
    }
    expect(keys).toEqual(["1/row:(1) January 2026|05.01.2026|420|1", "1/row:(1) January 2027|05.01.2026|420|1"]);
  });
});

describe("over the real Sheets wrapper, on the Google stand-in", () => {
  it("reads and writes each year's own spreadsheet, by its ID, with Google's numbers", async () => {
    const standIn = await startGoogleStandIn({ driveName: "Demo drive" });
    try {
      const auth = new OAuth2Client({ clientId: "stand-in", clientSecret: "stand-in" });
      auth.setCredentials({ access_token: "stand-in-token", expiry_date: Date.now() + 3_600_000 });
      const open = (id: string) => new Sheets(auth, id, googleClients(auth, standIn.target).sheets);
      standIn.spreadsheets.add("sheet-2026", y2026);
      standIn.spreadsheets.add("sheet-2027", y2027);
      const real = joinSheets([
        { year: 2026, sheets: open("sheet-2026") },
        { year: 2027, sheets: open("sheet-2027") },
      ]);
      const before = cellsOf(y2026);

      const cash = await numberOf("Cash 2027", real);
      await real.writeCells(cash, [{ row: 0, col: 6, value: CHIP }]);
      const rows = [{ values: [{ userEnteredValue: { stringValue: "06.01.2027" } }] }];
      await real.batchUpdate([{ appendCells: { sheetId: cash, rows, fields: "userEnteredValue" } }]);

      expect((await real.readCells("Cash 2027")).map((r) => r[0]!.text)).toEqual(["05.01.2027", "06.01.2027"]);
      const cashTabs = await real.readTabs(["Cash 2027", "Cash 2026"]);
      expect(cashTabs.map((t) => [t.title, t.cells[0]![0]!.text])).toEqual([
        ["Cash 2027", "05.01.2027"],
        ["Cash 2026", "29.12.2026"],
      ]);
      expect((await real.readValidation(JANUARY, 3)).options).toContain("Bank Fees");
      expect(y2027.cellAt("Cash", 0, 6).chipUris).toEqual([CHIP.uri]);
      expect(cellsOf(y2026)).toEqual(before);
      const writes = standIn.requests.filter((r) => r.method === "POST").map((r) => r.path);
      expect(writes).toEqual(Array(2).fill("/v4/spreadsheets/sheet-2027:batchUpdate"));
      expect(standIn.refused).toEqual([]);
    } finally {
      await standIn.stop();
    }
  });
});

describe("the view's place in the code", () => {
  const VIEW = "src/shared/finance-sheets/join.ts";
  const OPENER = "src/shared/finance-sheets/open.ts";
  const importersOf = (file: string) =>
    [...fileEdges("src").edges, ...fileEdges("scripts").edges].filter((e) => e.to === file).map((e) => e.from);

  it("is made in one place, which only the app uses: no command-line tool reads two years at once", () => {
    // Type-only imports count too.
    expect(importersOf(VIEW)).toEqual([OPENER]);
    expect(importersOf(OPENER).sort()).toEqual([
      "src/app/server/app.ts",
      // The withdrawals of every open year: which of the years a line goes to.
      "src/app/server/cash-lines.ts",
      // The sentence that a finished year can't be changed.
      "src/app/server/finished-years.ts",
      "src/app/server/import-preview.ts",
      // The tabs of a finished year, to find the month to open.
      "src/app/server/open-month.ts",
      // These two take the error for no list alone, as months.ts does.
      "src/app/server/page-unread.ts",
      "src/app/server/receipts.ts",
      // A finished year's sheet, for reading.
      "src/app/server/routes/finished-years.ts",
      "src/app/server/routes/months.ts",
      "src/app/server/routes/setup.ts",
      // The type of the target with the opened months.
      "src/app/server/runs.ts",
      "src/app/server/work-ports.ts",
      // The type alone: the app hands it the open years.
      "src/tools/receipts-inbox/records.ts",
    ]);
  });

  it("is the app's one way to a finance sheet: nothing there takes the sheet config.json names", () => {
    const named = sourceFiles("src").filter(
      (f) =>
        f.startsWith("src/app/") &&
        /resolveSpreadsheet|\.testSpreadsheetId|\.spreadsheetId/.test(readFileSync(join(REPO_ROOT, f), "utf8")),
    );
    expect(named).toEqual([]);
  });

  it("and filing is handed no import record yet: only its own file names the reader, and the reading step and its run, which file nothing", () => {
    const named = [...sourceFiles("src"), ...sourceFiles("scripts")].filter((f) =>
      /\bimportRecord\b/.test(readFileSync(join(REPO_ROOT, f), "utf8")),
    );
    expect(named).toEqual(["bring-in", "reading-step", "run"].map((name) => `src/tools/receipts-inbox/${name}.ts`));
  });
});
