// The Receipts screen, as a pure view model: a reducer the screen feeds with what the server says and what the admin
// clicks, and `receiptsView`, which says what to draw. No DOM types here, so the tests run it on Node.
//
// Filing takes Google some seconds, and the admin goes on with the next receipt meanwhile. What holds then:
// - The filings stand in a line (click-line.ts), as many as there are, and one is sent at a time.
// - One that was refused is in front again, and the others go on. A run makes them wait. When Google or the app didn't answer,
//   the line stops, and those not sent yet are in the pile again.
// - One that waits can be taken back, and one that is back is read again before it can be filed.
// - No receipt is offered a bank line that one in the line goes on.
// - A click names the receipt it was made on, so it can't file the one that took its place.
// - A receipt is told as filed only once the server said so, or it was read again and is filed.
// - One that wasn't filed is in front again, with why. What was chosen on the others stays.

import type {
  AsideReason,
  CashFiled,
  CashNotFiled,
  FileCashBody,
  FileReceiptBody,
  FilingOffer,
  ReceiptFiled,
  ReceiptLine,
  ReceiptLineName,
  ReceiptNotFiled,
  ScanDetail,
  SetAsideBody,
  WaitingReceipt,
  WaitingReceipts,
} from "../api";
import {
  CASH_WORDS,
  type CashAction,
  type CashForm,
  cashMark,
  cashPress,
  cashReducer,
  cashToAsk,
  type CashView,
  cashView,
  NO_CASH,
  staleCash,
} from "./cash-form";
import {
  ASIDE_NAMES,
  ASIDE_WORDS,
  type AsideAction,
  type AsideChoice,
  asideReducer,
  asideView,
  type AsideView,
  NOTHING_ASIDE,
} from "./aside-choice";
import {
  type ClickLine,
  EMPTY_LINE,
  inLine,
  joined,
  lineAnswered,
  type LineAnswer,
  pauseOver,
  runOver,
  setLeaving,
  takenBack,
} from "./click-line";
import {
  LINE_WORDS,
  type LineAction,
  type LineChoice,
  type LineChoiceView,
  lineChoiceView,
  lineId,
  lineReducer,
  NO_CHOICE,
  offerToAsk,
  type PickedLine,
  pickedLine,
  searchToAsk,
  staleChoice,
} from "./line-choice";
import type { UndoButton } from "./runs-view";
import {
  initialUndo,
  isSending,
  type UndoAction,
  undoAsks,
  type UndoFocus,
  type UndoPanel,
  undoPanel,
  undoReducer,
  undoSends,
  type UndoState,
  undoStatus,
} from "./undo-view";

/** How long a receipt that took another's place has to be in front before it can be filed: a click sooner was the other's. */
export const TOO_SOON_MS = 350;
/** How long after a run was in the way, and none is seen any more, the line goes on. */
const RUN_OVER_MS = 5000;
/** The receipt in front and the next one are read, so that the next one is there at once. */
const READ_AHEAD = 2;

/** What is said of a click by what it does. `did` stands after "is" and "was". */
const SAID = {
  file: { did: "filed", when: "you filed this" },
  aside: { did: "set aside", when: "you set this aside" },
} as const;
/** Whether a click set a receipt aside, and didn't file it. */
const isSetAside = (body: Saving["body"]): body is SetAsideBody => !("line" in body) && !isOnCashTab(body);
const saidOf = ({ body }: Pick<Saving, "body">) => (isSetAside(body) ? SAID.aside : SAID.file);
const noAnswer = (of: Saving): string =>
  `No answer came, so it isn't known whether this was ${saidOf(of).did}. It has to be read again first.`;
function readSince(of: Saving, isHalfDone: boolean): string {
  const { did, when } = saidOf(of);
  const is = isHalfDone ? `it's ${did} in part` : `it isn't ${did}`;
  return `No answer came when ${when}. It was read again, and ${is}.`;
}
const TELL_SUPPORT = "Click Leave for Later, and tell support.";
const NOT_SHOWN = "This receipt can't be shown here, so it can't be filed here.";
const NOT_THERE = "The app can't file it on this line.";
const PICK_ANOTHER = "Pick another line, or click Leave for Later.";
const HALF_ON_CASH =
  "It's on the Cash tab, but its file is still in the receipts inbox. Undo its filing on the Runs page, and then file it here again. If it isn't on the Runs page, tell support.";
const LINE_TAKEN = "A receipt that is still being saved goes on this bank line.";
const AFTER_THE_RUN = "A run is going. This is saved once it ends.";
const NO_UNDO_YET = "Undo is available once your receipts are saved.";

export const RECEIPTS_WORDS = {
  title: "Receipts",
  older: "Older receipts",
  loading: "Loading receipts...",
  readAgain: "Read Again",
  tryAgain: "Try Again",
  later: "Leave for Later",
  why: "Why do they differ?",
  tip: "Tip",
  other: "Another Reason",
  reason: "Reason",
  reasonHint: "A deposit was kept",
  isTotalRight: "I looked: the total is right",
  isMoneyIn: "I looked: it's for money in",
  // The question can have the receipt's total or money in with it.
  isMonthRight: "I looked: this is right",
  saving: "Saving...",
  takeOutOfLine: "Take Back",
} as const;

/** What filing it does, before the click. */
const TERMS = { reads: "Reads As", filesTo: "Files To", note: "Note in Details" } as const;
const PAID_BY: Readonly<Record<string, string>> = {
  card: "paid by card",
  cash: "paid in cash",
  transfer: "paid by transfer",
};

/** What the admin gave on a receipt before filing it. */
export interface Choice {
  why: "tip" | "other" | null;
  /** For Another Reason. */
  text: string;
  isTotalRight: boolean;
}

/** A filing in the line, sent or not, on a bank line or on the Cash tab, or a receipt that is set aside. */
export interface Saving {
  n: number;
  scan: string;
  /**
   * Its bank line: "Example Bakery, 05.10.2026, €13.40". On the Cash tab: "Cash, Example Kiosk, 12.10.2026, €8.88". Or why it
   * is set aside: "Not a receipt".
   */
  name: string;
  body: FileReceiptBody | FileCashBody | SetAsideBody;
  /** It does the rest of one that stopped half way. */
  finishes: boolean;
  /** Others were in the line before it, or an undo was on its way: the server may say that it isn't its turn yet. */
  behind: boolean;
}

/** Whether a filing goes on the Cash tab, and not on a bank line. */
export const isOnCashTab = (body: Saving["body"]): body is FileCashBody => "place" in body;

/** What a click puts in the line. */
export type ToSave = Omit<Saving, "n" | "behind">;

/** Why a receipt is in front again. */
interface Back {
  /** "" for one that was taken back, when others came back with it. */
  says: string;
  /** What is done of it and what isn't. */
  rest: string[];
  /** That others came back with it, unfiled; null for none. */
  others: string | null;
  /** The problem to report, when it failed. */
  problemId?: string;
}

interface ReceiptRead {
  /** The number of the newest request, or null when it has to be asked for. */
  n: number | null;
  detail: ScanDetail | null;
  /** False when it has to be read again before anything is done with it. What was read stays on screen until then. */
  fresh: boolean;
  failure: string | null;
  /** With `failure`: the problem to report. */
  problemId?: string;
  /** Why its first page can't be shown, by request `n`. Null once the receipt was read again: it stands until it is told anew. */
  unseen?: { n: number | null } & Unseen;
}

/** `says`: what went wrong at getting a page. Null when nothing did, and until it is known. */
export interface Unseen {
  says: string | null;
  problemId?: string;
}

type Pile =
  | { state: "loading" }
  | { state: "failed"; message: string; problemId?: string }
  /** `failure`: why the newest read failed, so that this is from one before it. */
  | ({ state: "shown"; failure: string | null; problemId?: string } & Pick<
      WaitingReceipts,
      "waiting" | "forBank" | "missing" | "twoFolders"
    >);

export interface ReceiptsState {
  pile: Pile;
  /** The newest read of the pile, by number. */
  reads: number;
  receipts: Readonly<Record<string, WaitingReceipt>>;
  /** Whether the older receipts are being gone through, and not the new ones. */
  inOlder: boolean;
  /** The receipts of that pile to go through: the first is in front. */
  queue: readonly string[];
  /** Those of the other pile. */
  rest: readonly string[];
  /** The one in front, once a click on it can only be meant for it. */
  stands: string | null;
  /** Left for Later, of both piles. */
  later: readonly string[];
  details: Readonly<Record<string, ReceiptRead>>;
  /** Whether a receipt's first page is on screen, or can't be. */
  pictures: Readonly<Record<string, "shown" | "failed">>;
  chosen: Readonly<Record<string, Choice>>;
  /** Another bank line that is looked for, or was picked, for a receipt. */
  lines: Readonly<Record<string, LineChoice>>;
  /** What was typed and shown for a receipt that goes on the Cash tab. */
  cash: Readonly<Record<string, CashForm>>;
  /** What it is instead, for a receipt that belongs on no bank line. */
  asides: Readonly<Record<string, AsideChoice>>;
  back: Readonly<Record<string, Back>>;
  line: ClickLine<Saving>;
  /** The list of those in the line is open. */
  lineOpen: boolean;
  /** Quit was clicked while receipts were in the line: the admin is asked, or it was sent. */
  quit: "asked" | "sent" | null;
  /** Its answer never came: the receipt is read again, to see what is so. `withIt`: how many weren't saved then, it too. */
  unheard: (Saving & { withIt: number }) | null;
  /** How many weren't saved when the app closed the last time. The screen says so until it's opened a second time. */
  unsaved: { n: number; isShown: boolean } | null;
  /** `beside`: the newest read of the pile by then. That read and those before it may still have the receipt. */
  filed: readonly { scan: string; beside: number; isAside: boolean }[];
  /**
   * The last one filed or set aside, for its Undo. `change` is null when there is none to undo here. `isHalf`: it is in front
   * again, and half of it may be on the Cash tab. `missed`: what isn't in, though it is filed, and the problem to report.
   */
  last: {
    scan: string;
    name: string;
    change: string | null;
    isAside: boolean;
    isHalf?: true;
    missed?: string;
    problemId?: string;
  } | null;
  /** That an earlier run stopped part-way, when an answer said so. It stands until the answer to a later line of clicks. */
  stoppedRun: string | null;
  /** How many came back to the pile while another page was open, until this one is opened. */
  cameBack: number;
  /** One that was refused, and is placed by now: it left the pile without a click. */
  gone: string | null;
  /** The receipt a link opened the screen on, until the pile is read or the admin goes on from it. */
  askedFor: string | null;
  undo: UndoState;
}

