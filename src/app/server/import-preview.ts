// What importing a bank export would do, or why it can't be imported, in the admin's words. The plan and the refusals are
// the importer's own dry run (previewImport); this file gives it the vendor rules and the import record's place, and
// words what it says. The importer's sentences are for support at the command line, so none of them is shown. Reads
// only, and keeps nothing.

import { createHash } from "node:crypto";
import { maskExportName, scrubBankIds } from "../../shared/bank-ids";
import type { DriveTarget, SpreadsheetTarget } from "../../shared/config";
import { type CalendarDate, formatDate } from "../../shared/dates";
import { sheetForDate } from "../../shared/finance-sheets/list";
import { NO_FINANCE_SHEETS, NoFinanceSheets, type YearSheet } from "../../shared/finance-sheets/open";
import { type LogRow, parseLog } from "../../shared/log/read";
import { NO_RECEIPT } from "../../shared/no-receipt";
import { PlainError } from "../../shared/plain-error";
import type { Program } from "../../shared/program";
import { formatDateFor, formatIncomingIn, formatMoneyFor } from "../../shared/program-format";
import { loadRules } from "../../shared/rules/load";
import { SETTINGS_TAB } from "../../shared/settings";
import { parseMonthTab } from "../../shared/tabs";
import { isKept, missingFolder } from "../../tools/import-bank-statement/keep-export";
import {
  againstRecord,
  type BookedYear,
  type ImportOptions,
  type ImportResult,
  type NamedRow,
  previewImport,
  type PreviewPorts,
  RecordNotRead,
  type ReviewItem,
} from "../../tools/import-bank-statement/run";
import type { ImportPreview, ImportRefusalKind } from "../api";
import { feeOfRow } from "./cash-lines";
import type { LogReader } from "./log-reader";
import { monthAndYear, monthsInWords, plural } from "./month-words";
import { NO_OTHER_CREDITS, otherCreditsCategoryIn } from "./rules";
import { toldWhy } from "./told";
import type { ReadPorts, Targets } from "./work-ports";

/** 5 MB, as a Mac counts them: the most a bank export may have. A year's is a few hundred KB. */
export const MAX_FILE_BYTES = 5_000_000;

/** The bank export as it came. */
export interface BankFile {
  name: string;
  bytes: Uint8Array;
}

/** Where a preview reads. `ports` refuse every write. */
export interface PreviewWork {
  ports: ReadPorts;
  program: Program;
  financeSheets: Targets["financeSheets"];
  tool: SpreadsheetTarget;
  /** Where the file is kept. */
  drive: () => DriveTarget;
  logs: LogReader;
  /** The sentence naming the run that is going, or null when none is. */
  otherRun(): Promise<string | null>;
  /** The import's own (RunKindDef). */
  addsCashLines?: true;
}

const CHANGED_FILE =
  "This isn't the bank's CSV export as it was downloaded. Download it again, not the PDF statement, and choose it here without saving it in another app first.";

type Refusal = Extract<ImportPreview, { state: "refused" }>;
type Ready = Extract<ImportPreview, { state: "ready" }>;

/** A file that can be imported: what importing it would do, and what it was worked out from, for the import to go by. */
export interface PlannedImport {
  preview: Ready;
  /** The years with new rows, oldest first. */
  parts: YearPart[];
  text: string;
  aliases: ImportOptions["aliases"];
}

/** One finance sheet's share of an import: a write of its own, confirmed by its own digest. */
export interface YearPart extends YearSheet {
  digest: string;
}

export async function importPreview(work: PreviewWork, file: BankFile): Promise<ImportPreview> {
  const planned = await planImport(work, file);
  return "preview" in planned ? planned.preview : planned;
}

