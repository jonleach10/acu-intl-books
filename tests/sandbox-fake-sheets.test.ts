import type { sheets_v4 } from "googleapis/build/src/apis/sheets/v4";
import { describe, expect, it } from "vitest";
import { buildUpdateCellsRequest, type CellWrite, type Sheets } from "../src/shared/google/sheets";
import { FakeSheets, cell } from "../src/sandbox/fakes/sheets";
import { toSheetsSerial } from "../src/shared/dates";
import { formatMoney } from "../src/shared/money";
import { EMPTY_CELL, isCellEmpty } from "../src/shared/sheet-cells";

// The one fake sheet: tabs from row specs (the receipt tools' tests) and tabs added with addTab (the
// import's tests) live in one place, and every port method reads and writes the same tabs.

const JULY = "(7) July 2026";

describe("FakeSheets", () => {
  it("appends after the last row with data, as Google documents, and a space is data", async () => {
    const sheets = new FakeSheets();
    const tab = await sheets.addTab("Sheet1", [[cell(" ")], [cell("")]]);
    const rows = [{ values: [{ userEnteredValue: { stringValue: "x" } }] }];
    await sheets.batchUpdate([{ appendCells: { sheetId: tab.sheetId, rows, fields: "userEnteredValue" } }]);
    expect(sheets.tab("Sheet1").grid.map((r) => r[0]!.text)).toEqual([" ", "x"]);
  });

  it("applies an import's batchUpdate to a tab made from row specs", async () => {
    const sheets = new FakeSheets({ [JULY]: [{ date: "01.07.2026", vendor: "Shop A", amount: "€5.00" }] });
    const [tab] = await sheets.listTabs();

    await sheets.batchUpdate([
      {
        appendCells: {
          sheetId: tab!.sheetId,
          rows: [
            {
              values: [
                { userEnteredValue: { stringValue: "02.07.2026" } },
                { userEnteredValue: { stringValue: "Shop B" } },
              ],
            },
          ],
          fields: "userEnteredValue",
        },
      },
    ]);

    const grid = await sheets.readCells(JULY);
    expect(grid.map((row) => row.slice(0, 2).map((c) => c.text))).toEqual([
      ["Date", "Vendor"],
      ["01.07.2026", "Shop A"],
      ["02.07.2026", "Shop B"],
    ]);
  });

  it("writes every kind of cell value, clearing a cell and entering a number included", async () => {
    const sheets = new FakeSheets({ [JULY]: [{ vendor: "Shop A", category: "Groceries" }] });
    const [tab] = await sheets.listTabs();

    await sheets.writeCells(tab!.sheetId, [
      { row: 1, col: 3, value: { kind: "clear" } },
      { row: 1, col: 2, value: { kind: "number", value: 12.5 } },
    ]);

    const row = (await sheets.readCells(JULY))[1]!;
    expect(row[3]).toEqual({ text: "", links: [], chipUris: [], numberValue: null });
    expect(row[2]).toEqual({ text: "12.5", links: [], chipUris: [], numberValue: 12.5 });
  });

  it("writes below the last row of a tab, as the sheet's empty rows take writes", async () => {
    const sheets = new FakeSheets();
    sheets.addTab("Notes", []);
    const [tab] = await sheets.listTabs();

    await sheets.writeCells(tab!.sheetId, [{ row: 1, col: 1, value: { kind: "text", text: "Ready" } }]);

    expect((await sheets.readCells("Notes")).map((r) => r.map((c) => c.text))).toEqual([
      ["", ""],
      ["", "Ready"],
    ]);
  });

  it("adds an empty tab through the port's addTab and refuses a title already taken", async () => {
    const sheets = new FakeSheets({ [JULY]: [] });
    const port: Pick<Sheets, "addTab" | "readCells"> = sheets;

    const added = await port.addTab("Notes");

    expect(added).toMatchObject({ sheetId: 2, title: "Notes", index: 1 });
    expect(await port.readCells("Notes")).toEqual([]);
    await expect(port.addTab(JULY)).rejects.toThrow(`A sheet named "${JULY}" already exists`);
  });
});

