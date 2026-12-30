// The Bank Import screen, as a pure view model: a reducer the screen feeds with what the admin does and what the server
// says, and `bankImportView`, which says what to draw. What a file holds, why it can't be imported and how an import
// ended are said in the server's words (src/app/server/import-preview.ts and import-run.ts). No DOM types here, so the
// tests run it on Node: the chosen file itself stays in useBankImport.ts.
//
// One file is on screen at a time. Each has a number, so an answer about an earlier one is passed over. Import sends the
// file with the digest of the preview on screen, and the run it starts is followed as any other (run-panel.ts).
//
// A file refused because an earlier import stopped comes with what finishing that one would do, and Finish the Last Import
// takes the place of Import (src/app/server/finish-import-run.ts).

import type { FinishPreview, ImportPreview, ImportPreviewRow, ImportRefusalKind, SupportView } from "../api";
import { CHECKING, FINISH_RUN, type PanelView } from "./run-panel";
import { BANNER_ID } from "./runs-view";

/** The words the screen always shows. */
export const IMPORT_WORDS = {
  title: "Bank Import",
  lede: "Each month, add the bank's new rows to the finance sheet. You see them first, and nothing is added until you import them.",
  choose: "Choose File...",
  chooseAnother: "Choose Another File",
  cancel: "Cancel",
  chooseTitle: "Choose the Bank's File",
  how: [
    {
      heading: "Download",
      text: "In online banking, open the program's account and download its transactions as a CSV file.",
    },
    {
      heading: "Choose",
      text: "Choose that file here as it is. It can overlap the last one: A row that was imported before isn't added twice.",
    },
    { heading: "Check", text: "Look at the new rows, then import them. Choosing a file changes nothing." },
  ],
  file: "The Bank's File",
  notes: "Before You Import",
  notesNothing: "Left Out",
  kept: "The file is kept in Bank statements.",
  notKept: "The file isn't kept in Bank statements yet.",
  rows: "New Rows",
  columns: { date: "Date", month: "Month", vendor: "Vendor", category: "Category", amount: "Amount" },
  support: "Support",
  openMonths: "Open Months",
  noUndo:
    "A bank import can't be undone yet. If something looks wrong afterwards, call support before you delete a row: A deleted row doesn't come in again.",
  finish: {
    title: "The Last Import Didn't Finish",
    says: "An import stopped halfway, so no file can be imported until it is finished.",
    also: "No row in the finance sheet is added, changed or removed. It can't be undone yet.",
    look: "Look for These Rows First",
    lookText:
      "The app didn't find these rows in the finance sheet. If one of them is there, call support. If not, finish the import, then import the file again.",
  },
} as const;

/** Import's own reason, for a screen reader. */
export const IMPORT_REASON_ID = "import-reason";

/** The server's own sentence for an import that nobody can tell the end of (IMPORT_FAILED.unknown). */
export const ROWS_UNKNOWN =
  "It isn't known whether the rows were added. Choose the file again: its preview shows which rows are in the sheet.";
/** The same for an import that only keeps its file, which can't have added a row. */
export const KEEP_UNKNOWN = "It isn't known whether the file was kept. Choose the file again: its preview says so.";
/** The same for one the app lost, which may have been either. */
export const IMPORT_UNKNOWN =
  "It isn't known how much of the import was done. Choose the file again: its preview shows what is left.";
/** The same for Finish the Last Import. */
export const FINISH_UNKNOWN =
  "It isn't known whether the last import is finished. Choose the file again: the app then shows what is left to finish.";
export const FILE_UNREAD = "The file couldn't be read. Choose it again.";
const LOOKING = "Checking the file...";
const READY = "The preview is ready.";
const STARTING = "Starting the import...";
const STARTING_KEEP = "Starting to keep the file...";
const STARTING_FINISH = "Starting to finish the last import...";
const KEEP = "Keep the File";
const FINISH = "Finish the Last Import";
const TRY_AGAIN = "Try Again";
const TO_FINISH = "An earlier import has to be finished first.";

