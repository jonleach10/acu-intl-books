// The Missing Receipt Forms on a month's page, as a pure view model: a reducer the screen feeds with what the server says
// and what the admin types, `lineFormOf`, which says what stands under an opened bank line with no receipt, and
// `formSends`, which says what Preview and Approve send. The card's own words, what stops a form and what came of filing
// it are the server's. No DOM types here, so the tests run it on Node.
//
// A form is kept by its bank line's key, with what was typed on it, until it is filed, put away or discarded. It is in the
// page's memory alone, and no message or address has any of it. The shell keeps the state (useForms.ts), as it keeps a
// line's Category (line-form.ts): a form that was sent is answered whether or not its page is open by then.

import type {
  FileFormBody,
  FormBody,
  FormCard,
  FormField,
  FormFiled,
  FormLineName,
  FormNotFiled,
  FormPaidBy,
  FormRefused,
  PreparedForm,
} from "../api";
import { APP_NAME } from "../../shared/app-name";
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
import { CLICK_GOING, type ClickPage, endedAs, type OneClick } from "./clicks";
import { lineName, type MonthPageView } from "./month-view";
import type { ChangeList } from "./undo-view";
import type { StuckPanelLinks } from "./useStuck";

export const FORM_WORDS = {
  title: "Missing Receipt Form",
  several: "Missing Receipt Forms",
  none: "No Form for These",
  ask: "No receipt for this payment?",
  lost: "Lost",
  never: "Never Given",
  neverSays: "Records come in a later update. Until then, ask support.",
  approve: "Approve",
  approveAll: "Approve All",
  copy: "Copy to Empty Fields",
  preview: "Preview",
  readAgain: "Read Again",
  tryAgain: "Try Again",
  cancel: "Cancel",
  undo: "Undo...",
  close: "Close",
  show: "Show Line",
  paidBy: "Paid By",
  isPayment: "I looked: something was paid for",
  done: "What is done",
  left: "What isn't",
  typed: "What you typed",
  discard: "Discard",
  keep: "Keep It",
} as const;

const READING = "Reading the bank line...";
const FILING = "Filing the form...";
export const MAKING_PREVIEW = "Making the preview...";
export const NO_TAB = `The browser didn't open a new tab for the preview. Allow pop-ups for ${APP_NAME}, and click Preview again.`;
const NO_ANSWER =
  "The app didn't answer, so it isn't known whether the form was filed. Look at the bank line before you try again.";
/** Said before the click, since asking again never finds the first form again. */
const SECOND_FORM = "The first form may be in its folder already, and approving again makes a second one.";
const UNDO_FIRST = "To take the first one back, use Undo before you approve again.";
const READ_FIRST = "Use Read Again first.";
const NOT_ON_PAGE = "This bank line isn't on the page any more, so its form can't be filed from here.";
const HAS_RECEIPT = "This bank line has a receipt now, so it needs no form.";
const SAME = "Read again. Nothing on this card is different.";
const ASKS_NOW = "Read again. Say whether something was paid for.";

const COPY_HINT =
  "Copy to Empty Fields puts what you typed on one form into the fields of the others that are still empty.";
const FILING_ALL = "Filing one form after another...";

const PAID_BY: Record<FormPaidBy, string> = { card: "Card", cash: "Cash", transfer: "Transfer" };

/** The fields to type in, in the card's order. */
const TEXT_FIELDS = [
  { field: "items", label: "Items", hint: "What was bought" },
  { field: "purpose", label: "Purpose", hint: "What it was for" },
  { field: "attendees", label: "Attendees", hint: "Optional" },
] as const;
export type TextField = (typeof TEXT_FIELDS)[number]["field"];

/** A bank line a form is for. */
export interface FormLine extends FormLineName {
  /** Its name: "Example Books, 03.10.2026, €24.90". */
  what: string;
  /** Its month's key, for the page it is on. */
  month: string;
}

/** The bank line of a row on a month's page. A month tab is on its own year's finance sheet. */
export function formLineOf(row: { name: string; date: string; amount: string }, key: string, month: string): FormLine {
  const what = lineName({ ...row, vendor: row.name });
  return { year: Number(month.slice(0, 4)), key, what, month };
}

/** What the admin typed and picked. Null while the card's own stands. */
interface Typed {
  items: string;
  purpose: string;
  attendees: string | null;
  paidBy: FormPaidBy | null;
  /** The admin looked, and something was paid for. It holds for the card it was said on. */
  isPayment: boolean;
}

const NOTHING: Typed = { items: "", purpose: "", attendees: null, paidBy: null, isPayment: false };

/** `stoppedRun`: the server's sentence on an earlier run that stopped part-way, which nothing says again. */
export type ApproveEnd = Came & { stoppedRun?: string };

type Came =
  /** `problemId`, here and below: the problem to report. */
  | { is: "filed"; says: string; change: string; warnings: string[]; missed: string | null; problemId?: string }
  /** Nothing was written. `field`: what to change. */
  | { is: "refused"; message: string; field: FormField | null; problemId?: string }
  /** Something isn't as the card has it, so nothing was written. */
  | { is: "changed"; message: string }
  /** It stopped half way, or never answered: the form may be there. */
  | { is: "part"; message: string; done: string[]; left: string[]; change: string | null; problemId?: string };

interface Approval extends OneClick<ApproveEnd> {
  do: "approve";
}

/** Filing a form, or the undo of that, which takes its place. */
type FormClick = Approval | UndoClick<Approval>;

interface OneForm {
  line: FormLine;
  /** What was answered to "No receipt for this payment?"; null while the question stands. */
  kind: "lost" | "never" | null;
  /** The newest question about its card, by number. */
  n: number;
  asking: boolean;
  /** As the newest answer had it. */
  prepared: PreparedForm | null;
  /** Why it couldn't be read. */
  failure: string | null;
  /** With `failure`: the problem to report. */
  problemId?: string;
  /** What reading it again found. */
  found: string | null;
  typed: Typed;
  /** Why the last Preview or Approve came to nothing. */
  refusal: { message: string; field: FormField | null; problemId?: string } | null;
  /** The preview that is on its way, by number. */
  previewing: number | null;
  /** What an answer to it said of an earlier run. It stays beside the form, whatever comes of the next click. */
  stoppedRun: string | null;
  click: FormClick | null;
}

