// Report a Problem, as a pure view model: a reducer the screen feeds with what the server says and what the admin
// types and clicks, and `reportView`, which says what to draw, what to ask for and where the focus goes. The report's
// text and the words of each refusal are the server's; the screen's own are here. No DOM types here, so the tests run
// it on Node.
//
// The report on screen is always the one Send to Support saves. Every preview has a number, and any change to what the
// report holds asks for the next one: until that one is here there is nothing to send, and an answer to an earlier one is
// passed over.
//
// The app's shell keeps the state, since a save goes on when the admin leaves the page: they come back to it as it is by
// then. Otherwise only the words stay, until their report is saved.
//
// Send Again saves a report that is on this Mac alone in Google Drive, one at a time. The report just sent has it on its
// own card, every other in its row of the list. What came of it shows there, and the row stays until the admin leaves the
// page, so the answer and its email draft don't go with the report.

import type { ReportPreview, ReportPreviewBody, ReportSent, StuckView, SupportView } from "../api";
import type { StuckAnswer } from "./stuck-view";

/** The words the screen always shows. */
export const REPORT_WORDS = {
  title: "Report a Problem",
  lede: "You see the report before it's saved, and you send the email yourself.",
  form: "What Went Wrong",
  include: "Put this problem in the report",
  words: "In Your Words",
  hint: "Don't type names, amounts or bank details. Support can open the sheet.",
  report: "The Report",
  sentTitle: "The Report Is Saved",
  reportName: "Report",
  support: "Support",
  openDraft: "Open Email Draft",
  noDraftOpened: "If no draft opens, write to this address yourself and give the report's name.",
  onThisMac: "Reports on This Mac",
} as const;

const ONLY_HERE =
  "These are saved on this Mac only, so support can't open them. Tell support the name of any you haven't emailed about.";
const UNTIL_IN_DRIVE = "Support can't open a report until it's saved in Google Drive.";
const SEND_AGAIN = "Send Again";
const SENDING = "Sending...";
const SENDING_AGAIN = "Saving the report in Google Drive. This can take half a minute.";
const AGAIN_LATE = "Google Drive is taking too long. Send the report again. It won't be saved twice.";

const NO_CONTACT = "The app has no name or email for support. It reads them from Settings.";
const NO_PROBLEM = "The app has no details of a problem.";
const SAY_WHAT = "Say in your words what went wrong.";
const SAY_OR_INCLUDE = "Say in your words what went wrong, or put the problem in the report.";
const EXACTLY = "Exactly as it will be saved.";
const READY = "The report is ready to send.";
const LOADING = "Loading...";
const TRY_AGAIN = "Try Again";
const WORDS_CHANGED =
  "Some of your words were changed or left out. A report can't hold bank details, names the app knows or more than 2,000 characters.";
const NAME_UNCHECKED =
  "The app couldn't check your words for every name. If a person's or the program's name is there, take it out.";
const SEND_LATE = "Saving the report is taking too long. Try again. It won't be saved twice.";

/** How long the admin stops typing before the report is made again. */
export const TYPING_MS = 700;
/**
 * How long Send to Support and Send Again may take before the admin can try again. The server waits nine seconds for
 * Google at most, and then 25 for Google Drive.
 */
export const SEND_LATE_MS = 45_000;
/** How many of the reports on this Mac show at first. */
export const SHOWN_REPORTS = 5;

/** Where the focus goes after a step, so the keyboard and a screen reader are where the admin's attention should be. */
export type FocusAt = "title" | "words" | "show" | "report" | "sent" | "revealed" | "answered";

/** What asked for a preview: a step the admin took, or a change to what the report holds, which never moves the focus. */
type AskedBy = "step" | "change";

/** A report Send to Support sent that the server hasn't answered for yet, and what it holds. */
interface Save {
  preview: ReportPreview;
  problemId: string | null;
  words: string;
}

/** What the admin reads once Send Again was answered, or wasn't in time. */
interface AgainAnswer {
  message: string;
  draft: string | null;
  inDrive: boolean;
  /** Pressing it again may help. */
  sendAgain: boolean;
}

