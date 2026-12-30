// The Runs screen, as a pure view model: a reducer the screen feeds with what the server says and what the admin
// clicks, and `runsView`, which says what to draw and what to ask for. The words of each run and change are the
// server's (history.ts); the screen's own are here. No DOM types here, so the tests run it on Node.
//
// Every answer carries the number of the list read it belongs to. An answer to an earlier read is passed over, so a
// slow one never puts an old list, or a page that no longer follows on, under a new one.
//
// Undo's own steps are undo-view.ts's. Here is what offers it: which change and which run has a button, whether it can be
// used now, and where the open undo stands.

import type { LogChangeView, LogEntryView, LogLastRunView, LogLineView, LogRunView, LogTag, LogView } from "../api";
import { CHECKING, type PanelView } from "./run-panel";
import {
  FINISH,
  finishing,
  initialUndo,
  isSending,
  startedUnheard,
  UNDO_LAST_RUN,
  type UndoAction,
  undoAsks,
  type UndoFocus,
  undoKey,
  type UndoOf,
  type UndoPanel,
  undoPanel,
  undoReducer,
  undoSends,
  type UndoState,
  undoStatus,
} from "./undo-view";

/** The words the screen always shows. */
export const RUNS_WORDS = {
  title: "Runs",
  lede: "Every change a run makes is in the log first. This page shows each run and what it changed, newest first.",
  lastRun: "Last Run",
  history: "Run History",
  historyHint: "Select a line to see what it changed.",
  openLog: "Open the Full Log",
  entryColumns: { what: "Run or Change", when: "When", result: "How It Ended" },
  changeColumns: { time: "Time", what: "Change", why: "Why", undo: "Undo" },
  undoRun: "Undo of the Last Run",
} as const;

const READING = "Reading the log...";
const NO_RUNS = "No runs yet. Each run is listed here with what it changed, once it starts.";
const NOTHING_CHANGED = "Nothing was changed.";
const NO_CHANGES_YET = "No changes yet.";
const TRY_AGAIN = "Try Again";
const NOTHING_TO_UNDO = "There's nothing to undo.";
const NO_RUN_TO_UNDO = "There's no run to undo.";
const UNDO_UNAVAILABLE = "Undo is unavailable.";

type Ready = Extract<LogView, { state: "ready" }>;

/** What the server said when it couldn't read the log, and the problem it kept for that; null when it kept none. */
interface Failure {
  message: string;
  problemId: string | null;
}

/**
 * One entry's changes: asked for, here, or not to be had. `again`: these came with an older list, and stay on screen,
 * with an undo's result among them, until they are read again.
 */
type Changes =
  | { state: "loading" }
  | { state: "shown"; lines: LogLineView[]; again?: "wanted" | "asked" }
  | ({ state: "failed" } & Failure);

export interface RunsState {
  /** The newest read of the list, by number. */
  read: number;
  /** That read isn't answered yet. */
  reading: boolean;
  list:
    | { state: "none" }
    | ({ state: "failed" } & Failure)
    | { state: "unavailable"; message: string }
    | ({ state: "ready" } & Pick<Ready, "entries" | "more" | "last" | "logUrl">);
  /** Show Earlier Runs: waiting for its answer, or what the server said when it couldn't. */
  earlier: { loading: boolean; problem: Failure | null };
  /** The entries opened in Run History, by ID. */
  open: readonly string[];
  /** Each entry's changes, by ID, since the newest list. */
  changes: Readonly<Record<string, Changes>>;
  /** The opened groups, by key. */
  groups: readonly string[];
  undo: UndoState;
}

const NO_EARLIER = { loading: false, problem: null };

export const initialRuns: RunsState = {
  read: 0,
  reading: true,
  list: { state: "none" },
  earlier: NO_EARLIER,
  open: [],
  changes: {},
  groups: [],
  undo: initialUndo,
};

