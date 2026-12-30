// A bank import into two years' finance sheets with its record in the tool spreadsheet, stopped at any of its writes, and
// what a person can do to the sheet before it is finished. For the tests of finishing one. Synthetic data only.

import { type FakePorts, fakePorts } from "../../src/sandbox/fakes/ports";
import { cell, type FakeSheets, headerRow } from "../../src/sandbox/fakes/sheets";
import { resolveDriveTarget, type SpreadsheetTarget } from "../../src/shared/config";
import { type LogGroups, groupLog, type LogRow, parseLog } from "../../src/shared/log/read";
import { LogStore } from "../../src/shared/log/store";
import type { Ports } from "../../src/shared/ports";
import type { Program } from "../../src/shared/program";
import type { CellInfo } from "../../src/shared/sheet-cells";
import { type LoggedPorts, withLog } from "../../src/shared/write-path/run";
import type { AliasTable } from "../../src/tools/import-bank-statement/aliases";
import {
  type FinishPart,
  type FinishPlan,
  type FinishPorts,
  finishImport,
  planFinish,
} from "../../src/tools/import-bank-statement/finish-import";
import { COMMERZBANK_HEADER } from "../../src/tools/import-bank-statement/formats/commerzbank";
import { filesKept, keepExport } from "../../src/tools/import-bank-statement/keep-export";
import { LEDGER_HEADER, LEDGER_TAB } from "../../src/tools/import-bank-statement/ledger";
import { type ImportPorts, type ImportResult, runImport } from "../../src/tools/import-bank-statement/run";
import { DEMO_PERSON, DEMO_PROGRAM, demoContext, toolSpreadsheetIn } from "./log-rows";

export const ACCOUNT = "DE00123456780000000000";
export const FILE = `${ACCOUNT}_EUR_04-01-2027_1000.csv`;
export const SOURCE = "DE…0000_EUR_04-01-2027_1000.csv";
export const DEC = "(12) December 2026";
export const JAN = "(1) January 2027";
const PROGRAM: Program = { ...DEMO_PROGRAM, bankStatementsFolder: "Bank statements" };
const TEMPLATE_HEADERS = ["Date", "Vendor", "Amount", "Category", "Tag", "Details", "Receipt", "Reference"];
export const ALIASES: AliasTable = { vendors: [], credits: [], creditDefault: "PAYMENT" };

export type Year = 2026 | 2027;
export const YEARS = [2026, 2027] as const;
export const FINANCE: Record<Year, SpreadsheetTarget> = {
  2026: { id: "finance-2026", isProduction: false, label: "2026's test copy" },
  2027: { id: "finance-2027", isProduction: false, label: "2027's test copy" },
};
/** The app's runs, an hour apart. */
export const at = (hour: number): Date => new Date(Date.UTC(2027, 0, 4, 8 + hour));

/** A card payment. Two with another `time` are two bank lines, also when the sheet shows them alike. */
export const booked = (date: string, shop: string, euros: number, time = "09:12:05"): string =>
  `${date};${date};Debit;${shop}, MUSTERSTADT  DE Karte Nr. 1234 56XX XXXX 0000 Kartenzahlung Mastercard Debit 2026-12-28 ${time};-${euros},00;EUR;${ACCOUNT};;;${shop};`;
export const file = (...lines: string[]): string => [COMMERZBANK_HEADER, ...lines].join("\r\n");

export interface World {
  fakes: FakePorts;
  tool: SpreadsheetTarget;
  toolFolder: string;
  sheets: Record<Year, FakeSheets>;
  toolSheet: FakeSheets;
}

const recordTab = (): CellInfo[][] => [
  [cell("Imports start"), cell("01.12.2026")],
  [cell("Account"), cell("…0000")],
  [],
  LEDGER_HEADER.map((h) => cell(h)),
  ["older", "01.12.2026", "-3", "Typed", DEC, "2026-12-01T09:00:00.000Z", "older.csv", ""].map((t) => cell(t)),
];

/** Both years' finance sheets, 2026's with one line, and the tool spreadsheet with its record, which has that line. */
export async function world(now = at(0)): Promise<World> {
  const fakes = fakePorts(PROGRAM, { now, person: DEMO_PERSON });
  const { tool, toolFolder } = await toolSpreadsheetIn(fakes);
  for (const year of YEARS) fakes.drive.addPath([`${year} Demo Finances`, "Demo test"]);
  const sheets = { 2026: fakes.sheet(FINANCE[2026].id), 2027: fakes.sheet(FINANCE[2027].id) };
  await sheets[2026].addMonth(DEC, [typed("01.12.2026", "€3.00")]);
  await sheets[2027].addMonth(JAN);
  for (const year of YEARS) await sheets[year].addTab("Template", [headerRow(TEMPLATE_HEADERS)], { hidden: true });
  const toolSheet = fakes.sheet(tool.id);
  await toolSheet.addTab(LEDGER_TAB, recordTab());
  return { fakes, tool, toolFolder, sheets, toolSheet };
}