/** Send Again: the tries so far, the report being sent, the last one it was pressed for, and each one's last answer. */
interface Again {
  n: number;
  sending: string | null;
  last: string | null;
  answers: Readonly<Record<string, AgainAnswer>>;
}

const NOT_AGAIN: Again = { n: 0, sending: null, last: null, answers: {} };

export interface ReportState {
  /** `kept`: the admin left while the report on screen was being saved, and comes back to it. */
  page: "closed" | "open" | "kept";
  /** Goes up each time the page is opened. */
  visit: number;
  support: { state: "loading" } | { state: "failed"; message: string } | { state: "shown"; view: SupportView };
  /** The problem the address opened the page on, or null. */
  asked: string | null;
  /** Without one, the problem a stuck panel showed last, or null: then the server's latest. */
  met: string | null;
  /** The problem the report can be about, once read. `gone`: the app no longer keeps it. `unread`: nobody could say. */
  problem:
    | { state: "none"; gone: string | null }
    | { state: "unread"; message: string }
    | { state: "shown"; view: StuckView }
    | null;
  /** The admin leaves it in the report. */
  included: boolean;
  words: string;
  /** The report is on screen, or on its way: from Show the Report until Cancel. */
  open: boolean;
  /** The newest preview asked for, by number. */
  ask: { n: number; by: AskedBy };
  /** That preview's answer. */
  answer: { state: "waiting" } | { state: "shown"; preview: ReportPreview } | { state: "refused"; message: string };
  /** The last text shown, kept on screen while the next one is made, so the page doesn't jump as the admin types. */
  lastText: string | null;
  /** The page waits for the save. After SEND_LATE_MS it no longer does, but the save is still under way. */
  sending: boolean;
  underWay: readonly Save[];
  /** Why the report isn't saved. `look`: it has to be looked at again. */
  sendProblem: { message: string; look: boolean } | null;
  sent: ReportSent | null;
  again: Again;
  /** Every report on this Mac is listed. */
  allReports: boolean;
  /**
   * The last move of the focus, by number. `ifLost`: only when it went with a button that is gone, since the admin may
   * be typing elsewhere by the time an answer comes.
   */
  focus: { n: number; at: FocusAt; ifLost: boolean } | null;
}

/** What the page opens with. */
export interface ReportOpened {
  /** The problem in the page's address, which the stuck panel's link carries. */
  asked: string | null;
  /** The problem a stuck panel showed last. */
  met: string | null;
  /** The words typed before the admin left the page. */
  words: string;
}

export function initialReport({ asked, met, words }: ReportOpened): ReportState {
  return {
    page: "open",
    visit: 0,
    support: { state: "loading" },
    asked,
    met,
    problem: null,
    included: true,
    words,
    open: false,
    ask: { n: 0, by: "step" },
    answer: { state: "waiting" },
    lastText: null,
    sending: false,
    underWay: [],
    sendProblem: null,
    sent: null,
    again: NOT_AGAIN,
    allReports: false,
    focus: openedAt(asked),
  };
}

/** The stuck panel's link is gone once its page is, so the focus starts at the title. */
function openedAt(asked: string | null): ReportState["focus"] {
  return asked === null ? null : { n: 1, at: "title", ifLost: false };
}

/** Before the page is first opened. */
export const noReport: ReportState = { ...initialReport({ asked: null, met: null, words: "" }), page: "closed" };