const texts = (grid: readonly (readonly { text: string }[])[]) => grid.map((r) => r.map((c) => c.text));

/** One cell of a tab, as a range. */
const one = (sheetId: number, row: number, col: number): sheets_v4.Schema$GridRange => ({
  sheetId,
  startRowIndex: row,
  endRowIndex: row + 1,
  startColumnIndex: col,
  endColumnIndex: col + 1,
});

const DATE = { type: "DATE", pattern: "dd.mm.yyyy" };
const CURRENCY = { type: "CURRENCY", pattern: '"€"#,##0.00' };

/** A July tab with one row as the bank import appends it: Date and Amount as formatted numbers. */
async function importedJuly(dateSerial: number, euros: number): Promise<FakeSheets> {
  const sheets = new FakeSheets();
  const tab = await sheets.addMonth(JULY);
  await sheets.batchUpdate([
    {
      appendCells: {
        sheetId: tab.sheetId,
        fields: "userEnteredValue,userEnteredFormat.numberFormat",
        rows: [
          {
            values: [
              { userEnteredValue: { numberValue: dateSerial }, userEnteredFormat: { numberFormat: DATE } },
              { userEnteredValue: { stringValue: "Shop A" } },
              { userEnteredValue: { numberValue: euros }, userEnteredFormat: { numberFormat: CURRENCY } },
              { userEnteredValue: { stringValue: "Groceries" } },
            ],
          },
        ],
      },
    },
  ]);
  return sheets;
}