export const noReceipts: ReceiptsState = {
  pile: { state: "loading" },
  reads: 0,
  receipts: {},
  inOlder: false,
  queue: [],
  rest: [],
  stands: null,
  later: [],
  details: {},
  pictures: {},
  chosen: {},
  lines: {},
  cash: {},
  asides: {},
  back: {},
  line: EMPTY_LINE,
  lineOpen: false,
  quit: null,
  unheard: null,
  unsaved: null,
  filed: [],
  last: null,
  stoppedRun: null,
  cameBack: 0,
  gone: null,
  askedFor: null,
  undo: initialUndo,
};

/**
 * What came of a filing, or of setting a receipt aside: `filed` is done, for both. And that an earlier run stopped part-way
 * when it says so.
 */
export type FileAnswer = Came & { stoppedRun?: string };
type Came =
  | { is: "filed"; change: string | null; missed?: string; problemId?: string }
  /** `change`: on the Cash tab, the Change that holds what is done. On a bank line the same click finishes it. */
  | { is: "half"; says: string; rest: string[]; change?: string | null; problemId?: string }
  | { is: "run" }
  /** Nothing was begun, and it may be sent again after so long. */
  | { is: "not-yet"; ms: number }
  /** Something changed, or it can't be filed there. */
  | { is: "refused"; says: string; problemId?: string }
  /** Google couldn't be reached, or Settings or the run lock are in the way of any filing. Nothing was written. */
  | { is: "failed"; says: string; problemId?: string }
  | { is: "unheard" };

export type ReceiptsAction =
  /** The screen was opened: the new receipts, with those that were left. `asked`: the one the address asks to have in front. */
  | { type: "opened"; asked?: string | null }
  /** The admin goes through the ones they left in this pile once more. */
  | { type: "take-up-later" }
  /** To the older receipts, or back to the new ones. */
  | { type: "other-pile" }
  | { type: "pile-asked"; n: number }
  | { type: "pile-read"; n: number; pile: WaitingReceipts }
  | { type: "pile-failed"; n: number; message: string; problemId?: string }
  | { type: "asked"; scan: string; n: number }
  | { type: "read"; scan: string; n: number; detail: ScanDetail }
  | { type: "read-failed"; scan: string; n: number; message: string; problemId?: string }
  /** It has been in front for TOO_SOON_MS. */
  | { type: "stands"; scan: string }
  | { type: "picture"; scan: string; is: "shown" | "failed" }
  /** The picture isn't on the page any more. */
  | { type: "picture-gone"; scan: string }
  /** Why it can't be shown is asked for, and told. */
  | { type: "unseen-asked"; scan: string; n: number }
  | { type: "unseen-told"; scan: string; n: number; why: Unseen }
  /** Try Again, on a receipt that couldn't be read or drawn. */
  | { type: "again"; scan: string }
  | { type: "chosen"; scan: string; choice: Partial<Choice> }
  /** Finding and picking another bank line for it. */
  | { type: "lines"; scan: string; action: LineAction }
  /** Filing it on the Cash tab. */
  | { type: "cash"; scan: string; action: CashAction }
  /** Saying what it is, when it belongs on no bank line. */
  | { type: "aside"; scan: string; action: AsideAction }
  | { type: "later"; scan: string }
  /** Yes, File It: it goes to the end of the line. */
  | { type: "joined"; n: number; saves: ToSave; runIsGoing: boolean; undoing: boolean }
  | { type: "answered"; n: number; answer: FileAnswer }
  /** No run is going any more, or the pause the server asked for is over: `lineGoesOn` says when. */
  | { type: "run-over" | "pause-over" }
  | { type: "take-back"; n: number }
  /** The list of those in the line: opens it, or folds it. */
  | { type: "line-pressed" }
  /** The screen is open, so whatever came back is seen. */
  | { type: "back-seen" }
  /** Quit was clicked. `quit-refused`: the server said no. */
  | { type: "quit-asked" | "quit-stay" | "quit-without" | "quit-sent" | "quit-refused" }
  | { type: "undo"; action: UndoAction };

export function receiptsReducer(state: ReceiptsState, action: ReceiptsAction): ReceiptsState {
  const next = inFrontsPile(reduced(state, action));
  const [front = null] = next.queue;
  const [before = null] = state.queue;
  // A line may be picked with two clicks too, and the button can turn up under the second. On the Cash tab's card it does so
  // too, when the card is opened or a new preview comes.
  const isPick =
    next !== state &&
    ((action.type === "lines" && action.action.type === "picked") ||
      (action.type === "cash" && ["open", "picked", "previewed"].includes(action.action.type)));
  if (front === before)
    return front !== null && (isPick || isAnotherOffer(state, next, front)) ? { ...next, stands: null } : next;
  // No click can have been meant for another when there was none. The button that changes the pile may be clicked twice.
  const isSafe = action.type !== "other-pile" && before === null;
  return { ...next, stands: isSafe ? front : null };
}

/** Whether the button in front would send another offer than it did, so that a click may have been meant for that one. */
function isAnotherOffer(was: ReceiptsState, is: ReceiptsState, scan: string): boolean {
  const markOf = (state: ReceiptsState) =>
    isCashOpen(state, scan)
      ? (cashMark(cashOf(state, scan), state.details[scan]!.detail!) ?? undefined)
      : filingOf(state, scan)?.offer?.mark;
  const [before, now] = [markOf(was), markOf(is)];
  return before !== undefined && now !== undefined && before !== now;
}

function reduced(state: ReceiptsState, action: ReceiptsAction): ReceiptsState {
  switch (action.type) {
    case "stands":
      return action.scan === state.queue[0] ? { ...state, stands: action.scan } : state;
    case "opened": {
      // One that wasn't filed is still in front, with what happened.
      const inOlder = state.inOlder && state.back[state.queue[0] ?? ""] !== undefined;
      const unsaved = state.unsaved?.isShown === false ? { ...state.unsaved, isShown: true } : null;
      return withAskedFor({ ...inPile({ ...state, unsaved }, inOlder), askedFor: action.asked ?? null });
    }
    case "take-up-later":
      return inPile(state, state.inOlder);
    case "other-pile":
      return inPile({ ...state, askedFor: null }, !state.inOlder);
    case "pile-asked":
      // The screen was opened, or a run or an undo ended: any of them may read otherwise by now.
      return { ...staleWhere(state, () => true), reads: action.n };
    case "pile-read":
      return action.n === state.reads ? askedForIsRead(withAskedFor(withPile(state, action.pile))) : state;
    case "pile-failed": {
      const { pile } = state;
      const { n, message, problemId } = action;
      if (n !== state.reads) return state;
      const failed = { state: "failed" as const, message, problemId };
      return { ...state, pile: pile.state === "shown" ? { ...pile, failure: message, problemId } : failed };
    }
    case "asked":
      return withRead(state, action.scan, { n: action.n, failure: null });
    case "read":
      return state.details[action.scan]?.n === action.n ? wasRead(state, action.scan, action.detail) : state;
    case "read-failed":
      if (state.details[action.scan]?.n !== action.n) return state;
      return withRead(state, action.scan, { failure: action.message, problemId: action.problemId });
    case "picture":
      return { ...state, pictures: { ...state.pictures, [action.scan]: action.is } };
    case "picture-gone": {
      const { scan } = action;
      return state.pictures[scan] === "shown" ? { ...state, pictures: without(state.pictures, scan) } : state;
    }
    case "unseen-asked": {
      const { scan, n } = action;
      return withRead(state, scan, { unseen: { says: null, ...state.details[scan]?.unseen, n } });
    }
    case "unseen-told": {
      const { scan, n, why } = action;
      return state.details[scan]?.unseen?.n === n ? withRead(state, scan, { unseen: { n, ...why } }) : state;
    }
    case "again": {
      const { scan } = action;
      // A picture that is on the page stays there, and wouldn't say a second time that it's shown.
      const pictures = state.pictures[scan] === "failed" ? without(state.pictures, scan) : state.pictures;
      return { ...stale(state, scan), pictures };
    }
    case "chosen": {
      const { scan, choice } = action;
      return { ...state, chosen: { ...state.chosen, [scan]: { ...choiceOf(state, scan), ...choice } } };
    }
    case "lines":
      return withLines(state, action.scan, action.action);
    case "cash": {
      const { scan } = action;
      const [was, is] = [cashOf(state, scan), cashReducer(cashOf(state, scan), action.action)];
      if (is === was) return state;
      // The way to it may be among the reasons, which fold again.
      const asides = action.action.type === "open" ? without(state.asides, scan) : state.asides;
      return { ...state, asides, cash: { ...state.cash, [scan]: is } };
    }
    case "aside": {
      const { scan } = action;
      return { ...state, asides: { ...state.asides, [scan]: asideReducer(asideOf(state, scan), action.action) } };
    }
    case "later": {
      const { scan } = action;
      if (scan !== state.queue[0]) return state;
      const back = withoutOthers(state.back);
      return { ...state, queue: state.queue.slice(1), later: [...state.later, scan], back, gone: null, askedFor: null };
    }
    case "joined": {
      const { n, saves, runIsGoing } = action;
      const { scan } = saves;
      if (scan !== state.queue[0]) return state;
      const behind = action.undoing || inLine(state.line).length > 0;
      const line = joined(state.line, { ...saves, n, behind }, runIsGoing);
      // An undo that is on its way stays, with what comes of it. Any other that is open closes.
      const isUndoing = isSending(state.undo);
      const undo = isUndoing ? state.undo : { ...state.undo, n: state.undo.n + 1, open: null };
      const last = isUndoing ? state.last : null;
      const back = withoutOthers(without(state.back, scan));
      return { ...state, queue: state.queue.slice(1), back, line, last, gone: null, askedFor: null, undo };
    }
    case "answered": {
      const { going } = state.line;
      return going?.n === action.n ? answered(state, going, action.answer) : state;
    }
    case "run-over":
      return { ...state, line: runOver(state.line) };
    case "pause-over":
      return { ...state, line: pauseOver(state.line) };
    case "take-back": {
      const { line, click } = takenBack(state.line, action.n);
      if (click === null) return state;
      const { others, copies } = withoutCopies(line, click);
      const back = unsent({ ...withLine(state, others), gone: null, askedFor: null }, [click, ...copies]);
      return copies.length === 0 ? back : withBack(back, click.scan, { says: "", others: copiesBack(copies.length) });
    }
    case "back-seen":
      return { ...state, cameBack: 0 };
    case "line-pressed":
      return { ...state, lineOpen: !state.lineOpen };
    case "quit-asked":
      return { ...state, quit: "asked" };
    case "quit-stay":
    case "quit-refused":
      return { ...state, quit: null, line: setLeaving(state.line, false) };
    case "quit-without":
      return { ...state, line: setLeaving(state.line, true) };
    case "quit-sent":
      return { ...state, quit: "sent" };
    case "undo": {
      const undo = undoReducer(state.undo, action.action);
      if (undo.open?.phase.at !== "done") return { ...state, undo };
      // What was half done is taken back, so nothing of it is left to say.
      const { last, back } = state;
      if (!last?.isHalf) return { ...state, undo, last: null };
      return { ...withHalf(state, last.scan, false), undo, last: null, back: without(back, last.scan) };
    }
  }
}

