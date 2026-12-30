// Which refusal runImport gives beside each of its sentences, and the dry run the app's preview is: previewImport never
// writes, goes by the record in the tool spreadsheet once there is one, and reads the program's own bank format only.
// The sentences themselves are the other import tests'. Synthetic data only.

import { describe, expect, it } from "vitest";
import { bankCsv, type CsvBooking } from "../src/sandbox/demo-data/bank-csv";
import { cell, FakeSheets, headerRow } from "../src/sandbox/fakes/sheets";
import { parseDate } from "../src/shared/dates";
import type { AliasTable } from "../src/tools/import-bank-statement/aliases";
import { LEDGER_HEADER, LEDGER_TAB } from "../src/tools/import-bank-statement/ledger";
import {
  type ImportOptions,
  type ImportPorts,
  previewImport,
  type PreviewPorts,
  RecordNotRead,
  type RecordPlace,
  runImport,
} from "../src/tools/import-bank-statement/run";
import { TEST_PROGRAM } from "./helpers/program";
import { recordingKeys } from "./helpers/recording-keys";

const ACCOUNT = "DE00123456780000000000";
const TEMPLATE_HEADERS = ["Date", "Vendor", "Amount", "Category", "Tag", "Details", "Receipt", "Reference"];
const ALIASES: AliasTable = { vendors: [], credits: [], creditDefault: "PAYMENT" };

const booking = (day: string, shop: string): CsvBooking => ({
  bookingDate: parseDate(day),
  valueDate: parseDate(day),
  type: "Transfer",
  bookingText: `${shop} End-To-End Reference:NOTPROVIDED`,
  amountCents: -500,
  category: "",
  sender: "",
  recipient: shop,
  purpose: "",
});
const FILE = bankCsv(ACCOUNT, [booking("05.10.2026", "EXAMPLE SHOP")]);

const ledger = (start = "01.10.2026", account = "…0000") => [
  [cell("Imports start"), cell(start)],
  [cell("Account"), cell(account)],
  [],
  LEDGER_HEADER.map((h) => cell(h)),
];

/** A finance sheet ready for an import, but for what `change` takes away. */
function sheet(change: (s: FakeSheets) => void = () => {}): FakeSheets {
  const sheets = new FakeSheets();
  void sheets.addMonth("(10) October 2026");
  void sheets.addTab("Template", [headerRow(TEMPLATE_HEADERS)], { hidden: true });
  void sheets.addTab(LEDGER_TAB, ledger(), { hidden: true });
  change(sheets);
  return sheets;
}
const without = (title: string) => (s: FakeSheets) => void (s.tabs = s.tabs.filter((t) => t.title !== title));

const options = (over: Partial<ImportOptions> = {}): ImportOptions => ({
  fileName: `${ACCOUNT}_EUR.csv`,
  text: FILE,
  aliases: ALIASES,
  program: TEST_PROGRAM,
  start: null,
  dryRun: false,
  target: { id: "copy", isProduction: false, label: "test copy" },
  now: new Date("2026-10-25T16:00:00.000Z"),
  ...over,
});

/** The record in a tool spreadsheet, for a live import. */
const place = (sheets: FakeSheets): RecordPlace => ({
  sheets,
  otherFinanceSheets: [],
  readLogs: async (years) => new Map(years.map((y) => [y, null])),
});
const KEYS = recordingKeys().keys;

function toolWith(grid = ledger()): FakeSheets {
  const tool = new FakeSheets();
  void tool.addTab(LEDGER_TAB, grid);
  return tool;
}

function failing(sheets: FakeSheets): FakeSheets {
  sheets.throwOnBatch = new Error("Sheets is down");
  return sheets;
}

/** Five rows, and a record that has five of their date and amount in other words. */
const FIVE = Array.from({ length: 5 }, () => ({ ...booking("05.10.2026", "EXAMPLE SHOP"), amountCents: -555 }));
const REWORDED = (s: FakeSheets) =>
  void s.tab(LEDGER_TAB).grid.push(...FIVE.map(() => [cell("a1b2"), cell("05.10.2026"), cell("-5.55", -5.55)]));

const text = (from: string, to: string) => ({ text: FILE.replace(from, to) });

type Case = [refusal: string, sheets: FakeSheets, over?: Partial<ImportOptions>, ports?: Partial<ImportPorts>];