/** Each failed one has the problem the server kept, when it kept one. */
export type RunsAction =
  /** GET /api/log was asked: the page opened, a run ended, or Try Again. */
  | { type: "read-sent"; read: number }
  | { type: "read-shown"; read: number; view: LogView }
  | { type: "read-failed"; read: number; message: string; problemId?: string }
  /** GET /api/log?before= was asked. */
  | { type: "earlier-sent" }
  | { type: "earlier-shown"; read: number; view: LogView }
  | { type: "earlier-failed"; read: number; message: string; problemId?: string }
  /** A line of Run History was clicked: it opens, or closes. */
  | { type: "entry-pressed"; id: string }
  /** GET /api/log/runs/:id was asked. */
  | { type: "changes-sent"; id: string }
  | { type: "changes-shown"; read: number; run: LogRunView }
  | { type: "changes-failed"; read: number; id: string; message: string; problemId?: string }
  /** Try Again on one entry's changes. */
  | { type: "changes-again"; id: string }
  /** Show or Hide on a group, in the table of `place`. */
  | { type: "group-pressed"; key: string; place: string }
  | { type: "undo"; action: UndoAction };

export function runsReducer(state: RunsState, action: RunsAction): RunsState {
  if (action.type !== "read-sent" && "read" in action && action.read !== state.read) return state;
  const { list } = state;
  switch (action.type) {
    case "undo":
      return { ...state, undo: undoReducer(state.undo, action.action) };
    case "read-sent":
      return {
        ...state,
        read: action.read,
        reading: true,
        // A list stays on screen, under "Reading the log...", until the new one comes. A failure gives way at once.
        list: list.state === "ready" ? list : { state: "none" },
        earlier: NO_EARLIER,
      };
    case "read-shown": {
      const { view } = action;
      if (view.state === "unavailable")
        return { ...state, reading: false, list: { state: "unavailable", message: view.message } };
      const { entries, more, last, logUrl } = view;
      return {
        ...state,
        reading: false,
        list: { state: "ready", entries, more, last, logUrl },
        // A run may have gone on since its changes were read, so an opened entry's are asked for again.
        changes: {
          ...toReadAgain(state),
          ...(last === null ? {} : { [last.entry.id]: { state: "shown", lines: last.lines } }),
        },
      };
    }
    case "read-failed":
      return { ...state, reading: false, list: { state: "failed", ...failureOf(action) } };
    case "earlier-sent":
      return { ...state, earlier: { loading: true, problem: null } };
    case "earlier-shown": {
      const { view } = action;
      if (list.state !== "ready" || view.state !== "ready") return { ...state, earlier: NO_EARLIER };
      return {
        ...state,
        list: { ...list, entries: [...list.entries, ...view.entries], more: view.more },
        earlier: NO_EARLIER,
      };
    }
    case "earlier-failed":
      return { ...state, earlier: { loading: false, problem: failureOf(action) } };
    case "entry-pressed":
      return {
        ...state,
        open: toggled(state.open, action.id),
        // Only a closed line hides an undo, and one that opens has none in it.
        undo: undoReducer(state.undo, { type: "undo-hidden", place: action.id, group: null }),
      };
    case "changes-sent": {
      const before = state.changes[action.id];
      return withChanges(
        state,
        action.id,
        before?.state === "shown" ? { ...before, again: "asked" } : { state: "loading" },
      );
    }
    case "changes-shown":
      return withChanges(state, action.run.entry.id, { state: "shown", lines: action.run.lines });
    case "changes-failed":
      return withChanges(state, action.id, { state: "failed", ...failureOf(action) });
    case "changes-again":
      return {
        ...state,
        changes: Object.fromEntries(Object.entries(state.changes).filter(([id]) => id !== action.id)),
      };
    case "group-pressed":
      return {
        ...state,
        groups: toggled(state.groups, action.key),
        undo: undoReducer(state.undo, { type: "undo-hidden", place: action.place, group: action.key }),
      };
  }
}

