// The bank statement import. All Sheets I/O goes through an injected port; everything else is pure.
// The run reads, decides, writes ONE batch (rows and ledger entries together) and re-reads to check.
// Any unreadable row, a wrong account or an unknown Category stops the run before anything is written.
//
// With a `recordPlace` the ledger is in the tool spreadsheet, one for every year (ADR 0001), and the run makes two
// batches: the rows in the finance sheet, then their ledger entries. Rows first: a stop between the two leaves rows to
// see and a check that finds them (`checkStoppedImport`), where entries without rows would hide bank lines for good.

import { maskAccount, maskIban } from "../../shared/bank-ids";
import type { SpreadsheetTarget } from "../../shared/config";
import { compareDates, formatDate, type CalendarDate } from "../../shared/dates";
import type { ColumnValidation, Sheets, TabInfo } from "../../shared/google/sheets";
import { refusedByGoogle } from "../../shared/google-errors";
import { importWhy } from "../../shared/log/import-why";
import { groupLog, type LogGroups, type LogRow } from "../../shared/log/read";
import type { Program } from "../../shared/program";
import { findHeader, type CellInfo } from "../../shared/sheet-cells";
import { monthTabTitle } from "../../shared/tabs";
import { type ChangeKeys, NO_KEYS } from "../../shared/write-path/changes";
import { WriteRefused } from "../../shared/write-path/run";
import { allCategories, normaliseName, type AliasTable } from "./aliases";
import { detectFormat, FORMATS, type BankFormat, type BankRow, type PendingRow, type RowKind } from "./bank-format";
import { toSheetEntry } from "./entries";
import { diffAgainstLedger, fingerprint, LEDGER_TAB, ledgerStop, readLedger, type Ledger, type LedgerStop } from "./ledger";
import { type LedgerRefusal, placeLedger } from "./ledger-place";
import { type OtherWords, otherWordsIn, TOO_MANY_IN_OTHER_WORDS } from "./other-words";
import { checkStoppedImport, ledgerImportedAts, type StoppedImport } from "./recover-plan";
import {
  checkImport,
  type NamedRow,
  planWrites,
  type PlanRefused,
  TAG_SEPARATOR,
  TEMPLATE_TAB,
  type PlannedRow,
  type PlannedTab,
  type ReviewItem,
} from "./sheet-plan";
import { importYears, type BookedYear } from "./years";

/** The start of an import's Change Why. */
export { IMPORT_WHY } from "../../shared/log/import-why";
/** For whoever logs an import: its lines are one row in the log, not one a cell. */
export { LEDGER_TAB } from "./ledger";
/** For the app, which words the rows to look at itself. */
export type { NamedRow, ReviewItem } from "./sheet-plan";
/** For the app: the lines of a year that has no open finance sheet to import into. */
export { againstRecord, type BookedYear } from "./years";

export type ImportSheetsPort = Pick<Sheets, "listTabs" | "readCells" | "readValidation" | "batchUpdate">;

export interface ImportPorts {
  sheets: ImportSheetsPort;
  log: (line: string) => void;
  /**
   * Tells the log an import's batches are one Change with its Why (`importWhy`); `NO_KEYS` by default. The two years of
   * a file are one Change when both get the same keys, time and name, and one each when not: the stopped-import check
   * is right either way.
   */
  keys?: ChangeKeys;
  /**
   * The run lock: asked before the import is written, which is then written whole. With a `recordPlace` it is asked again
   * before the ledger entries, which are left out only when they are there by then.
   */
  shouldStop?: () => boolean;
  /** The app: asked last before the write, with the plan in the result. False when the admin confirmed another one. */
  confirm?: (planned: ImportResult) => boolean;
  /** The app: told once the rows are in the finance sheet, whatever fails after it. */
  onAdded?: (result: ImportResult) => void;
  /** The ledger is in the tool spreadsheet, not in the finance sheet. Only the app gives one, once the ledger is there. */
  recordPlace?: RecordPlace;
}

/** The ledger's place in the tool spreadsheet. A live import with one must be logged, with `LEDGER_TAB` summarised. */
export interface RecordPlace {
  /** The tool spreadsheet, through the run's logged ports. */
  sheets: Pick<Sheets, "listTabs" | "readCells" | "batchUpdate">;
  /** Every other open finance sheet: an old hidden ledger in any of them must be in the new one. */
  otherFinanceSheets: readonly Pick<Sheets, "listTabs" | "readCells">[];
  /**
   * The logs of the years the import asks for, read at each call: a second year must see what the first one did. By
   * year, its rows (`parseLog`), or null when it has no log yet. A year left out counts as not read, and the import is
   * refused.
   */
  readLogs: (years: readonly number[]) => Promise<ReadonlyMap<number, readonly LogRow[] | null>>;
}