describe("FakeSheets takes every kind of batchUpdate", () => {
  it("inserts a column, and moves what is right of it", async () => {
    const sheets = new FakeSheets();
    const { sheetId } = await sheets.addMonth(JULY, [
      [cell("08.07.2026"), cell("Shop A"), cell("€5.00", 5), cell("Groceries"), cell("Note"), EMPTY_CELL, cell("R-1")],
    ]);

    await sheets.batchUpdate([
      {
        insertDimension: {
          range: { sheetId, dimension: "COLUMNS", startIndex: 4, endIndex: 5 },
          inheritFromBefore: true,
        },
      },
      {
        updateCells: {
          start: { sheetId, rowIndex: 0, columnIndex: 4 },
          rows: [{ values: [{ userEnteredValue: { stringValue: "Tag" } }] }],
          fields: "userEnteredValue",
        },
      },
    ]);

    expect(texts(await sheets.readCells(JULY))).toEqual([
      ["Date", "Vendor", "Amount", "Category", "Tag", "Details", "Receipt", "Reference"],
      ["08.07.2026", "Shop A", "€5.00", "Groceries", "", "Note", "", "R-1"],
    ]);
  });

  it("pastes a money format, and the amount shows in it", async () => {
    const sheets = new FakeSheets();
    const { sheetId } = await sheets.addMonth(JULY, [
      [cell("08.07.2026"), cell("Shop A"), cell("€5.00", 5), cell("Groceries"), cell(""), EMPTY_CELL, cell("")],
      [cell("09.07.2026"), cell("Shop B"), cell("14.70", 14.7), cell("Groceries"), cell(""), EMPTY_CELL, cell("")],
    ]);

    await sheets.batchUpdate([
      {
        copyPaste: { source: one(sheetId, 1, 2), destination: one(sheetId, 2, 2), pasteType: "PASTE_FORMAT" },
      },
    ]);

    expect(sheets.cellAt(JULY, 2, 2)).toMatchObject({ text: "€14.70", numberValue: 14.7 });
  });

  it("cuts a cell and pastes it in another", async () => {
    const sheets = new FakeSheets();
    const { sheetId } = await sheets.addMonth(JULY, [
      [
        cell("08.07.2026"),
        cell("Shop A"),
        cell("€5.00", 5),
        cell("Groceries"),
        cell("ShopA_€5.00_08.07.2026.pdf"),
        EMPTY_CELL,
        cell(""),
      ],
    ]);

    await sheets.batchUpdate([
      {
        cutPaste: {
          source: one(sheetId, 1, 4),
          destination: { sheetId, rowIndex: 1, columnIndex: 5 },
          pasteType: "PASTE_NORMAL",
        },
      },
    ]);

    expect(texts(await sheets.readCells(JULY))[1]!.slice(4, 6)).toEqual(["", "ShopA_€5.00_08.07.2026.pdf"]);
  });

  it("duplicates a tab, deletes rows from each copy, bottom up, and renames the source", async () => {
    const sheets = new FakeSheets();
    const source = await sheets.addTab("All 2026", [
      [cell("Date"), cell("Vendor")],
      [cell("July")],
      [cell("08.07.2026"), cell("Shop A")],
      [cell("09.07.2026"), cell("Shop B")],
      [cell("August")],
      [cell("03.08.2026"), cell("Shop C")],
    ]);
    const copy = (newSheetId: number, newSheetName: string, insertSheetIndex: number): sheets_v4.Schema$Request => ({
      duplicateSheet: { sourceSheetId: source.sheetId, insertSheetIndex, newSheetId, newSheetName },
    });
    const without = (sheetId: number, startIndex: number, endIndex: number): sheets_v4.Schema$Request => ({
      deleteDimension: { range: { sheetId, dimension: "ROWS", startIndex, endIndex } },
    });

    await sheets.batchUpdate([copy(1000, JULY, 1), without(1000, 4, 6), without(1000, 1, 2)]);
    await sheets.batchUpdate([copy(1001, "(8) August 2026", 2), without(1001, 1, 5)]);
    const properties = { sheetId: source.sheetId, title: "Archive – all 2026" };
    await sheets.batchUpdate([{ updateSheetProperties: { properties, fields: "title" } }]);

    expect(sheets.titles()).toEqual(["Archive – all 2026", JULY, "(8) August 2026"]);
    expect(texts(await sheets.readCells(JULY))).toEqual([
      ["Date", "Vendor"],
      ["08.07.2026", "Shop A"],
      ["09.07.2026", "Shop B"],
    ]);
    expect(texts(await sheets.readCells("(8) August 2026"))).toEqual([
      ["Date", "Vendor"],
      ["03.08.2026", "Shop C"],
    ]);
  });

  it("clears a tab's contents over its whole range, deletes a tab and shows a copy of a hidden one", async () => {
    const sheets = new FakeSheets();
    const cash = await sheets.addTab("Cash", [
      [cell("Date"), cell("Amount")],
      [cell("01.07.2026"), cell("€20.00", 20)],
    ]);
    const july = await sheets.addTab(JULY, [[cell("Date")]]);
    const template = await sheets.addTab("Template", [[cell("Date"), cell("Vendor")]], { hidden: true });
    const january = { newSheetId: 9, newSheetName: "(1) January 2026", insertSheetIndex: 0 };

    await sheets.batchUpdate([
      { updateCells: { range: { sheetId: cash.sheetId }, fields: "userEnteredValue,chipRuns,textFormatRuns,note" } },
      { deleteSheet: { sheetId: july.sheetId } },
      { duplicateSheet: { sourceSheetId: template.sheetId, ...january } },
      { updateSheetProperties: { properties: { sheetId: 9, hidden: false }, fields: "hidden" } },
    ]);

    expect(sheets.titles()).toEqual(["(1) January 2026", "Cash", "Template"]);
    expect((await sheets.readCells("Cash")).flat().every(isCellEmpty)).toBe(true);
    expect(texts(await sheets.readCells("(1) January 2026"))).toEqual([["Date", "Vendor"]]);
    expect(sheets.tab("(1) January 2026").hidden).toBe(false);
  });

  it("sets a Category dropdown with setDataValidation, as demo:setup sends it, and adds a range under the same options", async () => {
    const sheets = new FakeSheets();
    await sheets.batchUpdate([{ addSheet: { properties: { sheetId: 7, title: JULY } } }]);
    const rule = (options: string[]): sheets_v4.Schema$DataValidationRule => ({
      condition: { type: "ONE_OF_LIST", values: options.map((o) => ({ userEnteredValue: o })) },
      strict: true,
      showCustomUi: true,
    });
    const range = (startRowIndex: number, endRowIndex: number): sheets_v4.Schema$GridRange => ({
      sheetId: 7,
      startRowIndex,
      endRowIndex,
      startColumnIndex: 3,
      endColumnIndex: 4,
    });

    expect(await sheets.readValidation(JULY)).toEqual({ options: [], ranges: [] });
    await sheets.batchUpdate([{ setDataValidation: { range: range(1, 50), rule: rule(["Groceries", "Rent"]) } }]);
    await sheets.batchUpdate([{ setDataValidation: { range: range(60, 70), rule: rule(["Groceries", "Rent"]) } }]);

    expect(await sheets.readValidation(JULY)).toEqual({
      options: ["Groceries", "Rent"],
      ranges: [
        { startRow: 1, endRow: 50 },
        { startRow: 60, endRow: 70 },
      ],
    });
    await sheets.batchUpdate([{ setDataValidation: { range: range(1, 10), rule: rule(["Travel"]) } }]);
    expect(await sheets.readValidation(JULY)).toEqual({ options: ["Travel"], ranges: [{ startRow: 1, endRow: 10 }] });
  });

  it("refuses a dropdown over more than one column, or with no end row", async () => {
    const sheets = new FakeSheets();
    await sheets.batchUpdate([{ addSheet: { properties: { sheetId: 7, title: JULY } } }]);
    const condition = { type: "ONE_OF_LIST", values: [{ userEnteredValue: "Rent" }] };

    await expect(
      sheets.batchUpdate([
        {
          setDataValidation: {
            range: { sheetId: 7, startRowIndex: 1, endRowIndex: 9, startColumnIndex: 3, endColumnIndex: 5 },
            rule: { condition },
          },
        },
      ]),
    ).rejects.toThrow(/one column/);
    await expect(
      sheets.batchUpdate([
        {
          setDataValidation: {
            range: { sheetId: 7, startRowIndex: 1, startColumnIndex: 3, endColumnIndex: 4 },
            rule: { condition },
          },
        },
      ]),
    ).rejects.toThrow(/end row/);
  });

  it("refuses a request no tool sends by name and leaves the sheet as it was", async () => {
    const sheets = new FakeSheets({ [JULY]: [{ vendor: "Shop A" }] });
    const [tab] = await sheets.listTabs();
    const before = await sheets.readCells(JULY);

    await expect(
      sheets.batchUpdate([
        {
          updateCells: {
            start: { sheetId: tab!.sheetId, rowIndex: 1, columnIndex: 1 },
            rows: [{ values: [{ userEnteredValue: { stringValue: "Shop B" } }] }],
            fields: "userEnteredValue",
          },
        },
        { setDataValidation: { range: { sheetId: tab!.sheetId }, rule: { condition: { type: "BOOLEAN" } } } },
      ]),
    ).rejects.toThrow(/setDataValidation/);
    await expect(
      sheets.batchUpdate([
        {
          updateDimensionProperties: {
            range: { sheetId: tab!.sheetId, dimension: "COLUMNS", startIndex: 0, endIndex: 1 },
            properties: { pixelSize: 130 },
            fields: "pixelSize",
          },
        },
      ]),
    ).rejects.toThrow(/updateDimensionProperties/);
    expect(await sheets.readCells(JULY)).toEqual(before);
  });

  it("leaves every tab as it was when a batch of every kind of write fails at its end", async () => {
    const sheets = new FakeSheets({ [JULY]: [{ date: "08.07.2026", vendor: "Shop A", amount: "€5.00" }], Cash: [] });
    const [tab] = await sheets.listTabs();
    const sheetId = tab!.sheetId;
    const area = { sheetId, startRowIndex: 1, endRowIndex: 2, startColumnIndex: 0, endColumnIndex: 3 };
    const rows = [{ values: [{ userEnteredValue: { stringValue: "Shop B" } }] }];
    const before = structuredClone(sheets.tabs);

    await expect(
      sheets.batchUpdate([
        { updateCells: { start: { sheetId, rowIndex: 1, columnIndex: 1 }, rows, fields: "userEnteredValue" } },
        { updateCells: { range: area, fields: "userEnteredFormat" } },
        { appendCells: { sheetId, rows, fields: "userEnteredValue" } },
        { copyPaste: { source: area, destination: { ...area, startRowIndex: 4, endRowIndex: 5 } } },
        { cutPaste: { source: area, destination: { sheetId, rowIndex: 6, columnIndex: 0 } } },
        { insertDimension: { range: { sheetId, dimension: "ROWS", startIndex: 1, endIndex: 2 } } },
        { insertDimension: { range: { sheetId, dimension: "COLUMNS", startIndex: 1, endIndex: 2 } } },
        { deleteDimension: { range: { sheetId, dimension: "ROWS", startIndex: 0, endIndex: 1 } } },
        { deleteDimension: { range: { sheetId, dimension: "COLUMNS", startIndex: 0, endIndex: 1 } } },
        {
          setDataValidation: {
            range: { sheetId, startRowIndex: 1, endRowIndex: 9, startColumnIndex: 3, endColumnIndex: 4 },
            rule: { condition: { type: "ONE_OF_LIST", values: [{ userEnteredValue: "Books" }] } },
          },
        },
        { duplicateSheet: { sourceSheetId: sheetId, newSheetId: 901, newSheetName: "Copy" } },
        { addSheet: { properties: { sheetId: 902, title: "New" } } },
        { updateSheetProperties: { properties: { sheetId, hidden: true, title: "Renamed" }, fields: "hidden,title" } },
        { deleteSheet: { sheetId: 901 } },
        { deleteSheet: { sheetId: 999 } },
      ]),
    ).rejects.toThrow("No sheet 999");
    expect(sheets.tabs).toEqual(before);
  });
});

