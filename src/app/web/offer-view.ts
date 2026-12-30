// The vendor rule that a save of a bank line's Category or Tag may be worth, as a pure view model: a reducer the screen
// feeds with what the server says and what the admin types, `offerView`, which says what stands under the line's form,
// and what each press sends. Which rule, what it covers and why it can't be added are the server's. No DOM types here, so
// the tests run it on Node.
//
// - It is asked for once the save is in, and nothing waits for it: the admin may be on another line by the time it is here.
//   So each line has its own, as on the server, and it shows only where that line is open. It never takes the focus, and
//   it opens by itself only where that moves nothing the admin is typing in. It is only a question: the line is saved
//   whatever becomes of it.
// - What is typed is asked about by itself (`offerLooks`). Each answer is of the fields it was asked with, and a rule can
//   be taken only while that is what the fields hold.
// - Taking it and stopping offers are clicks (clicks.ts), and an undo takes the place of the click it undoes
//   (click-undo.ts). A rule that is in without all that goes with it keeps the very request, since only that finishes it.
// - Read Again asks for the line's offer anew. It writes nothing, so it is no click, and what a click did stays.

import type {
  OfferAsk,
  OfferedLine,
  OfferedRule,
  OfferFor,
  OfferRefused,
  OfferTaken,
  OfferTake,
  RuleOfferAnswer,
} from "../api";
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
import { type LineApart, type LinesState, listed, offerStands, type SetValues } from "./line-form";
import { BANK_TEXT } from "./rule-columns";
import type { ChangeList } from "./undo-view";

export const OFFER_WORDS = {
  side: "Payments",
  skip: "Skip",
  stop: "Don't Offer for This Vendor Again",
  readAgain: "Read Again",
  tryAgain: "Try Again",
  /** The form's own Undo... is of the line's save, right above it. */
  undo: "Undo Rule...",
  show: "Show Rule",
} as const;

type RuleKind = OfferedRule["kind"];
const TITLES: Record<RuleKind, string> = {
  add: "Add a Rule for This Vendor",
  change: "Change This Vendor's Rule",
};
const TAKES: Record<RuleKind, string> = { add: "Add Rule", change: "Change Rule" };
const TAKING: Record<RuleKind, string> = { add: "Adding the rule...", change: "Changing the rule..." };
const TOOK: Record<RuleKind, string> = { add: "Added.", change: "Changed." };
/** The line comes first, so that the question under it never reads as a save that isn't finished. */
const ABOUT: Record<RuleKind, string> = {
  add: "This bank line is saved. A vendor rule can give this vendor's other bank lines the same, and new ones too.",
  change: "This bank line is saved. The vendor rule can be changed to give the vendor's other bank lines the same.",
};
const NEW_LINES = "New bank lines follow the rule.";
const COUNTING = "Counting the bank lines...";
const STOPPING = "Saving...";
const LOOKING = "Looking for a vendor rule...";
const OFFERED = "A vendor rule is offered.";
const ANOTHER = "There's one more rule to look at for this save. Read Again to see what it does.";
const GIVEN = "The vendor rules give this already, so there's nothing to add.";
const NOTHING_LEFT = "There's no rule to offer now.";
const PUT_RIGHT = "Put right what is said beside the field first.";
const CANT_FINISH =
  "The rule is saved, but some of its bank lines may not be filled or proposed, and that can't be finished here any more. Set those lines by hand, or undo the rule.";
const NO_ANSWER =
  "The app didn't answer, so it isn't known whether this was saved. Try again to find out and finish it.";
/** How many lines of a group show, until the admin asks for all of them. */
const FIRST = 3;
/** The fold of the lines that hold the value already; a group's own goes by its heading. */
export const MATCH_FOLD = "match";

const TEXT_FIELDS = [
  { field: "bankText", label: "Bank Text Starts With", column: BANK_TEXT },
  { field: "vendor", label: "Vendor", column: "Vendor" },
] as const;
export type OfferField = (typeof TEXT_FIELDS)[number]["field"];
export type OfferSide = NonNullable<OfferAsk["side"]>;
const SIDES: readonly { side: OfferSide; label: string }[] = [
  { side: "out", label: "Payments Out" },
  { side: "in", label: "Payments In" },
];

type Refusals = OfferedRule["refusals"];

/** The bank line an offer is on: its key, its name, its month's key and what its save set. */
export interface OfferedOn {
  key: string;
  what: string;
  month: string;
  set: SetValues;
}

/** What is known of the rule that a line's newest save may be worth. */
interface LineOffer {
  on: OfferedOn;
  /** The question that is on its way, by number. `isAgain`: Read Again asked it, and what was here stays meanwhile. */
  asking: { n: number; isAgain: boolean } | null;
  open: OpenOffer | null;
  /** Why there is none, once that is known. */
  says: string[];
  /** Why Read Again brought nothing. */
  failure: string | null;
  /** When it couldn't be worked out, by the save or by Read Again: the problem to report. */
  problemId?: string;
  /** It came while the admin was typing beside the line, so it waits for a press. */
  isHeld: boolean;
}

/** The offer, and what the admin made of it so far. */
interface OpenOffer extends OfferedOn {
  /** As it opened, with nothing typed. */
  first: RuleOfferAnswer;
  /** The newest answer that counts, and what it was asked with. */
  shown: { of: string; answer: RuleOfferAnswer };
  typed: OfferAsk;
  /** The rule on screen: two come one after the other. */
  at: number;
  /** The newest question to the server, and why it had no answer. */
  look: { n: number; of: string; failure: string | null } | null;
  /** The server doesn't have it any more: why, or that the other of its rules was taken. `n` tells one end from the next. */
  over: { why: "ended" | "taken"; message: string; n: number } | null;
  /** The folds that are open: `MATCH_FOLD`, and the groups that show all their lines, by their headings. */
  unfolded: readonly string[];
}

