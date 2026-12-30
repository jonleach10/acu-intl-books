// The run panel and the read-only banner, as a pure view model: a reducer the screen feeds with what
// the server says (the lock, this app's run, the run's events, the answers to Start and Stop), and `panelView`,
// which says what to draw. The screen decides nothing itself. No DOM types here, so the tests run it on Node.
//
// The app follows one run at a time, whatever its kind. A run shows where it is started: Undo Last Run on the Runs screen,
// a bank import and Finish the Last Import on the Bank Import screen, Bring In Receipts on its own card on the Months page,
// and every other in the run panel under that. `panelView` gives the view of one of them.

import type { LockView, RunEvent, RunKind, RunOutcome, RunView } from "../api";

/** Undo Last Run's kind, a bank import's, Finish the Last Import's and Bring In Receipts', as the server names them. */
export const UNDO_RUN = "undo-last-run";
export const IMPORT_RUN = "import-bank-file";
export const FINISH_RUN = "finish-last-import";
export const BRING_IN_RUN: RunKind = "bring-in-receipts";

/** Where a run shows. */
export type RunPlace = "panel" | "receipts" | "undo" | "import";

/** How often a screen reads the lock while it is open. It also reads it on load and after a run ends. */
export const LOCK_EVERY_MS = 20_000;
/** The same while this app's own run is still in its check, which takes seconds: then it can be followed. */
export const LOCK_SOON_MS = 2_000;
/** How long a finished run's full bar stays: 0.3 seconds to get there (app.css), and as long to be seen. */
export const BAR_GOES_MS = 600;

export interface PanelState {
  /** The lock as GET /api/lock last gave it; null until the first answer. */
  lock: LockView | null;
  /** This app's latest run, from GET /api/runs/current or a Start, moved on by its events. */
  run: RunView | null;
  /** The furthest share the bar had before the step the run is on. A new connection sends the run again from the start. */
  far: number;
  /** The run finished while this page followed it: its bar fills before it goes. Not so for one that had ended already. */
  filled: boolean;
  /** The run's output lines and counts, from its events. */
  lines: string[];
  counts: Record<string, number>;
  /** A Start or Stop the server hasn't answered yet. */
  pending: "start" | "stop" | null;
  /** Where the last Start was pressed. */
  startPlace: RunPlace;
  /** What the server said when it refused a Start or Stop, or lost the run. */
  problem: string | null;
  /** The problem the server kept for that, when it kept one: a start that failed, or a run lost to a restart. */
  problemId: string | null;
  /** Where that problem shows: where the Start was pressed, or with the run whose Stop was refused, or that was lost. */
  problemPlace: RunPlace;
  /** The lost run's kind, which its notice is still about; null for any other problem. */
  lostKind: string | null;
  /** A run this screen doesn't follow held the lock when it was last read, or when a Start was refused for it. */
  heldElsewhere: boolean;
  /** How often the lock has read free. */
  freeReads: number;
  /** How many of those have ended: the lock they held read free. */
  endedElsewhere: number;
}

export const initialPanel: PanelState = {
  lock: null,
  run: null,
  far: 0,
  filled: false,
  lines: [],
  counts: {},
  pending: null,
  startPlace: "panel",
  problem: null,
  problemId: null,
  problemPlace: "panel",
  lostKind: null,
  heldElsewhere: false,
  freeReads: 0,
  endedElsewhere: 0,
};

export type PanelAction =
  | { type: "lock"; lock: LockView }
  | { type: "current"; run: RunView | null }
  | { type: "start-sent"; kind?: string }
  /** POST /api/runs answered 202, or another route that starts a run did. */
  | { type: "started"; runId: string; kind?: string }
  /** A Start or Stop was refused, with the server's message. `byRun`: a Start, since a run was going. */
  | { type: "refused"; message: string; byRun?: boolean; problemId?: string }
  /** A Start was answered 428: Amazon is signed out, and the Amazon dialog takes over. */
  | { type: "amazon-refused" }
  | { type: "stop-sent" }
  /** The events stream (re)connected: it sends the whole run again from the start. */
  | { type: "stream-opened" }
  | { type: "event"; event: RunEvent }
  /** BAR_GOES_MS after a finished run filled its bar. */
  | { type: "bar-gone" }
  /** The server doesn't know the run (404): the app restarted during it. */
  | { type: "run-gone"; message: string; problemId?: string }
  /** GET /api/runs/current after the run's done event: its problem, or null when it has none or nobody could say. */
  | { type: "problem"; runId: string; problemId: string | null };