// --- The pile ---

/** Whether a receipt is in the pile of the older ones. */
const isOlderOne = ({ receipts }: Pick<ReceiptsState, "receipts">, scan: string): boolean => receipts[scan]!.isOlder;

/** Goes through one of the piles, those left there too, after the others. */
function inPile(state: ReceiptsState, inOlder: boolean): ReceiptsState {
  const isHere = (scan: string) => isOlderOne(state, scan) === inOlder;
  const toGo = [...state.queue, ...state.rest];
  const here = [...toGo.filter(isHere), ...state.later.filter(isHere)];
  const [rest, later] = [toGo, state.later].map((scans) => scans.filter((scan) => !isHere(scan)));
  return { ...state, inOlder, queue: here, rest: rest!, later: later! };
}

/**
 * The pile shown is the one of the receipt in front. One that wasn't filed is in front again, also when the other pile
 * was there by then, and the title and the card would count it in both.
 */
function inFrontsPile(state: ReceiptsState): ReceiptsState {
  const [front] = state.queue;
  if (front === undefined || isOlderOne(state, front) === state.inOlder) return state;
  return inPile(state, !state.inOlder);
}

/** Puts the receipt the address asks for in front, from whichever pile it is in, once the pile that has it is read. */
function withAskedFor(state: ReceiptsState): ReceiptsState {
  const { askedFor: scan, queue, rest, later } = state;
  if (scan === null || ![...queue, ...rest, ...later].includes(scan)) return state;
  const pile = inPile(state, isOlderOne(state, scan));
  return { ...pile, queue: [scan, ...pile.queue.filter((s) => s !== scan)] };
}

/**
 * It has been looked for in a new read, so the next one leaves the front as it is. One that isn't there is told, but for
 * one the admin is filing: the line of receipts has it.
 */
function askedForIsRead(state: ReceiptsState): ReceiptsState {
  const { askedFor: scan, queue, receipts, line } = state;
  if (scan === null) return state;
  const isThere = queue[0] === scan || inLine(line).some((c) => c.scan === scan);
  const gone = isThere ? state.gone : (receipts[scan]?.what ?? "That receipt");
  return { ...state, askedFor: null, gone };
}

/** A filing that stopped half way is with the new ones, whatever its month: the next read of the pile says the same. */
function asNew(state: ReceiptsState, scan: string): ReceiptsState {
  return { ...state, receipts: { ...state.receipts, [scan]: { ...state.receipts[scan]!, isOlder: false } } };
}

/**
 * A new read of the pile: the receipt in front stays there. One that was filed since the read was asked for isn't put
 * back, and one that is in a later read was taken off its line.
 */
function withPile(state: ReceiptsState, { receipts, ...others }: WaitingReceipts): ReceiptsState {
  const { reads, line, unheard } = state;
  const gone = [...inLine(line).map((c) => c.scan), ...state.filed.filter((f) => f.beside >= reads).map((f) => f.scan)];
  const there = receipts.map((r) => r.scan).filter((scan) => !gone.includes(scan));
  // What became of an unheard one has to be told here, whatever the list says of it.
  const stays = (scan: string) => there.includes(scan) || unheard?.scan === scan;
  const later = state.later.filter(stays);
  const front = state.queue.slice(0, 1).filter(stays);
  const known = { ...state.receipts, ...Object.fromEntries(receipts.map((r) => [r.scan, r])) };
  const toGo = there.filter((scan) => !front.includes(scan) && !later.includes(scan));
  const isHere = (scan: string) => isOlderOne({ receipts: known }, scan) === state.inOlder;
  return {
    ...state,
    pile: { state: "shown", ...others, failure: null },
    receipts: known,
    queue: [...front, ...toGo.filter(isHere)],
    rest: toGo.filter((scan) => !isHere(scan)),
    later,
    filed: state.filed.filter((f) => !there.includes(f.scan)),
    // Undone on the Runs page, it isn't the last one done any more. One half done is in the pile anyway.
    last: state.last !== null && !state.last.isHalf && there.includes(state.last.scan) ? null : state.last,
  };
}

const off = (state: ReceiptsState, scan: string): ReceiptsState => ({
  ...state,
  queue: state.queue.filter((s) => s !== scan),
  rest: state.rest.filter((s) => s !== scan),
  later: state.later.filter((s) => s !== scan),
});

function without<T>(of: Readonly<Record<string, T>>, key: string): Record<string, T> {
  return Object.fromEntries(Object.entries(of).filter(([k]) => k !== key));
}

// --- A receipt ---

const UNREAD: ReceiptRead = { n: null, detail: null, fresh: false, failure: null };
const NOTHING_CHOSEN: Choice = { why: null, text: "", isTotalRight: false };

const choiceOf = ({ chosen }: ReceiptsState, scan: string): Choice => chosen[scan] ?? NOTHING_CHOSEN;

function withRead(state: ReceiptsState, scan: string, change: Partial<ReceiptRead>): ReceiptsState {
  return { ...state, details: { ...state.details, [scan]: { ...(state.details[scan] ?? UNREAD), ...change } } };
}

function stale(state: ReceiptsState, scan: string): ReceiptsState {
  return withStaleLines(withRead(state, scan, { n: null, fresh: false, failure: null }), scan);
}

/**
 * The lines that were found and picked for a receipt, or as what it is a copy of, are asked for again, and what filing it on
 * the Cash tab would do.
 */
function withStaleLines(state: ReceiptsState, scan: string): ReceiptsState {
  const { [scan]: choice } = state.lines;
  const { [scan]: aside } = state.asides;
  const { [scan]: form } = state.cash;
  return {
    ...state,
    ...(choice && { lines: { ...state.lines, [scan]: staleChoice(choice) } }),
    ...(aside && { asides: { ...state.asides, [scan]: { ...aside, find: staleChoice(aside.find) } } }),
    ...(form && { cash: { ...state.cash, [scan]: staleCash(form) } }),
  };
}

/**
 * What was read of each such receipt is read again before anything is done with it. Something changed on the lines, so
 * those that were found or picked for any receipt are asked for again too.
 */
function staleWhere(state: ReceiptsState, isOld: (detail: ScanDetail | null) => boolean): ReceiptsState {
  return Object.entries(state.details).reduce(
    (to, [scan, { detail }]) => (isOld(detail) ? stale(to, scan) : withStaleLines(to, scan)),
    state,
  );
}

/** Whether what was read of a receipt offers this bank line, or is on it. */
const namesLine =
  ({ year, key }: ReceiptLineName) =>
  (detail: ScanDetail | null): boolean =>
    [...(detail?.bank?.lines ?? []), ...(detail?.on ? [detail.on] : [])].some((l) => l.year === year && l.key === key);

/** A receipt was read. One that is placed by now leaves the pile, and what became of an unheard filing is known. */
function wasRead(state: ReceiptsState, scan: string, detail: ScanDetail): ReceiptsState {
  const was = state.details[scan]?.unseen;
  const unseen = was && { ...was, n: null };
  const read = untickedSince(state, withRead(state, scan, { detail, fresh: true, unseen }), scan);
  const heard = state.unheard?.scan === scan ? state.unheard : null;
  // One that stopped half way is on its line or set aside, and still needs the admin. So may one that the Mac is still
  // reading.
  const isOpen = detail.state === "open";
  const isHalfDone = detail.finish !== null || !!detail.aside?.rest || detail.halfOnCash === true;
  if (isOpen || isHalfDone || detail.stillReading) {
    const { finish, aside, halfOnCash } = state.details[scan]?.detail ?? {};
    // It was half done and is open again, by an undo on the Runs page: what the click left isn't so any more.
    const isTakenBack = !isHalfDone && isOpen && !!(finish ?? aside?.rest ?? halfOnCash);
    const last = isHalfOf(state, scan) ? null : state.last;
    const taken = { ...withHalf(read, scan, false), back: without(read.back, scan), last };
    const placed = isHalfDone ? asNew(read, scan) : isTakenBack ? taken : read;
    if (heard === null) return placed;
    const others = state.back[scan]?.others ?? null;
    return { ...withBack(placed, scan, { says: readSince(heard, !isOpen), others }), unheard: null };
  }
  // Its file is out of the inbox after all, which the click couldn't know: that Change holds all of it.
  if (detail.onCash && isHalfOf(state, scan)) {
    const last = { ...state.last!, isHalf: undefined };
    const all = [...state.filed, { scan, beside: state.reads, isAside: false }];
    return { ...off(read, scan), back: without(read.back, scan), filed: all, last };
  }
  // Filed by that click only when it is on the line it sent: elsewhere, somebody else placed it.
  if (heard !== null && isWhatItSent(heard, detail)) return { ...filed(off(read, scan), heard, null), unheard: null };
  const gone = state.back[scan] ? state.receipts[scan]!.what : state.gone;
  return { ...off(read, scan), gone, unheard: heard === null ? state.unheard : null };
}

