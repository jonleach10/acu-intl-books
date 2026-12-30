// The Cash page's card for the bank's cash withdrawals that aren't on the Cash tab, pure: which are selected, how each one's
// amount splits, what the balance is after adding them, what the click sends and how it ended, with its undo. The server
// says what waits (src/app/server/cash-waiting.ts). No DOM types here, so the tests run it on Node.
//
// - One whose card fee no bank file says needs the cash typed first. It can't be selected before.
// - One that a line on the Cash tab may be already isn't selected by itself.
// - What was typed and selected goes by the withdrawal, so a read again keeps it for those that still wait.

import { formatMoneyIn, tryParseMoneyIn } from "../../shared/program-format";
import type { CashAddBody, CashAdded, CashNotAdded, CashWaiting, CashWaitingLine } from "../api";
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
import { CLICK_GOING, type OneClick } from "./clicks";
import type { ChangeList } from "./undo-view";

export const CASH_CARD_WORDS = {
  title: "Not on the Cash Tab Yet",
  lede: "The bank has these cash withdrawals, and the Cash tab doesn't. Adding one puts it there, with its card fee.",
  columns: { select: "Select", date: "Date", amount: "Withdrawn", cash: "Cash", fee: "Card Fee" },
  noFee: "None",
  unknown: "Not known",
  howMuch: "How Much Was Cash",
  hint: "No bank file says the card fee. Enter the cash, and the rest is the fee.",
  now: "Balance Now",
  after: "Balance After",
  undo: "Undo...",
  noneSelected: "No withdrawal is selected.",
} as const;

const ADDING = "Adding the cash withdrawals...";
const NO_ANSWER =
  "The app didn't answer, so it isn't known whether the withdrawals were added. Click Read Again before you try again.";

type AddEnd =
  /** `missed`: what isn't in, though every line is. */
  | { is: "done"; says: string; change: string | null; missed: string | null; problemId?: string }
  /** `change`: some of the lines are in, and undo takes them back. */
  | { is: "failed"; message: string; problemId?: string; change: string | null };

interface Adding extends OneClick<AddEnd> {
  do: "add";
}
type CashClick = Adding | UndoClick<Adding>;

export interface CashCardState {
  waiting: CashWaiting | null;
  /** Why the newest read failed. What was read before stays. */
  failure: { message: string; problemId?: string } | null;
  /** By a line's ID: what the admin selected or cleared, and what they typed for the cash. */
  chosen: Readonly<Record<string, boolean>>;
  typed: Readonly<Record<string, string>>;
  click: CashClick | null;
  /** Whether the Cash page is on screen. */
  isShown: boolean;
}

export const noCashCard: CashCardState = {
  ...{ waiting: null, failure: null, chosen: {}, typed: {}, click: null },
  isShown: false,
};

export type CashCardAction =
  | { type: "read"; waiting: CashWaiting }
  | { type: "read-failed"; message: string; problemId?: string }
  | { type: "selected"; id: string; on: boolean }
  | { type: "typed"; id: string; text: string }
  | { type: "sent"; n: number }
  | { type: "answered"; n: number; end: AddEnd }
  | { type: "undo-sent"; n: number; confirms: boolean }
  | { type: "undo-answered"; n: number; answer: UndoAnswer }
  | { type: "undo-cancelled" }
  | { type: "page"; isShown: boolean };

/** What every click here is of. */
const OF = { id: "cash", what: "Cash withdrawals", month: null, elsewhere: false } as const;

