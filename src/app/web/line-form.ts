// A bank line's Category and Tag on a month's page, as a pure view model: a reducer the screen feeds with what the server
// says and what the admin picks, `lineForm`, which says what the form of an opened line shows, and `lineSends`, which
// says what Save sends. Why a value can't be set, and what the vendor rules give, are the server's. No DOM types here, so
// the tests run it on Node.
//
// What the form shows is the line's own answer, never the months' read, so that its `seen` stands for what is on screen.
// Of what the admin picked only the difference is kept, by line: a newer answer shows under it, and another line's form
// leaves it alone. What becomes of a save is kept as an item's click is (clicks.ts), and the shell keeps it all
// (useLineForm.ts), since a save goes on when the admin leaves the page.

import type { LineBody, LineDetail, LineRefused, LineSaved, MonthBankLine, MonthsView } from "../api";
import {
  type ChoiceFieldView,
  choiceFieldView,
  decided,
  type Field,
  type FieldAction,
  fieldAtRest,
  type FieldOption,
  fieldReducer,
  type FieldState,
  fieldView,
} from "./choice-field";
import {
  leftByUndo,
  type UndoAnswer,
  undoAsksWords,
  type UndoClick,
  undoProgress,
  type UndoSend,
  undoSend,
  undoStep,
  type UndoStepNow,
  undoStepNow,
} from "./click-undo";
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
import { lineName } from "./month-view";
import type { ChangeList } from "./undo-view";

export const LINE_WORDS = {
  form: "Category and Tag",
  category: "Category",
  tag: "Tag",
  cancel: "Cancel",
  tryAgain: "Try Again",
  show: "Show Line",
  close: "Close",
  undo: "Undo...",
} as const;

const READING = "Reading its Category...";
const SAVING = "Saving...";
const NO_CATEGORY = "No Category";
const CHANGED = "This bank line changed since you opened it. Here is how it is now.";
const NO_ANSWER =
  "The app didn't answer, so it isn't known whether this was saved. Look at the line before you try again.";
const NOTHING_YET = "Nothing to save yet.";
const NOTHING_LEFT = "Nothing left to save.";
const UNDO_FIRST = "Finish or cancel the undo of this bank line first.";
/** A save that changes no cell closes no item. */
const HAS_IT = "This bank line has that already. Dismiss the item to close it.";
const PICKED = "Save or cancel what you picked for this bank line first.";
const FROM_THE_LIST = "Choose a Category from the list, or empty the field.";

/** What a save sets: the columns that change. */
export type SetValues = Pick<LineBody, "category" | "tags">;

/** `change` is the one to undo; null when nothing was changed. */
type SaveEnd =
  | { is: "done"; change: string | null }
  /** The cells are in, and something that goes with them isn't. */
  | { is: "missed"; message: string; change: string | null; problemId?: string }
  /**
   * `message` is the server's, unless it never answered. `why`: a run was in the way; the line changed and couldn't be
   * read again; part of it may be saved; or it can't be done, as asked.
   */
  | { is: "failed"; message: string; why: "run" | "changed" | "unsure" | "refused"; problemId?: string }
  | { is: "gone"; message: string }
  | { is: "changed" };

/** A save, and what came of it. */
interface Save extends OneClick<SaveEnd> {
  do: "save";
  set: SetValues;
  /** It sent again what an earlier one may have left unfinished. */
  again: boolean;
}

/** A save, or the undo of one, which takes its place. */
type LineClick = Save | UndoClick<Save>;

/** What the admin picked and hasn't saved. */
interface Draft {
  /** Null while the line's own stands. */
  category: string | null;
  field: FieldState;
  /** The tags put on and taken off. */
  tags: Readonly<Record<string, boolean>>;
}

const noDraft: Draft = { category: null, field: fieldAtRest, tags: {} };

interface OneLine {
  /** The newest question about it, by number. */
  n: number;
  asking: boolean;
  /** As the newest answer had it. */
  detail: LineDetail | null;
  /** Its Category as the months' read had it when it was asked for. */
  beside: string;
  /** The same, for the question `detail` answers. */
  answeredBeside: string;
  /** `detail` came after the months were read last. */
  isNewer: boolean;
  /** Why it couldn't be read. */
  failure: string | null;
  /** With `failure`: the problem to report. */
  problemId?: string;
  draft: Draft;
  /** A save or an undo changed the line since `detail`. The draft is saved, and goes once the line is read again. */
  isStale: boolean;
}

/** Where the focus can be moved: Save, the open undo, or the button that opened it. */
type FocusAt = "save" | "step" | "undo";

