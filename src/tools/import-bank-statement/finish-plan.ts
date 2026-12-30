// What became of a stopped import's rows, told from the finance sheet: the pure part of finishing one. The log says which
// row was to land where and what it was to show; the sheet says what is there now. A stopped import is rare, and a wrong
// answer is silent and for good: a ledger line too many hides a real bank line from every later import, and rows let go
// that are there go in twice. So it is certain, or it is "unsure" and nothing is written. The rules refuse a lot rather
// than look for more that can be finished.
//
// A year's rows go to its finance sheet in one write, so they all landed or none did, and its months are judged together:
// - "landed": each row's place shows its date and amount. The tab has as many rows with them as this import and the ledger
//   together account for, or the one found here could be another's that moved. One place at least still shows the vendor
//   too. No later import was to write to one of these places, since it would only have taken them when they were empty.
// - "never landed": nothing of it is there. The month tab is there under its own name, each of its rows has a ledger line
//   of its own, by date, amount and vendor, and nothing above its header holds a date or could be one of the rows. Or the
//   import was to make the tab, and it isn't there. In both, no other tab of any open finance sheet has a row of that month, which would be the tab
//   renamed or copied. Nor has one a row, with no ledger line of its own, that holds two of a row's date, amount and vendor,
//   in whatever cells: that would be the row, moved there. And no ledger line looks just like one of the import's rows,
//   since a row in the sheet could then be either.
// - Anything else is "unsure", and so is a month for which the ledger has a line with no date or amount to read.

import { scrubBankIds } from "../../shared/bank-ids";
import { type CalendarDate, formatDate, tryParseDate } from "../../shared/dates";
import { isBefore } from "../../shared/log/read";
import { tryParseMoney } from "../../shared/money";
import { type CellInfo, findHeader, isCellEmpty } from "../../shared/sheet-cells";
import { parseMonthTab } from "../../shared/tabs";
import { type AliasTable, resolveAlias } from "./aliases";
import { type BankFormat, type BankRow, detectFormat } from "./bank-format";
import { toSheetEntry } from "./entries";
import { diffAgainstLedger, fingerprint, type Ledger, type LedgerRow, ledgerStop } from "./ledger";
import type { LoggedImport, LoggedRow } from "./recover-plan";
import { groupByTab, readAmount, readDate, type RecordLine } from "./sheet-plan";

type Landed = "landed" | "never landed" | "unsure";
type Cells = readonly (readonly CellInfo[])[];

/** What a row is told by, in the log, the sheet and the ledger alike. */
interface Told {
  date: CalendarDate | null;
  /** Without a sign, as the sheet has it. */
  cents: number | null;
  /** The date and the amount; null unless both can be read. */
  key: string | null;
  /** With no bank identifier, as the log has it. */
  vendor: string;
}

function told(date: CalendarDate | null, amount: number | null, vendor: string): Told {
  const cents = amount === null ? null : Math.abs(amount);
  const key = date === null || cents === null ? null : `${formatDate(date)}|${cents}`;
  return { date, cents, key, vendor: scrubBankIds(vendor).trim() };
}

/** What a logged row was to show. */
export const loggedAs = ({ shows }: LoggedRow): Told =>
  told(
    tryParseDate(shows.get("date") ?? ""),
    tryParseMoney(shows.get("amount") ?? ""),
    // The log took any bank identifier out already.
    shows.get("vendor") ?? "",
  );

const sameWords = (a: Told, b: Told): boolean => a.key !== null && a.key === b.key && a.vendor === b.vendor;

/** A tab's header row and the rows under it that hold anything, 1-based; null when it hasn't a month tab's columns. */
function shownRows(cells: Cells): { header: number; rows: (Told & { row: number })[] } | null {
  let header;
  try {
    header = findHeader(
      cells.map((r) => r.map((c) => c.text)),
      ["Date", "Vendor", "Amount"],
    );
  } catch {
    return null;
  }
  const { Date: date, Vendor: vendor, Amount: amount } = header.columns;
  const first = header.rowIndex + 1;
  const rows = cells
    .slice(first)
    .flatMap((r, i) =>
      isBlank(r)
        ? []
        : [{ row: first + i + 1, ...told(readDate(r[date!]), readAmount(r[amount!]), r[vendor!]?.text ?? "") }],
    );
  return { header: first, rows };
}

