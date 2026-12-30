// The import with its record in the tool spreadsheet (#453): the rows go to the finance sheet first, their record lines
// after them, so an import can stop between the two. Each stop point of a two-year import is tried here, with the write
// it stopped at applied and not, and the next import either goes on or is refused: never a line twice.
// Synthetic data only.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { type FakePorts, fakePorts } from "../src/sandbox/fakes/ports";
import { cell, type FakeSheets, headerRow } from "../src/sandbox/fakes/sheets";
import { formatDate, parseDate } from "../src/shared/dates";
import { type LogRow, parseLog } from "../src/shared/log/read";
import { LogStore } from "../src/shared/log/store";
import type { SpreadsheetTarget } from "../src/shared/config";
import type { Ports } from "../src/shared/ports";
import type { CellInfo } from "../src/shared/sheet-cells";
import { type ChangeKeys, NO_KEYS } from "../src/shared/write-path/changes";
import { type LoggedPorts, withLog } from "../src/shared/write-path/run";
import type { AliasTable } from "../src/tools/import-bank-statement/aliases";
import { COMMERZBANK_HEADER } from "../src/tools/import-bank-statement/formats/commerzbank";
import { buildImportReport } from "../src/tools/import-bank-statement/import-report";
import { LEDGER_HEADER, LEDGER_TAB } from "../src/tools/import-bank-statement/ledger";
import { OLD_LEDGER_NOTE } from "../src/tools/import-bank-statement/ledger-place";
import { importWhy } from "../src/tools/import-bank-statement/recover-plan";
import {
  IMPORT_WHY,
  type ImportOptions,
  type ImportPorts,
  type ImportResult,
  type RecordPlace,
  runImport,
} from "../src/tools/import-bank-statement/run";
import { DEMO_PERSON, DEMO_PROGRAM, demoContext, logRows, toolSpreadsheetIn } from "./helpers/log-rows";
import { TEST_PROGRAM } from "./helpers/program";
import { forAllAsync, type Gen } from "./helpers/property";
import { REPO_ROOT, sourceFiles } from "./helpers/source-imports";

const ACCOUNT = "DE00123456780000000000";
const FILE = `${ACCOUNT}_EUR_04-01-2027_1000.csv`;
const SOURCE = "DE…0000_EUR_04-01-2027_1000.csv";
const DEC = "(12) December 2026";
const JAN = "(1) January 2027";
const FIRST = new Date("2027-01-04T09:00:00.000Z");
const SECOND = new Date("2027-01-04T10:00:00.000Z");
const THIRD = new Date("2027-01-04T11:00:00.000Z");
const FOURTH = new Date("2027-01-04T12:00:00.000Z");
/** The last day of the year before, in that year's log. */
const NEW_YEARS_EVE = new Date("2026-12-31T09:00:00.000Z");
const TEMPLATE_HEADERS = ["Date", "Vendor", "Amount", "Category", "Tag", "Details", "Receipt", "Reference"];
const ALIASES: AliasTable = { vendors: [], credits: [], creditDefault: "PAYMENT" };

type Year = 2026 | 2027;
const YEARS = [2026, 2027] as const;
const FINANCE: Record<Year, SpreadsheetTarget> = {
  2026: { id: "finance-2026", isProduction: false, label: "2026's test copy" },
  2027: { id: "finance-2027", isProduction: false, label: "2027's test copy" },
};

const booked = (date: string, shop: string, euros: number): string =>
  `${date};${date};Debit;${shop}, MUSTERSTADT  DE Karte Nr. 1234 56XX XXXX 0000 Kartenzahlung Mastercard Debit 2026-12-28 09:12:05;-${euros},00;EUR;${ACCOUNT};;;${shop};`;
const file = (...lines: string[]): string => [COMMERZBANK_HEADER, ...lines].join("\r\n");

/** Three lines of 2026 and two of 2027, newest first. */
const YEAR_END = file(
  booked("04.01.2027", "BAKER", 7),
  booked("01.01.2027", "KIOSK", 5),
  booked("31.12.2026", "KIOSK", 5),
  booked("31.12.2026", "GROCER", 20),
  booked("30.12.2026", "BAKER", 7),
);

/** An empty record, as the one-time copy leaves one: its start date, the account and the header. */
const recordTab = (...lines: CellInfo[][]): CellInfo[][] => [
  [cell("Imports start"), cell("01.12.2026")],
  [cell("Account"), cell("…0000")],
  [],
  LEDGER_HEADER.map((h) => cell(h)),
  ...lines,
];
/** A record line by its fingerprint. */
const oldLine = (fingerprint: string, at = "2026-12-01T09:00:00.000Z"): CellInfo[] =>
  [fingerprint, "03.12.2026", "-3", "Example Shop", DEC, at, SOURCE, ""].map((t) => cell(t));

interface World {
  fakes: FakePorts;
  tool: SpreadsheetTarget;
  toolFolder: string;
  sheets: Record<Year, FakeSheets>;
  toolSheet: FakeSheets;
}

/** Both years' finance sheets, and the tool spreadsheet with its record, unless told otherwise. */
async function world(opts: { record?: CellInfo[][] | null; now?: Date } = {}): Promise<World> {
  const fakes = fakePorts(DEMO_PROGRAM, { now: opts.now ?? FIRST, person: DEMO_PERSON });
  const { tool, toolFolder } = await toolSpreadsheetIn(fakes);
  const sheets = { 2026: fakes.sheet(FINANCE[2026].id), 2027: fakes.sheet(FINANCE[2027].id) };
  await sheets[2026].addMonth(DEC);
  await sheets[2027].addMonth(JAN);
  for (const year of YEARS) await sheets[year].addTab("Template", [headerRow(TEMPLATE_HEADERS)], { hidden: true });
  const toolSheet = fakes.sheet(tool.id);
  if (opts.record !== null) await toolSheet.addTab(LEDGER_TAB, opts.record ?? recordTab());
  return { fakes, tool, toolFolder, sheets, toolSheet };
}