/** Whether the last click filed half of this receipt on the Cash tab. */
const isHalfOf = ({ last }: ReceiptsState, scan: string): boolean => last?.isHalf === true && last.scan === scan;

/** Keeps with the receipt that a click filed half of it on the Cash tab, or that this was undone. */
const withHalf = (state: ReceiptsState, scan: string, isHalf: boolean): ReceiptsState =>
  cashOf(state, scan).isHalf === isHalf
    ? state
    : { ...state, cash: { ...state.cash, [scan]: { ...cashOf(state, scan), isHalf } } };

function isWhatItSent({ body }: Saving, detail: ScanDetail): boolean {
  if (isSetAside(body)) return detail.state === "set-aside";
  return detail.state === "filed" && (isOnCashTab(body) ? detail.onCash === true : namesLine(body.line)(detail));
}

/** The word on a total was on the sentence that stood there then. An offer that asks about another total asks anew. */
function untickedSince(was: ReceiptsState, is: ReceiptsState, scan: string): ReceiptsState {
  const asks = (state: ReceiptsState) => filingOf(state, scan)?.offer?.needs?.why;
  const choice = is.chosen[scan];
  if (choice === undefined || asks(was) === asks(is)) return is;
  return { ...is, chosen: { ...is.chosen, [scan]: { ...choice, isTotalRight: false } } };
}

/** The receipts to ask for now. */
export function receiptsToRead({ queue, details }: ReceiptsState): string[] {
  return queue.slice(0, READ_AHEAD).filter((scan) => {
    const { n, failure } = details[scan] ?? UNREAD;
    return n === null && failure === null;
  });
}

const linesOf = ({ lines }: ReceiptsState, scan: string): LineChoice => lines[scan] ?? NO_CHOICE;
const asideOf = ({ asides }: ReceiptsState, scan: string): AsideChoice => asides[scan] ?? NOTHING_ASIDE;

function withLines(state: ReceiptsState, scan: string, action: LineAction): ReceiptsState {
  const was = linesOf(state, scan);
  const is = lineReducer(was, action, (state.details[scan] ?? UNREAD).detail);
  if (is === was) return state;
  const next = { ...state, lines: { ...state.lines, [scan]: is } };
  if (action.type !== "picked") return untickedSince(state, next, scan);
  // Why the amounts differ, and the word on the total, were for the line that was there before. So was why it wasn't filed,
  // but not that half of it is done, or that nobody knows yet.
  const before = filingOf(state, scan)?.line;
  const isAnother = before === undefined || lineId(before) !== action.line;
  const isOver = isAnother && state.unheard?.scan !== scan && state.back[scan]?.rest.length === 0;
  return {
    ...next,
    chosen: without(state.chosen, scan),
    back: isOver ? without(state.back, scan) : state.back,
  };
}

/**
 * What to ask about the bank lines for the receipt in front: what the search finds, and the offer of the picked line.
 * `forCopy`: the search is for what it may be a copy of.
 */
export function linesToAsk(state: ReceiptsState): {
  scan: string;
  search: ReturnType<typeof searchToAsk>;
  forCopy: boolean;
  offer: ReceiptLineName | null;
} | null {
  const [scan] = state.queue;
  if (scan === undefined) return null;
  const { detail, fresh } = state.details[scan] ?? UNREAD;
  // Read again, the receipt may have the offer itself, or be placed.
  if (!fresh) return null;
  const { isCopy, find } = asideOf(state, scan);
  const mayChoose = canChoose(state, scan) && !isCashOpen(state, scan);
  if (!mayChoose && !isCopy) return null;
  const choice = linesOf(state, scan);
  const isShown = choice.isOpen || needsLine(filingOf(state, scan));
  const search = isCopy ? searchToAsk(find) : isShown ? searchToAsk(choice) : null;
  return { scan, search, forCopy: isCopy, offer: mayChoose ? offerToAsk(choice, detail) : null };
}

/** Whether the admin can say which line it goes on: not for one that is on a line, has a page missing or can't be shown. */
function canChoose(state: ReceiptsState, scan: string): boolean {
  const { detail } = state.details[scan] ?? UNREAD;
  // What it's filed as comes from its own text, so nothing is filed while the Mac is still at that.
  if (!detail?.bank || detail.stillReading) return false;
  return detail.finish === null && detail.pages > 0 && state.pictures[scan] !== "failed";
}

/** Whether there is no line it can be filed on, so that the admin has to say which. */
function needsLine(filing: Filing | null): boolean {
  if (filing === null) return true;
  const { offer, picked } = filing;
  return offer === null && (picked === null || picked.why !== null);
}

const cashOf = ({ cash }: ReceiptsState, scan: string): CashForm => cash[scan] ?? NO_CASH;

/** Whether the app offers the Cash tab for it at all. */
const canGoOnCash = (state: ReceiptsState, scan: string): boolean =>
  canChoose(state, scan) && state.details[scan]!.detail!.canGoOnCash === true;

/**
 * Whether the Cash tab's card stands in the place of the bank lines: for a receipt that reads as paid in cash, and for one
 * the admin said was, until they go to the bank lines.
 */
function isCashOpen(state: ReceiptsState, scan: string): boolean {
  if (!canGoOnCash(state, scan)) return false;
  const { detail } = state.details[scan]!;
  return cashOf(state, scan).isOpen ?? (detail!.paidInCash === true && filingOf(state, scan) === null);
}

/** What to ask about filing the receipt in front on the Cash tab. */
export function cashAsk(state: ReceiptsState): { scan: string; key: string; afterMs: number } | null {
  const [scan] = state.queue;
  if (scan === undefined || !isCashOpen(state, scan)) return null;
  const { detail, fresh } = state.details[scan]!;
  const asks = fresh ? cashToAsk(cashOf(state, scan), detail!) : null;
  return asks && { scan, ...asks };
}

/** The filing a receipt has to offer: the rest of one that stopped half way, or the one on its picked or suggested line. */
interface Filing {
  line: PickedLine["line"];
  /** Null when it can't be filed there from here, or when it isn't known yet. */
  offer: FilingOffer | null;
  finishes: boolean;
  /** Of a line the admin picked: why it can't be filed there, and whether the offer is on its way or didn't come. */
  picked: ({ why: string | null } & Pick<PickedLine, "fresh" | "failure" | "problemId">) | null;
}

function filingOf(state: ReceiptsState, scan: string): Filing | null {
  const { detail } = state.details[scan] ?? UNREAD;
  if (detail?.finish && detail.on) return { line: detail.on, offer: detail.finish, finishes: true, picked: null };
  if (detail?.stillReading) return null;
  const picked = detail?.bank ? pickedLine(linesOf(state, scan), detail) : null;
  const suggested = detail?.bank?.lines.find((l) => l.suggested);
  const own = picked?.line ?? suggested;
  if (own !== undefined && isLineTaken(state, own))
    return { line: own, offer: null, finishes: false, picked: { why: LINE_TAKEN, fresh: true, failure: null } };
  if (picked !== null) {
    const { line, offer, fresh, failure, problemId } = picked;
    return {
      line,
      offer: offer?.offer ?? null,
      finishes: false,
      picked: { why: offer?.why ?? null, fresh, failure, problemId },
    };
  }
  if (suggested === undefined) return null;
  return { line: suggested, offer: suggested.file, finishes: false, picked: null };
}

/** Whether a receipt in the line goes on this bank line. One that is set aside goes on none. */
const isLineTaken = ({ line }: ReceiptsState, bankLine: ReceiptLineName): boolean =>
  inLine(line).some(({ body }) => "line" in body && lineId(body.line) === lineId(bankLine));

/** Why the amounts differ, as it stands on the screen: with no tip to choose, only another reason is left. */
function reasonOf(state: ReceiptsState, scan: string, tipOffered: boolean): FileReceiptBody["reason"] | null {
  const { why, text } = choiceOf(state, scan);
  if (tipOffered && why === "tip") return { kind: "tip" };
  if (tipOffered && why === null) return null;
  return text.trim() === "" ? null : { kind: "other", text: text.trim() };
}

/** What the admin has to look at on the receipt first, and select a box for; null for nothing. */
function lookFor(needs: FilingOffer["needs"]): { label: string; waits: string } | null {
  switch (needs?.field) {
    case "total":
      return { label: RECEIPTS_WORDS.isTotalRight, waits: "Look at the total on the receipt first." };
    case "money-in":
      return { label: RECEIPTS_WORDS.isMoneyIn, waits: "Look at the receipt first: This bank line is money in." };
    case "month":
      return { label: RECEIPTS_WORDS.isMonthRight, waits: "Look at the bank line's date first." };
    default:
      return null;
  }
}

/** What a click saves, or why it does nothing now; null in `waits` where there is nothing to say of it. */
type Press = { saves: ToSave } | { waits: string | null };

/** Whether a receipt's first page is on screen, or can't be; undefined while it is on its way. */
const pictureOf = ({ pictures, details }: ReceiptsState, scan: string) =>
  details[scan]?.detail?.pages === 0 ? "failed" : pictures[scan];

/**
 * The receipt in front, when it can't be shown and why has to be asked for: a page that asks for a picture isn't told why
 * none came. Once for each read of it.
 */
export function unseenToAsk(state: ReceiptsState): string | null {
  const [scan] = state.queue;
  if (scan === undefined) return null;
  const { fresh, unseen } = state.details[scan] ?? UNREAD;
  return fresh && unseen?.n == null && pictureOf(state, scan) === "failed" ? scan : null;
}

/** Why nothing can be done with the receipt in front now, whatever the click; null when something can. */
function waitsFor(state: ReceiptsState, scan: string): { waits: string | null } | null {
  const { fresh, failure } = state.details[scan] ?? UNREAD;
  // Why it couldn't be read stands under the receipt.
  if (!fresh) return { waits: failure === null ? "Reading the receipt again..." : null };
  if (pictureOf(state, scan) === undefined) return { waits: "Waiting for the receipt's picture..." };
  return null;
}

