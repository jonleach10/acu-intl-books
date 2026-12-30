// Copies the hidden import record of every finance sheet in the list into the tool spreadsheet's one record (ADR 0001).
// It runs once, at go-live, before the first import in the app. The finance sheets are only read: their port has no method
// that writes. The copy is one batch, logged first and applied whole or not at all, so a run that stops leaves nothing
// or everything, and running it again adds what is missing. Afterwards both sides are read again and compared.
//
// An error's own text never gets out: Google's can hold what was sent, which is bank text, or a spreadsheet's ID.

import { type FinanceSheet, FINANCE_SHEETS_TAB, openSheets, readFinanceSheets } from "../../shared/finance-sheets/list";
import { AuthError, refusedByGoogle } from "../../shared/google-errors";
import { PlainError } from "../../shared/plain-error";
import type { SheetsPorts } from "../../shared/ports";
import { parseMonthTab } from "../../shared/tabs";
import { type ChangeKeys, NO_KEYS } from "../../shared/write-path/changes";
import { WriteRefused } from "../../shared/write-path/run";
import { checkCopy, LEDGER_TAB, type NewRecord, type OldRecord, planCopy } from "./plan";

/** For whoever logs a copy: with this tab summarised, its lines are one row in the log and none of their cells is kept. */
export { LEDGER_TAB };

export interface LedgerCopyPorts {
  /** The tool spreadsheet, through the run's logged ports, with `LEDGER_TAB` summarised. */
  tool: Pick<SheetsPorts, "listTabs" | "readCells" | "batchUpdate">;
  /** Opens a finance sheet of the list, to read. */
  openFinanceSheet: (sheet: FinanceSheet) => Promise<Pick<SheetsPorts, "listTabs" | "readCells">>;
  /**
   * Whether a sheet of the list goes with the tool spreadsheet: production's with production's, a test copy with the test
   * copy's. One wrong sheet would put a test copy's lines in production's record for good.
   */
  isItsSheet: (sheet: FinanceSheet) => boolean;
  /**
   * The IDs of the finance sheets that have to be in the list, whatever they hold. A year that isn't there yet would be
   * left out with no word, and support would then delete a record that nobody copied.
   */
  mustBeListed: readonly string[];
  /**
   * config.json's other finance sheets, in its order. One may be missing from the list only when nothing of it can be
   * left out (`whyNotWithout`): a finished year is named there so that no tool takes it for a test copy.
   */
  others: readonly string[];
  /** Opens one of the others that the list lacks. Only its tabs' names are read. */
  openUnlisted: (spreadsheetId: string) => Promise<Pick<SheetsPorts, "listTabs">>;
  /** A live copy needs the log's; it is refused without. */
  keys?: ChangeKeys;
  /** The run lock: asked before the copy is written, which is then written whole. */
  shouldStop?: () => boolean;
}

export interface LedgerCopyResult {
  /** `not known`: the write failed in a way that says nothing of whether Google applied it. */
  outcome: "refused" | "dry run" | "nothing to copy" | "copied" | "not copied" | "not known";
  dryRun: boolean;
  /** Why nothing was written, a sentence each; only when `refused`. */
  refused: string[];
  /** What to look at, a sentence each. */
  problems: string[];
  /** Every finance sheet of the list, oldest year first. `lines` is null for one with no import record. */
  sheets: { year: number; lines: number | null; copied: number }[];
  /**
   * The finance sheets that config.json names and the list doesn't: the place in "otherSpreadsheetIds", from 1, and the
   * year, null for one with no month tab.
   */
  leftOut: { place: number; year: number | null }[];
  isNewTab: boolean;
  alreadyIn: number;
  onlyInNew: number;
  blanked: number;
  strays: number;
}

const COPY_WHY = "The finance sheets' import records, copied into one";