describe("a number written into a formatted cell keeps the cell's format", () => {
  it("writeCells number into an imported amount shows it as money", async () => {
    const sheets = await importedJuly(toSheetsSerial({ year: 2026, month: 7, day: 8 }), 10);
    const [tab] = await sheets.listTabs();
    expect((await sheets.readCells(JULY))[1]![2]!.text).toBe("€10.00");

    await sheets.writeCells(tab!.sheetId, [{ row: 1, col: 2, value: { kind: "number", value: 12.5 } }]);

    expect((await sheets.readCells(JULY))[1]![2]).toMatchObject({ text: "€12.50", numberValue: 12.5 });
  });

  it("a batch's number into an imported date shows it as a date", async () => {
    const sheets = await importedJuly(toSheetsSerial({ year: 2025, month: 7, day: 8 }), 5);
    const [tab] = await sheets.listTabs();
    expect((await sheets.readCells(JULY))[1]![0]!.text).toBe("08.07.2025");
    const value = { kind: "number", value: toSheetsSerial({ year: 2026, month: 7, day: 8 }) } as const;

    await sheets.batchUpdate([buildUpdateCellsRequest(tab!.sheetId, { row: 1, col: 0, value })]);

    expect((await sheets.readCells(JULY))[1]![0]!.text).toBe("08.07.2026");
  });

  it("a format-only write changes how a number shows and keeps the number", async () => {
    const sheets = new FakeSheets({ [JULY]: [{ vendor: "Shop A" }] });
    const [tab] = await sheets.listTabs();
    await sheets.writeCells(tab!.sheetId, [{ row: 1, col: 2, value: { kind: "number", value: 234.5 } }]);
    expect((await sheets.readCells(JULY))[1]![2]!.text).toBe("234.5");

    await sheets.batchUpdate([
      {
        updateCells: {
          start: { sheetId: tab!.sheetId, rowIndex: 1, columnIndex: 2 },
          rows: [{ values: [{ userEnteredFormat: { numberFormat: CURRENCY } }] }],
          fields: "userEnteredFormat.numberFormat",
        },
      },
    ]);

    expect((await sheets.readCells(JULY))[1]![2]).toMatchObject({ text: "€234.50", numberValue: 234.5 });
  });
});