type OfferEnd =
  /** `change` is the one to undo; null when nothing was changed. */
  | { is: "done"; says: string; change: string | null }
  /** The rule is in, and something that goes with it isn't. */
  | { is: "missed"; says: string; change: string | null; problemId?: string }
  /** `why`: a run was in the way; the rules or the lines changed; the offer has ended; it may be saved; or it can't be. */
  | {
      is: "failed";
      message: string;
      why: "run" | "changed" | "ended" | "unsure" | "refused";
      refusals: Refusals;
      problemId?: string;
    };

interface Press extends OneClick<OfferEnd> {
  do: "take" | "stop";
  /** Of the rule it was pressed on. */
  kind: RuleKind;
  bankText: string;
  send: { path: string; body: object };
  /** For Try Again: the take that it finishes, whose rule is in, so that its undo isn't lost. */
  was: Press | null;
}
type OfferClick = Press | UndoClick<Press>;

/** Where the focus can be moved: the question's heading, the form's Save, the open undo or the button that opened it. */
export type OfferFocus = "title" | "save" | "step" | "undo";

/** `ifLost`: only when what had it is gone, since the admin may have gone on meanwhile. */
interface FocusMove {
  n: number;
  at: OfferFocus;
  ifLost: boolean;
}

export interface OfferState extends Clicks<OfferClick> {
  /** By their keys. */
  lines: Readonly<Record<string, LineOffer>>;
  /**
   * What a screen reader hears of the newest offer, on which line, until something is pressed. `isMeanwhile`: it came while
   * a press was on its way, so it is said beside how that went.
   */
  told: { key: string; says: string | null; isMeanwhile: boolean } | null;
  focus: (FocusMove & { key: string }) | null;
}

export const noOffer: OfferState = { ...noClicks, lines: {}, told: null, focus: null };

/** What an answer to a press says. */
export interface OfferAnswer {
  end: OfferEnd;
}

export type OfferAction =
  /** An offer is asked for: the line's save is in, or Read Again was pressed. */
  | { type: "asked"; on: OfferedOn; n: number; isAgain: boolean }
  /** `isTyping`: the admin is in a field that the offer would move. */
  | { type: "found"; key: string; n: number; answer: RuleOfferAnswer; isTyping: boolean }
  | { type: "not-found"; key: string; n: number; message: string; problemId?: string }
  /** Show Rule. */
  | { type: "shown"; key: string }
  | { type: "typed"; key: string; field: OfferField; text: string }
  | { type: "side"; key: string; side: OfferSide }
  | { type: "fold"; key: string; fold: string }
  | { type: "look-sent"; key: string; n: number; of: string }
  | { type: "look-shown"; key: string; n: number; answer: RuleOfferAnswer }
  /** `ended`: the server doesn't have the offer any more. */
  | { type: "look-failed"; key: string; n: number; message: string; ended: boolean }
  | { type: "look-again"; key: string }
  | { type: "skipped"; key: string }
  | { type: "sent"; press: Omit<Press, "end" | "elsewhere"> }
  | { type: "answered"; n: number; answer: OfferAnswer }
  /** `confirms`: the preview on screen was confirmed. Else it is only asked for. */
  | { type: "undo-sent"; key: string; n: number; confirms: boolean }
  | { type: "undo-answered"; n: number; answer: UndoAnswer }
  | { type: "undo-cancelled"; key: string }
  /** The line was opened on the page, or read again by a press. */
  | { type: "line-opened"; key: string }
  | { type: "line-closed"; key: string }
  | { type: "put-away"; key: string }
  | { type: "page-shown"; page: ClickPage | null }
  /** The months were read again. `free`: nothing holds the buttons back by now. */
  | { type: "months-read"; free: boolean };