/** The run stops at its nth write, counted over every spreadsheet, that write applied or not. */
interface Stop {
  at: number;
  applied: boolean;
  error?: Error;
}
interface Fired {
  /** What the stopped write was for, and the write before it. */
  id: string;
  before: string | null;
}

/** The world's ports, whose nth write fails as Google's would. */
function stopping(w: World, stop: Stop | null): { ports: Ports; fired: () => Fired | null } {
  const written: string[] = [];
  let fired: Fired | null = null;
  const ports: Ports = {
    ...w.fakes,
    openSheets: async (target) => {
      const inner = w.fakes.sheet(target.id);
      return {
        overview: () => inner.overview(),
        listTabs: () => inner.listTabs(),
        contents: (part) => inner.contents(part),
        readCells: (title, range) => inner.readCells(title, range),
        readTabs: (titles) => inner.readTabs(titles),
        readValidation: (title) => inner.readValidation(title),
        writeCells: (id, writes) => inner.writeCells(id, writes),
        addTab: (title) => inner.addTab(title),
        batchUpdate: async (requests) => {
          written.push(target.id);
          if (written.length !== stop?.at) return inner.batchUpdate(requests);
          fired = { id: target.id, before: written.at(-2) ?? null };
          if (stop.applied) await inner.batchUpdate(requests);
          throw stop.error ?? new Error("socket hang up");
        },
      };
    },
  };
  return { ports, fired: () => fired };
}

interface Session {
  logged: LoggedPorts;
  at: Date;
  fired: () => Fired | null;
}

/** One run of the app: its own run ID, time and log. The year's log is there before the run's first write is counted. */
async function session(w: World, at: Date, stop: Stop | null = null): Promise<Session> {
  const context = demoContext(w.tool, {
    run: `${at.toISOString().slice(0, 19).replaceAll(/[-:]/g, "").replace("T", "-")}-a1b2c3`,
    via: "app",
    why: "Import bank lines",
    summarise: [LEDGER_TAB],
  });
  await w.fakes.clock.advance(at.getTime() - w.fakes.clock.now().getTime());
  await withLog(w.fakes, context).start();
  const { ports, fired } = stopping(w, stop);
  return { logged: withLog(ports, context), at, fired };
}

/** The years' logs, read as they are now; null for a year with none. */
async function readLogs(w: World, years: readonly number[]): Promise<Map<number, LogRow[] | null>> {
  const store = new LogStore({ drive: w.fakes.drive, openSpreadsheet: async (id) => w.fakes.sheet(id) }, w.tool.id);
  const logs = new Map<number, LogRow[] | null>();
  for (const year of years) {
    const log = await store.find(year);
    logs.set(year, log === null ? null : parseLog(await log.read(), year));
  }
  return logs;
}

/** One year's lines into its own sheet, with the one record. */
async function importYear(
  w: World,
  s: Session,
  year: Year,
  text = YEAR_END,
  over: Partial<ImportOptions> = {},
  ports: Partial<ImportPorts> = {},
): Promise<ImportResult> {
  const other = year === 2026 ? 2027 : 2026;
  return runImport(
    {
      sheets: await s.logged.openSheets(FINANCE[year]),
      log: () => {},
      keys: s.logged,
      recordPlace: {
        sheets: await s.logged.openSheets(w.tool),
        otherFinanceSheets: [w.sheets[other]],
        readLogs: (years) => readLogs(w, years),
      },
      ...ports,
    },
    {
      fileName: FILE,
      text,
      aliases: ALIASES,
      program: TEST_PROGRAM,
      start: null,
      year,
      dryRun: false,
      target: FINANCE[year],
      now: s.at,
      ...over,
    },
  );
}

/** A file as the app imports it: each year in turn, older first. A year that stops stops the rest. */
async function importFile(
  w: World,
  s: Session,
  text = YEAR_END,
  how: { fileName?: string; ownChanges?: boolean } = {},
): Promise<ImportResult[]> {
  const results: ImportResult[] = [];
  for (const year of YEARS) {
    const ports = how.ownChanges ? { keys: ownKeys(s, year) } : {};
    results.push(await importYear(w, s, year, text, { fileName: how.fileName ?? FILE }, ports));
    if (results.at(-1)!.fatal !== null) break;
  }
  return results;
}

/** Keys that give each year of a file a Change of its own, not one for both. */
const ownKeys = (s: Session, year: Year): ChangeKeys => ({
  assign: s.logged.assign,
  under: (key, why, body, overwrite) => s.logged.under(`${year} ${key}`, why, body, overwrite),
});

/**
 * Lines of 2026 imported from the command line, into the old hidden record in the finance sheet, in one write. Its
 * reason is this version's, or the older one that names no time.
 */
async function importFromCommandLine(w: World, s: Session, text: string, reason: "new" | "old"): Promise<ImportResult> {
  const old: ChangeKeys = {
    assign: s.logged.assign,
    under: (_key, _why, body) => s.logged.under(IMPORT_WHY, IMPORT_WHY, body),
  };
  return runImport(
    { sheets: await s.logged.openSheets(FINANCE[2026]), log: () => {}, keys: reason === "old" ? old : s.logged },
    {
      fileName: "other.csv",
      text,
      aliases: ALIASES,
      program: TEST_PROGRAM,
      start: null,
      dryRun: false,
      target: FINANCE[2026],
      now: s.at,
    },
  );
}

/** 2026's old hidden record copied to the new one, cell for cell. */
const copyOldRecord = (w: World): void =>
  void w.toolSheet.tab(LEDGER_TAB).grid.push(...w.sheets[2026].tab(LEDGER_TAB).grid.slice(4));

/** "date vendor amount" of every row in a year's sheet, sorted. */
const rowsIn = (w: World, year: Year): string[] =>
  w.sheets[year]
    .tab(year === 2026 ? DEC : JAN)
    .grid.slice(1)
    .map((r) => `${r[0]!.text} ${r[1]!.text} ${r[2]!.text}`)
    .sort();