describe("a write through batchUpdate and through writeCells", () => {
  const writes: CellWrite[] = [
    { row: 1, col: 5, value: { kind: "hyperlink", url: "https://drive.google.com/file/d/f1/view", label: "Receipt" } },
    { row: 1, col: 5, value: { kind: "fileChip", uri: "https://drive.google.com/file/d/f2/view" } },
    { row: 1, col: 1, value: { kind: "text", text: "Shop B" } },
    { row: 1, col: 2, value: { kind: "number", value: 12.5 } },
    { row: 1, col: 1, value: { kind: "clear" } },
  ];

  it.each(writes)("leaves the same cell for a $value.kind", async (write) => {
    const viaWriteCells = new FakeSheets({ [JULY]: [{ vendor: "Shop A" }] });
    const viaBatch = new FakeSheets({ [JULY]: [{ vendor: "Shop A" }] });
    const [tab] = await viaBatch.listTabs();

    await viaWriteCells.writeCells(tab!.sheetId, [write]);
    await viaBatch.batchUpdate([buildUpdateCellsRequest(tab!.sheetId, write)]);

    expect((await viaBatch.readCells(JULY))[1]![write.col]).toEqual(
      (await viaWriteCells.readCells(JULY))[1]![write.col],
    );
  });
});

describe("a CURRENCY amount of a thousand euros or more", () => {
  it.each([145000, -145000, 123456789])(
    "shows %i cents with a thousands separator, as the sheet shows it",
    async (cents) => {
      const sheets = new FakeSheets();
      const tab = await sheets.addMonth(JULY);
      const amount: sheets_v4.Schema$CellData = {
        userEnteredValue: { numberValue: cents / 100 },
        userEnteredFormat: { numberFormat: CURRENCY },
      };

      await sheets.batchUpdate([
        {
          appendCells: {
            sheetId: tab.sheetId,
            fields: "userEnteredValue,userEnteredFormat.numberFormat",
            rows: [
              {
                values: [
                  { userEnteredValue: { stringValue: "01.07.2026" } },
                  { userEnteredValue: { stringValue: "Landlord" } },
                  amount,
                ],
              },
            ],
          },
        },
      ]);

      expect((await sheets.readCells(JULY))[1]![2]!.text).toBe(formatMoney(cents));
    },
  );
});