/** What a click sets the receipt in front aside with, for this reason; null when it can't be. One that can't be drawn can. */
function asidePress(state: ReceiptsState, reason: AsideReason, copyOf?: SetAsideBody["copyOf"]): Press | null {
  const [scan] = state.queue;
  const aside = scan === undefined ? null : state.details[scan]?.detail?.aside;
  if (scan === undefined || !aside) return null;
  const waits = waitsFor(state, scan);
  if (waits !== null) return waits;
  if (state.stands !== scan) return { waits: null };
  const body = { reason, mark: aside.mark, ...(copyOf === undefined ? {} : { copyOf }) };
  return { saves: { scan, name: ASIDE_NAMES[reason], body, finishes: aside.rest !== null } };
}

/** What a click that files would save for the receipt in front, or why it can't be clicked now; null when it has none. */
function pressOf(state: ReceiptsState): Press | null {
  const [scan] = state.queue;
  if (scan === undefined) return null;
  const rest = state.details[scan]?.detail?.aside?.rest;
  if (rest) return asidePress(state, rest);
  if (isCashOpen(state, scan)) {
    const press = waitsFor(state, scan) ?? cashPress(cashOf(state, scan), state.details[scan]!.detail!);
    if ("waits" in press) return press;
    // What it was shown is from before that one was filed there, so the server would refuse it.
    if (inLine(state.line).some((c) => isOnCashTab(c.body) && c.name === press.name))
      return { waits: CASH_WORDS.lineTaken };
    // After half a filing this is a Change of its own, and its undo would leave the line that the first one added.
    const finishes = cashOf(state, scan).isHalf;
    return state.stands === scan ? { saves: { scan, ...press, finishes } } : { waits: null };
  }
  const filing = filingOf(state, scan);
  if (filing === null || needsLine(filing) || pictureOf(state, scan) === "failed") return null;
  const { offer, picked, finishes } = filing;
  // The offer of a picked line may still be on its way, or didn't come.
  if (offer === null && picked!.failure !== null) return null;
  const waits = waitsFor(state, scan);
  if (waits !== null) return waits;
  // Why the offer didn't come stands beside the line.
  if (offer === null || picked?.fresh === false) return { waits: picked?.failure ? null : LINE_WORDS.checking };
  const { name, year, key } = filing.line;
  const { mark, needs, differs } = offer;
  const body: FileReceiptBody = { line: { year, key }, mark };
  const look = lookFor(needs);
  if (look !== null) {
    if (!choiceOf(state, scan).isTotalRight) return { waits: look.waits };
    body.isTotalRight = true;
  }
  if (differs !== null) {
    const reason = reasonOf(state, scan, differs.tipOffered);
    if (!reason) return { waits: "Say why the amounts differ first." };
    body.reason = reason;
  }
  // Over in a moment, so there is nothing to say of it.
  return state.stands === scan ? { saves: { scan, name, body, finishes } } : { waits: null };
}

/** What a click on Yes, File It puts in the line; null when it does nothing. `scan` is the receipt it was made on. */
export function receiptToFile(state: ReceiptsState, scan: string): ToSave | null {
  if (scan !== state.queue[0]) return null;
  return savesOf(pressOf(state));
}

/** The same for a click that sets it aside. A copy comes with what it is a copy of. */
export function receiptToSetAside(
  state: ReceiptsState,
  scan: string,
  { reason, copyOf }: Pick<SetAsideBody, "reason" | "copyOf">,
): ToSave | null {
  return scan === state.queue[0] ? savesOf(asidePress(state, reason, copyOf)) : null;
}

const savesOf = (press: Press | null) => (press !== null && "saves" in press ? press.saves : null);

// --- What came of it ---

function withBack(
  state: ReceiptsState,
  scan: string,
  { says, rest = [], others, problemId }: Partial<Back> & Pick<Back, "says" | "others">,
): ReceiptsState {
  return { ...state, back: { ...state.back, [scan]: { says, rest, others, problemId } } };
}

/** Once the admin goes on to the others, what was said of them may not be so any more. */
const withoutOthers = (back: ReceiptsState["back"]): ReceiptsState["back"] =>
  Object.fromEntries(
    Object.entries(back)
      .filter(([, { says }]) => says !== "")
      .map(([scan, why]) => [scan, { ...why, others: null }]),
  );

/** All of it, a sentence each: why it is back first, when there is a why. */
const backSays = ({ says, rest, others }: Back): string[] =>
  [says, ...rest, others ?? ""].filter((sentence) => sentence !== "");

function filed(
  state: ReceiptsState,
  { scan, name, body }: Saving,
  change: string | null,
  { missed, problemId }: Pick<Extract<Came, { is: "filed" }>, "missed" | "problemId"> = {},
): ReceiptsState {
  const others = staleBeside(state, body);
  const isAside = isSetAside(body);
  return {
    ...others,
    filed: [...state.filed, { scan, beside: state.reads, isAside }],
    // Should it come back, by an undo, it is another one to look at.
    details: without(others.details, scan),
    chosen: without(state.chosen, scan),
    lines: without(others.lines, scan),
    cash: without(others.cash, scan),
    asides: without(state.asides, scan),
    back: without(state.back, scan),
    last: { scan, name, change, isAside, missed, problemId },
  };
}

/**
 * Another receipt may have been offered the line that is taken now. One on the Cash tab takes no bank line, but its line may
 * be what another cash receipt was shown. One that is set aside takes none.
 */
function staleBeside(state: ReceiptsState, body: Saving["body"]): ReceiptsState {
  if (isSetAside(body)) return state;
  return staleWhere(state, isOnCashTab(body) ? () => false : namesLine(body.line));
}

/** With nothing in the line there is no list of it to leave open. */
function withLine(state: ReceiptsState, line: ClickLine<Saving>): ReceiptsState {
  return { ...state, line, lineOpen: state.lineOpen && inLine(line).length > 0 };
}

/** These were never sent: they are in front again, in their order. What was read of them may be old by now. */
function unsent(state: ReceiptsState, clicks: readonly Saving[]): ReceiptsState {
  const scans = clicks.map((c) => c.scan);
  return scans.reduce(stale, { ...state, queue: [...scans, ...state.queue] });
}

/** What an answer means for those behind it. */
function forTheLine(answer: FileAnswer): LineAnswer {
  switch (answer.is) {
    case "filed":
      return "done";
    case "refused":
    case "run":
      return answer.is;
    case "not-yet":
      return { notYetMs: answer.ms };
    default:
      return "stop";
  }
}

/** Said of the receipts that came back with one that stopped the line: `n` of them. */
const othersBack = (n: number): string | null =>
  n === 0
    ? null
    : n === 1
      ? "The other receipt isn't saved, and is back in the pile."
      : `The other ${n} receipts aren't saved, and are back in the pile.`;

/** Said of one that was taken back, when `n` waited to be set aside as a copy of it. */
const copiesBack = (n: number): string =>
  n === 1 ? "The copy of this one is back in the pile too." : `The ${n} copies of this one are back in the pile too.`;

/**
 * The line without those that wait to be set aside as a copy of this one, which isn't going on its bank line now. They name
 * that line, and another receipt can be on it by their turn: they would be noted as copies of that.
 */
function withoutCopies(line: ClickLine<Saving>, { body }: Saving): { others: ClickLine<Saving>; copies: Saving[] } {
  const isCopy = ({ body: own }: Saving): boolean =>
    "line" in body &&
    "copyOf" in own &&
    own.copyOf !== undefined &&
    "key" in own.copyOf &&
    own.copyOf.year === body.line.year &&
    own.copyOf.key === body.line.key;
  const copies = line.waiting.filter(isCopy);
  return { others: { ...line, waiting: line.waiting.filter((c) => !isCopy(c)) }, copies };
}

function answered(state: ReceiptsState, saving: Saving, answer: FileAnswer): ReceiptsState {
  const { scan, finishes } = saving;
  const { others, copies } =
    answer.is === "refused" ? withoutCopies(state.line, saving) : { others: state.line, copies: [] };
  const { line: next, back } = lineAnswered(others, forTheLine(answer));
  // One that was to be saved before the app quits is sent again all the same, and the app quits after it.
  if (answer.is === "not-yet") return withLine(state, next);
  // The app quits only after one that was filed: of any other the admin has to see what became of it.
  const isFiled = answer.is === "filed";
  const line = isFiled ? next : setLeaving(next, false);
  const quit = isFiled ? state.quit : null;
  // Those behind it are answered within seconds, before anybody has read it.
  const stoppedRun = answer.stoppedRun ?? (saving.behind ? state.stoppedRun : null);
  const done = { ...withLine(state, line), quit, stoppedRun };
  if (answer.is === "run") return done;
  // What finished a filing is a Change of its own, and its undo would leave the first half.
  if (answer.is === "filed") return filed(done, saving, finishes ? null : answer.change, answer);
  const unfiled = [...back.slice(1), ...copies];
  const behind = unsent(done, unfiled);
  const cameBack = state.cameBack + 1 + unfiled.length;
  const front = { ...behind, queue: [scan, ...behind.queue], cameBack };
  const told = stale(whyBack(front, saving, answer, unfiled.length), scan);
  if (answer.is !== "half" || !isOnCashTab(saving.body)) return told;
  // What is in of it can be undone. Filed again, it goes on its line if that is in, since the preview looks at the tab.
  const { name } = saving;
  const change = finishes ? null : (answer.change ?? null);
  return { ...withHalf(told, scan, true), last: { scan, name, change, isAside: false, isHalf: true } };
}

/** Why it is in front again, with `unfiled` others. It is read again before anything is done with it. */
function whyBack(
  front: ReceiptsState,
  saving: Saving,
  answer: Extract<FileAnswer, { is: "half" | "refused" | "failed" | "unheard" }>,
  unfiled: number,
): ReceiptsState {
  const { scan, finishes } = saving;
  const others = othersBack(unfiled);
  const what = finishes ? "The rest wasn't done" : `This wasn't ${saidOf(saving).did}`;
  switch (answer.is) {
    case "half":
      // The page then says what is left of it. The line may be taken, also for another receipt that was offered it.
      return withBack(staleBeside(front, saving.body), scan, { ...answer, others });
    case "refused":
    case "failed":
      return withBack(front, scan, { ...answer, says: `${what}: ${answer.says}`, others });
    case "unheard":
      return {
        ...withBack(front, scan, { says: noAnswer(saving), others }),
        unheard: { ...saving, withIt: 1 + unfiled },
      };
  }
}