/** Where the focus can be moved. */
export type FormFocusAt = "title" | "end" | "step" | "undo" | FormField;

export interface FormsState {
  forms: Readonly<Record<string, OneForm>>;
  /** The page on screen; null for one that shows none of them. */
  page: ClickPage | null;
  /** What the last click came to, for a screen reader on any page. */
  said: string | null;
  /**
   * The lines with a form that may be in its folder and isn't on the line, by key, once for each such form. It outlives what
   * was typed: another form would still be a second one.
   */
  halfFiled: readonly string[];
  /** The bank lines that are ticked, by key. */
  ticks: readonly string[];
  /** The cards of several forms, on their month's page; null while there are none. */
  cards: { month: string; keys: readonly string[] } | null;
  /** Approve All is going: nothing on any card changes until it ends. */
  isAll: boolean;
  /** The last move of the focus, by number. */
  focus: { n: number; key: string; at: FormFocusAt } | null;
}

export const noForms: FormsState = {
  ...{ forms: {}, page: null, said: null, halfFiled: [], ticks: [], cards: null },
  ...{ isAll: false, focus: null },
};

export type FormsAction =
  | { type: "chose"; line: FormLine; kind: "lost" | "never" }
  | { type: "asked"; n: number; lines: readonly FormLine[] }
  | { type: "prepared"; n: number; forms: readonly PreparedForm[] }
  | { type: "prepare-failed"; n: number; message: string; problemId?: string }
  | { type: "typed"; key: string; field: TextField; text: string }
  | { type: "paid-by"; key: string; paidBy: FormPaidBy }
  | { type: "is-payment"; key: string; isPayment: boolean }
  | { type: "preview-sent"; key: string; n: number }
  /** `refused`: null once its tab has the PDF. */
  | { type: "preview-ended"; key: string; n: number; refused: FormRefused | null }
  | { type: "sent"; key: string; n: number }
  | { type: "answered"; n: number; end: ApproveEnd }
  /** `confirms`: the preview on screen was confirmed. Else it is only asked for. */
  | { type: "undo-sent"; key: string; n: number; confirms: boolean }
  | { type: "undo-answered"; n: number; answer: UndoAnswer }
  | { type: "undo-cancelled"; key: string }
  /** The line was closed on the page. */
  | { type: "line-closed"; key: string }
  /** What became of it was closed, with Close. */
  | { type: "put-away"; key: string }
  /** What was typed goes. Null: everywhere. */
  | { type: "discarded"; keys: readonly string[] | null }
  | { type: "ticked"; key: string }
  | { type: "cards-opened"; month: string; lines: readonly FormLine[] }
  | { type: "cards-closed" }
  /** What was typed on this one goes into the fields of the others that are still empty. */
  | { type: "copied"; key: string }
  | { type: "all"; isGoing: boolean }
  | { type: "page-shown"; page: ClickPage | null };