export async function planImport(work: PreviewWork, file: BankFile): Promise<PlannedImport | Refusal> {
  const { ports, program, tool, drive } = work;
  const text = readUtf8(file.bytes);
  if (text === null) return refused("unknown-format", CHANGED_FILE);

  const toolSheets = await ports.openSheets(tool);
  const otherCredits = otherCreditsCategoryIn(await toolSheets.readCells(SETTINGS_TAB));
  const rules = await loadRules(toolSheets, { otherCreditsCategory: otherCredits ?? "" });
  if (!rules.ok && rules.why === "not set up") return refused("rules-not-ready", rules.sentences.join(" "));
  // The reader's words for a blank setting would name an empty Category.
  if (otherCredits === null) return refused("rules-not-ready", NO_OTHER_CREDITS);
  if (!rules.ok) return refused("rules-not-ready", [RULES_NEED_FIXING, ...rules.sentences].join(" "));

  const aliases = rules.book.table;
  const plan = await planYears(work, toolSheets, { fileName: file.name, text, aliases, program, now: ports.now() });
  if ("state" in plan) return plan;

  const digests = plan.years.map(({ year, result }) => digestOf(result, file, program, year));
  const preview: PlannedImport["preview"] = {
    ...ready(plan, file, program, sha256(JSON.stringify(digests))),
    ...(work.addsCashLines ? { cashLines: cashLinesOf(plan.whole, program) } : {}),
  };
  if (preview.bookings !== null) {
    const kept = { bytes: file.bytes, program, target: drive() };
    const inDrive = await ports.openDrive();
    // The import keeps the file before it adds a row, so without the folder it would only fail after the click.
    const missing = await missingFolder(inDrive, kept);
    if (missing !== null) return refused("folder-not-in-drive", folderMissing(missing));
    if (preview.counts.new === 0) preview.kept = await isKept(inDrive, kept);
  }
  const parts = plan.years.flatMap(({ year, target, result }, i) =>
    result.imported.length > 0 ? [{ year, target, digest: digests[i]! }] : [],
  );
  return { preview, parts, text, aliases };
}

/** Whether a row to import is a cash withdrawal, by its Category, as a month's cash has it. */
export function isWithdrawalOf({ cashWithdrawalCategory }: Pick<Program, "cashWithdrawalCategory">) {
  const own = cashWithdrawalCategory.trim().toLowerCase();
  return ({ category }: { category: string }): boolean => category.trim().toLowerCase() === own;
}

/** Whether the import's notes name a row of that date and amount as a possible duplicate. */
export function mayBeDuplicateIn({ review }: Pick<ImportResult, "review">) {
  const key = ({ date, amountCents }: Pick<NamedRow, "date" | "amountCents">): string =>
    `${formatDate(date)}|${amountCents}`;
  const noted = new Set(review.flatMap(({ kind, row }) => (DUPLICATE_OF[kind] && row ? [key(row)] : [])));
  return (row: Pick<NamedRow, "date" | "amountCents">): boolean => noted.has(key(row));
}

/** What the file itself says of its new cash withdrawals. Whether one is on the Cash tab already only the run looks up. */
function cashLinesOf(result: ImportResult, program: Program): NonNullable<Ready["cashLines"]> {
  const mayBeDuplicate = mayBeDuplicateIn(result);
  const withdrawals = result.imported.filter(isWithdrawalOf(program)).map((r) => {
    const named = `${formatDateFor(program, r.date)}, ${formatMoneyFor(program, Math.abs(r.amountCents))}`;
    return { named, isTwice: mayBeDuplicate(r), fee: feeOfRow(r) };
  });
  const own = withdrawals.filter((w) => !w.isTwice);
  return {
    withdrawals: own.flatMap(({ fee, named }) => (fee === null ? [] : [named])),
    fees: own.flatMap(({ fee }) => (fee ? [formatMoneyFor(program, fee)] : [])),
    unknown: own.flatMap(({ fee, named }) => (fee === null ? [named] : [])),
    duplicates: withdrawals.flatMap(({ isTwice, named }) => (isTwice ? [named] : [])),
  };
}

interface PlannedYear extends YearSheet {
  result: ImportResult;
}

/** Lines left out as booked before imports start, and that date. Each sheet's own record can have its own. */
interface BeforeStart {
  start: CalendarDate;
  rows: number;
}

