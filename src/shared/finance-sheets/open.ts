// The program's open finance sheets as one target, and the ports that open it as the joined view (join.ts). Whoever works
// on the finance sheets opens this target as it would open one sheet, and never learns how many there are.
//
// - The sheets are those of the list the program holds. Its checks come where the list is read (program.ts). A test copy
//   never opens production's: where each sheet is in Drive says so (test-copy.ts).
// - A program with no list opens nothing: one sheet alone could be shown as if it were every year. Only while no tool
//   spreadsheet is named at all, so that there is no list to miss, does config.json's own sheet stand alone.
// - A finished year's sheet isn't among them. It opens by itself, and whoever opens it, it only reads: every write is
//   refused before it reaches Google.

import { resolveSpreadsheet, type SpreadsheetTarget, toolSpreadsheetFor } from "../config";
import { PlainError } from "../plain-error";
import type { Ports, SheetsPorts } from "../ports";
import type { Program } from "../program";
import { parseMonthTab } from "../tabs";
import { joinSheets, nameOf } from "./join";
import { type FinanceSheet, openSheets } from "./list";
import { checkTestCopy } from "./test-copy";

/** One open finance sheet. A null year is config.json's sheet, whose year only its month tabs say. */
export interface YearSheet {
  year: number | null;
  target: SpreadsheetTarget;
  /** Of a finished year, the tab of its month that is open for changes. Nothing else of the sheet is then in the view. */
  month?: string;
}

/** All of them, oldest year first. The ID is a name for the log's bookkeeping, and no spreadsheet's. */
export interface FinanceSheetsTarget extends SpreadsheetTarget {
  sheets: readonly YearSheet[];
}

export const NO_FINANCE_SHEETS =
  "The app can't tell which finance sheets to read until the tool spreadsheet's Settings and Finance sheets tab can be used.";

/** The program has no list, so nothing was opened. */
export class NoFinanceSheets extends PlainError {}

/** It never throws for want of a list: opening the target does. */
export function financeSheetsTarget(program: Program, opts: { production: boolean }): FinanceSheetsTarget {
  return {
    id: "the open finance sheets",
    isProduction: opts.production,
    label: "the open finance sheets",
    sheets: sheetsOf(program, opts),
  };
}

/**
 * The open finance sheets, and each month of a finished year that is open for changes. Only for the admin's click on a line
 * and what reads for it: a run, a rule and an import take the target above.
 */
export function withOpenedMonths(program: Program, opts: { production: boolean }): FinanceSheetsTarget {
  const opened = (program.financeSheets ?? []).flatMap((sheet) =>
    sheet.finishedOn === null || !sheet.opened
      ? []
      : yearSheets([sheet], opts.production).map((of) => ({ ...of, month: sheet.opened!.tab })),
  );
  const name = "the open finance sheets, with the months open for changes";
  return { id: name, isProduction: opts.production, label: name, sheets: [...sheetsOf(program, opts), ...opened] };
}

/** Each month that is open for changes by itself, for filing a receipt, which works on one year's sheet at a time. */
export function eachOpenedMonth(
  of: FinanceSheetsTarget,
): { year: number; onlyMonth: number; target: FinanceSheetsTarget }[] {
  return of.sheets.flatMap((sheet) => {
    const opened = sheet.month === undefined ? null : parseMonthTab(sheet.month);
    if (opened === null) return [];
    const { year, month: onlyMonth } = opened;
    const name = `the month of ${year} that is open for changes`;
    return [{ year, onlyMonth, target: { id: name, isProduction: of.isProduction, label: name, sheets: [sheet] } }];
  });
}

/** A finished year's sheet, for reading; null when the list has no such year or it isn't finished. */
export function finishedSheetTarget(
  program: Program,
  year: number,
  { production }: { production: boolean },
): FinanceSheetsTarget | null {
  const sheet = program.financeSheets?.find((s) => s.year === year && s.finishedOn !== null);
  if (sheet === undefined) return null;
  const name = `the finance sheet for ${year}, for reading`;
  return { id: name, isProduction: production, label: name, sheets: yearSheets([sheet], production) };
}

function sheetsOf(program: Program, { production }: { production: boolean }): YearSheet[] {
  if (program.financeSheets === null) {
    if (toolSpreadsheetFor(program, { production }) !== null) return [];
    const target = resolveSpreadsheet(program, { production });
    // The installed app's launch program names no sheet.
    return target.id === "" ? [] : [{ year: null, target }];
  }
  return yearSheets(openSheets(program.financeSheets), production);
}

function yearSheets(sheets: readonly FinanceSheet[], production: boolean): YearSheet[] {
  return sheets.map(({ year, spreadsheetId: id }) => ({
    year,
    target: { id, isProduction: production, label: production ? `PRODUCTION ${year}` : `test copy ${id}` },
  }));
}

export interface JoiningOptions {
  production: boolean;
  /**
   * The IDs of the sheets Drive has said are test copies, kept by the caller for as long as it likes: a test copy stays
   * one. Only a sheet that passed is added, so one that didn't is asked for again.
   */
  proved: Set<string>;
}

/**
 * The ports, on which the target above opens as the joined view. Any other target opens as before.
 *
 * Every finance sheet is opened here, all of them at once or one by itself, and so it is here that a test copy's are
 * checked not to be production's (test-copy.ts): all of them before the first is opened. Production's are never asked for.
 */
