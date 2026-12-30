// Month status, pure: each month tab's bank lines as Done, Waiting or Needs You, from the cells the server has
// already read. The live kinds are worked out here on every read: 1 (missing receipt), 7 (no Category) and 10 (cash
// unaccounted). The gap export's planner, buildGapExport, is called as it is; kind 10 comes from the cash book's
// allocator, whose total is cash-balance's with no waiting receipts, less the card fees with a line on the Cash tab.
// No ports and no clock of its own: the caller passes today.

import {
  allocateCash,
  bankWithdrawals,
  cashRuns,
  countsOpening,
  isInRun,
  openingDate,
  type PaymentUse,
  unreadWithdrawals,
  type WithdrawalUse,
} from "../../shared/cash-book/allocate";
import { feesOnCashTab } from "../../shared/cash-book/fees";
import { cashTabYear } from "../../shared/cash-book/layout";
import { readCashBook, type UnreadAmount, unreadCashLines, unreadOpeningLines } from "../../shared/cash-book/read";
import {
  addDays,
  type CalendarDate,
  compareDates,
  daysInMonth,
  fromSheetsSerial,
  tryParseDate,
} from "../../shared/dates";
import type { YearMonth } from "../../shared/items/line";
import { type CellInfo, findHeader, type TabCells } from "../../shared/sheet-cells";
import { parseMonthTab } from "../../shared/tabs";
import { buildGapExport } from "../../tools/gap-export/export";
import { moneyInTeller, type RecordLine } from "../../shared/payment-side";

export type LineState = "done" | "waiting" | "needs-you";

/**
 * An open item stored with its state. On a bank line, that line's state is the worse of its own and the item's, so the
 * tiles count it. On none, it sets its month's state and is in no tile.
 */
export interface StoredItem {
  /** The month it belongs to. It counts on that month's tab, or on another's when there is none (`tabMonthOf`). */
  year: number;
  month: number;
  /** The bank line it's on: its tab's title and the sheet's row number, 1-based. */
  line: { tab: string; row: number } | null;
  state: "waiting" | "needs-you";
}

export interface StatusInput {
  monthTabs: readonly TabCells[];
  /** The Cash tabs, titled as they were read, the older year's first: `Cash 2026` and `Cash 2027`, or `Cash` alone. */
  cashTabs: readonly TabCells[];
  /** Settings' Wait for a receipt (days). */
  waitForReceiptDays: number;
  /** Settings' Cash withdrawal category: the month-tab rows that are cash withdrawn. */
  cashWithdrawalCategory: string;
  today: CalendarDate;
  /** Open items stored with their state; none when absent. */
  items?: readonly StoredItem[];
  /** The import record's lines, which say what is a payment in; without one, a line's look and Category do. */
  record?: readonly RecordLine[];
}

/** One bank line: a data row of a month tab. */
export interface LineStatus {
  /** The sheet's row number, 1-based. */
  row: number;
  /** The worst of its receipt's, its Category's and the stored items' on it. */
  state: LineState;
  /** Kind 1: no receipt, and no N/A that still holds, as the gap export counts it. */
  missingReceipt: boolean;
  /** Kind 7: the Category is empty. Needs the admin at once. */
  noCategory: boolean;
  /** With no receipt: the booking date plus the wait. Null with a receipt, or when the date can't be read. */
  needsYouFrom: CalendarDate | null;
}

/** Bank lines by state. done + waiting + needsYou = bankLines. */
export interface Counts {
  bankLines: number;
  done: number;
  waiting: number;
  needsYou: number;
  /** Bank lines with no receipt (waiting or needing the admin), as the gap export counts them. */
  missing: number;
  /** What they add up to, payments out only, as the gap export adds them. */
  missingCents: number;
}

/** A Cash tab line a gap names. */
export interface CashLineRef {
  /** Its Cash tab's title. */
  tab: string;
  /** The Cash tab's row number, 1-based. */
  row: number;
  /** Null when its Date can't be read. */
  date: CalendarDate | null;
  vendor: string;
  cents: number;
}