const isBlank = (row: Cells[number]): boolean => row.every((c) => isCellEmpty(c));

/** A tab's rows, its header and what is above it included, but for those that have a ledger line of their own. */
function unrecordedRows(cells: Cells, lines: readonly Told[]): { row: number; cells: Cells[number] }[] {
  const left = [...lines];
  const recorded = new Set<number>();
  for (const s of shownRows(cells)?.rows ?? []) {
    const line = left.findIndex((l) => sameWords(l, s));
    if (line === -1) continue;
    left.splice(line, 1);
    recorded.add(s.row);
  }
  return cells.flatMap((r, i) => (recorded.has(i + 1) || isBlank(r) ? [] : [{ row: i + 1, cells: r }]));
}

/** Whether a row holds two of this one's date, amount and vendor, in any of its cells. */
function holds(row: Cells[number], { date, cents, vendor }: Told): boolean {
  const day = date === null ? null : formatDate(date);
  const hasDate = row.some((c) => {
    const its = readDate(c);
    return its !== null && formatDate(its) === day;
  });
  const hasVendor = vendor !== "" && row.some((c) => scrubBankIds(c.text).trim() === vendor);
  const hasAmount = row.some((c) => Math.abs(readAmount(c) ?? NaN) === cents);
  return [hasDate, hasVendor, hasAmount].filter(Boolean).length >= 2;
}

export interface YearInput {
  stopped: LoggedImport;
  /** The stopped import's rows of one year, that the ledger has no line for. At least one. */
  rows: readonly LoggedRow[];
  /** Every other import the logs hold. */
  others: readonly LoggedImport[];
  /** The ledger's lines, and those this finish is to add for an older import. */
  ledger: readonly Pick<LedgerRow, "tab" | "bookingDate" | "amountCents" | "vendor">[];
  /** Every tab of the year's finance sheet as it is now, by its title. */
  tabs: SheetTabs;
  /** The same of every other open finance sheet. */
  otherSheets: readonly SheetTabs[];
}

export type SheetTabs = ReadonlyMap<string, Cells>;

/** What became of one year's rows. */
export function judgeYear(input: YearInput): Landed {
  if (input.rows.some((r) => loggedAs(r).key === null)) return "unsure";
  const titles = [...new Set(input.rows.map((r) => r.tab))];
  if (titles.some((tab) => ledgerIn(input, tab).some((l) => l.key === null))) return "unsure";
  if (titles.every((tab) => isLanded(input, tab))) {
    // One write put in both the rows and their ledger lines. The ledger lacks the lines, so the rows are somebody else's.
    return input.stopped.oneWrite ? "unsure" : "landed";
  }
  return titles.every((tab) => isNowhere(input, tab)) ? "never landed" : "unsure";
}

const oursIn = ({ rows }: YearInput, tab: string) =>
  rows.filter((r) => r.tab === tab).map((r) => ({ ...r, ...loggedAs(r) }));
const ledgerIn = ({ ledger }: YearInput, tab: string): Told[] =>
  ledger.filter((l) => l.tab === tab).map((l) => told(l.bookingDate, l.amountCents, l.vendor));

function isLanded(input: YearInput, tab: string): boolean {
  const cells = input.tabs.get(tab);
  const shown = cells === undefined ? undefined : shownRows(cells)?.rows;
  if (shown === undefined) return false;
  const [ours, lines] = [oursIn(input, tab), ledgerIn(input, tab)];
  const theirs = input.others.flatMap((i) => i.rows.filter((r) => r.tab === tab));
  const at = new Map(shown.map((r) => [r.row, r]));
  const count = (rows: readonly Told[], key: string | null) => rows.filter((r) => r.key === key).length;
  return (
    !ours.some((o) => theirs.some((t) => t.row === o.row && isBefore(o.place, t.place))) &&
    ours.every((o) => at.get(o.row)?.key === o.key) &&
    ours.some((o) => at.get(o.row)?.vendor === o.vendor) &&
    ours.every((o) => count(shown, o.key) >= count(lines, o.key) + count(ours, o.key))
  );
}

