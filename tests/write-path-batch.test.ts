// The import's whole batch on the write path (#52b §2.5): a new month tab duplicated from Template and unhidden,
// the ledger made, a header fixed and rows appended, all logged first as one change, from a working copy of each
// tab the batch touches. A summarised tab (the Import ledger, #54 Q14 (a)) logs one row per batch, not one per
// cell. A filled target or an unhide of a tab the batch didn't add refuses the whole batch, before anything is
// logged or written. The requests have the shapes `planWrites` sends (sheet-plan.ts). On the fakes; synthetic
// data, any IBAN is DE00.

import type { sheets_v4 } from "googleapis/build/src/apis/sheets/v4";
import { describe, expect, it } from "vitest";
import type { SpreadsheetTarget } from "../src/shared/config";
import { EMPTY_CELL } from "../src/shared/sheet-cells";
import { withLog, WriteRefused } from "../src/shared/write-path/run";
import { supportRepair } from "../src/shared/write-path/support-repair";
import { fakePorts } from "../src/sandbox/fakes/ports";
import { cell, headerRow } from "../src/sandbox/fakes/sheets";
import { DEMO_PERSON, DEMO_PROGRAM, DEMO_RUN, demoContext, logRows, toolSpreadsheetIn } from "./helpers/log-rows";

type Request = sheets_v4.Schema$Request;

const FINANCE: SpreadsheetTarget = { id: "demo-test-copy", isProduction: false, label: "the test copy" };
const OCTOBER = "(10) October 2026";
const NOVEMBER = "(11) November 2026";
const LEDGER = "Import ledger";
const LEDGER_ID = 900;
const NOVEMBER_ID = 901;

const text = (t: string): sheets_v4.Schema$CellData => ({ userEnteredValue: { stringValue: t } });
/** A bank row as the import appends it: Date as a date serial, Amount as a number, both formatted. */
const bankRow = (serial: number, vendor: string, amount: number, details = ""): sheets_v4.Schema$RowData => ({
  values: [
    { userEnteredValue: { numberValue: serial }, userEnteredFormat: { numberFormat: { type: "DATE" } } },
    text(vendor),
    { userEnteredValue: { numberValue: amount }, userEnteredFormat: { numberFormat: { type: "CURRENCY" } } },
    text("Groceries"),
    text(details),
  ],
});
const ledgerLine = (n: number): sheets_v4.Schema$RowData => ({ values: [text(`fp-${n}`), text(NOVEMBER)] });

async function setUp() {
  const fakes = fakePorts(DEMO_PROGRAM, { now: new Date("2026-11-14T14:20:05.000Z"), person: DEMO_PERSON });
  const { toolFolder, tool } = await toolSpreadsheetIn(fakes);
  const finance = fakes.sheet(FINANCE.id);
  const template = await finance.addTab("Template", [headerRow()], { hidden: true });
  const october = await finance.addMonth(OCTOBER, [[cell("01.10.2026"), cell("Demo Bank"), cell("€4.40")]]);
  const logged = withLog(
    fakes,
    demoContext(tool, { via: "CLI import-bank-statement", why: "Import the bank export", summarise: [LEDGER] }),
  );
  const sheet = await logged.openSheets(FINANCE);
  return { fakes, toolFolder, logged, sheet, finance, template, october };
}

/** A first import's batch, as planWrites makes it: the ledger made, a new month tab, its rows, the ledger lines. */
function firstImport(templateId: number): Request[] {
  return [
    { addSheet: { properties: { sheetId: LEDGER_ID, title: LEDGER, hidden: true } } },
    {
      updateCells: {
        start: { sheetId: LEDGER_ID, rowIndex: 0, columnIndex: 0 },
        rows: [{ values: [text("Import start"), text("01.09.2026")] }, { values: [text("Fingerprint"), text("Tab")] }],
        fields: "userEnteredValue",
      },
    },
    {
      duplicateSheet: {
        sourceSheetId: templateId,
        insertSheetIndex: 2,
        newSheetId: NOVEMBER_ID,
        newSheetName: NOVEMBER,
      },
    },
    { updateSheetProperties: { properties: { sheetId: NOVEMBER_ID, hidden: false }, fields: "hidden" } },
    {
      appendCells: {
        sheetId: NOVEMBER_ID,
        rows: [bankRow(46330, "Demo Shop", 12.5), bankRow(46331, "Demo Market", 7.2)],
        fields: "userEnteredValue,userEnteredFormat.numberFormat",
      },
    },
    { appendCells: { sheetId: LEDGER_ID, rows: [ledgerLine(1), ledgerLine(2)], fields: "userEnteredValue" } },
  ];
}