type Ready = Extract<ImportPreview, { state: "ready" }>;
type ToFinish = Extract<FinishPreview, { state: "ready" }>;

interface Failure {
  message: string;
  problemId: string | null;
}

/** Why an import didn't start. `byRun`: a run was in the way, so it holds only until that one has ended. */
type Refused = Failure & { byRun: boolean };

type Phase =
  | { at: "choose" }
  | { at: "checking" }
  /** The preview couldn't be made. `again`: asking once more with the same file may help. */
  | ({ at: "failed"; again: boolean } & Failure)
  /** `over`: the run that was in the way has ended. */
  | { at: "refused"; kind: ImportRefusalKind; message: string; over: boolean }
  /**
   * `changed`: the server's sentence when this preview took the place of the one the admin confirmed. `refused`: why the
   * import didn't start, with this preview still the one there is.
   */
  | { at: "shown"; preview: Ready; changed: string | null; sending: boolean; refused: Refused | null }
  /** An earlier import has to be finished first. The rest is as for a preview. */
  | { at: "unfinished"; preview: ToFinish; changed: string | null; sending: boolean; refused: Refused | null }
  /** It was finished, by a run or by support, since the file was checked. */
  | { at: "nothing-left" }
  /**
   * The import, or the finish, was sent and no answer came. `unknown` says what isn't known. `beside`: the import the
   * screen followed before it, or null for none.
   */
  | { at: "unheard"; message: string; unknown: string; beside: string | null };

export interface ImportState {
  /** The newest file chosen, by number. */
  n: number;
  phase: Phase;
  /** The ended import on screen when the newest file was chosen: it isn't shown again. */
  seen: string | null;
  support: Pick<SupportView, "name" | "email"> | null;
  /** How often what is on screen gave way to something else: the focus goes to its heading each time. */
  moves: number;
}

export const initialImport: ImportState = { n: 0, phase: { at: "choose" }, seen: null, support: null, moves: 0 };

export type ImportAction =
  /** A file was chosen, or Try Again was clicked. `seen`: the ended import on screen (`endedImport`). */
  | { type: "file-sent"; n: number; seen: string | null }
  /** `finish` comes with a preview that `needsFinish`. */
  | { type: "preview-shown"; n: number; preview: ImportPreview; finish?: FinishPreview }
  /** `again` is false when the file itself couldn't be read. */
  | { type: "preview-failed"; n: number; message: string; problemId?: string; again: boolean }
  | { type: "cancelled" }
  /** Import or Finish the Last Import was clicked, and what follows is the answer to it. */
  | { type: "import-sent" }
  | { type: "import-started" }
  /**
   * The server refused it. With a `preview`, that is the file as it is now; with a `finish`, what there is to finish; with
   * both, Import was refused because an earlier import stopped.
   */
  | {
      type: "import-refused";
      message: string;
      preview?: ImportPreview;
      finish?: FinishPreview;
      problemId?: string;
      byRun?: boolean;
    }
  /** An import can start: the lock has read free. */
  | { type: "start-available" }
  /** The connection broke before the import's answer came. */
  | { type: "import-unheard"; message: string; beside: string | null }
  /** The import whose answer was lost turned out to have started. */
  | { type: "run-seen" }
  | { type: "support-shown"; support: SupportView };