export type ReportAction =
  /** The page is opened, on the problem its address names or the one a stuck panel showed last. */
  | { type: "opened"; asked: string | null; met: string | null }
  /** The admin left it. */
  | { type: "left" }
  /** Support, and a problem that couldn't be read, are asked for again. */
  | { type: "support-sent" }
  | { type: "support-shown"; view: SupportView }
  | { type: "support-failed"; message: string }
  /** GET /api/problems/:id answered for the problem the report can be about. */
  | { type: "problem-read"; answer: StuckAnswer }
  | { type: "typed"; words: string }
  /** The problem's checkbox was clicked. */
  | { type: "include-pressed" }
  /** Show the Report, or its Try Again. */
  | { type: "show-pressed" }
  | { type: "cancel-pressed" }
  | { type: "preview-shown"; n: number; preview: ReportPreview }
  /** `status` is null when the server didn't answer. */
  | { type: "preview-refused"; n: number; message: string; status: number | null }
  | { type: "send-sent" }
  /** SEND_LATE_MS went by with no answer. The answer may still come. */
  | { type: "send-late"; previewId: string }
  | { type: "sent"; previewId: string; sent: ReportSent }
  | { type: "send-refused"; previewId: string; message: string; status: number | null }
  /** Send Again, for a report on this Mac: `n` is the view's `nextAgain`. */
  | { type: "again-sent"; n: number; reportName: string }
  /** SEND_LATE_MS went by with no answer. The answer may still come. */
  | { type: "again-late"; n: number; reportName: string }
  | { type: "again-answered"; n: number; reportName: string; sent: ReportSent }
  | { type: "again-refused"; n: number; reportName: string; message: string; status: number | null }
  | { type: "all-reports-pressed" };

export function reportReducer(state: ReportState, action: ReportAction): ReportState {
  switch (action.type) {
    case "opened": {
      const { asked, met } = action;
      const visit = state.visit + 1;
      if (state.page === "kept") return { ...state, page: "open", visit, focus: openedAt(asked) };
      const { underWay, again } = state;
      return { ...initialReport({ asked, met, words: state.words }), visit, underWay, again };
    }
    case "left":
      return {
        ...state,
        page: state.open && state.underWay.length > 0 ? "kept" : "closed",
        // What came of one still being sent shows when the admin is back.
        again: state.again.sending === null ? { ...NOT_AGAIN, n: state.again.n } : state.again,
      };
    case "support-sent": {
      const again: ReportState = {
        ...state,
        support: state.support.state === "shown" ? state.support : { state: "loading" },
        // The problem is still to be read, unless it is here, or a report without it is on screen already.
        problem: state.open || state.problem?.state === "shown" ? state.problem : null,
      };
      // Try Again goes while it asks.
      return moved(again, "title");
    }
    case "support-shown":
      return settled({ ...state, support: { state: "shown", view: action.view } });
    case "support-failed":
      // A list that can't be read again leaves the one on screen. The first read that fails still leaves the admin's
      // own words to send.
      if (state.support.state === "shown") return state;
      return settled({ ...state, support: { state: "failed", message: action.message } });
    case "problem-read":
      return withProblem(state, action.answer);
    case "typed":
      return state.sending ? state : remade({ ...state, words: action.words });
    case "include-pressed":
      return state.sending ? state : remade({ ...state, included: !state.included });
    case "show-pressed":
      return holdsNothing(state) ? state : moved(asking({ ...state, open: true }, "step"), "report");
    case "cancel-pressed":
      return state.sending ? state : moved(closed(state), "show");
    case "preview-shown": {
      if (action.n !== state.ask.n || !state.open) return state;
      const { preview } = action;
      const shown: ReportState = { ...state, answer: { state: "shown", preview }, lastText: preview.text };
      return shown;
    }
    case "preview-refused": {
      if (action.n !== state.ask.n || !state.open) return state;
      const refused: ReportState = {
        ...state,
        answer: { state: "refused", message: action.message },
        lastText: null,
        sendProblem: null,
        // The app no longer keeps the problem: what is left to send is the admin's own words.
        problem: action.status === 404 ? { state: "none", gone: action.message } : state.problem,
      };
      if (state.ask.by === "change") return refused;
      return moved(refused, action.status === 422 ? "words" : "show");
    }
    case "send-sent": {
      if (state.answer.state !== "shown") return state;
      const save: Save = { preview: state.answer.preview, problemId: aboutId(state), words: state.words };
      return { ...state, sending: true, underWay: [...state.underWay, save], sendProblem: null };
    }
    case "send-late":
      if (!state.sending || !onScreen(state, action.previewId)) return state;
      return { ...state, sending: false, sendProblem: { message: SEND_LATE, look: false } };
    case "sent": {
      const { previewId, sent } = action;
      const save = state.underWay.find((s) => s.preview.previewId === previewId);
      const saved = { ...state, underWay: state.underWay.filter((s) => s.preview.previewId !== previewId) };
      // An answer that came late, for a report the admin has changed since: that one is in the list of reports, and the
      // words typed since stay. After Cancel alone, the page still holds what was saved.
      const same = onScreen(state, previewId) || (save !== undefined && holds(state, save));
      if (!same || state.sent !== null) return saved;
      return moved({ ...saved, sending: false, open: false, words: "", sent }, "sent");
    }
    case "send-refused": {
      const { previewId, message } = action;
      const look = action.status === 404 || action.status === 422;
      const first = state.underWay.findIndex((s) => s.preview.previewId === previewId);
      // It can't be sent as it is, however often it was sent; a failure to save is about that one try.
      const underWay = state.underWay.filter((s, i) => (look ? s.preview.previewId !== previewId : i !== first));
      if (!onScreen(state, previewId)) return { ...state, underWay };
      const refused = { ...state, sending: false, underWay, sendProblem: { message, look } };
      return look ? moved(asking(refused, "step"), "report") : refused;
    }
    case "again-sent":
      if (state.again.sending !== null) return state;
      return {
        ...state,
        again: { ...state.again, n: action.n, sending: action.reportName, last: action.reportName },
      };
    case "again-late":
      return answered(state, action, { message: AGAIN_LATE, inDrive: false, sendAgain: true });
    case "again-answered": {
      const { message, draft, saved, sendAgain } = action.sent;
      return answered(state, action, { message, draft, inDrive: saved === "drive", sendAgain: sendAgain === true });
    }
    case "again-refused":
      // Only a 404 says that the report isn't on this Mac any more.
      return answered(state, action, { message: action.message, inDrive: false, sendAgain: action.status !== 404 });
    case "all-reports-pressed":
      return moved({ ...state, allReports: true }, "revealed");
  }
}