describe("runImport says which refusal it was", () => {
  it.each<Case>([
    ["unknown-format", sheet(), { text: "a;b\r\n1;2" }],
    ["unreadable-rows", sheet(), text(";-5;", ";-five;")],
    ["no-rows", sheet(), { text: bankCsv(ACCOUNT, []) }],
    ["no-record", sheet(without(LEDGER_TAB))],
    ["start-not-needed", sheet(), { start: parseDate("01.10.2026") }],
    ["record-unreadable", sheet((s) => void (s.tab(LEDGER_TAB).grid = [[cell("x")]]))],
    ["record-unreadable", sheet((s) => void (s.tab(LEDGER_TAB).grid = ledger("soon")))],
    ["record-unreadable", sheet((s) => void (s.tab(LEDGER_TAB).grid = ledger(undefined, "")))],
    ["other-account", sheet((s) => void (s.tab(LEDGER_TAB).grid = ledger(undefined, "…9999")))],
    ["in-other-words", sheet(REWORDED), { text: bankCsv(ACCOUNT, FIVE) }],
    ["no-template", sheet(without("Template"))],
    ["no-dropdown", sheet((s) => void (s.tab("Template").validation = { options: [], ranges: [] }))],
    ["category-not-in-dropdown", sheet(), { aliases: { ...ALIASES, creditDefault: "Not there" } }],
    ["year-without-months", sheet(), text("05.10.2026;05.10.2026", "05.01.2027;05.01.2027")],
    ["sheet-layout", sheet((s) => void (s.tab("(10) October 2026").grid = [[cell("x")]]))],
    ["stopped", sheet(), {}, { shouldStop: () => true }],
    ["write-failed", failing(sheet())],
    ["not-logged", sheet(), {}, { recordPlace: place(toolWith()) }],
    ["import-record-not-set-up", sheet(without(LEDGER_TAB)), {}, { recordPlace: place(new FakeSheets()), keys: KEYS }],
    ["record-write-failed", sheet(), {}, { recordPlace: place(failing(toolWith())), keys: KEYS }],
  ])("%s", async (refusal, sheets, over = {}, ports = {}) => {
    const result = await runImport({ sheets, log: () => {}, ...ports }, options(over));
    expect(result.refusal).toBe(refusal);
    expect(result.fatal).toMatch(/\S/);
  });

  it("names the years and the Categories, and gives none when it goes on", async () => {
    const year = await runImport({ sheets: sheet(), log: () => {} }, options(text("05.10.2026;", "05.01.2027;")));
    expect(year.yearsWithoutMonths).toEqual([2027]);
    const aliases = { ...ALIASES, creditDefault: "Not there" };
    const category = await runImport({ sheets: sheet(), log: () => {} }, options({ aliases }));
    expect(category.categoriesNotInDropdown).toEqual(["Not there"]);
    const went = await runImport({ sheets: sheet(), log: () => {} }, options());
    expect([went.fatal, went.refusal]).toEqual([null, undefined]);
  });
});

describe("previewImport", () => {
  const preview = (sheets: FakeSheets, tool = new FakeSheets(), over: Partial<ImportOptions> = {}) => {
    const ports: PreviewPorts = { sheets, tool: { ...place(tool), sheets: tool } };
    return previewImport(ports, options(over));
  };

  it("is the live import's own plan, and sends no write", async () => {
    const finance = sheet();
    const tool = new FakeSheets();
    const seen = await preview(finance, tool);
    expect([finance.batches, finance.writes, tool.batches, tool.writes]).toEqual([[], [], [], []]);
    expect([seen.fatal, seen.dryRun, seen.written]).toEqual([null, true, false]);

    const live = await runImport({ sheets: finance, log: () => {} }, options());
    expect(live.written).toBe(true);
    expect([seen.imported, seen.perTab, seen.record]).toEqual([live.imported, live.perTab, live.record]);
  });

  it("goes by the finance sheet's record until the tool spreadsheet has one", async () => {
    expect((await preview(sheet())).record?.accountTail).toBe("0000");
    const moved = await preview(sheet(without(LEDGER_TAB)), toolWith(ledger("06.10.2026")));
    expect([moved.fatal, moved.imported, moved.skipped.beforeStart]).toEqual([null, [], 1]);
    expect((await preview(sheet(without(LEDGER_TAB)))).refusal).toBe("no-record");
  });

  it("throws RecordNotRead, with why, when the record can't be read, and never calls that a refusal", async () => {
    const down = new Error("Sheets is down");
    const failing = (sheets: FakeSheets, method: "listTabs" | "readCells") => {
      const real = sheets.readCells.bind(sheets);
      if (method === "listTabs") sheets.listTabs = () => Promise.reject(down);
      else sheets.readCells = (title, range) => (title === LEDGER_TAB ? Promise.reject(down) : real(title, range));
      return sheets;
    };
    const cases = [
      preview(sheet(), failing(new FakeSheets(), "listTabs")),
      preview(failing(sheet(), "readCells")),
      preview(sheet(), failing(toolWith(), "readCells")),
    ];
    for (const run of cases) {
      const err: unknown = await run.catch((e: unknown) => e);
      expect(err).toBeInstanceOf(RecordNotRead);
      expect((err as Error).cause).toBe(down);
    }
  });

  it("reads the program's own bank format only", async () => {
    const other = { program: { ...TEST_PROGRAM, bankFormat: "another-bank" } };
    expect((await preview(sheet(), new FakeSheets(), other)).refusal).toBe("unknown-format");
  });
});