export function importReducer(state: ImportState, action: ImportAction): ImportState {
  const { phase } = state;
  if (action.type !== "file-sent" && "n" in action && (action.n !== state.n || phase.at !== "checking")) return state;
  const to = (next: Phase): ImportState => ({ ...state, phase: next, moves: state.moves + 1 });
  switch (action.type) {
    case "file-sent":
      if (isSending(state)) return state;
      return { ...to({ at: "checking" }), n: action.n, seen: action.seen };
    case "preview-shown":
      return to(action.finish ? finishPhase(action.finish, null) : phaseOf(action.preview, null));
    case "preview-failed": {
      const { message, problemId = null, again } = action;
      return to({ at: "failed", message, problemId, again });
    }
    case "cancelled":
      return isSending(state) ? state : to({ at: "choose" });
    case "import-sent":
      return isToConfirm(phase) ? { ...state, phase: { ...phase, sending: true, refused: null } } : state;
    case "import-started":
      return to({ at: "choose" });
    case "import-refused": {
      const { message, preview, finish, problemId = null, byRun = false } = action;
      // After Import, as for a file just chosen: what finishing would do stands in for the refusal, which names support.
      if (finish !== undefined) return to(finishPhase(finish, needsFinish(preview) ? null : message));
      if (preview !== undefined) return to(phaseOf(preview, message));
      if (!isToConfirm(phase)) return state;
      // The preview stands, so the focus stays on the button.
      return { ...state, phase: { ...phase, sending: false, refused: { message, problemId, byRun } } };
    }
    case "start-available":
      if (phase.at === "refused" && phase.kind === "run-going") return { ...state, phase: { ...phase, over: true } };
      if (!isToConfirm(phase) || phase.refused?.byRun !== true) return state;
      return { ...state, phase: { ...phase, refused: null } };
    case "import-unheard": {
      const onlyKeeps = phase.at === "shown" && phase.preview.counts.new === 0;
      const unknown = phase.at === "unfinished" ? FINISH_UNKNOWN : onlyKeeps ? KEEP_UNKNOWN : ROWS_UNKNOWN;
      return to({ at: "unheard", message: action.message, unknown, beside: action.beside });
    }
    case "run-seen":
      return phase.at === "unheard" ? to({ at: "choose" }) : state;
    case "support-shown":
      return { ...state, support: action.support };
  }
}

/** With nothing left to send, the preview says so itself, and "import again" would be wrong. */
function phaseOf(preview: ImportPreview, changed: string | null): Phase {
  if (preview.state === "refused") return { at: "refused", kind: preview.kind, message: preview.message, over: false };
  return {
    at: "shown",
    preview,
    changed: isToSend(preview) ? changed : null,
    sending: false,
    refused: null,
  };
}

/** Nothing left to finish: somebody did it since the file was checked, so the file can be checked again. */
function finishPhase(finish: FinishPreview, changed: string | null): Phase {
  switch (finish.state) {
    case "ready":
      return { at: "unfinished", preview: finish, changed, sending: false, refused: null };
    case "refused":
      return { at: "refused", kind: "earlier-import-unfinished", message: finish.message, over: false };
    case "going":
      return { at: "refused", kind: "run-going", message: finish.message, over: false };
    case "nothing":
      return { at: "nothing-left" };
  }
}

/** This refusal goes away once the import that stopped is finished, so the screen asks what that would do. */
export function needsFinish(preview: ImportPreview | undefined): boolean {
  return preview?.state === "refused" && preview.kind === "earlier-import-unfinished";
}

/** There is a row to add, or a file with none that isn't kept yet. */
function isToSend({ counts, kept }: Ready): boolean {
  return counts.new > 0 || kept === false;
}

type ToConfirm = Extract<Phase, { at: "shown" | "unfinished" }>;

/** A preview with a button that starts a run. */
function isToConfirm(phase: Phase): phase is ToConfirm {
  return phase.at === "shown" || phase.at === "unfinished";
}

/** The import, or the finish, is on its way: until its answer is here, no other file can take its place. */
export function isSending({ phase }: ImportState): boolean {
  return isToConfirm(phase) && phase.sending;
}

/** What the screen needs of the import the shell follows, and of whether one can start. */
export type ImportRun = Pick<
  PanelView,
  "start" | "banner" | "progress" | "result" | "outcome" | "notice" | "stuck" | "steps" | "runId" | "kind"
>;

/** Names an import that is over, so that it can be told from the next one; null while there is none. */
export function endedImport(run: ImportRun): string | null {
  if (run.progress !== null) return null;
  return run.result !== null ? run.runId : run.notice;
}

