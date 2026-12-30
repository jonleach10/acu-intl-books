// The needs-attention list, worked out: the month tabs, the Cash tabs and the Needs attention tab's lines joined into one
// ordered list, each item in words the screen shows as they are. Pure: it reads nothing, and the caller passes today.
//
// - It asks the month status planner itself, with the stored items, and gives that status back. The months screen shows
//   that status, so its counts and this list come from one answer.
// - A bank line is one item, however many kinds are on it. Anything else is one item for each kind on it.
// - No text holds a row number, and every text from a cell or a line is scrubbed of bank identifiers.

import { scrubBankIds } from "../../shared/bank-ids";
import { CASH_COLUMNS, CASH_TAB } from "../../shared/cash-book/layout";
import { readCashAmount } from "../../shared/cash-book/read";
import { addDays, type CalendarDate, compareDates, daysInMonth, tryParseDate } from "../../shared/dates";
import { bankLineSubjects, readAmount, readDate } from "../../shared/items/bank-lines";
import type { Held } from "../../shared/items/holds";
import { bankLineKey, formatKey, itemIdOf, type RowSubject, type Subject } from "../../shared/items/key";
import { type Kinds, KINDS, type KindSpec, mostSpecificKind } from "../../shared/items/kinds";
import { isPaidInCash, NAMED_LINES, namedIn } from "../../shared/items/named-lines";
import {
  type ItemLine,
  newestByKey,
  readMonth,
  stateOf,
  type StoredLine,
  type UnknownLine,
  type YearMonth,
} from "../../shared/items/line";
import { isPastItsMonth, receiptDay } from "../../shared/items/older";
import { exactOf, fileIdIn, formatExact } from "../../shared/log/format";
import { isOldMark } from "../../shared/no-receipt";
import type { Program } from "../../shared/program";
import { formatDateFor, formatIncomingIn, formatMoneyFor, type Money, moneyOf } from "../../shared/program-format";
import {
  type CellInfo,
  findHeader,
  type HeaderMatch,
  HeaderNotFoundError,
  isCellEmpty,
  type TabCells,
} from "../../shared/sheet-cells";
import { parseMonthTab } from "../../shared/tabs";
import { planNoReceipt } from "../../tools/receipts-inbox/no-receipt";
import type { BankLineWords, CashMonth, ClosedItemView, ItemMonth, ItemState, ItemView, LineWords } from "../api";
import { cashMonth, cashParts, type CashWords } from "./cash";
import {
  type LineStatus,
  type MonthGap,
  type MonthStatus,
  type MonthStatusPlan,
  planMonthStatus,
  tabMonthOf,
} from "./month-status";
import { cashAcross, cashNextStep, gapSentences, monthAndYear, monthKey } from "./month-words";
import type { RecordLine } from "../../shared/payment-side";

const MISSING_RECEIPT = 1;
const NO_CATEGORY = 7;
const CASH_UNACCOUNTED = 10;
/** The kinds of a receipt on no bank line (kinds.ts). */
const LOOSE_RECEIPT: readonly number[] = [2, 3, 4, 5, 6];

/** The sentences that aren't a kind's own (kinds.ts) or the months screen's (month-words.ts). */
export const ITEM_SAYS = {
  newer:
    "This item can't be read. Click Quit, then open the app again from the Dock: It updates as it opens. If the item still can't be read, call support.",
  twice: "This item was added more than once. The newest one shows.",
  copy: "It may be a copy of a receipt that is filed already.",
  confirm: "A bank line fits it. Check the line, then file the receipt in Receipts.",
  cash: "It was paid in cash, so the bank has no line for it. File it on the Cash tab in Receipts. If that isn't offered there, ask support.",
  gone: "This bank line has changed in the finance sheet, or is gone.",
  unreadable: "The date or amount of this bank line can't be read. Ask support to correct it.",
  markRows: 'This Category needs no receipt. "Mark rows that need no receipt" fills in N/A.',
  oldMark:
    "Its N/A is from an earlier Category that needed no receipt. Filing a receipt on this bank line replaces the N/A.",
  changedMark:
    "Its N/A is from an earlier Category that needed no receipt. Somebody changed the N/A or its note in Details, so the app can't file a receipt on this bank line. Call support.",
} as const;

type ItemsProgram = Pick<
  Program,
  | "moneyFormat"
  | "dateFormat"
  | "waitForReceiptDays"
  | "waitForBankDays"
  | "waitForClaudeDays"
  | "cashWithdrawalCategory"