export function offerReducer(state: OfferState, action: OfferAction): OfferState {
  const { click, lines } = state;
  switch (action.type) {
    case "asked": {
      const { on, n, isAgain } = action;
      const { key } = on;
      const before = lines[key];
      if (isAgain && before !== undefined) {
        return tells(
          withLine(state, key, { ...before, asking: { n, isAgain }, failure: null, problemId: undefined }),
          key,
          LOOKING,
        );
      }
      const line = { on, asking: { n, isAgain: false }, open: null, says: [], failure: null, isHeld: false };
      const next = { ...withLine(state, key, line), ...withoutEnds(state, (c) => c.id === key && !isUnfinished(c)) };
      // What was said of the line's offer is of the save before.
      return state.told?.key === key ? tells(next, key, null) : next;
    }
    case "found":
    case "not-found": {
      const { key, n } = action;
      const line = lines[key];
      if (!line?.asking || line.asking.n !== n) return state;
      const { isAgain } = line.asking;
      const settled = { ...line, asking: null };
      if (action.type === "not-found") {
        const { message, problemId } = action;
        if (!isAgain) return withLine(state, key, { ...settled, says: [message], problemId });
        // An alert says it.
        return tells(withLine(state, key, { ...settled, failure: message, problemId }), key, null);
      }
      return found(state, settled, action, isAgain);
    }
    case "shown": {
      const line = lines[action.key];
      return line ? moved(withLine(state, action.key, { ...line, isHeld: false }), action.key, "title") : state;
    }
    case "answered":
      return click === null || click.do === "undo" || click.n !== action.n
        ? state
        : answered(state, click, action.answer);
    case "sent": {
      if (isSending(state)) return state;
      const press: OfferClick = { ...action.press, end: null, elsewhere: false };
      const line = lines[press.id];
      // Why Read Again brought nothing would stand over what comes of this press.
      const next = line ? withLine(state, press.id, { ...line, failure: null, problemId: undefined }) : state;
      return { ...next, ...makeWay(state, press.id, wentWrong), click: press, told: null };
    }
    case "undo-sent": {
      const { key, n, confirms } = action;
      const own = clickOf(state, key);
      const change = own?.do === "undo" ? own.change : changeOf(own);
      if (isSending(state) || own === null || change === null) return state;
      const [of, preview] = own.do === "undo" ? [own.of, confirms ? own.preview : null] : [own, null];
      const { id, what, month } = own;
      const undo: OfferClick = {
        ...{ id, what, month, n, do: "undo" },
        ...{ of, change, preview, end: null, elsewhere: false },
      };
      const sent = { ...state, ...makeWay(state, key, wentWrong), click: undo, told: null };
      return own.do === "undo" ? sent : moved(sent, key, "step");
    }
    case "undo-answered": {
      if (click?.do !== "undo" || click.n !== action.n) return state;
      const { end, preview = click.preview } = action.answer;
      const ended = { ...state, click: { ...endedAs(state, click, end), preview }, told: toldMeanwhile(state) };
      const line = lines[click.id];
      if (end.is !== "undone" || !line?.open || !isPressOf(click.of, line.open)) return ended;
      // What is left of the offer is of before the rule was taken, and it is taken back. A newer one stays.
      return withLine(ended, click.id, line.asking === null ? null : { ...line, open: null });
    }
    case "undo-cancelled": {
      const { key } = action;
      const own = clickOf(state, key);
      if (own?.do !== "undo" || own.end === null || own.end.is === "undone") return state;
      const back = click?.id === key ? { click: own.of } : { kept: { ...state.kept, [key]: own.of } };
      return moved({ ...state, ...back }, key, "undo");
    }
    case "line-opened": {
      const line = lines[action.key];
      // Opening it is the press that one waited for.
      return line?.isHeld ? withLine(state, action.key, { ...line, isHeld: false }) : state;
    }
    case "line-closed": {
      const { key } = action;
      const line = lines[key];
      const over = { ...state, ...withoutEnds(state, (c) => c.id === key && !isUnfinished(c)) };
      if (line === undefined) return over;
      // The offer is there when the line is opened again, and so is one that is still looked for.
      return line.open !== null || line.asking !== null ? over : withLine(over, key, null);
    }
    case "put-away":
      return { ...state, ...withoutEnds(state, (c) => c.id === action.key) };
    case "page-shown":
      return { ...state, page: action.page };
    case "months-read": {
      const isOver = (c: OfferClick): boolean =>
        c.do !== "undo" && c.end?.is === "failed" && c.end.why === "run" && !isUnfinished(c);
      return action.free ? { ...state, ...withoutEnds(state, isOver) } : state;
    }
    default: {
      const line = lines[action.key];
      return line?.open ? questionReducer(state, line, line.open, action) : state;
    }
  }
}

type QuestionAction = Extract<
  OfferAction,
  { type: "typed" | "side" | "fold" | "look-sent" | "look-shown" | "look-failed" | "look-again" | "skipped" }
>;

/** What the admin does in the question of a line, and what the server says of its fields. */
function questionReducer(state: OfferState, line: LineOffer, open: OpenOffer, action: QuestionAction): OfferState {
  const { key } = action;
  const put = (next: OpenOffer): OfferState => withLine(state, key, { ...line, open: next });
  const isWaiting = isGoing(state, open) || line.asking !== null;
  switch (action.type) {
    case "typed":
    case "side": {
      if (open.over !== null || isWaiting) return state;
      const typed = { ...open.typed, ...("side" in action ? { side: action.side } : { [action.field]: action.text }) };
      const next = { ...open, typed };
      if (askOf(next) === askOf(open)) return put(next);
      // Why the press before was refused was about other fields.
      return { ...put(next), ...withoutEnds(state, (c) => c.id === key && wentWrong(c) && !isUnfinished(c)) };
    }
    case "fold":
      return put({
        ...open,
        unfolded: open.unfolded.includes(action.fold)
          ? open.unfolded.filter((f) => f !== action.fold)
          : [...open.unfolded, action.fold],
      });
    case "look-sent":
      return put({ ...open, look: { n: action.n, of: action.of, failure: null } });
    case "look-shown": {
      if (open.look?.n !== action.n) return state;
      return put({ ...open, look: null, shown: { of: open.look.of, answer: action.answer } });
    }
    case "look-failed": {
      const { n, message, ended } = action;
      if (open.look?.n !== n) return state;
      if (ended) return put({ ...open, look: null, over: { why: "ended", message, n } });
      return put({ ...open, look: { ...open.look, failure: message } });
    }
    case "look-again":
      // The button goes with what it asks about again.
      return moved(put({ ...open, look: null }), key, "title");
    case "skipped": {
      if (isWaiting) return state;
      // What the first of two rules did stays, with its undo.
      const left = { ...state, ...withoutEnds(state, (c) => c.id === key && wentWrong(c)) };
      if (!hasMore(open)) return moved(withLine(left, key, null), key, "save");
      return moved(withLine(left, key, { ...line, open: nextRule(open) }), key, "title");
    }
  }
}