/** A cell, and every list or object in it, whatever fields a cell gets later. */
const partsOf = (c: object): object[] => [c, ...Object.values(c).filter((v) => typeof v === "object" && v !== null)];

describe("readTabs", () => {
  it("gives each tab asked for as readCells does, in the order asked, counting a read of each", async () => {
    const sheets = new FakeSheets({ [JULY]: [{ vendor: "Shop A" }], Cash: [] });
    await sheets.addTab("Ragged", [[cell("a")], [cell("b"), cell("c")]]);
    const one = [];
    for (const title of ["Ragged", JULY]) one.push({ title, cells: await sheets.readCells(title) });

    const read = await sheets.readTabs(["Ragged", JULY]);

    expect(read).toEqual(one);
    expect(Object.fromEntries(sheets.reads)).toEqual({ Ragged: 2, [JULY]: 2 });
    read[0]!.cells[0]![0]!.text = "changed by the reader";
    expect(sheets.cellAt("Ragged", 0, 0).text).toBe("a");
  });

  it("hands out nothing that the sheet holds: no cell, and no list or object in a cell", async () => {
    const sheets = new FakeSheets({ [JULY]: [{ vendor: "Shop A" }] });
    const full = cell("a.pdf", { links: ["https://example.org/a"], chipUris: ["https://example.org/b"] });
    await sheets.addTab("Full", [[full, cell("€5.00", 5)]]);
    const held = new Set(sheets.tabs.flatMap((t) => t.grid.flatMap((r) => [r, ...r.flatMap(partsOf)])));

    for (const range of [undefined, "A1:B"]) {
      const cells = await sheets.readCells("Full", range);
      expect(cells[0]).toEqual([full, cell("€5.00", 5)]);
      expect([...cells, ...cells.flat().flatMap(partsOf)].filter((part) => held.has(part))).toEqual([]);
    }
  });

  it("refuses a missing tab before it reads any", async () => {
    const sheets = new FakeSheets({ [JULY]: [] });
    await expect(sheets.readTabs([JULY, "Gone"])).rejects.toThrow("No tab Gone");
    expect(sheets.reads.size).toBe(0);
  });
});