>;

export interface ItemsInput {
  monthTabs: readonly TabCells[];
  /**
   * The Cash tabs, titled as they were read: the view over the finance sheets calls one `Cash 2026`. A Cash line is named
   * by that title while the months are of more than one year, and by `Cash`, as its sheet has it, while they aren't.
   */
  cashTabs: readonly TabCells[];
  /** The Needs attention tab's lines, in its order; none while there is no tab. */
  lines: readonly ItemLine[];
  program: ItemsProgram;
  today: CalendarDate;
  /** The import record's lines, for what the missing receipts add up to. Only the months' own read needs them. */
  record?: readonly RecordLine[];
  /** Only this month's items, closed ones and count. */
  month?: YearMonth;
  /**
   * Months whose tab is there but isn't in `monthTabs`: a read for a few items leaves them out. They only say which
   * month's page an item is on, and the plan is then true of the items asked about alone.
   */
  otherMonths?: readonly YearMonth[];
  /** An item's ID. On a bank line with several items it's the one the line shows under, whichever kind it is. */
  asked?: string;
  kinds?: Kinds;
}

/** An open item as the planner has it: `holds` still says when a line's Holds can't be read. */
export type Item = Omit<ItemView, "holds"> & { holds: Held };

export interface ItemsPlan {
  /** The month tabs as they were read, for a month's bank lines. As `status`, never sent. */
  tabs: readonly Tab[];
  /**
   * Every month's status with the stored items counted: what the months screen shows. Whole, also when a month is given.
   * It has row numbers and vendors as the sheet has them, so a route sends only what it makes of it, never this.
   */
  status: MonthStatusPlan;
  /**
   * The open items in order: a sharing link open to anyone, then Needs You by kind, then waiting by kind. Within a kind
   * the oldest is first, and one with no readable date is last.
   */
  open: Item[];
  /**
   * The IDs of those among `open` that don't hold their month open: old receipts with no bank line. `status` leaves them
   * out. It is known only when every month tab was read.
   */
  apart: ReadonlySet<string>;
  /** How many of `open` need the admin. */
  needsYou: number;
  /** How many of `open` wait. */
  waiting: number;
  /** Newest first, one for each item. An item that is open again isn't here. */
  closed: ClosedItemView[];
  /** By month key, the day the first of its waiting bank lines, or its waiting cash, needs the admin. */
  firstWaits: ReadonlyMap<string, CalendarDate>;
  /** Every month with cash, newest first. One that isn't balanced has an item in `open`. */
  cash: CashMonth[];
}