export interface ImportOptions {
  /** Base name only; the IBAN is masked before it is stored or reported. */
  fileName: string;
  /** The CSV, read by the caller. */
  text: string;
  /** Parsed by the caller with parseAliasTable. */
  aliases: AliasTable;
  /** The program: its vendorName ("Amazon") for the Amazon checks. */
  program: Program;
  /** The record's start date, on its first import only. */
  start: CalendarDate | null;
  /**
   * Take only the lines booked in this year, the finance sheet's. The others are left out and counted in
   * `skipped.otherYears`. An unreadable line or another account's file still stops the run, whatever its year. Absent:
   * every line, so a file with a line of a year the sheet has no month tab for is refused.
   */
  year?: number;
  dryRun: boolean;
  target: SpreadsheetTarget;
  now: Date;
  formats?: readonly BankFormat[];
}

export interface ImportedRow {
  tab: string;
  /** 0-based row on the tab; predicted in a dry run. */
  rowIndex: number;
  newTab: boolean;
  date: CalendarDate;
  vendor: string;
  /** Signed: negative = debit. */
  amountCents: number;
  kind: RowKind;
  /** The card fee inside a cash row's amount: 0 when the bank names none, null for a row of another kind. */
  cashFeeCents: number | null;
  /** The bank names another charge in a cash row's amount, so `cashFeeCents` isn't all of it. */
  cashFeeNotRead?: boolean;
  category: string;
  /** The Tag written ("" when none, or when the tab has no Tag column). */
  tag: string;
  details: string;
  reference: string;
  /** What decided the Category. */
  rule: string;
  counterparty: string;
  bankCategory: string | null;
  aliasMatched: boolean;
}

export interface NewVendor {
  counterparty: string;
  count: number;
  totalCents: number;
  bankCategory: string | null;
  firstDate: CalendarDate;
}

/** What is known of a write: a 5xx or a lost connection may come after Google applied it. */
export type WriteState = "applied" | "not applied" | "not known";

/** Which refusal `fatal` words, for a caller that has its own words for it. */
export type ImportRefusal =
  | "unknown-format"
  /** `problems` has one sentence for each. */
  | "unreadable-rows"
  | "no-rows"
  /** A live import with a `recordPlace` that nothing logs. */
  | "not-logged"
  | LedgerStop["refusal"]
  | LedgerRefusal
  | "log-not-read"
  | "import-time-lost"
  | "last-import-stopped"
  /** Five rows or more look like lines of the ledger in other words (`inOtherWords`). */
  | "in-other-words"
  | "no-dropdown"
  | "category-not-in-dropdown"
  | PlanRefused["refusal"]
  /** `shouldStop` said so. */
  | "stopped"
  /** `confirm` said so. */
  | "not-confirmed"
  | "write-failed"
  /** The rows are in the finance sheet, and their ledger entries aren't known to be in the tool spreadsheet. */
  | "record-write-failed";

export interface ImportResult {
  dryRun: boolean;
  formatLabel: string | null;
  accountMasked: string | null;
  fileMasked: string;
  dateRange: { first: CalendarDate; last: CalendarDate } | null;
  importStart: CalendarDate | null;
  /** Booked plus pending rows. */
  rowsInFile: number;
  imported: ImportedRow[];
  /** False when the batch was not applied (dry run, fatal, failed write), or with a `recordPlace` may not have been. */
  written: boolean;
  /** With a `recordPlace` only, once the run wrote: what is known of the rows and of their ledger entries. */
  writes?: { rows: WriteState; record: WriteState };
  /**
   * With `write-failed` and `record-write-failed` only: what the failed write threw, what is known of it, and whether the
   * next import may be refused for it.
   */
  failure?: { error: unknown; state: WriteState; blocksNext: boolean };
  /** There whenever `fatal` is: which refusal it words. */
  refusal?: ImportRefusal;
  /** The import `last-import-stopped` found, the oldest when there are more. */
  stopped?: StoppedImport;
  /** With `year-without-months` only: the bookings' years the sheet has no month tab for. */
  yearsWithoutMonths?: number[];
  /** With `category-not-in-dropdown` only. */
  categoriesNotInDropdown?: string[];
  /** The ledger the run went by, as read before any write. Absent when the run stopped before it had one. */
  record?: Ledger;
  /**
   * The new rows that look like lines of the ledger in other words, over every year in the file: how many, and what a
   * file that starts on `from` would have (`OtherWords`). Absent when there are none.
   */
  inOtherWords?: Pick<OtherWords, "from" | "still" | "later"> & { rows: number; left: NamedRow[] };
  perTab: { tab: string; isNew: boolean; headerFixed: boolean; rows: number; firstRow: number }[];
  skipped: {
    /** Every pending line of the file, whatever the year: it has no booking date, so no year yet. */
    pending: PendingRow[];
    alreadyImported: number;
    alreadyImportedByDate: { date: CalendarDate; count: number }[];
    beforeStart: number;
    /** With `year` only: the lines booked in other years, left out of every other count but `rowsInFile`. */
    otherYears?: BookedYear[];
  };
  newVendors: NewVendor[];
  credits: ImportedRow[];
  exchanges: ImportedRow[];
  amazon: { withOrderId: number; withoutOrderId: number };
  review: ReviewItem[];
  problems: string[];
  /** Notes that are neither review items nor problems. */
  info: string[];
  warnings: string[];
  fatal: string | null;
}