export interface LinesState extends Clicks<LineClick> {
  lines: Readonly<Record<string, OneLine>>;
  /** The last move of the focus, by number. */
  focus: { n: number; key: string; at: FocusAt } | null;
}

export const noLines: LinesState = { ...noClicks, lines: {}, focus: null };

/** What an answer to a save says. */
export interface SaveAnswer {
  end: SaveEnd;
  /** The line as it is now. */
  detail?: LineDetail;
}

export type LinesAction =
  | { type: "asked"; key: string; n: number; beside: string }
  | { type: "read-shown"; key: string; n: number; detail: LineDetail }
  | { type: "read-failed"; key: string; n: number; message: string; problemId?: string }
  | { type: "field"; key: string; act: FieldAction }
  | { type: "tag"; key: string; tag: string }
  /** What the vendor rules give was taken. */
  | { type: "rules-used"; key: string }
  | { type: "cancelled"; key: string }
  /** `beside`: from a button beside the form, which may go with what it does: the focus goes to Save. */
  | { type: "sent"; save: Omit<Save, "end" | "elsewhere">; beside?: true }
  | { type: "answered"; n: number; answer: SaveAnswer }
  /** `confirms`: the preview on screen was confirmed. Else it is only asked for. */
  | { type: "undo-sent"; key: string; n: number; confirms: boolean }
  | { type: "undo-answered"; n: number; answer: UndoAnswer }
  | { type: "undo-cancelled"; key: string }
  /** The line was closed on the page. */
  | { type: "line-closed"; key: string }
  /** What became of its save was closed, with Close. */
  | { type: "put-away"; key: string }
  | { type: "page-shown"; page: ClickPage | null }
  /** The months were read again. `free`: nothing holds Save back by now. */
  | { type: "months-read"; free: boolean; view: LinesOnPages | null };

export function linesReducer(state: LinesState, action: LinesAction): LinesState {
  const { lines, click } = state;
  const put = (key: string, one: OneLine): LinesState => ({ ...state, lines: { ...lines, [key]: one } });
  switch (action.type) {
    case "asked": {
      const { key, n, beside } = action;
      const before = lines[key] ?? {
        ...{ detail: null, answeredBeside: "", isNewer: false },
        ...{ draft: noDraft, isStale: false },
      };
      return put(key, { ...before, n, asking: true, beside, failure: null });
    }
    case "read-shown": {
      const { key, n, detail } = action;
      const one = lines[key];
      if (one?.n !== n) return state;
      return settled(put(key, withDetail(one, detail)), key, detail);
    }
    case "read-failed": {
      const one = lines[action.key];
      if (one?.n !== action.n) return state;
      return put(action.key, { ...one, asking: false, failure: action.message, problemId: action.problemId });
    }
    case "field":
    case "tag":
    case "rules-used":
    case "cancelled": {
      const { key } = action;
      const one = lines[key];
      if (!one?.detail?.choices || isLocked(state, key)) return state;
      const draft = drafted(one, one.detail.choices, action);
      const next = put(key, { ...one, draft });
      // What was said of the save before is over once something else is picked, and no sooner.
      const isPick = JSON.stringify(changesOf({ ...one, draft })) !== JSON.stringify(changesOf(one));
      const over = isPick ? withoutEnds(state, (c) => c.id === key && isOverOnPick(c)) : {};
      const now = { ...next, ...over };
      return action.type === "rules-used" ? moved(now, key, "save") : now;
    }
    case "sent": {
      if (isSending(state)) return state;
      const save = { ...action.save, end: null, elsewhere: false };
      const sent = { ...state, ...makeWay(state, save.id, wentWrong), click: save };
      return action.beside ? moved(sent, save.id, "save") : sent;
    }
    case "answered":
      return click?.do !== "save" || click.n !== action.n ? state : answered(state, click, action.answer);
    case "undo-sent": {
      const { key, n, confirms } = action;
      const own = clickOf(state, key);
      const change = own?.do === "undo" ? own.change : changeOf(own);
      if (isSending(state) || own === null || change === null) return state;
      const [of, preview] = own.do === "undo" ? [own.of, confirms ? own.preview : null] : [own, null];
      const { id, what, month } = own;
      const undo: LineClick = {
        ...{ id, what, month, n, do: "undo" },
        of,
        change,
        preview,
        end: null,
        elsewhere: false,
      };
      const sent = { ...state, ...makeWay(state, key, wentWrong), click: undo };
      return own.do === "undo" ? sent : moved(sent, key, "step");
    }
    case "undo-answered": {
      if (click?.do !== "undo" || click.n !== action.n) return state;
      const { end, preview = click.preview } = action.answer;
      const ended = { ...state, click: { ...endedAs(state, click, end), preview } };
      const one = lines[click.id];
      if (end.is !== "undone" || one === undefined) return ended;
      return { ...ended, lines: { ...lines, [click.id]: { ...one, isStale: true } } };
    }
    case "undo-cancelled": {
      const { key } = action;
      const own = clickOf(state, key);
      if (own?.do !== "undo" || own.end === null || own.end.is === "undone") return state;
      const back = state.click?.id === key ? { click: own.of } : { kept: { ...state.kept, [key]: own.of } };
      return moved(settled({ ...state, ...back }, key, lines[key]?.detail ?? null), key, "undo");
    }
    case "line-closed":
      return { ...state, ...withoutEnds(state, (c) => c.id === action.key && !isUnfinished(c)) };
    case "put-away":
      return { ...state, ...withoutEnds(state, (c) => c.id === action.key) };
    case "page-shown":
      return { ...state, page: action.page };
    case "months-read": {
      const { free, view } = action;
      const older = Object.entries(lines).map(([key, one]) => [key, { ...one, isNewer: false }] as const);
      const isOver = (c: LineClick): boolean => {
        const category = lineOnPage(view, c.id)?.category;
        if (saysDone(c)) return category !== undefined && !holds({ category }, c.set);
        // With something picked, the words say why it isn't saved.
        const nothingPicked = lines[c.id] === undefined || changesOf(lines[c.id]!) === null;
        return (
          free && c.end?.is === "failed" && "why" in c.end && c.end.why === "run" && nothingPicked && !isUnfinished(c)
        );
      };
      return { ...state, ...withoutEnds(state, isOver), lines: Object.fromEntries(older) };
    }
  }
}