/** The opened entries' changes that are here. */
function toReadAgain({ open, changes }: RunsState): Record<string, Changes> {
  return Object.fromEntries(
    Object.entries(changes).flatMap(([id, c]): [string, Changes][] =>
      open.includes(id) && c.state === "shown" ? [[id, { ...c, again: "wanted" }]] : [],
    ),
  );
}

function failureOf({ message, problemId = null }: { message: string; problemId?: string | null }): Failure {
  return { message, problemId };
}

function withChanges(state: RunsState, id: string, changes: Changes): RunsState {
  return { ...state, changes: { ...state.changes, [id]: changes } };
}

function toggled(items: readonly string[], item: string): string[] {
  return items.includes(item) ? items.filter((i) => i !== item) : [...items, item];
}

/** A row of a changes table: a change, or the count of a group with its Show or Hide. An open group's changes follow. */
export type ChangeRow =
  | {
      kind: "change";
      time: string;
      what: string;
      why: string;
      undone: { tag: string; when: string } | null;
      /** Null when it can't be undone, or its undo is open. */
      undo: UndoButton | null;
      /** Why it can't be, unless the line says that it is undone, or the page says it once for all of them. */
      noUndo: string | null;
      /** Its undo, open under it. */
      panel: UndoPanel | null;
    }
  | { kind: "more"; key: string; place: string; words: string; label: string; open: boolean };

/** What offers an undo. */
export interface UndoButton {
  label: string;
  /** Its whole name, for a screen reader: a table has many that say Undo. */
  name: string;
  of: UndoOf;
  /** An undo before it broke off, and this one does the rest. */
  finish: boolean;
  disabled: boolean;
  /** The ID of the text on the page that says why it is unavailable. */
  describedBy: string | null;
  /** The focus comes back to it when its undo is cancelled. */
  returns: boolean;
}

/** The text that says why undo is unavailable: the page's own, or the shell's banner. */
export const UNDO_REASON_ID = "undo-reason";
export const BANNER_ID = "run-banner";
export const NO_UNDO_ID = "last-run-no-undo";

/** Where the focus goes when the button it came from is gone or unavailable, besides a line of Run History. */
export const HOME_LAST = "last run";
export const HOME_TITLE = "title";

/** What the server said went wrong, and the button that asks again, when that can help. */
export interface Problem {
  message: string;
  tryAgain: string | null;
  /** The problem the stuck panel shows under it. Null when the server kept none, or the panel shows under another. */
  problemId: string | null;
  /** The stuck panel stands beside that button, so Report a Problem isn't the first thing to do. */
  retry: boolean;
}

export interface EntryLine {
  id: string;
  what: string;
  when: string;
  who: string;
  /** How a run ended; null for a single change. */
  result: { text: string; muted: boolean } | null;
  tags: LogTag[];
}

export interface HistoryRow extends EntryLine {
  open: boolean;
  /** What the opened line shows; null while it's closed. */
  details: {
    who: string;
    loading: string | null;
    problem: Problem | null;
    nothing: string | null;
    /** Why none of its changes can be undone, said once. */
    noUndo: string | null;
    rows: ChangeRow[];
  } | null;
}

