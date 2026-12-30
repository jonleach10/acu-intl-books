import type { sheets_v4 } from "googleapis/build/src/apis/sheets/v4";
import { describe, expect, it } from "vitest";
import {
  buildUpdateCellsRequest,
  type CellWrite,
  columnLetters,
  describeApiError,
  findHeader,
  Sheets,
  isCellEmpty,
  quoteTabTitle,
  toCellInfo,
  toColumnValidation,
  toTabContents,
} from "../src/shared/google/sheets";
import { escapeQueryValue } from "../src/shared/google/drive";
import { isRateLimited } from "../src/shared/google-errors";
import { HeaderNotFoundError } from "../src/shared/sheet-cells";

const COLUMNS = ["Date", "Vendor", "Amount", "Category", "Details", "Receipt"];

describe("findHeader", () => {
  it("finds columns on the first row", () => {
    const m = findHeader([COLUMNS, ["11.05.2026", "Amazon", "€118.07", "", "", ""]], COLUMNS);
    expect(m.rowIndex).toBe(0);
    expect(m.columns).toEqual({ Date: 0, Vendor: 1, Amount: 2, Category: 3, Details: 4, Receipt: 5 });
  });

  it("matches case-insensitively, trims, and ignores column order and extra columns", () => {
    const m = findHeader([["", "  receipt", "DATE", "Notes", "vendor ", "Amount", "Category", "Details"]], COLUMNS);
    expect(m.columns).toEqual({ Receipt: 1, Date: 2, Vendor: 4, Amount: 5, Category: 6, Details: 7 });
  });

  it("skips title rows above the header", () => {
    const m = findHeader([["ACU Int'l Books 2026"], [], COLUMNS], COLUMNS);
    expect(m.rowIndex).toBe(2);
  });

  it("throws when a header is missing", () => {
    expect(() => findHeader([COLUMNS.slice(0, 5)], COLUMNS)).toThrow(/No header row/);
  });

  it("throws when a header appears twice", () => {
    expect(() => findHeader([[...COLUMNS, "Receipt"]], COLUMNS)).toThrow(/"Receipt" appears more than once/);
  });

  // Plan 77 Q10 (a): a changed layout is its own class, so a problem report can say so without reading the message.
  // The messages stay as they were: every tool's output that quotes them is unchanged.
  it.each([
    [
      "a header is missing",
      [COLUMNS.slice(0, 5)],
      "No header row with Date, Vendor, Amount, Category, Details, Receipt in the first 10 rows",
    ],
    ["a header appears twice", [[...COLUMNS, "Receipt"]], 'Header "Receipt" appears more than once in row 1'],
  ])("throws a HeaderNotFoundError, an Error with the same message, when %s", (_what, rows, message) => {
    let thrown: unknown;
    try {
      findHeader(rows, COLUMNS);
    } catch (err) {
      thrown = err;
    }
    expect(thrown).toBeInstanceOf(HeaderNotFoundError);
    expect(thrown).toBeInstanceOf(Error);
    expect(thrown).toMatchObject({ name: "HeaderNotFoundError", message });
  });

  it("only scans the first rows", () => {
    const rows = [...Array.from({ length: 10 }, () => ["x"]), COLUMNS];
    expect(() => findHeader(rows, COLUMNS)).toThrow();
    expect(findHeader(rows, COLUMNS, 11).rowIndex).toBe(10);
  });
});