function moved(state: LinesState, key: string, at: FocusAt): LinesState {
  return { ...state, focus: { n: (state.focus?.n ?? 0) + 1, key, at } };
}

function saysDone(click: LineClick): click is Save & { end: { is: "done" } } {
  return click.do === "save" && click.end?.is === "done";
}

function wentWrong(click: LineClick): boolean {
  const { end } = click;
  if (click.do === "save") return end !== null && !saysDone(click);
  return end?.is === "failed" || (end?.is === "undone" && leftByUndo(end.done).length > 0);
}

/** Part of it may be missing, so it is worth sending again: that isn't lost when the line is closed. */
function isUnfinished({ end, ...click }: LineClick): boolean {
  if (click.do === "undo") return end?.is === "failed" && "unsure" in end && end.unsure;
  return end?.is === "missed" || (end?.is === "failed" && "why" in end && (end.why === "unsure" || click.again));
}

/** What it says is about something that isn't on screen any more. */
function isOverOnPick(click: LineClick): boolean {
  return saysDone(click) || click.end?.is === "undone" || (click.end?.is === "failed" && !isUnfinished(click));
}

/** The Change that an undo of this save takes back. */
function changeOf(click: LineClick | null): string | null {
  if (click?.do !== "save") return null;
  return click.end?.is === "done" || click.end?.is === "missed" ? click.end.change : null;
}

/** Whether a line has what a save set. Tags that can't be read count as they were set. */
function holds(line: { category: string; tags?: readonly string[] }, { category, tags }: SetValues): boolean {
  const sameTags = !tags || !line.tags || sameNames(tags, line.tags);
  return (category === undefined || alike(category, line.category)) && sameTags;
}

function sameNames(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((name) => b.includes(name));
}

/** What a newer answer makes of what the line's save said: "Saved" goes once the line has something else again. */
function settled(state: LinesState, key: string, detail: LineDetail | null): LinesState {
  const own = clickOf(state, key);
  if (own?.do !== "save" || detail === null) return state;
  if (own.end?.is === "failed" && own.end.why === "changed") {
    const click: Save = { ...own, end: { is: "changed" } };
    return state.click?.id === key ? { ...state, click } : { ...state, kept: { ...state.kept, [key]: click } };
  }
  const line = { category: detail.line.category, tags: detail.choices?.tag?.holds };
  return saysDone(own) && !holds(line, own.set) ? { ...state, ...withoutEnds(state, (c) => c.id === key) } : state;
}

/**
 * While its own save or undo is on its way or its undo is open, and until the line is read again after that, nothing in
 * the form changes.
 */
function isLocked(state: LinesState, key: string): boolean {
  const own = clickOf(state, key);
  const isUndoing = own?.do === "undo" && own.end?.is !== "undone";
  return isUndoing || (own !== null && own.end === null) || state.lines[key]?.isStale === true;
}