export function answerOf(status: number, body: ReceiptFiled | ReceiptNotFiled): FileAnswer {
  const { stoppedRun } = body;
  return { ...cameOf(status, body), ...(stoppedRun === undefined ? {} : { stoppedRun }) };
}

function cameOf(status: number, body: ReceiptFiled | ReceiptNotFiled): Came {
  // The undo of half a filing would leave the receipt on its line.
  if (!("error" in body)) return { is: "filed", change: body.onlyTheRest ? null : body.change };
  const { error: says, runGoing, notYetMs, refusesAll, done = [], left, problemId } = body;
  if (notYetMs !== undefined) return { is: "not-yet", ms: notYetMs };
  if (left !== undefined) return { is: "half", says, rest: [...done, ...left], problemId };
  if (runGoing) return { is: "run" };
  // Settings or the run lock: the next receipt would be refused too.
  if (refusesAll) return { is: "failed", says, problemId };
  if (status < 500) return { is: "refused", says, problemId };
  // Only a 502 says that nothing was written.
  return status === 502 ? { is: "failed", says, problemId } : { is: "unheard" };
}

/** The same of a filing on the Cash tab, which says more: what isn't in, and the Change that holds half of it. */
export function cashAnswerOf(status: number, body: CashFiled | CashNotFiled): FileAnswer {
  const answer = answerOf(status, body);
  if (answer.is === "filed" && "missed" in body) return { ...answer, missed: body.missed, problemId: body.problemId };
  return answer.is === "half" && "error" in body ? { ...answer, change: body.change ?? null } : answer;
}

/** What closing the window, a run and an undo wait for; null when nothing is being saved. */
export function receiptSaving({ line }: ReceiptsState): string | null {
  const n = inLine(line).length;
  if (n === 0) return null;
  return n === 1 ? `${stillSaved(n)}. Try again once it is.` : `${stillSaved(n)}. Try again once they are.`;
}

const stillSaved = (n: number): string => `${counted(n)} ${n === 1 ? "is" : "are"} still being saved`;

/** The one the app saves before it quits, on its way or not its turn yet; null for none, and once it is saved. */
const savedFirst = (line: ClickLine<Saving>): Saving | null =>
  inLine(line).find((c) => c.n === line.leaving?.after) ?? null;

/** The question after Quit, while receipts are in the line; null when it isn't asked. */
export function quitQuestion(state: ReceiptsState): {
  title: string;
  says: string | null;
  stay: string;
  /** Null once it was clicked. */
  leave: string | null;
} | null {
  const { quit, line } = state;
  if (quit === null) return null;
  const stay = "Keep the App Open";
  const [n, waiting] = [inLine(line).length, line.waiting.length];
  const first = savedFirst(line);
  if (first !== null)
    return { title: "Quitting once it's saved...", says: `${nameInLine(state, first)}.`, stay, leave: null };
  if (quit === "sent" || line.leaving !== null) return { title: "Quitting...", says: null, stay, leave: null };
  if (n === 0) return { title: "Quit the App?", says: "No receipt is being saved any more.", stay, leave: "Quit" };
  const title = `${counted(n)} ${n === 1 ? "isn't" : "aren't"} saved yet`;
  if (waiting === 0) return { title, says: "The app can quit once it is.", stay, leave: "Quit Once It's Saved" };
  const one = waiting === 1;
  const which =
    line.going === null
      ? `If you quit now, ${counted(waiting)}`
      : `One is being saved now, and the app quits after it. The other ${one ? "one" : waiting}`;
  const says = `${which} ${one ? "won't be saved, and shows" : "won't be saved, and show"} on the Receipts page again next time.`;
  return { title, says, stay, leave: one ? "Quit Without It" : "Quit Without Them" };
}

/** What lets the line go on, and after how long; null while nothing holds it, or a run is still going. */
export function lineGoesOn(
  { line }: ReceiptsState,
  { runIsGoing }: Pick<Held, "runIsGoing">,
): { type: "run-over" | "pause-over"; ms: number } | null {
  if (line.pause !== null) return { type: "pause-over", ms: line.pause.ms };
  return line.runGoing && line.going === null && !runIsGoing ? { type: "run-over", ms: RUN_OVER_MS } : null;
}

/** Whether Quit asks first, and doesn't quit at once. */
export const quitAsks = ({ line }: ReceiptsState): boolean => inLine(line).length > 0;

/** Whether the app can quit now: the admin wants to, and the one it saves first is saved. */
export const quitsNow = ({ quit, line }: ReceiptsState): boolean =>
  quit === "asked" && line.leaving !== null && savedFirst(line) === null;

/**
 * How many receipts the browser keeps in mind, for when the app closes before they are saved. It holds the number alone.
 * 0: nothing is kept. After Quit Without Them the admin knows already.
 */
export function unsavedToKeep({ quit, line, unheard, unsaved }: ReceiptsState): number {
  if (quit === "sent") return 0;
  // With no answer the app itself may be gone. Until the receipt could be read again, those that came back count too.
  const cutOff = unheard === null ? 0 : unheard.withIt;
  return inLine(line).length + cutOff + (unsaved?.isShown === false ? unsaved.n : 0);
}

/** The state to start with, by what the browser kept: null for nothing, or when it can't say. */
export function startingWith(kept: string | null): ReceiptsState {
  const n = kept !== null && /^[1-9]\d{0,5}$/.test(kept) ? Number(kept) : 0;
  return n === 0 ? noReceipts : { ...noReceipts, unsaved: { n, isShown: false } };
}

/** The one on its way may have been saved all the same. */
const closedMeanwhile = (n: number): string =>
  n === 1
    ? "The app closed while 1 receipt was still being saved. If it wasn't saved, it's here again."
    : `The app closed while ${n} receipts were still being saved. Any that weren't saved are here again.`;

// --- What to draw ---

/** What the rest of the app is busy with. */
export interface Held {
  runIsGoing: boolean;
  /** Nothing can be undone now. */
  noUndo: boolean;
}

/** How many of one pile have no decision yet, those left for later too. */
const undecided = (state: ReceiptsState, inOlder: boolean): number =>
  [...state.queue, ...state.rest, ...state.later].filter((scan) => isOlderOne(state, scan) === inOlder).length;

/** Beside Receipts in the sidebar: the new ones only. */
export function receiptsCount(state: ReceiptsState): { shown: string; said: string } | null {
  const { pile } = state;
  const n = undecided(state, false);
  if (pile.state !== "shown" || n === 0) return null;
  const said = `${counted(n)} ${n === 1 ? "needs" : "need"} you`;
  return pile.missing === null
    ? { shown: String(n), said }
    : { shown: `${n}+`, said: `At least ${said}. ${pile.missing}` };
}

const counted = (n: number): string => `${n} ${n === 1 ? "receipt" : "receipts"}`;

/** On every other page: that receipts came back to the pile since this screen was open. Null for none. */
export function receiptsBack({ cameBack }: ReceiptsState): { says: string; open: string } | null {
  if (cameBack === 0) return null;
  const says = `${counted(cameBack)} ${cameBack === 1 ? "is" : "are"} back on the Receipts page, which says why.`;
  return { says, open: "Open Receipts" };
}

/** How the last click goes or ended, for a screen reader, on whichever page the admin is by then. */
export function receiptsStatus({ line, last, queue, back, undo, stoppedRun }: ReceiptsState): string | null {
  const front = back[queue[0] ?? ""];
  const undone = undoStatus(undo);
  if (undone !== null) return undone;
  const { missed } = last ?? {};
  const isMore = missed !== undefined || inLine(line).length > 0;
  const filed = last === null ? [] : [`${isOf(last)}: ${last.name}${isMore ? "." : ""}`, ...(missed ? [missed] : [])];
  const came = front === undefined ? filed : backSays(front);
  // Why one came back isn't said again each time another is saved. One that is sent again and again is said once.
  const [next] = inLine(line);
  if (front === undefined && next !== undefined) {
    const saving = isSetAside(next.body) ? "Setting the receipt aside..." : `Saving ${next.name}...`;
    came.push(line.runGoing ? `${inLineSays(line)}.` : saving);
  }
  if (stoppedRun !== null) came.push(stoppedRun);
  return came.length === 0 ? null : came.join(" ");
}

const isOf = ({ isAside, isHalf }: NonNullable<ReceiptsState["last"]>): string =>
  isAside ? "Set aside" : isHalf ? "Filed in part" : "Filed";

export interface LineView {
  key: string;
  month: string;
  date: string;
  vendor: string;
  amount: string;
  /** What speaks for it, or against it; null for the one it is on. */
  says: string | null;
}

/** Where Report a Problem stands: beside what is said of the click, or after the buttons, when one of them finishes it. */
interface ReportWay {
  problemId: string;
  after: "words" | "buttons";
}

export interface FrontView {
  scan: string;
  back: { says: string; rest: string[]; report?: ReportWay } | null;
  says: string;
  /**
   * For a screen reader: whether the receipt can be filed on the line the admin picked, or why not, and that it can be on the
   * Cash tab. "" for nothing to say.
   */
  said: string;
  /** Under it: both amounts, or what can't be done here. */
  notes: string[];
  /** Its one bank line, or those it may belong to when none is suggested. */
  lines: LineView[];
  /** What it reads as, where its file goes and what Details gets. */
  facts: { term: string; texts: string[] }[];
  /** The server's sentence on a total that isn't sure, a line of money in or a date in another month, with the box to select. */
  total: { says: string; label: string; isRight: boolean } | null;
  /** Why the amounts differ. `why` is null when there is no tip to choose, and `text` when there is nothing to type. */
  reason: { why: { tip: boolean; other: boolean } | null; text: string | null } | null;
  /** Null when it can't be filed here. `waits`: why a click does nothing now, or that it's saved only after a run. */
  file: { label: string; inert: boolean; waits: string | null } | null;
  /** What names the line the admin picked, for the `picked` action; null when none is. */
  pickedLine: string | null;
  /** Why it couldn't be asked what filing it on the picked line would do. */
  unoffered: string | null;
  /** With it: the problem to report. */
  unofferedProblem?: string;
  /** The button that opens the choice of another line, and folds it. */
  another: { isOpen: boolean } | null;
  /** The other lines it may go on, with the search. */
  choose: LineChoiceView | null;
  /** Filing it on the Cash tab, in the place of the bank lines. */
  cash: CashView | null;
  /** The button to the Cash tab's card, or from it back to the bank lines. `isOpen`: what a click makes of the card. */
  toOther: { label: string; isOpen: boolean } | null;
  /**
   * What it is instead; null while it can't be set aside. `waits`: why a click does nothing now, unless `file` says it.
   * `toCash`: the way to the Cash tab's card, among the reasons while a bank line stands in its place.
   */
  aside: (AsideView & { inert: boolean; waits: string | null; toCash: { label: string; says: string } | null }) | null;
  /** The receipt couldn't be read or drawn, or the Mac is still reading it. Trying again may help. */
  problem: string | null;
  /** With it: the problem to report. Not while that of a click is there: it says what the admin was doing. */
  problemId?: string;
  pdfs: { label: string; address: string }[];
  /** Where the focus goes when the receipt comes up: Enter files one that asks nothing. */
  focus: "file" | "says";
}

