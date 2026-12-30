// The Runs screen's side of the log: reads GET /api/log when the screen opens, when a run ends, the app's own or one
// elsewhere (`readCount`), and on Try Again, the 20 before with Show Earlier Runs, and an entry's changes when it opens.
// It has no timer. What to draw and what to ask for come from runs-view.ts.
//
// It also asks for an undo's preview when one is opened, and sends the undo when the admin confirms it: the one thing
// here that changes anything. The log is read again after every answer to a confirm, since a refused undo may have put a
// part back. Once Undo Last Run has started, the shell follows it as any run, and says when it ends.
//
// The shell keeps the state too (`useKeptRuns`): an undo that was sent is answered whether or not the page is open by
// then, and the admin who comes back finds it going, or its result.

import { type Dispatch, type RefObject, useCallback, useEffect, useMemo, useReducer, useRef } from "react";
import type { LogRunView, LogView, Refused, UndoBody, UndoDone, UndoPreview, UndoRefused } from "../api";
import { APP_NOT_RUNNING, postJson, refusal } from "./http";
import {
  initialRuns,
  type RunsAction,
  runsReducer,
  type RunsState,
  runsView,
  type RunsView,
  type UndoButton,
} from "./runs-view";
import { type UndoAction, type UndoPanel, type UndoState, undoTakesLong } from "./undo-view";
import type { Runs } from "./useRuns";
import { useTakesLong } from "./useTakesLong";

/** What undo needs of the runs the shell follows. */
export type RunsForUndo = Pick<Runs, "undo" | "followUndo" | "stop" | "refresh">;

/** The Runs screen's state, for as long as the app's window is open. */
export interface KeptRuns {
  state: RunsState;
  dispatch: Dispatch<RunsAction>;
  /** The newest read of the list, by number: every request says which one it belongs to. */
  newest: RefObject<number>;
}

export function useKeptRuns(): KeptRuns {
  const [state, dispatch] = useReducer(runsReducer, initialRuns);
  const newest = useRef(0);
  useUndoTakesLong(state.undo, dispatch);
  return useMemo(() => ({ state, dispatch, newest }), [state]);
}

export interface UndoClicks {
  /** Undo Last Run..., Undo or Finish the Undo: opens its preview. */
  open: (button: UndoButton) => void;
  /** Try Again, or Finish the Undo in its place. */
  again: (panel: UndoPanel) => void;
  /** Cancel, or Close. */
  cancel: (panel: UndoPanel) => void;
  confirm: () => void;
}

export interface RunHistory {
  view: RunsView;
  undo: UndoClicks;
  /** Try Again, when the list couldn't be read. */
  readAgain: () => void;
  /** Show Earlier Runs, or its Try Again: the entries after `before`. */
  readEarlier: (before: string) => void;
  /** A line of Run History: opens it, or closes it. */
  press: (id: string) => void;
  /** Try Again on one entry's changes. */
  readChangesAgain: (id: string) => void;
  /** A group's Show or Hide. */
  pressGroup: (group: { key: string; place: string }) => void;
}

export function useRunHistory(readCount: number, runs: RunsForUndo, kept: KeptRuns): RunHistory {
  const { state, dispatch, newest } = kept;
  const view = runsView(state, runs.undo);

  const read = useCallback(() => {
    const n = ++newest.current;
    dispatch({ type: "read-sent", read: n });
    void ask<LogView>(
      "/api/log",
      (log) => dispatch({ type: "read-shown", read: n, view: log }),
      (refused) => dispatch({ type: "read-failed", read: n, ...refused }),
    );
  }, [dispatch, newest]);

  useEffect(() => read(), [read, readCount]);

  const readEarlier = useCallback(
    (before: string) => {
      const n = newest.current;
      dispatch({ type: "earlier-sent" });
      void ask<LogView>(
        `/api/log?before=${encodeURIComponent(before)}`,
        (log) => dispatch({ type: "earlier-shown", read: n, view: log }),
        (refused, status) => {
          // The logs no longer hold the entry it asks from, as when the year has turned: asking again would fail the same
          // way, so the list starts again from the newest.
          if (status === 404 && n === newest.current) read();
          else dispatch({ type: "earlier-failed", read: n, ...refused });
        },
      );
    },
    [read, dispatch, newest],
  );

  const { wanted } = view;
  useEffect(() => {
    for (const id of wanted) {
      const n = newest.current;
      dispatch({ type: "changes-sent", id });
      void ask<LogRunView>(
        `/api/log/runs/${encodeURIComponent(id)}`,
        (run) => dispatch({ type: "changes-shown", read: n, run }),
        (refused) => dispatch({ type: "changes-failed", read: n, id, ...refused }),
      );
    }
  }, [wanted, dispatch, newest]);

  const press = useCallback((id: string) => dispatch({ type: "entry-pressed", id }), [dispatch]);
  const readChangesAgain = useCallback((id: string) => dispatch({ type: "changes-again", id }), [dispatch]);
  const pressGroup = useCallback(
    ({ key, place }: { key: string; place: string }) => dispatch({ type: "group-pressed", key, place }),
    [dispatch],
  );

  const undo = useUndo(view, runs, read, dispatch);
  return { view, undo, readAgain: read, readEarlier, press, readChangesAgain, pressGroup };
}