export function formsReducer(state: FormsState, action: FormsAction): FormsState {
  const { forms } = state;
  /** Changes one form; nothing when it isn't there. */
  const put = (key: string, over: Partial<OneForm>): FormsState => {
    const one = forms[key];
    return one === undefined ? state : { ...state, forms: { ...forms, [key]: { ...one, ...over } } };
  };
  switch (action.type) {
    case "chose": {
      const { line, kind } = action;
      return { ...state, forms: { ...forms, [line.key]: { ...(forms[line.key] ?? newForm(line)), kind } } };
    }
    case "asked": {
      const asked = action.lines.map((line) => {
        const one = forms[line.key] ?? newForm(line);
        return [
          line.key,
          { ...one, n: action.n, asking: true, failure: null, problemId: undefined, found: null },
        ] as const;
      });
      return { ...state, forms: { ...forms, ...Object.fromEntries(asked) } };
    }
    case "prepared":
      return action.forms.reduce((now, prepared) => withCard(now, action, prepared), state);
    case "prepare-failed": {
      const failed = Object.entries(forms).map(([key, one]) => {
        const isIts = one.asking && one.n === action.n;
        const { message: failure, problemId } = action;
        return [key, isIts ? { ...one, asking: false, failure, problemId } : one] as const;
      });
      return { ...state, forms: Object.fromEntries(failed) };
    }
    case "typed":
    case "paid-by":
    case "is-payment": {
      const one = forms[action.key];
      if (one === undefined || isLocked(state, one)) return state;
      const [field, value] = givenIn(action);
      const isOver = one.refusal !== null && (one.refusal.field === null || one.refusal.field === field);
      return put(action.key, { typed: { ...one.typed, [field]: value }, ...(isOver ? { refusal: null } : {}) });
    }
    case "preview-sent":
      return put(action.key, { previewing: action.n, refusal: null });
    case "preview-ended": {
      const { key, n, refused } = action;
      if (forms[key]?.previewing !== n) return state;
      if (refused === null) return put(key, { previewing: null });
      const field = refused.field ?? null;
      const refusal = { message: refused.error, field, problemId: refused.problemId };
      return moved(put(key, { previewing: null, refusal }), key, field ?? "end");
    }
    case "sent": {
      const one = forms[action.key];
      if (one === undefined || isSending(state)) return state;
      const { key: id, what, month } = one.line;
      const click: Approval = { do: "approve", n: action.n, id, what, month, end: null, elsewhere: false };
      // Between two of Approve All, what the last one came to is still being said.
      return { ...put(id, { click, refusal: null, found: null }), said: state.isAll ? state.said : null };
    }
    case "answered":
      return answered(state, action.n, action.end);
    case "undo-sent": {
      const { key, n, confirms } = action;
      const own = forms[key]?.click ?? null;
      const change = own?.do === "undo" ? own.change : changeOf(own);
      if (own === null || change === null || isSending(state)) return state;
      const [of, preview] = own.do === "undo" ? [own.of, confirms ? own.preview : null] : [own, null];
      const { id, what, month } = own;
      const click: FormClick = {
        ...{ id, what, month, n, do: "undo" },
        of,
        change,
        preview,
        end: null,
        elsewhere: false,
      };
      const sent = { ...put(key, { click }), said: null };
      return own.do === "undo" ? sent : moved(sent, key, "step");
    }
    case "undo-answered": {
      const { n, answer } = action;
      const one = sending(state);
      if (one?.click?.do !== "undo" || one.click.n !== n) return state;
      const { click, line } = one;
      const { end, preview = click.preview } = answer;
      const ended = { ...endedAs(state, click, end), preview };
      const said = end.is === "asks" && end.changed === null ? undoAsksWords(ended) : saidOf(ended);
      if (end.is !== "undone") return { ...put(line.key, { click: ended }), said };
      const undone = { ...put(line.key, { click: ended, prepared: null }), said };
      // Only the undo of that very form takes it away, and only a whole one.
      const isAway = click.of.end?.is === "part" && leftByUndo(end.done).length === 0;
      const at = isAway ? state.halfFiled.indexOf(line.key) : -1;
      return at === -1 ? undone : { ...undone, halfFiled: state.halfFiled.toSpliced(at, 1) };
    }
    case "undo-cancelled": {
      const { key } = action;
      const own = forms[key]?.click;
      if (own?.do !== "undo" || own.end === null || own.end.is === "undone") return state;
      return moved({ ...put(key, { click: own.of }), said: null }, key, "undo");
    }
    case "line-closed": {
      const one = forms[action.key];
      return one === undefined || stays(one) ? state : putDown(state, one);
    }
    case "put-away": {
      const one = forms[action.key];
      if (one === undefined || one.click?.end === null) return state;
      return putDown(state, one);
    }
    case "discarded": {
      const cards = action.keys === null ? null : state.cards;
      return (action.keys ?? Object.keys(forms)).reduce<FormsState>(
        (now, key) => {
          const one = now.forms[key];
          if (one === undefined) return now;
          if (!stays(one)) return without(now, key);
          return { ...now, forms: { ...now.forms, [key]: { ...one, typed: NOTHING, kind: null } } };
        },
        { ...state, cards },
      );
    }
    case "ticked": {
      const { ticks } = state;
      const { key } = action;
      return { ...state, ticks: ticks.includes(key) ? ticks.filter((k) => k !== key) : [...ticks, key] };
    }
    case "cards-opened": {
      const { month, lines } = action;
      const its = lines.map((line) => [line.key, { ...(forms[line.key] ?? newForm(line)), kind: "lost" }] as const);
      const keys = lines.map((line) => line.key);
      return { ...state, forms: { ...forms, ...Object.fromEntries(its) }, cards: { month, keys } };
    }
    case "cards-closed":
      return { ...state, cards: null };
    case "copied":
      return copied(state, action.key);
    case "all":
      return { ...state, isAll: action.isGoing };
    case "page-shown":
      return { ...state, page: action.page };
  }
}

/** The field that was filled in, picked or selected, and what with. */
function givenIn(action: Extract<FormsAction, { type: "typed" | "paid-by" | "is-payment" }>) {
  switch (action.type) {
    case "typed":
      return [action.field, action.text] as const;
    case "paid-by":
      return ["paidBy", action.paidBy] as const;
    case "is-payment":
      return ["isPayment", action.isPayment] as const;
  }
}

function newForm(line: FormLine): OneForm {
  return {
    line,
    kind: null,
    n: 0,
    asking: false,
    prepared: null,
    failure: null,
    found: null,
    typed: NOTHING,
    refusal: null,
    previewing: null,
    stoppedRun: null,
    click: null,
  };
}

function without(state: FormsState, key: string): FormsState {
  return { ...state, forms: Object.fromEntries(Object.entries(state.forms).filter(([k]) => k !== key)) };
}

/** What came of a form goes, and what was typed on one that isn't filed stays. */
function putDown(state: FormsState, one: OneForm): FormsState {
  if (isFiled(one.click)) return without(state, one.line.key);
  const now = { ...one, click: null, refusal: null, stoppedRun: null };
  return isTyped(now) ? { ...state, forms: { ...state.forms, [one.line.key]: now } } : without(state, one.line.key);
}

/** It is on its way, or came to something the admin has to look at, so it isn't lost when its line or the page is left. */
function stays({ click }: OneForm): boolean {
  return click !== null && (click.end === null || isUnfinished(click));
}

function moved(state: FormsState, key: string, at: FormFocusAt): FormsState {
  return { ...state, focus: { n: (state.focus?.n ?? 0) + 1, key, at } };
}

function withCard(
  state: FormsState,
  { n, forms }: Extract<FormsAction, { type: "prepared" }>,
  prepared: PreparedForm,
): FormsState {
  const { key } = prepared.line;
  const one = state.forms[key];
  if (one?.n !== n || !one.asking) return state;
  const isAgain = one.click?.end?.is === "changed";
  const now: OneForm = {
    ...one,
    asking: false,
    prepared,
    // The line may be another by now, so whoever looked at it looks again.
    typed: { ...one.typed, isPayment: false },
    found: isAgain ? difference(one.prepared?.card ?? null, prepared.card) : null,
    click: isAgain ? null : one.click,
  };
  const shown = { ...state, forms: { ...state.forms, [key]: now } };
  // With several, the focus stays on what is over them all.
  return forms.length === 1 ? moved(shown, key, "title") : shown;
}

/** What a card that was read again says that it didn't, by the names of its facts. */
function difference(before: FormCard | null, now: FormCard | null): string | null {
  if (before === null || now === null) return null;
  const was = new Map(factsOf(before).map(({ term, text }) => [term, text]));
  const others = factsOf(now).flatMap(({ term, text }) => (was.get(term) === text ? [] : [term]));
  if (others.length > 0) return `Read again. ${listed(others)} ${others.length === 1 ? "is" : "are"} different now.`;
  if (before.asksPayment === null && now.asksPayment !== null) return ASKS_NOW;
  return before.filesTo === now.filesTo ? SAME : "Read again. Where it files to is different now.";
}

