// Adding, editing, turning off and turning on a rule, as a pure view model: a reducer the Rules page feeds with what the
// server says and what the admin types, `rulePanel`, which says what stands under a rule, and `ruleSends`, which says what
// its button sends. Why a rule can't be saved, and what a save did, are the server's words. rules-view.ts puts the panels
// on the page. No DOM types here, so the tests run it on Node.
//
// - A form's rule is the list's own, never a copy: when somebody changed it since, the newer one shows with what was typed
//   beside it. Of what is typed only the difference is kept, by rule, and it stays while another form is open, on another
//   list or on another page (the shell keeps all of this, useRules.ts).
// - What a save would fill is asked for as the admin types (`look`), one at a time. Save sends the digest of that answer,
//   so it waits while the answer is on its way or is of something else than the form shows by now.
// - What becomes of a save is kept as a bank line's is (clicks.ts). One that got half way, or had no answer, keeps the very
//   request, since only that one finishes it.

import type { RuleChangeBody, RulePreview, RuleRefused, RuleSaveBody, RuleSaved, RulesView } from "../api";
import {
  type ChoiceFieldView,
  choiceFieldView,
  decided,
  type FieldAction,
  fieldAtRest,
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
  endedAs,
  isSending,
  makeWay,
  noClicks,
  type OneClick,
  sendingReason,
  withoutEnds,
} from "./clicks";
import {
  type AnyRule,
  effectWords,
  kindOf,
  optionsFor,
  RULE_COLUMNS,
  type RuleColumn,
  type RuleList,
  ruleName,
  ruleNamed,
  rulesOf,
  type RulesShown,
  type RuleTexts,
  stillNeeds,
  TURN_OFF_SAYS,
} from "./rule-columns";
import type { ChangeList } from "./undo-view";

const LOOKING = "Looking at what this fills...";
const SAVING = "Saving...";
const NO_ANSWER =
  "The app didn't answer, so it isn't known whether this was saved. Try again to find out and finish it.";
const PUT_RIGHT = "Put right what is said beside each field first.";
const GONE =
  "It isn't on its tab any more, or its bank text changed. What it said, with what you typed, can be added as a new rule.";

export type RuleTask = "add" | "edit" | "turn off" | "turn on";

/** One column as the admin left it. `value` is null while the rule's own stands. */
interface DraftField extends FieldState {
  value: string | null;
}
type Draft = Readonly<Record<string, DraftField>>;

/** What a change would fill, as asked last. `of` is the change it was asked for. */
interface Look {
  n: number;
  of: string;
  end:
    | null
    | { is: "shown"; preview: RulePreview }
    | { is: "refused"; refusals: NonNullable<RuleRefused["refusals"]> }
    | { is: "failed"; message: string; problemId?: string };
}

/** `change` is the one to undo. */
type SaveEnd =
  | { is: "done"; says: string | null; change: string | null }
  /** The rule is in, and some of its lines aren't. */
  | { is: "missed"; says: string; change: string | null; problemId?: string }
  /**
   * `why`: the rule changed; other lines would be filled; part of it may be saved; or it can't be done now, as with a run
   * in the way.
   */
  | { is: "failed"; message: string; why: "changed" | "lines" | "unsure" | "refused"; problemId?: string };

interface RuleSave extends OneClick<SaveEnd> {
  do: "save";
  list: RuleList;
  /** The form it was sent from: one for a rule that is gone adds a rule. */
  task: RuleTask;
  body: RuleSaveBody;
  /** What was typed when it was sent, to tell whether the form still shows the same. */
  draft: string;
}
type RuleClick = RuleSave | UndoClick<RuleSave>;

/** Where the focus can be moved: into the form, to the button that opened it, to the open undo, or to Undo.... */
export type FocusAt = "form" | "opener" | "step" | "undo";

export interface RulesState extends Clicks<RuleClick> {
  /** The newest read of the list, by number. */
  n: number;
  reading: boolean;
  view: RulesView | null;
  /** Why the newest read failed. */
  failure: string | null;
  /** With `failure`: the problem to report. */
  problemId?: string;
  list: RuleList;
  search: string;
  /** Only the rules with something to fix show. */
  onlyToFix: boolean;
  /** The one form open on each list, by its rule's key. */
  open: Readonly<Partial<Record<RuleList, { key: string; task: RuleTask }>>>;
  drafts: Readonly<Record<string, Draft>>;
  looks: Readonly<Record<string, Look>>;
  /** What a rule said that isn't on its list any more, while its form or what was typed in it is there. */
  gone: Readonly<Record<string, RuleTexts>>;
  /** The server's sentence for a rule that somebody changed since its form was opened. */
  changed: Readonly<Record<string, string>>;
  /** The form somebody is typing in: the server isn't asked at every letter. */
  typing: string | null;
  focus: { n: number; key: string; at: FocusAt } | null;
}