export function panelReducer(state: PanelState, action: PanelAction): PanelState {
  switch (action.type) {
    case "lock":
      return withLock(state, action.lock);
    case "current":
      if (action.run === null || action.run.runId === state.run?.runId) return state;
      return {
        ...state,
        run: action.run,
        far: 0,
        filled: false,
        lines: [],
        counts: {},
        heldElsewhere: state.heldElsewhere && !isGoing(action.run),
      };
    case "start-sent":
      return { ...state, pending: "start", startPlace: placeOf(action), problem: null, problemId: null };
    case "started":
      return {
        ...state,
        // Its check is over.
        lock: state.lock?.state === "held" ? { ...state.lock, starting: undefined } : state.lock,
        run: {
          runId: action.runId,
          kind: action.kind,
          what: "",
          state: "running",
          step: null,
          outcome: null,
          message: null,
        },
        far: 0,
        filled: false,
        lines: [],
        counts: {},
        pending: null,
        problem: null,
        problemId: null,
        heldElsewhere: false,
      };
    case "refused":
      return {
        ...state,
        pending: null,
        problem: action.message,
        problemId: action.problemId ?? null,
        problemPlace: refusedAt(state),
        lostKind: null,
        heldElsewhere: state.heldElsewhere || (action.byRun === true && !isGoing(state.run)),
      };
    case "amazon-refused":
      return { ...state, pending: null, problem: null, problemId: null };
    case "stop-sent":
      return { ...state, pending: "stop" };
    case "stream-opened":
      return { ...state, lines: [], counts: {} };
    case "event":
      return withEvent(state, action.event);
    case "bar-gone":
      return { ...state, filled: false };
    case "run-gone": {
      const { message: problem, problemId = null } = action;
      const problemPlace = placeOf(state.run);
      const lostKind = state.run?.kind ?? null;
      return { ...state, run: null, lines: [], counts: {}, pending: null, problem, problemId, problemPlace, lostKind };
    }
    case "problem":
      if (action.runId !== state.run?.runId) return state;
      return { ...state, run: { ...state.run, problemId: action.problemId } };
  }
}

/**
 * The lock as just read. Only one run holds it at a time, so while the run this screen follows goes, the lock is that
 * run's, and its own events say when it ends. Any other run has ended once the lock it held reads free.
 */
function withLock(state: PanelState, lock: LockView): PanelState {
  switch (lock.state) {
    case "held":
      return { ...state, lock, heldElsewhere: !isGoing(state.run) };
    case "free":
      return {
        ...state,
        lock,
        heldElsewhere: false,
        freeReads: state.freeReads + 1,
        endedElsewhere: state.endedElsewhere + (state.heldElsewhere ? 1 : 0),
      };
    case "unavailable":
      return { ...state, lock };
  }
}

function isGoing(run: RunView | null): run is RunView {
  return run !== null && run.state !== "done";
}

function placeOf(run: Pick<RunView, "kind"> | null): RunPlace {
  if (run?.kind === UNDO_RUN) return "undo";
  if (run?.kind === BRING_IN_RUN) return "receipts";
  return run?.kind === IMPORT_RUN || run?.kind === FINISH_RUN ? "import" : "panel";
}

/** Where a refusal shows. With nothing pressed it is that of Sign In Now's run, which the run panel tells. */
function refusedAt({ pending, startPlace, run }: PanelState): RunPlace {
  if (pending === "stop") return placeOf(run);
  return pending === "start" ? startPlace : "panel";
}