interface Plan {
  years: PlannedYear[];
  whole: ImportResult;
  beforeStart: BeforeStart[];
}

/**
 * The importer's plan for each open year the file has lines for, oldest first, and `whole`: all of them as one. The oldest
 * is always planned: its plan is also what refuses the file itself and finds an import that stopped.
 */
async function planYears(
  { ports, program, financeSheets, logs, otherRun }: PreviewWork,
  toolSheets: PreviewPorts["tool"]["sheets"],
  opts: Pick<ImportOptions, "fileName" | "text" | "aliases" | "program" | "now">,
): Promise<Plan | Refusal> {
  const several = financeSheets.length > 1;
  /** Says whose year's sheet couldn't be read, when several are open. */
  const reading = async <T>(year: number | null, read: () => Promise<T>): Promise<T> => {
    try {
      return await read();
    } catch (err) {
      if (!several || year === null) throw err;
      throw new PlainError(toldWhy(err, sheetUnread(year)), { cause: err });
    }
  };
  const open = await Promise.all(
    financeSheets.map(async ({ year, target }) => {
      const from = await reading(year, () => ports.openSheets(target));
      const sheets: PreviewPorts["sheets"] = {
        listTabs: () => reading(year, () => from.listTabs()),
        readCells: (title, range) => reading(year, () => from.readCells(title, range)),
        readValidation: (title, column) => reading(year, () => from.readValidation(title, column)),
      };
      return { year, target, sheets };
    }),
  );
  // Nothing is written between the years' plans, and the logs are the longest reads.
  let read: ReturnType<typeof readLogs> | undefined;
  const planYear = async ({ year, target, sheets }: (typeof open)[number]): Promise<PlannedYear | Refusal> => {
    const otherFinanceSheets = open.filter((o) => o.target !== target).map((o) => o.sheets);
    const result = await previewImport(
      { sheets, tool: { sheets: toolSheets, otherFinanceSheets, readLogs: (y) => (read ??= readLogs(logs, y)) } },
      { ...opts, target, year: year ?? undefined },
    ).catch((err: unknown) => {
      // One that named its year's sheet keeps those words.
      throw err instanceof RecordNotRead ? new PlainError(toldWhy(err, RECORD_UNREAD), { cause: err }) : err;
    });
    // An import that is going looks like one that stopped, until its rows are in the record too.
    if (result.refusal === "last-import-stopped") {
      const going = await otherRun();
      if (going !== null) return refused("run-going", going);
    }
    return result.fatal === null ? { year, target, result } : refusal(result, opts.program, several ? year : null);
  };

  const [oldest, ...newer] = open;
  if (oldest === undefined) throw new NoFinanceSheets(NO_FINANCE_SHEETS);
  const first = await planYear(oldest);
  if ("state" in first) return first;
  const { record, skipped } = first.result;

  // A null year is config.json's one sheet, which takes every line.
  const elsewhere =
    oldest.year === null
      ? { new: [], alreadyIn: 0, beforeStart: 0 }
      : againstRecord(opts.text, { program, record: record!, open: new Set(open.flatMap((o) => o.year ?? [])) });
  if (elsewhere.new.length > 0) return noSheetFor(elsewhere.new, first.result, program);

  const years = [first];
  for (const sheet of newer) {
    if (!skipped.otherYears?.some((y) => y.year === sheet.year)) continue;
    const planned = await planYear(sheet);
    if ("state" in planned) return planned;
    years.push(planned);
  }

  const results = years.map((y) => y.result);
  const sum = (of: (r: ImportResult) => number) => results.reduce((n, r) => n + of(r), 0);
  // The pending rows, which have no year, and the file's dates are the same in each.
  const whole: ImportResult = {
    ...first.result,
    imported: results.flatMap((r) => r.imported),
    perTab: results.flatMap((r) => r.perTab),
    review: results.flatMap((r) => r.review),
    skipped: {
      ...skipped,
      alreadyImported: elsewhere.alreadyIn + sum((r) => r.skipped.alreadyImported),
      beforeStart: elsewhere.beforeStart + sum((r) => r.skipped.beforeStart),
    },
  };
  // The lines of years with no open sheet went by the oldest sheet's record.
  const byStart = new Map<string, BeforeStart>();
  results.forEach(({ importStart, skipped }, i) => {
    const rows = skipped.beforeStart + (i === 0 ? elsewhere.beforeStart : 0);
    if (rows === 0) return;
    const key = formatDate(importStart!);
    byStart.set(key, { start: importStart!, rows: rows + (byStart.get(key)?.rows ?? 0) });
  });
  return { years, whole, beforeStart: [...byStart.values()] };
}