export const noRules: RulesState = {
  ...noClicks,
  ...{ n: 0, reading: true, view: null, failure: null },
  ...{ list: "Vendors", search: "", onlyToFix: false },
  ...{ open: {}, drafts: {}, looks: {}, gone: {}, changed: {} },
  ...{ typing: null, focus: null },
};

/** Tells one rule from every other, and a new one from them all: no rule's ID is empty. */
export const ruleKey = (list: RuleList, id: string): string => `${list}|${id}`;
export const newKey = (list: RuleList): string => ruleKey(list, "");
export const listOf = (key: string): RuleList => key.slice(0, key.indexOf("|")) as RuleList;
const idOf = (key: string): string => key.slice(key.indexOf("|") + 1);
const isNew = (key: string): boolean => idOf(key) === "";

export const shownIn = ({ view }: Pick<RulesState, "view">): RulesShown | null =>
  view?.state === "ready" ? view : null;

function ruleAt(view: RulesShown | null, key: string): AnyRule | null {
  if (view === null || isNew(key)) return null;
  return rulesOf(view, listOf(key)).find((r) => r.id === idOf(key)) ?? null;
}

/** What an answer to a save says. */
export interface SaveAnswer {
  end: SaveEnd;
  /** The rule as it is now; null when it is gone. */
  rule?: AnyRule | null;
  refusals?: NonNullable<RuleRefused["refusals"]>;
  preview?: RulePreview;
}

export type RulesAction =
  | { type: "read-sent"; n: number }
  | { type: "read-shown"; n: number; view: RulesView }
  | { type: "read-failed"; n: number; message: string; problemId?: string }
  | { type: "list-chosen"; list: RuleList }
  | { type: "searched"; text: string }
  | { type: "to-fix"; only: boolean }
  | { type: "opened"; key: string; task: RuleTask }
  /** Cancel: what was typed goes. */
  | { type: "cancelled"; key: string }
  | { type: "typed"; key: string; column: string; text: string }
  | { type: "chosen"; key: string; column: string; act: FieldAction }
  /** The focus left the field that was typed in. */
  | { type: "left"; key: string }
  | { type: "look-sent"; key: string; n: number; of: string }
  | { type: "look-answered"; key: string; n: number; answer: LookAnswer }
  /** Try Again, after a look that failed. */
  | { type: "look-again"; key: string }
  | { type: "sent"; save: Omit<RuleSave, "end" | "elsewhere"> }
  /** `view`: the list as it was read again after it, so both show at once. */
  | { type: "answered"; n: number; answer: SaveAnswer; view: RulesView | null }
  | { type: "undo-sent"; key: string; n: number; confirms: boolean }
  | { type: "undo-answered"; n: number; answer: UndoAnswer; view: RulesView | null }
  | { type: "undo-cancelled"; key: string }
  /** Close, on what became of a save. */
  | { type: "put-away"; key: string }
  | { type: "page-shown"; page: ClickPage | null }
  /** Nothing holds the page back any more: what was refused or couldn't be looked at then can be now. */
  | { type: "looks-over" };

/** With `rule`, it is another one than the form was opened on, null when it is gone, and `message` says so. */
export type LookAnswer = { end: NonNullable<Look["end"]> } & (
  { rule?: undefined } | { rule: AnyRule | null; message: string }
);