function withLine(state: OfferState, key: string, line: LineOffer | null): OfferState {
  const others = Object.entries(state.lines).filter(([other]) => other !== key);
  return { ...state, lines: Object.fromEntries(line === null ? others : [...others, [key, line]]) };
}

function found(
  state: OfferState,
  line: LineOffer,
  { answer, isTyping }: Extract<OfferAction, { type: "found" }>,
  isAgain: boolean,
): OfferState {
  const { on, open } = line;
  const { key } = on;
  if (answer.offer === null) {
    const says = isAgain && answer.says.length === 0 ? [NOTHING_LEFT] : answer.says;
    const none = withLine({ ...state, ...withoutRefusals(state, key) }, key, { ...line, open: null, says });
    return isAgain ? moved(tells(none, key, joined(says)), key, "save", true) : none;
  }
  // The server keeps one offer for a line, the newest, so an earlier take of it can't be finished any more. One that is
  // being sent again is: its answer says how it went.
  const { click, kept } = withoutRefusals(state, key);
  const clicks = {
    click: click?.id === key && click.end !== null ? outlived(click) : click,
    kept: Object.fromEntries(Object.entries(kept).map(([id, c]) => [id, id === key ? outlived(c) : c])),
  };
  const now = {
    ...line,
    open: opened(on, answer, isAgain ? open?.typed : {}),
    says: [],
    isHeld: isTyping && !isAgain,
  };
  const next = tells(withLine({ ...state, ...clicks }, key, now), key, OFFERED);
  return isAgain ? moved(next, key, "title", true) : next;
}

const tells = (state: OfferState, key: string, says: string | null): OfferState => ({
  ...state,
  told: { key, says, isMeanwhile: false },
});

/** Once a press is answered: sending it silenced what was said before, so this came while it was on its way. */
const toldMeanwhile = ({ told }: OfferState): OfferState["told"] => told && { ...told, isMeanwhile: true };

/** Why a line's press was refused is over with a newer offer. A rule that is in keeps its undo. */
function withoutRefusals(state: OfferState, key: string) {
  return withoutEnds(state, (c) => c.id === key && c.do !== "undo" && wentWrong(c) && changeOf(c) === null);
}

/** `typed`: what the admin typed in the offer this one takes the place of. */
function opened(on: OfferedOn, answer: RuleOfferAnswer, typed: OfferAsk = {}): OpenOffer {
  const offer = { ...on, first: answer, typed, at: 0, look: null, over: null, unfolded: [] };
  return { ...offer, shown: { of: "{}", answer } };
}

function answered(state: OfferState, press: Press, { end }: OfferAnswer): OfferState {
  const { id: key, n, was } = press;
  const line = state.lines[key];
  const own = line?.open && isPressOf(press, line.open) ? line.open : null;
  const click = endedAs(state, press, end);
  const isOver = end.is === "failed" && was !== null && (end.why === "ended" || end.why === "changed");
  // A newer offer came while this was on its way, and ended the one it was pressed on.
  const hasNewer = own === null && !!line?.open;
  const left = isOver ? { ...outlived(press), elsewhere: click.elsewhere } : hasNewer ? outlived(click) : click;
  const ended = { ...state, click: left, told: toldMeanwhile(state) };
  if (line === undefined || own === null) return ended;
  if (isOver) return withLine(ended, key, null);
  if (end.is === "failed" && end.why === "ended") {
    // It says so in the question's own place, and there is nothing else to tell of the press.
    const over = { why: end.why, message: end.message, n };
    return withLine({ ...state, click: null }, key, { ...line, open: { ...own, over } });
  }
  if (end.is !== "done") return ended;
  // The server ends the whole offer with the first of its rules.
  if (!hasMore(own)) return withLine(ended, key, null);
  return withLine(ended, key, { ...line, open: { ...nextRule(own), over: { why: "taken", message: ANOTHER, n } } });
}

function moved(state: OfferState, key: string, at: OfferFocus, ifLost = false): OfferState {
  return { ...state, focus: { n: (state.focus?.n ?? 0) + 1, key, at, ifLost } };
}

const rulesIn = ({ offer }: RuleOfferAnswer): readonly OfferedRule[] => offer?.rules ?? [];
const hasMore = ({ at, first }: OpenOffer): boolean => at + 1 < rulesIn(first).length;
const nextRule = (open: OpenOffer): OpenOffer => ({ ...open, at: open.at + 1, unfolded: [] });
const ruleOn = ({ at, first, shown }: OpenOffer): OfferedRule => rulesIn(shown.answer)[at] ?? rulesIn(first)[at]!;

/** The fields as a request has them: only what differs from the offer as it opened. */
function askOf({ first, typed }: OpenOffer): string {
  const added = rulesIn(first).find((r) => r.kind === "add");
  const ask: OfferAsk = {};
  for (const { field } of TEXT_FIELDS) {
    const text = typed[field]?.trim();
    if (text !== undefined && text !== added?.[field].trim()) ask[field] = text;
  }
  const side = first.offer!.side;
  if (side !== null && typed.side !== undefined && typed.side !== side) ask.side = typed.side;
  return JSON.stringify(ask);
}

/** The Change that an undo of this press takes back: its own, or that of the earlier one whose rule is in. */
function changeOf(click: OfferClick | null): string | null {
  if (click === null || click.do === "undo") return null;
  const { end, was } = click;
  return (end?.is === "done" || end?.is === "missed" ? end.change : null) ?? changeOf(was);
}