describe("the import's batch: a first import", () => {
  it("logs the tabs added, each cell of each new row with its Template column, and the ledger as one row", async () => {
    const { fakes, toolFolder, sheet, template } = await setUp();

    await sheet.batchUpdate(firstImport(template.sheetId));

    const rows = (await logRows(fakes, toolFolder)).slice(1);
    expect(rows.map((r) => `${r.Kind} ${r.Tab}`)).toEqual([
      `tab added ${LEDGER}`,
      `tab added ${NOVEMBER}`,
      ...Array(10).fill(`row added ${NOVEMBER}`),
      `row added ${LEDGER}`,
    ]);
    expect(new Set(rows.map((r) => r.Change))).toEqual(new Set([`${DEMO_RUN}-1`]));
    const shop = rows.filter((r) => r.Tab === NOVEMBER && r.Row === "2");
    expect(shop[0]!["New value"]).toMatch(/^\d\d\.11\.2026$/);
    expect(shop.slice(1).map((r) => [r.Column, r["New value"]])).toEqual([
      ["Vendor", "Demo Shop"],
      ["Amount", "€12.50"],
      ["Category", "Groceries"],
      ["Details", ""],
    ]);
    expect(rows.at(-1)).toMatchObject({ Kind: "row added", Tab: LEDGER, "New value": "4 lines", Column: "" });
  });

  it("logs before it writes, and writes the whole batch", async () => {
    const { fakes, toolFolder, sheet, finance, template } = await setUp();

    await sheet.batchUpdate(firstImport(template.sheetId));

    const logId = (await fakes.drive.findSpreadsheet(toolFolder, "Log 2026"))!;
    const order = fakes.spreadsheets.journal.map((j) => j.id).filter((id) => id === logId || id === FINANCE.id);
    expect(order.at(-1)).toBe(FINANCE.id);
    expect(order.slice(0, -1).every((id) => id === logId)).toBe(true);
    expect(finance.tab(NOVEMBER).grid[1]![1]!.text).toBe("Demo Shop");
    expect(finance.tab(NOVEMBER).hidden).toBe(false);
    expect(finance.tab(LEDGER).grid).toHaveLength(4);
  });
});

describe("the import's batch: later imports", () => {
  it("into an existing tab, logs row added only, after its last filled row", async () => {
    const { fakes, toolFolder, sheet, october } = await setUp();
    const ledger = await fakes.sheet(FINANCE.id).addTab(LEDGER, [[cell("Import start")]], { hidden: true });

    await sheet.batchUpdate([
      {
        appendCells: { sheetId: october.sheetId, rows: [bankRow(46300, "Demo Shop", 3.1)], fields: "userEnteredValue" },
      },
      { appendCells: { sheetId: ledger.sheetId, rows: [ledgerLine(3)], fields: "userEnteredValue" } },
    ]);

    const rows = (await logRows(fakes, toolFolder)).slice(1);
    expect(rows.map((r) => r.Kind)).toEqual([...Array(5).fill("row added"), "row added"]);
    expect(rows[0]).toMatchObject({ Tab: OCTOBER, Row: "3", Column: "Date" });
    expect(rows.at(-1)).toMatchObject({ Tab: LEDGER, "New value": "1 line" });
  });

  it("logs a Reference header fix as one cell row", async () => {
    const { fakes, toolFolder, sheet, finance, october } = await setUp();
    finance.tab(OCTOBER).grid[0]![6] = cell("");

    await sheet.batchUpdate([
      {
        updateCells: {
          start: { sheetId: october.sheetId, rowIndex: 0, columnIndex: 6 },
          rows: [{ values: [text("Reference")] }],
          fields: "userEnteredValue",
        },
      },
    ]);

    const rows = (await logRows(fakes, toolFolder)).slice(1);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      Kind: "cell",
      Tab: OCTOBER,
      Row: "1",
      "Old value": "",
      "New value": "Reference",
      "New (exact)": "text:Reference",
    });
  });

  it("masks a synthetic IBAN in a Details cell", async () => {
    const { fakes, toolFolder, sheet, october } = await setUp();

    await sheet.batchUpdate([
      {
        appendCells: {
          sheetId: october.sheetId,
          rows: [bankRow(46300, "Demo Rent", 500, "SEPA to DE00123456789012345678")],
          fields: "userEnteredValue",
        },
      },
    ]);

    const details = (await logRows(fakes, toolFolder)).find((r) => r.Column === "Details")!;
    expect(details["New value"]).toBe("SEPA to …");
    expect(details.Masked).toBe("yes");
    expect(details["New (exact)"]).toBe("");
  });
});