/** Who can help with a refusal: another file, a wait, only support, or support while another file can still go in. */
const HELP: Readonly<Record<ImportRefusalKind, "file" | "wait" | "support" | "file or support">> = {
  "too-big": "file",
  "unknown-format": "file",
  "unreadable-rows": "file",
  "no-rows": "file",
  "other-account": "file",
  "run-going": "wait",
  "year-not-in-sheet": "file or support",
  "in-other-words": "file or support",
  "folder-not-in-drive": "file or support",
  "sheet-not-ready": "support",
  "record-not-ready": "support",
  "earlier-import-unfinished": "support",
  "rules-not-ready": "support",
};

const REFUSED_TITLES = {
  file: "This File Can't Be Imported",
  wait: "Another Run Is Going",
  support: "Nothing Can Be Imported Now",
  "file or support": "This File Can't Be Imported",
} as const;

/** The refusal's words say to call support, so the screen shows whom. */
function namesSupport(kind: ImportRefusalKind): boolean {
  return HELP[kind] === "support" || HELP[kind] === "file or support";
}

const RUN_OVER = { title: "The Other Run Has Ended", message: "The file can be checked again now." } as const;
const NOTHING_LEFT = {
  title: "Nothing Left to Finish",
  message: "Every import is finished now. The file can be checked again.",
} as const;

export interface RowView {
  key: string;
  date: string;
  month: string;
  vendor: string;
  /** `muted`: there is none, and this says why. */
  category: { text: string; muted: boolean };
  note: string | null;
  amount: string;
}

export interface TileView {
  label: string;
  value: string;
  note: string;
}

/** The chosen file, by what tells it from another. */
export interface FileView {
  name: string;
  dates: string;
  account: string;
}

/** The button that sends the file. */
export interface SendView {
  label: string;
  disabled: boolean;
  /** A click does nothing for now, but the button keeps the focus. */
  saving: boolean;
  /** Why it is unavailable, unless the banner says it. */
  reason: string | null;
  describedBy: string | null;
  /** Why the last click started nothing. */
  refused: Failure | null;
  progress: string | null;
}

export type ImportScreen =
  | { at: "choose" }
  | { at: "checking"; words: string }
  /** Nothing to import: the preview couldn't be made, the file can't be imported, or the import's answer was lost. */
  | {
      at: "stuck";
      title: string;
      message: string;
      problemId: string | null;
      tryAgain: string | null;
      support: { name: string | null; email: string | null } | null;
    }
  | {
      at: "preview";
      file: FileView;
      changed: string | null;
      tiles: TileView[];
      notes: string[];
      rows: RowView[];
      confirm: SendView & {
        /** What else the import does, before anything is written. */
        also: string;
      };
    }
  /** Every row was imported before, or is left out. `kept` says whether the file is kept, and `keep` keeps it. */
  | {
      at: "nothing";
      file: FileView;
      changed: string | null;
      says: string;
      kept: string | null;
      notes: string[];
      keep: SendView | null;
    }
  /** An earlier import stopped, and this is what finishing it would do. */
  | {
      at: "unfinished";
      changed: string | null;
      imports: { key: string; heading: string; months: { name: string; effect: string }[] }[];
      /** The rows the app didn't find in the finance sheet, for the admin to look for before they finish. */
      look: { key: string; month: string; date: string; amount: string }[];
      finish: SendView;
    }
  /**
   * The import, or the finish, as it goes, and how it ended. `next`: what comes after it once it is over. `keepOpen`:
   * said while it goes, since a Mac that sleeps or loses its connection leaves an import half done.
   */
  | { at: "run"; title: string; notice: string | null; next: "months" | "file" | null; keepOpen: string | null };