/** What a preview reads. None of it can write: the types have no method that does. */
export interface PreviewPorts {
  /** The finance sheet. */
  sheets: Pick<Sheets, "listTabs" | "readCells" | "readValidation">;
  /** The tool spreadsheet, and what an import needs besides once the ledger is in it (`RecordPlace`). */
  tool: { sheets: Pick<Sheets, "listTabs" | "readCells"> } & Pick<RecordPlace, "otherFinanceSheets" | "readLogs">;
}

/**
 * What importing the file would do, for the app: `runImport`'s own dry run, so the two can't differ. It goes by the
 * ledger in the tool spreadsheet once there is one, and by the finance sheet's until then. It reads the program's own
 * bank format only, never starts a ledger, and says nothing to any log.
 */
export async function previewImport(
  { sheets, tool }: PreviewPorts,
  opts: Pick<ImportOptions, "fileName" | "text" | "aliases" | "program" | "year" | "target" | "now">,
): Promise<ImportResult> {
  const batchUpdate = async (): Promise<never> => {
    throw new Error("A preview of an import only reads, but it tried to write");
  };
  const reads = (from: Pick<Sheets, "listTabs" | "readCells">) => ({
    listTabs: () => from.listTabs(),
    readCells: (title: string, a1Range?: string) => from.readCells(title, a1Range),
    batchUpdate,
  });
  return runForApp(
    {
      sheets: { ...reads(sheets), readValidation: (title, column) => sheets.readValidation(title, column) },
      tool: { ...tool, sheets: reads(tool.sheets) },
      keys: NO_KEYS,
    },
    { ...opts, dryRun: true },
  );
}

/** What an import from the app writes through: its run's logged ports, with `LEDGER_TAB` summarised. */
export interface AppImportPorts extends Pick<ImportPorts, "shouldStop" | "confirm" | "onAdded"> {
  /** The finance sheet. */
  sheets: ImportSheetsPort;
  /** The tool spreadsheet, and what an import needs besides once the ledger is in it. */
  tool: RecordPlace;
  keys: ChangeKeys;
}

/** The import `previewImport` showed, written: the same file, the same ledger and the program's own bank format. */
export async function importFromApp(
  ports: AppImportPorts & Required<Pick<AppImportPorts, "shouldStop" | "confirm" | "onAdded">>,
  opts: Pick<ImportOptions, "fileName" | "text" | "aliases" | "program" | "year" | "target" | "now">,
): Promise<ImportResult> {
  return runForApp(ports, { ...opts, dryRun: false });
}

async function runForApp(
  { tool, ...ports }: AppImportPorts,
  opts: Omit<ImportOptions, "start" | "formats">,
): Promise<ImportResult> {
  const inTool = (await ofRecord(tool.sheets.listTabs())).some((t) => t.title === LEDGER_TAB);
  return runImport(
    { ...ports, log: () => {}, ...(inTool ? { recordPlace: tool } : {}) },
    { ...opts, start: null, formats: FORMATS.filter((f) => f.id === opts.program.bankFormat) },
  );
}