export function rulesReducer(state: RulesState, action: RulesAction): RulesState {
  const { click } = state;
  switch (action.type) {
    case "read-sent":
      return { ...state, n: action.n, reading: true };
    case "read-shown":
      return action.n === state.n ? withView({ ...state, reading: false }, action.view) : state;
    case "read-failed":
      if (action.n !== state.n) return state;
      return { ...state, reading: false, failure: action.message, problemId: action.problemId };
    case "list-chosen":
      return { ...state, list: action.list, onlyToFix: false };
    case "searched":
      return { ...state, search: action.text, onlyToFix: false };
    case "to-fix":
      return { ...state, onlyToFix: action.only, search: "" };
    case "opened": {
      const { key, task } = action;
      if (isBusy(state, key)) return state;
      const open = { ...state.open, [listOf(key)]: { key, task } };
      // What was said of a save before is over once the rule is opened again.
      return moved({ ...state, open, typing: null, ...withoutEnds(state, (c) => c.id === key) }, key, "form");
    }
    case "cancelled": {
      const { key } = action;
      if (isLocked(state, key)) return state;
      const over: RulesState = { ...state, typing: null, ...withoutEnds(state, (c) => c.id === key) };
      if (openTask(state, key) === "turn off") {
        // It was asked for from the form, so it goes back there, with what was typed.
        return moved({ ...over, open: { ...state.open, [listOf(key)]: { key, task: "edit" } } }, key, "form");
      }
      return moved(without({ ...over, open: closedAt(state, key) }, key), key, "opener");
    }
    case "typed":
    case "chosen": {
      const { key } = action;
      if (isLocked(state, key)) return state;
      const next = drafted(state, action);
      const was = state.drafts[key] ?? {};
      const typing = action.type === "typed" || action.act.do === "type" ? key : null;
      const now = { ...state, drafts: { ...state.drafts, [key]: next }, typing };
      if (valuesOf(next) === valuesOf(was)) return now;
      // What was said of the save before is over once something else is in the form.
      return { ...now, ...withoutEnds(state, (c) => c.id === key && !isUnfinished(c)) };
    }
    case "left":
      return state.typing === action.key ? { ...state, typing: null } : state;
    case "look-sent": {
      const { key, n, of } = action;
      return { ...state, looks: { ...state.looks, [key]: { n, of, end: null } } };
    }
    case "look-answered": {
      const { key, n, answer } = action;
      const look = state.looks[key];
      if (look?.n !== n) return state;
      const looked = { ...state, looks: { ...state.looks, [key]: { ...look, end: answer.end } } };
      if (answer.rule === undefined) return looked;
      const { message } = answer;
      return withRule({ ...looked, changed: { ...state.changed, [key]: message } }, key, answer.rule);
    }
    case "look-again":
      return withoutLook(state, action.key);
    case "sent": {
      if (isSending(state)) return state;
      const save: RuleClick = { ...action.save, end: null, elsewhere: false };
      return { ...state, ...makeWay(state, save.id, wentWrong), click: save };
    }
    case "answered":
      return click?.do !== "save" || click.n !== action.n ? state : answered(state, click, action.answer, action.view);
    case "undo-sent": {
      const { key, n, confirms } = action;
      const own = clickOf(state, key);
      const change = own?.do === "undo" ? own.change : changeOf(own);
      if (isSending(state) || own === null || change === null) return state;
      const [of, preview] = own.do === "undo" ? [own.of, confirms ? own.preview : null] : [own, null];
      const { id, what, month } = own;
      const undo: RuleClick = {
        ...{ id, what, month, n, do: "undo" },
        ...{ of, change, preview, end: null, elsewhere: false },
      };
      const sent = { ...state, ...makeWay(state, key, wentWrong), click: undo };
      return own.do === "undo" ? sent : moved(sent, key, "step");
    }
    case "undo-answered": {
      if (click?.do !== "undo" || click.n !== action.n) return state;
      const { end, preview = click.preview } = action.answer;
      const ended = { ...state, click: { ...endedAs(state, click, end), preview } };
      const read = action.view === null ? ended : withView(ended, action.view);
      return end.is === "undone" ? backToItsRule(read, click) : read;
    }
    case "undo-cancelled": {
      const { key } = action;
      const own = clickOf(state, key);
      if (own?.do !== "undo" || own.end === null || own.end.is === "undone") return state;
      const back = click?.id === key ? { click: own.of } : { kept: { ...state.kept, [key]: own.of } };
      return moved({ ...state, ...back }, key, "undo");
    }
    case "put-away":
      return moved({ ...state, ...withoutEnds(state, (c) => c.id === action.key) }, action.key, "opener");
    case "page-shown":
      return { ...state, page: action.page };
    case "looks-over": {
      const isOver = (c: RuleClick): boolean => c.do === "save" && c.end?.is === "failed" && c.end.why === "refused";
      return { ...state, ...withoutEnds(state, isOver), looks: onlyGoing(state.looks) };
    }
  }
}

/** Those on their way stay: their answer says what they were asked for. */
const onlyGoing = (looks: RulesState["looks"]): RulesState["looks"] =>
  Object.fromEntries(Object.entries(looks).filter(([, { end }]) => end === null));

function moved(state: RulesState, key: string, at: FocusAt): RulesState {
  return { ...state, focus: { n: (state.focus?.n ?? 0) + 1, key, at } };
}

function openTask({ open }: Pick<RulesState, "open">, key: string): RuleTask | null {
  const own = open[listOf(key)];
  return own?.key === key ? own.task : null;
}

function closedAt({ open }: RulesState, key: string): RulesState["open"] {
  if (open[listOf(key)]?.key !== key) return open;
  return Object.fromEntries(Object.entries(open).filter(([list]) => list !== listOf(key)));
}

const less = <V>(all: Readonly<Record<string, V>>, key: string): Record<string, V> =>
  Object.fromEntries(Object.entries(all).filter(([k]) => k !== key));

function withoutLook(state: RulesState, key: string): RulesState {
  return { ...state, looks: less(state.looks, key) };
}

/** Nothing is kept of what was typed in this rule's form. */
function without(state: RulesState, key: string): RulesState {
  const { drafts, gone, changed } = state;
  return {
    ...withoutLook(state, key),
    ...{ drafts: less(drafts, key), gone: less(gone, key), changed: less(changed, key) },
  };
}

/**
 * A newer list. What each form would fill is asked again, and a rule with a form or with something typed that isn't on the
 * list any more keeps what it said.
 */