export function cashCardReducer(state: CashCardState, action: CashCardAction): CashCardState {
  const { click } = state;
  switch (action.type) {
    case "read": {
      const { waiting } = action;
      const ids = new Set(waiting.state === "ready" ? waiting.lines.map((l) => l.id) : []);
      const still = <T>(by: Readonly<Record<string, T>>) =>
        Object.fromEntries(Object.entries(by).filter(([id]) => ids.has(id)));
      return { ...state, waiting, failure: null, chosen: still(state.chosen), typed: still(state.typed) };
    }
    case "read-failed": {
      const { message, problemId } = action;
      return { ...state, failure: { message, problemId } };
    }
    case "selected":
      return isGoing(state) ? state : { ...state, chosen: { ...state.chosen, [action.id]: action.on } };
    case "typed":
      return isGoing(state) ? state : { ...state, typed: { ...state.typed, [action.id]: action.text } };
    case "sent":
      return { ...state, click: { ...OF, do: "add", n: action.n, end: null } };
    case "answered":
      if (click?.n !== action.n || click.do !== "add") return state;
      return { ...state, click: { ...click, end: action.end, elsewhere: !state.isShown } };
    case "undo-sent": {
      const { n, confirms } = action;
      if (click?.do === "undo") {
        const preview = confirms ? click.preview : null;
        return { ...state, click: { ...click, n, end: null, preview } };
      }
      const change = changeOf(click);
      if (click === null || change === null) return state;
      return { ...state, click: { ...OF, do: "undo", n, end: null, of: click, change, preview: null } };
    }
    case "undo-answered": {
      if (click?.n !== action.n || click.do !== "undo") return state;
      const { end, preview = click.preview } = action.answer;
      return { ...state, click: { ...click, end, preview, elsewhere: !state.isShown } };
    }
    case "undo-cancelled":
      return click?.do === "undo" && click.end !== null ? { ...state, click: click.of } : state;
    case "page": {
      const { isShown } = action;
      // What went well has been read by the time the page is left. What went wrong stays.
      const { end } = click ?? {};
      const isOver = !isShown && (end?.is === "undone" || (end?.is === "done" && end.missed === null));
      return { ...state, isShown, click: isOver ? null : click };
    }
  }
}

const isGoing = ({ click }: CashCardState): boolean => click !== null && click.end === null;

/** What a click that is on its way says to whatever else has to wait for it; null when none is. */
export const cashSending = (state: CashCardState): string | null => (isGoing(state) ? CLICK_GOING : null);

function changeOf(click: CashClick | null): string | null {
  return click?.do === "add" && click.end !== null ? click.end.change : null;
}

export interface CashRowView {
  id: string;
  date: string;
  amount: string;
  /** `null` where the field takes its place. */
  cash: string | null;
  fee: string;
  /** For one whose card fee isn't known. */
  field: { text: string; hint: string; refusal: string | null } | null;
  selected: boolean;
  /** It can't be selected before its cash is typed. */
  waits: boolean;
  /** What the admin has to know before they select it. */
  note: string | null;
}

export interface CashCardView {
  rows: CashRowView[];
  /** Of each Cash tab that a line goes on, now and once the selected ones are added. */
  balances: { label: string; amount: string }[];
  /** Sentences: what can't be added, or why nothing can. */
  notes: string[];
  failure: CashCardState["failure"];
  /** Null when no withdrawal waits. */
  add: { label: string; inert: boolean; why: string | null } | null;
  progress: string | null;
  alert: string | null;
  alertReport?: string;
  result: string | null;
  /** What an undo kept or missed. */
  lists: ChangeList[];
  undo: { inert: boolean } | null;
  step: UndoStepNow | null;
  /** Counts the ends of its clicks. */
  ended: number | null;
}