export async function runImport(ports: ImportPorts, opts: ImportOptions): Promise<ImportResult> {
  const result = emptyResult(opts);
  const stop = (refusal: ImportRefusal, message: string): ImportResult => ({ ...result, fatal: message, refusal });

  if (opts.dryRun && opts.target.isProduction) {
    const warning = "Dry run against PRODUCTION: nothing is written.";
    result.warnings.push(warning);
    ports.log(warning);
  }

  // 1. Parse. Nothing is read from the sheet, or written, if any row is unreadable.
  let format: BankFormat;
  try {
    format = detectFormat(opts.text, opts.formats ?? FORMATS);
  } catch (err) {
    return stop("unknown-format", errorMessage(err));
  }
  const parsed = format.parse(opts.text);
  result.formatLabel = format.label;
  result.rowsInFile = parsed.booked.length + parsed.pending.length;
  if (parsed.account) result.accountMasked = maskAccount(parsed.account);
  if (parsed.booked.length > 0) {
    const dates = parsed.booked.map((r) => r.bookingDate).sort(compareDates);
    result.dateRange = { first: dates[0]!, last: dates.at(-1)! };
  }
  ports.log(
    `File: ${result.fileMasked} (${format.label}, account ${result.accountMasked ?? "unknown"}` +
      (result.dateRange ? `, ${formatDate(result.dateRange.first)}–${formatDate(result.dateRange.last)} booking dates)` : ")"),
  );
  result.skipped.pending = parsed.pending;

  if (parsed.errors.length > 0) {
    for (const e of parsed.errors) result.problems.push(`Line ${e.line}: ${e.reason}`);
    return stop(
      "unreadable-rows",
      `${parsed.errors.length} row(s) in the file could not be read; nothing was written. Fix the file or the parser and run again.`,
    );
  }
  if (result.rowsInFile === 0) return stop("no-rows", "The file has no rows.");

  // One year's lines. Lines with one fingerprint share a booking date, so leaving a year out never splits a group the
  // ledger counts.
  const { year } = opts;
  const booked = year === undefined ? parsed.booked : parsed.booked.filter((r) => r.bookingDate.year === year);
  if (year !== undefined) result.skipped.otherYears = importYears(parsed.booked).filter((y) => y.year !== year);

  // 2 and 3. Read the ledger and work out which rows are new.
  const { recordPlace } = ports;
  const keys = ports.keys ?? NO_KEYS;
  if (recordPlace && !opts.dryRun && keys === NO_KEYS) {
    return stop(
      "not-logged",
      "This import isn't logged, so nothing could tell later whether it had finished. Nothing was imported.",
    );
  }
  const tabs = await ports.sheets.listTabs();
  const record = await openRecord(tabs, ports.sheets, opts.now, recordPlace);
  if ("fatal" in record) return { ...result, ...record };
  const { ledger, recordSheetId } = record;
  result.record = ledger;
  result.info.push(...record.notes);
  const refused = ledgerStop(ledger, { start: opts.start, account: parsed.account });
  if (refused) return { ...result, ...refused };

  const start = ledger.exists ? ledger.start! : opts.start!;
  result.importStart = start;
  const against = (rows: readonly BankRow[]) =>
    diffAgainstLedger(rows, ledger, start, (row) => fingerprint(format.id, parsed.account, row));
  const diff = against(booked);
  result.skipped.alreadyImported = diff.alreadyImported.length;
  result.skipped.alreadyImportedByDate = countByDate(diff.alreadyImported);
  result.skipped.beforeStart = diff.beforeStart.length;
  result.info.push(...diff.info);
  const entryOf = (row: BankRow) => toSheetEntry(row, opts.aliases, opts.program.vendorName);
  const named = (row: BankRow): NamedRow => ({
    date: row.bookingDate,
    vendor: entryOf(row).vendor,
    amountCents: row.amountCents,
  });
  // Over every year in the file, whichever is asked for: two years with a few each are one change at the bank.
  const words = otherWordsIn(year === undefined ? diff : against(parsed.booked), ledger);
  if (words) {
    result.inOtherWords = { ...words, rows: words.rows.length, left: words.left.map(named) };
    if (words.rows.length >= TOO_MANY_IN_OTHER_WORDS) {
      return stop(
        "in-other-words",
        `${words.rows.length} rows have the date and amount of a ledger row that the file no longer has, in another booking text, so they may be in the sheet already; nothing was written. ` +
          (words.later > 0
            ? `The same file from ${formatDate(words.from)} on can be imported${words.left.length > 0 ? `, but lacks ${words.left.length} other new row(s)` : ""}.`
            : `The file has ${words.left.length} other new row(s).`),
      );
    }
  }
  if (diff.toImport.length === 0) return result;

  // 4. The sheet: Template, the dropdown and the month tabs the rows land in.
  const templateTab = tabs.find((t) => t.title === TEMPLATE_TAB);
  if (!templateTab) {
    return stop("no-template", `There is no "${TEMPLATE_TAB}" tab. Make it first; see the README (Month tabs and the Template tab).`);
  }
  const grids = new Map<string, CellInfo[][]>();
  const validation = new Map<string, ColumnValidation>();
  const readTab = async (title: string) => {
    const grid = await ports.sheets.readCells(title);
    grids.set(title, grid);
    const category = categoryColumn(grid);
    if (category !== null) validation.set(title, await ports.sheets.readValidation(title, category));
  };
  await readTab(TEMPLATE_TAB);

  const options = validation.get(TEMPLATE_TAB)?.options ?? [];
  if (options.length === 0) {
    return stop("no-dropdown", `The "${TEMPLATE_TAB}" tab has no Category dropdown list to check the aliases against; see the README.`);
  }
  const unknown = allCategories(opts.aliases).filter((c) => !options.includes(c));
  if (unknown.length > 0) {
    result.categoriesNotInDropdown = unknown;
    return stop(
      "category-not-in-dropdown",
      `These Categories in the alias file are not in the dropdown on "${TEMPLATE_TAB}": ${unknown.map((c) => `"${c}"`).join(", ")}. Nothing was written.`,
    );
  }

  const planned: PlannedRow[] = diff.toImport.map(({ row, fingerprint: fp }) => ({
    row,
    fingerprint: fp,
    entry: entryOf(row),
  }));
  const touched = new Set(planned.map((p) => monthTabTitle(p.row.bookingDate.year, p.row.bookingDate.month)));
  for (const tab of tabs) if (touched.has(tab.title)) await readTab(tab.title);

  // 5. Plan.
  const outcome = planWrites({
    rows: planned,
    tabs,
    grids,
    validation,
    ledger,
    ...(recordSheetId === undefined ? {} : { recordSheetId }),
    start: ledger.exists ? null : start,
    account: parsed.account,
    source: result.fileMasked,
    importedAt: opts.now,
  });
  if ("fatal" in outcome) return { ...result, ...outcome };
  const { plan } = outcome;
  // Nothing is awaited between here and the write. Another run may have imported these rows since the ledger was read.
  if (!opts.dryRun && ports.shouldStop?.()) {
    return stop("stopped", "Stopped before the import was written. Nothing was imported.");
  }

  fillImported(result, plan.tabs);
  for (const p of planned) {
    if (normaliseName(p.entry.vendor) !== normaliseName(opts.program.vendorName)) continue;
    result.amazon[p.row.amazonOrderIds.length > 0 ? "withOrderId" : "withoutOrderId"]++;
  }
  const again = planned.filter((p) => words?.rows.includes(p.row));
  result.review.push(
    ...entryReview(planned),
    ...plan.review,
    ...again.map((p): ReviewItem => ({
      kind: "in-other-words",
      text: `${whereIn(p)}: the ledger has a row of this date and amount that the file no longer has; the booking text may have changed.`,
      row: named(p.row),
    })),
    ...hiddenReview(tabs),
  );
  ports.log(`${opts.dryRun ? "Would import" : "Importing"} ${result.imported.length} rows into ${plan.tabs.length} tab(s)`);
  if (opts.dryRun) return result;
  if (ports.confirm?.(result) === false) return stop("not-confirmed", "The import isn't the one that was confirmed. Nothing was imported.");

  // 6. Write: one batch, all or nothing; with a recordPlace the rows' batch, then the ledger entries'. The Why is the
  // key too, so every batch of this import joins its Change, and another import in the same run gets its own.
  const why = importWhy(result.fileMasked, opts.now);
  try {
    await keys.under(why, why, () => ports.sheets.batchUpdate(plan.requests));
  } catch (err) {
    const nothing = `The write failed and nothing was applied: ${errorMessage(err)}`;
    const rows = stateAfter(err);
    // The write path refuses before it logs, so the next import has nothing to find.
    const blocksNext = recordPlace !== undefined && !(err instanceof WriteRefused);
    result.failure = { error: err, state: rows, blocksNext };
    if (!recordPlace) return stop("write-failed", nothing);
    result.writes = { rows, record: "not applied" };
    if (!blocksNext) return stop("write-failed", nothing);
    const known =
      rows === "not applied" ? " and nothing was applied" : ", and it isn't known whether the rows are in the finance sheet";
    return stop("write-failed", `The write failed${known}: ${sentence(err)} ${NEXT_MAY_BE_REFUSED}`);
  }
  result.written = true;
  ports.onAdded?.(result);
  if (recordPlace) {
    try {
      // Asleep since the rows went in, this Mac may have had its import finished by the other one. Its lines aren't added
      // again then. Without them they are added whatever the lock says: left out, rows whose import the other Mac let go of
      // would be in with nothing to show it, where lines too many refuse the next import.
      const mayBeThere = ports.shouldStop?.() === true;
      if (!mayBeThere || !(await hasLinesOf(recordPlace.sheets, opts.now, plan.tabs))) {
        await keys.under(why, why, () => recordPlace.sheets.batchUpdate(plan.recordRequests!));
      }
    } catch (err) {
      const state = stateAfter(err);
      result.writes = { rows: "applied", record: state };
      result.failure = { error: err, state, blocksNext: true };
      const n = result.imported.length;
      const [rows, lines] = n === 1 ? ["1 row is", "its line"] : [`${n} rows are`, "their lines"];
      return stop(
        "record-write-failed",
        state === "not applied"
          ? `The ${rows} in the finance sheet, but ${lines} couldn't be added to the import record: ${sentence(err)} The next import is refused until support has repaired this one. Call support.`
          : `The ${rows} in the finance sheet, but it isn't known whether ${lines} ${n === 1 ? "is" : "are"} in the import record: ${sentence(err)} ${NEXT_MAY_BE_REFUSED}`,
      );
    }
    result.writes = { rows: "applied", record: "applied" };
  }

  // 7. Check what landed: the rows in the finance sheet, the ledger where it was written.
  const after = await ports.sheets.listTabs();
  const afterGrids = new Map<string, CellInfo[][]>();
  const readBack = async (tab: TabInfo | undefined, sheets: Pick<Sheets, "readCells">) => {
    if (tab) afterGrids.set(tab.title, await sheets.readCells(tab.title));
    return tab ? [tab] : [];
  };
  const monthTabs = after.filter((t) => t.title !== LEDGER_TAB);
  for (const { title } of plan.tabs) await readBack(monthTabs.find((t) => t.title === title), ports.sheets);
  const ledgerTabs = recordPlace ? await recordPlace.sheets.listTabs() : after;
  const ledgerTab = await readBack(ledgerTabs.find((t) => t.title === LEDGER_TAB), recordPlace?.sheets ?? ports.sheets);
  result.problems.push(...checkImport(plan.expected, { tabs: [...monthTabs, ...ledgerTab], grids: afterGrids }));
  return result;
}

