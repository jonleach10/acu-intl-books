// The screens' side of runs: reads the lock and this app's run on load and every 20 seconds, so it finds a run that another
// window or the page before a reload started, reads the run's events and sends Start and Stop. What to draw comes from
// run-panel.ts. A Start answered 428 (Amazon is signed out) goes to the Amazon dialog.

import { useCallback, useEffect, useReducer, useRef } from "react";
import type { AmazonRefusal, LockView, RunKind, RunView, StartRunBody } from "../api";
import { APP_NOT_RUNNING, failure, postJson, refusal } from "./http";
import {
  BAR_GOES_MS,
  FINISH_RUN,
  IMPORT_RUN,
  initialPanel,
  LOCK_EVERY_MS,
  LOCK_SOON_MS,
  panelReducer,
  panelView,
  SseParser,
  type PanelAction,
  type PanelView,
  UNDO_RUN,
} from "./run-panel";

export interface Runs {
  /** The run panel's: every kind of run but those of the three below. */
  view: PanelView;
  /** Bring In Receipts', for its own card on the Months page. */
  receipts: PanelView;
  /** Undo Last Run's, for the Runs screen. */
  undo: PanelView;
  /** A bank import's or Finish the Last Import's, for the Bank Import screen. */
  importing: PanelView;
  /** Whether a single click may change something now, or why not. */
  click: PanelView["start"];
  /** Undo Last Run, a bank import or Finish the Last Import was started by its own route: follows it as any run. */
  followUndo: (runId: string) => void;
  followImport: (runId: string) => void;
  followFinish: (runId: string) => void;
  /** `amazon: "skip"` is Run Without Amazon. */
  start: (kind: RunKind, opts?: { amazon?: "skip" }) => void;
  stop: () => void;
  /**
   * Reads this app's run and the lock again: a run started without a Start, such as Sign In Now's. Done once the lock is
   * read.
   */
  refresh: () => Promise<void>;
  /** Shows a refusal as the panel's notice, with its problem if it has one: Sign In Now's run that couldn't start. */
  notice: (message: string, problemId: string | null) => void;
}

export interface RunsOptions {
  /** A Start was answered 428: Amazon is signed out, and the Amazon dialog takes over. */
  onAmazonRefused: (kind: RunKind, refusal: AmazonRefusal) => void;
  /** Why Start waits besides the lock, such as an open Amazon window. */
  startBlocked: string | null;
  /** Why every other click waits besides the lock, an undo's too: a click on an item is on its way. */
  clicksBlocked: string | null;
  /** Receipts are still being saved: no run starts and nothing is undone till then. Other clicks go on. */
  receiptsSaving: string | null;
}