function answered(state: LinesState, click: Save, { end, detail }: SaveAnswer): LinesState {
  const ended = { ...state, click: endedAs(state, click, end) };
  const one = state.lines[click.id];
  if (one === undefined) return ended;
  const put = (now: OneLine): LinesState => ({ ...ended, lines: { ...state.lines, [click.id]: now } });
  // It says how the line is now, so the answer to a question from before it, which may still come, counts no more.
  const newest = { ...one, n: click.n };
  if (detail !== undefined) return put(withDetail(newest, detail));
  if (end.is === "gone") return put({ ...newest, asking: false, detail: null, failure: end.message });
  return end.is === "done" || end.is === "missed" ? put({ ...one, isStale: true }) : ended;
}

/** What was picked stays where it can still be set. */
function withDetail(one: OneLine, detail: LineDetail): OneLine {
  const answer = { asking: false, detail, answeredBeside: one.beside, isNewer: true, failure: null, isStale: false };
  const read = { ...one, ...answer };
  if (one.isStale) return { ...read, draft: noDraft };
  const { choices } = detail;
  if (choices === null) return read;
  const { category, tags, field } = one.draft;
  const canBe = category !== null && optionsOf(choices).some((o) => o.value === category);
  return { ...read, draft: { field, ...kept(choices, { category: canBe ? category : null, tags }) } };
}

type Choices = NonNullable<LineDetail["choices"]>;

/** Only what differs from the line's own. */
function kept({ category: { holds }, tag }: Choices, draft: Pick<Draft, "category" | "tags">) {
  const differs = ([name, on]: [string, boolean]): boolean =>
    tag !== null && tag.choices.includes(name) && tag.holds.includes(name) !== on;
  return {
    category: draft.category === holds ? null : draft.category,
    tags: Object.fromEntries(Object.entries(draft.tags).filter(differs)),
  };
}

type FormAction = Extract<LinesAction, { type: "field" | "tag" | "rules-used" | "cancelled" }>;

function drafted(one: OneLine, choices: Choices, action: FormAction): Draft {
  const { draft } = one;
  switch (action.type) {
    case "field": {
      const { value, typed, list } = fieldReducer(fieldOf(draft, choices), optionsOf(choices), action.act);
      return { field: { typed, list }, ...kept(choices, { category: value, tags: draft.tags }) };
    }
    case "tag": {
      const on = !tagsOn(draft, choices).includes(action.tag);
      const tags = { ...draft.tags, [action.tag]: on };
      return { ...draft, ...kept(choices, { category: draft.category, tags }) };
    }
    case "rules-used": {
      const gives = rulesOffer(one.detail!);
      if (gives === null) return draft;
      const tags = { ...draft.tags, ...Object.fromEntries(gives.tags.map((t) => [t, true])) };
      const field = gives.category === null ? draft.field : fieldAtRest;
      return { field, ...kept(choices, { category: gives.category ?? draft.category, tags }) };
    }
    case "cancelled":
      return noDraft;
  }
}

/** The Categories, then none: there is something to clear only when the line has one. */
function optionsOf({ category: { holds, choices } }: Choices): FieldOption[] {
  const all = choices.map((value) => ({ value, label: value }));
  return holds === "" ? all : [...all, { value: "", label: NO_CATEGORY }];
}

function fieldOf({ category, field }: Draft, choices: Choices): Field {
  return { value: category ?? choices.category.holds, ...field };
}

function tagsOn({ tags }: Draft, { tag }: Choices): string[] {
  return (tag?.choices ?? []).filter((t) => tags[t] ?? tag!.holds.includes(t));
}

/** What the form differs in from the line, null when in nothing; `undecided` while the typed text is no Category. */
function changesOf({ detail, draft }: Pick<OneLine, "detail" | "draft">): SetValues | "undecided" | null {
  const choices = detail?.choices;
  if (!choices) return null;
  const category = decided(fieldOf(draft, choices), optionsOf(choices));
  if (category === null) return "undecided";
  const set: SetValues = {
    ...(category === choices.category.holds ? {} : { category }),
    ...(Object.keys(draft.tags).length === 0 ? {} : { tags: tagsOn(draft, choices) }),
  };
  return Object.keys(set).length === 0 ? null : set;
}

/**
 * What a save that may not have finished set, for the same values to be sent again, though the line may hold them by now.
 * Only what the form still shows: nothing is sent that isn't on screen.
 */
function toFinish(own: LineClick | null, { draft }: OneLine, choices: Choices): SetValues {
  if (own?.do !== "save" || !isUnfinished(own)) return {};
  const { category, tags } = own.set;
  return {
    ...(category !== undefined && category === decided(fieldOf(draft, choices), optionsOf(choices))
      ? { category }
      : {}),
    ...(tags !== undefined && sameNames(tags, tagsOn(draft, choices)) ? { tags } : {}),
  };
}