/** A line somebody typed: no import's. */
export const typed = (date: string, amount: string, vendor = "Typed"): CellInfo[] =>
  [date, vendor, amount, "", "", "", ""].map((t) => cell(t));

/** The session's nth write from when it is armed, counted over every spreadsheet, fails: applied or not. */
export interface Stop {
  at: number;
  applied: boolean;
}

export interface Session {
  logged: LoggedPorts;
  now: Date;
  /** From here on the writes count. */
  arm(stop: Stop | null): void;
}

/** One run of the app: its own run ID, time and log. */
export async function session(w: World, now: Date): Promise<Session> {
  const context = demoContext(w.tool, {
    run: `${now.toISOString().slice(0, 19).replaceAll(/[-:]/g, "").replace("T", "-")}-a1b2c3`,
    via: "app",
    why: "A run",
    summarise: [LEDGER_TAB],
  });
  await w.fakes.clock.advance(now.getTime() - w.fakes.clock.now().getTime());
  let stop: Stop | null = null;
  let written = 0;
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
          if (stop === null || ++written !== stop.at) return inner.batchUpdate(requests);
          if (stop.applied) await inner.batchUpdate(requests);
          throw new Error("socket hang up");
        },
      };
    },
  };
  const logged = withLog(ports, context);
  await logged.start();
  return { logged, now, arm: (next) => void ([stop, written] = [next, 0]) };
}

/** The years' logs, read as they are now; null for a year with none. */
export async function readLogs(w: World, years: readonly number[]): Promise<Map<number, LogRow[] | null>> {
  const store = new LogStore({ drive: w.fakes.drive, openSpreadsheet: async (id) => w.fakes.sheet(id) }, w.tool.id);
  const logs = new Map<number, LogRow[] | null>();
  for (const year of years) {
    const log = await store.find(year);
    logs.set(year, log === null ? null : parseLog(await log.read(), year));
  }
  return logs;
}
export const grouped = async (w: World): Promise<LogGroups> =>
  groupLog([...(await readLogs(w, YEARS)).values()].flatMap((rows) => rows ?? []));

/**
 * A file imported as the app does it: kept in Drive, then each year's rows and their record lines, older year first. It
 * stops at `stop`, counted from the first year's rows: each year writes its log rows, its rows, their record's log row and
 * the record lines.
 */
export async function importFile(
  w: World,
  now: Date,
  text: string,
  opts: {
    stop?: Stop;
    fileName?: string;
    aliases?: AliasTable;
    keep?: boolean;
    ports?: Pick<ImportPorts, "shouldStop" | "onAdded">;
  } = {},
): Promise<ImportResult[]> {
  const { fileName = FILE, aliases = ALIASES } = opts;
  const s = await session(w, now);
  if (opts.keep !== false) {
    await keepExport(
      { drive: await s.logged.openDrive(), keys: s.logged, shouldStop: () => false },
      {
        file: { name: fileName, bytes: new TextEncoder().encode(text) },
        program: PROGRAM,
        target: resolveDriveTarget(PROGRAM, {}),
        now,
      },
    );
  }
  s.arm(opts.stop ?? null);
  const results: ImportResult[] = [];
  for (const year of YEARS) {
    const recordPlace = {
      sheets: await s.logged.openSheets(w.tool),
      otherFinanceSheets: [w.sheets[year === 2026 ? 2027 : 2026]],
      readLogs: (years: readonly number[]) => readLogs(w, years),
    };
    results.push(
      await runImport(
        { sheets: await s.logged.openSheets(FINANCE[year]), log: () => {}, keys: s.logged, recordPlace, ...opts.ports },
        { ...IMPORT, fileName, text, aliases, year, target: FINANCE[year], now },
      ),
    );
    if (results.at(-1)!.fatal !== null) break;
  }
  return results;
}
const IMPORT = { program: PROGRAM, start: null, dryRun: false } as const;

/**
 * 2026's lines imported from the command line, whose record is the hidden one in the finance sheet: one write for both.
 * What it added there is then copied to the tool spreadsheet, as support does, unless `copied` is false.
 */