const recordLines = (w: World): string[][] =>
  w.toolSheet
    .tab(LEDGER_TAB)
    .grid.slice(4)
    .map((r) => r.map((c) => c.text));

const DECEMBER_ROWS = ["30.12.2026 BAKER €7.00", "31.12.2026 GROCER €20.00", "31.12.2026 KIOSK €5.00"];
const JANUARY_ROWS = ["01.01.2027 KIOSK €5.00", "04.01.2027 BAKER €7.00"];

describe("the two writes", () => {
  it("writes each year's rows first, then their record lines, each logged before it", async () => {
    const w = await world();
    const s = await session(w, FIRST);
    const from = w.fakes.spreadsheets.journal.length;

    const results = await importFile(w, s);

    expect(results.map((r) => [r.fatal, r.written, r.problems])).toEqual([
      [null, true, []],
      [null, true, []],
    ]);
    expect(results.map((r) => r.writes)).toEqual([
      { rows: "applied", record: "applied" },
      { rows: "applied", record: "applied" },
    ]);
    const log = (await w.fakes.drive.findSpreadsheet(w.toolFolder, "Log 2027"))!;
    expect(w.fakes.spreadsheets.journal.slice(from).map((j) => j.id)).toEqual([
      ...[log, FINANCE[2026].id, log, w.tool.id],
      ...[log, FINANCE[2027].id, log, w.tool.id],
    ]);
    expect([rowsIn(w, 2026), rowsIn(w, 2027)]).toEqual([DECEMBER_ROWS, JANUARY_ROWS]);
    expect(recordLines(w)).toHaveLength(5);
    expect(new Set(recordLines(w).map((l) => `${l[5]} ${l[6]}`))).toEqual(
      new Set([`${FIRST.toISOString()} ${SOURCE}`]),
    );
  });

  it("sends the finance sheet nothing for the record's tab, and the tool spreadsheet only its lines", async () => {
    const w = await world();
    // The old hidden record is still there, and it stays as it was.
    await w.sheets[2026].addTab(LEDGER_TAB, recordTab(), { hidden: true });
    const oldId = w.sheets[2026].tab(LEDGER_TAB).sheetId;
    const old = structuredClone(w.sheets[2026].tab(LEDGER_TAB).grid);

    await importFile(w, await session(w, FIRST));

    expect(w.sheets[2026].batches).toHaveLength(1);
    expect(w.sheets[2026].batches[0]!.map((r) => Object.keys(r))).toEqual([["appendCells"]]);
    expect(w.sheets[2026].batches[0]![0]!.appendCells!.sheetId).not.toBe(oldId);
    expect(w.sheets[2026].tab(LEDGER_TAB).grid).toEqual(old);
    const recordId = w.toolSheet.tab(LEDGER_TAB).sheetId;
    expect(w.toolSheet.batches.map((b) => b.map((r) => r.appendCells?.sheetId))).toEqual([[recordId], [recordId]]);
    expect(w.toolSheet.batches.map((b) => b[0]!.appendCells!.rows!.length)).toEqual([3, 2]);
  });

  it("is one Change for both years, whose record is one row for each batch, under the import's own reason", async () => {
    const w = await world();
    await importFile(w, await session(w, FIRST));

    const rows = (await logRows(w.fakes, w.toolFolder, 2027)).filter((r) => r.Change !== "");
    expect(new Set(rows.map((r) => r.Change)).size).toBe(1);
    expect(new Set(rows.map((r) => r.Why))).toEqual(new Set([importWhy(SOURCE, FIRST)]));
    expect(new Set(rows.map((r) => r.Masked))).toEqual(new Set([""]));
    const record = rows.filter((r) => r.Tab === LEDGER_TAB);
    expect(record.map((r) => [r.Kind, r.Where, r.Row, r["New value"]])).toEqual([
      ["row added", "Tool spreadsheet", "", "3 lines"],
      ["row added", "Tool spreadsheet", "", "2 lines"],
    ]);
  });

  it("makes a new month tab in the finance sheet's own write", async () => {
    const w = await world();
    w.sheets[2027].tabs = w.sheets[2027].tabs.filter((t) => t.title !== JAN);
    await w.sheets[2027].addMonth("(2) February 2027");

    const results = await importFile(w, await session(w, FIRST));

    expect(results.map((r) => [r.fatal, r.problems])).toEqual([
      [null, []],
      [null, []],
    ]);
    expect(w.sheets[2027].batches[0]!.map((r) => Object.keys(r)[0])).toEqual([
      "duplicateSheet",
      "updateSheetProperties",
      "appendCells",
    ]);
  });

  it("puts each line in one sheet once, and a second go adds nothing", async () => {
    const w = await world();
    await importFile(w, await session(w, FIRST));
    const before = w.fakes.spreadsheets.journal.length;

    const again = await importFile(w, await session(w, SECOND));

    expect(again.map((r) => [r.fatal, r.imported.length, r.skipped.alreadyImported])).toEqual([
      [null, 0, 3],
      [null, 0, 2],
    ]);
    expect(again.map((r) => r.writes)).toEqual([undefined, undefined]);
    // Only the second run's own `run started` row.
    expect(w.fakes.spreadsheets.journal).toHaveLength(before + 1);
    expect([rowsIn(w, 2026), rowsIn(w, 2027)]).toEqual([DECEMBER_ROWS, JANUARY_ROWS]);
    expect(recordLines(w)).toHaveLength(5);
  });

  it("predicts in a dry run what the live run writes, and writes nothing", async () => {
    const w = await world();
    const s = await session(w, FIRST);
    const before = w.fakes.spreadsheets.journal.length;
    const dry = await importYear(w, s, 2026, YEAR_END, { dryRun: true }, { keys: undefined });
    expect(w.fakes.spreadsheets.journal).toHaveLength(before);
    expect(dry.writes).toBeUndefined();

    const live = await importYear(w, s, 2026);
    expect(dry.imported).toEqual(live.imported);
    expect(dry.skipped).toEqual(live.skipped);
  });

  it("checks the record where it was written, not in the finance sheet's old one", async () => {
    const w = await world();
    await w.sheets[2026].addTab(LEDGER_TAB, recordTab(), { hidden: true });
    w.toolSheet.afterWrite = (s) => void s.tab(LEDGER_TAB).grid.pop();

    const result = await importYear(w, await session(w, FIRST), 2026);

    expect(result.problems).toEqual(["Import ledger: 1 of 3 ledger rows are missing after the write."]);
  });

  it("refuses a live import that isn't logged, since nothing could find it if it stopped", async () => {
    const w = await world();
    const s = await session(w, FIRST);
    for (const keys of [undefined, NO_KEYS]) {
      const result = await importYear(w, s, 2026, YEAR_END, {}, { keys });
      expect(result.fatal).toBe(
        "This import isn't logged, so nothing could tell later whether it had finished. Nothing was imported.",
      );
    }
    expect(w.sheets[2026].batches).toEqual([]);
  });
});