export interface RunsView {
  loading: string | null;
  problem: Problem | null;
  empty: string | null;
  /**
   * The last run that changed something, open. `later` says how many that ended after it changed nothing, or is null
   * when none did. Null when no run has changed anything yet.
   */
  last:
    | (EntryLine & {
        later: string | null;
        /** Undo Last Run; null while it is open, or while the top of the page offers to finish one. */
        undo: UndoButton | null;
        /** Why Undo Last Run is unavailable for this run. */
        noUndo: string | null;
        panel: UndoPanel | null;
        rows: ChangeRow[];
      })
    | null;
  history: HistoryRow[];
  /** Why nothing can be undone now, unless the shell's banner says it. */
  undoReason: string | null;
  /** In place of Last Run when no run has changed anything. */
  nothingToUndo: string | null;
  /**
   * At the top of the page: Undo Last Run while it goes and how it ended, as the run panel shows a run, or that one
   * stopped. Null when there is none.
   */
  undoRun: { stopped: string | null; finish: UndoButton | null; panel: UndoPanel | null } | null;
  /** The open undo when what it is about isn't on the page any more: its result mustn't go with it. */
  loosePanel: UndoPanel | null;
  /** What an undo is doing, for a screen reader. */
  undoStatus: string | null;
  /** The preview to ask for, and what the confirm on screen sends. */
  asks: ReturnType<typeof undoAsks>;
  sends: ReturnType<typeof undoSends>;
  /** Undo Last Run turned out to be going though its confirm failed: the screen says so to the reducer. */
  undoRunSeen: boolean;
  /**
   * The last move of the focus. `home`, when it goes there: the line of Run History by its ID, the heading of Last Run
   * (HOME_LAST) or the page's title (HOME_TITLE).
   */
  focus: { n: number; at: UndoFocus; home: string | null } | null;
  /**
   * Null when there are no more. `before` is the entry they come after. After a failure its button is Try Again, and
   * `problemId` and `retry` are a Problem's. `beside`: the problem of the panel in an opened entry's line, which this one
   * shows beside only for another reason.
   */
  earlier: {
    label: string;
    disabled: boolean;
    problem: string | null;
    problemId: string | null;
    retry: boolean;
    beside: string | null;
    before: string;
  } | null;
  /** This year's log in Google Sheets, or last year's while this year has none; null when neither has one. */
  logUrl: string | null;
  /** The entries whose changes the screen has to ask for. */
  wanted: string[];
}

const NOTHING: RunsView = {
  loading: null,
  problem: null,
  empty: null,
  last: null,
  history: [],
  undoReason: null,
  nothingToUndo: null,
  undoRun: null,
  loosePanel: null,
  undoStatus: null,
  asks: null,
  sends: null,
  undoRunSeen: false,
  focus: null,
  earlier: null,
  logUrl: null,
  wanted: [],
};

/** What the page needs of the runs the shell follows: whether anything can start, and how Undo Last Run is doing. */
export type UndoRun = Pick<PanelView, "start" | "banner" | "progress" | "result" | "notice" | "runId">;

const NO_RUN: UndoRun = {
  start: { label: "Start", disabled: false, reason: null },
  banner: null,
  progress: null,
  result: null,
  notice: null,
  runId: null,
};

export function runsView(state: RunsState, run: UndoRun = NO_RUN): RunsView {
  const { list, undo } = state;
  const panel = undoPanel(undo, run.start.disabled);
  const last = list.state === "ready" ? list.last : null;
  const spots = new UndoSpots(state, run, panel);
  const listed = listView(state, spots);
  const undoRun = undoRunView(state, last, run, spots);
  return {
    ...listed,
    undoRun,
    loosePanel: spots.left(),
    undoStatus: undoStatus(undo),
    asks: undoAsks(undo),
    sends: run.start.disabled ? null : undoSends(undo),
    undoRunSeen: startedUnheard(undo, run.runId),
    focus: focusOf(undo.focus, { ...listed, undoRun }),
  };
}

/**
 * The focus comes back to the button an undo was opened with. When that one is gone, or unavailable, it can't take the
 * focus, which would fall out of the page: then it goes to what the undo stood under.
 */
function focusOf(
  focus: UndoState["focus"],
  { last, history, undoRun }: Pick<RunsView, "last" | "history" | "undoRun">,
): RunsView["focus"] {
  if (focus === null) return null;
  const { n, at, of } = focus;
  if (at !== "opener" && at !== "home") return { n, at, home: null };
  const rows = [...(last?.rows ?? []), ...history.flatMap((h) => h.details?.rows ?? [])];
  const buttons = [last?.undo, undoRun?.finish, ...rows.map((r) => (r.kind === "change" ? r.undo : null))];
  if (at === "opener" && buttons.some((b) => b?.returns && !b.disabled)) return { n, at, home: null };
  if (of.of === "last run" && undoRun !== null) return { n, at: "run", home: null };
  const underLast = last !== null && (of.of === "last run" || of.place === placeOfLast(last.id));
  const line = of.of === "change" ? history.find((h) => h.id === of.place) : undefined;
  return { n, at: "home", home: underLast ? HOME_LAST : (line?.id ?? HOME_TITLE) };
}