describe("the import's batch: refusals, all or nothing", () => {
  it("refuses the whole batch when an updateCells target is filled, with nothing logged or written", async () => {
    const { fakes, toolFolder, sheet, logged, finance, october } = await setUp();
    const before = structuredClone(finance.tab(OCTOBER).grid);

    await expect(
      sheet.batchUpdate([
        {
          appendCells: {
            sheetId: october.sheetId,
            rows: [bankRow(46300, "Demo Shop", 3.1)],
            fields: "userEnteredValue",
          },
        },
        {
          updateCells: {
            start: { sheetId: october.sheetId, rowIndex: 1, columnIndex: 1 },
            rows: [{ values: [text("Another vendor")] }],
            fields: "userEnteredValue",
          },
        },
      ]),
    ).rejects.toThrow(/refused/);

    expect(await logRows(fakes, toolFolder)).toEqual([]);
    expect(finance.tab(OCTOBER).grid).toEqual(before);
    expect(logged.refused()).toEqual([
      { where: "Finance sheet", tab: OCTOBER, row: 2, column: "Vendor", reason: "filled" },
    ]);
  });

  it("takes a filled cell's own text again on the tool spreadsheet, logged as it is, and nowhere else", async () => {
    const { fakes, toolFolder, sheet, logged, october } = await setUp();
    const id = (await fakes.drive.findSpreadsheet(toolFolder, "Demo tool (test copy) – settings and state"))!;
    const { sheetId } = await fakes.sheet(id).addTab("Demo tab", [
      [cell("Key"), cell("Label")],
      [cell("demo-1"), cell("")],
    ]);
    const tool = await logged.openSheets({ id, isProduction: false, label: "the test tool spreadsheet" });
    const set = (tab: number, columnIndex: number, value: string): Request => ({
      updateCells: {
        start: { sheetId: tab, rowIndex: 1, columnIndex },
        rows: [{ values: [text(value)] }],
        fields: "userEnteredValue",
      },
    });

    await tool.batchUpdate([set(sheetId, 0, "demo-1"), set(sheetId, 1, "Later")]);

    const cells = (await logRows(fakes, toolFolder)).filter((r) => r.Kind === "cell");
    expect(cells.map((r) => [r.Column, r["Old value"], r["New value"]])).toEqual([
      ["Key", "demo-1", "demo-1"],
      ["Label", "", "Later"],
    ]);
    // Another text is still refused, with the whole batch, a space more too; so is the same text in the finance sheet.
    for (const other of ["demo-2", "demo-1 ", ""]) {
      await expect(tool.batchUpdate([set(sheetId, 0, other)]), other).rejects.toThrow(/refused/);
    }
    await expect(sheet.batchUpdate([set(october.sheetId, 1, "Demo Bank")])).rejects.toThrow(/refused/);

    // What isn't text would become it: a date, a number, a link and a Drive chip stay, though they show the same.
    const grid = fakes.sheet(id).tab("Demo tab").grid;
    for (const held of [
      cell("14.11.2026", { numberValue: 46340 }),
      cell("7", { numberValue: 7 }),
      cell("Receipt", { links: ["https://example.org/receipt"] }),
      cell("Receipt.pdf", { chipUris: ["https://drive.google.com/file/d/demo-file/view"] }),
    ]) {
      grid[1]![0] = held;
      await expect(tool.batchUpdate([set(sheetId, 0, held.text)]), held.text).rejects.toThrow(/refused/);
      expect(grid[1]![0]).toEqual(held);
    }
  });

  it("refuses an unhide of a tab the batch didn't add", async () => {
    const { fakes, toolFolder, sheet, finance, template } = await setUp();

    await expect(
      sheet.batchUpdate([
        { updateSheetProperties: { properties: { sheetId: template.sheetId, hidden: false }, fields: "hidden" } },
      ]),
    ).rejects.toThrow(/only for a tab the same batch added/);

    expect(await logRows(fakes, toolFolder)).toEqual([]);
    expect(finance.tab("Template").hidden).toBe(true);
  });

  it("still refuses a request the path doesn't take", async () => {
    const { sheet, october } = await setUp();
    await expect(sheet.batchUpdate([{ deleteSheet: { sheetId: october.sheetId } }])).rejects.toThrow(
      "The write path doesn't take deleteSheet",
    );
  });
});

