// What the admin can do with an opened item, as a pure view model: a reducer the screen feeds with what the server says
// and what the admin clicks, and `itemPanel`, which says what an opened item shows of it. What can be done with an item,
// and why something wasn't, are the server's words. No DOM types here, so the tests run it on Node.
//
// An opened item is asked for by its ID, and what is on screen is what that answer holds: a click sends its `seen` back.
// One click goes at a time in the whole app. Every question and click has a number, so a late answer is passed over.
//
// The app's shell keeps the state (useItemClicks.ts), since a click goes on when the admin leaves the page. Its end stays
// with its item: under it while it is open on the page, and apart, at the top of its month's page, once it has left.

import type {
  ClosedItemView,
  DismissBody,
  ItemDetail,
  ItemRefused,
  ItemSaved,
  ItemView,
  LabelBody,
  MonthsView,
  ReopenBody,
  UndoPreview,
} from "../api";
import {
  clickOf,
  type ClickPage,
  type Clicks,
  clicksApart,
  endedAs,
  isSending,
  makeWay,
  noClicks,
  type OneClick,
  sendingReason,
  withoutEnds,
} from "./clicks";
import { APP_NOT_RUNNING } from "./http";
import { endedWords, FACT_TERMS, type ItemTab, type ItemWords, openWords } from "./item-view";
import { listed, type SetValues } from "./line-form";
import { keepsWords, PROPOSAL, type Proposal, proposalIn, saysOf, setsOf, tabName, pressLabel } from "./proposal-view";
import type { PanelView } from "./run-panel";
import { type ChangeList, LONG_MS, previewLists, reopeningWords, UNDO_WORDS } from "./undo-view";

export const ITEM_WORDS = {
  onLine: "Items on This Bank Line",
  label: "Label",
  noLabel: "No Label",
  labelHint: "A label says who or what the item waits for. The item stays open and still counts.",
  because: "Why does nothing need doing?",
  comesBack: "A dismissed item comes back only if it changes.",
  tryAgain: "Try Again",
  close: "Close",
  cancel: "Cancel",
} as const;

const LOOKING = "Looking at what can be done with it...";
const LOOKING_AT_UNDO = "Looking at what reopening it would put back...";
const READY = "The preview is ready.";
const REOPENING = "Reopening the item...";
const CHANGED = "This item has changed. Here is how it is now.";
const GONE = "This item is no longer open.";
const REOPENS = "It comes back as an open item, with all its choices.";
const RUN_GOING = "A run is going.";
const UNDO_GOING = "The app is still undoing a change.";
const NEEDS_A_REASON = "Say why before you dismiss it.";
const REOPENED_IN_PART = "Reopened, but part of the change wasn't put back.";
const NOT_ALL_BACK = "Part of the change wasn't put back.";
const NO_ANSWER =
  "The app didn't answer, so it isn't known whether this was saved. Look at the item before you try again.";

type StepKind = "dismiss" | "reopen";

/** What a click asks first. `undo`: what reopening puts back, once looked at, for an item that a change closed. */
type Step = { do: "dismiss"; because: string } | { do: "reopen"; undo: { says: string; preview: UndoPreview } | null };

interface OneItem {
  /** The newest question about it, by number. */
  n: number;
  asking: boolean;
  /** As the newest answer had it. */
  detail: ItemDetail | null;
  /** The item as the page's own read had it when it was asked for; "" when it wasn't among the open ones. */
  beside: string;
  /** The same, for the question `detail` answers. */
  answeredBeside: string;
  /** Why it couldn't be read. */
  failure: string | null;
  /** With `failure`: the problem to report. */
  problemId?: string;
  step: Step | null;
}

type ClickEnd =
  | { is: "done"; missed: string[] }
  /** `message` is the server's, unless it never answered. `byRun`: a run was in the way. */
  | { is: "failed"; message: string; byRun: boolean; problemId?: string }
  | { is: "gone"; message: string }
  | { is: "changed" };

/** `look` asks what a reopening would undo, and `open` is an item opened that turned out gone or changed. */
type ClickKind = "label" | StepKind | "look" | "open";