/** Last Run's own table, apart from the same run's in Run History. */
function placeOfLast(id: string): string {
  return `last ${id}`;
}

function listView(state: RunsState, spots: UndoSpots): RunsView {
  const { list, open, changes } = state;
  switch (list.state) {
    case "none":
      return { ...NOTHING, loading: READING };
    case "failed":
      return { ...NOTHING, problem: problemOf(list, list.problemId) };
    case "unavailable":
      return { ...NOTHING, problem: { message: list.message, tryAgain: null, problemId: null, retry: false } };
    case "ready": {
      const { entries, last, more, logUrl } = list;
      const oldest = entries.at(-1);
      const at = panelAt(entries, state);
      return {
        ...NOTHING,
        loading: state.reading ? READING : null,
        empty: oldest === undefined ? NO_RUNS : null,
        last: last && lastView(last, spots),
        history: entries.map((e) => historyRow(e, state, at?.id === e.id, spots)),
        undoReason: oldest === undefined ? null : spots.reason,
        nothingToUndo: last === null && oldest !== undefined ? noRunWords(entries, more) : null,
        earlier: more && oldest !== undefined ? earlierButton(state, oldest.id, at?.problemId ?? null) : null,
        logUrl,
        wanted: entries.filter((e) => open.includes(e.id) && toAsk(changes[e.id])).map((e) => e.id),
      };
    }
  }
}

/** With no run to undo, a change below, or on an earlier page, may still have its own undo: then only the run is spoken of. */
function noRunWords(entries: readonly LogEntryView[], more: boolean): string {
  const none = entries.every(({ tags }) => tags.includes("Undo") || tags.includes("Changed Nothing"));
  return none && !more ? NOTHING_TO_UNDO : NO_RUN_TO_UNDO;
}

function toAsk(changes: Changes | undefined): boolean {
  return changes === undefined || (changes.state === "shown" && changes.again === "wanted");
}

/** Offers the undos, and puts the open one in the one place it stands. */
class UndoSpots {
  /** Why undo is unavailable, in the page's words. Null when it isn't, or the banner says it, or nobody knows yet. */
  readonly reason: string | null;
  private readonly describedBy: string | null;
  private readonly disabled: boolean;
  private placed = false;

  constructor(
    private readonly state: RunsState,
    run: UndoRun,
    private readonly panel: UndoPanel | null,
  ) {
    const { disabled, reason } = run.start;
    const said = !disabled || reason === null || reason === run.banner || reason === CHECKING;
    this.reason = said ? null : `${UNDO_UNAVAILABLE} ${reason}`;
    this.describedBy = this.reason !== null ? UNDO_REASON_ID : disabled && run.banner !== null ? BANNER_ID : null;
    this.disabled = disabled || isSending(state.undo);
  }

  /** The button for an undo, unless that undo is open. One that is done leaves the button to what the log says now. */
  button(of: UndoOf, label: string, name: string, finish: boolean): UndoButton | null {
    const { undo } = this.state;
    const key = undoKey(of);
    if (this.panel?.key === key && this.panel.result === null) return null;
    const { disabled, describedBy } = this;
    const returns = undo.focus?.at === "opener" && undoKey(undo.focus.of) === key;
    return { label, name, of, finish, disabled, describedBy, returns };
  }

  /** Whether a counted group is open. */
  isOpen(group: string): boolean {
    return this.state.groups.includes(group);
  }