function withView(state: RulesState, view: RulesView): RulesState {
  const [before, now] = [shownIn(state), view.state === "ready" ? view : null];
  const next = { ...state, view, failure: null, looks: onlyGoing(state.looks) };
  if (now === null) return next;
  const watched = new Set([...Object.keys(state.drafts), ...Object.values(state.open).map((o) => o.key)]);
  const gone = [...watched].flatMap((key): [string, RuleTexts][] => {
    if (isNew(key) || ruleAt(now, key) !== null) return [];
    const said = ruleAt(before, key)?.shows ?? state.gone[key];
    return said === undefined ? [] : [[key, said]];
  });
  // There is nothing left to turn off or on, so its form shows what can still be done.
  const open = Object.entries(state.open).map(([list, own]) => {
    const isGone = gone.some(([key]) => key === own.key);
    return [list, isGone ? { ...own, task: "edit" as const } : own];
  });
  return { ...next, gone: Object.fromEntries(gone), open: Object.fromEntries(open) as RulesState["open"] };
}

/** The rule as an answer had it takes its place on the list. */
function withRule(state: RulesState, key: string, rule: AnyRule | null): RulesState {
  const view = shownIn(state);
  if (view === null) return state;
  const list = listOf(key);
  const id = idOf(key);
  const at = rulesOf(view, list).findIndex((r) => r.id === id);
  if (at === -1) return state;
  const swap = <R extends AnyRule>(rules: readonly R[]): R[] =>
    // The answer is of the rule's own list.
    rules.flatMap((r, i) => (i !== at ? [r] : rule === null ? [] : [rule as R]));
  const { vendors, credits, tags } = view;
  const now: RulesShown = {
    ...view,
    vendors: list === "Vendors" ? swap(vendors) : vendors,
    credits: list === "Credits" ? swap(credits) : credits,
    tags: list === "Tags" ? swap(tags) : tags,
  };
  const { looks } = state;
  // Its own look stands: it is what the answer is of.
  return { ...withView(state, now), looks };
}

type DraftAction = Extract<RulesAction, { type: "typed" | "chosen" }>;

const columnOf = (key: string, column: string): RuleColumn =>
  RULE_COLUMNS[listOf(key)].find((c) => c.column === column)!;

/** What the rule says, or said; nothing for a new one. */
function ownTexts(state: RulesState, key: string): RuleTexts {
  return ruleAt(shownIn(state), key)?.shows ?? state.gone[key] ?? {};
}

function drafted(state: RulesState, action: DraftAction): Draft {
  const { key, column } = action;
  const draft = state.drafts[key] ?? {};
  const own = ownTexts(state, key)[column] ?? "";
  const field = fieldOf(draft, column, own);
  const view = shownIn(state);
  const next =
    action.type === "typed" || view === null
      ? { ...fieldAtRest, value: "text" in action ? action.text : field.value }
      : fieldReducer(field, optionsFor(columnOf(key, column), view, own), action.act);
  const { typed, list } = next;
  return { ...draft, [column]: { typed, list, value: next.value === own ? null : next.value } };
}

function fieldOf(draft: Draft, column: string, own: string) {
  const { value = null, typed = null, list = null } = draft[column] ?? {};
  return { value: value ?? own, typed, list };
}

/** What is typed, whatever list is open over it. */
function valuesOf(draft: Draft): string {
  const typed = Object.entries(draft).filter(([, f]) => f.value !== null || f.typed !== null);
  return JSON.stringify(typed.map(([column, { value, typed: text }]) => [column, value, text]).sort());
}

/** Something is typed in its form that the rule doesn't say. */
export function hasDraft(state: RulesState, key: string): boolean {
  const own = ownTexts(state, key);
  const differs = ([column, { value, typed }]: [string, DraftField]): boolean =>
    typed !== null || (value !== null && value !== (own[column] ?? ""));
  return Object.entries(state.drafts[key] ?? {}).some(differs);
}

/** The form's texts by column; null for one that is none of its list. */
function textsIn(state: RulesState, key: string): Partial<Record<string, string | null>> {
  const view = shownIn(state);
  const own = ownTexts(state, key);
  const draft = state.drafts[key] ?? {};
  return Object.fromEntries(
    RULE_COLUMNS[listOf(key)].map((c) => {
      const field = fieldOf(draft, c.column, own[c.column] ?? "");
      if (c.choice === null || view === null) return [c.column, field.value];
      return [c.column, decided(field, optionsFor(c, view, own[c.column] ?? ""))];
    }),
  );
}

/** What the open form asks for: a change, or why there is none yet. */
type Asked = { body: RuleChangeBody; texts: RuleTexts } | { waits: string | null };

function asked(state: RulesState, key: string, task: RuleTask): Asked {
  const list = listOf(key);
  const rule = ruleAt(shownIn(state), key);
  if (task === "turn off" || task === "turn on") {
    if (rule === null || rule.id === null) return { waits: null };
    return { body: { do: task, tab: list, rule: { id: rule.id, shows: rule.shows } }, texts: rule.shows };
  }
  const texts = textsIn(state, key);
  const undecided = RULE_COLUMNS[list].find((c) => texts[c.column] === null);
  if (undecided !== undefined) {
    // An open list says it by itself.
    if (isListOpen(state, key, undecided)) return { waits: null };
    return { waits: `Choose ${undecided.choice!.a} from the list, or empty the field.` };
  }
  const all = texts as Record<string, string>;
  // One that is gone from the list is added anew.
  if (rule === null || rule.id === null) {
    const needs = stillNeeds(list, all);
    return needs === null ? { body: { do: "add", tab: list, fields: all }, texts: all } : { waits: needs };
  }
  const shows = rule.shows as RuleTexts;
  const fields = Object.fromEntries(Object.entries(all).filter(([column, text]) => text !== (shows[column] ?? "")));
  return { body: { do: "edit", tab: list, rule: { id: rule.id, shows: rule.shows }, fields }, texts: all };
}