/** A take that can't be finished any more, once it wasn't yet: its rule stays in, and can be undone. */
function outlived(click: OfferClick): OfferClick {
  const press = toFinish(click);
  if (press === null) return click;
  const end: OfferEnd = { is: "failed", message: CANT_FINISH, why: "ended", refusals: [] };
  return { ...press, was: press.was ?? press, end };
}

function wentWrong(click: OfferClick): boolean {
  const { end } = click;
  if (click.do !== "undo") return end !== null && click.end?.is !== "done";
  return end?.is === "failed" || (end?.is === "undone" && leftByUndo(end.done).length > 0);
}

/** Part of it may be missing, and the same request finishes it: that isn't lost when the line is closed. */
function isUnfinished(click: OfferClick): boolean {
  if (click.do === "undo") return click.end?.is === "failed" && click.end.unsure;
  return toFinish(click) !== null || (click.end?.is === "failed" && click.end.why === "unsure");
}

/** A take whose rule is in and the rest isn't, also while it is sent again: there is nothing left to choose but Try Again. */
function toFinish(click: OfferClick | null): Press | null {
  if (click === null || click.do !== "take") return null;
  const { end, was } = click;
  const isLeft =
    end?.is === "missed" || (was !== null && (end === null || (end.is === "failed" && end.why !== "ended")));
  return isLeft ? click : null;
}

/** Its own click is on its way: until the answer is here, nothing in the question changes. */
function isGoing(state: OfferState, { key }: OpenOffer): boolean {
  const own = clickOf(state, key);
  return own !== null && own.end === null;
}

export interface OfferedGroup extends ChangeList {
  /** For a long one: shows all its lines, or its first ones again. `name` says which group's it is. */
  all: { label: string; name: string; open: boolean } | null;
}

export interface QuestionView {
  title: string;
  says: string[];
  /** For a new rule. */
  fields: { field: OfferField; label: string; text: string; refusal: string | null }[];
  /** Payments out or in, when nothing says which the line is. */
  sides: { side: OfferSide; label: string; on: boolean }[];
  /** Null while there is no rule, whatever is on screen. */
  gives: string | null;
  /** How many bank lines it covers, or that they are being counted. */
  count: string;
  /** Why they couldn't be counted, with Try Again. */
  failure: string | null;
  /** The lines are of what the fields held before. */
  isOld: boolean;
  groups: OfferedGroup[];
  /** The lines that hold its value already, folded. */
  match: { label: string; open: boolean; list: ChangeList | null } | null;
  /** Null once the server doesn't have the offer any more. `inert`: a click does nothing for now, but keeps the focus. */
  take: { label: string; inert: boolean } | null;
  skip: { inert: boolean };
  stop: { inert: boolean } | null;
  /** Read Again. `leads`: it is the one thing to do. */
  again: { inert: boolean; leads: boolean } | null;
  why: string | null;
  locked: boolean;
}

type EndView = Omit<LineApart, "id" | "what">;

/** What stands under a bank line's form. */
export interface OfferView extends EndView {
  question: QuestionView | null;
  /**
   * In place of the question: that a rule is looked for, why there is none, or with `shows` that one is offered, for a
   * press. It is there from the save on, also with no words, so that what is under it stays where it is.
   */
  quiet: { says: string[]; shows: boolean; problemId?: string } | null;
  /** Sends a take that isn't finished again. */
  finish: { inert: boolean } | null;
  undo: { inert: boolean } | null;
  step: UndoStepNow | null;
  /** Why Try Again and Undo... are unavailable. */
  why: string | null;
  /** It goes before the form's Save for the one primary button (`leadOn`). */
  leads: boolean;
  focus: FocusMove | null;
}

export interface OfferNow {
  /** Why nothing can be saved: a run, an undo, Settings to fix, or another click. */
  held: string | null;
  /** The line holds what the offer is about. */
  stands: boolean;
}

export function offerView(state: OfferState, key: string, now: OfferNow): OfferView {
  const { held, stands } = now;
  const own = clickOf(state, key);
  const going = own !== null && own.end === null;
  const step = own?.do === "undo" ? undoStep(own) : null;
  const finishes = toFinish(own) !== null;
  const undoes = changeOf(own) !== null;
  const others = going ? null : (sendingReason(state) ?? held);
  const inert = others !== null || going;
  const line = state.lines[key];
  // While its undo is open, or something is left to finish, that is the one thing to decide.
  const isOn = line !== undefined && stands && step === null && !finishes;
  const open = isOn && !line.isHeld ? line.open : null;
  const question = open && questionView(state, line!, open, now);
  const names = [...(finishes ? [OFFER_WORDS.tryAgain] : []), ...(undoes ? ["Undo Rule"] : [])];
  const end = endView(own);
  const saysNoMore = end.alert === null && end.progress === null;
  const over = saysNoMore && open?.over?.why === "ended" ? open.over : null;
  const failure = question === null ? null : line!.failure;
  return {
    ...end,
    ...(over === null ? {} : { alert: over.message, ended: over.n }),
    // Said beside each field, where that has all of it.
    ...(question !== null && isSaidBeside(own, question) ? { alert: null } : {}),
    ...(failure === null ? {} : { alert: failure, alertReport: line!.problemId }),
    ...(question !== null && line!.asking !== null ? { progress: LOOKING, alert: null, alertReport: undefined } : {}),
    question,
    quiet: isOn && question === null ? quietView(line) : null,
    finish: finishes ? { inert } : null,
    undo: undoes ? { inert } : null,
    step: step && undoStepNow(step, held, isSending(state)),
    why:
      others === null || names.length === 0
        ? null
        : `${names.join(" and ")} ${names.length === 1 ? "is" : "are"} unavailable. ${others}`,
    leads: finishes || step !== null || question !== null,
    focus: state.focus?.key === key ? state.focus : null,
  };
}