export function joiningPorts<P extends Pick<Ports, "openSheets" | "openDrive" | "now">>(
  ports: P,
  program: Program,
  { production, proved }: JoiningOptions,
): P {
  const check = async (sheets: readonly YearSheet[]): Promise<void> => {
    if (production) return;
    await Promise.all(
      sheets.map(async ({ year, target: { id } }) => {
        if (proved.has(id)) return;
        const name = year === null ? "The finance sheet" : `The finance sheet for ${year}`;
        await checkTestCopy(() => ports.openDrive(), { id, name }, program);
        proved.add(id);
      }),
    );
  };
  const listed = (id: string) => program.financeSheets?.find(({ spreadsheetId }) => spreadsheetId === id);
  /**
   * One spreadsheet. Everything the app opens comes through here, so no way in writes to a finished year, but to the month
   * the list says is open, for a target that names that very month.
   */
  const openOne = async (target: SpreadsheetTarget, month?: string): Promise<SheetsPorts> => {
    const sheets = await ports.openSheets(target);
    const of = listed(target.id);
    if (of === undefined || of.finishedOn === null) return sheets;
    if (month !== undefined && of.opened?.tab === month) return monthAlone(sheets, of.year, month);
    return forReading(sheets, of.year);
  };
  return {
    ...ports,
    openSheets: async (target: SpreadsheetTarget): Promise<SheetsPorts> => {
      if (!isJoined(target)) {
        // One finance sheet by itself; the tool spreadsheet and a log are none.
        const of = listed(target.id);
        const own = of === undefined ? sheetsOf(program, { production }) : yearSheets([of], production);
        await check(own.filter((s) => s.target.id === target.id));
        const sheets = await openOne(target);
        return of === undefined ? sheets : ownYearOnly(of.year, sheets);
      }
      if (target.sheets.length === 0) throw new NoFinanceSheets(NO_FINANCE_SHEETS);
      await check(target.sheets);
      return openAll(
        ({ target, month }) => openOne(target, month),
        target.sheets,
        () => ports.now(),
      );
    },
  };
}

export const yearIsFinished = (year: number): string => `${year} is finished, so nothing in it can be changed.`;

/** The sheet with every write refused. Written out, so that a method the port gets later has to be placed here too. */
function forReading(sheets: SheetsPorts, year: number): SheetsPorts {
  const refuse = async (): Promise<never> => {
    throw new PlainError(yearIsFinished(year));
  };
  return {
    overview: () => sheets.overview(),
    listTabs: () => sheets.listTabs(),
    contents: (...args) => sheets.contents(...args),
    readCells: (...args) => sheets.readCells(...args),
    readTabs: (...args) => sheets.readTabs(...args),
    readValidation: (...args) => sheets.readValidation(...args),
    writeCells: refuse,
    batchUpdate: refuse,
    addTab: refuse,
  };
}

/**
 * The sheet cut down to one month's tab, which can be written. The view over the sheets knows a tab by this list alone, so
 * no other month of the year, nor its Cash tab, has a name or a number in it.
 *
 * It stands beside the open years, and they are listed with it. So when its own tabs can't be listed, the month is still
 * named: whoever reads it is told what Google says, and a click on an open year's line never asks. It has no number then,
 * so nothing is written until the tabs are listed again.
 */
function monthAlone(sheets: SheetsPorts, year: number, month: string): SheetsPorts {
  let unlisted: { err: unknown } | null = null;
  const canWrite = (): void => {
    if (unlisted !== null) throw unlisted.err;
  };
  return {
    ...forReading(sheets, year),
    listTabs: async () => {
      try {
        const tabs = await sheets.listTabs();
        unlisted = null;
        return tabs.filter(({ title }) => title === month);
      } catch (err) {
        unlisted = { err };
        return [{ title: month, sheetId: 0, index: 0, rowCount: 0, columnCount: 0 }];
      }
    },
    writeCells: async (...args) => {
      canWrite();
      await sheets.writeCells(...args);
    },
    batchUpdate: async (...args) => {
      canWrite();
      await sheets.batchUpdate(...args);
    },
  };
}

/**
 * A listed sheet by itself, refused once its tabs are listed as the view over the sheets refuses it: the receipts and the
 * import read and write it this way, and would take another year's month tab for one of its own.
 */
function ownYearOnly(year: number, sheets: SheetsPorts): SheetsPorts {
  const listTabs = async () => {
    const tabs = await sheets.listTabs();
    for (const { title } of tabs) nameOf(year, title);
    return tabs;
  };
  // The real wrapper is a class, so its calls can't be copied onto an object of our own.
  return new Proxy(sheets, {
    get: (target, name) => {
      if (name === "listTabs") return listTabs;
      const own: unknown = Reflect.get(target, name);
      return typeof own === "function" ? (own.bind(target) as unknown) : own;
    },
  });
}

function isJoined(target: SpreadsheetTarget): target is FinanceSheetsTarget {
  return "sheets" in target;
}

async function openAll(
  open: (sheet: YearSheet) => Promise<SheetsPorts>,
  sheets: readonly YearSheet[],
  now: () => Date,
): Promise<SheetsPorts> {
  return joinSheets(
    await Promise.all(
      sheets.map(async (sheet) => {
        const opened = await open(sheet);
        return { year: sheet.year ?? (await newestYear(opened)) ?? now().getFullYear(), sheets: opened };
      }),
    ),
  );
}

/** Null for a sheet with no month tab yet. */
async function newestYear(sheets: Pick<SheetsPorts, "listTabs">): Promise<number | null> {
  const years = (await sheets.listTabs()).flatMap((t) => parseMonthTab(t.title)?.year ?? []);
  return years.length === 0 ? null : Math.max(...years);
}