describe("toCellInfo / isCellEmpty", () => {
  it("treats missing and blank cells as empty", () => {
    expect(isCellEmpty(toCellInfo(undefined))).toBe(true);
    expect(isCellEmpty(toCellInfo({ formattedValue: "  " }))).toBe(true);
  });

  it("reads a Drive file chip", () => {
    const cell = toCellInfo({
      formattedValue: "Amazon_€118.07_11.05.2026.pdf",
      chipRuns: [{ startIndex: 0, chip: { richLinkProperties: { uri: "https://drive.google.com/file/d/abc/view" } } }],
    });
    expect(cell.chipUris).toEqual(["https://drive.google.com/file/d/abc/view"]);
    expect(isCellEmpty(cell)).toBe(false);
  });

  it("ignores non-chipped runs", () => {
    expect(toCellInfo({ formattedValue: "x", chipRuns: [{ startIndex: 0, chip: {} }] }).chipUris).toEqual([]);
  });

  it("collects cell hyperlinks, rich-text links and HYPERLINK formulas", () => {
    const cell = toCellInfo({
      formattedValue: "receipt",
      hyperlink: "https://a",
      textFormatRuns: [
        { startIndex: 0, format: { link: { uri: "https://b" } } },
        { startIndex: 3, format: {} },
      ],
      userEnteredValue: { formulaValue: '=HYPERLINK("https://c?q=""x""", "receipt")' },
    });
    expect(cell.links).toEqual(["https://a", "https://b", 'https://c?q="x"']);
  });

  it("tells a formula from the text it shows, but for one that only links", () => {
    const read = (formulaValue: string) => toCellInfo({ formattedValue: "Travel", userEnteredValue: { formulaValue } });
    expect(read('=IF(B2="x","Travel","")').formula).toBe(true);
    expect(read('=HYPERLINK("https://a", "Travel")')).not.toHaveProperty("formula");
    expect(toCellInfo({ formattedValue: "=1", userEnteredValue: { stringValue: "=1" } })).not.toHaveProperty("formula");
  });

  it("deduplicates a link reported twice", () => {
    expect(
      toCellInfo({ hyperlink: "https://a", textFormatRuns: [{ format: { link: { uri: "https://a" } } }] }).links,
    ).toEqual(["https://a"]);
  });
});

describe("buildUpdateCellsRequest", () => {
  it("writes a Drive file chip as an @ placeholder with a chip run", () => {
    expect(
      buildUpdateCellsRequest(7, {
        row: 4,
        col: 5,
        value: { kind: "fileChip", uri: "https://drive.google.com/file/d/abc/view" },
      }),
    ).toEqual({
      updateCells: {
        start: { sheetId: 7, rowIndex: 4, columnIndex: 5 },
        rows: [
          {
            values: [
              {
                userEnteredValue: { stringValue: "@" },
                chipRuns: [
                  { startIndex: 0, chip: { richLinkProperties: { uri: "https://drive.google.com/file/d/abc/view" } } },
                ],
              },
            ],
          },
        ],
        fields: "userEnteredValue,chipRuns",
      },
    });
  });

  it("writes a hyperlink formula with escaped quotes", () => {
    const req = buildUpdateCellsRequest(0, {
      row: 0,
      col: 0,
      value: { kind: "hyperlink", url: "https://x", label: 'say "hi"' },
    });
    expect(req.updateCells?.rows?.[0]?.values?.[0]?.userEnteredValue).toEqual({
      formulaValue: '=HYPERLINK("https://x", "say ""hi""")',
    });
  });

  it("writes text as a string value, not a formula", () => {
    const req = buildUpdateCellsRequest(0, { row: 0, col: 0, value: { kind: "text", text: "=1+1" } });
    expect(req.updateCells?.rows?.[0]?.values?.[0]?.userEnteredValue).toEqual({ stringValue: "=1+1" });
    expect(req.updateCells?.fields).toBe("userEnteredValue");
  });
});

describe("toColumnValidation", () => {
  const list = (...values: string[]) => ({
    dataValidation: { condition: { type: "ONE_OF_LIST", values: values.map((v) => ({ userEnteredValue: v })) } },
  });

  it("reads the options and the contiguous row ranges of a dropdown column", () => {
    const grid = {
      startRow: 3,
      rowData: [
        { values: [list("a", "b")] },
        { values: [list("a", "b")] },
        { values: [{}] },
        { values: [list("a", "b")] },
      ],
    };
    expect(toColumnValidation(grid)).toEqual({
      options: ["a", "b"],
      ranges: [
        { startRow: 3, endRow: 5 },
        { startRow: 6, endRow: 7 },
      ],
    });
  });

  it("gives no options and no ranges when the column has no list rule", () => {
    expect(toColumnValidation({ rowData: [{ values: [{}] }] })).toEqual({ options: [], ranges: [] });
    expect(toColumnValidation(undefined)).toEqual({ options: [], ranges: [] });
  });
});