/**
 * Which part of an opened bank line has its one primary button. `hasOther`: a Missing Receipt Form is open on it. That goes
 * first, since the admin asked for it there, then the offer, then the form's Save.
 */
export function leadOn({ leads }: Pick<OfferView, "leads">, hasOther: boolean): "other" | "offer" | "form" {
  if (hasOther) return "other";
  return leads ? "offer" : "form";
}

function quietView({ asking, open, says, problemId }: LineOffer): OfferView["quiet"] {
  if (open !== null) return { says: [OFFERED], shows: true };
  return asking === null ? { says, shows: false, problemId } : { says: [LOOKING], shows: false };
}

function questionView(
  state: OfferState,
  { asking }: LineOffer,
  open: OpenOffer,
  { held }: Pick<OfferNow, "held">,
): QuestionView {
  const { over } = open;
  const own = clickOf(state, open.key);
  const rule = ruleOn(open);
  const { kind } = rule;
  const label = TAKES[kind];
  const going = isGoing(state, open) || asking !== null;
  const pending = open.shown.of !== askOf(open);
  const failure = pending ? (open.look?.failure ?? null) : null;
  const refusals = refusalsNow(own, rule, pending);
  const columns = kind === "add" ? TEXT_FIELDS : [];
  const others = going ? null : (sendingReason(state) ?? held);
  const why = ((): string | null => {
    // Read Again and Skip change nothing, so nothing holds them back.
    if (going || over !== null) return null;
    if (others !== null) return `${label} is unavailable. ${others}`;
    // While they are counted, the count above the buttons says so. A line more here would move the lines at each letter.
    if (pending) return null;
    if (refusals.length === 0) return null;
    const besideNone = refusals.filter((r) => !columns.some((c) => c.column === r.field)).map((r) => r.sentence);
    return besideNone.length === 0 ? PUT_RIGHT : besideNone.join(" ");
  })();
  const hasChanged = own !== null && own.do !== "undo" && own.end?.is === "failed" && own.end.why === "changed";
  const question: QuestionView = {
    title: TITLES[kind],
    says: [ABOUT[kind], ...rule.says],
    fields: columns.map(({ field, label, column }) => ({
      ...{ field, label },
      text: open.typed[field] ?? rule[field],
      refusal: joined(refusals.filter((r) => r.field === column).map((r) => r.sentence)),
    })),
    sides: [],
    gives: givesWords(rule),
    count: "",
    failure,
    isOld: pending,
    groups: [],
    match: null,
    take: null,
    skip: { inert: going },
    stop: null,
    again: over !== null || hasChanged ? { inert: going, leads: over !== null } : null,
    why,
    locked: going || over !== null,
  };
  // What the lines were is no answer any more once the offer has ended.
  if (over !== null)
    return { ...question, says: over.why === "taken" ? [...question.says, over.message] : question.says };

  const { side } = open.first.offer!;
  // On the side that was chosen the rules may give the value already: then there is no rule, whatever is on screen.
  const isGiven = rulesIn(open.shown.answer)[open.at] === undefined;
  const lines = isGiven ? { count: GIVEN, groups: [], match: null } : linesView(rule, open.unfolded);
  const waits = going || others !== null || pending || isGiven;
  return {
    ...question,
    ...lines,
    gives: isGiven ? null : question.gives,
    says: [...question.says, ...open.shown.answer.says],
    sides: side === null ? [] : SIDES.map((s) => ({ ...s, on: s.side === (open.typed.side ?? side) })),
    count: failure !== null ? "" : pending ? COUNTING : lines.count,
    take: { label, inert: waits || refusals.length > 0 },
    stop: { inert: waits },
  };
}

/** A press that was refused may name more than the newest count did. */
function refusalsNow(own: OfferClick | null, rule: OfferedRule, pending: boolean): Refusals {
  if (pending) return [];
  const said = own !== null && own.do !== "undo" && own.end?.is === "failed" ? own.end.refusals : [];
  return [...rule.refusals, ...said.filter((s) => !rule.refusals.some((r) => r.sentence === s.sentence))];
}

function isSaidBeside(own: OfferClick | null, { fields }: QuestionView): boolean {
  if (own === null || own.do === "undo" || own.end?.is !== "failed" || own.end.refusals.length === 0) return false;
  return own.end.refusals.every((r) => fields.some((f) => f.refusal?.includes(r.sentence)));
}

/** What the rule gives once it is taken, in one sentence. */
function givesWords({ kind, category, creditCategory, tags }: OfferedRule): string {
  const named = tags.map(({ tag, months }) => (months === "" ? tag : `${tag} (${months})`));
  const parts = [
    ...(category === "" ? [] : [`payments out the Category ${category}`]),
    ...(creditCategory === "" ? [] : [`payments in the Credit Category ${creditCategory}`]),
    ...(tags.length === 0 ? [] : [`every bank line the ${tags.length === 1 ? "tag" : "tags"} ${listed(named)}`]),
  ];
  return `${kind === "add" ? "The rule" : "Once changed, the rule"} gives ${listed(parts)}.`;
}

