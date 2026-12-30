// The screens' side of first run: reads GET /api/setup on load, and every 2 seconds while Google's sign-in
// is open, reads the pick's list on the pick step, and sends the buttons' requests. What to draw comes from
// setup-view.ts. A read that gets no answer is the lifetime's to show: the app has stopped.

import { useCallback, useEffect, useReducer } from "react";
import type { SetupView, ToolSpreadsheetList } from "../api";
import { APP_NOT_RUNNING, failure } from "./http";
import {
  initialSetup,
  requestFor,
  type SetupAction,
  SETUP_POLL_MS,
  setupReducer,
  setupScreenView,
  type SetupScreenView,
} from "./setup-view";

export interface Setup {
  view: SetupScreenView;
  press: (action: SetupAction) => void;
  select: (id: string) => void;
  typeLink: (text: string) => void;
}

export function useSetup(): Setup {
  const [state, dispatch] = useReducer(setupReducer, initialSetup);
  const view = setupScreenView(state);

  const read = useCallback(async () => {
    try {
      const res = await fetch("/api/setup");
      if (res.ok) dispatch({ type: "setup", setup: (await res.json()) as SetupView });
    } catch {
      // No answer: the lifetime shows the stopped page.
    }
  }, []);

  const readList = useCallback(async () => {
    dispatch({ type: "list-reading" });
    try {
      const res = await fetch("/api/setup/tool-spreadsheets");
      if (res.ok) dispatch({ type: "list", choices: ((await res.json()) as ToolSpreadsheetList).choices });
      else dispatch({ type: "list-failed", message: await failure(res) });
    } catch {
      dispatch({ type: "list-failed", message: APP_NOT_RUNNING });
    }
  }, []);

  useEffect(() => {
    void read();
  }, [read]);

  useEffect(() => {
    if (!view.poll) return;
    const timer = setInterval(() => void read(), SETUP_POLL_MS);
    return () => clearInterval(timer);
  }, [view.poll, read]);

  useEffect(() => {
    if (view.readList) void readList();
  }, [view.readList, readList]);

  const press = useCallback(
    (action: SetupAction) => {
      const request = requestFor(action, state);
      if ("read" in request) {
        void (request.read === "setup" ? read() : readList());
        return;
      }
      dispatch({ type: "sent", action });
      void (async () => {
        try {
          const res = await fetch(request.post, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(request.body),
          });
          if (res.ok) dispatch({ type: "setup", setup: (await res.json()) as SetupView });
          else dispatch({ type: "refused", message: await failure(res) });
        } catch {
          dispatch({ type: "refused", message: APP_NOT_RUNNING });
        }
      })();
    },
    [state, read, readList],
  );

  const select = useCallback((id: string) => dispatch({ type: "select", id }), []);
  const typeLink = useCallback((text: string) => dispatch({ type: "link", text }), []);

  return { view, press, select, typeLink };
}
