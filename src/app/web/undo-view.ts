// Undo on the Runs screen, as a pure view model: a reducer the screen feeds with what the server says and what the admin
// clicks, and `undoPanel`, which says what the open undo shows. What an undo does, and why a change is kept, is said in
// the server's words (src/app/server/undo.ts); the headings and what is going on are here. runs-view.ts says where on the
// page it stands. No DOM types here, so the tests run it on Node.
//
// One undo is open at a time, and it has two steps: the preview, then the confirm, which sends the digest of the preview
// on screen and nothing else. Every preview has a number, so an answer that comes after the admin cancelled, or went on
// to another undo, is passed over.
//
// The app's shell keeps the state (useKeptRuns), since an undo goes on when the admin leaves the page: they come back to
// it as it is by then.

import type { UndoDone, UndoPreview } from "../api";

/** The words of an open undo. */
export const UNDO_WORDS = {
  undo: "What the undo puts back",
  undone: "Undone",
  kept: "Kept",
  left: "Still in the month's folder",
  missed: "Not put back",
} as const;

export const UNDO_LAST_RUN = "Undo Last Run";
export const FINISH = "Finish the Undo";
export const UNDO_CHANGE = "Undo This Change";
export const LOOKING = "Looking at what the undo would put back...";
export const READY = "The preview is ready.";
const STARTING = "Starting the undo...";
const TAKES_TIME = "This can take a minute.";
export const UNDOING = `Undoing the change... ${TAKES_TIME}`;
const STILL = "Google lets the app do only so much a minute, so this can take another minute.";
/** An item's Reopen that undoes the change which closed it. */
const REOPENING = `Undoing the change and reopening the item... ${TAKES_TIME}`;
/** After so long the words say that it still goes on. */
export const LONG_MS = 20_000;
const TRY_AGAIN = "Try Again";
/** What the admin has to know before the confirm. Undo Last Run is the page's largest button, and its run may not be theirs. */
export const BEFORE_UNDO = {
  supports: "Support started this run, not you. Ask support before you undo it.",
  final: "An undo can't be undone.",
  ownChange: "To take back one thing you changed, find it in Run History and click Undo there.",
} as const;

/**
 * What an undo is of. A change can show twice, under Last Run and in Run History, so it says which: `place` is that
 * table's and `group` the counted group it is in, if any.
 */
export type UndoOf = { of: "last run" } | { of: "change"; id: string; place: string; group: string | null };

/** Tells one undo's place on the page from another's. */
export function undoKey(of: UndoOf): string {
  return of.of === "last run" ? "last run" : `${of.place} change ${of.id}`;
}

type Phase =
  | { at: "looking" }
  /** `gone`: the log doesn't hold the change, so asking again can't help. */
  | { at: "failed"; message: string; problemId: string | null; gone: boolean }
  /** `changed`: the server's sentence when this preview took the place of the one the admin confirmed. */
  | { at: "shown"; preview: UndoPreview; changed: string | null; sending: boolean; isLong?: true }
  | { at: "done"; done: UndoDone };

interface OpenUndo {
  of: UndoOf;
  /** An undo before it broke off or stopped, and this one does the rest. */
  finish: boolean;
  phase: Phase;
  /**
   * Once its confirm was sent: the undo run the screen followed before it, or null for none. Another one since then is
   * the run this confirm started, even when its answer never came.
   */
  sentBeside?: string | null;
}

/**
 * Where the focus goes after a step: the open undo, its result, the undo run, the button that opened it, or the heading
 * or line it stood under.
 */
export type UndoFocus = "panel" | "result" | "run" | "opener" | "home";

export interface UndoState {
  /** The newest preview asked for, by number. */
  n: number;
  open: OpenUndo | null;
  /** The last move of the focus, by number, and the undo it was about. */
  focus: { n: number; at: UndoFocus; of: UndoOf } | null;
}

export const initialUndo: UndoState = { n: 0, open: null, focus: null };