export interface BankImportView {
  screen: ImportScreen;
  /** What is going on, for a screen reader. An alert, or the focus on the heading, says the rest. */
  status: string | null;
  /** What Import sends beside the file, or null while there is nothing to send. */
  sends: { digest: string } | null;
  /** The same for Finish the Last Import, which sends no file. */
  finishes: { digest: string } | null;
  /** The screen shows support's name, so it has to ask for it. */
  wantsSupport: boolean;
  /** The import whose answer was lost is going, or has ended: the screen says so to the reducer. */
  runSeen: boolean;
  moves: number;
}

export function bankImportView(state: ImportState, run: ImportRun): BankImportView {
  const { phase } = state;
  const screen = screenOf(state, run);
  const canStart = isToConfirm(phase) && !phase.sending && !run.start.disabled;
  return {
    screen,
    status: statusOf(screen),
    sends: canStart && phase.at === "shown" && isToSend(phase.preview) ? { digest: phase.preview.digest } : null,
    finishes: canStart && phase.at === "unfinished" ? { digest: phase.preview.digest } : null,
    wantsSupport: phase.at === "refused" && namesSupport(phase.kind) && state.support === null,
    runSeen: phase.at === "unheard" && run.runId !== null && run.runId !== phase.beside,
    moves: state.moves,
  };
}

function screenOf(state: ImportState, run: ImportRun): ImportScreen {
  const { phase } = state;
  // While the import this page sent is still being checked, its preview stays: it can come back changed.
  if (run.progress !== null && !isSending(state))
    return {
      at: "run",
      title: goingTitle(run),
      notice: null,
      next: null,
      keepOpen: `Keep this Mac open and online until you see ${doneTitle(run)}.`,
    };
  switch (phase.at) {
    case "choose": {
      const ended = endedImport(run);
      return ended === null || ended === state.seen ? { at: "choose" } : endedRun(run);
    }
    case "checking":
      return { at: "checking", words: LOOKING };
    case "failed":
      return {
        at: "stuck",
        title: "The File Couldn't Be Checked",
        message: phase.message,
        problemId: phase.problemId,
        tryAgain: phase.again ? TRY_AGAIN : null,
        support: null,
      };
    case "refused": {
      const help = HELP[phase.kind];
      return {
        at: "stuck",
        title: phase.over ? RUN_OVER.title : REFUSED_TITLES[help],
        message: phase.over ? RUN_OVER.message : phase.message,
        problemId: null,
        tryAgain: help === "wait" ? TRY_AGAIN : null,
        support: namesSupport(phase.kind) ? contactOf(state.support) : null,
      };
    }
    case "unheard":
      return {
        at: "stuck",
        title: UNFINISHED,
        message: `${phase.message} ${phase.unknown}`,
        problemId: null,
        tryAgain: null,
        support: null,
      };
    case "shown":
      return phase.preview.nothing !== null ? nothingNew(phase, phase.preview.nothing, run) : preview(phase, run);
    case "unfinished":
      return toFinish(phase, run);
    case "nothing-left":
      return { at: "stuck", ...NOTHING_LEFT, problemId: null, tryAgain: TRY_AGAIN, support: null };
  }
}

const UNFINISHED = "The Import Didn't Finish";

/**
 * The run of a file with no new row has the one step that keeps it (src/app/server/import-run.ts), and may have the one for
 * cash withdrawals. One with new rows has at least three.
 */
function onlyKeeps({ steps }: ImportRun): boolean {
  return steps !== null && steps < 3;
}

function goingTitle(run: ImportRun): string {
  if (run.kind === FINISH_RUN) return "Finishing the Last Import";
  return onlyKeeps(run) ? "Keeping the File" : "Importing";
}

/** The title of a run that went through. */
function doneTitle(run: ImportRun): string {
  if (run.kind === FINISH_RUN) return "Last Import Finished";
  return onlyKeeps(run) ? "File Kept" : "Import Finished";
}

function endedTitle(run: ImportRun): string {
  if (run.outcome === "finished") return doneTitle(run);
  return run.kind === FINISH_RUN ? "The Run Didn't Finish" : UNFINISHED;
}