/**
 * An answer to Send Again. One to an earlier try than the last is passed over, unless it says that the report is in Drive.
 * With no draft of its own the last one stands: it still says where the report is.
 */
function answered(
  state: ReportState,
  { n, reportName }: { n: number; reportName: string },
  answer: Omit<AgainAnswer, "draft"> & { draft?: string | null },
): ReportState {
  const { again, sent } = state;
  const before = again.answers[reportName];
  if (!answer.inDrive && (n !== again.n || before?.inDrive)) return state;
  const mine = sent?.reportName === reportName ? sent.draft : null;
  const { draft = before?.draft ?? mine } = answer;
  const next: Again = {
    ...again,
    sending: again.sending === reportName ? null : again.sending,
    answers: { ...again.answers, [reportName]: { ...answer, draft } },
  };
  // Send Again may be gone with the answer.
  return moved({ ...state, again: next }, sent?.reportName === reportName ? "sent" : "answered", true);
}

/** With no problem named by the address or a stuck panel, and none at the server, or nobody to ask, there is none. */
function settled(state: ReportState): ReportState {
  const { support } = state;
  const named = state.asked ?? state.met;
  const latest = support.state === "shown" ? support.view.problemId : null;
  return named === null && state.problem === null && support.state !== "loading" && latest === null
    ? { ...state, problem: { state: "none", gone: null } }
    : state;
}

function withProblem(state: ReportState, answer: StuckAnswer): ReportState {
  if (answer.state === "shown") return { ...state, problem: answer };
  // Only a 404 says it is gone. Anything else can be tried again.
  if (answer.status !== 404) return { ...state, problem: { state: "unread", message: answer.message } };
  const { asked, met, support } = state;
  const latest = support.state === "shown" ? support.view.problemId : null;
  // The one a stuck panel showed is gone, and nobody asked for it by name: the server's latest then.
  if (asked === null && met !== null && (support.state === "loading" || (latest !== null && latest !== met)))
    return { ...state, met: null, problem: null };
  return { ...state, problem: { state: "none", gone: answer.message } };
}

/** The report on screen, or being saved, is this preview's. */
function onScreen(state: ReportState, previewId: string): boolean {
  return state.open && state.answer.state === "shown" && state.answer.preview.previewId === previewId;
}