function answered(state: FormsState, n: number, end: ApproveEnd): FormsState {
  const one = sending(state);
  if (one?.click?.do !== "approve" || one.click.n !== n) return state;
  const { line, click } = one;
  const ended = endedAs(state, click, end);
  const over: Partial<OneForm> = {
    click: end.is === "refused" ? null : ended,
    refusal: end.is === "refused" ? { message: end.message, field: end.field, problemId: end.problemId } : null,
    stoppedRun: end.stoppedRun ?? one.stoppedRun,
  };
  const now = {
    ...state,
    forms: { ...state.forms, [line.key]: { ...one, ...over } },
    halfFiled: end.is === "part" ? [...state.halfFiled, line.key] : state.halfFiled,
    said: saidOf(ended, end.stoppedRun),
  };
  if (end.is === "filed") return now;
  return moved(now, line.key, end.is === "refused" ? (end.field ?? "end") : "end");
}

/** What a screen reader hears. On the form's own page an alert says what went wrong, so this doesn't. */
function saidOf(ended: FormClick, stoppedRun: string | null = null): string | null {
  const { result, notes, alert } = endView(ended);
  const says = [result, ...notes, ended.elsewhere ? alert : null, stoppedRun].filter((s) => s !== null).join(" ");
  return says === "" ? null : `${ended.what}: ${says}`;
}

/** The form that is on its way to be filed or undone. */
function sending({ forms }: FormsState): OneForm | null {
  return Object.values(forms).find(({ click }) => click !== null && click.end === null) ?? null;
}

function isSending(state: FormsState): boolean {
  return sending(state) !== null;
}

/** What a form that is on its way says to whatever else has to wait for it; null when none is. */
export function formSending(state: FormsState): string | null {
  return isSending(state) || state.isAll ? CLICK_GOING : null;
}

/** While its own click or Approve All is on its way, or its undo is open, nothing on the card changes. */
function isLocked({ isAll }: FormsState, { click }: OneForm): boolean {
  return isAll || (click !== null && (click.end === null || (click.do === "undo" && click.end.is !== "undone")));
}

/** An earlier form of its line may be in its folder, so another one is a second. */
function mayBeThere({ halfFiled }: FormsState, { line }: OneForm): boolean {
  return halfFiled.includes(line.key);
}

/** The Change that an undo of this takes back. */
function changeOf(click: FormClick | null): string | null {
  if (click?.do !== "approve") return null;
  return click.end?.is === "filed" || click.end?.is === "part" ? click.end.change : null;
}

function isFiled(click: FormClick | null): boolean {
  const filing = click?.do === "undo" && click.end?.is !== "undone" ? click.of : click;
  return filing?.do === "approve" && filing.end?.is === "filed";
}

/** There is something left for the admin to look at, so closing its line doesn't lose it. */
function isUnfinished(click: FormClick): boolean {
  const { end } = click;
  if (click.do === "undo") {
    if (end?.is === "undone") return leftByUndo(end.done).length > 0;
    return (end?.is === "failed" && end.unsure) || isUnfinished(click.of);
  }
  return end?.is === "part" || (end?.is === "filed" && end.missed !== null);
}

/** Whether something typed on it would be lost. */
function isTyped({ typed, click }: OneForm): boolean {
  if (isFiled(click) || (click !== null && click.end === null)) return false;
  const { items, purpose, attendees, paidBy, isPayment } = typed;
  return items.trim() !== "" || purpose.trim() !== "" || attendees !== null || paidBy !== null || isPayment;
}

// --- What the screen shows ---

export interface FieldView {
  field: TextField;
  label: string;
  hint: string;
  value: string;
  refusal: string | null;
}

export interface CardView {
  filesTo: string;
  facts: { term: string; text: string }[];
  /** Sentences to read before the form is made. */
  says: string[];
  /** The question whether something was paid for, and whether its box is selected; null where that is known. */
  asksPayment: { says: string; on: boolean } | null;
  /** Null when the bank says how it was paid. */
  paidBy: { choices: { value: FormPaidBy; label: string; on: boolean }[]; refusal: string | null } | null;
  fields: FieldView[];
  /** Nothing on it changes now. */
  locked: boolean;
  /** `inert`: a click does nothing for now, but the button keeps the focus. */
  approve: { inert: boolean };
  preview: { inert: boolean };
  /** Why they can't be used. */
  why: string | null;
  /** What approving again would do. */
  second: string | null;
  /** While the preview is made. */
  previewing: string | null;
  /** Copy to Empty Fields; null where there is no other card. */
  copy: { inert: boolean } | null;
}

/** How filing it, or the undo, goes and how it ended. */
interface EndView {
  progress: string | null;
  /** What went wrong. */
  alert: string | null;
  /** With it: the problem to report, when something failed. */
  alertReport?: string;
  /** What it did. */
  result: string | null;
  /** What the form left out. */
  notes: string[];
  /** What is done and what isn't, or what an undo kept or missed. */
  lists: ChangeList[];
}

export interface FormView extends EndView {
  key: string;
  what: string;
  /** While its card is asked for. */
  reading: string | null;
  /** Why its card couldn't be read, with Try Again. */
  problem: string | null;
  /** With it: the problem to report. */
  problemReport?: string;
  /** Why the line can have no form. */
  noForm: string | null;
  /** What was typed for a form that can't be made any more, for the admin to copy. */
  typed: { term: string; text: string }[];
  card: CardView | null;
  /** What reading it again found; "" for nothing. */
  found: string;
  /** That an earlier run stopped part-way. */
  stoppedRun: string | null;
  /** Something changed since: the card has to be read again. */
  readAgain: boolean;
  /** Undo..., for a form that is in. */
  undo: { inert: boolean; why: string | null } | null;
  /** The open undo. */
  step: UndoStepNow | null;
  /** A form by itself can be closed: nothing came of it that has to be seen. */
  cancels: boolean;
  /** Counts the ends of its clicks: the focus goes to a new one when the button that had it is gone. */
  ended: number | null;
  focus: { n: number; at: FormFocusAt } | null;
}

