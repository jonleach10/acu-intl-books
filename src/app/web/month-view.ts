// A month's page, pure: where each open item goes, what is a gap and what waits, what a picked receipt marks, how much is
// left, and what is open or folded. Every item of the month is in one place: on its bank line, as the month's cash, as a
// loose receipt, or in the last group. Counts, amounts, dates and what is wrong come from the server. No DOM types here,
// so the tests run it on Node.

import type { ItemBankLine, ItemView, LineReceipt, MonthBankLine, MonthLine, MonthsView } from "../api";
import type { CashOpened } from "./cash-view";
import {
  itemKey,
  type ItemTab,
  itemTabs,
  type ItemWords,
  rowItemWords,
  type SlipView,
  slipView,
  tagOf,
} from "./item-view";

/** The kinds a gap in its own column says already, so the line doesn't name them too. */
const SHOWN_AS_GAPS: readonly (number | null)[] = [1, 7];

/** Amazon Invoices to Check, by its kind's number. */
const AMAZON_TO_CHECK = 8;

type NamedAs = NonNullable<ItemView["names"]>["as"];

export type Fold = "waiting" | "finished";

/** What is open on the page. */
export interface PageState {
  /** The bank line, or the cash, that is open. */
  line: string | null;
  /**
   * Where it was opened: in a fold, or with null among the gaps. It stays there until it is closed, so that a save that
   * finishes it doesn't take it from under the admin.
   */
  lineIn: Fold | null;
  /** Which of that line's items shows, by ID; null for its first. */
  onLine: string | null;
  /** The slip that is picked, and so open. */
  picked: string | null;
  folds: Record<Fold, boolean>;
  /** The month's closed items: whether they show, and the one that is open. */
  closed: { open: boolean; item: string | null };
}

export const pageAtFirst: PageState = {
  line: null,
  lineIn: null,
  onLine: null,
  picked: null,
  folds: { waiting: false, finished: false },
  closed: { open: false, item: null },
};

export type PageAction =
  /** `in`: the fold it is in, or null for none. */
  | { type: "line"; key: string; in: Fold | null }
  /** One of the open line's items. */
  | { type: "on-line"; id: string }
  /** `folds`: those that hold a bank line the slip names. */
  | { type: "pick"; key: string; folds: readonly Fold[] }
  | { type: "fold"; fold: Fold }
  | { type: "closed" }
  | { type: "closed-item"; key: string }
  /** An item that was reopened, or a bank line, opened where it is now. `folds`: those that hold it, or a line it names. */
  | {
      type: "show";
      at: Pick<PageState, "line" | "lineIn" | "onLine"> | Pick<PageState, "picked">;
      folds: readonly Fold[];
    };

/** Each click opens what is closed and closes what is open. Picking a slip also opens the folds its lines are in. */
export function pageReducer(state: PageState, action: PageAction): PageState {
  switch (action.type) {
    case "line":
      if (state.line === action.key) return { ...state, line: null, lineIn: null, onLine: null };
      return { ...state, line: action.key, lineIn: action.in, onLine: null };
    case "on-line":
      return { ...state, onLine: action.id };
    case "fold":
      return { ...state, folds: { ...state.folds, [action.fold]: !state.folds[action.fold] } };
    case "pick":
      if (state.picked === action.key) return { ...state, picked: null };
      return { ...state, picked: action.key, folds: withOpen(state.folds, action.folds) };
    case "closed":
      return { ...state, closed: { ...state.closed, open: !state.closed.open } };
    case "closed-item":
      return { ...state, closed: { ...state.closed, item: state.closed.item === action.key ? null : action.key } };
    case "show":
      return { ...state, ...action.at, folds: withOpen(state.folds, action.folds) };
  }
}

function withOpen(folds: PageState["folds"], open: readonly Fold[]): PageState["folds"] {
  return { ...folds, ...Object.fromEntries(open.map((fold) => [fold, true])) };
}

/** A cell of a bank line: something missing, the place a picked receipt may go, or plain words. */
export interface CellView {
  kind: "gap" | "fits" | "words";
  text: string;
}