/**
 * What the report holds has changed: with a report on screen the next one is asked for, and the old one can't be sent.
 * One that would hold nothing goes.
 */
function remade(state: ReportState): ReportState {
  if (!state.open) return state;
  return holdsNothing(state) ? closed(state) : asking({ ...state, sendProblem: null }, "change");
}

/** A report with neither a problem nor a word tells support nothing. */
function holdsNothing(state: ReportState): boolean {
  return aboutId(state) === null && state.words.trim() === "";
}

/** The next number is taken, so a preview still on its way is passed over. */
function closed(state: ReportState): ReportState {
  return { ...asking(state, "change"), open: false, lastText: null, sendProblem: null };
}

/** The page holds what this save does. */
function holds(state: ReportState, save: Save): boolean {
  return state.words === save.words && aboutId(state) === save.problemId;
}

/** Asks for the next preview. A report that is being saved as it is shows again instead, so it can't be saved twice. */
function asking(state: ReportState, by: AskedBy): ReportState {
  const ask = { n: state.ask.n + 1, by };
  const preview = state.underWay.find((s) => holds(state, s))?.preview;
  if (preview !== undefined) return { ...state, ask, answer: { state: "shown", preview }, lastText: preview.text };
  return { ...state, ask, answer: { state: "waiting" } };
}

function moved(state: ReportState, at: FocusAt, ifLost = false): ReportState {
  return { ...state, focus: { n: (state.focus?.n ?? 0) + 1, at, ifLost } };
}

type Button = { label: string; disabled: boolean };
/** `saving`: a click does nothing for now, but the button keeps the focus. */
type SendButton = Button & { saving: boolean };

/** The draft and the address it goes to. */
interface Draft {
  href: string;
  email: string;
}

/** A report on this Mac, in the list. */
export interface ListedReport {
  name: string;
  /** What came of Send Again, or that it is under way. */
  message: string | null;
  /** Send Again was answered, and the report isn't in Drive. */
  failed: boolean;
  /** The one thing to do next: Send Again, or the draft once that is done or can't help. */
  again: SendButton | null;
  draft: Draft | null;
}

export interface ReportView {
  /** Support's name and email, or why there are none; null while they are read. */
  contact: { name: string | null; email: string | null; none: string | null } | null;
  /** Support or the problem couldn't be read, with the button that asks again. */
  problem: { message: string; tryAgain: string } | null;
  /** The form; null once the report is sent. */
  form: {
    loading: string | null;
    /** The problem the report is about, with its checkbox. */
    about: { title: string; stuck: string; included: boolean } | null;
    /** Instead of a problem: there is none, or it is gone. */
    noProblem: string | null;
    words: string;
    /** Why no report can be made with what is typed. */
    refused: string | null;
    /** Nothing changes while the report is saved. */
    locked: boolean;
    /** Null while the report is on screen. */
    show: Button | null;
    /** Beside Show the Report: what a report still needs, unless `noProblem` says it. */
    needs: string | null;
  } | null;
  /** The report; null until Show the Report. */
  report: {
    /** Null until the first one is here. */
    text: string | null;
    /** The text on screen is an older one: the next is being made. */
    old: boolean;
    /** Said only of a text that can be sent. */
    exactly: string | null;
    wordsChanged: string | null;
    nameUnchecked: string | null;
    /** Beside the buttons while the report is made or saved. */
    progress: string | null;
    /** Above the report: it has to be looked at again. */
    lookAgain: string | null;
    /** Beside the buttons: it couldn't be saved. */
    notSaved: string | null;
    send: SendButton;
    cancel: Button;
  } | null;
  sent: {
    message: string;
    /** Send Again was answered, and the report still isn't in Drive. */
    failed: boolean;
    reportName: string;
    draft: Draft | null;
    /** The main thing to do next, when it is there. */
    again: SendButton | null;
    /** Beside the buttons while it is sent again. */
    progress: string | null;
  } | null;
  /**
   * The reports on this Mac, newest first, and the button that lists the rest, or the first of the rest once listed.
   * `answered`: the one Send Again was last pressed for.
   */
  onThisMac: {
    note: string;
    reports: ListedReport[];
    all: string | null;
    revealed: string | null;
    answered: string | null;
  } | null;
  /** What is going on, for a screen reader: the report's `progress` says the same on screen, but not that it is ready. */
  status: string | null;
  /** The same for Send Again. One that failed is an alert where it shows. */
  againStatus: string | null;
  /** The preview to ask for, `afterMs` from now. */
  ask: { n: number; afterMs: number; body: ReportPreviewBody } | null;
  /** The report Send to Support sends: only the one on screen. */
  sends: string | null;
  /** The number of Send Again's next try; null while a report is being sent again. */
  nextAgain: number | null;
  /** The problem to read. */
  wants: string | null;
  focus: ReportState["focus"];
}