/** A run the server lost can have added its rows before that, so its notice never stands alone. */
function endedRun(run: ImportRun): ImportScreen {
  const { result, notice } = run;
  return {
    at: "run",
    title: endedTitle(run),
    notice:
      result === null && notice !== null
        ? `${notice} ${run.kind === FINISH_RUN ? FINISH_UNKNOWN : IMPORT_UNKNOWN}`
        : null,
    // After a finish the bank's file can go in, and after one that broke off it says what is left.
    next: run.kind === FINISH_RUN ? "file" : "months",
    keepOpen: null,
  };
}

function contactOf(support: ImportState["support"]): { name: string | null; email: string | null } | null {
  return support === null || (support.name === null && support.email === null)
    ? null
    : { name: support.name, email: support.email };
}

function fileOf({ file, bookings, accountLastFour }: Ready): FileView {
  return {
    name: file,
    dates:
      bookings === null
        ? "No row in it is booked yet"
        : bookings.first === bookings.last
          ? `Booked on ${bookings.first}`
          : `Booked from ${bookings.first} to ${bookings.last}`,
    account: `Ending ${accountLastFour}, the program's account`,
  };
}

type Shown = Extract<Phase, { at: "shown" }>;

function nothingNew(phase: Shown, says: string, run: ImportRun): ImportScreen {
  const { preview: shown, changed } = phase;
  const { kept, notes } = shown;
  const keep = kept === false ? sendView(phase, run, { name: KEEP, label: KEEP, starting: STARTING_KEEP }) : null;
  return {
    at: "nothing",
    file: fileOf(shown),
    changed,
    says,
    // A file with no booked row can't be kept yet, so nothing is said of it.
    kept: kept === undefined ? null : kept ? IMPORT_WORDS.kept : IMPORT_WORDS.notKept,
    notes,
    keep,
  };
}

function toFinish(phase: Extract<Phase, { at: "unfinished" }>, run: ImportRun): ImportScreen {
  const { imports } = phase.preview;
  return {
    at: "unfinished",
    changed: phase.changed,
    imports: imports.map(({ file, date, months }, i) => ({
      key: String(i),
      heading: `${file}, imported on ${date}`,
      months: months.map(({ name, effect }) => ({ name, effect })),
    })),
    look: imports
      .flatMap(({ months }) => months)
      .flatMap(({ name, toImport }) => toImport.map((row) => ({ month: name, ...row })))
      .map((row, i) => ({ key: String(i), ...row })),
    finish: sendView(phase, run, { name: FINISH, label: FINISH, starting: STARTING_FINISH }),
  };
}

function sendView(
  { sending, refused }: ToConfirm,
  run: ImportRun,
  words: { name: string; label: string; starting: string },
): SendView {
  return {
    label: words.label,
    disabled: run.start.disabled && !sending,
    saving: sending,
    ...(sending ? { reason: null, describedBy: null } : whyNot(run, words.name, refused)),
    refused,
    progress: sending ? words.starting : null,
  };
}

function preview(phase: Shown, run: ImportRun): ImportScreen {
  const { preview: shown, changed } = phase;
  const { counts, months, monthsInWords, rows, notes } = shown;
  const views = rows.map(rowView);
  const noRule = rows.filter(hasNoRule).length;
  return {
    at: "preview",
    file: fileOf(shown),
    changed,
    tiles: [
      {
        label: "New Rows",
        value: number(counts.new),
        note: noRule === 0 ? "" : `${number(noRule)} with no vendor rule`,
      },
      {
        label: "Imported Before",
        value: number(counts.alreadyIn),
        note: counts.alreadyIn === 0 ? "" : "Not added again",
      },
      { label: "Months Touched", value: number(months.length), note: monthsNote(months, monthsInWords) },
    ],
    notes,
    rows: views,
    confirm: {
      ...sendView(phase, run, {
        name: "Import",
        label: `Import ${number(counts.new)} ${counts.new === 1 ? "Row" : "Rows"}`,
        starting: STARTING,
      }),
      also: [
        `The import also keeps the file in Bank statements, and marks the rows that need no receipt in ${monthsInWords}, older rows too.`,
        ...cashWords(shown.cashLines),
      ].join(" "),
    },
  };
}