export function planItems(input: ItemsInput): ItemsPlan {
  const { program, today, kinds = KINDS } = input;
  const tabs = input.monthTabs.flatMap((tab) => readTab(tab, program));
  const tabMonths = [...tabs.map((t) => t.month), ...(input.otherMonths ?? [])];
  const newest = newestByKey(input.lines, kinds);
  const stored = storedItems(newest, { program, today, kinds, tabs });
  const unknown = newestUnknown(input.lines).map((line) => ({ line, month: readMonth(line.cells.Month) }));
  const unknownOpen = unknown.filter((u) => u.line.cells.Resolved.trim() === "");
  const onLines = filesOnLines(tabs);
  const holding = stored.filter((s) => holdsItsMonth(s, onLines, today));

  const status = planMonthStatus({
    monthTabs: input.monthTabs,
    cashTabs: input.cashTabs,
    waitForReceiptDays: program.waitForReceiptDays,
    cashWithdrawalCategory: program.cashWithdrawalCategory,
    today,
    record: input.record,
    items: [
      ...holding.flatMap(({ month, on, state }) => (month === null ? [] : [{ ...month, line: on, state }])),
      ...unknownOpen.flatMap(({ month }) => (month === null ? [] : [{ ...month, line: null, state: NEEDS_YOU }])),
    ],
  });

  const placed = (month: YearMonth | null): ItemMonth | null => {
    const on = month === null ? null : tabMonthOf(tabMonths, month);
    return on === null ? null : { ...on, key: monthKey(on), name: monthAndYear(on) };
  };
  const show: Show = {
    program,
    today,
    labelOf: (key) => {
      const line = key === null ? undefined : newest.get(key);
      return line !== undefined && stateOf(line) === "open" ? scrubBankIds(line.label).trim() : "";
    },
    twice: twiceOpen(input.lines, kinds),
    placed,
  };

  const drafts: Draft[] = [];
  const openKeys = new Set<string>();
  const cash: CashTabs = {
    cells: new Map(input.cashTabs.map((t) => [t.title, t.cells])),
    shown: (title) => (new Set(tabMonths.map((m) => m.year)).size > 1 ? title : CASH_TAB),
  };
  const words = cashWords(tabs, cash, program);
  const seen = new Set<MonthGap>();
  for (const month of status.months) {
    const tab = tabs.find((t) => t.title === month.tab)!;
    for (const [i, line] of month.lines.entries()) {
      if (line.state === "done") continue;
      const on = stored.filter((s) => s.on?.tab === tab.title && s.on.row === line.row);
      const entries = bySpecificity([...liveOn(line, tab, kinds), ...on]);
      const asked = input.asked === undefined ? -1 : entries.findIndex((e) => idOf(e.key) === input.asked);
      if (asked > 0) entries.unshift(...entries.splice(asked, 1));
      for (const { key } of entries) if (key !== null) openKeys.add(key);
      drafts.push(lineDraft(line, i + 1, tab, entries, show));
    }
    for (const gap of month.gaps) {
      // Two tabs can read as one month, and both have its cash.
      if (seen.has(gap)) continue;
      seen.add(gap);
      const key = cashKey(gap, kinds);
      if (key !== null) openKeys.add(key);
      drafts.push(cashDraft(gap, month, key, kinds.get(CASH_UNACCOUNTED)!, words, cash, show));
    }
  }
  for (const s of stored.filter((x) => x.on === null)) {
    openKeys.add(s.key);
    drafts.push(looseDraft(s, show));
  }
  for (const { month } of unknownOpen) drafts.push(unknownDraft(month, show));

  const open = drafts
    .map((draft, i) => ({ ...draft, i }))
    .sort((a, b) => inOrder(a, b) || a.i - b.i)
    .map((d) => d.item);
  const closed = [
    ...[...newest]
      .filter(([key, line]) => stateOf(line) !== "open" && !openKeys.has(key))
      .map(([key, line]) => ({
        at: line.resolved,
        row: line.row,
        item: closedItem(key, line, kinds, show),
      })),
    ...unknown
      .filter((u) => !unknownOpen.includes(u))
      .map(({ line, month }) => ({ at: line.cells.Resolved, row: line.row, item: unknownClosed(line, month, show) })),
  ]
    .sort((a, b) => timeOf(b.at) - timeOf(a.at) || b.row - a.row)
    .map((c) => c.item);

  const firstWaits = new Map<string, CalendarDate>();
  for (const { item, waitsTo } of drafts) {
    if (waitsTo === null || item.month === null) continue;
    const first = firstWaits.get(item.month.key);
    if (first === undefined || compareDates(waitsTo, first) < 0) firstWaits.set(item.month.key, waitsTo);
  }

  const cashMonths = status.cash.map((m) => cashMonth(m, words));
  const apart = new Set(stored.filter((s) => !holding.includes(s)).map((s) => itemIdOf(s.key)));
  const all = { tabs, status, open, apart, ...countsOf(open), closed, firstWaits, cash: cashMonths };
  return input.month === undefined ? all : inMonth(all, input.month);
}

/** The plan with only one month's items, closed ones and counts. The tabs and the status stay whole. */
export function inMonth(plan: ItemsPlan, month: YearMonth): ItemsPlan {
  const isIn = (item: { month: ItemMonth | null }): boolean => item.month?.key === monthKey(month);
  const open = plan.open.filter(isIn);
  return { ...plan, open, ...countsOf(open), closed: plan.closed.filter(isIn) };
}

/** How many of these need the admin, and how many wait. */
export function countsOf(open: readonly Item[]): Pick<ItemsPlan, "needsYou" | "waiting"> {
  return {
    needsYou: open.filter((i) => i.state === NEEDS_YOU).length,
    waiting: open.filter((i) => i.state === "waiting").length,
  };
}

const NEEDS_YOU = "needs-you" as const;

/** What every item's words need. */
interface Show {
  program: ItemsProgram;
  today: CalendarDate;
  /** The label on the key's open line. */
  labelOf(key: string | null): string;
  /** The keys with more than one open line. */
  twice: ReadonlySet<string>;
  /** The month whose tab an item of this month shows on. */
  placed(month: YearMonth | null): ItemMonth | null;
}