function isListOpen(state: RulesState, key: string, column: RuleColumn): boolean {
  const view = shownIn(state);
  if (view === null) return false;
  const own = ownTexts(state, key)[column.column] ?? "";
  const field = fieldOf(state.drafts[key] ?? {}, column.column, own);
  return fieldView(field, optionsFor(column, view, own)).options.length > 0;
}

function wentWrong(click: RuleClick): boolean {
  const { end } = click;
  if (click.do === "save") return end !== null && click.end?.is !== "done";
  return end?.is === "failed" || (end?.is === "undone" && leftByUndo(end.done).length > 0);
}

/** Part of it may be missing, and the same request finishes it. */
function isUnfinished(click: RuleClick): boolean {
  if (click.do === "undo") return click.end?.is === "failed" && click.end.unsure;
  return click.end?.is === "missed" || (click.end?.is === "failed" && click.end.why === "unsure");
}

/** The Change that an undo of this save takes back. */
function changeOf(click: RuleClick | null): string | null {
  if (click?.do !== "save") return null;
  return click.end?.is === "done" || click.end?.is === "missed" ? click.end.change : null;
}

/** Its own save is on its way, or its undo is open. */
function isLocked(state: RulesState, key: string): boolean {
  const own = clickOf(state, key);
  return own !== null && (own.end === null || (own.do === "undo" && own.end.is !== "undone"));
}

/** Its own save has something left to tell or to do, which comes before its form. */
function isBusy(state: RulesState, key: string): boolean {
  const own = clickOf(state, key);
  return isLocked(state, key) || (own !== null && isUnfinished(own) && openTask(state, key) === null);
}

function answered(state: RulesState, click: RuleSave, answer: SaveAnswer, view: RulesView | null): RulesState {
  const { end, rule, refusals, preview } = answer;
  const { id: key } = click;
  const ended: RulesState = { ...state, click: endedAs(state, click, end) };
  if (end.is === "done" || end.is === "missed") {
    // The rule is in, so the form is closed. By now it may have another name.
    const closed = without({ ...ended, open: closedAt(state, key) }, key);
    return backToItsRule(view === null ? closed : withView(closed, view), click);
  }
  const look = state.looks[key];
  const seen = preview ? { is: "shown" as const, preview } : refusals ? { is: "refused" as const, refusals } : null;
  const told =
    look === undefined || seen === null
      ? ended
      : { ...ended, looks: { ...ended.looks, [key]: { ...look, end: seen } } };
  const changed = rule === undefined ? told : withRule(told, key, rule);
  return view === null ? changed : withView(changed, view);
}

/** What became of a save stands under the rule it was of, by the name the rule has now, before the change or after it. */
function backToItsRule(state: RulesState, { id, ...rest }: RuleClick): RulesState {
  const view = shownIn(state);
  const { list, body } = rest.do === "undo" ? rest.of : rest;
  if (view === null || state.click === null || ruleAt(view, id) !== null) return state;
  const shows: RuleTexts = "rule" in body ? body.rule.shows : {};
  const fields: RuleTexts = "fields" in body ? body.fields : {};
  const now = ruleNamed(view, list, { ...shows, ...fields }) ?? ("rule" in body ? ruleNamed(view, list, shows) : null);
  if (now?.id == null) return state;
  const key = ruleKey(list, now.id);
  return { ...state, click: { ...state.click, id: key }, kept: less(state.kept, key) };
}

export interface RuleFieldView {
  column: string;
  label: string;
  spoken: string | null;
  /** Null for a field of text. */
  choice: ChoiceFieldView | null;
  text: string;
  hint: string | null;
  /** What the rule says, once somebody changed it since. */
  now: string | null;
  refusal: string | null;
}

export interface RuleFormView {
  task: RuleTask;
  title: string;
  /** Somebody changed the rule since. */
  changed: string | null;
  fields: RuleFieldView[];
  /** What the change does, whatever it would fill. */
  says: string | null;
  /** What it would fill, or that this is being looked at. */
  effect: string | null;
  /** `inert`: a click does nothing for now, but the button keeps the focus. */
  save: { label: string; inert: boolean; why: string | null };
  /** Asks again what it would fill, after that failed. */
  tryAgain: boolean;
  /** The problem to report, when that failed. */
  problemId?: string;
  /** Whether Turn Off... is there. */
  turnsOff: boolean;
  locked: boolean;
  /** The column a form starts in. */
  startsIn: string | null;
}