export async function runLedgerCopy(
  ports: LedgerCopyPorts,
  { dryRun }: { dryRun: boolean },
): Promise<LedgerCopyResult> {
  const refuse = (refused: string[]): LedgerCopyResult => ({
    outcome: "refused",
    dryRun,
    refused,
    problems: [],
    sheets: [],
    leftOut: [],
    isNewTab: false,
    alreadyIn: 0,
    onlyInNew: 0,
    blanked: 0,
    strays: 0,
  });
  const keys = ports.keys ?? NO_KEYS;
  if (!dryRun && keys === NO_KEYS) return refuse(["This copy isn't logged, so it can't be made."]);

  const list = await reading("The tool spreadsheet", async () => {
    const isThere = (await ports.tool.listTabs()).some((t) => t.title === FINANCE_SHEETS_TAB);
    return isThere ? readFinanceSheets(await ports.tool.readCells(FINANCE_SHEETS_TAB)) : null;
  });
  if (list === null) return refuse([`The tool spreadsheet has no ${FINANCE_SHEETS_TAB} tab. Run tool-setup first.`]);
  if (!list.ok) return refuse(list.problems.map((p) => `${FINANCE_SHEETS_TAB}: ${p.message}`));
  const strangers = list.list.filter((sheet) => !ports.isItsSheet(sheet));
  if (strangers.length > 0) return refuse(strangers.map(({ year }) => notItsSheet(year)));
  const listed = new Set(list.list.map((sheet) => sheet.spreadsheetId));
  if (ports.mustBeListed.some((id) => !listed.has(id))) return refuse([LACKS_OWN]);
  const unlisted = await readUnlisted(ports, listed);
  const cantGoWithout = unlisted.flatMap((sheet) => whyNotWithout(sheet, list.list) ?? []);
  if (cantGoWithout.length > 0) return refuse(cantGoWithout);

  const old = await readOld(ports, list.list);
  const { next, takenIds } = await readNew(ports);
  const plan = planCopy({ old, next, takenIds });
  const result: LedgerCopyResult = {
    outcome: "refused",
    dryRun,
    refused: plan.refused,
    problems: plan.differences,
    sheets: plan.sheets.map(({ year, lines, toCopy }) => ({ year, lines, copied: toCopy })),
    leftOut: unlisted.map(({ place, year }) => ({ place, year })),
    isNewTab: plan.isNewTab,
    alreadyIn: plan.alreadyIn,
    onlyInNew: plan.onlyInNew,
    blanked: plan.blanked,
    strays: plan.strays,
  };
  if (plan.refused.length > 0) return result;
  if (dryRun) return { ...result, outcome: "dry run" };
  if (plan.requests.length === 0) return { ...result, outcome: "nothing to copy" };

  const notWritten = { sheets: result.sheets.map((s) => ({ ...s, copied: 0 })), isNewTab: false, blanked: 0 };
  if (ports.shouldStop?.()) {
    return { ...result, ...notWritten, refused: ["The run was stopped before it wrote anything."] };
  }
  try {
    await keys.under(COPY_WHY, COPY_WHY, () => ports.tool.batchUpdate(plan.requests));
  } catch (err) {
    const isRefused = err instanceof WriteRefused || refusedByGoogle(err);
    const said = isRefused
      ? `The write was refused${answer(err)}, so no line was copied.`
      : `The write failed${answer(err)}, and it isn't known whether the lines were copied.`;
    return {
      ...result,
      ...notWritten,
      outcome: isRefused ? "not copied" : "not known",
      problems: [...result.problems, `${said} Run it again: it copies only what is missing.`],
    };
  }

  try {
    const after = { old: await readOld(ports, list.list), next: (await readNew(ports)).next };
    return { ...result, outcome: "copied", problems: checkCopy(plan, after) };
  } catch (err) {
    if (!(err instanceof PlainError)) throw err;
    const unchecked = `The lines were copied, but not checked. ${err.message} Run it again: it compares both sides and copies nothing twice.`;
    return { ...result, outcome: "copied", problems: [...result.problems, unchecked] };
  }
}

const LACKS_OWN = `${FINANCE_SHEETS_TAB}: The finance sheet of this folder's config.json isn't in the list, so its lines would be left out. Run tool-setup --from-config in this folder first.`;

/** A finance sheet that config.json names and the list doesn't. */
interface UnlistedSheet {
  /** Its place in "otherSpreadsheetIds", from 1: what a sentence names it by, never its ID. */
  place: number;
  /** Its month tabs' latest year; null when it has none. */
  year: number | null;
  hasRecord: boolean;
}

const inPlace = (place: number): string => `The finance sheet in place ${place} of config.json's "otherSpreadsheetIds"`;