export type UndoAction =
  /** Undo Last Run..., Undo or Finish the Undo was clicked. */
  | { type: "undo-opened"; of: UndoOf; finish: boolean }
  /** Try Again, after a preview or an undo that failed. `finish`: Finish the Undo in its place. */
  | { type: "undo-again"; finish: boolean }
  /** Cancel, or Close. */
  | { type: "undo-cancelled" }
  /** The table or the group it stands in was closed. */
  | { type: "undo-hidden"; place: string; group: string | null }
  | { type: "preview-shown"; n: number; preview: UndoPreview }
  /** `gone`: a 404. */
  | { type: "preview-failed"; n: number; message: string; problemId?: string; gone?: boolean }
  /** `beside`: the undo run the screen follows by now, if any. */
  | { type: "confirm-sent"; n: number; beside: string | null }
  /** It has been on its way for as long as `undoTakesLong` says. */
  | { type: "undo-long"; n: number }
  /** The server refused the undo, or couldn't do it. With a `preview`, something had changed. */
  | { type: "confirm-refused"; n: number; message: string; preview?: UndoPreview; problemId?: string; gone?: boolean }
  /** Undo Last Run is a run now, which the screen follows as any other. */
  | { type: "undo-started"; n: number }
  /** The same, seen some other way (`startedUnheard`): the answer to its confirm was lost. */
  | { type: "undo-run-seen" }
  | { type: "change-undone"; n: number; done: UndoDone };

export function undoReducer(state: UndoState, action: UndoAction): UndoState {
  const { open } = state;
  if (action.type === "undo-opened") {
    if (isSending(state)) return state;
    const { of, finish } = action;
    return looking(state, { of, finish });
  }
  if (open === null || ("n" in action && action.n !== state.n)) return state;
  const to = (phase: Phase): UndoState => ({ ...state, open: { ...open, phase } });
  switch (action.type) {
    case "undo-again":
      return looking(state, { of: open.of, finish: open.finish || action.finish });
    case "undo-cancelled":
      // Once it is sent there is nothing left to cancel.
      if (isSending(state)) return state;
      // The button of a change the log doesn't hold goes too, once the list is read again.
      return closed(state, open.phase.at === "failed" && open.phase.gone ? "home" : "opener");
    case "undo-hidden": {
      const { of } = open;
      const inIt = of.of === "change" && of.place === action.place && (action.group ?? of.group) === of.group;
      return !inIt || isSending(state) ? state : { ...state, n: state.n + 1, open: null };
    }
    // A page that is opened again asks again for the preview it waits for. The first answer counts: the admin may have
    // confirmed it by the time of the second.
    case "preview-shown":
      if (open.phase.at !== "looking") return state;
      return to({ at: "shown", preview: action.preview, changed: null, sending: false });
    case "preview-failed":
      return open.phase.at === "looking" ? to(failed(action)) : state;
    case "confirm-sent":
      if (open.phase.at !== "shown") return state;
      return { ...state, open: { ...open, phase: { ...open.phase, sending: true }, sentBeside: action.beside } };
    case "undo-long":
      return open.phase.at === "shown" && open.phase.sending ? to({ ...open.phase, isLong: true }) : state;
    case "confirm-refused": {
      const { preview, message } = action;
      if (preview === undefined) return moved(to(failed(action)), "panel");
      // With nothing to undo any more, the preview says that same sentence itself.
      const changed = message === preview.nothing ? null : message;
      return moved(to({ at: "shown", preview, changed, sending: false }), "panel");
    }
    case "undo-started":
    case "undo-run-seen":
      return closed(state, "run");
    case "change-undone":
      return moved(to({ at: "done", done: action.done }), "result");
  }
}

/** Asks for a preview, under the next number. */
function looking(state: UndoState, { of, finish }: Pick<OpenUndo, "of" | "finish">): UndoState {
  return moved({ ...state, n: state.n + 1, open: { of, finish, phase: { at: "looking" } } }, "panel");
}

function failed({ message, problemId, gone }: { message: string; problemId?: string; gone?: boolean }): Phase {
  return { at: "failed", message, problemId: problemId ?? null, gone: gone === true };
}

/**
 * Whether Undo Last Run runs though its confirm has no good answer: the connection broke before it came. `runId` is the
 * undo run the screen follows now.
 */
export function startedUnheard({ open }: UndoState, runId: string | null): boolean {
  if (open?.of.of !== "last run" || open.phase.at !== "failed" || open.sentBeside === undefined) return false;
  return runId !== null && runId !== open.sentBeside;
}