/** What stands under an opened bank line that has no receipt, or whose form was made. */
export interface LineFormView {
  /** "No receipt for this payment?"; null once a form is filed. */
  ask: { lost: boolean; never: boolean; neverSays: string | null } | null;
  form: FormView | null;
  /** Its Approve or its undo is the one primary button. */
  hasPrimary: boolean;
}

/** `noReceipt`: the line has none. Null: there is nothing to ask and nothing to tell. */
export function lineFormOf(
  state: FormsState,
  key: string,
  { held, noReceipt }: { held: string | null; noReceipt: boolean },
): LineFormView | null {
  const one = state.forms[key];
  const click = one?.click ?? null;
  const hasForm = one !== undefined && (one.kind === "lost" || click !== null);
  if (!noReceipt && !hasForm) return null;
  const kind = one?.kind ?? null;
  const made = hasForm ? formView(state, one, held) : null;
  // It got one some other way while its form was being filled in. After a click, the page may only be older than that.
  const form =
    made !== null && !noReceipt && click === null
      ? { ...made, card: null, noForm: HAS_RECEIPT, typed: typedWords(one!) }
      : made;
  const isAsked = noReceipt && !isFiled(click);
  return {
    ask: isAsked
      ? { lost: kind === "lost", never: kind === "never", neverSays: kind === "never" ? FORM_WORDS.neverSays : null }
      : null,
    form,
    hasPrimary: form !== null && (form.card !== null || form.step !== null),
  };
}

export function formView(state: FormsState, one: OneForm, held: string | null): FormView {
  const { line, click, prepared, asking, failure, refusal, found } = one;
  const step = click?.do === "undo" ? undoStep(click) : null;
  const end = click === null ? NO_END : endView(click);
  const noForm = prepared !== null && prepared.card === null ? prepared.why : null;
  const isOver = isFiled(click) || step !== null;
  const change = changeOf(click);
  // What is on its way says so itself, so the others only wait.
  const isBusy = formSending(state) !== null;
  const why = isBusy ? null : held;
  return {
    ...end,
    ...(end.alert === null && refusal !== null && refusal.field === null
      ? { alert: refusal.message, alertReport: refusal.problemId }
      : {}),
    key: line.key,
    what: line.what,
    reading: asking ? READING : null,
    problem: failure,
    problemReport: failure === null ? undefined : one.problemId,
    noForm: isOver ? null : noForm,
    typed: noForm !== null && !isOver ? typedWords(one) : [],
    card: isOver || prepared === null || prepared.card === null ? null : cardView(state, one, prepared.card, held),
    found: found ?? "",
    stoppedRun: one.stoppedRun,
    readAgain: click?.end?.is === "changed" && !asking,
    undo:
      change === null
        ? null
        : { inert: isBusy || held !== null, why: why === null ? null : `Undo is unavailable. ${why}` },
    step: step && undoStepNow(step, why, isBusy),
    cancels: !isOver && !stays(one),
    ended: click?.end ? click.n : null,
    focus: state.focus?.key === line.key ? { n: state.focus.n, at: state.focus.at } : null,
  };
}

function cardView(state: FormsState, one: OneForm, card: FormCard, held: string | null): CardView {
  const { typed, refusal, previewing, click } = one;
  const refusalOf = (field: FormField) => (refusal?.field === field ? refusal.message : null);
  const isGoing = click !== null && click.end === null;
  const isBusy = formSending(state) !== null;
  const missing = missingOf(typed, card);
  const why = isGoing
    ? null
    : click?.end?.is === "changed"
      ? READ_FIRST
      : (missing ?? (held === null || isBusy ? null : `Approve is unavailable. ${held}`));
  const value = { ...typed, attendees: typed.attendees ?? card.attendees };
  return {
    filesTo: card.filesTo,
    facts: factsOf(card),
    says: card.says,
    asksPayment: card.asksPayment === null ? null : { says: card.asksPayment, on: typed.isPayment },
    paidBy:
      card.paidBy === null
        ? {
            choices: (Object.keys(PAID_BY) as FormPaidBy[]).map((value) => ({
              ...{ value, label: PAID_BY[value], on: typed.paidBy === value },
            })),
            refusal: refusalOf("paidBy"),
          }
        : null,
    fields: TEXT_FIELDS.map((f) => ({ ...f, value: value[f.field], refusal: refusalOf(f.field) })),
    locked: isLocked(state, one),
    approve: { inert: isBusy || why !== null || one.asking },
    preview: { inert: isGoing || state.isAll || missing !== null || previewing !== null },
    copy: copyView(state, one),
    why,
    second:
      mayBeThere(state, one) && !isGoing
        ? [SECOND_FORM, changeOf(click) && UNDO_FIRST].filter(Boolean).join(" ")
        : null,
    previewing: previewing === null ? null : MAKING_PREVIEW,
  };
}

// --- Several at once ---

/** The month's bank lines that can be ticked, in the page's order, also those in a fold that is closed. */
export function linesToTick({ gaps, folds }: Pick<MonthPageView, "gaps" | "folds">, month: string): FormLine[] {
  const rows = [...gaps, ...folds.flatMap((fold) => fold.rows)];
  return rows.flatMap((row) => (row.tick ? [formLineOf(row, row.lineKey!, month)] : []));
}

/** The bar under the month's bank lines that makes the ticked ones' forms. */
export interface MakeBarView {
  says: string;
  label: string;
  inert: boolean;
  isPrimary: boolean;
}

/** `rows`: those with a tick on the page, by key. `lineOpen`: an opened line has the page's primary button. */
export function makeBar(state: FormsState, rows: readonly string[], lineOpen: boolean): MakeBarView | null {
  if (rows.length === 0) return null;
  const n = rows.filter((key) => state.ticks.includes(key)).length;
  return {
    says: n === 0 ? "Tick the lines whose receipt is lost." : `${n} ${n === 1 ? "line" : "lines"} ticked.`,
    label: n === 0 ? "Make Forms" : n === 1 ? "Make a Form for 1 Line" : `Make Forms for ${n} Lines`,
    inert: n === 0,
    isPrimary: n > 0 && !lineOpen,
  };
}