/** An item and what it's ordered by. */
interface Draft {
  item: Item;
  /** Above every other item. */
  first: boolean;
  /** The day it is as old as. */
  date: CalendarDate | null;
  /** While a bank line or a month's cash waits: the day it needs the admin. */
  waitsTo: CalendarDate | null;
}

/** One kind on a bank line, live or stored. */
interface Entry {
  spec: KindSpec;
  /** The item's key; null on a bank line that can't be keyed. */
  key: string | null;
  /** The day it needs the admin; null when it does at once, or can't be timed. */
  from: CalendarDate | null;
  holds: Held;
}

interface Stored extends Entry {
  key: string;
  line: StoredLine;
  state: ItemState;
  /** The month it belongs to; null for a grant of access, or when its line names none. */
  month: YearMonth | null;
  /** The bank line it's on, found in the sheet as it is now. */
  on: { tab: string; row: number } | null;
}

/** The open items stored on the tab. An open line of a live kind only carries a label: its cause is read from the sheet. */
function storedItems(
  newest: ReadonlyMap<string, StoredLine>,
  { program, today, kinds, tabs }: { program: ItemsProgram; today: CalendarDate; kinds: Kinds; tabs: readonly Tab[] },
): Stored[] {
  const places = new Map(
    tabs.flatMap((t) => [...t.subjects].map(([row, s]) => [bankLineKey(s), { tab: t.title, row }])),
  );
  return [...newest].flatMap(([key, line]) => {
    const spec = kinds.get(line.key.kind)!;
    if (spec.source === "live" || stateOf(line) !== "open") return [];
    const { subject } = line.key;
    // Cash never comes through the bank, and only what the line holds says that it is cash.
    const waits = spec.wait !== null && !isPaidInCash(line.holds);
    const day = waits ? (line.waitFrom ?? dayOf(line.added)) : null;
    const from = spec.wait === null || day === null ? null : addDays(day, program[spec.wait.days]);
    const state = stillWaits(from, today) ? "waiting" : NEEDS_YOU;
    const on = subject.type === "row" ? (places.get(bankLineKey(subject)) ?? null) : null;
    return [{ spec, key, line, state, from, month: ownMonth(line), on, holds: line.holds }];
  });
}

/**
 * Whether an open item keeps its month from being done. An old receipt that never got a bank line doesn't. One does at any
 * age while it names a line it may belong to, while a line has its file, since its filing stopped half way, and while what
 * it holds can't be read.
 */
function holdsItsMonth(
  { spec, line, month, holds }: Stored,
  onLines: ReadonlySet<string>,
  today: CalendarDate,
): boolean {
  const { kind, subject } = line.key;
  if (subject.type !== "file" || !LOOSE_RECEIPT.includes(kind) || month === null) return true;
  if (onLines.has(subject.fileId) || holds.state === "later" || holds.state === "unreadable") return true;
  const names = spec.holds === NAMED_LINES ? namedIn(holds) : null;
  if (names?.as === "choice" && names.lines.length > 0) return true;
  return !isPastItsMonth(receiptDay(month, line.waitFrom), today);
}

/** The Drive files that the Receipt cells point at. */
function filesOnLines(tabs: readonly Tab[]): Set<string> {
  const files = tabs.flatMap(({ cells, columns }) =>
    cells.map((row) => {
      const cell = row[columns.receipt];
      const exact = cell === undefined ? null : exactOf(cell);
      return exact === null ? null : fileIdIn(formatExact(exact));
    }),
  );
  return new Set(files.filter((file) => file !== null));
}

/** The month a stored line belongs to: its bank line's, else the one it names. A grant of access is in none. */
export function ownMonth({ key: { subject }, month }: StoredLine): YearMonth | null {
  if (subject.type === "permission") return null;
  return subject.type === "row" ? (parseMonthTab(subject.tab) ?? month) : month;
}

/** The live kinds on a bank line. */
function liveOn(line: LineStatus, tab: Tab, kinds: Kinds): Entry[] {
  const subject = tab.subjects.get(line.row);
  const entry = (kind: number, from: CalendarDate | null): Entry => ({
    spec: kinds.get(kind)!,
    key: subject === undefined ? null : formatKey({ kind, subject, fingerprint: null }, kinds),
    from,
    holds: { state: "none" },
  });
  return [
    ...(line.missingReceipt ? [entry(MISSING_RECEIPT, line.needsYouFrom)] : []),
    ...(line.noCategory ? [entry(NO_CATEGORY, null)] : []),
  ];
}