/** `onEnded` is called when a run ends, so a screen can read the sheet again. */
export function useRuns(onEnded: () => void, opts: RunsOptions): Runs {
  const [state, dispatch] = useReducer(panelReducer, initialPanel);
  const { onAmazonRefused, clicksBlocked, receiptsSaving } = opts;
  const startBlocked = opts.startBlocked ?? receiptsSaving;
  const view = panelView(state, { startBlocked });
  const receipts = panelView(state, { of: "receipts", startBlocked });
  const undo = panelView(state, { of: "undo", startBlocked: clicksBlocked ?? receiptsSaving });
  const importing = panelView(state, { of: "import", startBlocked: receiptsSaving });
  const { start: click } = panelView(state, { of: "undo", startBlocked: clicksBlocked });

  // The lock's reads by number, and the first one asked since the followed run ended: an answer asked for before then
  // can still say held, by a run that's over, so it's passed over.
  const lockReads = useRef(0);
  const lockReadsFrom = useRef(0);

  const readLock = useCallback(async () => {
    const n = ++lockReads.current;
    try {
      const res = await fetch("/api/lock");
      if (!res.ok) return;
      const lock = (await res.json()) as LockView;
      if (n >= lockReadsFrom.current) dispatch({ type: "lock", lock });
    } catch {
      // The next read tries again.
    }
  }, []);

  // The same for the current run: an answer asked for before a run was started here can still give the one before it.
  const runReads = useRef(0);
  const runReadsFrom = useRef(0);

  const readCurrent = useCallback(async () => {
    const n = ++runReads.current;
    try {
      const res = await fetch("/api/runs/current");
      if (!res.ok) return;
      const run = (await res.json()) as RunView | null;
      if (n >= runReadsFrom.current) dispatch({ type: "current", run });
    } catch {
      // The next read tries again.
    }
  }, []);

  const refresh = useCallback(() => {
    void readCurrent();
    return readLock();
  }, [readCurrent, readLock]);

  useEffect(() => void refresh(), [refresh]);
  const every = view.starting ? LOCK_SOON_MS : LOCK_EVERY_MS;
  useEffect(() => {
    const timer = setInterval(() => void refresh(), every);
    return () => clearInterval(timer);
  }, [refresh, every]);

  /** A run was started from this window. */
  const started = useCallback((id: string, kind?: string) => {
    runReadsFrom.current = runReads.current + 1;
    dispatch({ type: "started", runId: id, kind });
  }, []);

  const notice = useCallback(
    (message: string, problemId: string | null) =>
      dispatch({ type: "refused", message, problemId: problemId ?? undefined }),
    [],
  );

  const ended = useCallback(() => {
    lockReadsFrom.current = lockReads.current + 1;
    void readLock();
    onEnded();
  }, [readLock, onEnded]);

  const runId = view.streamRunId;
  useEffect(() => {
    if (runId === null) return;
    const abort = new AbortController();
    void readEvents(runId, abort.signal, dispatch, ended);
    return () => abort.abort();
  }, [runId, ended]);

  // Here and not on the card, so a bar that filled while the admin was on another page isn't shown again later.
  const { filled } = state;
  useEffect(() => {
    if (!filled) return;
    const timer = setTimeout(() => dispatch({ type: "bar-gone" }), BAR_GOES_MS);
    return () => clearTimeout(timer);
  }, [filled]);

  const start = useCallback(
    (kind: RunKind, startOpts: { amazon?: "skip" } = {}) => {
      dispatch({ type: "start-sent", kind });
      void (async () => {
        try {
          const body: StartRunBody = { kind, ...startOpts };
          const res = await postJson("/api/runs", body);
          if (res.status === 202) started(((await res.json()) as { runId: string }).runId, kind);
          else if (res.status === 428) {
            dispatch({ type: "amazon-refused" });
            onAmazonRefused(kind, (await res.json()) as AmazonRefusal);
          } else {
            const { error: message, problemId } = await refusal(res);
            dispatch({ type: "refused", message, byRun: res.status === 409, problemId });
          }
        } catch {
          dispatch({ type: "refused", message: APP_NOT_RUNNING });
        }
        await readLock();
      })();
    },
    [readLock, started, onAmazonRefused],
  );

  const follow = useCallback(
    (id: string, kind: string) => {
      started(id, kind);
      void readLock();
    },
    [readLock, started],
  );
  const followUndo = useCallback((id: string) => follow(id, UNDO_RUN), [follow]);
  const followImport = useCallback((id: string) => follow(id, IMPORT_RUN), [follow]);
  const followFinish = useCallback((id: string) => follow(id, FINISH_RUN), [follow]);

  const stop = useCallback(() => {
    if (runId === null) return;
    dispatch({ type: "stop-sent" });
    void (async () => {
      try {
        const res = await fetch(`/api/runs/${encodeURIComponent(runId)}/stop`, { method: "POST" });
        if (res.status === 404) dispatch({ type: "run-gone", message: await failure(res) });
        else if (!res.ok) dispatch({ type: "refused", message: await failure(res) });
      } catch {
        dispatch({ type: "refused", message: APP_NOT_RUNNING });
      }
    })();
  }, [runId]);

  const follows = { followUndo, followImport, followFinish };
  return { view, receipts, undo, importing, click, ...follows, start, stop, refresh, notice };
}

/** Reads a run's events until it ends or the screen goes. The stream sends the whole run again from the start. */
async function readEvents(
  runId: string,
  signal: AbortSignal,
  dispatch: (action: PanelAction) => void,
  ended: () => void,
): Promise<void> {
  try {
    const res = await fetch(`/api/runs/${encodeURIComponent(runId)}/events`, { signal });
    if (res.status === 404) {
      const { error: message, problemId } = await refusal(res);
      dispatch({ type: "run-gone", message, problemId });
      ended();
      return;
    }
    if (!res.ok || res.body === null) return;
    dispatch({ type: "stream-opened" });
    const parser = new SseParser();
    const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return;
      for (const event of parser.push(value)) {
        dispatch({ type: "event", event });
        if (event.type !== "done") continue;
        ended();
        dispatch({ type: "problem", runId, problemId: await problemOf(runId) });
      }
    }
  } catch {
    // The screen went, or the app stopped: the lock reads say what happens next.
  }
}

/** The problem the server kept for this run, which is there before its done event; null when nobody can say. */
async function problemOf(runId: string): Promise<string | null> {
  try {
    const res = await fetch("/api/runs/current");
    const run = res.ok ? ((await res.json()) as RunView | null) : null;
    return run?.runId === runId ? (run.problemId ?? null) : null;
  } catch {
    return null;
  }
}
