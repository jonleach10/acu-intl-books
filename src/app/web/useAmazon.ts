// The screens' side of the Amazon sign-in: reads GET /api/amazon on load, every 2 seconds while the Amazon window
// is open, and after a run ends; sends Sign In to Amazon, Cancel and the dialog's buttons. What to draw comes from
// amazon-panel.ts.

import { useCallback, useEffect, useReducer, useRef } from "react";
import type { AmazonRefusal, AmazonView, RunKind } from "../api";
import {
  AMAZON_POLL_MS,
  type AmazonAction,
  amazonPanelReducer,
  amazonPanelView,
  type AmazonPanelView,
  type AmazonRequest,
  initialAmazonPanel,
  requestsFor,
} from "./amazon-panel";
import { APP_NOT_RUNNING, refusal } from "./http";

export interface Amazon {
  view: AmazonPanelView;
  /** Reads the sign-in again, as after a run ends. */
  read: () => void;
  /** The banner's Sign In to Amazon, the signing-in note's Cancel, or a dialog button. */
  choose: (action: AmazonAction) => void;
  /** A Start was answered 428: opens the dialog. */
  runRefused: (kind: RunKind, refusal: AmazonRefusal) => void;
}

/** `startRun` starts a run through the run panel, so it follows the run: Run Without Amazon's. */
export function useAmazon(startRun: (kind: RunKind, opts: { amazon: "skip" }) => void): Amazon {
  const [state, dispatch] = useReducer(amazonPanelReducer, initialAmazonPanel);
  const view = amazonPanelView(state);
  // The dialog's run, for its buttons.
  const dialogKind = useRef<RunKind | null>(null);
  useEffect(() => {
    dialogKind.current = state.dialog?.kind ?? null;
  }, [state.dialog]);

  const read = useCallback(async () => {
    try {
      const res = await fetch("/api/amazon");
      if (res.ok) dispatch({ type: "view", view: (await res.json()) as AmazonView });
    } catch {
      // The next read tries again.
    }
  }, []);

  useEffect(() => {
    void read();
  }, [read]);

  useEffect(() => {
    if (!view.poll) return;
    const timer = setInterval(() => void read(), AMAZON_POLL_MS);
    return () => clearInterval(timer);
  }, [view.poll, read]);

  const send = useCallback(async (request: AmazonRequest): Promise<boolean> => {
    try {
      const res = await fetch(request.path, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(request.body),
      });
      if (res.status !== 202) {
        const { error: message, problemId } = await refusal(res);
        dispatch({ type: "refused", message, problemId });
        return false;
      }
      dispatch({ type: "view", view: (await res.json()) as AmazonView });
      return true;
    } catch {
      dispatch({ type: "refused", message: APP_NOT_RUNNING });
      return false;
    }
  }, []);

  const choose = useCallback(
    (action: AmazonAction) => {
      const kind = action === "sign-in" ? null : dialogKind.current;
      dispatch({ type: "sent", what: action === "sign-in" ? "sign-in" : action === "cancel" ? "cancel" : "choice" });
      void (async () => {
        for (const request of requestsFor(action, kind)) {
          // Run Without Amazon's run goes through the run panel, which follows it.
          if (request.path === "/api/runs") {
            if (kind) startRun(kind, { amazon: "skip" });
          } else if (!(await send(request))) return;
        }
      })();
    },
    [send, startRun],
  );

  const runRefused = useCallback(
    (kind: RunKind, refusal: AmazonRefusal) => dispatch({ type: "run-refused", kind, refusal }),
    [],
  );

  const readNow = useCallback(() => void read(), [read]);

  return { view, read: readNow, choose, runRefused };
}