interface Click extends OneClick<ClickEnd> {
  /** It has been on its way for as long as `itemTakesLong` says. */
  isLong?: true;
  do: ClickKind;
  label: string;
}

export interface ItemsState extends Clicks<Click> {
  items: Readonly<Record<string, OneItem>>;
  /** The last move of the focus, by number: to the step that opened, or back to the button that opened it. */
  focus: { n: number; id: string; at: "step" | StepKind } | null;
}

export const noItems: ItemsState = { ...noClicks, items: {}, focus: null };

/** What an answer to a click says. */
export interface ClickAnswer {
  end: ClickEnd;
  /** The item as it is now. */
  detail?: ItemDetail;
  /** What reopening it puts back. */
  undo?: UndoPreview;
}

export type ItemsAction =
  | { type: "asked"; id: string; n: number; beside: string }
  | { type: "read-shown"; id: string; n: number; detail: ItemDetail }
  | { type: "read-failed"; id: string; n: number; message: string; problemId?: string }
  /** It is gone, and `found-over` says so. */
  | { type: "read-gone"; id: string; n: number }
  /** An item the page has among the open ones is over, or gone when `gone` says so. */
  | { type: "found-over"; click: Pick<Click, "n" | "id" | "what" | "month">; gone: string | null }
  | { type: "step-opened"; id: string; do: StepKind }
  | { type: "typed"; id: string; because: string }
  | { type: "step-cancelled"; id: string }
  | { type: "sent"; click: Omit<Click, "end" | "elsewhere"> }
  | { type: "takes-long"; n: number }
  | { type: "answered"; n: number; answer: ClickAnswer }
  /** The item was closed on the page, or its end was, with Close. */
  | { type: "put-away"; id: string }
  | { type: "page-shown"; page: ClickPage | null }
  /** The months were read again. `free`: nothing holds the buttons back by now. */
  | { type: "months-read"; free: boolean; view: MonthsView | null };

export function itemsReducer(state: ItemsState, action: ItemsAction): ItemsState {
  const { items, click } = state;
  const put = (id: string, one: OneItem): ItemsState => ({ ...state, items: { ...items, [id]: one } });
  switch (action.type) {
    case "asked": {
      const { id, n, beside } = action;
      const before = items[id] ?? { detail: null, answeredBeside: "", step: null };
      return put(id, { ...before, n, asking: true, beside, failure: null });
    }
    case "read-shown":
    case "read-failed":
    case "read-gone": {
      const one = items[action.id];
      if (one?.n !== action.n) return state;
      if (action.type === "read-shown") return put(action.id, withDetail(one, action.detail));
      if (action.type === "read-gone") return put(action.id, goneFrom(one));
      return put(action.id, { ...one, asking: false, failure: action.message, problemId: action.problemId });
    }
    case "found-over": {
      const { gone } = action;
      return foundOver(state, action.click, gone === null ? { is: "changed" } : { is: "gone", message: gone });
    }
    case "step-opened": {
      const one = items[action.id];
      if (one === undefined) return state;
      const step: Step = action.do === "dismiss" ? { do: "dismiss", because: "" } : { do: "reopen", undo: null };
      const opened = moved(put(action.id, { ...one, step }), action.id, "step");
      // What was said of the click before is over once the next one begins.
      return isSending(state) ? opened : { ...opened, ...makeWay(state, action.id, wentWrong) };
    }
    case "typed": {
      const one = items[action.id];
      if (one?.step?.do !== "dismiss") return state;
      return put(action.id, { ...one, step: { do: "dismiss", because: action.because } });
    }
    case "step-cancelled": {
      const { id } = action;
      const one = items[id];
      if (!one?.step || (isSending(state) && click?.id === id)) return state;
      const cancelled = moved(put(id, { ...one, step: null }), id, one.step.do);
      return { ...cancelled, ...withoutEnds(state, (c) => c.id === id) };
    }
    case "sent": {
      if (isSending(state)) return state;
      const sent = { ...action.click, end: null, elsewhere: false };
      return { ...state, ...makeWay(state, sent.id, wentWrong), click: sent };
    }
    case "answered":
      return click === null || click.n !== action.n ? state : answered(state, click, action.answer);
    case "takes-long":
      return click?.n === action.n ? { ...state, click: { ...click, isLong: true } } : state;
    case "put-away":
      return { ...state, ...withoutEnds(state, (c) => c.id === action.id) };
    case "page-shown":
      return { ...state, page: action.page };
    case "months-read": {
      const { free, view } = action;
      const read = free ? { ...state, ...withoutEnds(state, (c) => c.end?.is === "failed" && c.end.byRun) } : state;
      return reasonsLost(read, view).reduce(withoutReason, read);
    }
  }
}