/** The most specific kind first; a kind with no place in that order goes last. */
function bySpecificity(entries: readonly Entry[]): Entry[] {
  const left = [...entries];
  const ordered: Entry[] = [];
  while (left.length > 0) {
    const kind = mostSpecificKind(left.map((e) => e.spec.number));
    const at = kind === null ? 0 : left.findIndex((e) => e.spec.number === kind);
    ordered.push(...left.splice(at, 1));
  }
  return ordered;
}

function lineDraft(status: LineStatus, position: number, tab: Tab, entries: readonly Entry[], show: Show): Draft {
  const [main, ...others] = entries as [Entry, ...Entry[]];
  const { program } = show;
  const cells = tab.cells[status.row - 1]!;
  const { category, ...words } = bankLineWords(tab, status.row, program);
  const subject = tab.subjects.get(status.row);
  const keyed = entries.flatMap((e) => (e.key === null ? [] : [e.key]));
  const marked = status.missingReceipt && tab.needNoReceipt.has(status.row);
  const receipt = cells[tab.columns.receipt];
  const isOwnMark = isOldMark(receipt, cells[tab.columns.category], cells[tab.columns.details]);
  const month = show.placed(tab.month)!;
  // The first of its kinds to need the admin is the day the line does.
  const from = entries.flatMap((e) => e.from ?? []).sort(compareDates)[0] ?? null;
  const waitsTo = status.state === "waiting" ? from : null;
  return {
    first: false,
    date: subject?.date ?? readDate(cells[tab.columns.date]),
    waitsTo,
    item: {
      id: idOf(main.key),
      kind: main.spec.number,
      kindName: main.spec.name,
      about: "row",
      state: status.state === "waiting" ? "waiting" : NEEDS_YOU,
      month,
      what: bankLineName(words, tab.month),
      where: tab.title,
      line: {
        ...words,
        position,
        category,
        missingReceipt: status.missingReceipt,
        receiptWaits: waitWords(stillWaits(status.needsYouFrom, show.today) ? status.needsYouFrom : null, program)
          .waits,
        noCategory: status.noCategory,
      },
      cash: null,
      says: sentences(
        ...entries.map(({ spec }) => (marked && spec.number === MISSING_RECEIPT ? ITEM_SAYS.markRows : spec.says)),
        // Missing with something in its Receipt: the gap export takes only a run's outdated N/A so.
        status.missingReceipt && !isCellEmpty(receipt) && ITEM_SAYS[isOwnMark ? "oldMark" : "changedMark"],
        subject === undefined && ITEM_SAYS.unreadable,
        keyed.some((k) => show.twice.has(k)) && ITEM_SAYS.twice,
      ),
      ...waitWords(waitsTo, program),
      label: keyed.map((k) => show.labelOf(k)).find((label) => label !== "") ?? "",
      also: others.map((e) => ({ id: idOf(e.key), kind: e.spec.number, kindName: e.spec.name })),
      names: null,
      holds: main.holds,
    },
  };
}

/**
 * The key of a month's cash; null when its year has no four digits. A date typed without its dots is a number, which
 * Sheets takes for a day thousands of years away: the item still shows, so the admin finds the date.
 */
function cashKey({ year, month }: YearMonth, kinds: Kinds): string | null {
  if (year < 1000 || year > 9999) return null;
  return formatKey({ kind: CASH_UNACCOUNTED, subject: { type: "month", year, month }, fingerprint: null }, kinds);
}

/** The Cash tabs' cells by title, and each title as a screen shows it. */
interface CashTabs {
  cells: ReadonlyMap<string, TabCells["cells"]>;
  shown(title: string): string;
}

/** How the lines behind a month's cash read. */
function cashWords(tabs: readonly Tab[], cashTabs: CashTabs, program: ItemsProgram): CashWords {
  return {
    bankLine(title, row) {
      const tab = tabs.find((t) => t.title === title)!;
      return wordsOf(tab.title, tab.cells[row - 1]!, tab.columns, program);
    },
    cashLine(title, row) {
      const cells = cashTabs.cells.get(title)![row - 1]!;
      return {
        words: wordsOf(cashTabs.shown(title), cells, CASH_COLUMNS, program),
        // Only lines whose amount was read are asked for.
        cents: Math.abs(readCashAmount(cells[CASH_COLUMNS.amount]) as number),
        hasReceipt: !isCellEmpty(cells[CASH_COLUMNS.receipt]),
      };
    },
    money: (cents) => formatMoneyFor(program, cents),
  };
}