/** The lines the rule covers, for its Category and its tags, each with its count and its groups. */
function linesView(rule: OfferedRule, unfolded: readonly string[]): Pick<QuestionView, "count" | "groups" | "match"> {
  const cells = [
    ...(rule.lines.category === null ? [] : [{ name: "Category", ...rule.lines.category }]),
    ...(rule.lines.tag === null ? [] : [{ name: "Tag", ...rule.lines.tag }]),
  ];
  const isOne = cells.length === 1;
  const all = cells.flatMap((c) => [...c.filledNow, ...c.proposed, ...c.alreadyMatch]);
  const notes = new Set(all.map((line) => line.note));
  const [note = null] = notes;
  // Said once when it is true of every line, and else beside each.
  const ofAll = notes.size === 1 ? note : null;
  const list = (heading: string, lines: readonly OfferedLine[], words: (line: OfferedLine) => string | null) => ({
    heading,
    lines: lines.map((line) => ({
      what: [line.vendor, line.date ?? line.month, line.amount].filter(Boolean).join(", "),
      note: joined([words(line), ofAll === null && line.note !== null ? `${line.note}.` : null]),
    })),
  });
  // The admin looks for a wrong vendor among them, so each line can be seen.
  const cut = ({ heading, lines }: ChangeList): OfferedGroup => {
    const open = unfolded.includes(heading);
    const label = open ? "Show Fewer" : `Show All ${lines.length}`;
    return {
      heading,
      lines: open ? lines : lines.slice(0, FIRST),
      all: lines.length > FIRST ? { label, name: `${label}, ${heading}`, open } : null,
    };
  };
  const groups = cells.flatMap(({ name, filledNow, proposed }) => {
    const of = (heading: string): string => (isOne ? heading : `${heading}, by ${name}`);
    return [
      // A rule's tags can differ from month to month.
      list(of("Filled now"), filledNow, ({ gives }) => (name === "Tag" ? `It gets ${gives}.` : null)),
      list(
        of("Proposed for you to check"),
        proposed,
        ({ holds, gives }) => `It holds ${holds}. The rule gives ${gives}.`,
      ),
    ].flatMap((group) => (group.lines.length > 0 ? [cut(group)] : []));
  });
  const matching = cells.flatMap((c) => c.alreadyMatch.map((line) => (isOne ? line : { ...line, in: c.name })));
  return {
    count: joined([...cells.map((c) => (isOne ? c.head : `${c.name}: ${c.head}`)), ofAll && `${ofAll}.`]) ?? "",
    groups,
    match:
      matching.length === 0
        ? null
        : {
            label: `Already Match, ${matching.length}`,
            open: unfolded.includes(MATCH_FOLD),
            list: unfolded.includes(MATCH_FOLD)
              ? list("They stay as they are", matching, (line) => ("in" in line ? `Its ${line.in}.` : null))
              : null,
          },
  };
}

function joined(sentences: readonly (string | null)[]): string | null {
  return sentences.filter((s) => s !== null && s !== "").join(" ") || null;
}

function progressOf({ do: press, kind }: Press): string {
  return press === "take" ? TAKING[kind] : STOPPING;
}

function endView(own: OfferClick | null): EndView {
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
        return { ...none, alert: end!.message, alertReport: end!.problemId, ended: n };
    }
  }
  const { end } = own;
  switch (end?.is) {
    case undefined:
      return { ...none, progress: progressOf(own) };
    case "done":
      return { ...none, result: end!.says, ended: n };
    case "missed":
      return { ...none, alert: end!.says, alertReport: end!.problemId, ended: n };
    case "failed":
      return { ...none, alert: end!.message, alertReport: end!.problemId, ended: n };
  }
}

/**
 * What is going on, and how it ended, for a screen reader on any page, and that there is an offer. On the line's own page
 * an alert says what went wrong, so this doesn't. `bankLines`: an offer that its line doesn't hold to any more isn't there.
 */
export function offerStatus({ click, lines, told }: OfferState, bankLines: LinesState): string | null {
  const { progress, alert, result } = endView(click);
  if (progress !== null) return progress;
  const line = told === null ? undefined : lines[told.key];
  const isThere = line !== undefined && offerStands(bankLines, line.on.key, line.on.set);
  const ofOffer = isThere && told!.says !== null ? `${line.on.what}: ${told!.says}` : null;
  // What came since the last press is the newer thing to say.
  if (click === null || (told !== null && !told.isMeanwhile)) return ofOffer;
  const says = result ?? (click.elsewhere ? alert : null);
  const ofClick =
    isAsking(click) && click.end.changed === null ? undoAsksWords(click) : says && `${click.what}: ${says}`;
  return joined([ofClick, ofOffer]);
}

/** What became of a press whose line isn't open on its month's page, for the page to tell of at its top. */
export function offersApart({ click, kept }: OfferState, at: Parameters<typeof clicksApart>[1]): LineApart[] {
  const told = { click: click !== null && isAsking(click) ? null : click, kept };
  return clicksApart(told, at).map((press) => ({ ...press, ...endView(clickOf(told, press.id)) }));
}

function isAsking(click: OfferClick): click is UndoClick<Press> & { end: { is: "asks"; changed: string | null } } {
  return click.do === "undo" && click.end?.is === "asks";
}

/** How long the app waits after a letter before it counts the lines again. */
export const COUNT_AFTER_MS = 300;