/** What stands under a rule: its form, and what became of its save. */
export interface RulePanelView {
  key: string;
  form: RuleFormView | null;
  progress: string | null;
  /** What went wrong. */
  alert: string | null;
  /** With it: the problem to report, when the save or its undo failed. */
  problemId?: string;
  /** What a save or its undo did. */
  result: string | null;
  /** What an undo kept or missed. */
  lists: ChangeList[];
  /** Sends a save that isn't finished again. In a form its own button does. */
  finish: { inert: boolean } | null;
  undo: { inert: boolean } | null;
  step: UndoStepNow | null;
  closes: boolean;
  /** Why Try Again and Undo... are unavailable. */
  why: string | null;
  /** Counts the ends of its clicks. */
  ended: number | null;
}

/** Null when nothing stands there. `held`: why nothing can be saved: a run, an undo, Settings to fix or another click. */
export function rulePanel(state: RulesState, key: string, held: string | null): RulePanelView | null {
  const task = openTask(state, key);
  const own = clickOf(state, key);
  if (task === null && own === null) return null;
  const form = task === null ? null : formView(state, key, task, held);
  const others = own?.end === null ? null : (sendingReason(state) ?? held);
  const going = own !== null && own.end === null;
  const finishes = form === null && own?.do === "save" && isUnfinished(own);
  const step = own?.do === "undo" ? undoStep(own) : null;
  const undoes = changeOf(own) !== null;
  const inert = others !== null || going;
  const names = [...(finishes ? ["Try Again"] : []), ...(undoes ? ["Undo"] : [])];
  const end = endView(own);
  return {
    ...{ key, form },
    ...end,
    // The form says both itself.
    progress: form === null ? end.progress : null,
    alert: form?.changed && form.changed === end.alert ? null : end.alert,
    finish: finishes ? { inert } : null,
    undo: undoes ? { inert } : null,
    step: step && undoStepNow(step, held, isSending(state)),
    closes: form === null && own !== null && !going && step === null,
    why:
      others === null || names.length === 0
        ? null
        : `${names.join(" and ")} ${names.length === 1 ? "is" : "are"} unavailable. ${others}`,
  };
}

const LABELS: Record<RuleTask, string> = {
  add: "Add Rule",
  edit: "Save",
  "turn off": "Turn Off",
  "turn on": "Turn On",
};

function titleOf(list: RuleList, task: RuleTask, isGone: boolean): string {
  const kind = kindOf(list);
  if (isGone) return "This Rule Is Gone";
  const Kind = kind.charAt(0).toUpperCase() + kind.slice(1);
  if (task === "add") return `New ${Kind} Rule`;
  return task === "edit" ? `Edit This ${Kind} Rule` : `${LABELS[task]} This Rule`;
}

function formView(state: RulesState, key: string, task: RuleTask, held: string | null): RuleFormView {
  const list = listOf(key);
  const own = clickOf(state, key);
  const resends = resending(state, key);
  const locked = isLocked(state, key);
  const now = asked(state, key, task);
  const seen = "body" in now ? endOf(state, key, now.body) : null;
  const isGone = task !== "add" && !resends && key in state.gone;
  const changed = changedWords(own) ?? state.changed[key] ?? null;
  const isChanged = changed !== null;
  const hasFields = task === "add" || task === "edit";
  const fields = hasFields ? RULE_COLUMNS[list].map((c) => fieldViewOf(state, key, c, isChanged, seen)) : [];
  const label = resends ? (hasFields ? "Save Again" : LABELS[task]) : isGone ? "Add as New Rule" : LABELS[task];
  const looking = !resends && "body" in now && seen === null && !locked;
  const why = ((): string | null => {
    if (own !== null && own.end === null) return SAVING;
    const others = sendingReason(state) ?? held;
    if (others !== null) return `${label} is unavailable. ${others}`;
    if (resends) return null;
    if ("waits" in now) return now.waits;
    if (looking) return `${label} is available once that is known.`;
    if (seen?.is === "refused") return refusedWords(seen.refusals, fields);
    return seen?.is === "failed" ? seen.message : null;
  })();
  return {
    ...{ task, fields, locked, changed },
    title: titleOf(list, task, isGone),
    says: isGone ? GONE : task === "turn off" ? turnOffWords(hasDraft(state, key)) : null,
    effect: resends ? null : looking ? LOOKING : effectOf(list, task, now, seen),
    save: { label, why, inert: why !== null || locked || isSending(state) || (!resends && seen?.is !== "shown") },
    tryAgain: seen?.is === "failed" && held === null && !locked && !resends,
    problemId: seen?.is === "failed" && !resends ? seen.problemId : undefined,
    turnsOff: task === "edit" && !locked && !resends && ruleAt(shownIn(state), key)?.on === true,
    startsIn: !hasFields ? null : task === "add" || list === "Tags" ? RULE_COLUMNS[list][0]!.column : "Category",
  };
}