export interface RowView {
  key: string;
  /** Its item's, for what can be done with it; null when it has none, or one that can't be named. */
  id: string | null;
  /** Its items to choose from, when it has more than one: `id` is the one that shows. */
  items: ItemTab[];
  date: string;
  name: string;
  amount: string;
  /** Null for cash, which has none. */
  category: CellView | null;
  /** What the cell holds, then what a picked receipt is to this line, which takes the place of a gap. */
  receipt: CellView[];
  /** What is open on it that no column shows. */
  notes: string[];
  /** Its label. */
  tag: string | null;
  /** A picked receipt names it. */
  marked: boolean;
  open: boolean;
  /** What its item says, once it is open; null when it has none. */
  opened: ItemWords | null;
  /** What the month's cash is made of, for when it is open; null for a bank line. */
  cash: CashOpened | null;
  /** The bank line's key, for its Category and Tag; null for cash, and for a line that can't be named. */
  lineKey: string | null;
  /** Why its Category can't be set here; null when it can, and for cash. */
  notSet: string | null;
  /** The bank line has no receipt, and can be named: a Missing Receipt Form may be made for it (form-view.ts). */
  noReceipt: boolean;
  /** It can be ticked, to make several forms at once: one whose Amazon invoices wait to be checked can't. */
  tick: boolean;
}

export interface FoldView {
  fold: Fold;
  label: string;
  note: string | null;
  open: boolean;
  rows: RowView[];
}

export interface LooseSlip extends SlipView {
  folds: Fold[];
}

export interface MonthPageView {
  title: string;
  lede: string;
  finish: {
    /** "7 items left", or "Done". */
    big: string;
    rest: string;
    /** "36 of 42 bank lines are finished." Null when the month has none. */
    lines: string | null;
    donePercent: number;
    done: boolean;
  };
  /** Why items that runs added may be missing; null when none are. */
  missing: string | null;
  /** Whether any line shows, for the column heads over it. */
  heads: boolean;
  /** The lines with something for the admin to do, then the month's cash. */
  gaps: RowView[];
  folds: FoldView[];
  loose: LooseSlip[];
  others: SlipView[];
  /** What a picked receipt marks, for a screen reader; "" while none is picked. */
  marks: string;
}

export const MONTH_WORDS = {
  back: "Show All Months",
  columns: { date: "Date", line: "Bank Line", amount: "Amount", category: "Category", receipt: "Receipt" },
  loose: "Loose Receipts",
  others: "Other Items",
} as const;

const NO_RECEIPT: CellView = { kind: "gap", text: "No receipt" };
const NO_CATEGORY: CellView = { kind: "gap", text: "No Category" };
const UNACCOUNTED: CellView = { kind: "gap", text: "Unaccounted" };
const NOT_NAMED =
  "Its date or its amount can't be read, so its Category can't be set here. Ask support to correct it first.";

const RECEIPT_WORDS: Record<LineReceipt["kind"], string> = {
  file: "Filed",
  other: "Not a Drive file",
  "not-needed": "Not needed",
  none: "None",
};