function withEvent(state: PanelState, event: RunEvent): PanelState {
  const run = state.run;
  if (run === null) return state;
  const far = Math.max(state.far, shareDone(run.step));
  switch (event.type) {
    case "step":
      return { ...state, far, run: { ...run, step: { n: event.n, of: event.of, name: event.name } } };
    case "progress": {
      const { n, of, piece } = event;
      if (run.step === null) return state;
      return { ...state, far, run: { ...run, step: { ...run.step, at: { n, of, piece } } } };
    }
    case "line":
      return { ...state, lines: [...state.lines, event.text] };
    case "stopping":
      // An ended run stays ended: a stop that reached the server after `done` changes nothing.
      return run.state === "done" ? state : { ...state, run: { ...run, state: "stopping" } };
    case "done":
      return {
        ...state,
        filled: state.filled || (event.outcome === "finished" && isGoing(run)),
        run: {
          ...run,
          state: "done",
          outcome: event.outcome,
          message: event.message ?? null,
          // A run found while it went had none yet, so whether it has one now isn't known until it is asked.
          problemId: run.problemId ?? undefined,
        },
        counts: event.counts,
        pending: null,
      };
  }
}

export interface PanelView {
  /** The read-only banner, on every screen while any run holds the lock. */
  banner: string | null;
  /** Something the admin needs to know: a refusal, a lost run, a tool spreadsheet that isn't set up. */
  notice: string | null;
  /** `reason` says why Start is unavailable, for its tooltip. */
  start: { label: string; disabled: boolean; reason: string | null };
  /** Shown only on this app's own run. */
  stop: { shown: boolean; disabled: boolean; label: string };
  /** While the run goes: its step, and the share of the run already done (0 to 1), which never goes back. */
  progress: { text: string; share: number } | null;
  /**
   * The run's bar, 0 to 100. A run that finishes fills it, and it `goes` BAR_GOES_MS later: the result and the buttons don't
   * wait for it. One that stopped or failed never fills it, and it is gone at once.
   */
  bar: { percent: number; goes: boolean } | null;
  lines: string[];
  /** How the run ended, once it has: in words, and which way. */
  result: string | null;
  outcome: RunOutcome | null;
  /**
   * The problem the stuck panel shows, under the notice or the result it is about. One at a time: a start that failed
   * comes before the run that ended before it. `kept`: what can be said of what the run did when the server no longer
   * knows the problem.
   */
  stuck: { problemId: string; under: "notice" | "result"; kept: string | null } | null;
  /**
   * The problem of the notice that says why Start is unavailable, before anyone clicked it. A run that ended for the same
   * reason shows its own panel instead (stuck-view.ts).
   */
  unavailable: string | null;
  /** False from a run's end until its problem is known, or that it has none. */
  settled: boolean;
  /** How many steps the run has, once it is in one. */
  steps: number | null;
  /** This app's own run, of any kind, is still in its check: nobody can follow it yet. */
  starting: boolean;
  /** Goes up each time the lock reads free. */
  freeReads: number;
  /** The run this view is of, going or ended; null while the next one is in its check. */
  runId: string | null;
  /** That run's kind, or the next one's while it is in its check. */
  kind: string | null;
  /** The run whose events the screen reads. The stream replays an ended run and closes. */
  streamRunId: string | null;
  /** How many runs this screen doesn't follow have ended since it opened: each one is a reason to read the log again. */
  endedElsewhere: number;
}

/**
 * `startBlocked`: why Start waits for something besides the lock, such as an open Amazon window. `of`: whose view, the run
 * panel's when absent. The banner, whether anything can start, and the run whose events are read are the same in all of
 * them.
 */
