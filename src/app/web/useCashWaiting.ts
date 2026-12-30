// The Cash page's side of /api/cash/withdrawals: reads what waits, and sends adding it and the undo, each only on a click.
// What to draw and what to send come from cash-waiting.ts. The shell keeps the state (`useKeptCash`), as it keeps the bank
// lines': a click that was sent is answered whether or not the page is open by then.

import { type Dispatch, type RefObject, useCallback, useMemo, useReducer, useRef } from "react";
import type { CashAdded, CashAddBody, CashNotAdded, CashWaiting } from "../api";
import {
  addedAs,
  addUnanswered,
  cashAdds,
  cashCard,
  type CashCardAction,
  cashCardReducer,
  type CashCardState,
  type CashCardView,
  cashUndoes,
  noCashCard,
} from "./cash-waiting";
import { readsAfterUndo } from "./click-undo";
import { APP_NOT_RUNNING, postJson, refusal } from "./http";
import { sendUndo } from "./send-undo";
import type { StuckPanelLinks } from "./useStuck";
import type { Runs } from "./useRuns";

const PATH = "/api/cash/withdrawals";

/** What was read, selected, typed and added, for as long as the app's window is open. */
export interface KeptCash {
  state: CashCardState;
  dispatch: Dispatch<CashCardAction>;
  /** The newest read or click, by number. */
  newest: RefObject<{ read: number; click: number }>;
}

export function useKeptCash(): KeptCash {
  const [state, dispatch] = useReducer(cashCardReducer, noCashCard);
  const newest = useRef({ read: 0, click: 0 });
  return useMemo(() => ({ state, dispatch, newest }), [state]);
}

export interface CashClicks {
  /** For each way to Report a Problem. */
  links: StuckPanelLinks;
  view: CashCardView | null;
  read: () => void;
  select: (id: string, on: boolean) => void;
  type: (id: string, text: string) => void;
  add: () => void;
  /** Undo..., which only looks, or the open undo's button. */
  undo: () => void;
  cancelUndo: () => void;
  pageShown: (isShown: boolean) => void;
}

interface Around {
  months: { readAgain: () => void };
  /** Why nothing can be changed now. */
  held: string | null;
  refresh: Runs["refresh"];
  links: StuckPanelLinks;
}

export function useCashWaiting(
  { state, dispatch, newest }: KeptCash,
  { months, held, refresh, links }: Around,
): CashClicks {
  const readNow = useCallback(async (): Promise<void> => {
    const n = ++newest.current.read;
    const answer = await readWaiting();
    // An answer that comes after a newer read was sent is passed over.
    if (n === newest.current.read) dispatch(answer);
  }, [dispatch, newest]);
  const read = useCallback(() => void readNow(), [readNow]);

  /** What the lines on the Cash tab change is read again: the card, and each month's cash. */
  const readAfter = async ({ lock }: { lock: boolean }): Promise<void> => {
    if (lock) await refresh();
    months.readAgain();
    await readNow();
  };
  const add = async (): Promise<void> => {
    const body = cashAdds(state, held);
    if (body === null) return;
    const n = ++newest.current.click;
    dispatch({ type: "sent", n });
    const end = await sent(body);
    dispatch({ type: "answered", n, end });
    await readAfter({ lock: end.is === "failed" });
  };
  const undo = async (): Promise<void> => {
    const toSend = cashUndoes(state, held);
    if (toSend === null) return;
    const { send, confirms } = toSend;
    const n = ++newest.current.click;
    dispatch({ type: "undo-sent", n, confirms });
    const answer = await sendUndo(send, "Cash tab");
    dispatch({ type: "undo-answered", n, answer });
    if (confirms) await readAfter(readsAfterUndo(answer));
  };
  const pageShown = useCallback((isShown: boolean) => dispatch({ type: "page", isShown }), [dispatch]);

  return {
    links,
    view: cashCard(state, held),
    read,
    select: (id, on) => dispatch({ type: "selected", id, on }),
    type: (id, text) => dispatch({ type: "typed", id, text }),
    add: () => void add(),
    undo: () => void undo(),
    cancelUndo: () => dispatch({ type: "undo-cancelled" }),
    pageShown,
  };
}

async function readWaiting(): Promise<CashCardAction> {
  try {
    const res = await fetch(PATH);
    if (res.ok) return { type: "read", waiting: (await res.json()) as CashWaiting };
    const { error: message, problemId } = await refusal(res);
    return { type: "read-failed", message, problemId };
  } catch {
    return { type: "read-failed", message: APP_NOT_RUNNING };
  }
}

async function sent(body: CashAddBody): Promise<ReturnType<typeof addedAs>> {
  try {
    const res = await postJson(PATH, body);
    return addedAs((res.ok ? await res.json() : await refusal(res)) as CashAdded | CashNotAdded);
  } catch {
    return addUnanswered;
  }
}