/** Null when nothing waits and there is nothing to tell. `held`: why nothing can be changed now. */
export function cashCard(state: CashCardState, held: string | null): CashCardView | null {
  const { waiting, failure, click } = state;
  if (waiting === null) return failure === null ? null : { ...EMPTY, failure };
  const ended = endView(click);
  const going = isGoing(state);
  const step = click?.do === "undo" ? undoStep(click) : null;
  const card: CashCardView = {
    ...EMPTY,
    ...ended,
    failure,
    undo: changeOf(click) === null ? null : { inert: held !== null },
    step: step && undoStepNow(step, held, going),
  };
  if (waiting.state === "refused") return { ...card, notes: [waiting.why] };
  if (waiting.lines.length === 0 && waiting.notes.length === 0 && failure === null && click === null) return null;
  const { lines, money, notes } = waiting;
  const format = (cents: number): string => formatMoneyIn(money, cents);
  const rows = lines.map((line) => rowView(state, line, format));
  const selected = selectedOf(state);
  const n = selected.length;
  const years = new Set(lines.map((l) => l.year));
  const why =
    held !== null && !going
      ? `Adding withdrawals is unavailable. ${held}`
      : n === 0
        ? CASH_CARD_WORDS.noneSelected
        : null;
  return {
    ...card,
    rows,
    notes,
    balances: waiting.balances
      .filter((b) => years.has(b.year))
      .flatMap(({ year, cents }) => {
        const adds = selected.filter((s) => s.line.year === year).reduce((sum, s) => sum + s.addsCents, 0);
        const of = (label: string): string => (years.size > 1 ? `${label}, ${year}` : label);
        return [
          { label: of(CASH_CARD_WORDS.now), amount: cents === null ? "-" : format(cents) },
          { label: of(CASH_CARD_WORDS.after), amount: cents === null ? "-" : format(cents + adds) },
        ];
      }),
    add:
      lines.length === 0
        ? null
        : {
            label: n === 0 ? "Add Withdrawals" : `Add ${n} ${n === 1 ? "Withdrawal" : "Withdrawals"}`,
            inert: n === 0 || going || held !== null,
            why,
          },
  };
}

const EMPTY: CashCardView = {
  ...{ rows: [], balances: [], notes: [], failure: null, add: null, progress: null, alert: null, result: null },
  ...{ lists: [], undo: null, step: null, ended: null },
};

/** How much was cash, as typed; null while that is no amount it can be. */
function cashTyped({ waiting, typed }: CashCardState, { id, amountCents }: CashWaitingLine): number | null {
  if (waiting?.state !== "ready") return null;
  const cents = tryParseMoneyIn(waiting.money, typed[id] ?? "");
  return cents !== null && cents > 0 && cents <= amountCents ? cents : null;
}

const addsOf = (state: CashCardState, line: CashWaitingLine): number | null => line.addsCents ?? cashTyped(state, line);

function isSelected(state: CashCardState, line: CashWaitingLine): boolean {
  return addsOf(state, line) !== null && (state.chosen[line.id] ?? line.mayBe === null);
}

function selectedOf(state: CashCardState): { line: CashWaitingLine; addsCents: number }[] {
  if (state.waiting?.state !== "ready") return [];
  return state.waiting.lines.flatMap((line) =>
    isSelected(state, line) ? [{ line, addsCents: addsOf(state, line)! }] : [],
  );
}

function rowView(state: CashCardState, line: CashWaitingLine, format: (cents: number) => string): CashRowView {
  const { id, date, amount, amountCents, split } = line;
  const { noFee, unknown, hint } = CASH_CARD_WORDS;
  const row = {
    ...{ id, date, amount, note: noteOf(line) },
    selected: isSelected(state, line),
    waits: addsOf(state, line) === null,
  };
  if (split !== null) return { ...row, cash: split.cash, fee: split.fee ?? noFee, field: null };
  const text = state.typed[id] ?? "";
  const cents = cashTyped(state, line);
  const refusal =
    text.trim() === "" || cents !== null
      ? null
      : `Enter an amount above ${format(0)} and up to ${amount}, such as ${format(roundBelow(amountCents))}.`;
  const fee = cents === null ? unknown : cents === amountCents ? noFee : format(amountCents - cents);
  return { ...row, cash: null, fee, field: { text, hint, refusal } };
}

/** An example of the cash in an amount: whole tens, or all of a smaller one. */
const roundBelow = (cents: number): number => Math.floor(cents / 1000) * 1000 || cents;