const alike = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase();

/** What the vendor rules give that the line hasn't, and that can be picked, as the lists spell it; null for nothing. */
function rulesOffer({ choices, rules }: LineDetail): { category: string | null; tags: string[] } | null {
  if (choices === null || rules === null) return null;
  const { holds, choices: names } = choices.category;
  const category = alike(rules.category, holds) ? null : (names.find((c) => alike(c, rules.category)) ?? null);
  const { tag } = choices;
  const tags = (tag?.choices ?? []).filter((t) => !tag!.holds.includes(t) && rules.tags.some((r) => alike(r, t)));
  return category === null && tags.length === 0 ? null : { category, tags };
}

/** The bank line in the page's own read. */
export interface LineOnPage {
  what: string;
  month: string;
  category: string;
}

/** The months whose lines a page shows: the open years', and a finished year's month that is open for changes. */
export interface LinesOnPages {
  months: readonly { key: string; lines: readonly MonthBankLine[] }[];
}

export function lineOnPage(view: LinesOnPages | null, key: string): LineOnPage | null {
  for (const month of view?.months ?? []) {
    const line = month.lines.find((l) => l.key === key);
    if (line) return { what: lineName(line), month: month.key, category: line.category };
  }
  return null;
}

/**
 * The months with each line's Category as it was read last: one read after the months were is the newer of the two, until
 * they are read again. Its place on the page waits for the months.
 */
export function linesAsRead(view: MonthsView, { lines }: LinesState): MonthsView {
  const newer = new Map<string, string>();
  for (const [key, { detail, answeredBeside, isNewer }] of Object.entries(lines)) {
    const page = detail && isNewer ? lineOnPage(view, key) : null;
    if (page && page.category === answeredBeside && detail!.line.category !== page.category)
      newer.set(key, detail!.line.category);
  }
  if (newer.size === 0) return view;
  const read = <L extends { key: string | null; category: string }>(line: L): L => {
    const category = line.key === null ? undefined : newer.get(line.key);
    return category === undefined ? line : { ...line, category };
  };
  const open = view.items.open.map((item) => {
    if (item.line === null) return item;
    const line = read(item.line);
    return { ...item, line: { ...line, noCategory: line.noCategory && line.category === "" } };
  });
  const months = view.months.map((month) => ({ ...month, lines: month.lines.map(read) }));
  return { ...view, months, items: { ...view.items, open } };
}

/** What stands around a line now. */
export interface LineNow {
  /** Why nothing can be saved: a run, an undo, Settings to fix, or another click. */
  held: string | null;
  page: LineOnPage | null;
}

/**
 * Takes what the vendor rules give: `saves` at once when the line has no Category and nothing is picked, else into the
 * form.
 */
export interface RulesPress {
  label: string;
  saves: boolean;
  /** A click does nothing for now. */
  inert: boolean;
}

export interface LineFormView extends EndView {
  /** While it is first asked for. */
  reading: string | null;
  /** Why it couldn't be read, with Try Again. */
  problem: string | null;
  /** With it: the problem to report. Not while that of a save is there: it says what the admin was doing. */
  problemReport?: string;
  /** Its Category in words, when there is nothing to choose from. */
  holds: string | null;
  category: CategoryView | null;
  tags: { choices: { tag: string; on: boolean }[]; now: string | null; says: string | null } | null;
  /** What the vendor rules give that the line hasn't. `press` is null once the form has it. */
  rules: { says: string; press: RulesPress | null } | null;
  /** Why the rules can't be shown. */
  missing: string | null;
  /** `inert`: a click does nothing for now, but the button keeps the focus. Null while the undo is open. */
  save: { label: string; inert: boolean; why: string | null } | null;
  /** Undo..., for a save that changed something. */
  undo: { inert: boolean } | null;
  /** The open undo. */
  step: UndoStepNow | null;
  /** Whether what was picked can be put back. */
  cancels: boolean;
  /** Its own save is on its way, so nothing in the form changes. */
  locked: boolean;
  /** The line has no Category, so that is what it was opened for: the focus goes to the field. */
  startsInField: boolean;
  focus: { n: number; at: FocusAt } | null;
}

interface CategoryView extends ChoiceFieldView {
  /** What the line has, while the field has something else. */
  now: string | null;
  says: string | null;
}

/** How a save, or its undo, goes and how it ended. */
interface EndView {
  progress: string | null;
  /** What went wrong, or that the line has changed. */
  alert: string | null;
  /** With it: the problem to report, when the save or its undo failed. */
  alertReport?: string;
  /** What it did. */
  result: string | null;
  /** What an undo kept or missed. */
  lists: ChangeList[];
  /** Counts the ends of its saves: the focus goes to a new one when the button that had it is gone. */
  ended: number | null;
}

