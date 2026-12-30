// Two years' finance sheets with their hidden import records, a tool spreadsheet that lists them, and a copy run as its
// command will run it: logged, with the record's tab summarised. Synthetic data only.

import { type FakePorts, fakePorts } from "../../src/sandbox/fakes/ports";
import { cell, type FakeSheets } from "../../src/sandbox/fakes/sheets";
import type { SpreadsheetTarget } from "../../src/shared/config";
import { FINANCE_SHEETS_HEADERS, FINANCE_SHEETS_TAB } from "../../src/shared/finance-sheets/list";
import type { Ports } from "../../src/shared/ports";
import type { CellInfo } from "../../src/shared/sheet-cells";
import { monthTabTitle } from "../../src/shared/tabs";
import { withLog } from "../../src/shared/write-path/run";
import { LEDGER_HEADER } from "../../src/tools/import-bank-statement/ledger";
import { LEDGER_TAB, type LedgerCopyResult, runLedgerCopy } from "../../src/tools/ledger-copy/run";
import { DEMO_PERSON, DEMO_PROGRAM, demoContext, toolSpreadsheetIn } from "./log-rows";

export type Year = 2026 | 2027;
export const YEARS = [2026, 2027] as const;
export const NOW = new Date("2027-01-04T09:00:00.000Z");
export const FINANCE: Record<Year, string> = { 2026: "finance-2026", 2027: "finance-2027" };

/** What a line holds that may never get out. The fingerprint's own letters make each one easy to look for. */
export const SECRET = { vendor: "Musterladen Geheim", amount: 1234.56, amountText: "1234.56" };

export interface LineSpec {
  date?: string;
  vendor?: string;
  amount?: number;
  at?: string;
  source?: string;
  purchased?: string;
}

/** A made-up fingerprint: 64 hex characters, none of them a long run of digits. */
export const fp = (name: string): string => name.padEnd(64, "a0b1c2d3e4f5");

export function line(year: Year, name: string, over: LineSpec = {}): CellInfo[] {
  const amount = over.amount ?? -SECRET.amount;
  return [
    cell(fp(name)),
    cell(over.date ?? (year === 2026 ? "28.12.2026" : "02.01.2027")),
    cell(String(amount), amount),
    cell(over.vendor ?? SECRET.vendor),
    cell(year === 2026 ? monthTabTitle(2026, 12) : monthTabTitle(2027, 1)),
    cell(over.at ?? `${year}-12-30T10:00:00.000Z`),
    cell(over.source ?? "DE…0000_EUR_30-12-2026_1000.csv"),
    cell(over.purchased ?? ""),
  ];
}

export const record = (start: string, lines: CellInfo[][], account = "…0000"): CellInfo[][] => [
  [cell("Imports start"), cell(start)],
  [cell("Account"), cell(account)],
  [],
  LEDGER_HEADER.map((h) => cell(h)),
  ...lines,
];

export interface World {
  fakes: FakePorts;
  tool: SpreadsheetTarget;
  toolFolder: string;
  toolSheet: FakeSheets;
  finance: Record<Year, FakeSheets>;
}

export interface Records {
  2026?: CellInfo[][] | null;
  2027?: CellInfo[][] | null;
  /** The tool spreadsheet's own; none unless given. */
  next?: CellInfo[][] | null;
}

export const OLD_2026 = () => record("01.02.2026", [line(2026, "f1"), line(2026, "f2", { amount: 50 })]);
export const OLD_2027 = () => record("01.01.2027", [line(2027, "f3", { purchased: "01.01.2027 09:12:05" })]);

/** The list names 2027 first: the order there isn't the order of the years. */
export async function world(given: Records = {}): Promise<World> {
  // A fake sheet writes into the grid it was given.
  const records = structuredClone(given);
  const fakes = fakePorts(DEMO_PROGRAM, { now: NOW, person: DEMO_PERSON });
  const { tool, toolFolder } = await toolSpreadsheetIn(fakes);
  const toolSheet = fakes.sheet(tool.id);
  await toolSheet.addTab(FINANCE_SHEETS_TAB, [
    FINANCE_SHEETS_HEADERS.map((h) => cell(h)),
    [cell("2027"), cell(FINANCE[2027]), cell("")],
    [cell("2026"), cell(FINANCE[2026]), cell("")],
  ]);
  if (records.next) await toolSheet.addTab(LEDGER_TAB, records.next, { hidden: true });
  const finance = { 2026: fakes.sheet(FINANCE[2026]), 2027: fakes.sheet(FINANCE[2027]) };
  const old = { 2026: OLD_2026(), 2027: OLD_2027(), ...records };
  for (const year of YEARS) {
    await finance[year].addMonth(monthTabTitle(year, year === 2026 ? 12 : 1));
    if (old[year]) await finance[year].addTab(LEDGER_TAB, old[year], { hidden: true });
  }
  return { fakes, tool, toolFolder, toolSheet, finance };
}

/** One run of the command, on these ports: its `run started`, then the copy. */
export async function copy(
  w: World,
  opts: {
    dryRun?: boolean;
    ports?: Ports;
    run?: string;
    shouldStop?: () => boolean;
    notIts?: Year;
    mustBeListed?: string[];
    others?: string[];
  } = {},
): Promise<LedgerCopyResult> {
  const { dryRun = false, ports = w.fakes } = opts;
  const target = (id: string): SpreadsheetTarget => ({ id, isProduction: false, label: "a test copy" });
  const run = async (p: Ports, keys?: ReturnType<typeof withLog>) =>
    runLedgerCopy(
      {
        tool: await p.openSheets(w.tool),
        openFinanceSheet: (sheet) => p.openSheets(target(sheet.spreadsheetId)),
        isItsSheet: (sheet) => sheet.year !== opts.notIts,
        mustBeListed: opts.mustBeListed ?? Object.values(FINANCE),
        others: opts.others ?? [],
        openUnlisted: (id) => p.openSheets(target(id)),
        ...(keys ? { keys } : {}),
        ...(opts.shouldStop ? { shouldStop: opts.shouldStop } : {}),
      },
      { dryRun },
    );
  if (dryRun) return run(ports);
  const logged = withLog(
    ports,
    demoContext(w.tool, {
      run: opts.run ?? "20270104-100000-a1b2c3",
      via: "CLI ledger-copy",
      why: "Copy the import records",
      summarise: [LEDGER_TAB],
    }),
  );
  await logged.start();
  return run(logged, logged);
}

/** The new record's lines, as text. */
export const newLines = (w: World): string[][] =>
  w.toolSheet
    .tab(LEDGER_TAB)
    .grid.slice(4)
    .map((r) => r.map((c) => c.text));

/** The new record's lines by what their fingerprints were made from. */
export const newNames = (w: World): string[] => newLines(w).map((r) => r[0]!.slice(0, 2));