function cashDraft(
  gap: MonthGap,
  shownUnder: MonthStatus,
  key: string | null,
  spec: KindSpec,
  words: CashWords,
  cashTabs: Pick<CashTabs, "shown">,
  show: Show,
): Draft {
  const { program } = show;
  const cents = gap.leftCents || gap.shortCents || gap.withoutReceipt.reduce((n, l) => n + l.cents, 0);
  const waitsTo = gap.state === "waiting" ? gap.needsYouFrom : null;
  return {
    first: false,
    date: { year: gap.year, month: gap.month, day: daysInMonth(gap.year, gap.month) },
    waitsTo,
    item: {
      id: idOf(key),
      kind: spec.number,
      kindName: spec.name,
      about: "month",
      state: gap.state,
      month: show.placed(shownUnder),
      what: named("Cash", monthAndYear(gap)),
      where: gap.cashTabs.map(cashTabs.shown).join(" and "),
      line: null,
      cash: {
        amount: cents === 0 ? "" : formatMoneyFor(program, cents),
        of: monthKey(gap),
        ...cashParts(gap, words),
      },
      says: sentences(
        ...gapSentences(program, shownUnder, gap),
        cashAcross(gap) ?? false,
        cashNextStep(gap, show.today) ?? false,
        key !== null && show.twice.has(key) && ITEM_SAYS.twice,
      ),
      ...waitWords(waitsTo, program),
      label: show.labelOf(key),
      also: [],
      names: null,
      holds: { state: "none" },
    },
  };
}

/** A stored item on no bank line: a receipt, a grant of access, or a bank line that is gone. */
function looseDraft({ spec, key, line, state, from, month, holds }: Stored, show: Show): Draft {
  const { subject } = line.key;
  const names = spec.holds === NAMED_LINES ? namedIn(holds) : null;
  return {
    first: isOpenLink(subject, holds),
    date: subject.type === "row" ? subject.date : (line.waitFrom ?? dayOf(line.added)),
    waitsTo: null,
    item: {
      id: itemIdOf(key),
      kind: spec.number,
      kindName: spec.name,
      about: subject.type,
      state,
      month: show.placed(month),
      what: nameOf(line, spec, show.program),
      where: scrubBankIds(line.where).trim(),
      line: null,
      cash: null,
      says: sentences(
        isPaidInCash(holds)
          ? ITEM_SAYS.cash
          : names?.as === "copy"
            ? ITEM_SAYS.copy
            : names?.why === "confirm?"
              ? ITEM_SAYS.confirm
              : spec.says,
        subject.type === "row" && ITEM_SAYS.gone,
        show.twice.has(key) && ITEM_SAYS.twice,
      ),
      ...waitWords(state === "waiting" ? from : null, show.program),
      label: show.labelOf(key),
      also: [],
      names: names && {
        as: names.as,
        lines: names.lines.map((line) => ({ key: bankLineKey(line), what: rowName(line, show.program) })),
      },
      holds,
    },
  };
}

function unknownDraft(month: YearMonth | null, show: Show): Draft {
  return {
    first: false,
    date: null,
    waitsTo: null,
    item: {
      ...UNKNOWN,
      about: null,
      state: NEEDS_YOU,
      month: show.placed(month),
      line: null,
      cash: null,
      says: [],
      needsYouOn: null,
      waits: null,
      also: [],
      names: null,
      holds: { state: "none" },
    },
  };
}

/** Nothing on a line this version doesn't know is shown: its cells may mean something else by now. */
const UNKNOWN = { id: null, kind: null, kindName: "", what: ITEM_SAYS.newer, where: "", label: "" } as const;

function closedItem(key: string, line: StoredLine, kinds: Kinds, show: Show): ClosedItemView {
  const spec = kinds.get(line.key.kind)!;
  return {
    id: itemIdOf(key),
    kind: spec.number,
    kindName: spec.name,
    state: stateOf(line) === "dismissed" ? "dismissed" : "closed",
    month: show.placed(ownMonth(line)),
    what: nameOf(line, spec, show.program),
    where: scrubBankIds(line.where).trim(),
    closedAt: timeWords(line.resolved, show.program),
    closedBy: line.resolvedBy === null ? "" : "run" in line.resolvedBy ? "A run" : scrubBankIds(line.resolvedBy.person),
    how: scrubBankIds(line.how).trim(),
    because: scrubBankIds(line.dismissedBecause).trim(),
    label: scrubBankIds(line.label).trim(),
  };
}