export async function importFromCommandLine(
  w: World,
  now: Date,
  text: string,
  opts: { stop?: Stop; copied?: boolean } = {},
): Promise<ImportResult> {
  const sheet = w.sheets[2026];
  if (!sheet.titles().includes(LEDGER_TAB)) {
    await sheet.addTab(LEDGER_TAB, structuredClone(w.toolSheet.tab(LEDGER_TAB).grid), { hidden: true });
  }
  const before = sheet.tab(LEDGER_TAB).grid.length;
  const s = await session(w, now);
  s.arm(opts.stop ?? null);
  const result = await runImport(
    { sheets: await s.logged.openSheets(FINANCE[2026]), log: () => {}, keys: s.logged },
    { ...IMPORT, fileName: "cli.csv", text, aliases: ALIASES, target: FINANCE[2026], now },
  );
  if (opts.copied !== false) w.toolSheet.tab(LEDGER_TAB).grid.push(...sheet.tab(LEDGER_TAB).grid.slice(before));
  return result;
}

/** What the finish reads and writes through, over a session's ports. */
async function finishPorts(w: World, s: Session): Promise<FinishPorts> {
  return {
    financeSheets: await Promise.all(
      YEARS.map(async (year) => ({ year, sheets: await s.logged.openSheets(FINANCE[year]) })),
    ),
    tool: await s.logged.openSheets(w.tool),
    readLogs: (years) => readLogs(w, years),
    aliases: async () => ALIASES,
    keptExports: async (years) => {
      const target = resolveDriveTarget(PROGRAM, {});
      const files = years.map((year) => filesKept(w.fakes.drive, { program: PROGRAM, target, year }));
      return (await Promise.all(files)).flat().map((f) => f.id);
    },
    readExport: async (id) => {
      const bytes = w.fakes.drive.bytes.get(id);
      if (bytes === undefined) return null;
      const { createdTime, modifiedTime } = await w.fakes.drive.getFile(id);
      return { text: new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes), createdTime, modifiedTime };
    },
  };
}

export async function planned(w: World, now: Date, over: Partial<FinishPorts> = {}): Promise<FinishPlan> {
  const s = await session(w, now);
  return planFinish({ ...(await finishPorts(w, s)), ...over }, { program: PROGRAM, now });
}

export interface Finished {
  plan: FinishPlan;
  /** What the finish said; null when there was nothing to do, or it was refused. */
  ended: Awaited<ReturnType<typeof finishImport>> | "failed" | null;
  parts: FinishPart[];
}

/** The last import finished: its preview, then the finish itself, when there is one to do. */
export async function finish(
  w: World,
  now: Date,
  opts: { stop?: Stop; shouldStop?: () => boolean; before?: () => void; over?: Partial<FinishPorts> } = {},
): Promise<Finished> {
  const s = await session(w, now);
  const ports = { ...(await finishPorts(w, s)), ...opts.over };
  const plan = await planFinish(ports, { program: PROGRAM, now });
  if (plan.kind !== "ready") return { plan, ended: null, parts: [] };
  opts.before?.();
  const parts: FinishPart[] = [];
  s.arm(opts.stop ?? null);
  const ended = await finishImport(
    {
      ...ports,
      tool: await s.logged.openSheets(w.tool),
      keys: s.logged,
      logNoLines: s.logged.logNoLines,
      shouldStop: opts.shouldStop ?? (() => false),
      onDone: (part) => void parts.push(part),
    },
    { program: PROGRAM, now, digest: plan.digest },
  ).catch(() => "failed" as const);
  return { plan, ended, parts };
}

/** The grid rows under a month tab's header, as they are: the same arrays for as long as the row is there. */
export const gridOf = (w: World, year: Year): CellInfo[][] => w.sheets[year].tab(year === 2026 ? DEC : JAN).grid;

/** "date vendor amount" of every row that no one typed, sorted. */
export const rowsIn = (w: World, year: Year): string[] =>
  gridOf(w, year)
    .slice(1)
    .map((r) => `${r[0]?.text ?? ""} ${r[1]?.text ?? ""} ${r[2]?.text ?? ""}`)
    .filter((r) => !/Typed|^\s*$/.test(r))
    .sort();

/** The record's lines as text, in its own order, but for the one that was there from the start. */
export const recordLines = (w: World): string[][] =>
  w.toolSheet
    .tab(LEDGER_TAB)
    .grid.slice(5)
    .map((r) => r.map((c) => c.text));

/** Everything the two finance sheets and the record hold. */
export const everything = (w: World): unknown =>
  structuredClone([w.sheets[2026].tabs, w.sheets[2027].tabs, w.toolSheet.tabs]);