/** New lines of years with no open finance sheet refuse the whole file: half of it would be for the admin to remember. */
function noSheetFor(lines: readonly BookedYear[], result: ImportResult, program: Program): Refusal {
  const finished = lines.filter(
    ({ year }) => sheetForDate(program.financeSheets ?? [], { year, month: 1, day: 1 }).kind === "finished",
  );
  const unlisted = lines.filter((l) => !finished.includes(l)).map((l) => l.year);
  if (unlisted.length > 0) {
    const years = unlisted.join(" and ");
    return refused(
      "year-not-in-sheet",
      `This file has bookings from ${years}, but there is no finance sheet for ${years}. ${callSupport(unlisted[0]!, result, program)}`,
    );
  }
  const { year, lines: rows } = finished[0]!;
  const words = result.inOtherWords;
  // With no other new row before the last one in other words, the finished years have only such rows when they have no
  // more new ones than there are of those. A later first day then leaves them all out, and nobody has to call support.
  const newInFinished = finished.reduce((n, l) => n + l.lines, 0);
  if (words && words.still + words.left.length === 0 && newInFinished <= words.rows) {
    const [payments, them] =
      rows === 1 ? ["a payment with this date and amount", "it"] : ["payments with these dates and amounts", "them"];
    return refused(
      "year-not-in-sheet",
      `${year} is finished, but this file has ${plural(rows, "row")} from ${year} that may be in its finance sheet already: An earlier import added ${payments}, but the bank's text for ${them} was different. Nothing was imported. ${words.later > 0 ? fromDay(words, program) : NOTHING_ELSE}`,
    );
  }
  return refused(
    "year-not-in-sheet",
    `${year} is finished, but this file has ${plural(rows, "row")} from ${year} that ${rows === 1 ? "isn't" : "aren't"} in its finance sheet. Call support.`,
  );
}

/** Around New Year the bank's file holds days of both years, and the ones before `year` don't have to wait for support. */
function callSupport(year: number, { dateRange }: ImportResult, program: Pick<Program, "dateFormat">): string {
  if (dateRange === null || dateRange.first.year >= year) return "Call support.";
  const lastDay = formatDateFor(program, { year: year - 1, month: 12, day: 31 });
  return `Call support to import them. To import the rows before them now, download the file again with ${lastDay} as its last day.`;
}

const folderMissing = (name: string): string =>
  `The folder "${name}" isn't in Drive, so there's nowhere to keep this file and none of it can be imported. Call support.`;

const sheetUnread = (year: number): string =>
  `Couldn't read the finance sheet for ${year}. Try again, and call support if it keeps happening.`;

export const RECORD_UNREAD = "Couldn't read the import record. Try again, and call support if it keeps happening.";

const RULES_NEED_FIXING = "The vendor rules need fixing before anything can be imported.";

/**
 * Null when the bytes aren't UTF-8, as the bank's are. Another app can save the file in another encoding: read all the
 * same, a row with an umlaut would have another fingerprint, and so be added a second time.
 */
export function readUtf8(bytes: Uint8Array): string | null {
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return null;
  }
}