const turnOffWords = (isTyped: boolean): string =>
  isTyped ? `${TURN_OFF_SAYS} What you typed in its form isn't saved.` : TURN_OFF_SAYS;

/** What is known of this very change. */
function endOf({ looks }: RulesState, key: string, body: RuleChangeBody): Look["end"] {
  const look = looks[key];
  return look?.of === JSON.stringify(body) ? look.end : null;
}

function effectOf(list: RuleList, task: RuleTask, now: Asked, seen: Look["end"]): string | null {
  // Turning off fills nothing, and says so itself.
  if (seen?.is !== "shown" || task === "turn off" || !("texts" in now)) return null;
  return effectWords(list, now.texts, seen.preview);
}

/** Beside its field a sentence says all of it, so only what has no field here is said by the button. */
function refusedWords(refusals: NonNullable<RuleRefused["refusals"]>, fields: readonly RuleFieldView[]): string {
  const rest = refusals.filter((r) => !fields.some((f) => f.column === r.field)).map((r) => r.sentence);
  return rest.length === 0 ? PUT_RIGHT : rest.join(" ");
}

function fieldViewOf(
  state: RulesState,
  key: string,
  column: RuleColumn,
  isChanged: boolean,
  seen: Look["end"],
): RuleFieldView {
  const view = shownIn(state);
  const own = ownTexts(state, key)[column.column] ?? "";
  const draft = state.drafts[key] ?? {};
  const field = fieldOf(draft, column.column, own);
  const options = view === null ? [] : optionsFor(column, view, own);
  const differs = field.typed !== null || field.value !== own;
  const refusals = seen?.is === "refused" ? seen.refusals.filter((r) => r.field === column.column) : [];
  return {
    column: column.column,
    label: column.label,
    spoken: column.spoken,
    choice: column.choice === null ? null : choiceFieldView(field, options, column.choice.what),
    text: field.value,
    // By what the rule has, not what is typed, so that nothing moves under the admin's hands.
    hint: own === "" && refusals.length === 0 ? column.hint : null,
    now: isChanged && differs ? (own === "" ? "The rule has none now." : `The rule says ${own} now.`) : null,
    refusal: refusals.length === 0 ? null : refusals.map((r) => r.sentence).join(" "),
  };
}

/** A save refused because somebody changed the rule says so over the form's fields, beside the rule as it is now. */
function changedWords(own: RuleClick | null): string | null {
  return own?.do === "save" && own.end?.is === "failed" && own.end.why === "changed" ? own.end.message : null;
}

/** The form still shows what a save sent that may not have finished. */
function resending(state: RulesState, key: string): boolean {
  const own = clickOf(state, key);
  if (own?.do !== "save" || !isUnfinished(own) || openTask(state, key) === null) return false;
  return own.task === openTask(state, key) && own.draft === valuesOf(state.drafts[key] ?? {});
}

type EndView = Pick<RulePanelView, "progress" | "alert" | "problemId" | "result" | "lists" | "ended">;

const DID: Record<RuleTask, string> = {
  add: "Added.",
  edit: "Saved.",
  "turn off": "Turned off.",
  "turn on": "Turned on.",
};

function endView(own: RuleClick | null): EndView {
  const none: EndView = { progress: null, alert: null, result: null, lists: [], ended: null };
  if (own === null) return none;
  const { n } = own;
  if (own.do === "undo") {
    const { end } = own;
    switch (end?.is) {
      case undefined:
        return { ...none, progress: undoProgress(own) };
      case "asks":
        return { ...none, alert: end!.changed };
      case "undone":
        return { ...none, result: `${end!.done.summary}.`, lists: leftByUndo(end!.done), ended: n };
      case "failed":
        return { ...none, alert: end!.message, problemId: end!.problemId, ended: n };
    }
  }
  const { end, body } = own;
  const did = DID[body.do];
  switch (end?.is) {
    case undefined:
      return { ...none, progress: SAVING };
    case "failed":
      return { ...none, alert: end!.message, problemId: end!.problemId, ended: n };
    case "missed":
      return { ...none, alert: `${did} ${end!.says}`, problemId: end!.problemId, ended: n };
    case "done":
      return { ...none, result: [did, ...(end!.says === null ? [] : [end!.says])].join(" "), ended: n };
  }
}

/** Whether the rule's own button can open its form: not while what became of its save has to be seen to first. */
export function canOpen(state: RulesState, key: string): boolean {
  return openTask(state, key) === null && !isBusy(state, key);
}

/** The keys on a list with something under them: an open form, or what became of a save. */
export function busyKeys({ open, click, kept }: RulesState, list: RuleList): string[] {
  const clicks = [...(click === null ? [] : [click]), ...Object.values(kept)].map((c) => c.id);
  const own = open[list] === undefined ? [] : [open[list].key];
  return [...new Set([...own, ...clicks])].filter((key) => listOf(key) === list);
}

/** What a panel with no rule on the list is about. */
export function nameAt(state: RulesState, key: string): string {
  const said = state.gone[key];
  return said ? ruleName(listOf(key), said) : (clickOf(state, key)?.what ?? "");
}