export interface ReceiptsView {
  title: string;
  loading: boolean;
  /** The pile couldn't be read. */
  failure: string | null;
  /** The problem to report, when the newest read of the pile failed. */
  pileProblem?: string;
  notices: string[];
  front: FrontView | null;
  /** The pages to have on the page, the next receipt's first one hidden: nothing keeps a copy of a picture. */
  pictures: { scan: string; hidden: boolean; pages: { address: string; alt: string }[] }[];
  /** "Filed", and the bank line it is about. */
  last: { is: string; name: string; undo: UndoButton | null; note: string | null; problemId?: string } | null;
  /** Those in the line. `list` is null while it is folded; `isSent`: it can't be taken back any more. */
  saving: { says: string; list: { n: number; name: string; isSent: boolean }[] | null } | null;
  undo: UndoPanel | null;
  undoFocus: { n: number; at: UndoFocus } | null;
  /** The undo's requests. */
  asks: ReturnType<typeof undoAsks>;
  sends: ReturnType<typeof undoSends>;
  end: { title: string; says: string; again: string | null } | null;
  /** The way to the other pile. */
  other: { says: string; label: string } | null;
  /** Said once for each receipt that comes up. */
  spoken: string;
}

export function receiptsView(state: ReceiptsState, held: Held): ReceiptsView {
  const { pile, inOlder, queue, receipts, undo } = state;
  const [front] = queue;
  const shown = pile.state === "shown" ? pile : null;
  const { title: name, older } = RECEIPTS_WORDS;
  const toGo = inOlder ? `${older}: ${queue.length} to go` : `${counted(queue.length)} to go`;
  const title = shown !== null && front !== undefined ? toGo : inOlder ? older : name;
  const last = lastView(state, held);
  const { focus } = undo;
  return {
    title,
    loading: pile.state === "loading",
    failure: pile.state === "failed" ? pile.message : null,
    pileProblem: pile.state === "loading" || shown?.failure === null ? undefined : pile.problemId,
    notices: [
      ...(state.unsaved === null ? [] : [closedMeanwhile(state.unsaved.n)]),
      ...(state.stoppedRun === null ? [] : [state.stoppedRun]),
      ...(shown?.failure ? [`${shown.failure} These are the receipts as they were read before.`] : []),
      ...(shown?.missing ? [shown.missing] : []),
      ...(shown?.twoFolders ?? []),
      ...(state.gone === null ? [] : [`${state.gone} doesn't wait any more: It was filed or set aside elsewhere.`]),
    ],
    front: front === undefined ? null : saidOnce(frontView(state, front, held)),
    pictures: queue.slice(0, READ_AHEAD).flatMap((scan, i) => picturesOf(state, scan, i > 0)),
    last,
    saving: savingView(state),
    undo: undoPanel(undo, held.noUndo),
    // The button that opened it is gone once it is undone, and one that is unavailable takes no focus.
    undoFocus: focus && { n: focus.n, at: focus.at === "opener" && last?.undo?.disabled !== false ? "home" : focus.at },
    asks: undoAsks(undo),
    sends: held.noUndo ? null : undoSends(undo),
    end: shown !== null && front === undefined ? endView(state, shown.waiting) : null,
    other: shown === null ? null : otherView(state),
    spoken: front === undefined ? "" : `${title}. ${receipts[front]!.what}.`,
  };
}

const inLineSays = (line: ClickLine<Saving>): string => {
  const n = inLine(line).length;
  return line.runGoing ? `${counted(n)} ${n === 1 ? "waits" : "wait"} for the run to end` : stillSaved(n);
};

/** A receipt in the line by a name that tells it from the others: one that is set aside has only its reason. */
const nameInLine = ({ receipts }: ReceiptsState, { scan, name, body }: Saving): string =>
  isSetAside(body) ? `${name}: ${receipts[scan]!.what}` : name;

function savingView(state: ReceiptsState): ReceiptsView["saving"] {
  const { line, lineOpen } = state;
  const clicks = inLine(line);
  if (clicks.length === 0) return null;
  const list = clicks.map((c) => ({ n: c.n, name: nameInLine(state, c), isSent: c === line.going }));
  return { says: inLineSays(line), list: lineOpen ? list : null };
}

/** Where the page says why the last one can't be undone yet. */
export const NO_UNDO_YET_ID = "receipts-no-undo-yet";

function lastView({ line, last, undo }: ReceiptsState, { noUndo }: Held): ReceiptsView["last"] {
  if (last === null) return null;
  const { name, change, missed, problemId } = last;
  const is = isOf(last);
  if (change === null) return { is, name, undo: null, note: "To undo it, open the Runs page.", problemId };
  const of = { of: "change", id: change, place: "receipts", group: null } as const;
  const waits = inLine(line).length > 0;
  const describedBy = waits ? NO_UNDO_YET_ID : null;
  const button = { of, finish: false, label: "Undo", name: `Undo: ${name}`, describedBy, returns: true };
  const disabled = noUndo || waits || isSending(undo);
  const note = [missed, waits ? NO_UNDO_YET : ""].filter(Boolean).join(" ") || null;
  return { is, name, undo: { ...button, disabled }, note, problemId };
}

function lineView({ key, year, month, date, vendor, amount }: ReceiptLine, says: string | null): LineView {
  return { key: lineId({ year, key }), month, date, vendor, amount, says };
}

function factsOf({ reads, filesTo, note }: FilingOffer): FrontView["facts"] {
  const { vendor, date, total, kind, paidBy } = reads;
  const list = (of: (string | undefined)[]) => of.filter(Boolean).join(", ");
  const how = list([kind, PAID_BY[paidBy]]);
  const facts = [
    { term: TERMS.reads, texts: [list([vendor, date, total]), how && how[0]!.toUpperCase() + how.slice(1)] },
    { term: TERMS.filesTo, texts: [filesTo.folder, filesTo.name] },
    { term: TERMS.note, texts: [note ?? ""] },
  ];
  return facts.flatMap(({ term, texts }) => {
    const said = texts.filter((text) => text !== "");
    return said.length === 0 ? [] : [{ term, texts: said }];
  });
}

/** What a receipt with no bank line reads as, as far as anything was read. */
function readsAs(fields: ScanDetail["fields"]): FrontView["facts"] {
  const { vendor = "", date = "", total = "" } = fields ?? {};
  const text = [vendor, date, total].filter(Boolean).join(", ");
  return text === "" ? [] : [{ term: TERMS.reads, texts: [text] }];
}

/**
 * Those in the line that go on a bank line, for a copy of one of them: it is named by that line, since it's on it by the time
 * of the copy's turn. When it isn't going there any more, the copy comes back with it (`withoutCopies`).
 */
const filingsInLine = ({ line }: ReceiptsState) =>
  inLine(line).flatMap(({ scan, name, body }) => ("line" in body ? [{ scan, what: name, line: body.line }] : []));

/** Those that go on the Cash tab. By a copy's turn no bank line and no inbox has them, so nothing can name one. */
const cashInLine = ({ line }: ReceiptsState) =>
  inLine(line).flatMap(({ scan, name, body }) => (isOnCashTab(body) ? [{ scan, what: name }] : []));

/** Under the button: why a click does nothing now, or that it's saved only after a run. */
const noteOf = (press: Press | null, { runIsGoing }: Held): string | null =>
  press === null ? null : "waits" in press ? press.waits : runIsGoing ? AFTER_THE_RUN : null;

const reportWay = ({ problemId, rest }: Back, detail: ScanDetail | null): ReportWay | undefined =>
  problemId === undefined
    ? undefined
    : { problemId, after: rest.length > 0 || detail?.finish || detail?.aside?.rest ? "buttons" : "words" };

/** The receipt's own reason may stand beside its bank line already, and isn't said twice then. */
const saidOnce = (view: FrontView): FrontView =>
  [view.says, ...view.notes].some((said) => said === view.problem) ? { ...view, problem: NOT_SHOWN } : view;