async function readUnlisted(ports: LedgerCopyPorts, listed: ReadonlySet<string>): Promise<UnlistedSheet[]> {
  const unlisted: UnlistedSheet[] = [];
  for (const [i, id] of ports.others.entries()) {
    if (listed.has(id)) continue;
    const place = i + 1;
    const tabs = await reading(inPlace(place), async () => (await ports.openUnlisted(id)).listTabs());
    const years = tabs.flatMap((t) => parseMonthTab(t.title)?.year ?? []);
    unlisted.push({
      place,
      year: years.length === 0 ? null : Math.max(...years),
      hasRecord: tabs.some((t) => t.title === LEDGER_TAB),
    });
  }
  return unlisted;
}

/**
 * Why the copy can't go on without a sheet that isn't in the list, or null when nothing of it would be left out: it has no
 * import record, and isn't of an open year or a later one. A sheet with no month tab was never imported into. No sentence
 * says to list a finished year.
 */
function whyNotWithout({ place, year, hasRecord }: UnlistedSheet, list: readonly FinanceSheet[]): string | null {
  if (year !== null && year >= openSheets(list)[0]!.year) {
    // tool-setup adds no second row for a year, so it would be no way out here.
    if (list.some((sheet) => sheet.year === year)) {
      return `${FINANCE_SHEETS_TAB}: ${inPlace(place)} isn't in the list, and its latest month tab is of ${year}, which has another finance sheet in the list. Find out which sheet it is first.`;
    }
    return `${FINANCE_SHEETS_TAB}: ${year}'s finance sheet, which config.json names, isn't in the list, so its lines would be left out. Run tool-setup --from-config from ${year}'s folder first.`;
  }
  if (!hasRecord) return null;
  if (year === null) {
    return `${FINANCE_SHEETS_TAB}: ${inPlace(place)} isn't in the list and has an import record, but no month tab that says its year. Find out which year it is first.`;
  }
  return `${FINANCE_SHEETS_TAB}: ${year}'s finance sheet, which config.json names, isn't in the list and has an import record, whose lines would be left out. Only if ${year} is still open, run tool-setup --from-config from its folder first. A finished year stays off the list: find out where its record comes from.`;
}

const notItsSheet = (year: number): string =>
  `${FINANCE_SHEETS_TAB}: ${year}'s sheet doesn't go with this tool spreadsheet. Production's list holds only production's finance sheets, which config.json names in "spreadsheetId" and "otherSpreadsheetIds", and the test copy's list holds none of them.`;

/** Whether the command ends with an error: nothing could be copied, or something needs a look. */
export function hasFailed({ refused, problems }: LedgerCopyResult): boolean {
  return refused.length + problems.length > 0;
}

async function readOld(ports: LedgerCopyPorts, list: readonly FinanceSheet[]): Promise<OldRecord[]> {
  const records: OldRecord[] = [];
  for (const sheet of list) {
    const cells = await reading(`${sheet.year}'s finance sheet`, async () => {
      const sheets = await ports.openFinanceSheet(sheet);
      const isThere = (await sheets.listTabs()).some((t) => t.title === LEDGER_TAB);
      return isThere ? sheets.readCells(LEDGER_TAB) : null;
    });
    records.push({ year: sheet.year, cells });
  }
  return records;
}

async function readNew({ tool }: LedgerCopyPorts): Promise<{ next: NewRecord | null; takenIds: number[] }> {
  return reading("The tool spreadsheet", async () => {
    const tabs = await tool.listTabs();
    const tab = tabs.find((t) => t.title === LEDGER_TAB);
    const next = tab && {
      sheetId: tab.sheetId,
      hidden: tab.hidden ?? false,
      cells: await tool.readCells(LEDGER_TAB),
    };
    return { next: next ?? null, takenIds: tabs.map((t) => t.sheetId) };
  });
}

/** A read whose failure says which spreadsheet couldn't be read. A sign-in to fix says so itself. */
async function reading<T>(what: string, read: () => Promise<T>): Promise<T> {
  try {
    return await read();
  } catch (err) {
    if (err instanceof AuthError) throw err;
    throw new PlainError(`${what} couldn't be read${answer(err)}.`, { cause: err });
  }
}

/** Google's status alone, when it gave one. */
function answer(err: unknown): string {
  const { status, code } = (typeof err === "object" && err !== null ? err : {}) as { status?: unknown; code?: unknown };
  const number = Number(status ?? code);
  return Number.isInteger(number) && number >= 400 && number < 600 ? ` (Google answered ${number})` : "";
}