/** The page of the month the address asks for, or why there is none. */
export function monthPage(view: MonthsView, asked: string, state: PageState): MonthPageView | { noTab: string } {
  // Two tabs can read as one month, and the page then has the lines of both.
  const tabs = view.months.filter((m) => m.key === asked);
  const [month] = tabs;
  if (month === undefined) return { noTab: `The ${view.sheet} has no tab for this month.` };
  const lines = tabs.flatMap((m) => m.lines);

  const items = view.items.open.flatMap((item, i) =>
    item.month?.key === month.key ? [{ item, key: itemKey(item, i) }] : [],
  );
  const picked = items.find((i) => i.key === state.picked)?.item;
  const marked = new Set(picked?.names?.lines.map((n) => n.key));
  const at = (where: Place) => items.filter(({ item }) => placeOf(item) === where);

  const onLine = new Map(at("line").map((i) => [placeKey(i.item.line!.tab, i.item.line!.position), i]));
  const rows = tabs.flatMap((tab) =>
    tab.lines.map((line, i) => {
      const here = placeKey(line.tab, i + 1);
      const on = onLine.get(here);
      const as = line.key !== null && marked.has(line.key) ? picked!.names!.as : null;
      // By the line and not by its item: a save that ends the item leaves the line open.
      const key = line.key ?? on?.key ?? here;
      return { state: line.state, row: lineRow(line, on?.item ?? null, key, as, state.onLine) };
    }),
  );
  const { receipts } = view.cash;
  const cash = at("cash").map(({ item, key }) => ({ state: item.state, row: cashRow(item, key, receipts) }));
  const inPlace = (place: Fold | null): RowView[] =>
    [...rows, ...cash].flatMap(({ state: is, row }) => {
      const open = row.key === state.line;
      if ((open ? state.lineIn : FOLD_OF[is]) !== place) return [];
      return [{ ...row, open, opened: open ? row.opened : null }];
    });

  const [gaps, waiting, finished] = [inPlace(null), inPlace("waiting"), inPlace("finished")];
  const done = lines.filter((line) => line.state === "done").length;
  const waitingCash = waiting.filter((row) => cash.some((c) => c.row.key === row.key)).length;
  const folds = [
    ...foldView("waiting", waiting, state, {
      label: waitingLabel(waiting.length - waitingCash, waitingCash > 0),
      note:
        month.firstWait === null
          ? null
          : `${waiting.length === 1 ? "It" : "The first"} needs you from ${month.firstWait}.`,
    }),
    ...foldView("finished", finished, state, {
      label: `${finished.length} Finished ${finished.length === 1 ? "Line" : "Lines"}`,
      note: null,
    }),
  ];
  const foldOf = new Map(
    lines.flatMap((line, i) => (line.key === null ? [] : [[line.key, FOLD_OF[rows[i]!.state]] as const])),
  );
  const nameOnPage = new Map(lines.flatMap((l) => (l.key === null ? [] : [[l.key, lineName(l)]])));
  const slip = ({ item, key }: { item: ItemView; key: string }): SlipView =>
    slipView(item, { key, open: key === state.picked, lineName: (line) => nameOnPage.get(line) ?? null });

  return {
    title: month.name,
    lede: `Bank lines on the ${view.sheet}, read on ${view.readOn}.`,
    finish: {
      ...finishOf(view, month),
      lines: lines.length === 0 ? null : linesFinished(done, lines.length),
      // Rounded down, so a month with one line left never shows a full bar.
      donePercent: lines.length === 0 ? 0 : Math.floor((done * 100) / lines.length),
    },
    missing: view.items.missing,
    heads: gaps.length > 0 || folds.some((f) => f.open),
    gaps,
    folds,
    loose: at("loose").map((i) => ({
      ...slip(i),
      folds: [...new Set((i.item.names?.lines ?? []).flatMap((n) => foldOf.get(n.key) ?? []))],
    })),
    others: at("other").map(slip),
    marks: picked !== undefined && placeOf(picked) === "loose" ? marksOf(picked.names, nameOnPage) : "",
  };
}

function openRows({ gaps, folds }: MonthPageView): RowView[] {
  return [...gaps, ...folds.flatMap((f) => (f.open ? f.rows : []))].filter((r) => r.open);
}

/** The IDs of the items that are open on the page: on a line that shows, or as a slip. */
export function openedOn(page: MonthPageView): string[] {
  const slips = [...page.loose, ...page.others].filter((s) => s.open);
  return [...openRows(page), ...slips].flatMap((shown) => shown.id ?? []);
}

/** The keys of the bank lines that are open on the page. */
export function linesOpenOn(page: MonthPageView): string[] {
  return openRows(page).flatMap((row) => row.lineKey ?? []);
}

/** A bank line's name, to tell it from the others. */
export function lineName({ vendor, date, amount }: Pick<MonthBankLine, "vendor" | "date" | "amount">): string {
  return [vendor, date, amount].filter(Boolean).join(", ");
}

