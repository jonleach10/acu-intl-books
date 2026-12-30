// The Settings page's side of GET /api/settings: asked when the page opens and on Read Again, which has the server read the
// Settings tab. An open adds no read of its own while Settings are in order: the server answers from its last one.
// Otherwise it reads the tab again, as for every request. This only reads, and has no timer. What to draw comes from
// settings-view.ts.

import { useCallback, useEffect, useReducer, useRef } from "react";
import type { SettingsView } from "../api";
import { APP_NOT_RUNNING, refusal } from "./http";
import { initialSettings, settingsPageView, type SettingsPageView, settingsReducer } from "./settings-view";

export function useSettings(): { view: SettingsPageView; readAgain: () => void } {
  const [state, dispatch] = useReducer(settingsReducer, initialSettings);
  const newest = useRef(0);

  const ask = useCallback(async (path: string) => {
    const read = ++newest.current;
    dispatch({ type: "read-sent", read });
    try {
      const res = await fetch(path);
      if (res.ok) dispatch({ type: "read-shown", read, view: (await res.json()) as SettingsView });
      else dispatch({ type: "read-failed", read, refused: await refusal(res) });
    } catch {
      dispatch({ type: "read-failed", read, refused: { error: APP_NOT_RUNNING } });
    }
  }, []);

  useEffect(() => void ask("/api/settings"), [ask]);
  const readAgain = useCallback(() => void ask("/api/settings?read=again"), [ask]);

  return { view: settingsPageView(state), readAgain };
}