/** An item that a read found over or changed, said as a click's end is, unless its own click is on its way. */
function foundOver(state: ItemsState, item: Pick<Click, "n" | "id" | "what" | "month">, end: ClickEnd): ItemsState {
  const opened: Click = { ...item, do: "open", label: "", end: null, elsewhere: false };
  const found = endedAs(state, opened, end);
  if (!isSending(state)) return { ...state, ...makeWay(state, found.id, wentWrong), click: found };
  return state.click!.id === found.id ? state : { ...state, kept: { ...state.kept, [found.id]: found } };
}

/**
 * The items with a typed reason that the months don't have among the open ones any more, such as a proposal that setting
 * the bank line's Category closed. Not while the months couldn't read the stored items: then they may be open still.
 */
function reasonsLost({ items, click }: ItemsState, view: MonthsView | null): string[] {
  if (view === null || view.items.unread) return [];
  return Object.entries(items).flatMap(([id, { step, detail }]) => {
    const isTyped = step?.do === "dismiss" && step.because.trim() !== "";
    const isGoing = click?.id === id && click.end === null;
    return isTyped && detail !== null && !isGoing && onPage(view, id) === null ? [id] : [];
  });
}

/** Its panel is gone with it, so the reason is said where the item is told of, for the admin to use elsewhere. */
function withoutReason(state: ItemsState, id: string): ItemsState {
  const one = state.items[id]!;
  const { what, month } = one.detail!.item;
  const typed = one.step?.do === "dismiss" ? one.step.because.trim() : "";
  const message = `This item is no longer open, so the reason you typed wasn't used: "${typed}"`;
  const told = foundOver(state, { n: one.n, id, what, month: month?.key ?? null }, { is: "gone", message });
  return { ...told, items: { ...told.items, [id]: goneFrom(one) } };
}

function wentWrong({ end }: Click): boolean {
  return end !== null && (end.is !== "done" || end.missed.length > 0);
}

function answered(state: ItemsState, click: Click, { end, detail, undo }: ClickAnswer): ItemsState {
  const one = state.items[click.id];
  const ended = { ...state, click: endedAs(state, click, end) };
  if (one === undefined) return ended;
  const put = (now: OneItem): ItemsState => ({ ...ended, items: { ...state.items, [click.id]: now } });
  if (undo !== undefined && one.step?.do === "reopen") {
    const says = one.step.undo?.says ?? (end.is === "failed" ? end.message : "");
    const looked: ClickEnd = click.do === "look" ? { is: "done", missed: [] } : end;
    return {
      ...put({ ...one, step: { do: "reopen", undo: { says, preview: undo } } }),
      click: endedAs(state, click, looked),
    };
  }
  // It says how the item is now, so the answer to a question from before it, which may still come, counts no more.
  const newest = { ...one, n: click.n };
  if (detail !== undefined) return put(withDetail(newest, detail));
  if (end.is === "gone") return put(goneFrom(newest));
  return end.is === "done" ? put({ ...one, step: null }) : ended;
}

/** A step that the item as it is now doesn't offer goes; a reason that was typed stays for one that it does. */
function withDetail(one: OneItem, detail: ItemDetail): OneItem {
  const { step } = one;
  const offered = step !== null && detail.offers[step.do];
  const undoes = step?.do === "reopen" && step.undo !== null;
  const stays = offered && (!undoes || detail.item.state === "closed");
  return { ...one, asking: false, detail, answeredBeside: one.beside, failure: null, step: stays ? step : null };
}