export function lineForm(state: LinesState, key: string, { held }: Pick<LineNow, "held">): LineFormView {
  const one = state.lines[key];
  const detail = one?.detail ?? null;
  const choices = detail?.choices ?? null;
  const own = clickOf(state, key);
  const locked = isLocked(state, key);
  const end = endView(own);
  const isChanged = own?.end?.is === "changed";
  const step = own?.do === "undo" ? undoStep(own) : null;
  const waits = held !== null || (one !== undefined && !isFree(state, one));
  const field = one && choices ? fieldOf(one.draft, choices) : null;
  const changes = one ? changesOf(one) : null;
  return {
    ...end,
    // It is what the form can't be read for, so it is said once, with Try Again.
    alert: end.alert === one?.failure ? null : end.alert,
    reading: one?.asking && detail === null ? READING : null,
    problem: one?.failure ?? null,
    problemReport: one?.failure == null || end.alertReport !== undefined ? undefined : one.problemId,
    holds: detail !== null && choices === null ? detail.line.category || NO_CATEGORY : null,
    category: field && categoryView(field, choices!, isChanged),
    tags: one && choices?.tag ? tagsView(one.draft, choices, isChanged) : null,
    // While the undo is open, it is the one thing to decide.
    rules: detail && step === null ? rulesView(one!, detail, locked, locked || waits) : null,
    missing: choices !== null && detail!.missing.length > 0 ? detail!.missing.join(" ") : null,
    save: detail && step === null ? saveView(state, key, held) : null,
    undo: changeOf(own) === null ? null : { inert: locked || waits },
    step: step && undoStepNow(step, held, isSending(state)),
    cancels: changes !== null && !locked,
    locked,
    startsInField: choices?.category.holds === "" && own === null && changes === null && held === null,
    focus: state.focus?.key === key ? { n: state.focus.n, at: state.focus.at } : null,
  };
}

function categoryView(field: Field, choices: Choices, isChanged: boolean): CategoryView {
  const { holds, says } = choices.category;
  const options = optionsOf(choices);
  const view = choiceFieldView(field, options, LINE_WORDS.category);
  const differs = decided(field, options) !== holds;
  const now = holds === "" ? "It has no Category until you save." : `It is ${holds} until you save.`;
  return {
    ...view,
    now: differs && !view.fitsNone && (holds !== "" || isChanged) ? now : null,
    says,
  };
}

function tagsView(draft: Draft, choices: Choices, isChanged: boolean): NonNullable<LineFormView["tags"]> {
  const on = tagsOn(draft, choices);
  const { choices: tags, holds, says } = choices.tag!;
  const differs = Object.keys(draft.tags).length > 0;
  return {
    choices: tags.map((tag) => ({ tag, on: on.includes(tag) })),
    now: differs && isChanged ? tagWords(holds, "until you save") : null,
    says,
  };
}

/**
 * Nothing is on its way, and the line could be read. While it is only read again, Save stays: the server compares what
 * the screen showed, and an admin back from another window would click a button that does nothing.
 */
function isFree(state: LinesState, one: OneLine): boolean {
  return !isSending(state) && !one.isStale && one.failure === null;
}

/** `locked`: nothing can be picked. `waits`: nothing can be saved. */
function rulesView({ draft }: OneLine, detail: LineDetail, locked: boolean, waits: boolean): LineFormView["rules"] {
  const offer = rulesOffer(detail);
  if (offer === null) return null;
  const { category, tags } = offer;
  const choices = detail.choices!;
  const taken =
    (category === null || decided(fieldOf(draft, choices), optionsOf(choices)) === category) &&
    tags.every((t) => tagsOn(draft, choices).includes(t));
  const names = [...(category === null ? [] : [category]), ...tags];
  const tagsGiven = `the ${tags.length === 1 ? "tag" : "tags"} ${listed(tags)}`;
  const gives = category === null ? tagsGiven : tags.length === 0 ? category : `${category}, and ${tagsGiven}`;
  // With something picked already, one button saves and this one doesn't.
  const saves = category !== null && choices.category.holds === "" && changesOf({ detail, draft }) === null;
  return {
    says: `The vendor rules give this bank line ${gives}.`,
    press: taken
      ? null
      : { label: `${saves ? "Save" : "Use"} ${names.join(", ")}`, saves, inert: saves ? waits : locked },
  };
}