describe("which record it goes by", () => {
  it("refuses a tool spreadsheet with no record, and never starts one", async () => {
    const w = await world({ record: null });
    const s = await session(w, FIRST);
    for (const start of [null, parseDate("01.12.2026")]) {
      const result = await importYear(w, s, 2026, YEAR_END, { start });
      expect(result).toMatchObject({ refusal: "import-record-not-set-up", imported: [], written: false });
      expect(result.fatal).toBe("The import record isn't ready, so nothing was imported. Call support.");
    }
    expect(w.toolSheet.titles()).not.toContain(LEDGER_TAB);
    expect(w.sheets[2026].batches).toEqual([]);
  });

  it.each(YEARS)("refuses while only %i's sheet holds a record, whichever year is imported", async (holds) => {
    for (const year of YEARS) {
      const w = await world({ record: null });
      await w.sheets[holds].addTab(LEDGER_TAB, recordTab(oldLine("aa")), { hidden: true });
      const result = await importYear(w, await session(w, FIRST), year);
      expect(result).toMatchObject({ refusal: "import-record-not-copied", imported: [] });
    }
  });

  it.each(YEARS)("refuses a line only %i's old record holds, whichever year is imported", async (ahead) => {
    for (const year of YEARS) {
      const w = await world({ record: recordTab(oldLine("aa")) });
      for (const y of YEARS)
        await w.sheets[y].addTab(LEDGER_TAB, recordTab(...(y === ahead ? [oldLine("bb")] : [])), { hidden: true });
      const result = await importYear(w, await session(w, FIRST), year);
      expect(result.refusal).toBe("import-records-disagree");
      expect(result.fatal).toMatch(/holds 1 line that the tool spreadsheet's lacks/);
      expect(w.sheets[year].batches).toEqual([]);
    }
  });

  it("goes on with a note while the old records are still there and copied", async () => {
    const w = await world({ record: recordTab(oldLine("aa"), oldLine("bb")) });
    await w.sheets[2026].addTab(LEDGER_TAB, recordTab(oldLine("aa")), { hidden: true });
    await w.sheets[2027].addTab(LEDGER_TAB, recordTab(oldLine("bb")), { hidden: true });
    const results = await importFile(w, await session(w, FIRST));
    expect(results.map((r) => [r.fatal, r.info])).toEqual([
      [null, [OLD_LEDGER_NOTE]],
      [null, [OLD_LEDGER_NOTE]],
    ]);
  });

  it("says a record that can't be read can't be, and names whose it is", async () => {
    const w = await world({ record: [[cell("Imports start")]] });
    const result = await importYear(w, await session(w, FIRST), 2026);
    expect(result.fatal).toMatch(/^The tool spreadsheet's Import ledger tab cannot be read: /);
  });

  it("still refuses another account's file", async () => {
    const w = await world();
    const text = YEAR_END.replaceAll(ACCOUNT, "DE00123456780000009999");
    expect((await importYear(w, await session(w, FIRST), 2026, text)).fatal).toMatch(/…9999.*…0000/);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Every stop point. A two-year import makes eight writes: for each year the rows' log rows, the rows, the record's log
// row and the record's lines. A write that fails may have been applied, so each is tried both ways.

const REFUSED = "refused";
const GOES_ON = "goes on";

/** write, applied, what the stopped import says of its rows and its record, and what the next import does. */
const STOPS = [
  [1, false, 2026, ["not known", "not applied"], GOES_ON],
  [1, true, 2026, ["not known", "not applied"], REFUSED],
  [2, false, 2026, ["not known", "not applied"], REFUSED],
  [2, true, 2026, ["not known", "not applied"], REFUSED],
  [3, false, 2026, ["applied", "not known"], REFUSED],
  [3, true, 2026, ["applied", "not known"], REFUSED],
  [4, false, 2026, ["applied", "not known"], REFUSED],
  [4, true, 2026, ["applied", "not known"], GOES_ON],
  [5, false, 2027, ["not known", "not applied"], GOES_ON],
  [5, true, 2027, ["not known", "not applied"], REFUSED],
  [6, false, 2027, ["not known", "not applied"], REFUSED],
  [6, true, 2027, ["not known", "not applied"], REFUSED],
  [7, false, 2027, ["applied", "not known"], REFUSED],
  [7, true, 2027, ["applied", "not known"], REFUSED],
  [8, false, 2027, ["applied", "not known"], REFUSED],
  [8, true, 2027, ["applied", "not known"], GOES_ON],
] as const;

describe("a stop at each write", () => {
  it.each(STOPS)("write %i, applied %s, in %i: %j, then %s", async (at, applied, year, [rows, record], next) => {
    const w = await world();
    const stopped = await importFile(w, await session(w, FIRST, { at, applied }));

    // What the stopped import says: never that nothing was applied, which it can't know.
    const last = stopped.at(-1)!;
    expect(stopped).toHaveLength(year === 2026 ? 1 : 2);
    expect(last.writes).toEqual({ rows, record });
    expect(last.fatal).toContain("socket hang up");
    expect(last.fatal).not.toContain("nothing was applied");
    expect(last.written).toBe(rows === "applied");

    // What is in: the write that failed, only if it was applied.
    const inSheet = [at > 2 || (at === 2 && applied), at > 6 || (at === 6 && applied)];
    expect([rowsIn(w, 2026), rowsIn(w, 2027)]).toEqual([
      inSheet[0] ? DECEMBER_ROWS : [],
      inSheet[1] ? JANUARY_ROWS : [],
    ]);

    // The next import, of the same file.
    const before = structuredClone([w.sheets[2026].tabs, w.sheets[2027].tabs, w.toolSheet.tabs]);
    const retried = await importFile(w, await session(w, SECOND));
    if (next === GOES_ON) {
      expect(retried.map((r) => [r.fatal, r.problems])).toEqual([
        [null, []],
        [null, []],
      ]);
      expect([rowsIn(w, 2026), rowsIn(w, 2027)]).toEqual([DECEMBER_ROWS, JANUARY_ROWS]);
      expect(recordLines(w)).toHaveLength(5);
    } else {
      expect(retried).toHaveLength(1);
      expect(retried[0]).toMatchObject({
        refusal: "last-import-stopped",
        stopped: { sources: [SOURCE], importedAt: FIRST.toISOString() },
        imported: [],
        written: false,
      });
      expect([w.sheets[2026].tabs, w.sheets[2027].tabs, w.toolSheet.tabs]).toEqual(before);
      // The stopped import warned of it, and neither says that rows are in the sheet when they may not be.
      expect(last.fatal).toMatch(/The next import (is|may be) refused until support has .*\. Call support\.$/);
      expect(retried[0]!.fatal).toMatch(/may not have finished: it logged \d rows .* Call support\.$/);
      expect(retried[0]!.fatal).not.toMatch(/added|[Ff]inish the/);
    }
  });

  it("finds a stopped import in a dry run too, before anything is planned", async () => {
    const w = await world();
    await importFile(w, await session(w, FIRST, { at: 4, applied: false }));
    // With no Template, planning would refuse in its own words.
    w.sheets[2026].tabs = w.sheets[2026].tabs.filter((t) => t.title !== "Template");
    const dry = await importYear(w, await session(w, SECOND), 2026, YEAR_END, { dryRun: true });
    expect(dry).toMatchObject({
      refusal: "last-import-stopped",
      stopped: { rows: 3, ledgerLines: 0 },
      imported: [],
      importStart: null,
    });
  });

  it("goes on after a stop between the two years, and adds only the second", async () => {
    const w = await world();
    await importYear(w, await session(w, FIRST), 2026);
    const results = await importFile(w, await session(w, SECOND));
    expect(results.map((r) => [r.fatal, r.imported.length, r.skipped.alreadyImported])).toEqual([
      [null, 0, 3],
      [null, 2, 0],
    ]);
  });

  it("refuses the second year in the same run too, when the first one stopped", async () => {
    const w = await world();
    const s = await session(w, FIRST, { at: 4, applied: false });
    await importYear(w, s, 2026);
    expect(await importYear(w, s, 2027)).toMatchObject({ refusal: "last-import-stopped", imported: [] });
    expect(rowsIn(w, 2027)).toEqual([]);
  });

  it("goes on once the missing lines are in the record, under the stopped import's own time", async () => {
    const w = await world();
    await importFile(w, await session(w, FIRST, { at: 8, applied: false }));
    expect((await importFile(w, await session(w, SECOND)))[0]!.stopped).toMatchObject({ rows: 5, ledgerLines: 3 });

    const whole = await world();
    await importFile(whole, await session(whole, FIRST));
    w.toolSheet.tab(LEDGER_TAB).grid.push(...whole.toolSheet.tab(LEDGER_TAB).grid.slice(-2));

    const results = await importFile(w, await session(w, THIRD));
    expect(results.map((r) => [r.fatal, r.imported.length])).toEqual([
      [null, 0],
      [null, 0],
    ]);
  });

  it("names the disagreeing records first when a later import went to an old record: copying them is what helps", async () => {
    const w = await world();
    await importFile(w, await session(w, FIRST));
    await w.sheets[2026].addTab(LEDGER_TAB, recordTab(), { hidden: true });
    // The command line's import, after the move: one place, the old hidden tab.
    const s = await session(w, SECOND);
    const cli = await runImport(
      { sheets: await s.logged.openSheets(FINANCE[2026]), log: () => {}, keys: s.logged },
      {
        fileName: FILE,
        text: file(booked("29.12.2026", "GROCER", 9)),
        aliases: ALIASES,
        program: TEST_PROGRAM,
        start: null,
        dryRun: false,
        target: FINANCE[2026],
        now: SECOND,
      },
    );
    expect([cli.fatal, cli.imported.length]).toEqual([null, 1]);

    expect((await importFile(w, await session(w, THIRD)))[0]!.refusal).toBe("import-records-disagree");

    // Copied over cell for cell, the import goes on.
    w.toolSheet.tab(LEDGER_TAB).grid.push(w.sheets[2026].tab(LEDGER_TAB).grid.at(-1)!);
    expect((await importFile(w, await session(w, THIRD))).map((r) => r.fatal)).toEqual([null, null]);
  });

  it("goes on after an import logged before its reason named a time: one write, so never half in", async () => {
    const w = await world();
    const s = await session(w, FIRST);
    await s.logged.under("old", IMPORT_WHY, async () =>
      (await s.logged.openSheets(FINANCE[2026])).batchUpdate([
        {
          appendCells: {
            sheetId: w.sheets[2026].tab(DEC).sheetId,
            rows: [{ values: [{ userEnteredValue: { stringValue: "03.12.2026" } }] }],
            fields: "userEnteredValue",
          },
        },
      ]),
    );
    const result = await importYear(w, await session(w, SECOND), 2026);
    expect([result.fatal, result.imported.length, result.info]).toEqual([null, 3, []]);
  });
});

/** Three lines no other file here holds, two of 2026 and one of 2027. */
const OTHER_FILE = file(
  booked("02.01.2027", "FLORIST", 4),
  booked("29.12.2026", "FLORIST", 9),
  booked("28.12.2026", "FLORIST", 8),
);
const CLI_FILE = file(booked("29.12.2026", "CHEMIST", 9), booked("28.12.2026", "CHEMIST", 8));
const OTHER = { fileName: "other.csv" };
/** Every row that is in a year's sheet more than once. */
const twice = (w: World): string[] =>
  YEARS.flatMap((year) => rowsIn(w, year).filter((row, i, all) => all.indexOf(row) !== i));

describe("imports that share a time", () => {
  it("finds the second of two files in one run stopped", async () => {
    const w = await world();
    const s = await session(w, FIRST, { at: 12, applied: false });
    expect((await importFile(w, s, OTHER_FILE, OTHER)).map((r) => r.fatal)).toEqual([null, null]);
    expect((await importFile(w, s)).map((r) => r.writes)).toEqual([{ rows: "applied", record: "not known" }]);

    const next = await importFile(w, await session(w, SECOND));

    expect(twice(w)).toEqual([]);
    expect(next.map((r) => r.refusal)).toEqual(["last-import-stopped"]);
  });

  it("goes on after two files in one run that both finished", async () => {
    const w = await world();
    const s = await session(w, FIRST);
    const results = [...(await importFile(w, s, OTHER_FILE, OTHER)), ...(await importFile(w, s))];
    results.push(...(await importFile(w, await session(w, SECOND))));
    expect(results.map((r) => [r.fatal, r.imported.length])).toEqual([
      [null, 2],
      [null, 1],
      [null, 3],
      [null, 2],
      [null, 0],
      [null, 0],
    ]);
  });

  /** As many lines in each year, so the record holds as many of the first as the second logged. */
  const EVEN = file(
    booked("04.01.2027", "BAKER", 7),
    booked("01.01.2027", "KIOSK", 5),
    booked("31.12.2026", "GROCER", 20),
    booked("30.12.2026", "BAKER", 7),
  );

  it("finds the second year stopped when each year is a Change of its own", async () => {
    const w = await world();
    const s = await session(w, FIRST, { at: 8, applied: false });
    expect((await importFile(w, s, EVEN, { ownChanges: true })).map((r) => r.writes)).toEqual([
      { rows: "applied", record: "applied" },
      { rows: "applied", record: "not known" },
    ]);

    const next = await importFile(w, await session(w, SECOND), EVEN);

    expect(twice(w)).toEqual([]);
    expect(next.map((r) => r.refusal)).toEqual(["last-import-stopped"]);
  });

  it("goes on after a finished file whose years are Changes of their own", async () => {
    const w = await world();
    const done = await importFile(w, await session(w, FIRST), EVEN, { ownChanges: true });
    const next = await importFile(w, await session(w, SECOND), EVEN);
    expect([...done, ...next].map((r) => r.fatal)).toEqual([null, null, null, null]);
  });
});

describe("a command-line import after a stopped one", () => {
  it.each(["new", "old"] as const)("doesn't hide it, with the %s reason", async (reason) => {
    const w = await world();
    await w.sheets[2026].addTab(LEDGER_TAB, recordTab(), { hidden: true });
    await importFile(w, await session(w, FIRST, { at: 4, applied: false }));
    expect((await importFromCommandLine(w, await session(w, SECOND), CLI_FILE, reason)).fatal).toBeNull();
    copyOldRecord(w);

    const next = await importFile(w, await session(w, THIRD));

    expect(twice(w)).toEqual([]);
    expect(next.map((r) => [r.refusal, r.stopped?.importedAt])).toEqual([["last-import-stopped", FIRST.toISOString()]]);
  });
});

describe("a command-line import that failed after it was logged", () => {
  it("refuses the next import too, even once it was run again: the log can't show that its rows never landed", async () => {
    const w = await world();
    await w.sheets[2026].addTab(LEDGER_TAB, recordTab(), { hidden: true });
    const failing = await session(w, FIRST, { at: 2, applied: false });
    expect((await importFromCommandLine(w, failing, CLI_FILE, "new")).fatal).toMatch(/nothing was applied/);
    expect((await importFromCommandLine(w, await session(w, SECOND), CLI_FILE, "new")).fatal).toBeNull();
    copyOldRecord(w);

    const next = await importFile(w, await session(w, THIRD));

    expect(twice(w)).toEqual([]);
    expect(next.map((r) => [r.refusal, r.stopped?.sources, r.stopped?.importedAt])).toEqual([
      ["last-import-stopped", ["other.csv"], FIRST.toISOString()],
    ]);
  });
});

describe("the logs it reads", () => {
  it("finds last year's stopped import in the new year", async () => {
    const w = await world({ now: NEW_YEARS_EVE });
    await importFile(w, await session(w, NEW_YEARS_EVE, { at: 4, applied: false }));
    expect((await importFile(w, await session(w, FIRST)))[0]!.refusal).toBe("last-import-stopped");
  });

  /** 2026's lines imported at `FIRST`, by a caller that reads the logs its own way. */
  async function importReading(w: World, read: RecordPlace["readLogs"]): Promise<ImportResult> {
    const s = await session(w, FIRST);
    const recordPlace: RecordPlace = {
      sheets: await s.logged.openSheets(w.tool),
      otherFinanceSheets: [w.sheets[2027]],
      readLogs: read,
    };
    return importYear(w, s, 2026, YEAR_END, {}, { recordPlace });
  }

  it("refuses when a year's log wasn't read, rather than pass over what it holds", async () => {
    const w = await world({ now: NEW_YEARS_EVE });
    await importFile(w, await session(w, NEW_YEARS_EVE, { at: 4, applied: false }));
    const result = await importReading(w, () => readLogs(w, [2027]));
    expect(twice(w)).toEqual([]);
    expect(result).toMatchObject({ refusal: "log-not-read", imported: [], written: false });
    expect(result.fatal).toBe(
      "The log for 2026 wasn't read, so it isn't known whether every earlier import finished. Nothing was imported. Call support.",
    );
  });

  it("asks for this year's log and last year's, and goes on when last year has none yet", async () => {
    const w = await world();
    const asked: (readonly number[])[] = [];
    const answers: (LogRow[] | null | undefined)[] = [];
    const result = await importReading(w, async (years) => {
      asked.push(years);
      const logs = await readLogs(w, years);
      answers.push(logs.get(2026));
      return logs;
    });
    expect([asked, answers]).toEqual([[[2026, 2027]], [null]]);
    expect([result.fatal, result.imported.length]).toEqual([null, 3]);
  });
});

describe("what a failed write is called", () => {
  /** An error as the Google client throws one, with the answer's status. */
  const answered = (status: number) => Object.assign(new Error("The answer's words"), { status });
  const words = async (at: number, error: Error) => {
    const w = await world();
    const [result] = await importFile(w, await session(w, FIRST, { at, applied: false, error }));
    return { fatal: result!.fatal, writes: result!.writes, written: result!.written };
  };

  it("says nothing was applied only when Google refused the rows", async () => {
    expect(await words(2, answered(400))).toEqual({
      fatal:
        "The write failed and nothing was applied: The answer's words. The next import may be refused until support has checked this one. Call support.",
      writes: { rows: "not applied", record: "not applied" },
      written: false,
    });
  });

  it("the next import after rows Google refused doesn't say they were added, or that there is one to finish", async () => {
    const w = await world();
    const limit = Object.assign(new Error("Quota exceeded for write requests"), { status: 429 });
    await importFile(w, await session(w, FIRST, { at: 2, applied: false, error: limit }));
    expect(rowsIn(w, 2026)).toEqual([]);
    expect((await importFile(w, await session(w, SECOND)))[0]!.fatal).toBe(
      `An earlier import, ${SOURCE} at ${FIRST.toISOString()}, may not have finished: it logged 3 rows for the month tabs, and the import record has 0 lines for them. Nothing was imported this time. Call support.`,
    );
  });

  it("keeps today's one sentence for any failure with no second place, where rows and record are one write", async () => {
    for (const error of [answered(400), answered(503)]) {
      const w = await world();
      await w.sheets[2026].addTab(LEDGER_TAB, recordTab(), { hidden: true });
      const s = await session(w, FIRST, { at: 2, applied: false, error });
      const result = await importYear(w, s, 2026, YEAR_END, {}, { recordPlace: undefined });
      expect(result.fatal).toBe("The write failed and nothing was applied: The answer's words");
      expect(result.writes).toBeUndefined();
    }
  });

  it("says it can't tell whether the rows are in when Google gave no clear answer", async () => {
    expect(await words(2, answered(503))).toEqual({
      fatal:
        "The write failed, and it isn't known whether the rows are in the finance sheet: The answer's words. The next import may be refused until support has checked this one. Call support.",
      writes: { rows: "not known", record: "not applied" },
      written: false,
    });
  });

  it("says the rows are in and their record isn't when Google refused the record", async () => {
    expect(await words(4, answered(400))).toEqual({
      fatal:
        "The 3 rows are in the finance sheet, but their lines couldn't be added to the import record: The answer's words. The next import is refused until support has repaired this one. Call support.",
      writes: { rows: "applied", record: "not applied" },
      written: true,
    });
  });

  it("says it can't tell whether the record is in when Google gave no clear answer", async () => {
    expect(await words(4, answered(503))).toEqual({
      fatal:
        "The 3 rows are in the finance sheet, but it isn't known whether their lines are in the import record: The answer's words. The next import may be refused until support has checked this one. Call support.",
      writes: { rows: "applied", record: "not known" },
      written: true,
    });
  });

  it("knows nothing was applied when the write path refused the batch, and the next import goes on", async () => {
    const w = await world();
    const tab = w.sheets[2026].tab(DEC);
    // An old tab without a Reference header, whose place someone fills just before the write.
    tab.grid[0]!.pop();
    let reads = 0;
    w.sheets[2026].onRead = (title, _count, grid) => {
      if (title === DEC && ++reads === 2) grid[0]![6] = cell("Notes");
    };
    const result = await importYear(w, await session(w, FIRST), 2026);
    expect(result.writes).toEqual({ rows: "not applied", record: "not applied" });
    expect(result.fatal).toMatch(/^The write failed and nothing was applied: The write path refused the whole batch/);
    // Nothing was logged either, so there is nothing to warn of.
    expect(result.fatal).not.toContain("next import");

    w.sheets[2026].onRead = null;
    tab.grid[0]![6] = cell("Reference");
    expect((await importFile(w, await session(w, SECOND))).map((r) => r.fatal)).toEqual([null, null]);
  });

  it("carries the same into the report", async () => {
    const context = { date: "2027-01-04", sheetLabel: "2026's test copy" };
    const reportOf = async (stop: Stop | null) => {
      const w = await world();
      const [result] = await importFile(w, await session(w, FIRST, stop));
      return buildImportReport(result!, context).toString();
    };
    const done = await reportOf(null);
    expect(done).toContain(
      "Every row below was written, then its line in the import record, and both were re-checked.",
    );
    expect(done).toContain("## Imported\n");
    const unknown = await reportOf({ at: 2, applied: false });
    expect(unknown).toContain("## Not known whether written\n");
    expect(unknown).not.toMatch(/## Not written|re-checked|in one batch/);
    const half = await reportOf({ at: 4, applied: false });
    expect(half).toContain("## Imported\n");
    expect(half).not.toMatch(/re-checked|in one batch/);
    expect(await reportOf({ at: 2, applied: false, error: answered(400) })).toContain("## Not written\n");
  });
});

describe("random files, years and stops", () => {
  const DAYS = ["28.12.2026", "30.12.2026", "31.12.2026", "01.01.2027", "02.01.2027", "04.01.2027"];
  interface Line {
    day: number;
    shop: string;
    euros: number;
  }
  interface Case {
    lines: Line[];
    /** The first run's file goes up to this day; the second run's holds every line. */
    upTo: number;
    /** A second file in the second run, at the same time; none when empty. */
    other: Line[];
    /** Each year of a file is a Change of its own. */
    ownChanges: boolean;
    stop: Stop;
    /** An import from the command line after the stop, of 2026's lines, copied to the new record; none when empty. */
    cli: Line[];
    reason: "new" | "old";
  }
  /** Lines of the days up to one, newest first. Each file has its own shops, so no two hold one line. */
  const linesOf = (g: Gen, min: number, max: number, lastDay: number, shops: string[]): Line[] =>
    g
      .array(min, max, (h) => ({ day: h.int(0, lastDay), shop: h.pick(shops), euros: h.int(1, 2) }))
      .sort((a, b) => b.day - a.day);
  const draw = (g: Gen): Case => {
    const other = g.bool() ? linesOf(g, 1, 4, DAYS.length - 1, ["FLORIST"]) : [];
    return {
      lines: linesOf(g, 1, 9, DAYS.length - 1, ["KIOSK", "BAKER"]),
      upTo: g.int(-1, DAYS.length - 1),
      other,
      ownChanges: g.bool(),
      stop: { at: g.int(1, other.length > 0 ? 17 : 9), applied: g.bool() },
      cli: g.bool() ? linesOf(g, 1, 3, 2, ["CHEMIST"]) : [],
      reason: g.pick(["new", "old"]),
    };
  };

  it("never lets a line in twice, and goes on after every stop but one with rows logged and no record", async () => {
    let refusals = 0;
    /** Refusals of each kind that a check of one Change, or of the newest import only, could miss. */
    const reached = { otherFile: 0, ownChanges: 0, cli: 0 };
    await forAllAsync({ seed: 453, runs: 90 }, draw, async (c) => {
      const w = await world();
      await w.sheets[2026].addTab(LEDGER_TAB, recordTab(), { hidden: true });
      const textOf = (lines: Line[]) => file(...lines.map((l) => booked(DAYS[l.day]!, l.shop, l.euros)));
      const how = { ownChanges: c.ownChanges };
      const earlier = c.lines.filter((l) => l.day <= c.upTo);
      if (earlier.length > 0) await importFile(w, await session(w, FIRST), textOf(earlier), how);

      /** The run's files, each tried whatever became of the one before. */
      const importBoth = async (s: Session): Promise<ImportResult[][]> => {
        const files = [await importFile(w, s, textOf(c.lines), how)];
        if (c.other.length > 0) files.push(await importFile(w, s, textOf(c.other), { ...how, ...OTHER }));
        return files;
      };
      const s = await session(w, SECOND, c.stop);
      const stopped = await importBoth(s);
      if (c.cli.length > 0) {
        expect((await importFromCommandLine(w, await session(w, THIRD), textOf(c.cli), c.reason)).fatal).toBeNull();
        copyOldRecord(w);
      }
      const retried = (await importBoth(await session(w, FOURTH))).flat();

      const all = [...c.lines, ...c.other, ...c.cli];
      const wanted = (year: Year) =>
        all
          .filter((l) => parseDate(DAYS[l.day]!).year === year)
          .map((l) => `${formatDate(parseDate(DAYS[l.day]!))} ${l.shop} €${l.euros}.00`)
          .sort();
      const count = (list: string[], item: string) => list.filter((x) => x === item).length;
      for (const year of YEARS)
        for (const row of rowsIn(w, year))
          expect(count(rowsIn(w, year), row)).toBeLessThanOrEqual(count(wanted(year), row));

      const fired = s.fired();
      const isFinance = (id: string | null) => id === FINANCE[2026].id || id === FINANCE[2027].id;
      const nothingLogged =
        fired !== null && fired.id !== w.tool.id && !isFinance(fired.id) && !isFinance(fired.before);
      const goesOn = fired === null || (nothingLogged && !c.stop.applied) || (fired.id === w.tool.id && c.stop.applied);
      expect(retried.at(-1)!.refusal).toBe(goesOn ? undefined : "last-import-stopped");
      if (!goesOn) {
        refusals++;
        if (stopped[0]!.every((r) => r.fatal === null)) reached.otherFile++;
        if (c.ownChanges) reached.ownChanges++;
        if (c.cli.length > 0) reached.cli++;
        return;
      }
      expect(new Set(retried.map((r) => r.fatal))).toEqual(new Set([null]));
      expect(YEARS.map((year) => rowsIn(w, year))).toEqual(YEARS.map(wanted));
      expect(recordLines(w)).toHaveLength(all.length);
    });
    expect(refusals).toBeGreaterThan(15);
    expect(refusals).toBeLessThan(75);
    expect(Math.min(...Object.values(reached))).toBeGreaterThan(5);
  });
});

describe("only the importer says where the record is", () => {
  it("no other tool, script or app code names its place, so the command line never gives one", () => {
    const files = [...sourceFiles("src"), ...sourceFiles("scripts")];
    const naming = files.filter((f) => /recordPlace|RecordPlace/.test(readFileSync(join(REPO_ROOT, f), "utf8")));
    expect(naming).toEqual(["src/tools/import-bank-statement/run.ts"]);
  });
});