function goneFrom(one: OneItem): OneItem {
  return { ...one, asking: false, detail: null, failure: null, step: null };
}

function moved(state: ItemsState, id: string, at: NonNullable<ItemsState["focus"]>["at"]): ItemsState {
  return { ...state, focus: { n: (state.focus?.n ?? 0) + 1, id, at } };
}

/**
 * Why nothing can be done with any item now, from what the shell knows of the lock and of Settings; null when something
 * can. `undoing`: an undo on the Runs page is on its way. `banner`: what every page says of a run at its top, so the
 * buttons don't say all of it again.
 */
export function heldReason(
  { disabled, reason }: PanelView["start"],
  undoing: boolean,
  banner: string | null,
): string | null {
  if (disabled) return reason === null || reason === banner ? RUN_GOING : reason;
  return undoing ? UNDO_GOING : null;
}

/**
 * Stands for an item as a read has it. `first`: the page has it first on its bank line. The page has the others by name
 * alone, so it can't say what one holds, nor that its sentence comes first.
 */
function stampOf(item: ItemView | ClosedItemView, first: boolean): string {
  return JSON.stringify(first || !isOpen(item) ? item : { ...item, says: [...item.says].sort(), holds: null });
}

/** A bank line's item with another of the line's items first, as the server gives it when that one is asked for. */
function ledBy(item: ItemView, id: string): ItemView | null {
  if (item.id === id) return item;
  const found = item.also.find((other) => other.id === id);
  if (found === undefined || item.kind === null) return null;
  const { kind, kindName } = found;
  const first = { id: item.id, kind: item.kind, kindName: item.kindName };
  return { ...item, id, kind, kindName, also: [first, ...item.also.filter((other) => other !== found)], holds: null };
}

/** The open item with this ID in the page's own read. */
export interface OnPage {
  stamp: string;
  first: boolean;
  what: string;
  month: string | null;
  label: string;
  /** What a vendor rule's proposal says, which the page has only of the first item of a bank line. */
  proposal: Proposal | null;
}

export function onPage(view: MonthsView | null, id: string): OnPage | null {
  for (const item of view?.items.open ?? []) {
    const led = ledBy(item, id);
    if (led === null) continue;
    const { what, month, label } = item;
    const proposal = proposalIn(led);
    return { stamp: stampOf(led, led === item), first: led === item, what, month: month?.key ?? null, label, proposal };
  }
  return null;
}

/**
 * The proposals on an item's bank line that weren't asked for yet, by ID, when there are two or more: the page has all but
 * the first by name alone, so what tells them apart has to be asked for.
 */
export function proposalsBeside({ items }: ItemsState, view: MonthsView | null, id: string): string[] {
  const line = view?.items.open.find((item) => ledBy(item, id) !== null);
  const proposals = [line, ...(line?.also ?? [])].flatMap((i) => (i?.kind === PROPOSAL && i.id !== null ? [i.id] : []));
  return proposals.length < 2 ? [] : proposals.filter((other) => other !== id && items[other] === undefined);
}

/** A bank line's items to choose from, a proposal by its cell and the rule's value once that is known. */
export function tabsNamed(state: ItemsState, view: MonthsView | null, tabs: readonly ItemTab[]): ItemTab[] {
  const names = tabs.map((tab) => {
    const proposal = proposalAt(state, tab.id, onPage(view, tab.id));
    return proposal === null ? tab.name : tabName(proposal);
  });
  // Two that say the same keep their numbers.
  return tabs.map((tab, i) =>
    names.filter((name) => name === names[i]).length > 1 ? tab : { ...tab, name: names[i]! },
  );
}

function proposalAt({ items }: ItemsState, id: string, page: OnPage | null): Proposal | null {
  const detail = items[id]?.detail;
  return detail ? proposalIn(detail.item) : (page?.proposal ?? null);
}