/** A cash withdrawal's bank line, or a Cash tab line, whose amount can't be read. */
export interface UnreadCash {
  on: "bank line" | "cash line";
  /** Null when its Date can't be read either. */
  date: CalendarDate | null;
  /** As the sheet has it: not scrubbed. */
  vendor: string;
}

/**
 * A gap with no row: it sets its month's state and is in no tile. The only one is kind 10, cash unaccounted.
 * Its parts are the cash left on the month's withdrawals, the month's short payments, its payment lines
 * with no receipt and its lines whose amount can't be read, which are in none of the figures. Any part makes the gap; it
 * waits until the month's last day plus the receipt wait.
 */
export interface MonthGap {
  kind: "cash-unaccounted";
  /** The titles of its year's Cash tab, then of any other whose lines it names. */
  cashTabs: string[];
  /** The month the gap belongs to. It is a later month than its tab's when that month has no tab. */
  year: number;
  month: number;
  /** Cash left on the month's withdrawals, once every payment has used up the oldest cash it could. */
  leftCents: number;
  /** What the month's short payments lack. */
  shortCents: number;
  /**
   * All the month's withdrawals, each with the payments that used its cash. The cash carried over into the year comes first
   * and is told by its `tab`, a Cash tab's.
   */
  withdrawals: WithdrawalUse[];
  /** The month's payments that no withdrawal's cash covered in full. */
  shortPayments: { line: CashLineRef; shortCents: number }[];
  /** The month's Cash tab payment lines with no receipt in G. */
  withoutReceipt: CashLineRef[];
  /** The month's withdrawals on its own tab, then its Cash tab lines, whose amount is there and can't be read. */
  unread: UnreadCash[];
  /** Whether cash of the year before, or spent in the year after, may be missing here: that year's Cash tab wasn't read. */
  notCounted: { before: boolean; after: boolean };
  /** The first and last month its left or lacking cash is counted over, when they are of more than one year. */
  across: { from: YearMonth; to: YearMonth } | null;
  state: "waiting" | "needs-you";
  /** The month's last day plus the receipt wait. */
  needsYouFrom: CalendarDate;
}

export interface MonthStatus {
  tab: string;
  year: number;
  month: number;
  state: LineState;
  counts: Counts;
  lines: LineStatus[];
  gaps: MonthGap[];
}

/** The year so far: every month tab of the newest year with a bank line, or of the newest year while none has one. */
export interface YearStatus {
  year: number;
  /** The first and last month with a tab, 1 to 12. */
  firstMonth: number;
  lastMonth: number;
  counts: Counts;
  /** Months with a bank line that needs the admin. */
  monthsNeedingYou: number;
}

export interface MonthStatusPlan {
  /** Newest first, every open finance sheet's together. */
  months: MonthStatus[];
  /** Null when there are no month tabs. */
  year: YearStatus | null;
  /** Every month in which cash was withdrawn or spent, newest first, one with no gap too. */
  cash: CashOfMonth[];
}

/** A month's cash: all its withdrawals, and whether nothing of it is open. When something is, a gap says what. */
export interface CashOfMonth extends YearMonth, Pick<MonthGap, "withdrawals"> {
  isBalanced: boolean;
}

const REQUIRED = ["Date", "Vendor", "Amount", "Receipt"] as const;

/** No planner groups, plans or ticks: only which rows miss a receipt is used. */
const NO_PLANNER = { kinds: {}, groups: [] };