describe("toTabContents", () => {
  const properties = {
    sheetId: 0,
    title: "Sheet1",
    index: 0,
    sheetType: "GRID",
    gridProperties: { rowCount: 1000, columnCount: 26 },
  };
  const withCell = (c: sheets_v4.Schema$CellData) =>
    toTabContents({ properties, data: [{ rowData: [{ values: [{}, c] }] }] });

  it("reads the empty tab of a new spreadsheet, with or without grid data, as nothing written", () => {
    const tab = { sheetId: 0, title: "Sheet1", index: 0, rowCount: 1000, columnCount: 26, hidden: false };
    expect(toTabContents({ properties, data: [{}] })).toEqual({ tab, rows: [], unseen: false });
    expect(toTabContents({ properties })).toEqual({ tab, rows: [], unseen: false });
  });

  it("gives what each cell shows", () => {
    expect(withCell({ formattedValue: "Time", userEnteredValue: { stringValue: "Time" } })).toMatchObject({
      rows: [["", "Time"]],
      unseen: false,
    });
  });

  it.each<[string, sheets_v4.Schema$CellData]>([
    ["a formula with an empty answer", { userEnteredValue: { formulaValue: '=""' } }],
    ["an image from a formula", { userEnteredValue: { formulaValue: '=IMAGE("https://example.org/a.png")' } }],
    ["a number its format hides", { formattedValue: "", userEnteredValue: { numberValue: 0 } }],
    ["a note on an empty cell", { note: "Call support" }],
    ["a note on a filled cell", { formattedValue: "Time", userEnteredValue: { stringValue: "Time" }, note: "x" }],
  ])("sees %s", (_what, c) => {
    expect(withCell(c).unseen).toBe(true);
  });

  it("takes a cell with an empty text for an empty cell", () => {
    expect(withCell({ userEnteredValue: { stringValue: "" } }).unseen).toBe(false);
  });

  it("sees a chart, and a tab that is no grid of cells", () => {
    expect(toTabContents({ properties, charts: [{ chartId: 1 }] }).unseen).toBe(true);
    expect(toTabContents({ properties: { ...properties, sheetType: "OBJECT" } }).unseen).toBe(true);
  });

  it("sees a slicer, a protected range and a pivot table that shows nothing", () => {
    expect(toTabContents({ properties, slicers: [{ slicerId: 1 }] }).unseen).toBe(true);
    expect(toTabContents({ properties, protectedRanges: [{ protectedRangeId: 1 }] }).unseen).toBe(true);
    expect(withCell({ pivotTable: {} }).unseen).toBe(true);
  });

  it("gives a space as it is, since Google counts it as data, and sees one Google shows as nothing", () => {
    expect(withCell({ formattedValue: " ", userEnteredValue: { stringValue: " " } })).toMatchObject({
      rows: [["", " "]],
      unseen: false,
    });
    expect(withCell({ userEnteredValue: { stringValue: " " } }).unseen).toBe(true);
  });
});

describe("Sheets.contents", () => {
  // The tests of toTabContents hand it ready-made answers, and the stand-in gives every field, asked for or not. So only
  // this test fails when a field is no longer asked for, and a file holding just a note or a chart then looks empty.
  it("asks Google for all that toTabContents looks at, of every tab and of a part", async () => {
    const asked: sheets_v4.Params$Resource$Spreadsheets$Get[] = [];
    const get = async (params: sheets_v4.Params$Resource$Spreadsheets$Get) => {
      asked.push(params);
      return { data: {} };
    };
    const sheets = new Sheets({} as never, "demo", { spreadsheets: { get } } as unknown as sheets_v4.Sheets);

    await sheets.contents();
    await sheets.contents({ title: "Log", a1Range: "1:2" });

    const tab = "properties(sheetId,title,index,hidden,sheetType,gridProperties(rowCount,columnCount))";
    const shapes = "charts.chartId,slicers.slicerId,protectedRanges.protectedRangeId";
    const cells = "data.rowData.values(formattedValue,userEnteredValue,note,pivotTable)";
    const all = { spreadsheetId: "demo", includeGridData: true, fields: `sheets(${tab},${shapes},${cells})` };
    expect(asked).toEqual([all, { ...all, ranges: ["'Log'!1:2"] }]);
  });
});