/** Whether the answer about an item has it another way than the page: then the page is read again. */
export function differs({ item }: ItemDetail, page: OnPage | null): boolean {
  return isOpen(item) ? page === null || stampOf(item, page.first) !== page.stamp : page !== null;
}

/**
 * The months with each item as it was read last. An item asked for after the months were read is the newer of the two,
 * and what the page shows has to be what a click sends back.
 */
export function asRead(view: MonthsView, { items }: ItemsState): MonthsView {
  const open = view.items.open.map((item) => {
    const newer = [item.id, ...item.also.map((other) => other.id)].flatMap((id) => {
      const [one, page] = id === null ? [] : [items[id], onPage(view, id)];
      if (!one?.detail || !page || one.answeredBeside !== page.stamp || !differs(one.detail, page)) return [];
      const read = isOpen(one.detail.item) ? ledBy(one.detail.item, item.id!) : null;
      if (read === null) return [];
      return [{ n: one.n, read: id === item.id ? read : { ...read, holds: item.holds } }];
    });
    return newer.sort((a, b) => b.n - a.n)[0]?.read ?? item;
  });
  return { ...view, items: { ...view.items, open } };
}

export function isOpen(item: ItemView | ClosedItemView): item is ItemView {
  return item.state === "waiting" || item.state === "needs-you";
}

/** Where an opened item is drawn: among the open ones, in the list of closed ones, or by itself. */
export type ItemPlace =
  | { on: "open" | "closed"; id: string; words: ItemWords }
  /** `what`: its name. */
  | { on: "apart"; id: string; what: string };

export interface ItemPanelView {
  words: ItemWords;
  /** While it is first asked for. */
  reading: string | null;
  /** Why it couldn't be read, with Try Again. */
  problem: string | null;
  /** With it: the problem to report. Not while that of a click is there: it says what the admin was doing. */
  problemReport?: string;
  /** Why part of it may be missing. */
  missing: string | null;
  /** What went wrong with a click, or that the item has changed. */
  alert: string | null;
  /** With it: the problem to report, when the click failed. */
  alertReport?: string;
  /** What a click did. */
  result: string | null;
  /** What a reopening asked for and Google didn't show afterwards. */
  missed: ChangeList[];
  /** The labels to choose from, and the one to take it off; null when it can't have one now. */
  labels: { label: string; value: string; on: boolean }[] | null;
  /** The buttons that open a step. */
  opens: { do: StepKind; label: string }[];
  /** Sets what a vendor rule proposes through the bank line's own save, which closes the item. `line` is that line's key. */
  use: { label: string; line: string; set: SetValues } | null;
  step: StepView | null;
  /** A click does nothing for now. The buttons keep the focus, so they aren't disabled as such. */
  inert: boolean;
  /** Why, in the buttons' place. */
  unavailable: string | null;
  progress: string | null;
  /** Whether Close is there: for an item by itself, once its click has ended and while no step is open. */
  closes: boolean;
  /** The page's own read has it another way than the answer on screen, so it is asked for again. */
  askAgain: boolean;
  /** Counts the ends of clicks on it: the focus goes to a new one when the button that had it is gone. */
  ended: number | null;
  focus: { n: number; at: "step" | StepKind } | null;
}

export type StepView = {
  title: string;
  /** Null when there is nothing to confirm yet. `needs` says what is still missing before it can be. */
  confirm: { label: string; needs: string | null } | null;
  // `keeps`: what the bank line then still has, for a vendor rule's proposal.
} & (
  { do: "dismiss"; because: string; keeps: string | null } | { do: "reopen"; says: string | null; lists: ChangeList[] }
);

/** What stands around an item now. */
export interface ItemNow {
  /** Why nothing can be done with any item. */
  held: string | null;
  /** The item as the page's own read has it. */
  page: OnPage | null;
}