export function reportView(state: ReportState): ReportView {
  const { support, problem, sent } = state;
  const view = support.state === "shown" ? support.view : null;
  const problemId = state.asked ?? state.met ?? view?.problemId ?? null;
  const waiting = state.open && state.answer.state === "waiting";
  const shown = state.open && state.answer.state === "shown" ? state.answer.preview : null;
  return {
    contact: view && {
      name: view.name,
      email: view.email,
      none: view.name === null && view.email === null ? NO_CONTACT : null,
    },
    problem: unread(state),
    form: sent === null ? form(state) : null,
    report: state.open && state.answer.state !== "refused" ? report(state, shown) : null,
    sent: sent && sentCard(sent, state.again),
    onThisMac: view && onThisMac(state, view),
    status: status(state, shown),
    againStatus: againStatus(state.again),
    ask: waiting
      ? {
          n: state.ask.n,
          afterMs: state.ask.by === "change" ? TYPING_MS : 0,
          body: { problemId: aboutId(state), words: state.words },
        }
      : null,
    sends: shown !== null && !state.sending ? shown.previewId : null,
    nextAgain: state.again.sending === null ? state.again.n + 1 : null,
    wants: problem === null ? problemId : null,
    focus: state.focus,
  };
}

/** What couldn't be read. A problem isn't offered again while a report without it is on screen, or once one is sent. */
function unread({ support, problem, open, sent }: ReportState): ReportView["problem"] {
  if (support.state === "failed") return { message: support.message, tryAgain: TRY_AGAIN };
  if (problem?.state === "unread" && !open && sent === null) return { message: problem.message, tryAgain: TRY_AGAIN };
  return null;
}

function form(state: ReportState): ReportView["form"] {
  const { support, problem, answer, open } = state;
  const refused = open && answer.state === "refused" ? answer.message : null;
  // While the refusal says the problem is gone, once is enough. And when nobody could be asked, the app doesn't know.
  const why = problem?.state === "none" ? (problem.gone ?? (support.state === "shown" ? NO_PROBLEM : null)) : null;
  const noProblem =
    problem?.state === "none" && (refused === null || refused !== problem.gone)
      ? [why, SAY_WHAT].filter((s) => s !== null).join(" ")
      : null;
  const needs = problem !== null && noProblem === null && holdsNothing(state);
  return {
    loading: problem === null ? LOADING : null,
    about:
      problem?.state === "shown"
        ? { title: problem.view.title, stuck: problem.view.stuck, included: state.included }
        : null,
    noProblem,
    words: state.words,
    refused,
    locked: state.sending,
    show:
      open && refused === null
        ? null
        : {
            label: refused === null ? "Show the Report" : TRY_AGAIN,
            disabled: problem === null || holdsNothing(state),
          },
    needs: needs ? (problem.state === "shown" ? SAY_OR_INCLUDE : SAY_WHAT) : null,
  };
}

/** The problem in the report, or null for the admin's own words alone. */
function aboutId({ problem, included }: ReportState): string | null {
  return problem?.state === "shown" && included ? problem.view.problemId : null;
}