/** Whether the ledger there has a line that the import of this time added for one of these month tabs. */
async function hasLinesOf(
  sheets: Pick<Sheets, "readCells">,
  importedAt: Date,
  tabs: readonly { title: string }[],
): Promise<boolean> {
  const cells = await sheets.readCells(LEDGER_TAB);
  const importedAts = ledgerImportedAts(cells);
  return readLedger(cells).rows.some(
    ({ tab }, i) => importedAts[i] === importedAt.toISOString() && tabs.some((t) => t.title === tab),
  );
}

/** "May be": whether the rows were logged, or their ledger entries landed, isn't known here. The next import finds out. */
const NEXT_MAY_BE_REFUSED = "The next import may be refused until support has checked this one. Call support.";

/** What is known of a write that failed: not applied when Google or the write path refused it, else not known. */
function stateAfter(err: unknown): WriteState {
  return err instanceof WriteRefused || refusedByGoogle(err) ? "not applied" : "not known";
}

/** An error's words, ending as a sentence does, for one to follow. */
function sentence(err: unknown): string {
  return `${errorMessage(err).replace(/\.$/, "")}.`;
}

/** The ledger the run goes by, and its tab's sheet ID when it's in the tool spreadsheet; or why the run stops. */
type OpenedRecord =
  | { ledger: Ledger; recordSheetId?: number; notes: string[] }
  | (Pick<ImportResult, "stopped"> & { fatal: string; refusal: ImportRefusal });