export function itemPanel(state: ItemsState, place: ItemPlace, { held, page }: ItemNow): ItemPanelView {
  const one = state.items[place.id];
  const detail = one?.detail ?? null;
  const own = clickOf(state, place.id);
  const going = own !== null && own.end === null;
  const sending = isSending(state);
  // While its own click is on its way, that is what the item says. `held` may be about that same click.
  const reason = going ? null : (sendingReason(state) ?? held);
  const step = one?.step ?? null;
  const proposal = proposalAt(state, place.id, page);
  // The bank line's form, whose save it is, is beside an item on its line alone.
  const use = step === null && place.on === "open" ? pressOf(proposal, detail) : null;
  const offers = detail === null ? [] : namesOffered(detail, reason, use?.label ?? null);
  const offered = detail?.offers;
  const { alert, result, alertReport } = endWords(own, detail);
  const words = wordsAt(place, detail);
  return {
    words: { ...words, says: saysOf(words.says, proposal) },
    reading: one?.asking && detail === null ? LOOKING : null,
    problem: one?.failure ?? null,
    problemReport: one?.failure == null || alertReport !== undefined ? undefined : one.problemId,
    missing: detail?.missing ?? null,
    alert,
    alertReport,
    result,
    missed:
      own?.end?.is === "done" && own.end.missed.length > 0
        ? [{ heading: UNDO_WORDS.missed, lines: own.end.missed.map((what) => ({ what, note: null })) }]
        : [],
    labels: offered?.label ? labelChoices(detail!.labels, labelNow(one!, detail!, page)) : null,
    opens:
      step !== null
        ? []
        : [
            ...(offered?.dismiss ? [{ do: "dismiss" as const, label: "Dismiss..." }] : []),
            ...(offered?.reopen ? [{ do: "reopen" as const, label: "Reopen..." }] : []),
          ],
    use,
    step: step && detail && stepView(step, detail, own),
    inert: reason !== null || sending || one?.asking === true,
    unavailable:
      reason === null || offers.length === 0
        ? null
        : `${listed(offers)} ${offers.length === 1 ? "is" : "are"} unavailable. ${reason}`,
    progress: going ? progressOf(own, step) : null,
    closes: place.on === "apart" && !going && step === null,
    askAgain:
      !sending &&
      one !== undefined &&
      !one.asking &&
      page !== null &&
      detail !== null &&
      one.beside !== page.stamp &&
      differs(detail, page),
    ended: own !== null && !going && !looked(own) ? own.n : null,
    focus: state.focus?.id === place.id ? { n: state.focus.n, at: state.focus.at } : null,
  };
}

/** The label it has: the page's own read says, once that is newer than the answer. */
function labelNow({ answeredBeside }: OneItem, detail: ItemDetail, page: OnPage | null): string {
  const newer = page !== null && answeredBeside !== page.stamp && differs(detail, page);
  return newer ? page.label : detail.item.label;
}

/** Only for an open item on a bank line that can be named. */
function pressOf(proposal: Proposal | null, detail: ItemDetail | null): ItemPanelView["use"] {
  if (proposal === null || detail === null || !isOpen(detail.item)) return null;
  const line = detail.item.line?.key ?? null;
  return line === null ? null : { label: pressLabel(proposal), line, set: setsOf(proposal) };
}

/** While Settings need fixing or can't be read, the server may offer an open item no label: that is said too. */
function namesOffered({ item, offers }: ItemDetail, held: string | null, use: string | null): string[] {
  return [
    ...(offers.label || (held !== null && isOpen(item)) ? ["Label"] : []),
    ...(use === null ? [] : [use]),
    ...(offers.dismiss ? ["Dismiss"] : []),
    ...(offers.reopen ? ["Reopen"] : []),
  ];
}

/**
 * The page says how an item is on its own rows. Where it isn't as the page has it, its own words say all of it. The
 * labels to choose from show the one it has, so the words don't.
 */
function wordsAt(place: ItemPlace, detail: ItemDetail | null): ItemWords {
  const words = ((): ItemWords => {
    const item = detail?.item;
    if (place.on !== "apart" && (item === undefined || isOpen(item) === (place.on === "open"))) return place.words;
    if (item === undefined) return { says: [], facts: [] };
    return isOpen(item) ? openWords(item) : endedWords(item);
  })();
  return detail?.offers.label ? { ...words, facts: words.facts.filter((f) => f.term !== FACT_TERMS.label) } : words;
}