  /** The open undo, when it is this one. `unfinished`: the log says that an undo of it began and didn't finish. */
  place(of: UndoOf, unfinished: boolean): UndoPanel | null {
    if (this.panel?.key !== undoKey(of)) return null;
    this.placed = true;
    return unfinished ? finishing(this.panel) : this.panel;
  }

  /** The open undo, when nothing on the page had a place for it. */
  left(): UndoPanel | null {
    return this.placed ? null : this.panel;
  }
}

const LAST_RUN: UndoOf = { of: "last run" };

function lastView(last: LogLastRunView, spots: UndoSpots): NonNullable<RunsView["last"]> {
  const { entry, nothingAfter, noUndo, undoStopped, lines } = last;
  const label = `${UNDO_LAST_RUN}...`;
  const button = undoStopped === null ? spots.button(LAST_RUN, label, label, false) : null;
  return {
    ...lineOf(entry),
    // Its heading says it.
    tags: tagsOf(entry).filter((t) => t !== "Last Run"),
    later: laterWords(nothingAfter),
    undo: button && noUndo !== null ? { ...button, disabled: true, describedBy: NO_UNDO_ID } : button,
    noUndo,
    panel: undoStopped === null ? spots.place(LAST_RUN, false) : null,
    rows: rowsOf(lines, placeOfLast(entry.id), spots, noUndo),
  };
}

function undoRunView(
  state: RunsState,
  last: LogLastRunView | null,
  { progress, result, notice }: UndoRun,
  spots: UndoSpots,
): RunsView["undoRun"] {
  // While one goes, what the log said of the one before it is out of date.
  const stopped = progress === null ? (last?.undoStopped ?? null) : null;
  if (stopped === null && progress === null && result === null && notice === null) return null;
  const button = stopped === null ? null : spots.button(LAST_RUN, FINISH, FINISH, true);
  return {
    // How it ended says it too.
    stopped: result === null ? stopped : null,
    // Right after a run the list is still the one from before it.
    finish: button && { ...button, disabled: button.disabled || state.reading },
    panel: stopped === null ? null : spots.place(LAST_RUN, true),
  };
}

/**
 * The opened entries' one stuck panel: in the line of the first whose changes couldn't be read. They all read one log, so
 * the others say it in their one line. Null for none.
 */
function panelAt(
  entries: readonly LogEntryView[],
  { open, changes }: RunsState,
): { id: string; problemId: string } | null {
  for (const { id } of entries) {
    const read = changes[id];
    if (open.includes(id) && read?.state === "failed" && read.problemId !== null)
      return { id, problemId: read.problemId };
  }
  return null;
}

/** A failure that can be tried again, with the stuck panel's problem when the panel is here. */
function problemOf({ message }: Failure, problemId: string | null): Problem {
  return { message, tryAgain: TRY_AGAIN, problemId, retry: true };
}

/** Without it, the Last Run card would read as the newest run when it's the newest that changed something. */
function laterWords(n: number): string | null {
  return n === 0 ? null : `${n.toLocaleString("en-US")} later ${n === 1 ? "run" : "runs"} changed nothing.`;
}

function lineOf(entry: LogEntryView): EntryLine {
  const { id, what, when, who, ended } = entry;
  const result = changedNothing(entry)
    ? { text: "Changed nothing", muted: true }
    : ended === null
      ? null
      : { text: ended, muted: false };
  return { id, what, when, who, result, tags: tagsOf(entry) };
}

/** Changed Nothing isn't a tag on the screen: the line says it, muted, where it says how the run ended. */
function tagsOf(entry: LogEntryView): LogTag[] {
  return entry.tags.filter((t) => t !== "Changed Nothing");
}

function changedNothing(entry: LogEntryView): boolean {
  return entry.tags.includes("Changed Nothing");
}