export interface FormCardsView {
  /** How many there are, and how many are filed. */
  says: string;
  /** What Copy to Empty Fields does. */
  hint: string | null;
  reading: string | null;
  /** Why the cards couldn't be read, with Try Again. */
  problem: string | null;
  /** With it: the problem to report. */
  problemReport?: string;
  /** The lines that can have no form. */
  apart: { key: string; what: string; why: string; typed: { term: string; text: string }[] }[];
  /** In the page's order. */
  cards: FormView[];
  /** There is one card, so its Approve is the primary button. */
  isOne: boolean;
  /** Approve All; null when there is one card, or none left for it. */
  all: { inert: boolean; why: string | null } | null;
  /** What Approve All leaves out. */
  note: string | null;
  /** Closes the cards. */
  back: string;
}

/** The cards on this month's page, while there are any. `name`: the month's. */
export function formCards(
  state: FormsState,
  { month, name, held }: { month: string; name: string; held: string | null },
): FormCardsView | null {
  if (state.cards?.month !== month) return null;
  const all = inCards(state);
  const without = all.filter((one) => one.prepared === null && one.click === null);
  const apart = all.filter((one) => one.prepared?.card === null && one.click === null);
  const shown = all.filter((one) => !without.includes(one) && !apart.includes(one));
  const filed = shown.filter((one) => isFiled(one.click)).length;
  const left = forAll(state, shown);
  const halfWay = shown.filter((one) => !isFiled(one.click) && mayBeThere(state, one)).length;
  const isReading = without.some((one) => one.asking);
  return {
    says: without.length > 0 ? "" : countWords(shown.length, filed),
    hint: shown.length > 1 && filed < shown.length ? COPY_HINT : null,
    reading: isReading ? `Reading ${without.length === 1 ? "the bank line" : `${without.length} bank lines`}...` : null,
    problem: isReading ? null : (without[0]?.failure ?? null),
    problemReport: isReading ? undefined : without[0]?.problemId,
    apart: apart.map((one) => ({
      ...{ key: one.line.key, what: one.line.what, why: one.prepared!.why!, typed: typedWords(one) },
    })),
    cards: shown.map((one) => formView(state, one, held)),
    isOne: shown.length === 1,
    all: shown.length > 1 && left.length > 0 ? allView(state, left, held) : null,
    note:
      halfWay === 0 || left.length === 0 || shown.length === 1
        ? null
        : `Approve All leaves out ${formsOf(halfWay)} that may be in ${halfWay === 1 ? "its" : "their"} folder already. Approve ${halfWay === 1 ? "it" : "each"} by itself.`,
    back: `Back to ${name}`,
  };
}

function inCards({ cards, forms }: FormsState): OneForm[] {
  return (cards?.keys ?? []).flatMap((key) => forms[key] ?? []);
}

/** Those Approve All sends: not one that may be there already, since another click makes a second form. */
function forAll(state: FormsState, forms: readonly OneForm[]): OneForm[] {
  return forms.filter((one) => one.prepared?.card && !isFiled(one.click) && !mayBeThere(state, one));
}

function allView(state: FormsState, left: readonly OneForm[], held: string | null): NonNullable<FormCardsView["all"]> {
  if (state.isAll) return { inert: true, why: FILING_ALL };
  if (formSending(state) !== null) return { inert: true, why: null };
  const unready = left.filter((one) => formSends(state, one.line.key, null) === null).length;
  if (unready > 0) {
    const why = `${formsOf(unready)} ${unready === 1 ? "isn't ready yet, and says why." : "aren't ready yet, and say why."}`;
    return { inert: true, why };
  }
  return { inert: held !== null, why: held === null ? null : `Approve All is unavailable. ${held}` };
}

const formsOf = (n: number): string => `${n} ${n === 1 ? "form" : "forms"}`;

function countWords(all: number, filed: number): string {
  if (all === 0) return "There is no form to make.";
  if (filed === 0) return `${formsOf(all)} to make.`;
  if (filed === all && all === 1) return "The form is filed.";
  if (filed === all) return `${all === 2 ? "Both" : `All ${all}`} forms are filed.`;
  return `${filed} of ${formsOf(all)} ${filed === 1 ? "is" : "are"} filed.`;
}

/** What Approve All sends, in order; null while it can't be used. */
export function allSends(state: FormsState, held: string | null): { key: string; body: FileFormBody }[] | null {
  const sends = forAll(state, inCards(state)).map(({ line: { key } }) => ({ key, body: formSends(state, key, held) }));
  const ready = sends.flatMap(({ key, body }) => (body === null ? [] : [{ key, body }]));
  return ready.length === 0 || ready.length < sends.length ? null : ready;
}

/** What one card's words fill on another: only fields that are empty. Null when nothing. Never how or that it was paid. */
function filledFrom(state: FormsState, from: OneForm, one: OneForm): Typed | null {
  if (one === from || !one.prepared?.card || isFiled(one.click) || isLocked(state, one)) return null;
  const { typed } = one;
  const fill = (its: string, given: string): string => (its.trim() === "" && given.trim() !== "" ? given : its);
  // Attendees can start with the Settings' words, and then the field isn't empty.
  const attendees = typed.attendees ?? one.prepared.card.attendees;
  const filled = fill(attendees, from.typed.attendees ?? "");
  const now: Typed = {
    ...typed,
    items: fill(typed.items, from.typed.items),
    purpose: fill(typed.purpose, from.typed.purpose),
    attendees: filled === attendees ? typed.attendees : filled,
  };
  return JSON.stringify(now) === JSON.stringify(typed) ? null : now;
}

function copyView(state: FormsState, one: OneForm): CardView["copy"] {
  const others = inCards(state);
  if (!others.includes(one) || others.filter((o) => o.prepared?.card).length < 2) return null;
  return { inert: !others.some((other) => filledFrom(state, one, other) !== null) };
}

