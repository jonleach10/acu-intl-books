// Sheets.readTabs: several tabs in one request, each with the cells readCells gives for it. The first part runs the
// real wrapper against the Google stand-in, over the fakes. The second gives it answers in Google's own shape, for what
// the fakes don't hold: formulas, links in part of a cell, rows and tabs Google sends short, and sheets in any order.
// Synthetic data only.

import { OAuth2Client } from "google-auth-library";
import type { sheets_v4 } from "googleapis/build/src/apis/sheets/v4";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cell } from "../src/sandbox/fakes/sheets";
import { googleClients } from "../src/shared/google/clients";
import { Sheets } from "../src/shared/google/sheets";
import { EMPTY_CELL } from "../src/shared/sheet-cells";
import { startGoogleStandIn, type GoogleStandIn } from "./google-stand-in";

const OCTOBER = "(10) October 2026";
const CHIP = "https://drive.google.com/file/d/demo-file-1/view";

describe("on the Google stand-in", () => {
  const ID = "demo-sheet";
  /** Titles an A1 range could misread: a quote, brackets, a slash, spaces at the ends, an exclamation mark, a cell. */
  const ODD = [
    "The admin's notes",
    "[old] 2025/26",
    " spaced  out ",
    "Stop! A1:B2",
    "B2",
    "Übersicht – März & Co + 5%",
  ];
  let standIn: GoogleStandIn;
  let sheets: Sheets;
  let waits: number[];

  beforeEach(async () => {
    standIn = await startGoogleStandIn({ driveName: "Demo drive" });
    const auth = new OAuth2Client({ clientId: "stand-in", clientSecret: "stand-in" });
    auth.setCredentials({ access_token: "stand-in-token", expiry_date: Date.now() + 3_600_000 });
    waits = [];
    sheets = new Sheets(auth, ID, googleClients(auth, standIn.target).sheets, async (ms) => void waits.push(ms));

    const sheet = standIn.spreadsheets.add(ID);
    await sheet.addMonth(OCTOBER, [
      [cell("05.10.2026", 46300), cell("Demo Books"), cell("€3.00", 3), cell(""), cell("")],
      [cell("06.10.2026"), cell("Demo Shop"), cell("-€1,234.50", -1234.5), cell("Books"), cell("two"), chipped()],
      [cell("07.10.2026"), cell("Demo Cafe"), cell("€0.00", 0), cell(""), cell(""), linked()],
      [],
      [cell(""), cell("")],
    ]);
    await sheet.addTab("Empty");
    await sheet.addTab("Cash", [[cell("one")], [cell("a"), cell("b"), cell("c")], []], { hidden: true });
    // Wider than the ten columns the fake says a tab has, and longer than its thousand rows.
    await sheet.addTab("Wide", [Array.from({ length: 30 }, (_, i) => cell(`column ${i}`))]);
    await sheet.addTab(
      "Long",
      Array.from({ length: 1200 }, (_, i) => [cell(`line ${i}`)]),
    );
    for (const title of ODD) await sheet.addTab(title, [[cell(`in ${title}`)]]);
  });
  afterEach(async () => {
    expect(standIn.refused, "the stand-in refused a call").toEqual([]);
    await standIn.stop();
  });

  const chipped = () => cell("Receipt", { chipUris: [CHIP, "https://drive.google.com/file/d/demo-file-2/view"] });
  const linked = () => cell("Receipt", { links: ["https://example.org/r", "https://example.org/s"] });

  it("gives every tab the cells readCells gives, from one request", async () => {
    const titles = (await sheets.listTabs()).map((t) => t.title);
    expect(titles).toHaveLength(11);
    const one: unknown[] = [];
    for (const title of titles) one.push({ title, cells: await sheets.readCells(title) });
    standIn.requests.length = 0;

    const read = await sheets.readTabs(titles);

    expect(standIn.requests.map((r) => `${r.method} ${r.path}`)).toEqual([`GET /v4/spreadsheets/${ID}`]);
    expect(read).toEqual(one);
    // What the comparison is over.
    const cells = (title: string) => read.find((t) => t.title === title)!.cells;
    expect(cells(OCTOBER)[2]![5]!.chipUris).toEqual(chipped().chipUris);
    expect(cells(OCTOBER)[3]![5]!.links).toEqual(linked().links);
    expect(cells(OCTOBER)[1]![0]!.numberValue).toBe(46300);
    expect(cells(OCTOBER).map((r) => r.length)).toEqual(Array(6).fill(7));
    expect(cells("Empty")).toEqual([]);
    expect(cells("Wide")[0]).toHaveLength(30);
    expect(cells("Long")).toHaveLength(1200);
    for (const title of ODD) expect(cells(title)[0]![0]!.text).toBe(`in ${title}`);
  });

  it("gives them in the order asked for, whatever the sheet's own", async () => {
    const asked = ["Wide", OCTOBER, "Empty", "Cash"];
    const read = await sheets.readTabs(asked);
    expect(read.map((t) => t.title)).toEqual(asked);
    expect(read.map((t) => t.cells[0]?.[0]?.text)).toEqual(["column 0", "Date", undefined, "one"]);
  });

  it("fails for a missing tab with the error readCells gives, and gives none of the others", async () => {
    const error = (reading: Promise<unknown>) =>
      reading.then(String, (e: Error & { status?: number }) => [e.status, e.message]);
    const alone = await error(sheets.readCells("Gone"));
    expect(alone).toEqual([400, "Unable to parse range: 'Gone'"]);
    expect(await error(sheets.readTabs([OCTOBER, "Gone", "Cash"]))).toEqual(alone);
    expect(waits).toEqual([]);
  });

  it("asks for every tab again when Google refuses it for its limit", async () => {
    standIn.failNext(429);
    expect((await sheets.readTabs([OCTOBER, "Cash"])).map((t) => t.title)).toEqual([OCTOBER, "Cash"]);
    const [refused, again] = standIn.requests.map((r) => r.query);
    expect(standIn.requests).toHaveLength(2);
    expect(again).toBe(refused);
  });
});