function frontView(state: ReceiptsState, scan: string, held: Held): FrontView {
  const { detail, failure, problemId, unseen } = state.details[scan] ?? UNREAD;
  const back = state.back[scan];
  const files = detail?.files ?? [];
  const view: FrontView = {
    scan,
    back: back ? { says: backSays(back)[0]!, rest: backSays(back).slice(1), report: reportWay(back, detail) } : null,
    says: state.receipts[scan]!.what,
    said: "",
    notes: [],
    lines: [],
    facts: [],
    total: null,
    reason: null,
    file: null,
    pickedLine: null,
    unoffered: null,
    another: null,
    choose: null,
    cash: null,
    toOther: null,
    aside: null,
    problem: failure,
    problemId: failure === null || back?.problemId ? undefined : problemId,
    pdfs: files.map((file, i) => ({
      label: files.length === 1 ? "Open the PDF" : `Open PDF ${i + 1}`,
      address: `/api/scans/${encodeURIComponent(file)}/pdf`,
    })),
    focus: "says",
  };
  if (detail === null) return failure === null ? { ...view, notes: ["Reading the receipt..."] } : view;
  const isDrawn = detail.pages > 0 && state.pictures[scan] !== "failed";
  // What went wrong says what helps, or has its own button to report it, so nothing beside the bank line sends the admin to
  // support.
  const tellSupport = isDrawn || !unseen?.says ? [TELL_SUPPORT] : [];
  if (failure === null && !isDrawn) {
    view.problem = unseen?.says ?? NOT_SHOWN;
    if (!back?.problemId) view.problemId = unseen?.problemId;
  } else if (failure === null && detail.stillReading) view.problem = detail.reason;

  const filing = filingOf(state, scan);
  const press = pressOf(state);
  const waits = noteOf(press, held);
  if (detail.aside?.rest)
    return {
      ...view,
      says: "This one is set aside in part.",
      // What the server said of a click that stopped says more of it.
      notes: back ? [] : [`It's in the folder "${detail.where}", and the rest isn't done.`],
      file: press && { label: ASIDE_WORDS.finish, inert: "waits" in press, waits },
    };
  if (detail.aside) {
    const others = [...state.later, ...state.queue, ...state.rest].filter((s) => s !== scan);
    const forBank = (state.pile.state === "shown" && state.pile.forBank) || [];
    const waiting = [...others.map((s) => state.receipts[s]!), ...forBank];
    // The way to file it goes first where there is one.
    const there = { waiting, saving: filingsInLine(state), onCash: cashInLine(state) };
    const aside = asideView(asideOf(state, scan), detail, there, press !== null);
    const its = asidePress(state, "not-a-receipt")!;
    const isBesideLine = canGoOnCash(state, scan) && !isCashOpen(state, scan) && !needsLine(filing);
    const toCash = isBesideLine ? { label: CASH_WORDS.toCash, says: CASH_WORDS.toCashSays } : null;
    view.aside = { ...aside, toCash, inert: "waits" in its, waits: waits === null ? noteOf(its, held) : null };
  }
  if (detail.halfOnCash) {
    // What the click said of it stands above, and its undo below. After a reload, or another filing, neither does.
    const isTold = back !== undefined && isHalfOf(state, scan) && state.last!.change !== null;
    return { ...view, says: "This one is filed in part.", notes: isTold ? [] : [HALF_ON_CASH] };
  }
  if (isCashOpen(state, scan)) return { ...view, ...onCashCard(state, scan, detail, held) };
  // What it is a copy of has a search of its own.
  if (canChoose(state, scan) && view.aside?.copy == null) {
    const lines = linesOf(state, scan);
    const isNeeded = needsLine(filing);
    if (!isNeeded) view.another = { isOpen: lines.isOpen };
    else if (canGoOnCash(state, scan)) view.toOther = { label: CASH_WORDS.toCash, isOpen: true };
    // One it couldn't be filed on may be picked again: the reason can be gone, such as Drive that didn't answer.
    if (isNeeded || lines.isOpen)
      view.choose = withoutTaken(state, lineChoiceView(lines, detail, isNeeded ? null : filing!.line));
  }
  if (filing === null) {
    const { reason, bank, what, readBy } = detail;
    if (detail.stillReading) return { ...view, says: "Its bank line shows here once the receipt is read." };
    const isUnread = readBy === null && bank?.lines.length === 0;
    return {
      ...view,
      says: reason ?? bank?.says ?? what ?? "The app can't tell which bank line this belongs to.",
      notes:
        view.aside?.copy != null
          ? []
          : view.choose === null
            ? tellSupport.map((tell) => `The app can't file this one yet. ${tell}`)
            : isUnread
              ? ["Search by the date, the shop or the amount you can see."]
              : [],
      facts: view.aside === null ? [] : readsAs(detail.fields),
      // Those to choose from have a button each.
      lines: canChoose(state, scan)
        ? []
        : (bank?.lines ?? []).map((line) => lineView(line, line.taken ?? line.foundBy)),
    };
  }
  const { line, offer, finishes, picked } = filing;
  const { amount, foundBy = null } = line;
  // A line that was searched for has only its offer to say it.
  const receiptSays = line.receiptSays ?? (picked !== null && offer?.differs ? offer.reads.total : null);
  const isRefused = press === null && picked?.failure == null;
  const whyNot = picked?.why ?? line.whyNot ?? NOT_THERE;
  // While the pick of a copy is open, there is no other line to pick.
  const isCopy = view.aside?.copy != null;
  const refused = !isRefused ? [] : isCopy ? [whyNot] : view.choose === null ? tellSupport : [whyNot, PICK_ANOTHER];
  const asks = press === null ? null : offer;
  const look = lookFor(asks?.needs ?? null);
  const { why, text, isTotalRight } = choiceOf(state, scan);
  const tipOffered = asks?.differs?.tipOffered === true;
  const isAnotherLine = picked !== null && line.suggested !== true;
  return {
    ...view,
    says: finishes
      ? "This one is filed in part."
      : isAnotherLine
        ? "This is the bank line you picked."
        : "This looks like its bank line.",
    // An offer that didn't come has an alert of its own.
    said: picked === null ? "" : press !== null && "saves" in press ? LINE_WORDS.ready : (waits ?? refused.join(" ")),
    notes: [
      // What the server said of a click that stopped says more of it.
      ...(finishes && !back ? ["It's on its bank line, and the rest of filing it isn't done."] : []),
      // A doubt can stand beside a line that fits, such as an undo before. It was said with the suggested line in mind, and
      // beside another it would read as said of that one.
      ...(receiptSays !== null
        ? [`The bank took ${amount}, and the receipt says ${receiptSays}.`]
        : detail.reason === null || isAnotherLine
          ? []
          : [detail.reason]),
      ...(asks?.replaces ? [asks.replaces] : []),
      ...refused,
    ],
    lines: [lineView(line, foundBy)],
    pickedLine: picked && lineId(line),
    unoffered: picked?.failure ?? null,
    unofferedProblem: picked?.problemId,
    facts: asks === null ? [] : factsOf(asks),
    total: look && { says: asks!.needs!.why, label: look.label, isRight: isTotalRight },
    reason: asks?.differs
      ? {
          why: tipOffered ? { tip: why === "tip", other: why === "other" } : null,
          text: tipOffered && why !== "other" ? null : text,
        }
      : null,
    file: press && {
      label: finishes ? "Finish Filing" : "Yes, File It",
      inert: "waits" in press,
      waits,
    },
    focus: press !== null && picked === null && !back && !asks?.needs && !asks?.differs ? "file" : "says",
  };
}

/** What the Cash tab's card shows in the place of the bank lines. */
function onCashCard(state: ReceiptsState, scan: string, detail: ScanDetail, held: Held): Partial<FrontView> {
  const says = detail.paidInCash ? (detail.reason ?? CASH_WORDS.goesThere) : CASH_WORDS.goesThere;
  const press = pressOf(state)!;
  return {
    says,
    // Why it can't be clicked stands under the button, and is described by it.
    said: "saves" in press ? CASH_WORDS.ready : "",
    cash: cashView(cashOf(state, scan), detail),
    toOther: { label: CASH_WORDS.toBank, isOpen: false },
    file: { label: CASH_WORDS.file, inert: "waits" in press, waits: noteOf(press, held) },
  };
}

export const pageAddress = (scan: string, n: number): string => `/api/scans/${encodeURIComponent(scan)}/pages/${n}`;

/** A bank line that a receipt in the line goes on can't be picked. */
function withoutTaken(state: ReceiptsState, choose: LineChoiceView): LineChoiceView {
  const free = (picks: LineChoiceView["lines"]) =>
    picks.map((pick) =>
      pick.canPick && isLineTaken(state, pick.line) ? { ...pick, says: LINE_TAKEN, canPick: false } : pick,
    );
  return { ...choose, lines: free(choose.lines), found: free(choose.found) };
}

function picturesOf(state: ReceiptsState, scan: string, hidden: boolean): ReceiptsView["pictures"] {
  const { detail } = state.details[scan] ?? UNREAD;
  if (detail === null || detail.pages === 0 || state.pictures[scan] === "failed") return [];
  const pages = Array.from({ length: hidden ? 1 : detail.pages }, (_, i) => ({
    address: pageAddress(scan, i + 1),
    alt: detail.pages === 1 ? "The receipt" : `The receipt, page ${i + 1} of ${detail.pages}`,
  }));
  return [{ scan, hidden, pages }];
}

function endView(state: ReceiptsState, waiting: number): ReceiptsView["end"] {
  const { inOlder, line } = state;
  const isHere = (scan: string) => isOlderOne(state, scan) === inOlder;
  const done = state.filed.filter((f) => isHere(f.scan));
  const aside = done.filter((f) => f.isAside).length;
  const filed = done.length - aside;
  const later = state.later.filter(isHere).length;
  const again = later === 0 ? null : "Look at Those You Left";
  const n = inLine(line).length;
  if (n > 0) {
    const says = `Keep this window open until ${n === 1 ? "it's" : "they're"} saved.`;
    const title = n === 1 ? "Saving the last one..." : `Saving the last ${n}...`;
    return { title: line.runGoing ? "Waiting for the run to end" : title, says, again };
  }
  const parts = [
    ...(filed === 0 ? [] : [`${counted(filed)} filed`]),
    ...(aside === 0 ? [] : [`${filed === 0 ? counted(aside) : aside} set aside`]),
    ...(later === 0 ? [] : [`${later} left for later`]),
    ...(waiting === 0 || inOlder ? [] : [`${waiting} ${waiting === 1 ? "waits" : "wait"} for the bank`]),
  ];
  const [none, why] = inOlder
    ? ["No older receipts need you", "Each has a decision, or waits for the bank."]
    : [
        undecided(state, true) > 0 ? "No new receipts need you" : "No receipts need you",
        "New ones show here once a run brings them in.",
      ];
  return {
    title: done.length + later > 0 ? "All done" : none!,
    says: parts.length === 0 ? why! : `${parts.join(", ")}.`,
    again,
  };
}

function otherView(state: ReceiptsState): ReceiptsView["other"] {
  const n = undecided(state, !state.inOlder);
  if (state.inOlder)
    return {
      says: n === 0 ? "No new receipts need you." : `${n} new ${n === 1 ? "receipt needs" : "receipts need"} you.`,
      label: "Back to New Receipts",
    };
  if (n === 0) return null;
  return {
    says:
      n === 1
        ? `${RECEIPTS_WORDS.older}: 1 has no decision yet. Go through it whenever you like.`
        : `${RECEIPTS_WORDS.older}: ${n} have no decision yet. Go through some whenever you like.`,
    label: "Go Through Older Ones",
  };
}