/** An undo's words change once it has been on its way for long. For the shell, as what keeps the undo's state is. */
export function useUndoTakesLong(undo: UndoState, dispatch: Dispatch<{ type: "undo"; action: UndoAction }>): void {
  const tell = useCallback((n: number) => dispatch({ type: "undo", action: { type: "undo-long", n } }), [dispatch]);
  useTakesLong(undoTakesLong(undo), tell);
}

/** An open undo's requests, on this screen and on Receipts. `readLog` reads again what an undo may have changed. */
export function useUndo(
  { asks, sends, undoRunSeen }: Pick<RunsView, "asks" | "sends" | "undoRunSeen">,
  { undo, followUndo, refresh }: RunsForUndo,
  readLog: () => void,
  dispatch: (action: { type: "undo"; action: UndoAction }) => void,
): UndoClicks {
  const tell = useCallback((action: UndoAction) => dispatch({ type: "undo", action }), [dispatch]);

  const n = asks?.n;
  const path = asks?.path;
  useEffect(() => {
    if (n === undefined || path === undefined) return;
    void ask<UndoPreview>(
      path,
      (preview) => tell({ type: "preview-shown", n, preview }),
      (refused, status) => tell({ type: "preview-failed", n, ...refused, gone: status === 404 }),
    );
  }, [n, path, tell]);

  useEffect(() => {
    if (undoRunSeen) tell({ type: "undo-run-seen" });
  }, [undoRunSeen, tell]);

  const confirm = () => {
    if (sends === null) return;
    tell({ type: "confirm-sent", n: sends.n, beside: undo.runId });
    void send(sends).then(({ action, runId }) => {
      if (runId !== null) followUndo(runId);
      tell(action);
      if (runId !== null) return;
      // A run that was in the way shows its banner now, and not at the next look at the lock.
      void refresh();
      readLog();
    });
  };

  return {
    open: ({ of, finish }) => tell({ type: "undo-opened", of, finish }),
    again: ({ problem }) => tell({ type: "undo-again", finish: problem?.finish === true }),
    cancel: ({ cancel }) => {
      tell({ type: "undo-cancelled" });
      if (cancel.readsLog) readLog();
    },
    confirm,
  };
}

/** Sends the confirm. `runId` is the run it started: null for one change's undo, and for one that was refused. */
async function send({
  n,
  path,
  digest,
}: NonNullable<RunsView["sends"]>): Promise<{ action: UndoAction; runId: string | null }> {
  try {
    const res = await postJson(path, { digest } satisfies UndoBody);
    if (res.status === 202) {
      const { runId } = (await res.json()) as { runId: string };
      return { action: { type: "undo-started", n }, runId };
    }
    if (res.ok) return { action: { type: "change-undone", n, done: (await res.json()) as UndoDone }, runId: null };
    const { error: message, preview, problemId } = (await refusal(res)) as Refused & UndoRefused;
    const gone = res.status === 404;
    return { action: { type: "confirm-refused", n, message, preview, problemId, gone }, runId: null };
  } catch {
    return { action: { type: "confirm-refused", n, message: APP_NOT_RUNNING }, runId: null };
  }
}

/** `failed` gets what the server said, with its problem if it kept one, and the status; null when it didn't answer. */
async function ask<T>(
  path: string,
  shown: (answer: T) => void,
  failed: (refused: { message: string; problemId?: string }, status: number | null) => void,
): Promise<void> {
  try {
    const res = await fetch(path);
    if (res.ok) return shown((await res.json()) as T);
    const { error: message, problemId } = await refusal(res);
    failed({ message, problemId }, res.status);
  } catch {
    failed({ message: APP_NOT_RUNNING }, null);
  }
}