/** `panel`: the opened entries' stuck panel is here. */
function historyRow(entry: LogEntryView, state: RunsState, panel: boolean, spots: UndoSpots): HistoryRow {
  const line = lineOf(entry);
  if (!state.open.includes(entry.id)) return { ...line, open: false, details: null };
  // Not asked for yet is asked for at once.
  const changes: Changes = state.changes[entry.id] ?? { state: "loading" };
  const lines = changes.state === "shown" ? changes.lines : [];
  // Old changes stay while they are read again. When there were none, there is nothing to show meanwhile.
  const loading = changes.state === "loading" || (changes.state === "shown" && changes.again && lines.length === 0);
  const noUndo = sharedNoUndo(lines);
  return {
    ...line,
    open: true,
    details: {
      who: entry.who,
      loading: loading ? READING : null,
      problem: changes.state === "failed" ? problemOf(changes, panel ? changes.problemId : null) : null,
      nothing: changes.state === "shown" && !loading && lines.length === 0 ? nothingWords(entry) : null,
      noUndo,
      rows: rowsOf(lines, entry.id, spots, noUndo),
    },
  };
}

/** The one reason all these changes have for not being undone, as an undo's own and an import's do; null otherwise. */
function sharedNoUndo(lines: readonly LogLineView[]): string | null {
  const reasons = new Set(
    lines.flatMap((line) => (line.kind === "change" ? [line.noUndo] : line.changes.map((c) => c.noUndo))),
  );
  const [reason = null] = reasons;
  return reasons.size === 1 ? reason : null;
}

/** An opened entry with no changes. Null for a run whose start isn't in the logs read: what it did isn't known. */
function nothingWords(entry: LogEntryView): string | null {
  if (changedNothing(entry)) return NOTHING_CHANGED;
  return entry.tags.includes("Going Now") ? NO_CHANGES_YET : null;
}

/**
 * `place` keeps a group, and an open undo, in the last run apart from the same one in Run History. `said`: the reason the
 * page gives once, above these changes, for why they can't be undone.
 */
function rowsOf(lines: readonly LogLineView[], place: string, spots: UndoSpots, said: string | null): ChangeRow[] {
  return lines.flatMap((line, i): ChangeRow[] => {
    if (line.kind === "change") return [changeRow(line, place, null, spots, said)];
    const key = `${place} ${i}`;
    const open = spots.isOpen(key);
    const label = open ? "Hide" : `Show ${line.changes.length.toLocaleString("en-US")}`;
    return [
      { kind: "more", key, place, words: line.words, label, open },
      ...(open ? line.changes.map((c) => changeRow(c, place, key, spots, said)) : []),
    ];
  });
}

/** Only the preview knows whether a change can be undone now. A change has no button when the log alone says it can't. */
function changeRow(
  { id, time, what, why, undone, undoUnfinished, noUndo }: LogChangeView,
  place: string,
  group: string | null,
  spots: UndoSpots,
  said: string | null,
): ChangeRow {
  const unfinished = undoUnfinished === true;
  const tag = unfinished ? "Undo Unfinished" : "Undone";
  const of: UndoOf = { of: "change", id, place, group };
  const label = unfinished ? FINISH : "Undo";
  const offered = noUndo === null && (undone === null || unfinished);
  return {
    kind: "change",
    time,
    what,
    why,
    undone: undone === null ? null : { tag, when: undone },
    undo: offered ? spots.button(of, label, `${label}: ${what}`, unfinished) : null,
    noUndo: noUndo === said ? null : noUndo,
    panel: spots.place(of, offered && unfinished),
  };
}

/** `beside`: the problem of the opened entries' panel. */
function earlierButton({ earlier, reading }: RunsState, before: string, beside: string | null): RunsView["earlier"] {
  const { loading, problem } = earlier;
  const label = loading ? "Loading..." : problem === null ? "Show Earlier Runs" : TRY_AGAIN;
  return {
    label,
    disabled: loading || reading,
    problem: problem?.message ?? null,
    problemId: problem?.problemId ?? null,
    retry: problem !== null,
    beside,
    before,
  };
}