function report(state: ReportState, shown: ReportPreview | null): NonNullable<ReportView["report"]> {
  const { sending, sendProblem } = state;
  return {
    text: shown?.text ?? state.lastText,
    old: shown === null,
    exactly: shown === null ? null : EXACTLY,
    progress: shown === null || sending ? status(state, shown) : null,
    wordsChanged: shown?.wordsChanged ? WORDS_CHANGED : null,
    nameUnchecked: shown?.nameUnchecked ? NAME_UNCHECKED : null,
    lookAgain: sendProblem?.look ? sendProblem.message : null,
    notSaved: sendProblem && !sendProblem.look ? sendProblem.message : null,
    send: { label: sending ? "Saving..." : "Send to Support", disabled: shown === null, saving: sending },
    cancel: { label: "Cancel", disabled: sending },
  };
}

function status(state: ReportState, shown: ReportPreview | null): string | null {
  if (state.sending) return "Saving the report. This can take half a minute.";
  if (!state.open || state.answer.state === "refused") return null;
  if (shown !== null)
    return [READY, shown.wordsChanged && WORDS_CHANGED, shown.nameUnchecked && NAME_UNCHECKED]
      .filter(Boolean)
      .join(" ");
  return state.lastText === null ? "Making the report..." : "Making the report again...";
}

/** The address is the draft's own: Settings may have changed since the page read support's. */
function draftOf(draft: string | null): Draft | null {
  return draft === null ? null : { href: draft, email: decodeURIComponent(/^mailto:([^?]*)/.exec(draft)?.[1] ?? "") };
}

function sentCard(sent: ReportSent, again: Again): NonNullable<ReportView["sent"]> {
  const { reportName } = sent;
  const answer = again.answers[reportName];
  const sending = again.sending === reportName;
  return {
    message: answer?.message ?? sent.message,
    failed: answer !== undefined && !answer.inDrive && !sending,
    reportName,
    draft: draftOf(answer === undefined ? sent.draft : answer.draft),
    again: (answer ?? sent).sendAgain === true ? againButton(again, reportName) : null,
    progress: sending ? SENDING_AGAIN : null,
  };
}

/** One report is sent again at a time: until it is answered the others wait. */
function againButton({ sending }: Again, reportName: string): SendButton {
  const saving = sending === reportName;
  return { label: saving ? SENDING : SEND_AGAIN, disabled: sending !== null && !saving, saving };
}

function onThisMac(state: ReportState, view: SupportView): ReportView["onThisMac"] {
  const { unsent, sendAgain } = view;
  const { again, sent, allReports } = state;
  // One that is in Drive by now is off the server's list, but its answer is still to be read.
  const read = Object.keys(again.answers).filter((name) => again.answers[name]!.inDrive && !unsent.includes(name));
  // With Send Again, the report just sent has it on its card.
  const names = [...read, ...unsent].filter((name) => sendAgain !== true || name !== sent?.reportName);
  if (names.length === 0) return null;
  const all = allReports || names.length <= SHOWN_REPORTS;
  const reports = (all ? names : names.slice(0, SHOWN_REPORTS)).map((name) => listed(name, again, view));
  return {
    note: sendAgain === true ? UNTIL_IN_DRIVE : ONLY_HERE,
    reports,
    all: all ? null : `Show All ${names.length.toLocaleString("en-US")}`,
    revealed: allReports ? (names[SHOWN_REPORTS] ?? null) : null,
    answered: again.last,
  };
}

function listed(name: string, again: Again, { sendAgain, emailOnly = [] }: SupportView): ListedReport {
  const answer = again.answers[name];
  const sending = again.sending === name;
  // The server refuses to send it again, and says so before anyone asks.
  const byEmail = emailOnly.find((r) => r.reportName === name);
  const offered = sendAgain === true && byEmail === undefined && answer?.sendAgain !== false;
  // It comes before an answer from when the app was on the report's own tool spreadsheet, which can say to send it again.
  const said = byEmail ?? answer;
  return {
    name,
    message: sending ? SENDING_AGAIN : (said?.message ?? null),
    failed: byEmail === undefined && answer !== undefined && !answer.inDrive && !sending,
    again: offered ? againButton(again, name) : null,
    draft: offered ? null : draftOf(said?.draft ?? null),
  };
}

function againStatus({ sending, last, answers }: Again): string | null {
  if (sending !== null) return SENDING_AGAIN;
  const answer = last === null ? undefined : answers[last];
  return answer?.inDrive ? answer.message : null;
}