/** The next number is taken, so an answer still on its way is passed over. */
function closed(state: UndoState, at: UndoFocus): UndoState {
  return { ...moved(state, at), n: state.n + 1, open: null };
}

function moved(state: UndoState, at: UndoFocus): UndoState {
  if (state.open === null) return state;
  return { ...state, focus: { n: (state.focus?.n ?? 0) + 1, at, of: state.open.of } };
}

/** The confirm is on its way: until its answer is here nothing else can be undone. */
export function isSending({ open }: UndoState): boolean {
  return open?.phase.at === "shown" && open.phase.sending;
}

export interface UndoLine {
  what: string;
  /** What the undo does to it, or why it is kept. */
  note: string | null;
}

export interface ChangeList {
  heading: string;
  lines: UndoLine[];
}

/** What the open undo shows. */
export interface UndoPanel {
  key: string;
  title: string;
  /** The run it undoes, as the preview names it: by then it may be a newer one than the page shows. */
  run: string | null;
  /** Whose run it is, and what to know before the confirm: a paragraph each. */
  notes: string[];
  /** While the app looks, or undoes. */
  progress: string | null;
  /** Something changed, so this preview took the place of the one confirmed. */
  changed: string | null;
  /**
   * `tryAgain` is null when it can't help. `tried`: an undo that was confirmed failed, not a preview. `finish`: the
   * button finishes that undo, since the log says that it began.
   */
  problem: {
    message: string;
    tryAgain: string | null;
    problemId: string | null;
    tried: boolean;
    finish: boolean;
  } | null;
  /** Why there is nothing to confirm. */
  nothing: string | null;
  /** What a single change's undo did. */
  result: string | null;
  lists: ChangeList[];
  /** `saving`: a click does nothing for now, but the button keeps the focus. */
  confirm: { label: string; disabled: boolean; saving: boolean } | null;
  /** `readsLog`: closing it also reads the list again, which showed a change the log doesn't hold. */
  cancel: { label: string; saving: boolean; readsLog: boolean };
}

/** `unavailable`: nothing can be undone now, whatever the preview says. */
export function undoPanel({ open }: UndoState, unavailable: boolean): UndoPanel | null {
  if (open === null) return null;
  const { of, finish, phase } = open;
  const close = { label: "Close", saving: false, readsLog: false };
  const panel: UndoPanel = {
    key: undoKey(of),
    title: finish ? FINISH : of.of === "last run" ? UNDO_LAST_RUN : UNDO_CHANGE,
    run: null,
    notes: [],
    progress: null,
    changed: null,
    problem: null,
    nothing: null,
    result: null,
    lists: [],
    confirm: null,
    cancel: { ...close, label: "Cancel" },
  };
  switch (phase.at) {
    case "looking":
      return { ...panel, progress: LOOKING };
    case "failed": {
      const { message, problemId, gone } = phase;
      const tried = open.sentBeside !== undefined;
      return {
        ...panel,
        problem: { message, tryAgain: gone ? null : TRY_AGAIN, problemId, tried, finish: false },
        // An undo that was sent can't be cancelled any more.
        cancel: gone || tried ? { ...close, readsLog: gone } : panel.cancel,
      };
    }
    case "shown": {
      const { preview, changed, sending } = phase;
      const { entry, nothing, confirm } = preview;
      return {
        ...panel,
        run: of.of === "last run" && entry !== null ? `${entry.what}, ${entry.when}` : null,
        notes: notesOf(of, preview),
        progress: sending ? sendingWords(of, phase.isLong === true) : null,
        changed,
        nothing,
        lists: previewLists(preview),
        confirm: confirm === null ? null : { label: confirm, disabled: unavailable && !sending, saving: sending },
        cancel: confirm === null ? close : { ...panel.cancel, saving: sending },
      };
    }
    case "done": {
      return {
        ...panel,
        result: phase.done.summary,
        // Named here too: the change it stood under may not be on the page any more.
        lists: doneLists(phase.done),
        cancel: close,
      };
    }
  }
}

