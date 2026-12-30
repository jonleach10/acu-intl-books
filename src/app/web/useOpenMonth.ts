// Sends the admin's click that opens a month of a finished year for changes, or closes it, and asks what was changed once
// the confirm to close it is open. What to show comes from open-month-view.ts. The months are read again after every
// answer: they say which month is open.

import { useReducer } from "react";
import type { MonthNotOpened, OpenedChanges } from "../api";
import { APP_NOT_RUNNING, postJson, refusal } from "./http";
import { notOpenedAs, OPEN_UNANSWERED, openAtFirst, openReducer, type OpenState } from "./open-month-view";

export interface OpenMonthClicks {
  state: OpenState;
  /** Opens the confirm. */
  press: (step: "open" | "close") => void;
  cancel: () => void;
  confirm: () => void;
}

export function useOpenMonth(key: string, readAgain: () => void): OpenMonthClicks {
  const [state, dispatch] = useReducer(openReducer, openAtFirst);
  const path = `/api/months/${encodeURIComponent(key)}`;

  const readChanges = async (): Promise<void> => {
    try {
      const res = await fetch(`${path}/changes`);
      if (res.ok) {
        const read = (await res.json()) as OpenedChanges;
        return dispatch({ type: "changes-read", ...read });
      }
      dispatch({ type: "changes-unread", message: (await refusal(res)).error });
    } catch {
      dispatch({ type: "changes-unread", message: APP_NOT_RUNNING });
    }
  };
  const send = async (step: "open" | "close"): Promise<void> => {
    dispatch({ type: "sent" });
    try {
      const res = await postJson(`${path}/${step}`, {});
      if (res.ok) dispatch({ type: "done" });
      else dispatch({ type: "failed", failure: notOpenedAs((await refusal(res)) as MonthNotOpened) });
    } catch {
      dispatch({ type: "failed", failure: OPEN_UNANSWERED });
    }
    readAgain();
  };

  return {
    state,
    press: (step) => {
      dispatch({ type: "pressed", step });
      if (step === "close") void readChanges();
    },
    cancel: () => dispatch({ type: "cancelled" }),
    confirm: () => {
      if (state.step !== null && !state.sending) void send(state.step);
    },
  };
}