export function planMonthStatus(input: StatusInput): MonthStatusPlan {
  const cash = monthsCash(input);
  const tellMoneyIn = moneyInTeller(input.record ?? []);
  const tabMonths = input.monthTabs.flatMap((t) => parseMonthTab(t.title) ?? []);
  const items = (input.items ?? []).map((item) => ({ ...item, on: tabMonthOf(tabMonths, item) }));
  const months: MonthStatus[] = [];
  for (const tab of input.monthTabs) {
    const parsed = parseMonthTab(tab.title);
    if (!parsed) continue;
    // What "missing a receipt" means is the gap export's: its rows are joined here by sheet row, not worked out again.
    const exported = buildGapExport(
      [{ title: tab.title, cells: tab.cells }],
      NO_PLANNER,
      new Map(),
      new Map(),
      tellMoneyIn,
    );
    const tally = exported.months[0]!;
    const lines = bankLines(tab.cells, new Set(exported.gaps.map((g) => g.row)), input);
    const byRow = new Map(lines.map((l) => [l.row, l]));
    const onLines = items.filter((i) => i.line?.tab === tab.title && byRow.has(i.line.row));
    for (const { line, state } of onLines) {
      const own = byRow.get(line!.row)!;
      own.state = worst([own.state, state]);
    }
    const counts: Counts = {
      bankLines: lines.length,
      done: lines.filter((l) => l.state === "done").length,
      waiting: lines.filter((l) => l.state === "waiting").length,
      needsYou: lines.filter((l) => l.state === "needs-you").length,
      missing: tally.missing,
      // The gap export gives euros (its JSON's one exception to cents); back to whole cents.
      missingCents: Math.round(tally.missingAmount * 100),
    };
    const gaps = cash.gaps.get(keyOf(parsed)) ?? [];
    const loose = items.filter((i) => i.on !== null && keyOf(i.on) === keyOf(parsed) && !onLines.includes(i));
    const state = worst([...lines, ...gaps, ...loose].map((x) => x.state));
    months.push({ tab: tab.title, ...parsed, state, counts, lines, gaps });
  }
  months.sort((a, b) => b.year - a.year || b.month - a.month);
  return { months, year: yearSoFar(months), cash: cash.months };
}

/** Months come newest first. A new year's sheet starts with an empty January, which would blank the tiles. */
function yearSoFar(months: readonly MonthStatus[]): YearStatus | null {
  const newest = months.find((m) => m.counts.bankLines > 0) ?? months[0];
  if (!newest) return null;
  const mine = months.filter((m) => m.year === newest.year);
  const sum = (key: keyof Counts): number => mine.reduce((n, m) => n + m.counts[key], 0);
  return {
    year: newest.year,
    firstMonth: mine.at(-1)!.month,
    lastMonth: mine[0]!.month,
    counts: {
      bankLines: sum("bankLines"),
      done: sum("done"),
      waiting: sum("waiting"),
      needsYou: sum("needsYou"),
      missing: sum("missing"),
      missingCents: sum("missingCents"),
    },
    monthsNeedingYou: mine.filter((m) => m.counts.needsYou > 0).length,
  };
}

/**
 * The months with cash, newest first, and kind 10 by month tab, keyed year * 12 + month: the cash allocator, oldest cash
 * first, with each withdrawal's card fee, as its CARD FEE line on the Cash tab gives it, taken off its cash. Cash left
 * on a withdrawal belongs to the withdrawal's month; a short payment and a payment line with no receipt to the
 * payment's month, or the newest tab's when its date can't be read. A month with no tab of its own shows its gap on
 * the newest tab before it, or the oldest tab when none is before it. Cash receipts with no row aren't subtracted:
 * the app has no scan cache yet, and filing one on the Cash tab is what clears the gap.
 *
 * Open years that follow each other are one run of cash: what is withdrawn in one and spent in another is in no month's
 * gap. A year with no Cash tab, such as one from before the app, has none, and is in no run.
 */