describe("a cash book's running balance", () => {
  const put = (sheetId: number, row: number, col: number, userEnteredValue: sheets_v4.Schema$ExtendedValue) => ({
    updateCells: {
      start: { sheetId, rowIndex: row, columnIndex: col },
      rows: [{ values: [{ userEnteredValue }] }],
      fields: "userEnteredValue",
    },
  });
  /** Three amounts in C, and these formulas in F. */
  const book = async (...formulas: string[]) => {
    const sheets = new FakeSheets();
    const { sheetId } = await sheets.addTab("Cash");
    const amounts = [100, 8.4, 20];
    await sheets.batchUpdate([
      ...amounts.map((numberValue, row) => put(sheetId, row, 2, { numberValue })),
      ...formulas.map((formulaValue, row) => put(sheetId, row, 5, { formulaValue })),
    ]);
    return { sheets, sheetId, balances: async () => (await sheets.readCells("Cash")).map((r) => r[5]!.text) };
  };

  it("is worked out from the lines above, again whenever one of them changes", async () => {
    const { sheets, sheetId, balances } = await book("=C1", "=F1-C2", "=F2+C3");
    expect(await balances()).toEqual(["€100.00", "€91.60", "€111.60"]);
    expect((await sheets.readCells("Cash"))[1]![5]).toMatchObject({ formula: true, numberValue: null });
    await sheets.batchUpdate([put(sheetId, 0, 2, { numberValue: 50 })]);
    expect(await balances()).toEqual(["€50.00", "€41.60", "€61.60"]);
    // As Sheets: an empty cell is zero, what only names one shows nothing, and words are no amount.
    await sheets.batchUpdate([put(sheetId, 0, 2, {})]);
    expect(await balances()).toEqual(["", "-€8.40", "€11.60"]);
    await sheets.batchUpdate([put(sheetId, 1, 2, { stringValue: "8,4O" })]);
    expect(await balances()).toEqual(["", "#VALUE!", "#VALUE!"]);
  });

  it.each(["=C2", "=F1-C3", "=F2-C2", "=F1*C2", "=F1-D2", "=SUM(C1:C2)", "=F1-C2+0"])(
    "isn't any other formula, nor one that names another line: %s",
    async (formula) => {
      await expect(book("=C1", formula)).rejects.toThrow("can't work out the formula");
    },
  );

  it("isn't written below the rows a tab has, as no cell is", async () => {
    const { sheets, sheetId, balances } = await book("=C1", "=F1-C2", "=F2+C3");
    sheets.tab("Cash").rowCount = 3;
    expect((await sheets.listTabs())[0]!.rowCount).toBe(3);
    const at = (row: number) => sheets.batchUpdate([put(sheetId, row, 2, { numberValue: 1 })]);
    await expect(at(3)).rejects.toMatchObject({ status: 400 });
    await at(2);
    expect(await balances()).toEqual(["€100.00", "€91.60", "€92.60"]);
  });

  it("is only in the balance's own column", async () => {
    const { sheets, sheetId } = await book("=C1");
    await expect(sheets.batchUpdate([put(sheetId, 0, 4, { formulaValue: "=C1" })])).rejects.toThrow("can't work out");
  });
});

describe("readCells with an A1 range", () => {
  const twoRows = () =>
    new FakeSheets({
      [JULY]: [
        { date: "08.07.2026", vendor: "Shop A", amount: "€5.00" },
        { date: "09.07.2026", vendor: "Shop B", amount: "€7.00" },
      ],
    });

  it("returns only the cells in the range, indexed from its start", async () => {
    const port: Pick<Sheets, "readCells"> = twoRows();

    const cells = await port.readCells(JULY, "B2:C3");

    expect(texts(cells)).toEqual([
      ["Shop A", "€5.00"],
      ["Shop B", "€7.00"],
    ]);
  });

  it("reads to the end of the tab when the range has no last row, and a single cell", async () => {
    const sheets = twoRows();

    expect(texts(await sheets.readCells(JULY, "A3:B"))).toEqual([["09.07.2026", "Shop B"]]);
    expect(texts(await sheets.readCells(JULY, "B1"))).toEqual([["Vendor"]]);
  });
});