/**
 * The finance sheet's ledger, or with a `recordPlace` the tool spreadsheet's. That one must hold every open finance
 * sheet's old lines (`placeLedger`), and every earlier import must have finished (`checkStoppedImport`). In that order:
 * an import into an old ledger is one the new one lacks, and copying it over is what helps, not finishing it.
 */
async function openRecord(
  tabs: readonly TabInfo[],
  sheets: Pick<Sheets, "readCells">,
  now: Date,
  place?: RecordPlace,
): Promise<OpenedRecord> {
  const cells = tabs.some((t) => t.title === LEDGER_TAB) ? await ofRecord(sheets.readCells(LEDGER_TAB)) : null;
  let finance: Ledger;
  try {
    finance = readLedger(cells);
  } catch (err) {
    return { fatal: `The ${LEDGER_TAB} tab cannot be read: ${errorMessage(err)}`, refusal: "record-unreadable" };
  }
  if (!place) return { ledger: finance, notes: [] };

  const record = await readToolRecord(finance, place, now);
  if ("fatal" in record) return record;
  const { ledger, sheetId, note } = record;
  const check = checkStoppedImport(record.log, record.importedAts, record.oldestYear);
  if (check.kind === "refused") {
    const stopped = check.refusal === "last-import-stopped" ? { stopped: check.stopped } : {};
    return { fatal: check.message, refusal: check.refusal, ...stopped };
  }
  return { ledger, recordSheetId: sheetId, notes: note === null ? [] : [note] };
}