/** The years' logs, for the importer's check that every earlier import finished. */
export async function readLogs(logs: LogReader, years: readonly number[]): Promise<Map<number, LogRow[] | null>> {
  const read = new Map<number, LogRow[] | null>();
  for (const year of years) {
    const log = await logs.find(year);
    read.set(year, log === null ? null : parseLog(await log.read(), year));
  }
  // On another drive every log looks missing. A year left out counts as not read, so the importer refuses.
  const none = [...read.values()].every((rows) => rows === null);
  return none && !(await logs.onToolDrive()) ? new Map() : read;
}

function ready(
  { whole: result, beforeStart }: Plan,
  file: BankFile,
  program: Program,
  digest: string,
): PlannedImport["preview"] {
  const { skipped, dateRange } = result;
  return {
    state: "ready",
    file: maskExportName(file.name),
    accountLastFour: result.record!.accountTail!,
    bookings: dateRange && {
      first: formatDateFor(program, dateRange.first),
      last: formatDateFor(program, dateRange.last),
    },
    counts: {
      new: result.imported.length,
      alreadyIn: skipped.alreadyImported,
      pending: skipped.pending.length,
      beforeStart: skipped.beforeStart,
    },
    months: result.perTab.map((t) => ({ name: monthOf(t.tab), rows: t.rows, isNew: t.isNew })),
    monthsInWords: tabsInWords(result.perTab),
    rows: result.imported.map((r) => ({
      date: formatDateFor(program, r.date),
      month: monthOf(r.tab),
      vendor: scrubBankIds(r.vendor),
      category: r.category,
      amount: amountOf(program, r.amountCents),
      ruleMatched: r.aliasMatched,
      needsNoReceipt: Object.hasOwn(NO_RECEIPT, r.category),
    })),
    nothing: nothingNew(result),
    notes: notesOf(result, program, beforeStart, howToLeaveOut(result, program)),
    digest,
  };
}

/** The import record says which rows were imported. It doesn't say that they are still in the sheet, so no words do. */
const DELETED_SINCE =
  "A row deleted from the finance sheet since then doesn't come in again: If one is missing, call support.";
export const NOTHING_NEW = `Every row in this file was imported before. ${DELETED_SINCE}`;
export const NOTHING_TO_ADD = "This file has no new rows to add.";

/** Rows that are pending, or from before imports start, were never imported. */
function nothingNew({ imported, skipped }: ImportResult): string | null {
  if (imported.length > 0) return null;
  if (skipped.pending.length + skipped.beforeStart === 0) return NOTHING_NEW;
  return skipped.alreadyImported === 0 ? NOTHING_TO_ADD : `${NOTHING_TO_ADD} ${DELETED_SINCE}`;
}

/** The importer's tabs are month tabs, whose titles it makes itself. */
function monthOf(tab: string): string {
  return monthAndYear(parseMonthTab(tab)!);
}

/** The months an import adds rows to, for a sentence. */
export function tabsInWords(perTab: ImportResult["perTab"]): string {
  return monthsInWords(perTab.map((t) => parseMonthTab(t.tab)!));
}

/** As the sheet shows it, where a payment out has no sign; the "+" tells a payment in, which only a Category does there. */
function amountOf(program: Pick<Program, "moneyFormat">, cents: number): string {
  return cents > 0 ? formatIncomingIn(program.moneyFormat, cents) : formatMoneyFor(program, Math.abs(cents));
}

type Formats = Pick<Program, "dateFormat" | "moneyFormat">;

/** A row by its date, vendor and amount, for a sentence. */
const nameOf = (program: Formats, { date, vendor, amountCents }: NamedRow): string =>
  `${formatDateFor(program, date)}, ${scrubBankIds(vendor)}, ${amountOf(program, amountCents)}`;

/** Why a row may be a duplicate. */
const DUPLICATE_OF: Partial<Record<ReviewItem["kind"], string>> = {
  "possible-duplicate": "The month already has a line with this date and amount that no import added.",
  "in-other-words":
    "An earlier import added a payment with this date and amount, but the bank's text for it was different.",
};