/** Whether nothing of the import is in this month, for certain. */
function isNowhere(input: YearInput, tab: string): boolean {
  const [ours, lines] = [oursIn(input, tab), ledgerIn(input, tab)];
  if (ours.some((o) => lines.some((l) => sameWords(l, o)))) return false;
  const cells = input.tabs.get(tab);
  if (cells === undefined) {
    if (!input.stopped.tabsMade.includes(tab) || lines.length > 0) return false;
  } else {
    const header = shownRows(cells)?.header ?? 0;
    const known = (r: { row: number; cells: Cells[number] }) =>
      r.row <= header && !r.cells.some((c) => tryParseDate(c.text) !== null) && !ours.some((o) => holds(r.cells, o));
    if (header === 0 || !unrecordedRows(cells, lines).every(known)) return false;
  }
  const month = parseMonthTab(tab);
  const elsewhere = [
    ...[...input.tabs].filter(([title]) => title !== tab),
    ...input.otherSheets.flatMap((s) => [...s]),
  ];
  return !elsewhere.some(
    ([title, others]) =>
      shownRows(others)?.rows.some(({ date }) => date?.year === month?.year && date?.month === month?.month) ||
      unrecordedRows(others, ledgerIn(input, title)).some((r) => ours.some((o) => holds(r.cells, o))),
  );
}

/** The ledger lines a finish adds for one month tab. */
export interface FinishTab {
  title: string;
  rows: RecordLine[];
}

/**
 * The ledger lines of `rows`, one year's, made from a bank file as the import made them: the file's lines of that year that
 * the ledger lacks, in the import's own order. They have to be exactly the logged rows, by tab, order, date, amount, vendor,
 * Details and Reference. If not, "differs": it isn't the file the import read, or a vendor rule was changed since. Or
 * "recorded": the ledger has got a line by now that looks like one of them.
 */
export function linesFromFile(
  text: string,
  opts: {
    rows: readonly LoggedRow[];
    ledger: Ledger;
    formats: readonly BankFormat[];
    /** The vendor rules as they are now. */
    aliases: AliasTable;
  },
): FinishTab[] | "differs" | "recorded" {
  const { rows, ledger, formats, aliases } = opts;
  let format: BankFormat;
  try {
    format = detectFormat(text, formats);
  } catch {
    return "differs";
  }
  const { account, booked, errors } = format.parse(text);
  if (errors.length > 0 || ledgerStop(ledger, { start: null, account }) !== null) return "differs";

  const byTab = new Map<string, LoggedRow[]>();
  for (const r of rows) byTab.set(r.tab, [...(byTab.get(r.tab) ?? []), r]);
  const years = new Set(rows.map((r) => loggedAs(r).date?.year));
  const ofYear = booked.filter((b) => years.has(b.bookingDate.year));
  const { toImport, alreadyImported } = diffAgainstLedger(ofYear, ledger, ledger.start!, (b) =>
    fingerprint(format.id, account, b),
  );
  const planned = groupByTab(toImport);
  const tabs = [...planned].map(([title, lines]) => {
    const logged = (byTab.get(title) ?? []).sort((a, b) => a.row - b.row);
    const same = logged.length === lines.length && lines.every((l, i) => isLineOf(l.row, logged[i]!, aliases));
    return same ? { title, rows: lines.map((l, i) => ({ ...l, vendor: logged[i]!.shows.get("vendor") ?? "" })) } : null;
  });
  const whole = tabs.flatMap((t) => t ?? []);
  if (whole.length === tabs.length && whole.length === byTab.size) return whole;
  return alreadyImported.some((l) => rows.some((r) => isLineOf(l, r, aliases))) ? "recorded" : "differs";
}

function isLineOf(line: BankRow, logged: LoggedRow, aliases: AliasTable): boolean {
  const { details, reference } = toSheetEntry(line, aliases, "");
  const row = loggedAs(logged);
  // The bank's own name for it, when no vendor rule matched as the import ran.
  const names = [resolveAlias(aliases, line.counterparty)?.vendor ?? line.counterparty, line.counterparty];
  return (
    names.some((vendor) => sameWords(told(line.bookingDate, line.amountCents, vendor), row)) &&
    scrubBankIds(details) === (logged.shows.get("details") ?? "") &&
    scrubBankIds(reference) === (logged.shows.get("reference") ?? "")
  );
}