/** The tool spreadsheet's ledger, and the logs that say whether every import in it finished. */
export interface ToolRecord {
  ledger: Ledger;
  /** Each of its lines' `Imported at`, in its order. */
  importedAts: string[];
  sheetId: number;
  note: string | null;
  log: LogGroups;
  /** The oldest year whose log was read. */
  oldestYear: number;
}

/**
 * A sheet that holds the ledger, or an old one, couldn't be read. That says nothing about the ledger, so trying again can
 * help, where a ledger that makes no sense is a refusal. `cause` is what the read threw.
 */
export class RecordNotRead extends Error {
  override name = "RecordNotRead";
  constructor(cause: unknown) {
    super(`The ${LEDGER_TAB} couldn't be read: ${errorMessage(cause)}`, { cause });
  }
}

/** A read of the ledger, or for one. */
async function ofRecord<T>(read: Promise<T>): Promise<T> {
  try {
    return await read;
  } catch (err) {
    throw new RecordNotRead(err);
  }
}

/**
 * The tool spreadsheet's ledger, once it holds every open finance sheet's old lines, and this year's log and last year's.
 * Throws `RecordNotRead` when a sheet can't be read.
 */
export async function readToolRecord(
  finance: Ledger,
  place: PreviewPorts["tool"],
  now: Date,
): Promise<ToolRecord | { fatal: string; refusal: ImportRefusal }> {
  const others: Ledger[] = [];
  for (const other of place.otherFinanceSheets) {
    const old = (await ofRecord(other.listTabs())).some((t) => t.title === LEDGER_TAB);
    const cells = old ? await ofRecord(other.readCells(LEDGER_TAB)) : null;
    try {
      others.push(readLedger(cells));
    } catch (err) {
      return {
        fatal: `Another finance sheet's ${LEDGER_TAB} tab cannot be read: ${errorMessage(err)}`,
        refusal: "record-unreadable",
      };
    }
  }

  const tab = (await ofRecord(place.sheets.listTabs())).find((t) => t.title === LEDGER_TAB);
  const cells = tab ? await ofRecord(place.sheets.readCells(LEDGER_TAB)) : null;
  let tool: Ledger;
  let importedAts: string[];
  try {
    tool = readLedger(cells);
    importedAts = ledgerImportedAts(cells);
  } catch (err) {
    return {
      fatal: `The tool spreadsheet's ${LEDGER_TAB} tab cannot be read: ${errorMessage(err)}`,
      refusal: "record-unreadable",
    };
  }

  // "app": the import never starts a ledger in the tool spreadsheet, whoever runs it.
  const placed = placeLedger({ tool, finance, others, via: "app" });
  if (placed.kind === "refused") return { fatal: placed.message, refusal: placed.refusal };

  // An import is logged in its own local year's log, so just after New Year the last one is in the year before's.
  const years = [now.getFullYear() - 1, now.getFullYear()];
  const logs = await place.readLogs(years);
  const unread = years.filter((y) => logs.get(y) === undefined);
  if (unread.length > 0) {
    return {
      fatal: `The log for ${unread.join(" and ")} wasn't read, so it isn't known whether every earlier import finished. Nothing was imported. Call support.`,
      refusal: "log-not-read",
    };
  }
  const log = groupLog(years.flatMap((y) => logs.get(y) ?? []));
  return { ledger: tool, importedAts, sheetId: tab!.sheetId, note: placed.note, log, oldestYear: years[0]! };
}