function saveView(state: LinesState, key: string, held: string | null): NonNullable<LineFormView["save"]> {
  const one = state.lines[key]!;
  const own = clickOf(state, key);
  const choices = one.detail!.choices;
  const again = choices === null ? {} : toFinish(own, one, choices);
  const changes = changesOf(one);
  const isAgain =
    Object.keys(again).length > 0 && Object.keys({ ...again, ...asSet(changes) }).every((c) => c in again);
  const others = sendingReason(state) ?? held;
  const both = changeOf(own) === null ? "Save is" : "Save and Undo are";
  const why = ((): string | null => {
    if (own !== null && own.end === null) return null;
    if (choices === null) return `Save is unavailable. ${one.detail!.missing.join(" ")}`;
    if (others !== null) return `${both} unavailable. ${others}`;
    // An open list says it by itself.
    if (changes === "undecided") return listIsOpen(one, choices) ? null : FROM_THE_LIST;
    if (isAgain || (changes !== null && !one.isStale)) return null;
    return own?.end?.is === "done" ? NOTHING_LEFT : NOTHING_YET;
  })();
  return {
    label: isAgain ? "Save Again" : "Save",
    inert: why !== null || changes === "undecided" || !isFree(state, one),
    why,
  };
}

function listIsOpen({ draft }: OneLine, choices: Choices): boolean {
  return fieldView(fieldOf(draft, choices), optionsOf(choices)).options.length > 0;
}

const asSet = (changes: ReturnType<typeof changesOf>): SetValues => (changes === "undecided" ? {} : (changes ?? {}));

function endView(own: LineClick | null): EndView {
  const none: EndView = { progress: null, alert: null, result: null, lists: [], ended: null };
  if (own === null) return none;
  if (own.do === "undo") return undoEndView(own, none);
  const { end, set, n } = own;
  switch (end?.is) {
    case undefined:
      return { ...none, progress: SAVING };
    case "done":
      return { ...none, result: savedWords(set), ended: n };
    case "changed":
      return { ...none, alert: CHANGED, ended: n };
    default:
      return { ...none, alert: end!.message, alertReport: "problemId" in end! ? end.problemId : undefined, ended: n };
  }
}

function undoEndView(own: UndoClick<Save>, none: EndView): EndView {
  const { end, n } = own;
  switch (end?.is) {
    case undefined:
      return { ...none, progress: undoProgress(own) };
    case "asks":
      return { ...none, alert: end!.changed };
    case "undone":
      return { ...none, result: `${end!.done.summary}.`, lists: leftByUndo(end!.done), ended: n };
    case "failed":
      return { ...none, alert: end!.message, alertReport: "problemId" in end! ? end.problemId : undefined, ended: n };
  }
}

function savedWords({ category, tags }: SetValues): string {
  return [
    "Saved.",
    ...(category === undefined
      ? []
      : [category === "" ? "It has no Category now." : `Its Category is ${category} now.`]),
    ...(tags === undefined ? [] : [tagWords(tags, "now")]),
  ].join(" ");
}

function tagWords(tags: readonly string[], when: string): string {
  if (tags.length === 0) return `It has no tags ${when}.`;
  return `Its ${tags.length === 1 ? "tag is" : "tags are"} ${listed(tags)} ${when}.`;
}