/** Opens the item with this ID where it is on the page; null while the page doesn't have it. */
export function showOn({ gaps, folds, loose, others }: MonthPageView, id: string): PageAction | null {
  const slip = loose.find((s) => s.id === id);
  if (slip !== undefined) return { type: "show", at: { picked: slip.key }, folds: slip.folds };
  const other = others.find((s) => s.id === id);
  if (other !== undefined) return { type: "show", at: { picked: other.key }, folds: [] };
  return showRow({ gaps, folds }, (r) => r.id === id || r.items.some((item) => item.id === id), id);
}

/** Opens the bank line with this key where it is on the page; null when the page doesn't have it. */
export function showLine(page: MonthPageView, key: string): PageAction | null {
  return showRow(page, (row) => row.lineKey === key, null);
}

function showRow(
  { gaps, folds }: Pick<MonthPageView, "gaps" | "folds">,
  isIt: (row: RowView) => boolean,
  onLine: string | null,
): PageAction | null {
  for (const { rows, fold } of [{ rows: gaps, fold: null }, ...folds]) {
    const row = rows.find(isIt);
    if (row) return { type: "show", at: { line: row.key, lineIn: fold, onLine }, folds: fold === null ? [] : [fold] };
  }
  return null;
}

type Place = "line" | "cash" | "loose" | "other";

const FOLD_OF: Record<MonthBankLine["state"], Fold | null> = {
  waiting: "waiting",
  done: "finished",
  "needs-you": null,
};

function placeOf(item: ItemView): Place {
  if (item.line !== null) return "line";
  if (item.cash !== null) return "cash";
  return item.about === "file" ? "loose" : "other";
}

/** A bank line by its tab and its place there: two tabs can read as one month. */
function placeKey(tab: string, position: number): string {
  return `${tab}/${position}`;
}

function waitingLabel(lines: number, cash: boolean): string {
  if (lines === 0) return "Cash Waiting";
  return `${lines} ${lines === 1 ? "Line" : "Lines"}${cash ? " and Cash" : ""} Waiting`;
}

/** A line that has a receipt is never said to be a place for another: the admin could file it twice. */
function markOf(named: NamedAs, { receipt }: MonthBankLine, on: ItemBankLine | null): CellView {
  if (named === "copy") return { kind: "fits", text: "May be a copy of this receipt" };
  const filled = !on?.missingReceipt && (receipt.kind === "file" || receipt.kind === "other");
  return { kind: "fits", text: filled ? "This line has a receipt already" : "May be for this line" };
}

/** `named`: how a picked receipt names it; null when none does. `chosen`: the one of the line's items to show, by ID. */
function lineRow(
  line: MonthBankLine,
  item: ItemView | null,
  key: string,
  named: NamedAs | null,
  chosen: string | null,
): RowView {
  const { date, vendor, amount, category } = line;
  const on = item?.line ?? null;
  const noReceipt = line.key !== null && on?.missingReceipt === true;
  const receipt = receiptCell(line, on);
  const items = item === null ? [] : itemTabs(item, chosen);
  return {
    key,
    id: items.find((i) => i.on)?.id ?? item?.id ?? null,
    items,
    date,
    name: vendor === "" ? "No vendor" : vendor,
    amount,
    category: on?.noCategory ? NO_CATEGORY : { kind: "words", text: category },
    receipt: named === null ? [receipt] : [...(receipt.kind === "gap" ? [] : [receipt]), markOf(named, line, on)],
    notes: item === null ? [] : notesOf(item),
    tag: tagOf(item?.label ?? ""),
    marked: named !== null,
    open: false,
    opened: item && rowItemWords(item),
    cash: null,
    lineKey: line.key,
    notSet: line.key === null ? NOT_NAMED : null,
    noReceipt,
    tick: noReceipt && ![item!, ...item!.also].some((i) => i.kind === AMAZON_TO_CHECK),
  };
}