function monthsCash(input: StatusInput): { gaps: Map<number, MonthGap[]>; months: CashOfMonth[] } {
  const gaps = new Map<number, MonthGap[]>();
  const months: CashOfMonth[] = [];
  const { cashTabs } = input;
  const titles = cashTabs.map((t) => t.title);
  const years = titles.map(cashTabYear);
  const isOf = (year: number | null, tab: { title: string }): boolean =>
    year === null || parseMonthTab(tab.title)?.year === year;
  const monthTabs = input.monthTabs.filter((t) => years.some((year) => isOf(year, t)));
  const tabMonths = monthTabs.flatMap((t) => parseMonthTab(t.title) ?? []);
  if (tabMonths.length === 0) return { gaps, months };
  const program = { cashWithdrawalCategory: input.cashWithdrawalCategory };
  const withdrawals = bankWithdrawals({ monthTabs, program });
  const { feeOf } = feesOnCashTab(
    cashTabs.flatMap(({ cells }) => readCashBook(cells, program)),
    withdrawals,
  );
  const allocation = allocateCash({ monthTabs, cashTabs, program, feeOf });

  interface Parts {
    /** The Cash tabs whose lines it names. */
    named: Set<string>;
    withdrawals: WithdrawalUse[];
    short: PaymentUse[];
    withoutReceipt: CashLineRef[];
    unread: UnreadCash[];
  }
  const parts = new Map<number, Parts>();
  const partsOf = (key: number) => {
    let p = parts.get(key);
    if (!p) parts.set(key, (p = { named: new Set(), withdrawals: [], short: [], withoutReceipt: [], unread: [] }));
    return p;
  };
  /** A Cash line's month; the newest tab's of its own sheet when its date can't be read. */
  const keyOfLine = (tab: string, date: CalendarDate | null): number => {
    if (date !== null) return keyOf(date);
    const year = cashTabYear(tab);
    const own = tabMonths.filter((m) => year === null || m.year === year);
    return Math.max(...(own.length > 0 ? own : tabMonths).map(keyOf));
  };
  for (const w of unreadWithdrawals({ monthTabs, program }))
    partsOf(keyOf(w)).unread.push({ on: "bank line", date: w.date, vendor: w.vendor });
  /** `of`: the day that says its month. The line is named by its own, as the sheet has it. */
  const addUnread = (title: string, { date, vendor }: UnreadAmount, of: CalendarDate | null): void => {
    const p = partsOf(keyOfLine(title, of));
    p.unread.push({ on: "cash line", date, vendor });
    p.named.add(title);
  };
  for (const { title, cells } of cashTabs) {
    if (countsOpening(title, titles))
      for (const line of unreadOpeningLines(cells, program)) addUnread(title, line, openingDate(title, line.date));
    for (const line of unreadCashLines(cells, program)) addUnread(title, line, line.date);
  }
  for (const w of [...allocation.carried, ...allocation.withdrawals]) partsOf(keyOf(w)).withdrawals.push(w);
  for (const payment of allocation.payments) {
    const { tab, line, shortCents } = payment;
    const p = partsOf(keyOfLine(tab, line.date));
    if (shortCents > 0 || !line.hasReceipt) p.named.add(tab);
    if (shortCents > 0) p.short.push(payment);
    if (!line.hasReceipt) p.withoutReceipt.push(refOf(payment));
  }

  const runs = cashRuns(titles).map((run) => {
    // A payment may be dated in a month that has no tab yet, and its cash is counted all the same.
    const counted = [
      ...[...tabMonths, ...allocation.carried, ...allocation.withdrawals]
        .filter((m) => isInRun(run, m.year))
        .map(keyOf),
      ...allocation.payments.flatMap((p) => (run.includes(p.tab) ? [keyOfLine(p.tab, p.line.date)] : [])),
    ];
    const [from, to] = [monthOf(Math.min(...counted)), monthOf(Math.max(...counted))];
    return { run, across: run.length > 1 && from.year !== to.year ? { from, to } : null };
  });
  /** Of the run whose cash is left or lacking. A line typed into another year's sheet can bring two into one month. */
  const acrossOf = ({ withdrawals: own, short }: Parts): MonthGap["across"] => {
    const open = own.filter((w) => w.leftCents > 0);
    const its = runs.filter(
      ({ run }) => open.some((w) => isInRun(run, w.year)) || short.some((s) => run.includes(s.tab)),
    );
    return its.length === 1 ? its[0]!.across : null;
  };
  for (const key of [...parts.keys()].sort((a, b) => a - b)) {
    const p = parts.get(key)!;
    const leftCents = p.withdrawals.reduce((s, w) => s + w.leftCents, 0);
    const isBalanced = leftCents === 0 && p.short.length + p.withoutReceipt.length + p.unread.length === 0;
    const own = monthOf(key);
    months.unshift({ ...own, withdrawals: p.withdrawals, isBalanced });
    if (isBalanced) continue;
    const lastDay = { ...own, day: daysInMonth(own.year, own.month) };
    const needsYouFrom = addDays(lastDay, input.waitForReceiptDays);
    const tabKey = keyOf(tabMonthOf(tabMonths, own)!);
    const ownTabs = titles.filter((title) => [null, own.year].includes(cashTabYear(title)));
    gaps.set(tabKey, [
      ...(gaps.get(tabKey) ?? []),
      {
        kind: "cash-unaccounted",
        cashTabs: [...new Set([...ownTabs, ...p.named])],
        ...own,
        leftCents,
        shortCents: p.short.reduce((s, x) => s + x.shortCents, 0),
        withdrawals: p.withdrawals,
        shortPayments: p.short.map((x) => ({ line: refOf(x), shortCents: x.shortCents })),
        withoutReceipt: p.withoutReceipt,
        unread: p.unread,
        notCounted: {
          before: !years.includes(own.year - 1) && !allocation.carried.some((c) => c.year === own.year),
          after: !years.includes(own.year + 1),
        },
        across: acrossOf(p),
        state: compareDates(input.today, needsYouFrom) < 0 ? "waiting" : "needs-you",
        needsYouFrom,
      },
    ]);
  }
  return { gaps, months };
}