describe("Sheets.writeCells", () => {
  /** A stand-in for the API that refuses more than 10 Drive chips in one batchUpdate, as the live API does. */
  function fakeApi() {
    const batches: sheets_v4.Schema$Request[][] = [];
    const api = {
      spreadsheets: {
        batchUpdate: async ({ requestBody }: { requestBody: { requests: sheets_v4.Schema$Request[] } }) => {
          const chips = requestBody.requests.filter((r) => r.updateCells?.rows?.[0]?.values?.[0]?.chipRuns).length;
          if (chips > 10)
            throw Object.assign(
              new Error("Invalid requests[10].updateCells: The number of drive chip requests exceeds the limit of 10."),
              { status: 400 },
            );
          batches.push(requestBody.requests);
          return { data: {} };
        },
      },
    };
    return { api, batches };
  }
  const chip = (row: number): CellWrite => ({
    row,
    col: 5,
    value: { kind: "fileChip", uri: `https://drive.google.com/file/d/f${row}/view` },
  });
  const text = (row: number): CellWrite => ({ row, col: 4, value: { kind: "text", text: `note ${row}` } });

  it("writes 12 chips in batches of at most 10 chips, in order", async () => {
    const { api, batches } = fakeApi();
    const sheets = new Sheets(undefined as never, "sheet", api as never);
    const writes = Array.from({ length: 12 }, (_, i) => chip(i + 1));
    await sheets.writeCells(7, writes);
    expect(batches.map((b) => b.length)).toEqual([10, 2]);
    expect(batches.flat()).toEqual(writes.map((w) => buildUpdateCellsRequest(7, w)));
  });

  it("keeps a batch of text writes and up to 10 chips in one request", async () => {
    const { api, batches } = fakeApi();
    const sheets = new Sheets(undefined as never, "sheet", api as never);
    await sheets.writeCells(7, Array.from({ length: 10 }, (_, i) => [chip(i + 1), text(i + 1)]).flat());
    expect(batches.map((b) => b.length)).toEqual([20]);
  });
});