/** With nothing to confirm there is nothing to be careful of, so only whose run it is stays. */
function notesOf(of: UndoOf, { entry, confirm }: UndoPreview): string[] {
  const run = of.of === "last run" ? entry : null;
  return [
    ...(run === null ? [] : [`Started by ${run.who}.`]),
    ...(confirm !== null && run?.fromCommandLine ? [BEFORE_UNDO.supports] : []),
    ...(confirm === null ? [] : [run === null ? BEFORE_UNDO.final : `${BEFORE_UNDO.final} ${BEFORE_UNDO.ownChange}`]),
  ];
}

/** The open undo where the log says that it began and didn't finish. Its message stays, and what is left can be done. */
export function finishing(panel: UndoPanel): UndoPanel {
  if (!panel.problem?.tried || panel.problem.tryAgain === null) return panel;
  return { ...panel, title: FINISH, problem: { ...panel.problem, tryAgain: FINISH, finish: true } };
}

function keptLines(kept: UndoPreview["kept"]): UndoLine[] {
  return kept.map(({ what, because }) => ({ what, note: because }));
}

/** What an undo puts back and what it keeps. */
export function previewLists({ undo, kept, left }: UndoPreview): ChangeList[] {
  return lists([
    [UNDO_WORDS.undo, undo.map(({ what, effect }) => ({ what, note: effect }))],
    [UNDO_WORDS.left, leftLines(left)],
    [UNDO_WORDS.kept, keptLines(kept)],
  ]);
}

function leftLines(left: UndoDone["left"] = []): UndoLine[] {
  return left.map(({ what, how }) => ({ what, note: how }));
}

/** What an undo of a change put back, left in the month's folder, kept and missed. */
export function doneLists({ undone, kept, missed, left }: Omit<UndoDone, "summary">): ChangeList[] {
  const named = (whats: string[]): UndoLine[] => whats.map((what) => ({ what, note: null }));
  return lists([
    [UNDO_WORDS.undone, named(undone)],
    [UNDO_WORDS.left, leftLines(left)],
    [UNDO_WORDS.kept, keptLines(kept)],
    [UNDO_WORDS.missed, named(missed)],
  ]);
}

function lists(all: [heading: string, lines: UndoLine[]][]): ChangeList[] {
  return all.flatMap(([heading, lines]) => (lines.length === 0 ? [] : [{ heading, lines }]));
}

/** Undo Last Run is only being started then, and shows its steps as any run. */
function sendingWords(of: UndoOf, isLong: boolean): string {
  if (of.of === "last run") return STARTING;
  return isLong ? `Still undoing the change. ${STILL}` : UNDOING;
}

/** The same for an item's Reopen that undoes a change. */
export const reopeningWords = (isLong: boolean): string =>
  isLong ? `Still undoing the change and reopening the item. ${STILL}` : REOPENING;

/** An undo of a change that is on its way, by the number of its preview, and when its words change; null for none. */
export function undoTakesLong({ n, open }: UndoState): { n: number; afterMs: number } | null {
  const isGoing = open?.of.of === "change" && open.phase.at === "shown" && open.phase.sending;
  return isGoing ? { n, afterMs: LONG_MS } : null;
}

/** What is going on, for a screen reader. An alert, or the focus on the result, says the rest. */
export function undoStatus({ open }: UndoState): string | null {
  if (open === null) return null;
  const { of, phase } = open;
  if (phase.at === "looking") return LOOKING;
  if (phase.at !== "shown" || (phase.changed !== null && !phase.sending)) return null;
  return phase.sending ? sendingWords(of, phase.isLong === true) : (phase.preview.nothing ?? READY);
}

/** The preview to ask for: once for each number. */
export function undoAsks({ n, open }: UndoState): { n: number; path: string } | null {
  return open?.phase.at === "looking" ? { n, path: pathOf(open.of) } : null;
}

/** What the confirm sends, or null while there is nothing to send. */
export function undoSends(state: UndoState): { n: number; path: string; digest: string } | null {
  const { n, open } = state;
  if (open?.phase.at !== "shown" || open.phase.sending || open.phase.preview.confirm === null) return null;
  return { n, path: pathOf(open.of), digest: open.phase.preview.digest };
}

function pathOf(of: UndoOf): string {
  return of.of === "last run" ? "/api/undo/last-run" : `/api/undo/changes/${encodeURIComponent(of.id)}`;
}