describe("on answers in Google's shape", () => {
  type Sheet = sheets_v4.Schema$Sheet;
  const LINK = "https://example.org/part";
  const october: Sheet = {
    properties: { title: OCTOBER },
    data: [
      {
        rowData: [
          { values: [{ formattedValue: "Date" }, { formattedValue: "Receipt" }, { formattedValue: "Total" }] },
          {
            values: [
              { formattedValue: "05.10.2026", userEnteredValue: { numberValue: 46300 } },
              {
                formattedValue: "r",
                userEnteredValue: { formulaValue: '=HYPERLINK("https://example.org/a""b", "r")' },
              },
              { formattedValue: "€3.00", userEnteredValue: { formulaValue: "=SUM(C1:C1)" } },
            ],
          },
          {},
          {
            values: [
              { formattedValue: "see here", textFormatRuns: [{}, { format: { link: { uri: LINK } } }, { format: {} }] },
              {
                formattedValue: "scan.pdf",
                hyperlink: CHIP,
                chipRuns: [{}, { chip: { richLinkProperties: { uri: CHIP } } }],
              },
            ],
          },
          { values: [{}] },
        ],
      },
    ],
  };
  const cash: Sheet = { properties: { title: "Cash" }, data: [{ rowData: [{ values: [{ formattedValue: "x" }] }] }] };

  /** A Sheets whose Google holds `held`, and answers a request with the sheets it names, in `held`'s order. */
  function google(held: Sheet[], refusals: Error[] = []) {
    const sent: sheets_v4.Params$Resource$Spreadsheets$Get[] = [];
    const get = async (params: sheets_v4.Params$Resource$Spreadsheets$Get) => {
      sent.push(params);
      const refusal = refusals.shift();
      if (refusal) throw refusal;
      return { data: { sheets: held.filter((s) => params.ranges!.includes(`'${s.properties!.title}'`)) } };
    };
    const waits: number[] = [];
    const wait = async (ms: number) => void waits.push(ms);
    return { sheets: new Sheets(undefined as never, "id", { spreadsheets: { get } } as never, wait), sent, waits };
  }

  it("reads formulas, links in part of a cell, chips and short rows as readCells does", async () => {
    const { sheets } = google([cash, october]);
    const [read] = await sheets.readTabs([OCTOBER]);
    expect(read!.cells).toEqual(await sheets.readCells(OCTOBER));
    expect(read!.cells).toEqual([
      [cell("Date"), cell("Receipt"), cell("Total")],
      [cell("05.10.2026", 46300), cell("r", { links: ['https://example.org/a"b'] }), cell("€3.00", { formula: true })],
      [EMPTY_CELL, EMPTY_CELL, EMPTY_CELL],
      [cell("see here", { links: [LINK] }), cell("scan.pdf", { links: [CHIP], chipUris: [CHIP] }), EMPTY_CELL],
      [EMPTY_CELL, EMPTY_CELL, EMPTY_CELL],
    ]);
  });

  it("asks for the cell fields readCells asks for, and each sheet's title to tell them apart", async () => {
    const { sheets, sent } = google([cash, october]);
    await sheets.readCells(OCTOBER);
    await sheets.readTabs(["Cash", OCTOBER]);
    const [one, several] = sent;
    const cells = /^sheets\.data\((.+)\)$/.exec(one!.fields!)![1];
    expect(several).toEqual({
      ...one,
      ranges: ["'Cash'", `'${OCTOBER}'`],
      fields: `sheets(properties.title,data(${cells}))`,
    });
  });

  it("goes by each sheet's title, never its place in the answer", async () => {
    for (const held of [
      [cash, october],
      [october, cash],
    ]) {
      const read = await google(held).sheets.readTabs([OCTOBER, "Cash"]);
      expect(read.map((t) => [t.title, t.cells[0]![0]!.text])).toEqual([
        [OCTOBER, "Date"],
        ["Cash", "x"],
      ]);
    }
  });

  it("reads a tab with nothing in it as readCells does, however Google leaves it out", async () => {
    for (const nothing of [{ data: [{ rowData: [] }] }, { data: [{}] }, { data: [] }, {}]) {
      const { sheets } = google([{ properties: { title: "Empty" }, ...nothing }, cash]);
      expect(await sheets.readCells("Empty")).toEqual([]);
      expect((await sheets.readTabs(["Cash", "Empty"]))[1]).toEqual({ title: "Empty", cells: [] });
    }
  });

  it("never takes a tab the answer leaves out for an empty one", async () => {
    await expect(google([cash]).sheets.readTabs(["Cash", OCTOBER])).rejects.toThrow(
      `Google's answer has no tab named "${OCTOBER}"`,
    );
  });

  it("asks for nothing when given no titles: a request with no range is for the whole spreadsheet", async () => {
    const { sheets, sent } = google([cash]);
    expect(await sheets.readTabs([])).toEqual([]);
    expect(sent).toEqual([]);
  });

  it("asks once for a title given twice, and gives it twice", async () => {
    const { sheets, sent } = google([cash]);
    const read = await sheets.readTabs(["Cash", "Cash"]);
    expect(sent.map((s) => s.ranges)).toEqual([["'Cash'"]]);
    expect(read.map((t) => [t.title, t.cells.length])).toEqual(Array(2).fill(["Cash", 1]));
  });

  it("waits and tries again for Google's limit, gives up as readCells does, and waits for nothing else", async () => {
    const quota = () => Object.assign(new Error("Quota exceeded"), { status: 429 });
    const twice = google([cash], [quota(), quota()]);
    expect(await twice.sheets.readTabs(["Cash"])).toHaveLength(1);
    expect(twice.waits).toEqual([2000, 4000]);

    const failure = (reading: Promise<unknown>) => reading.then(String, (e: Error) => e.message);
    const always = () => google([cash], Array.from({ length: 6 }, quota));
    const [several, one] = [always(), always()];
    const given = await failure(several.sheets.readTabs(["Cash"]));
    expect(given).toContain("per-minute limit 6 times over 62 s");
    expect(given).toBe(await failure(one.sheets.readCells("Cash")));
    expect(several.waits).toEqual(one.waits);

    const down = google([cash], [Object.assign(new Error("Backend error"), { status: 503 })]);
    await expect(down.sheets.readTabs(["Cash"])).rejects.toThrow("Backend error");
    expect(down.waits).toEqual([]);
  });
});