export function panelView(state: PanelState, opts: { startBlocked?: string | null; of?: RunPlace } = {}): PanelView {
  const { lock } = state;
  const place = opts.of ?? "panel";
  const starting = startingKind(state);
  // The one before it isn't shown as if it were this one.
  const here = starting !== null && placeOf({ kind: starting }) === place;
  const run = placeOf(state.run) === place && !here ? state.run : null;
  const { problem, problemId } = state.problemPlace === place ? state : { problem: null, problemId: null };
  const going = isGoing(run);
  const shown = here ? { text: STARTING, share: 0 } : going ? progress(run, state.far) : null;
  const start = startButton(state, place);
  const settled = run?.state !== "done" || run.problemId !== undefined;
  // While this app's own run goes, a lock that can't be read stops nothing. It comes before a refusal, unless that one
  // has a problem of its own: a run that was in the way may be long over. Outside the run panel only `start` says it.
  const unread =
    lock?.state === "unavailable" && place === "panel" && !isGoing(state.run) && problemId === null ? lock : null;
  return {
    banner: lock?.state === "held" ? lock.banner : null,
    notice: unread?.message ?? problem,
    start: opts.startBlocked && !start.disabled ? { ...start, disabled: true, reason: opts.startBlocked } : start,
    stop: {
      shown: going,
      disabled: state.pending === "stop" || run?.state === "stopping",
      label: state.pending === "stop" || run?.state === "stopping" ? "Stopping..." : "Stop",
    },
    progress: shown,
    bar:
      shown !== null
        ? { percent: Math.round(shown.share * 100), goes: false }
        : run !== null && state.filled
          ? { percent: 100, goes: true }
          : null,
    lines: run === null ? [] : state.lines,
    result: run?.state === "done" ? result(run, state.counts) : null,
    outcome: run?.state === "done" ? run.outcome : null,
    stuck: stuck(problemId, run),
    unavailable: settled ? (unread?.problemId ?? null) : null,
    settled,
    steps: run?.step?.of ?? null,
    starting: starting !== null,
    freeReads: state.freeReads,
    runId: run?.runId ?? null,
    kind: here ? starting : (run?.kind ?? (problem === null ? null : state.lostKind)),
    streamRunId: state.run?.runId ?? null,
    endedElsewhere: state.endedElsewhere,
  };
}

function stuck(problemId: string | null, run: RunView | null): PanelView["stuck"] {
  if (problemId !== null) return { problemId, under: "notice", kept: null };
  if (run?.state === "done" && run.problemId) return { problemId: run.problemId, under: "result", kept: KEPT };
  return null;
}

/** Until the first answer about the lock, a moment after the app opens. */
export const CHECKING = "Checking whether another run is going...";

const STARTING = "Starting...";

function startButton({ lock, run, pending, startPlace }: PanelState, place: RunPlace): PanelView["start"] {
  const label = place === "receipts" ? "Bring In Receipts" : "Start";
  if (pending === "start") return { label: startPlace === place ? STARTING : label, disabled: true, reason: null };
  if (isGoing(run)) return { label, disabled: true, reason: lock?.state === "held" ? lock.banner : null };
  if (lock === null) return { label, disabled: true, reason: CHECKING };
  if (lock.state === "held") return { label, disabled: true, reason: lock.banner };
  if (lock.state === "unavailable") return { label, disabled: true, reason: lock.message };
  return { label, disabled: false, reason: null };
}

/** The kind of this app's run that is in its check, unless the run it became is followed already. */
function startingKind({ lock, run }: PanelState): string | null {
  return lock?.state === "held" && !isGoing(run) ? (lock.starting ?? null) : null;
}

/** The share of the run that is done: its whole steps, and the pieces done of the step it is on, when that one counts. */
function shareDone(step: RunView["step"]): number {
  if (step === null || step.of === 0) return 0;
  const { n, of, at } = step;
  const inStep = at === undefined || at.of === 0 ? 0 : (at.n - 1) / at.of;
  return (n - 1 + inStep) / of;
}

function progress(run: RunView, before: number): { text: string; share: number } {
  const stopping = run.state === "stopping";
  if (run.step === null) return { text: stopping ? "Stopping..." : STARTING, share: 0 };
  const { n, of, name, at } = run.step;
  const far = at === undefined ? "" : `, ${at.n} of ${at.of}`;
  const text = `Step ${n} of ${of}: ${name}${far}${stopping ? `. Stops after this ${at?.piece ?? "step"}.` : ""}`;
  return { text, share: Math.max(before, shareDone(run.step)) };
}

const KEPT = "What the run did is kept.";
const KEPT_TRY_AGAIN = "What it did is kept. Try again, and call support if it keeps happening.";
/** No later import adds them: each adds its own file's only. */
const CASH_LEFT = "Its cash withdrawals may not be on the Cash tab.";

/**
 * What is left of an import that ended between its steps: keeping the file, then for each year with new rows, adding them
 * and marking them (src/app/server/import-run.ts). Rows that are in aren't added again, so only marking them does the
 * rest; a later year's still have to be imported.
 */