/** A receipt that may still come isn't a gap to fill, also when something else on the line needs the admin. */
function receiptCell({ receipt }: MonthBankLine, on: ItemBankLine | null): CellView {
  if (!on?.missingReceipt) return { kind: "words", text: RECEIPT_WORDS[receipt.kind] };
  return on.receiptWaits === null ? NO_RECEIPT : { kind: "words", text: on.receiptWaits };
}

/** What is open on the line that no column shows, and when a line that waits for it needs the admin. */
function notesOf(item: ItemView): string[] {
  const kinds = [item, ...item.also].filter((i) => !SHOWN_AS_GAPS.includes(i.kind)).map((i) => i.kindName);
  return item.waits !== null && item.line!.receiptWaits === null ? [...kinds, item.waits] : kinds;
}

function cashRow(item: ItemView, key: string, receipts: CashOpened["receipts"]): RowView {
  return {
    key,
    id: item.id,
    items: [],
    date: "",
    name: item.what,
    amount: item.cash!.amount,
    category: null,
    receipt: [item.waits === null ? UNACCOUNTED : { kind: "words", text: item.waits }],
    notes: [],
    tag: tagOf(item.label),
    marked: false,
    open: false,
    opened: rowItemWords(item),
    cash: { parts: item.cash!, receipts },
    lineKey: null,
    notSet: null,
    noReceipt: false,
    tick: false,
  };
}

function foldView(fold: Fold, rows: RowView[], state: PageState, words: Pick<FoldView, "label" | "note">): FoldView[] {
  return rows.length === 0 ? [] : [{ fold, ...words, open: state.folds[fold], rows }];
}

function finishOf(
  { items }: MonthsView,
  { key, name }: MonthLine,
): Pick<MonthPageView["finish"], "big" | "rest" | "done"> {
  const { needsYou, waiting, apart } = items.months.find((m) => m.month === key)!;
  if (needsYou > 0) {
    const also = waiting === 0 ? "" : `, and ${waiting} that ${waiting === 1 ? "waits" : "wait"}`;
    return { big: `${itemsOf(needsYou)} left`, rest: `before ${name} is done${also}.`, done: false };
  }
  const unread = `${name} may have items that couldn't be read.`;
  if (waiting > 0) {
    return {
      big: `${itemsOf(waiting)} waiting`,
      rest: items.unread ? unread : `Nothing in ${name} needs you yet.`,
      done: false,
    };
  }
  if (items.unread) return { big: "Not known", rest: unread, done: false };
  return {
    big: "Done",
    rest: apart.length === 0 ? `Nothing is left in ${name}.` : apartWords(apart.length, name),
    done: true,
  };
}

/** The old receipts that are still open in a month that is done. */
function apartWords(n: number, month: string): string {
  return n === 1
    ? `1 older receipt has no bank line. It stays in Receipts, and doesn't hold ${month} open.`
    : `${n} older receipts have no bank line. They stay in Receipts, and don't hold ${month} open.`;
}

function itemsOf(n: number): string {
  return n === 1 ? "1 item" : `${n} items`;
}

function linesFinished(done: number, of: number): string {
  if (done === of) return of === 1 ? "The one bank line is finished." : `All ${of} bank lines are finished.`;
  if (done === 0) {
    return of === 1 ? "The one bank line isn't finished yet." : `None of the ${of} bank lines is finished yet.`;
  }
  return `${done} of ${of} bank lines ${done === 1 ? "is" : "are"} finished.`;
}

/** What a picked receipt marks, in words. */
function marksOf(names: ItemView["names"], nameOnPage: ReadonlyMap<string, string>): string {
  const lines = names?.lines.flatMap((n) => nameOnPage.get(n.key) ?? []) ?? [];
  if (lines.length === 0) return "No bank line on this page is marked.";
  const one = lines.length === 1;
  const isTo =
    names!.as === "copy"
      ? `This may be a copy of ${one ? "its receipt" : "the receipt on one of them"}`
      : `This receipt may be for ${one ? "it" : "one of them"}`;
  return `${one ? "1 bank line is" : `${lines.length} bank lines are`} marked. ${isTo}: ${lines.join("; ")}.`;
}