describe("support's repair batch (#52c step 6b, Q-C1)", () => {
  const RECEIPT_NAME = "Demo Shop_€12.50_02.10.2026.pdf";
  const MOVE_WHY = "Repair: receipt name moved from Details to Receipt";

  /** October with one row (sheet row 2): a receipt name in Details, an amount stored as text, a stray in column I. */
  async function repairSetUp() {
    const fakes = fakePorts(DEMO_PROGRAM, { now: new Date("2026-11-14T14:20:05.000Z"), person: DEMO_PERSON });
    const { toolFolder, tool } = await toolSpreadsheetIn(fakes);
    const finance = fakes.sheet(FINANCE.id);
    const october = await finance.addMonth(OCTOBER, [
      [
        cell("02.10.2025"),
        cell("Demo Shop"),
        cell("12,50"),
        cell("Groceries"),
        cell(RECEIPT_NAME),
        EMPTY_CELL,
        EMPTY_CELL,
        EMPTY_CELL,
        cell("x"),
      ],
    ]);
    const logged = withLog(fakes, demoContext(tool, { via: "CLI tool-setup", why: "Repair the month tabs" }));
    const sheet = await logged.openSheets(FINANCE);
    const rows = async () => (await logRows(fakes, toolFolder)).filter((r) => r.Kind !== "log made");
    return { fakes, toolFolder, logged, sheet, finance, id: october.sheetId, rows };
  }
  const one = (sheetId: number, row: number, col: number): sheets_v4.Schema$GridRange => ({
    sheetId,
    startRowIndex: row,
    endRowIndex: row + 1,
    startColumnIndex: col,
    endColumnIndex: col + 1,
  });
  const cut = (sheetId: number): Request => ({
    cutPaste: {
      source: one(sheetId, 1, 4),
      destination: { sheetId, rowIndex: 1, columnIndex: 5 },
      pasteType: "PASTE_NORMAL",
    },
  });

  it("logs a cut as the source going empty and the destination taking its value, before the sheet changes", async () => {
    const { sheet, logged, finance, id, rows } = await repairSetUp();
    const atBatch: string[][] = [];
    const batch = finance.batchUpdate.bind(finance);
    finance.batchUpdate = async (requests) => {
      atBatch.push((await rows()).map((r) => r.Column ?? ""));
      return batch(requests);
    };

    await logged.under(
      "fix-move",
      MOVE_WHY,
      () => sheet.batchUpdate([cut(id)]),
      supportRepair([{ tab: OCTOBER, row: 1, col: 4, seen: RECEIPT_NAME }]),
    );

    expect(atBatch).toEqual([["Details", "Receipt"]]);
    expect(
      (await rows()).map((r) => [
        r.Kind,
        r.Row,
        r.Column,
        r["Old value"],
        r["New value"],
        r["Old (exact)"],
        r["New (exact)"],
        r.Change,
        r.Why,
      ]),
    ).toEqual([
      ["cell", "2", "Details", RECEIPT_NAME, "", `text:${RECEIPT_NAME}`, "empty", `${DEMO_RUN}-1`, MOVE_WHY],
      ["cell", "2", "Receipt", "", RECEIPT_NAME, "empty", `text:${RECEIPT_NAME}`, `${DEMO_RUN}-1`, MOVE_WHY],
    ]);
    expect(finance.cellAt(OCTOBER, 1, 4).text).toBe("");
    expect(finance.cellAt(OCTOBER, 1, 5).text).toBe(RECEIPT_NAME);
  });

  it("writes a number over a filled cell it names and pastes the amount format, logging old values and one format row", async () => {
    const { sheet, logged, id, rows } = await repairSetUp();

    await logged.under(
      "fix-amount",
      "Repair: amount stored as a number in the sheet's format",
      () =>
        sheet.batchUpdate([
          {
            updateCells: {
              start: { sheetId: id, rowIndex: 1, columnIndex: 2 },
              rows: [{ values: [{ userEnteredValue: { numberValue: 12.5 } }] }],
              fields: "userEnteredValue",
            },
          },
          { copyPaste: { source: one(id, 0, 2), destination: one(id, 1, 2), pasteType: "PASTE_FORMAT" } },
        ]),
      supportRepair([{ tab: OCTOBER, row: 1, col: 2, seen: "12,50" }]),
    );

    expect((await rows()).map((r) => [r.Column, r["Old value"], r["New value"], r.Change, r.Why])).toEqual([
      ["Amount", "12,50", "12.5", `${DEMO_RUN}-1`, "Repair: amount stored as a number in the sheet's format"],
      ["Amount", "12.5", "12.5", `${DEMO_RUN}-1`, "Amount format only"],
    ]);
  });

  it("clears a stray cell it names, logging the text it held", async () => {
    const { sheet, logged, finance, id, rows } = await repairSetUp();

    await logged.under(
      "fix-stray",
      "Repair: stray value outside the tab's columns cleared",
      () =>
        sheet.batchUpdate([
          {
            updateCells: {
              start: { sheetId: id, rowIndex: 1, columnIndex: 8 },
              rows: [{ values: [{}] }],
              fields: "userEnteredValue,chipRuns,textFormatRuns",
            },
          },
        ]),
      supportRepair([{ tab: OCTOBER, row: 1, col: 8, seen: "x" }]),
    );

    expect((await rows()).map((r) => [r.Column, r["Old value"], r["New value"], r["New (exact)"]])).toEqual([
      ["I", "x", "", "empty"],
    ]);
    expect(finance.cellAt(OCTOBER, 1, 8).text).toBe("");
  });

  it("refuses a cut of a filled cell the repair doesn't name, before anything is logged or written", async () => {
    const { sheet, logged, finance, id, rows } = await repairSetUp();
    const before = structuredClone(finance.tab(OCTOBER).grid);

    await expect(logged.under("fix-move", MOVE_WHY, () => sheet.batchUpdate([cut(id)]))).rejects.toBeInstanceOf(
      WriteRefused,
    );

    expect(await rows()).toEqual([]);
    expect(finance.tab(OCTOBER).grid).toEqual(before);
    expect(logged.refused()).toEqual([
      { where: "Finance sheet", tab: OCTOBER, row: 2, column: "Details", reason: "filled" },
    ]);
  });

  it("refuses a cell that changed since the repair looked", async () => {
    const { sheet, logged, id, rows } = await repairSetUp();

    await expect(
      logged.under(
        "fix-year",
        "Repair: year fixed to the tab's year",
        () =>
          sheet.batchUpdate([
            {
              updateCells: {
                start: { sheetId: id, rowIndex: 1, columnIndex: 0 },
                rows: [{ values: [text("02.10.2026")] }],
                fields: "userEnteredValue",
              },
            },
          ]),
        supportRepair([{ tab: OCTOBER, row: 1, col: 0, seen: "03.10.2025" }]),
      ),
    ).rejects.toThrow(/changed since you looked/);

    expect(await rows()).toEqual([]);
    expect(logged.refused().map((r) => r.reason)).toEqual(["changed since you looked"]);
  });

  /** Writes the row's Amount, or empties it with null, as one updateCells request. */
  const amount = (sheetId: number, value: number | null): Request => ({
    updateCells: {
      start: { sheetId, rowIndex: 1, columnIndex: 2 },
      rows: [{ values: [value === null ? {} : { userEnteredValue: { numberValue: value } }] }],
      fields: "userEnteredValue",
    },
  });

  it.each<[string, number, string, (id: number) => Request]>([
    ["a write", 2, "12,50", (id) => amount(id, 12.5)],
    ["a cut", 4, RECEIPT_NAME, cut],
    [
      "a format paste",
      2,
      "12,50",
      (id) => ({ copyPaste: { source: one(id, 0, 2), destination: one(id, 1, 2), pasteType: "PASTE_FORMAT" } }),
    ],
  ])("refuses %s of a cell that was emptied since the repair looked", async (_what, col, seen, request) => {
    const { sheet, logged, finance, id, rows } = await repairSetUp();
    finance.tab(OCTOBER).grid[1]![col] = EMPTY_CELL;
    const before = structuredClone(finance.tab(OCTOBER).grid);

    await expect(
      logged.under(
        "fix",
        "Repair",
        () => sheet.batchUpdate([request(id)]),
        supportRepair([{ tab: OCTOBER, row: 1, col, seen }]),
      ),
    ).rejects.toThrow(/changed since you looked/);

    expect(await rows()).toEqual([]);
    expect(finance.tab(OCTOBER).grid).toEqual(before);
  });

  it("fills a named cell that the same batch, or the run's own write before it, emptied", async () => {
    const repair = supportRepair([{ tab: OCTOBER, row: 1, col: 2, seen: "12,50" }]);
    const both = await repairSetUp();
    await both.logged.under(
      "fix",
      "Repair",
      () => both.sheet.batchUpdate([amount(both.id, null), amount(both.id, 12.5)]),
      repair,
    );
    const after = await repairSetUp();
    await after.logged.under(
      "fix",
      "Repair",
      async () => {
        await after.sheet.writeCells(after.id, [{ row: 1, col: 2, value: { kind: "clear" } }]);
        await after.sheet.batchUpdate([amount(after.id, 12.5)]);
      },
      repair,
    );
    for (const { finance, logged } of [both, after]) {
      expect(finance.cellAt(OCTOBER, 1, 2).numberValue).toBe(12.5);
      expect(logged.refused()).toEqual([]);
    }
  });

  it("refuses a cut or format paste wider than one cell, and any other paste type, before anything is logged", async () => {
    const { sheet, logged, finance, id, rows } = await repairSetUp();
    const before = structuredClone(finance.tab(OCTOBER).grid);
    const repair = supportRepair([{ tab: OCTOBER, row: 1, col: 4, seen: RECEIPT_NAME }]);
    const wide = { ...one(id, 1, 4), endRowIndex: 3 };

    for (const request of [
      {
        cutPaste: {
          source: wide,
          destination: { sheetId: id, rowIndex: 1, columnIndex: 5 },
          pasteType: "PASTE_NORMAL",
        },
      },
      {
        cutPaste: {
          source: one(id, 1, 4),
          destination: { sheetId: id, rowIndex: 1, columnIndex: 5 },
          pasteType: "PASTE_VALUES",
        },
      },
      {
        copyPaste: {
          source: one(id, 0, 2),
          destination: { ...one(id, 1, 2), endColumnIndex: 4 },
          pasteType: "PASTE_FORMAT",
        },
      },
      { copyPaste: { source: one(id, 0, 2), destination: one(id, 1, 2), pasteType: "PASTE_NORMAL" } },
    ] satisfies Request[]) {
      await expect(logged.under("fix", MOVE_WHY, () => sheet.batchUpdate([request]), repair)).rejects.toThrow(
        /one cell|PASTE_FORMAT|PASTE_NORMAL/,
      );
    }

    expect(await rows()).toEqual([]);
    expect(finance.tab(OCTOBER).grid).toEqual(before);
  });
});