function importRest(step: RunView["step"]): string {
  const marking = "Start Mark rows that need no receipt";
  if (step === null) return `${marking} to do the rest.`;
  // The step for cash withdrawals comes after all of those, when there is one: only then are the steps even in number.
  const hasCashStep = step.of % 2 === 0;
  const own = hasCashStep ? step.of - 1 : step.of;
  if (hasCashStep && step.n >= own) return CASH_LEFT;
  if (step.n >= own - 1) return `${marking} to do the rest.${hasCashStep ? ` ${CASH_LEFT}` : ""}`;
  return step.n % 2 === 0
    ? `${marking}, then import the file again to do the rest.`
    : "Import the file again to do the rest.";
}

function result(run: RunView, counts: Record<string, number>): string {
  const message = run.message === null ? "" : sentence(run.message);
  const place = placeOf(run);
  const left = place === "import" && (counts.imported ?? 0) > 0 ? importRest(run.step) : "";
  // An undo has Finish the Undo beside its result, when the log says that something is left.
  const rest = place === "undo" || place === "import" ? left : "Start it again to do the rest.";
  const parts = ((): string[] => {
    switch (run.outcome) {
      case "finished":
        return message === "" ? ["Finished.", countsText(counts, place)] : [message];
      case "stopped":
        return [message, countsText(counts, place), rest];
      case "failed":
        // The stuck panel under it says what is kept and what to do. Without one, the result does. An import's own
        // message always says what to do.
        return [message, countsText(counts, place), run.problemId === null && place !== "import" ? KEPT_TRY_AGAIN : ""];
      case "lost-lock":
      case null:
        return [message, countsText(counts, place), left];
    }
  })();
  return parts.filter((p) => p !== "").join(" ");
}

/** The counts of Bring In Receipts that its result says. Its lines say all the others. */
const BRING_IN_SAYS = ["emailed", "read", "labelled"];

/** What a run did, from its counts: "12 rows marked.", or "2 changes undone. 1 change kept." */
function countsText(counts: Record<string, number>, place: RunPlace): string {
  return (
    Object.entries(counts)
      // An import's lines name its file and each month.
      .filter(([name]) => place !== "import" || (name !== "kept" && name !== "months"))
      .filter(([name]) => place !== "receipts" || BRING_IN_SAYS.includes(name))
      .map(([name, n]) => countText(name, n))
      .filter((text) => text !== "")
      .join(" ")
  );
}

function countText(name: string, n: number): string {
  const changes = `${n} ${n === 1 ? "change" : "changes"}`;
  switch (name) {
    case "marked":
      return `${n} ${n === 1 ? "row" : "rows"} marked.`;
    case "imported":
      return `${n} ${n === 1 ? "row" : "rows"} added.`;
    case "recorded":
      return `${n} ${n === 1 ? "row" : "rows"} added to the import record.`;
    case "importAgain":
      return `${n} ${n === 1 ? "row" : "rows"} never reached the finance sheet: import the file again.`;
    case "cashLines":
      return n === 0 ? "" : `${n} ${n === 1 ? "line" : "lines"} added to the Cash tab.`;
    case "emailed":
      return `${n} ${n === 1 ? "receipt" : "receipts"} brought in from email.`;
    case "read":
      return `${n} ${n === 1 ? "receipt" : "receipts"} read.`;
    case "labelled":
      return `${n} ${n === 1 ? "email" : "emails"} labelled.`;
    case "undone":
      return `${changes} undone.`;
    // An undo counts these also when there are none.
    case "kept":
      return n === 0 ? "" : `${changes} kept.`;
    case "inPart":
      return n === 0 ? "" : `${changes} undone only in part.`;
    default:
      return `${name}: ${n}.`;
  }
}

function sentence(text: string): string {
  const trimmed = text.trim();
  return trimmed === "" || /[.!?]$/.test(trimmed) ? trimmed : `${trimmed}.`;
}

/** Reads GET /api/runs/:id/events as it arrives: whole events out, a part-sent one kept for the next chunk. */
export class SseParser {
  private buffer = "";

  push(chunk: string): RunEvent[] {
    this.buffer += chunk;
    const blocks = this.buffer.split("\n\n");
    this.buffer = blocks.pop() ?? "";
    const events: RunEvent[] = [];
    for (const block of blocks) {
      const data = block
        .split("\n")
        .filter((line) => line.startsWith("data: "))
        .map((line) => line.slice("data: ".length));
      if (data.length > 0) events.push(JSON.parse(data.join("\n")) as RunEvent);
    }
    return events;
  }
}