function copied(state: FormsState, key: string): FormsState {
  const from = state.forms[key];
  if (from === undefined) return state;
  const filled = inCards(state).flatMap((one) => {
    const typed = filledFrom(state, from, one);
    return typed === null ? [] : [[one.line.key, { ...one, typed, refusal: null }] as const];
  });
  if (filled.length === 0) return state;
  return {
    ...state,
    forms: { ...state.forms, ...Object.fromEntries(filled) },
    said: `Copied to ${filled.length} other ${filled.length === 1 ? "form" : "forms"}.`,
  };
}

// --- A card's words ---

/** What the form says whatever is typed. */
function factsOf({ fixed, paidBy }: FormCard): { term: string; text: string }[] {
  const { date, purchasedFrom, amount, signer, signedOn } = fixed;
  return [
    { term: "Date of Transaction", text: date },
    { term: "Purchased From", text: purchasedFrom },
    { term: "Amount", text: amount },
    ...(paidBy === null ? [] : [{ term: FORM_WORDS.paidBy, text: PAID_BY[paidBy] }]),
    { term: "Signed By", text: `${signer}, ${signedOn}` },
  ];
}

/** What the form still needs, in words; null when it has it all. */
function missingOf({ items, purpose, paidBy, isPayment }: Typed, card: FormCard): string | null {
  const empty = [items.trim() === "" && "Items", purpose.trim() === "" && "Purpose"].filter((name) => name !== false);
  const says = [
    ...(card.asksPayment === null || isPayment ? [] : ["Say whether something was paid for."]),
    ...(empty.length === 0 ? [] : [`Fill in ${listed(empty)} first.`]),
    ...(card.paidBy === null && paidBy === null ? ["Select how it was paid."] : []),
  ];
  return says.length === 0 ? null : says.join(" ");
}

function typedWords({ typed }: OneForm): { term: string; text: string }[] {
  return TEXT_FIELDS.flatMap(({ field, label }) => {
    const text = (typed[field] ?? "").trim();
    return text === "" ? [] : [{ term: label, text }];
  });
}