function unknownClosed(line: UnknownLine, month: YearMonth | null, show: Show): ClosedItemView {
  return {
    ...UNKNOWN,
    state: "closed",
    month: show.placed(month),
    closedAt: timeWords(line.cells.Resolved, show.program),
    closedBy: "",
    how: "",
    because: "",
  };
}

/** Each unknown item's newest line, known by its Key cell as it stands; a line with a blank one stands alone. */
function newestUnknown(lines: readonly ItemLine[]): UnknownLine[] {
  const newest = new Map<string, UnknownLine>();
  for (const line of lines) {
    if (line.known) continue;
    const key = line.cells.Key.trim() || `line ${line.row}`;
    if ((newest.get(key)?.row ?? 0) < line.row) newest.set(key, line);
  }
  return [...newest.values()];
}

/** The keys with more than one open line: two Macs can each add one. */
function twiceOpen(lines: readonly ItemLine[], kinds: Kinds): Set<string> {
  const seen = new Set<string>();
  const twice = new Set<string>();
  for (const line of lines) {
    if (!line.known || stateOf(line) !== "open") continue;
    const key = formatKey(line.key, kinds);
    if (seen.has(key)) twice.add(key);
    seen.add(key);
  }
  return twice;
}

/**
 * Whether anyone can open the file through a link. What the item holds says so; until its kind registers that, Google's
 * own ID for such a grant does ("anyoneWithLink", or "anyone" for a file anyone can find).
 */
function isOpenLink(subject: Subject, holds: Held): boolean {
  if (subject.type !== "permission") return false;
  const held = holds.state === "read" ? (holds.data as { openToAnyone?: unknown }).openToAnyone : undefined;
  return typeof held === "boolean" ? held : /^anyone(WithLink)?$/.test(subject.permissionId);
}

function inOrder(a: Draft, b: Draft): number {
  const group = (d: Draft): number => (d.first ? 0 : d.item.state === NEEDS_YOU ? 1 : 2);
  const kind = (d: Draft): number => d.item.kind ?? Number.MAX_SAFE_INTEGER;
  if (group(a) !== group(b)) return group(a) - group(b);
  if (kind(a) !== kind(b)) return kind(a) - kind(b);
  if (a.date === null || b.date === null) return Number(a.date === null) - Number(b.date === null);
  return compareDates(a.date, b.date);
}

/** A month tab, read once. */
export interface Tab extends TabCells {
  month: YearMonth;
  /** `category`, `tag` and `details` are -1 for a tab without that column. */
  columns: Columns & { category: number; tag: number; details: number; receipt: number };
  /** Each bank line's subject, by the sheet's row number, for those that can be keyed. */
  subjects: ReadonlyMap<number, RowSubject>;
  /** The rows that the run "Mark rows that need no receipt" would mark. */
  needNoReceipt: ReadonlySet<number>;
}

interface Columns {
  date: number;
  vendor: number;
  amount: number;
}

/** The tab read for the list; none when its title isn't a month's. */
export function readTab(tab: TabCells, program: ItemsProgram): Tab[] {
  const month = parseMonthTab(tab.title);
  if (month === null) return [];
  const { rowIndex, columns } = monthHeader(tab);
  const optional = (name: string) => tab.cells[rowIndex]!.findIndex((c) => c.text.trim().toLowerCase() === name);
  const subjects = bankLineSubjects(tab.title, tab.cells, moneyOf(program));
  return [
    {
      ...tab,
      month,
      columns: {
        date: columns.Date!,
        vendor: columns.Vendor!,
        amount: columns.Amount!,
        category: optional("category"),
        tag: optional("tag"),
        details: optional("details"),
        receipt: columns.Receipt!,
      },
      subjects: new Map(subjects.flatMap(({ row, subject }) => (subject === null ? [] : [[row, subject]]))),
      needNoReceipt: rowsToMark(tab),
    },
  ];
}

/** The same header row as the month status planner's, which asks for the same columns, and says as it does which tab lacks one. */
function monthHeader(tab: TabCells): HeaderMatch {
  const texts = tab.cells.map((r) => r.map((c) => c.text));
  try {
    return findHeader(texts, ["Date", "Vendor", "Amount", "Receipt"]);
  } catch (err) {
    throw new Error(`${tab.title}: ${err instanceof Error ? err.message : String(err)}`, { cause: err });
  }
}