export function listed(names: readonly string[]): string {
  return names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

/**
 * What is going on, and how it ended, for a screen reader on any page. On the line's own page an alert says what went
 * wrong, so this doesn't.
 */
export function linesStatus({ click }: LinesState): string | null {
  if (click === null) return null;
  if (isAsking(click) && click.end.changed === null) return undoAsksWords(click);
  const { progress, alert, result } = endView(click);
  const says = result ?? (click.elsewhere ? alert : null);
  return progress ?? (says === null ? null : `${click.what}: ${says}`);
}

/** A save whose line isn't open on its month's page, for the page to tell of at its top. */
export type LineApart = { id: string; what: string } & EndView;

export function linesApart({ click, kept }: LinesState, at: Parameters<typeof clicksApart>[1]): LineApart[] {
  // An undo that waits for its confirm has nothing to tell there.
  const told = { click: click !== null && isAsking(click) ? null : click, kept };
  return clicksApart(told, at).map((save) => ({ ...save, ...endView(clickOf(told, save.id)) }));
}

function isAsking(click: LineClick): click is UndoClick<Save> & { end: { is: "asks"; changed: string | null } } {
  return click.do === "undo" && click.end?.is === "asks";
}

/** What Undo..., or the open undo's button, sends; null while there is nothing to send. */
export function lineUndoes(
  state: LinesState,
  key: string,
  { held }: Pick<LineNow, "held">,
): { send: UndoSend; confirms: boolean } | null {
  const own = clickOf(state, key);
  if (own === null || held !== null || isSending(state)) return null;
  if (own.do === "save") {
    const change = changeOf(own);
    return change === null || isLocked(state, key) ? null : { send: undoSend(change, null), confirms: false };
  }
  const { change, preview, end } = own;
  if (end?.is === "undone") return null;
  if (preview === null) return { send: undoSend(change, null), confirms: false };
  return preview.confirm === null ? null : { send: undoSend(change, preview.digest), confirms: true };
}

/** What Save sends, or null while there is nothing to send. */
export interface LineSend {
  path: string;
  body: LineBody;
  save: Pick<Save, "do" | "id" | "what" | "month" | "set" | "again">;
}

export function lineSends(state: LinesState, key: string, { held, page }: LineNow): LineSend | null {
  const one = state.lines[key];
  if (page === null || !one?.detail?.choices || isLocked(state, key) || saveView(state, key, held).inert) return null;
  const { choices, seen } = one.detail;
  const unfinished = toFinish(clickOf(state, key), one, choices);
  const set = { ...unfinished, ...asSet(changesOf(one)) };
  const { what, month } = page;
  return {
    path: savePath(key),
    body: { ...set, seen },
    save: { do: "save", id: key, what, month, set, again: Object.keys(unfinished).length > 0 },
  };
}

/** Whether a button beside the form can set something on the line now. What is picked in the form isn't saved with it. */
export function canSet(
  state: LinesState,
  key: string,
  held: string | null,
  set: SetValues,
): { inert: boolean; why: string | null } {
  const one = state.lines[key];
  const { detail = null, isStale = true } = one ?? {};
  const own = clickOf(state, key);
  const why = ((): string | null => {
    if (detail === null || isStale) return null;
    if (detail.choices === null) return detail.missing.join(" ");
    if (own?.do === "undo" && own.end !== null && own.end.is !== "undone") return UNDO_FIRST;
    if (changesOf(one!) !== null) return PICKED;
    return holds({ category: detail.choices.category.holds, tags: detail.choices.tag?.holds ?? [] }, set)
      ? HAS_IT
      : null;
  })();
  const isReady = one !== undefined && detail !== null && isFree(state, one) && !isLocked(state, key);
  return { inert: held !== null || !isReady || why !== null, why };
}

/** What such a button sends, or null while it can't. It asks for no rule: what it sets is what one gives. */
export function lineSets(state: LinesState, key: string, { held, page }: LineNow, set: SetValues): LineSend | null {
  if (page === null || canSet(state, key, held, set).inert) return null;
  const { what, month } = page;
  return {
    path: savePath(key),
    body: { ...set, seen: state.lines[key]!.detail!.seen },
    save: { do: "save", id: key, what, month, set, again: false },
  };
}

const savePath = (key: string): string => `/api/lines/${encodeURIComponent(key)}/category`;

/** Whether a rule offer still is about what the line holds: not once its save is being undone, or the line changed. */
export function offerStands(state: LinesState, key: string, set: SetValues): boolean {
  if (clickOf(state, key)?.do === "undo") return false;
  const { detail = null, isStale = false } = state.lines[key] ?? {};
  // Until the line is read again after a save, its answer is from before.
  if (detail === null || isStale) return true;
  return holds({ category: detail.line.category, tags: detail.choices?.tag?.holds }, set);
}

/** What the server's answer to a save means. */
export function savedAs(status: number, body: LineSaved | LineRefused): SaveAnswer {
  if (!("error" in body)) {
    const { missed, change = null, problemId } = body;
    return {
      end: missed === undefined ? { is: "done", change } : { is: "missed", message: missed, change, problemId },
    };
  }
  const { error: message, line, runGoing, problemId } = body;
  if (line === null) return { end: { is: "gone", message } };
  if (line !== undefined) return { end: { is: "changed" }, detail: line };
  const why = status >= 500 ? "unsure" : status !== 409 ? "refused" : runGoing ? "run" : "changed";
  return { end: { is: "failed", message, why, problemId } };
}

/** The app didn't answer, and the save may have been carried out all the same. */
export const saveUnanswered: SaveAnswer = { end: { is: "failed", message: NO_ANSWER, why: "unsure" } };

/** What to read again after an answer. `line`: the answer didn't bring it, and it may be another by now. */
export function readsAfterSave({ end }: SaveAnswer): { line: boolean; months: boolean; lock: boolean } {
  const refused = end.is === "failed" && end.why === "refused";
  return {
    line: !refused && end.is !== "changed" && end.is !== "gone",
    months: !refused,
    lock: end.is === "failed",
  };
}