/** What to ask the server again with, and how soon; null while what is shown is of the fields, or the answer is coming. */
export function offerLooks(
  state: OfferState,
  key: string,
  stands: boolean,
): { path: string; of: string; afterMs: number } | null {
  const { open = null, asking = null } = state.lines[key] ?? {};
  if (open === null || !stands || open.over !== null || asking !== null || isGoing(state, open)) return null;
  const of = askOf(open);
  if (of === open.shown.of || of === open.look?.of) return null;
  const textsIn = (ask: string): string => JSON.stringify({ ...(JSON.parse(ask) as OfferAsk), side: undefined });
  const afterMs = textsIn(of) === textsIn(open.shown.of) ? 0 : COUNT_AFTER_MS;
  return { path: `${offerPath(open)}/preview`, of, afterMs };
}

const offerPath = ({ first }: OpenOffer): string => `/api/offers/${encodeURIComponent(first.offer!.id)}`;

/** The press was on this offer, not on an earlier one of the same line. */
function isPressOf({ send }: Press, open: OpenOffer): boolean {
  return send.path.startsWith(`${offerPath(open)}/`);
}

/** What a press sends, or null while there is nothing to send. Try Again sends the very request again. */
export type PressSend = Omit<Press, "end" | "elsewhere" | "n">;

export function offerSends(state: OfferState, key: string, press: "take" | "stop", now: OfferNow): PressSend | null {
  const unfinished = toFinish(clickOf(state, key));
  if (unfinished !== null) {
    if (now.held !== null || isSending(state)) return null;
    const { id, what, month, do: before, kind, bankText, send, was } = unfinished;
    return { ...{ id, what, month, do: before, kind, bankText, send }, was: was ?? unfinished };
  }
  const { question } = offerView(state, key, now);
  const open = state.lines[key]?.open ?? null;
  if (open === null || question === null || (question[press]?.inert ?? true)) return null;
  const { what, month } = open;
  const { kind, bankText } = ruleOn(open);
  const body: OfferTake = { ...(JSON.parse(askOf(open)) as OfferAsk), rule: open.at };
  const send = { path: `${offerPath(open)}/${press}`, body };
  return { id: key, what, month, do: press, kind, bankText, send, was: null };
}

/** What asking for an offer sends; null after a save that only cleared cells, which brings no rule. */
export function offerAsks({ key, set: { category, tags } }: OfferedOn): { path: string; body: OfferFor } | null {
  const set: OfferFor["set"] = [...(category ? ["category" as const] : []), ...(tags?.length ? ["tag" as const] : [])];
  return set.length === 0 ? null : { path: `/api/lines/${encodeURIComponent(key)}/offer`, body: { set } };
}

/** The line that Read Again asks for; null while it can't. */
export function readsAgain(state: OfferState, key: string, now: OfferNow): OfferedOn | null {
  const { question } = offerView(state, key, now);
  return (question?.again?.inert ?? true) ? null : state.lines[key]!.on;
}

/** What Undo..., or the open undo's button, sends; null while there is nothing to send. */
export function offerUndoes(
  state: OfferState,
  key: string,
  held: string | null,
): { send: UndoSend; confirms: boolean } | null {
  const own = clickOf(state, key);
  if (own === null || held !== null || isSending(state)) return null;
  if (own.do !== "undo") {
    const change = changeOf(own);
    return change === null ? null : { send: undoSend(change, null), confirms: false };
  }
  const { change, preview, end } = own;
  if (end?.is === "undone") return null;
  if (preview === null) return { send: undoSend(change, null), confirms: false };
  return preview.confirm === null ? null : { send: undoSend(change, preview.digest), confirms: true };
}

type Answered = OfferTaken | { saved: true; change?: string } | (OfferRefused & { runGoing?: boolean });

/** What the server's answer to a take or a stop means. */
export function takenAs({ do: press, kind, bankText }: PressSend, status: number, body: Answered): OfferAnswer {
  if ("error" in body) return { end: failedAs(status, body) };
  if (press === "stop" || !("filled" in body)) {
    const says = `Saved. No rule is offered again for bank text that starts with ${bankText}.`;
    return { end: { is: "done", says, change: body.change ?? null } };
  }
  const { says, missed, notFilled, notSure, change, problemId } = body;
  const isWhole = missed === undefined && notFilled + notSure === 0;
  const words = joined([TOOK[kind], says ?? (isWhole ? NEW_LINES : null), missed ?? null])!;
  const done = { says: words, change: change === "" ? null : change };
  return { end: isWhole ? { is: "done", ...done } : { is: "missed", ...done, problemId } };
}

function failedAs(
  status: number,
  { error: message, refusals = [], runGoing, problemId }: OfferRefused & { runGoing?: boolean },
) {
  const why = ((): Extract<OfferEnd, { is: "failed" }>["why"] => {
    if (status === 410) return "ended";
    if (status === 409) return runGoing ? "run" : "changed";
    return status >= 500 ? "unsure" : "refused";
  })();
  return { is: "failed" as const, message, why, refusals, problemId };
}

/** The app didn't answer, and the press may have been carried out all the same. */
export const pressUnanswered: OfferAnswer = {
  end: { is: "failed", message: NO_ANSWER, why: "unsure", refusals: [] },
};

/** What to read again after an answer to a press. */
export function readsAfterPress(
  { do: press }: PressSend,
  { end }: OfferAnswer,
): { line: boolean; months: boolean; lock: boolean } {
  if (end.is !== "failed") return { line: press === "take", months: press === "take", lock: false };
  const { why } = end;
  // Of a run in the way, its end is what changes them.
  const mayDiffer = why === "changed" || why === "unsure" || why === "run";
  return { line: mayDiffer, months: mayDiffer, lock: true };
}