/** A label that Settings no longer have still shows as the one it has. */
function labelChoices(labels: readonly string[], label: string): NonNullable<ItemPanelView["labels"]> {
  const all = label === "" || labels.includes(label) ? labels : [label, ...labels];
  return [
    ...all.map((l) => ({ label: l, value: l, on: l === label })),
    { label: ITEM_WORDS.noLabel, value: "", on: label === "" },
  ];
}

function stepView(step: Step, { item }: ItemDetail, own: Click | null): StepView {
  if (step.do === "dismiss") {
    const { because } = step;
    const confirm = { label: "Dismiss", needs: because.trim() === "" ? NEEDS_A_REASON : null };
    const proposal = proposalIn(item);
    const keeps = proposal && keepsWords(proposal, isOpen(item) ? item.line?.category : undefined);
    return { do: "dismiss", title: "Dismiss This Item", because, keeps, confirm };
  }
  const { undo } = step;
  const reopen = { do: "reopen", title: "Reopen This Item" } as const;
  const confirm = { label: "Reopen", needs: null };
  if (undo !== null) {
    const { says, preview } = undo;
    return { ...reopen, says, lists: previewLists(preview), confirm: preview.confirm === null ? null : confirm };
  }
  if (item.state !== "closed") return { ...reopen, says: REOPENS, lists: [], confirm };
  const failed = own?.do !== "look" || own.end !== null;
  return { ...reopen, says: null, lists: [], confirm: failed ? { label: ITEM_WORDS.tryAgain, needs: null } : null };
}

/** Whether this step reopens the item by undoing the change that closed it. */
const undoes = (step: Step | null): boolean => step?.do === "reopen" && step.undo !== null;

/** A Reopen on its way that undoes a change, by the click's number, and when its words change; null for none. */
export function itemTakesLong({ click, items }: ItemsState): { n: number; afterMs: number } | null {
  if (click?.do !== "reopen" || click.end !== null || !undoes(items[click.id]?.step ?? null)) return null;
  return { n: click.n, afterMs: LONG_MS };
}

function progressOf(click: Click, step: Step | null): string {
  switch (click.do) {
    case "look":
      return LOOKING_AT_UNDO;
    case "dismiss":
      return "Dismissing the item...";
    case "reopen":
      return undoes(step) ? reopeningWords(click.isLong === true) : REOPENING;
    default:
      return click.label === "" ? "Taking the label off..." : "Saving the label...";
  }
}

function looked({ do: kind, end }: Click): boolean {
  return kind === "look" && end?.is === "done";
}

/** `detail`: the item as it was read last. */
function endWords(
  click: Click | null,
  detail: ItemDetail | null,
): Pick<ItemPanelView, "alert" | "alertReport" | "result"> {
  if (click === null || click.end === null || looked(click)) return { alert: null, result: null };
  const { end } = click;
  switch (end.is) {
    case "done":
      if (end.missed.length === 0) return { alert: null, result: doneWords(click) };
      // Whether the item is open again may be part of what didn't go back.
      return { alert: null, result: detail !== null && isOpen(detail.item) ? REOPENED_IN_PART : NOT_ALL_BACK };
    case "changed":
      return { alert: CHANGED, result: null };
    default:
      return { alert: end.message, alertReport: "problemId" in end ? end.problemId : undefined, result: null };
  }
}

function doneWords({ do: kind, label, month }: Click): string {
  switch (kind) {
    case "dismiss":
      return month === null ? "Dismissed." : "Dismissed. It's under Closed Items.";
    case "reopen":
      return "Reopened. It has all its choices again.";
    default:
      return label === "" ? "Saved. It has no label now." : `Saved. Its label is ${label} now.`;
  }
}

/**
 * What is going on, and how it ended, for a screen reader on any page. On the item's own page an alert says what went
 * wrong, so this doesn't.
 */
export function itemsStatus({ items, click }: ItemsState): string | null {
  if (click === null) return null;
  const one = items[click.id];
  if (click.end === null) return progressOf(click, one?.step ?? null);
  if (looked(click)) return READY;
  const { alert, result } = endWords(click, one?.detail ?? null);
  const says = result ?? (click.elsewhere ? alert : null);
  return says === null ? null : `${click.what}: ${says}`;
}