/** What the import does with the file's cash withdrawals; nothing for a file with none, or while it does nothing with them. */
function cashWords(cash: Ready["cashLines"]): string[] {
  if (cash === undefined) return [];
  const { withdrawals, fees, unknown, duplicates } = cash;
  const n = withdrawals.length;
  const inAll = (list: readonly string[]): string =>
    list.length < 2 ? list.join("") : `${list.slice(0, -1).join(", ")} and ${list.at(-1)}`;
  const [withdrawal, itIs] = n === 1 ? ["withdrawal", "it's"] : ["withdrawals", "they're"];
  const fee = fees.length === 0 ? "no card fee" : `${fees.length === 1 ? "a card fee" : "card fees"} of ${inAll(fees)}`;
  const leaves = (list: readonly string[], why: (them: string) => string): string[] => {
    const [left, them] = list.length === 1 ? ["withdrawal", "it"] : ["withdrawals", "them"];
    return list.length === 0 ? [] : [`It doesn't add the ${left} of ${inAll(list)}, because ${why(them)}.`];
  };
  return [
    ...(n === 0
      ? []
      : [
          `It adds ${number(n)} cash ${withdrawal} to the Cash tab, with ${fee}, unless ${itIs} there already: ${inAll(withdrawals)}.`,
        ]),
    ...leaves(unknown, (them) => `the file doesn't say how much of ${them} was the card fee`),
    ...leaves(duplicates, (them) => (them === "it" ? "it may be a duplicate" : "they may be duplicates")),
  ];
}

/** The banner says it on every screen, or why the last click was refused does, so the page doesn't say it twice. */
function whyNot(
  { start, banner }: ImportRun,
  what: string,
  refused: Refused | null,
): Pick<SendView, "reason" | "describedBy"> {
  if (!start.disabled || start.reason === CHECKING) return { reason: null, describedBy: null };
  if (start.reason === null || start.reason === banner)
    return { reason: null, describedBy: banner === null ? null : BANNER_ID };
  if (refused?.message.includes(start.reason)) return { reason: null, describedBy: null };
  return { reason: `${what} is unavailable. ${start.reason}`, describedBy: IMPORT_REASON_ID };
}

function monthsNote(months: Ready["months"], inWords: string): string {
  const made = months.filter((m) => m.isNew).map((m) => m.name);
  if (made.length === 0) return inWords;
  return `${inWords}. New in the sheet: ${made.join(", ")}`;
}

function rowView(row: ImportPreviewRow, i: number): RowView {
  const { date, month, vendor, category, amount, ruleMatched, needsNoReceipt } = row;
  return {
    key: String(i),
    date,
    month,
    vendor,
    category:
      category !== ""
        ? { text: category, muted: false }
        : { text: ruleMatched ? "No Category" : "No vendor rule", muted: true },
    note: needsNoReceipt ? "Needs no receipt" : null,
    amount,
  };
}

/** A payment in that no rule names still gets the Category for other credits, so it isn't one to look at. */
function hasNoRule({ category, ruleMatched }: ImportPreviewRow): boolean {
  return category === "" && !ruleMatched;
}

function number(n: number): string {
  return n.toLocaleString("en-US");
}

function statusOf(screen: ImportScreen): string | null {
  switch (screen.at) {
    case "checking":
      return screen.words;
    case "preview":
      return screen.confirm.progress ?? (screen.changed === null ? READY : null);
    case "nothing":
      return (
        screen.keep?.progress ??
        (screen.changed === null ? [screen.says, screen.kept].filter((s) => s !== null).join(" ") : null)
      );
    case "unfinished":
      return screen.finish.progress ?? (screen.changed === null ? TO_FINISH : null);
    default:
      return null;
  }
}