function emptyResult(opts: ImportOptions): ImportResult {
  return {
    dryRun: opts.dryRun,
    formatLabel: null,
    accountMasked: null,
    fileMasked: maskIban(opts.fileName),
    dateRange: null,
    importStart: null,
    rowsInFile: 0,
    imported: [],
    written: false,
    perTab: [],
    skipped: { pending: [], alreadyImported: 0, alreadyImportedByDate: [], beforeStart: 0 },
    newVendors: [],
    credits: [],
    exchanges: [],
    amazon: { withOrderId: 0, withoutOrderId: 0 },
    review: [],
    problems: [],
    info: [],
    warnings: [],
    fatal: null,
  };
}

function fillImported(result: ImportResult, tabs: readonly PlannedTab[]): void {
  for (const tab of tabs) {
    result.perTab.push({ tab: tab.title, isNew: tab.isNew, headerFixed: tab.headerFixed, rows: tab.rows.length, firstRow: tab.startRow });
    tab.rows.forEach(({ row, entry }, i) => {
      result.imported.push({
        tab: tab.title,
        rowIndex: tab.startRow + i,
        newTab: tab.isNew,
        date: row.bookingDate,
        vendor: entry.vendor,
        amountCents: row.amountCents,
        kind: row.kind,
        cashFeeCents: row.kind === "cash" ? (row.cashFeeCents ?? 0) : null,
        ...(row.cashFeeNotRead ? { cashFeeNotRead: true } : {}),
        category: entry.category,
        tag: tab.hasTag ? entry.tags.join(TAG_SEPARATOR) : "",
        details: entry.details,
        reference: entry.reference,
        rule: entry.rule,
        counterparty: row.counterparty,
        bankCategory: row.bankCategory,
        aliasMatched: entry.aliasMatched,
      });
    });
  }
  result.credits = result.imported.filter((r) => r.amountCents > 0 && r.kind !== "currency-exchange");
  result.exchanges = result.imported.filter((r) => r.kind === "currency-exchange");
  result.newVendors = newVendors(result.imported);
}

function newVendors(rows: readonly ImportedRow[]): NewVendor[] {
  const groups = new Map<string, NewVendor>();
  for (const r of rows.filter((x) => !x.aliasMatched)) {
    const g = groups.get(r.counterparty);
    if (!g) {
      groups.set(r.counterparty, { counterparty: r.counterparty, count: 1, totalCents: r.amountCents, bankCategory: r.bankCategory, firstDate: r.date });
    } else {
      g.count++;
      g.totalCents += r.amountCents;
      g.bankCategory ??= r.bankCategory;
      if (compareDates(r.date, g.firstDate) < 0) g.firstDate = r.date;
    }
  }
  return [...groups.values()].sort((a, b) => b.count - a.count || a.counterparty.localeCompare(b.counterparty));
}

/** The row-level review items: Amazon without an order ID, several order IDs, unread foreign details. */
function entryReview(planned: readonly PlannedRow[]): ReviewItem[] {
  const text = {
    "amazon-no-order-id": "Amazon row without an order ID",
    "several-order-ids": "several different order IDs, Reference left empty",
    "foreign-not-read": "foreign-currency details not read",
  } as const;
  return planned.flatMap((p) => p.entry.flags.map((flag): ReviewItem => ({ kind: flag, text: `${whereIn(p)}: ${text[flag]}` })));
}

const whereIn = ({ row }: PlannedRow) => `${formatDate(row.bookingDate)} ${(Math.abs(row.amountCents) / 100).toFixed(2)} ${row.counterparty} (line ${row.line})`;

/** Template and the ledger should be hidden. */
function hiddenReview(tabs: readonly { title: string; hidden?: boolean }[]): ReviewItem[] {
  return tabs
    .filter((t) => (t.title === TEMPLATE_TAB || t.title === LEDGER_TAB) && !t.hidden)
    .map((t) => ({ kind: "not-hidden" as const, text: `The "${t.title}" tab is visible; hide it.` }));
}

function countByDate(rows: readonly BankRow[]): { date: CalendarDate; count: number }[] {
  const counts = new Map<string, { date: CalendarDate; count: number }>();
  for (const { bookingDate } of rows) {
    const key = formatDate(bookingDate);
    counts.set(key, { date: bookingDate, count: (counts.get(key)?.count ?? 0) + 1 });
  }
  return [...counts.values()].sort((a, b) => compareDates(a.date, b.date));
}

function categoryColumn(grid: readonly (readonly CellInfo[])[]): number | null {
  try {
    return findHeader(
      grid.map((r) => r.map((c) => c.text)),
      ["Category"],
    ).columns.Category!;
  } catch {
    return null;
  }
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