/** The items for a page to draw by themselves at the top. A look has nothing to tell there. */
export function itemsApart({ click, kept }: ItemsState, at: Parameters<typeof clicksApart>[1]) {
  return clicksApart({ click: click !== null && looked(click) ? null : click, kept }, at);
}

/** The item that was just reopened, for the page to open where it is now. `n` tells one reopening from the next. */
export function justReopened({ click }: ItemsState): { n: number; id: string } | null {
  return click?.do === "reopen" && click.end?.is === "done" ? { n: click.n, id: click.id } : null;
}

/** What the admin pressed. `confirm` is the open step's button. */
export type Pressed = { do: "label"; label: string } | { do: "confirm" } | { do: "look" };

/** What a press sends, or null while there is nothing to send. */
export interface ItemSend {
  path: string;
  body: LabelBody | DismissBody | ReopenBody;
  click: Pick<Click, "id" | "do" | "what" | "month" | "label">;
}

export function itemSends(state: ItemsState, id: string, pressed: Pressed, { held, page }: ItemNow): ItemSend | null {
  const one = state.items[id];
  if (held !== null || isSending(state) || !one || one.asking || one.detail === null) return null;
  const { step, detail } = one;
  const { item, seen } = detail;
  const send = (kind: ClickKind, body: ItemSend["body"], label = ""): ItemSend => ({
    path: `/api/items/${encodeURIComponent(id)}/${kind === "look" ? "reopen" : kind}`,
    body,
    click: { id, do: kind, what: item.what, month: item.month?.key ?? null, label },
  });
  if (pressed.do === "label") {
    const { label } = pressed;
    if (!detail.offers.label || label === labelNow(one, detail, page)) return null;
    return send("label", { label, seen }, label);
  }
  if (step?.do === "dismiss") {
    return step.because.trim() === "" ? null : send("dismiss", { because: step.because, seen });
  }
  // Without a digest the server only says what reopening a closed item would undo.
  if (item.state === "closed" && !(step?.do === "reopen" && step.undo !== null)) return send("look", { seen });
  if (step?.do !== "reopen") return null;
  if (step.undo === null) return send("reopen", { seen });
  const { confirm, digest } = step.undo.preview;
  return confirm === null ? null : send("reopen", { seen, digest });
}

/** What the server's answer to a click means. */
export function answerOf(status: number, body: ItemSaved | ItemRefused): ClickAnswer {
  if (!("error" in body)) return { end: { is: "done", missed: body.missed ?? [] } };
  const { error: message, item, undo, runGoing, problemId } = body;
  if (undo !== undefined) return { end: { is: "failed", message, byRun: false }, undo };
  if (status === 404) return { end: { is: "gone", message } };
  if (item === null) return { end: { is: "gone", message: GONE } };
  if (item !== undefined) return { end: { is: "changed" }, detail: item };
  return { end: { is: "failed", message, byRun: runGoing === true, problemId } };
}

/** The app didn't answer. A look writes nothing, but any other click may have been carried out all the same. */
export function unanswered(kind: ClickKind): ClickAnswer {
  return { end: { is: "failed", message: kind === "look" ? APP_NOT_RUNNING : NO_ANSWER, byRun: false } };
}

/**
 * What to read again after an answer. `item`: the answer didn't bring it, and it may be another by now. `status` is null
 * when no answer came.
 */
export function readsAfter(
  { end, detail, undo }: ClickAnswer,
  status: number | null,
): { item: boolean; months: boolean; lock: boolean } {
  if (undo !== undefined) return { item: false, months: false, lock: false };
  const failed = end.is === "failed";
  const unsure = failed && (status === null || status >= 500);
  return {
    item: end.is === "done" || (failed && status !== 422 && detail === undefined),
    // A run that was in the way has changed them, or will: then its refusal is over too.
    months: !failed || unsure || end.byRun,
    lock: failed,
  };
}