function rowsToMark(tab: TabCells): Set<number> {
  try {
    return new Set(planNoReceipt(tab.title, tab.cells).marks.map((m) => m.rowIndex + 1));
  } catch (err) {
    // The run needs columns the list doesn't: without them it marks nothing.
    if (err instanceof HeaderNotFoundError) return new Set();
    throw err;
  }
}

/** A month tab's bank line in words, by the sheet's row number: the list and a month's lines say it alike. */
export function bankLineWords(tab: Tab, row: number, program: ItemsProgram): BankLineWords {
  const cells = tab.cells[row - 1]!;
  const subject = tab.subjects.get(row);
  return {
    ...wordsOf(tab.title, cells, tab.columns, program),
    key: subject === undefined ? null : bankLineKey(subject),
    category: tab.columns.category === -1 ? "" : textAt(cells, tab.columns.category),
  };
}

/** A bank line's Tag, by the sheet's row number; "" for none. */
export function tagOn(tab: Tab, row: number): string {
  return tab.columns.tag === -1 ? "" : textAt(tab.cells[row - 1]!, tab.columns.tag);
}

/** What an item on a bank line is called: "Example Books, 03.10.2026, €24.90, October 2026". */
export function bankLineName(words: LineWords, month: YearMonth): string {
  return named(words.vendor, words.date, words.amount, monthAndYear(month));
}

function wordsOf(tab: string, cells: readonly CellInfo[], columns: Columns, program: ItemsProgram): LineWords {
  const date = readDate(cells[columns.date]);
  return {
    tab: scrubBankIds(tab),
    date: date === null ? textAt(cells, columns.date) : formatDateFor(program, date),
    vendor: textAt(cells, columns.vendor),
    amount: amountWords(cells[columns.amount], moneyOf(program), program),
  };
}

function amountWords(cell: CellInfo | undefined, money: Money, program: ItemsProgram): string {
  const amount = readAmount(cell, money);
  if (amount === null) return scrubBankIds(cell?.text ?? "").trim();
  return amount.moneyIn ? formatIncomingIn(program.moneyFormat, Math.abs(amount.cents)) : money.format(amount.cents);
}

function textAt(cells: readonly CellInfo[], column: number): string {
  return scrubBankIds(cells[column]?.text ?? "").trim();
}

/** A stored item's name: what its line says, else what its key does. */
function nameOf(line: StoredLine, spec: KindSpec, program: ItemsProgram): string {
  const what = scrubBankIds(line.what).trim();
  if (what !== "") return what;
  const { subject } = line.key;
  if (subject.type === "row") return rowName(subject, program);
  return subject.type === "month" ? named("Cash", monthAndYear(subject)) : spec.name;
}

/** A bank line by what a key says of it. */
function rowName({ tab, date, cents }: RowSubject, program: ItemsProgram): string {
  const month = parseMonthTab(tab);
  return named(
    formatDateFor(program, date),
    formatMoneyFor(program, cents),
    month === null ? scrubBankIds(tab) : monthAndYear(month),
  );
}

function named(...parts: string[]): string {
  return parts.filter((p) => p !== "").join(", ");
}

function sentences(...found: readonly (string | false | undefined)[]): string[] {
  return found.filter((s) => typeof s === "string");
}

function idOf(key: string | null): string | null {
  return key === null ? null : itemIdOf(key);
}

function waitWords(from: CalendarDate | null, program: ItemsProgram): Pick<Item, "needsYouOn" | "waits"> {
  if (from === null) return { needsYouOn: null, waits: null };
  const day = formatDateFor(program, from);
  return { needsYouOn: day, waits: `Needs you from ${day}` };
}

function stillWaits(from: CalendarDate | null, today: CalendarDate): boolean {
  return from !== null && compareDates(today, from) < 0;
}

/** A stored time: ISO 8601 with an offset, in the time of the Mac that wrote it. */
const TIME = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}:\d{2})/;

/** The day of a stored time; null when it isn't one. */
function dayOf(time: string): CalendarDate | null {
  const [, year, month, day] = TIME.exec(time.trim()) ?? [];
  return tryParseDate(`${day}.${month}.${year}`);
}

function timeWords(time: string, program: ItemsProgram): string {
  const day = dayOf(time);
  return day === null ? "" : `${formatDateFor(program, day)} at ${TIME.exec(time.trim())![4]}`;
}

/** For the order alone; one that can't be read is the oldest. */
function timeOf(time: string): number {
  const at = Date.parse(time.trim());
  return Number.isNaN(at) ? 0 : at;
}