function notesOf(
  { review, skipped, importStart }: ImportResult,
  program: Program,
  beforeStart: readonly BeforeStart[] = skipped.beforeStart > 0
    ? [{ start: importStart!, rows: skipped.beforeStart }]
    : [],
  leaveOut: string | null = null,
): string[] {
  const notes = review.flatMap(({ kind, row }) => {
    const why = DUPLICATE_OF[kind];
    return why && row ? [`${nameOf(program, row)} may be a duplicate. ${why}`] : [];
  });
  if (leaveOut !== null) notes.push(leaveOut);
  const pending = skipped.pending.length;
  if (pending > 0)
    notes.push(
      pending === 1
        ? "1 row is still pending at the bank, so it's left out. It comes with a later export, once it's booked."
        : `${pending} rows are still pending at the bank, so they're left out. They come with a later export, once they're booked.`,
    );
  for (const { start, rows } of beforeStart)
    notes.push(
      `${plural(rows, "row")} booked before ${formatDateFor(program, start)}, when imports start, ${rows === 1 ? "is" : "are"} left out.`,
    );
  return notes;
}

/**
 * How to import the rest of the file without the rows that an earlier import may have added in other words. Null when a
 * later first day would lose another new row, or when there is no other. Not in a year's digest: it speaks of the whole
 * file, and once the first year's rows are in it changes.
 */
function howToLeaveOut({ inOtherWords: words, review }: ImportResult, program: Program): string | null {
  const noted = review.filter((r) => r.kind === "in-other-words").length;
  // While the sheets still have a record each, `words` is the oldest one's only.
  if (!words || words.rows !== noted || words.still + words.left.length > 0 || words.later === 0) return null;
  return `To import the other rows without ${noted === 1 ? "that one" : `those ${noted}`}, download the file again with ${formatDateFor(program, words.from)} as its first day.`;
}

/** The most rows a refusal names. */
const NAMED = 5;

type InOtherWords = NonNullable<ImportResult["inOtherWords"]>;

const fromDay = ({ from }: Pick<InOtherWords, "from">, program: Formats): string =>
  `To import the other new rows, download the file again with ${formatDateFor(program, from)} as its first day.`;

const NOTHING_ELSE = "No other row in this file is new.";

/**
 * A file from the day it names goes in: it has none of these rows, or too few of them to be refused again. With no new
 * row to download again it names no day, since a payment booked late could be missing from that file unseen. The next
 * file, refused like this one, gets a day that goes by all its rows.
 */
function inOtherWords(words: InOtherWords, program: Formats): string {
  const { rows, still, later, left } = words;
  const says = [
    `${rows} rows in this file may be in the finance sheet already: An earlier import added payments with the same dates and amounts, but the bank's text for them was different. Nothing was imported.`,
  ];
  if (later > 0) says.push(fromDay(words, program));
  else if (left.length === 0) says.push(NOTHING_ELSE);
  if (still > 0)
    says.push(`It still has ${still} of these rows, and its preview names ${still === 1 ? "it" : "them"}.`);
  if (left.length > 0) {
    const [are, them] = left.length === 1 ? ["is", "it"] : ["are", "them"];
    const names = left.slice(0, NAMED).map((row) => nameOf(program, row));
    if (left.length > NAMED) names.push(`and ${left.length - NAMED} more`);
    says.push(
      later > 0
        ? `${plural(left.length, "row")} from before that day ${are} new too, and that file won't have ${them}. Call support about ${them}: ${names.join("; ")}.`
        : `${plural(left.length, "other row")} ${are} new. Call support to import ${them}: ${names.join("; ")}.`,
    );
  }
  return says.join(" ");
}

const sha256 = (data: string | Uint8Array): string => createHash("sha256").update(data).digest("hex");

/**
 * All the admin confirms for one year's sheet. The place a row lands in isn't in it: a line somebody adds to the month moves
 * the row, and changes nothing about it. The notes are: that line can make a row a possible duplicate. Of the import record
 * it holds that year's lines only, since the year before has added its own by the time this one is written; a line whose
 * month can't be read counts for every year.
 */