/**
 * The month whose tab shows what belongs to a month: its own, else the newest tab's before it, else the oldest tab's.
 * Null when there are no month tabs.
 */
export function tabMonthOf(tabMonths: readonly YearMonth[], month: YearMonth): YearMonth | null {
  const sorted = [...tabMonths].sort((a, b) => keyOf(a) - keyOf(b));
  const found = sorted.filter((t) => keyOf(t) <= keyOf(month)).at(-1) ?? sorted[0];
  return found === undefined ? null : { year: found.year, month: found.month };
}

function keyOf(m: YearMonth): number {
  return m.year * 12 + m.month;
}

function monthOf(key: number): YearMonth {
  return { year: Math.floor((key - 1) / 12), month: ((key - 1) % 12) + 1 };
}

function refOf({ tab, line }: PaymentUse): CashLineRef {
  return { tab, row: line.row, date: line.date, vendor: line.vendor, cents: line.cents };
}

/** Needs You if anything needs the admin, else Waiting if anything waits, else Done. */
function worst(states: readonly LineState[]): LineState {
  if (states.includes("needs-you")) return "needs-you";
  return states.includes("waiting") ? "waiting" : "done";
}

function bankLines(cells: CellInfo[][], missing: ReadonlySet<number>, input: StatusInput): LineStatus[] {
  const header = findHeader(
    cells.map((r) => r.map((c) => c.text)),
    REQUIRED,
  );
  const col = header.columns;
  // Category is optional on a tab, as for the gap export; with no Category column, every line has none (kind 7).
  const cCategory = cells[header.rowIndex]!.findIndex((c) => c.text.trim().toLowerCase() === "category");
  const lines: LineStatus[] = [];
  cells.forEach((row, i) => {
    if (i <= header.rowIndex) return;
    const text = (c: number): string => (c >= 0 ? (row[c]?.text ?? "").trim() : "");
    // A data row as the gap export counts one: a Date or a Vendor.
    if (!text(col.Date!) && !text(col.Vendor!)) return;
    const date = dateOf(row[col.Date!]);
    const missingReceipt = missing.has(i + 1);
    const noCategory = text(cCategory) === "";
    const needsYouFrom = missingReceipt && date !== null ? addDays(date, input.waitForReceiptDays) : null;
    const waiting = missingReceipt && needsYouFrom !== null && compareDates(input.today, needsYouFrom) < 0;
    const state: LineState =
      noCategory || (missingReceipt && !waiting) ? "needs-you" : missingReceipt ? "waiting" : "done";
    lines.push({ row: i + 1, state, missingReceipt, noCategory, needsYouFrom });
  });
  return lines;
}

/** A Date cell as text, else as the Sheets serial it holds, as cash-balance reads it; null when neither is a date. */
function dateOf(cell: CellInfo | undefined): CalendarDate | null {
  if (!cell) return null;
  return tryParseDate(cell.text.trim()) ?? (cell.numberValue !== null ? fromSheetsSerial(cell.numberValue) : null);
}