describe("Sheets retries a rate-limited call", () => {
  const quota = () =>
    Object.assign(
      new Error("Quota exceeded for quota metric 'Read requests' and limit 'Read requests per minute per user'"),
      { status: 429 },
    );

  /** A stand-in that refuses the first `refusals` calls with `error`, then answers. */
  function flakyApi(refusals: number, error: () => Error = quota) {
    const sent: string[] = [];
    let left = refusals;
    const answer = async <T>(what: string, data: T) => {
      sent.push(what);
      if (left > 0) {
        left--;
        throw error();
      }
      return { data };
    };
    const api = {
      spreadsheets: {
        get: () => answer("get", { sheets: [{ data: [{ rowData: [{ values: [{ formattedValue: "Date" }] }] }] }] }),
        batchUpdate: () => answer("batchUpdate", {}),
      },
    };
    return { api, sent };
  }

  function recorder() {
    const waits: number[] = [];
    return { waits, wait: async (ms: number) => void waits.push(ms) };
  }

  it("waits 2 s, then 4 s, and returns what the third try reads", async () => {
    const { api, sent } = flakyApi(2);
    const { waits, wait } = recorder();
    const sheets = new Sheets(undefined as never, "sheet", api as never, wait);
    const rows = await sheets.readCells("May");
    expect(rows[0]![0]!.text).toBe("Date");
    expect(waits).toEqual([2000, 4000]);
    expect(sent).toHaveLength(3);
  });

  it("sends a refused write batch again on its own, never the batch before it", async () => {
    const batches: number[] = [];
    let call = 0;
    const api = {
      spreadsheets: {
        batchUpdate: async ({ requestBody }: { requestBody: { requests: unknown[] } }) => {
          call++;
          if (call === 2) throw quota();
          batches.push(requestBody.requests.length);
          return { data: {} };
        },
      },
    };
    const { waits, wait } = recorder();
    const sheets = new Sheets(undefined as never, "sheet", api as never, wait);
    const chip = (row: number): CellWrite => ({
      row,
      col: 5,
      value: { kind: "fileChip", uri: `https://drive.google.com/file/d/f${row}/view` },
    });
    await sheets.writeCells(
      7,
      Array.from({ length: 12 }, (_, i) => chip(i + 1)),
    );
    expect(call).toBe(3);
    expect(batches).toEqual([10, 2]);
    expect(waits).toEqual([2000]);
  });

  it("gives up after five retries over 62 s, with a clear error", async () => {
    const { api, sent } = flakyApi(6);
    const { waits, wait } = recorder();
    const sheets = new Sheets(undefined as never, "sheet", api as never, wait);
    const err: unknown = await sheets.listTabs().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toMatch(
      /^Google Sheets refused the request for its per-minute limit 6 times over 62 s\. Wait a minute and run again\. \(429 Quota exceeded/,
    );
    expect((err as Error).cause).toBeInstanceOf(Error);
    expect(waits).toEqual([2000, 4000, 8000, 16000, 32000]);
    expect(sent).toHaveLength(6);
  });

  it("throws any other error at once, without waiting", async () => {
    const refused = () => Object.assign(new Error("Invalid requests[10].updateCells: too many"), { status: 400 });
    const { api, sent } = flakyApi(1, refused);
    const { waits, wait } = recorder();
    const sheets = new Sheets(undefined as never, "sheet", api as never, wait);
    await expect(sheets.batchUpdate([{ deleteSheet: { sheetId: 1 } }])).rejects.toThrow("Invalid requests[10]");
    expect(waits).toEqual([]);
    expect(sent).toHaveLength(1);
  });

  it("retries a quota error that says so only in its message", async () => {
    const { api } = flakyApi(1, () => new Error("Quota exceeded for quota metric 'Write requests'"));
    const { waits, wait } = recorder();
    const sheets = new Sheets(undefined as never, "sheet", api as never, wait);
    await sheets.addTab("June");
    expect(waits).toEqual([2000]);
  });
});

describe("isRateLimited", () => {
  it("is true for a 429 status or code, and for the quota messages", () => {
    expect(isRateLimited({ status: 429, message: "x" })).toBe(true);
    expect(isRateLimited({ code: "429", message: "x" })).toBe(true);
    expect(isRateLimited({ code: 429 })).toBe(true);
    expect(isRateLimited(new Error("Quota exceeded for quota metric 'Read requests'"))).toBe(true);
    expect(isRateLimited(new Error("rateLimitExceeded"))).toBe(true);
    expect(isRateLimited(new Error("userRateLimitExceeded"))).toBe(true);
    expect(isRateLimited({ status: 403, message: "Daily Limit Exceeded" })).toBe(true);
    expect(isRateLimited(new Error("429 Too Many Requests"))).toBe(true);
  });

  it("is false for other errors and for values that aren't errors", () => {
    expect(isRateLimited({ status: 400, message: "Invalid requests[10]" })).toBe(false);
    expect(isRateLimited({ status: 403, message: "The caller does not have permission" })).toBe(false);
    expect(isRateLimited({ status: 500, message: "Internal error" })).toBe(false);
    expect(isRateLimited("boom")).toBe(false);
    expect(isRateLimited(null)).toBe(false);
  });
});

describe("describeApiError", () => {
  it("gives the status and the API's message", () => {
    const err = Object.assign(new Error("Invalid requests[10].updateCells: too many"), { status: 400 });
    expect(describeApiError(err)).toBe("400 Invalid requests[10].updateCells: too many");
  });

  it("falls back to the code, and to the value itself", () => {
    expect(describeApiError({ code: 400, message: "Bad" })).toBe("400 Bad");
    expect(describeApiError("boom")).toBe("boom");
  });
});

describe("columnLetters", () => {
  it("names columns for A1 ranges", () => {
    expect([0, 3, 25, 26, 27, 701].map(columnLetters)).toEqual(["A", "D", "Z", "AA", "AB", "ZZ"]);
  });
});

describe("quoting", () => {
  it("quotes tab titles for A1 ranges", () => {
    expect(quoteTabTitle("(7) July 2026")).toBe("'(7) July 2026'");
    expect(quoteTabTitle("Support's tab")).toBe("'Support''s tab'");
  });

  it("escapes Drive query values", () => {
    expect(escapeQueryValue("Support's \\ folder")).toBe("Support\\'s \\\\ folder");
  });
});