export function digestOf(result: ImportResult, file: BankFile, program: Program, year: number | null): string {
  const { imported } = result;
  const ofYear = (tab: string): boolean => year === null || (parseMonthTab(tab)?.year ?? year) === year;
  const record = result.record && { ...result.record, rows: result.record.rows.filter((r) => ofYear(r.tab)) };
  const rows = imported.map((r) => [r.tab, r.date, r.vendor, r.amountCents, r.category, r.tag, r.details, r.reference]);
  return sha256(JSON.stringify([sha256(file.bytes), rows, record, notesOf(result, program)]));
}

export function refused(kind: ImportRefusalKind, message: string): Refusal {
  return { state: "refused", kind, message };
}

const RECORD_NOT_READY = "The import record isn't ready, so nothing can be imported. Call support.";

/** The importer's refusal in the admin's words. `year` tells its finance sheet from the others open, if there are any. */
export function refusal(result: ImportResult, program: Formats, year: number | null): Refusal {
  const sheet = year === null ? "The finance sheet" : `The finance sheet for ${year}`;
  const notReady = (why: string) =>
    refused("sheet-not-ready", `${sheet} isn't ready for an import: ${why} Call support.`);
  switch (result.refusal) {
    case "unknown-format":
      return refused(
        "unknown-format",
        "This file isn't a bank export this program can read. Check that you downloaded the CSV export, not the PDF statement.",
      );
    case "unreadable-rows": {
      const rows = result.problems.length;
      return refused(
        "unreadable-rows",
        `${plural(rows, "row")} in this file can't be read, so none of it can be imported. Download the export again, and call support if it keeps happening.`,
      );
    }
    case "no-rows":
      return refused(
        "no-rows",
        "This file has no rows. Check the dates you chose at the bank, then download the export again.",
      );
    case "other-account": {
      // Someone could have typed the whole account into the record.
      const ours = result.record!.accountTail!.slice(-4);
      const theirs = result.accountMasked!.slice(-4);
      if (ours === theirs) return refused("record-not-ready", RECORD_NOT_READY);
      return refused(
        "other-account",
        `This file is for the account ending in ${theirs}, but imports are for the account ending in ${ours}. Download the export for the account ending in ${ours}.`,
      );
    }
    case "year-without-months": {
      const [first] = result.yearsWithoutMonths!;
      const years = result.yearsWithoutMonths!.join(" and ");
      return refused(
        "year-not-in-sheet",
        `This file has bookings from ${years}, but the finance sheet has no months for ${years}. ${callSupport(first!, result, program)}`,
      );
    }
    case "in-other-words":
      return refused("in-other-words", inOtherWords(result.inOtherWords!, program));
    case "no-template":
      return notReady("It has no Template tab.");
    case "no-dropdown":
      return notReady("Its Template tab has no Category dropdown.");
    case "category-not-in-dropdown": {
      const missing = result.categoriesNotInDropdown!.map((c) => `"${scrubBankIds(c)}"`).join(", ");
      return notReady(`The Category dropdown on its Template tab doesn't have ${missing}.`);
    }
    case "sheet-layout":
      return notReady("The columns of its Template tab or a month tab aren't where they should be.");
    case "no-record":
    case "record-unreadable":
    case "import-records-disagree":
    case "import-record-not-copied":
    case "import-record-not-set-up":
    case "log-not-read":
      return refused("record-not-ready", RECORD_NOT_READY);
    case "import-time-lost":
    case "last-import-stopped":
      return refused(
        "earlier-import-unfinished",
        "An earlier import may not have finished, so nothing can be imported. Call support.",
      );
    // A preview gives no start date and writes nothing, and what stops the write is import-run.ts's to word.
    case "start-not-needed":
    case "not-logged":
    case "stopped":
    case "not-confirmed":
    case "write-failed":
    case "record-write-failed":
    case undefined:
      throw new Error(`A preview can't be refused as ${result.refusal}`);
  }
}