/**
 * What is going on, and how it ended, for a screen reader on any page. On its own list an alert says what went wrong, so
 * this doesn't.
 */
export function rulesStatus({ click }: RulesState): string | null {
  if (click === null) return null;
  if (click.do === "undo" && click.end?.is === "asks") {
    return click.end.changed === null ? undoAsksWords(click) : null;
  }
  const { progress, alert, result } = endView(click);
  const says = result ?? (click.elsewhere ? alert : null);
  return progress ?? (says === null ? null : `${click.what}: ${says}`);
}

/** How long the app waits after a letter before it asks what the change would fill. */
export const LOOK_AFTER_MS = 900;

/** What to ask about the open form, and how soon; null while the answer is there, on its way, or of no use yet. */
export function ruleLooks(state: RulesState, key: string): { of: string; afterMs: number } | null {
  const task = openTask(state, key);
  if (task === null || isLocked(state, key) || resending(state, key)) return null;
  const now = asked(state, key, task);
  if (!("body" in now)) return null;
  const of = JSON.stringify(now.body);
  const look = state.looks[key];
  if (look !== undefined && (look.end === null || look.of === of)) return null;
  return { of, afterMs: state.typing === key ? LOOK_AFTER_MS : 0 };
}

/** What the server's answer to a look means. */
export function lookedAs(body: RulePreview | RuleRefused): LookAnswer {
  if (!("error" in body)) return { end: { is: "shown", preview: body } };
  const { error: message, refusals, rule, problemId } = body;
  if (refusals !== undefined) return { end: { is: "refused", refusals } };
  const end = { is: "failed" as const, message, problemId };
  return rule === undefined ? { end } : { end, rule, message };
}

/** What a rule's button sends, or null while there is nothing to send. */
export interface RuleSend {
  body: RuleSaveBody;
  save: Omit<RuleSave, "end" | "elsewhere" | "n">;
}

export function ruleSends(state: RulesState, key: string, held: string | null): RuleSend | null {
  if (held !== null || isSending(state)) return null;
  const own = clickOf(state, key);
  const task = openTask(state, key);
  if (own?.do === "save" && isUnfinished(own) && (task === null || resending(state, key))) {
    const { id, what, month, list, task: before, body, draft } = own;
    return { body, save: { do: "save", id, what, month, list, task: before, body, draft } };
  }
  if (task === null || isLocked(state, key)) return null;
  const now = asked(state, key, task);
  if (!("body" in now)) return null;
  const seen = endOf(state, key, now.body);
  if (seen?.is !== "shown") return null;
  const list = listOf(key);
  const body: RuleSaveBody = { ...now.body, digest: seen.preview.digest };
  const draft = valuesOf(state.drafts[key] ?? {});
  // `month` is a click's page, which here is its list.
  return {
    body,
    save: { do: "save", id: key, what: ruleName(list, now.texts), month: list, list, task, body, draft },
  };
}

/** What Undo..., or the open undo's button, sends; null while there is nothing to send. */
export function ruleUndoes(
  state: RulesState,
  key: string,
  held: string | null,
): { send: UndoSend; confirms: boolean } | null {
  const own = clickOf(state, key);
  if (own === null || held !== null || isSending(state)) return null;
  if (own.do === "save") {
    const change = changeOf(own);
    return change === null ? null : { send: undoSend(change, null), confirms: false };
  }
  const { change, preview, end } = own;
  if (end?.is === "undone") return null;
  if (preview === null) return { send: undoSend(change, null), confirms: false };
  return preview.confirm === null ? null : { send: undoSend(change, preview.digest), confirms: true };
}

/** What the server's answer to a save means. */
export function savedAs(status: number, body: RuleSaved | RuleRefused): SaveAnswer {
  if (!("error" in body)) {
    const { says, change = null, notFilled, notSure, problemId } = body;
    if (notFilled + notSure > 0) return { end: { is: "missed", says: says ?? "", change, problemId } };
    return { end: { is: "done", says, change } };
  }
  const { error: message, rule, refusals, preview, problemId } = body;
  if (rule !== undefined) return { end: { is: "failed", message, why: "changed" }, rule };
  if (preview !== undefined) return { end: { is: "failed", message, why: "lines" }, preview };
  const end: SaveEnd = { is: "failed", message, why: status >= 500 ? "unsure" : "refused", problemId };
  return refusals === undefined ? { end } : { end, refusals };
}

/** The app didn't answer, and the save may have been carried out all the same. */
export const saveUnanswered: SaveAnswer = { end: { is: "failed", message: NO_ANSWER, why: "unsure" } };

/** What to read again after an answer. */
export function readsAfterSave({ end }: SaveAnswer): { rules: boolean; months: boolean; lock: boolean } {
  const failed = end.is === "failed";
  const unsure = failed && end.why === "unsure";
  // One that would fill other lines brought what it fills now, which a newer list would have asked again.
  return { rules: !failed || unsure || end.why === "changed", months: !failed || unsure, lock: failed };
}