function noteOf({ mayBe, isFeeThere }: CashWaitingLine): string | null {
  if (mayBe === null) return isFeeThere ? "Its card fee is on the Cash tab already." : null;
  if (mayBe.is === "same")
    return `The bank has another withdrawal of ${mayBe.date}, ${mayBe.amount}, so this one may be a duplicate. If it is, ask support to correct the finance sheet. If it isn't, select it to add it.`;
  const of = `${mayBe.date === null ? "with no date that can be read" : `of ${mayBe.date}`}, ${mayBe.amount}`;
  const [what, whose] = mayBe.is === "fee" ? ["card fee", "this one's"] : ["withdrawal", "this one"];
  return `The Cash tab has a ${what} ${of}, that may be ${whose}. If it is, ask support to correct the Cash tab. If it isn't, select this one to add it.`;
}

type EndWords = Pick<CashCardView, "progress" | "alert" | "alertReport" | "result" | "lists" | "ended">;

function endView(click: CashClick | null): EndWords {
  const none: EndWords = { progress: null, alert: null, result: null, lists: [], ended: null };
  if (click === null) return none;
  const { n } = click;
  if (click.do === "add") {
    const { end } = click;
    if (end === null) return { ...none, progress: ADDING };
    const { problemId: alertReport } = end;
    if (end.is === "done") return { ...none, result: end.says, alert: end.missed, alertReport, ended: n };
    return { ...none, alert: end.message, alertReport, ended: n };
  }
  const { end } = click;
  switch (end?.is) {
    case undefined:
      return { ...none, progress: undoProgress(click) };
    case "asks":
      return { ...none, alert: end!.changed };
    case "undone":
      return { ...none, result: `${end!.done.summary}.`, lists: leftByUndo(end!.done), ended: n };
    case "failed":
      return { ...none, alert: end!.message, alertReport: end!.problemId, ended: n };
  }
}

/** What is going on and how it ended, for a screen reader on any page. On the Cash page an alert says what went wrong. */
export function cashCardStatus({ click }: CashCardState): string | null {
  const { progress, result, alert } = endView(click);
  if (click?.do === "undo" && click.end?.is === "asks" && click.end.changed === null) return undoAsksWords(click);
  const ends = [result, click?.elsewhere ? alert : null].filter((s) => s !== null);
  return progress ?? (ends.length === 0 ? null : ends.join(" "));
}

/** What the button sends; null while there is nothing to send. */
export function cashAdds(state: CashCardState, held: string | null): CashAddBody | null {
  const selected = selectedOf(state);
  if (held !== null || isGoing(state) || state.waiting?.state !== "ready" || selected.length === 0) return null;
  return {
    digest: state.waiting.digest,
    lines: selected.map(({ line, addsCents }) => ({
      id: line.id,
      ...(line.split === null ? { cashCents: addsCents } : {}),
    })),
  };
}

/** What the server's answer means. */
export function addedAs(body: CashAdded | CashNotAdded): AddEnd {
  if ("error" in body) {
    const { error: message, problemId, change = null } = body;
    return { is: "failed", message, problemId, change };
  }
  const { withdrawals, fees, change, missed = null, problemId } = body;
  const count = (n: number, noun: string): string => `${n} ${noun}${n === 1 ? "" : "s"}`;
  const what = [count(withdrawals, "withdrawal"), ...(fees === 0 ? [] : [count(fees, "card fee")])].join(" and ");
  return { is: "done", says: `${what} added to the Cash tab.`, change, missed, problemId };
}

export const addUnanswered: AddEnd = { is: "failed", message: NO_ANSWER, change: null };

/** What Undo..., or the open undo's button, sends; null while there is nothing to send. */
export function cashUndoes(state: CashCardState, held: string | null): { send: UndoSend; confirms: boolean } | null {
  const { click } = state;
  if (click === null || held !== null || isGoing(state)) return null;
  if (click.do === "add") {
    const change = changeOf(click);
    return change === null ? null : { send: undoSend(change, null), confirms: false };
  }
  const { change, preview, end } = click;
  if (end?.is === "undone") return null;
  if (preview === null) return { send: undoSend(change, null), confirms: false };
  return preview.confirm === null ? null : { send: undoSend(change, preview.digest), confirms: true };
}
