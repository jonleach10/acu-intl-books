// The screens' side of the app's lifetime: reads GET /api/about on load and once a minute, and sends
// Dismiss and Quit. A read that gets no answer, or the access checks' refusal (a page from an earlier launch), means
// the app has stopped. What to draw comes from lifetime-view.ts.

import { useCallback, useEffect, useReducer } from "react";
import type { AboutView } from "../api";
import { failure } from "./http";
import { ABOUT_EVERY_MS, initialLifetime, lifetimeReducer, lifetimeView, type LifetimeView } from "./lifetime-view";

export interface Lifetime {
  view: LifetimeView;
  dismiss: () => void;
  /** False when the server refused, and `view` then says why. */
  quit: () => Promise<boolean>;
}

export function useLifetime(): Lifetime {
  const [state, dispatch] = useReducer(lifetimeReducer, initialLifetime);

  const read = useCallback(async () => {
    try {
      const res = await fetch("/api/about");
      if (res.ok) dispatch({ type: "about", about: (await res.json()) as AboutView });
      else if (res.status === 401) dispatch({ type: "stopped" });
    } catch {
      dispatch({ type: "stopped" });
    }
  }, []);

  useEffect(() => {
    void read();
    const timer = setInterval(() => void read(), ABOUT_EVERY_MS);
    return () => clearInterval(timer);
  }, [read]);

  const dismiss = useCallback(() => {
    dispatch({ type: "dismiss-sent" });
    // The server remembers it for this launch, so another tab or a reload doesn't show the notice again.
    fetch("/api/about/dismiss", { method: "POST" }).catch(() => undefined);
  }, []);

  const quit = useCallback(async () => {
    dispatch({ type: "quit-sent" });
    try {
      const res = await fetch("/api/quit", { method: "POST" });
      if (res.status !== 202) {
        dispatch({ type: "quit-refused", message: await failure(res) });
        return false;
      }
    } catch {
      // It has stopped already.
    }
    dispatch({ type: "stopped" });
    return true;
  }, []);

  return { view: lifetimeView(state), dismiss, quit };
}