function listed(names: readonly string[]): string {
  return names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

const NO_END: EndView = { progress: null, alert: null, result: null, notes: [], lists: [] };

function endView(click: FormClick): EndView {
  if (click.do === "undo") return undoEndView(click);
  const { end } = click;
  switch (end?.is) {
    case undefined:
      return { ...NO_END, progress: FILING };
    case "filed":
      return {
        ...NO_END,
        ...{ result: end!.says, notes: end!.warnings, alert: end!.missed },
        alertReport: end!.missed === null ? undefined : end!.problemId,
      };
    case "part":
      return { ...NO_END, alert: end!.message, alertReport: end!.problemId, lists: partLists(end!) };
    default:
      return { ...NO_END, alert: end!.message };
  }
}

function partLists({ done, left }: { done: string[]; left: string[] }): ChangeList[] {
  const list = (heading: string, says: string[]): ChangeList[] =>
    says.length === 0 ? [] : [{ heading, lines: says.map((what) => ({ what, note: null })) }];
  return [...list(FORM_WORDS.done, done), ...list(FORM_WORDS.left, left)];
}

function undoEndView(click: UndoClick<Approval>): EndView {
  const { end } = click;
  switch (end?.is) {
    case undefined:
      return { ...NO_END, progress: undoProgress(click) };
    case "asks":
      return { ...NO_END, alert: end!.changed };
    case "undone":
      return { ...NO_END, result: `${end!.done.summary}.`, lists: leftByUndo(end!.done) };
    case "failed":
      return { ...NO_END, alert: end!.message, alertReport: end!.problemId };
  }
}

/** What is going on, and how it ended, for a screen reader on any page. */
export function formsStatus(state: FormsState): string | null {
  const click = sending(state)?.click ?? null;
  const progress = click === null ? null : click.do === "undo" ? undoProgress(click) : `${click.what}: ${FILING}`;
  const isPreviewing = Object.values(state.forms).some((one) => one.previewing !== null);
  return [state.said, progress, isPreviewing && MAKING_PREVIEW].filter(Boolean).join(" ") || null;
}

/** A form whose line isn't open on its month's page, for the page to tell of at its top. */
export interface FormApart extends EndView {
  id: string;
  what: string;
  /** What was typed for a line that isn't on the page any more: Close discards it. Empty for any other. */
  typed: { term: string; text: string }[];
  /** As FormView's. */
  stoppedRun: string | null;
  closes: boolean;
  /** Close discards what was typed, and so asks first. */
  discards: boolean;
  ended: number | null;
}

/** `opened`: the lines that are open. `onPage`: whether the page has a line. */
export function formsApart(
  state: FormsState,
  { month, opened, onPage }: { month: string; opened: readonly string[]; onPage: (key: string) => boolean },
): FormApart[] {
  return Object.values(state.forms).flatMap((one): FormApart[] => {
    const { line, click, refusal } = one;
    if (line.month !== month || opened.includes(line.key)) return [];
    // An undo that waits for its confirm has nothing to tell there.
    const end = click === null || (click.do === "undo" && click.end?.is === "asks") ? NO_END : endView(click);
    const isGone = !onPage(line.key) && isTyped(one);
    const alert = end.alert ?? (isGone ? NOT_ON_PAGE : (refusal?.message ?? null));
    const alertReport = end.alert !== null ? end.alertReport : isGone ? undefined : refusal?.problemId;
    if (end.progress === null && alert === null && end.result === null) return [];
    return [
      {
        ...end,
        alert,
        alertReport,
        id: line.key,
        what: line.what,
        typed: isGone ? typedWords(one) : [],
        stoppedRun: one.stoppedRun,
        closes: end.progress === null,
        discards: isGone,
        ended: click?.end ? click.n : null,
      },
    ];
  });
}

/** What to ask before what was typed goes; null when nothing would be lost. `keys`: only on these forms. */
export function discardAsks(
  { forms }: FormsState,
  keys: readonly string[] | null,
): { title: string; says: string } | null {
  const typed = Object.values(forms).filter((one) => isTyped(one) && (keys === null || keys.includes(one.line.key)));
  if (typed.length === 0) return null;
  const [of, it] =
    typed.length === 1 ? [`the form of ${typed[0]!.line.what}`, "It"] : [`${typed.length} forms`, "They"];
  const isnt = typed.length === 1 ? "isn't" : "aren't";
  return { title: "Discard What You Typed?", says: `You typed something on ${of}. ${it} ${isnt} filed yet.` };
}

/** The question before what was typed goes. */
export interface DiscardQuestion {
  title: string;
  says: string;
  /** Discard, or keep it. */
  answer: (discard: boolean) => void;
}

/** What the page shows and does (useForms.ts). Here, so that a test on Node can give a page none. */
export interface FormClicks {
  /** For each way to Report a Problem. */
  links: StuckPanelLinks;
  /** What stands under an opened bank line. */
  line: (key: string, noReceipt: boolean) => LineFormView | null;
  apart: (at: Parameters<typeof formsApart>[1]) => ReturnType<typeof formsApart>;
  choose: (line: FormLine, kind: "lost" | "never") => void;
  /** Reads a line's card again, with what was typed kept. */
  readAgain: (key: string) => void;
  type: (key: string, field: TextField, text: string) => void;
  pickPaidBy: (key: string, paidBy: FormPaidBy) => void;
  /** That something was paid for, or not said any more. */
  sayPayment: (key: string, isPayment: boolean) => void;
  preview: (key: string) => void;
  approve: (key: string) => void;
  /** Undo..., which only looks, or the open undo's button. */
  undo: (key: string) => void;
  cancelUndo: (key: string) => void;
  /** Closes a form, and asks first when something is typed on it. */
  cancel: (key: string) => void;
  /** The line was closed on the page. */
  closed: (key: string) => void;
  /** What became of it was closed. */
  putAway: (key: string) => void;
  /** The page on screen; null once it isn't. */
  pageShown: (page: ClickPage | null) => void;
  /** Goes on with leaving the page, and asks first when something is typed on it. */
  leave: (then: () => void) => void;
  question: DiscardQuestion | null;
  isTicked: (key: string) => boolean;
  tick: (key: string) => void;
  /** The bar that makes the ticked lines' forms. */
  bar: (rows: readonly string[], lineOpen: boolean) => MakeBarView | null;
  /** Makes the forms of those of these lines that are ticked. */
  makeForms: (lines: readonly FormLine[], month: string) => void;
  /** The cards of several forms on this month's page. */
  cards: (month: string, name: string) => FormCardsView | null;
  /** Asks for the cards that couldn't be read once more. */
  readCardsAgain: () => void;
  /** Copy to Empty Fields. */
  copy: (key: string) => void;
  approveAll: () => void;
  /** Closes the cards, and asks first when something is typed on one. */
  closeCards: () => void;
}

// --- What is sent, and what the answers mean ---

function bodyOf({ line: { year, key }, typed }: OneForm, card: FormCard): FormBody {
  const { items, purpose, paidBy, isPayment } = typed;
  const attendees = typed.attendees ?? card.attendees;
  return {
    ...{ line: { year, key }, items, purpose, attendees },
    ...(card.paidBy === null && paidBy ? { paidBy } : {}),
    ...(card.asksPayment !== null && isPayment ? { isPayment } : {}),
  };
}

/** What Preview sends; null while it can't be used. */
export function previewSends(state: FormsState, key: string): FormBody | null {
  const one = state.forms[key];
  if (!one?.prepared?.card || cardView(state, one, one.prepared.card, null).preview.inert) return null;
  return bodyOf(one, one.prepared.card);
}

/** What Approve sends; null while it can't be used. */
export function formSends(state: FormsState, key: string, held: string | null): FileFormBody | null {
  const one = state.forms[key];
  if (!one?.prepared?.card || isFiled(one.click) || isLocked(state, one)) return null;
  const { card } = one.prepared;
  if (cardView(state, one, card, held).approve.inert) return null;
  return { ...bodyOf(one, card), mark: card.mark };
}

/** What the server's answer to Approve means. */
export function filedAs(body: FormFiled | FormNotFiled, status: number): ApproveEnd {
  const { stoppedRun } = body;
  return { ...cameOf(body, status), ...(stoppedRun === undefined ? {} : { stoppedRun }) };
}

function cameOf(body: FormFiled | FormNotFiled, status: number): Came {
  if (!("error" in body)) {
    const { says, change, warnings, missed = null, problemId } = body;
    return { is: "filed", says, change, warnings, missed, problemId };
  }
  const { error: message, field = null, runGoing, done = [], left, change = null, problemId } = body;
  if (left !== undefined) return { is: "part", message, done, left, change, problemId };
  if (status === 409 && !runGoing) return { is: "changed", message };
  return { is: "refused", message, field, problemId };
}

/** The app didn't answer, and the form may have been filed all the same. */
export const FORM_UNANSWERED: ApproveEnd = { is: "part", message: NO_ANSWER, done: [], left: [], change: null };

/** What to read again after an answer. */
export function readsAfterForm({ is }: ApproveEnd): { months: boolean; lock: boolean } {
  return { months: is === "filed" || is === "part", lock: is !== "filed" };
}

/** What Undo..., or the open undo's button, sends; null while there is nothing to send. */
export function formUndoes(
  state: FormsState,
  key: string,
  held: string | null,
): { send: UndoSend; confirms: boolean } | null {
  const own = state.forms[key]?.click ?? null;
  if (own === null || held !== null || formSending(state) !== null) return null;
  if (own.do === "approve") {
    const change = changeOf(own);
    return change === null ? null : { send: undoSend(change, null), confirms: false };
  }
  const { change, preview, end } = own;
  if (end?.is === "undone") return null;
  if (preview === null) return { send: undoSend(change, null), confirms: false };
  return preview.confirm === null ? null : { send: undoSend(change, preview.digest), confirms: true };
}
