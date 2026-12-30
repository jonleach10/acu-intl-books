// The screens' side of what the admin does to an item: asks for an item when it is opened, sends Label, Dismiss and
// Reopen, and reads again what a click may have changed. The only thing on a month's page that writes, and only on a
// click. What to draw, what to send and what to read again come from item-panel.ts.
//
// The shell keeps the state (`useKeptItems`): a click that was sent is answered whether or not its page is open by then,
// and the admin who comes back finds it going, or its result.

import {
  type Dispatch,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
} from "react";
import type { ItemDetail, ItemRefused, ItemSaved, MonthsView } from "../api";
import type { ClickPage } from "./clicks";
import { APP_NOT_RUNNING, postJson, refusal } from "./http";
import {
  answerOf,
  asRead,
  type ClickAnswer,
  differs,
  isOpen,
  type ItemPanelView,
  itemPanel,
  type ItemPlace,
  itemsApart,
  type ItemsAction,
  type ItemSend,
  itemSends,
  itemsReducer,
  type ItemsState,
  itemTakesLong,
  justReopened,
  noItems,
  onPage,
  type Pressed,
  proposalsBeside,
  readsAfter,
  tabsNamed,
  unanswered,
} from "./item-panel";
import type { ItemTab } from "./item-view";
import type { MonthsRead } from "./months-view";
import type { StuckPanelLinks } from "./useStuck";
import type { Runs } from "./useRuns";
import { useTakesLong } from "./useTakesLong";

/** What was asked and clicked, for as long as the app's window is open. */
export interface KeptItems {
  state: ItemsState;
  dispatch: Dispatch<ItemsAction>;
  /** The newest question or click, by number. */
  newest: RefObject<number>;
}

export function useKeptItems(): KeptItems {
  const [state, dispatch] = useReducer(itemsReducer, noItems);
  const newest = useRef(0);
  useTakesLong(
    itemTakesLong(state),
    useCallback((n) => dispatch({ type: "takes-long", n }), []),
  );
  return useMemo(() => ({ state, dispatch, newest }), [state]);
}

export interface ItemClicks {
  /** For each way to Report a Problem. */
  links: StuckPanelLinks;
  panel: (place: ItemPlace) => ItemPanelView;
  /** A bank line's items to choose from, by the names that tell them apart. */
  tabs: (tabs: readonly ItemTab[]) => ItemTab[];
  /** What else to ask for when an item is opened, to name the others on its bank line. */
  beside: (id: string) => string[];
  /** The months with each item as it was read last. */
  asRead: (view: MonthsView) => MonthsView;
  /** The items to draw by themselves on a page. */
  apart: (at: Parameters<typeof itemsApart>[1]) => ReturnType<typeof itemsApart>;
  reopened: ReturnType<typeof justReopened>;
  /** Asks for an item: it was opened, or Try Again. */
  read: (id: string) => void;
  /** Dismiss... or Reopen... */
  openStep: (id: string, step: "dismiss" | "reopen") => void;
  type: (id: string, because: string) => void;
  cancel: (id: string) => void;
  label: (id: string, label: string) => void;
  /** The open step's button. */
  confirm: (id: string) => void;
  /** The item was closed on the page, or its result was. */
  putAway: (id: string) => void;
  /** The page on screen; null once it isn't. */
  pageShown: (page: ClickPage | null) => void;
}

/** Says which page is on screen, for as long as it is: a month's, or with null Months. */
export function usePageShown({ pageShown }: Pick<ItemClicks, "pageShown">, month: string | null): void {
  useEffect(() => {
    pageShown({ month });
    return () => pageShown(null);
  }, [pageShown, month]);
}

interface Around {
  months: { read: MonthsRead; readAgain: () => void };
  /** Why nothing can be done with any item now. */
  held: string | null;
  refresh: Runs["refresh"];
  links: StuckPanelLinks;
}

export function useItemClicks({ state, dispatch, newest }: KeptItems, around: Around): ItemClicks {
  const { months, held, refresh, links } = around;
  const { read: monthsRead, readAgain } = months;
  const view = monthsRead.state === "shown" ? monthsRead.view : null;
  // An item is asked for in the effects of the page that shows these months, which run after this.
  const shown = useRef(view);
  useLayoutEffect(() => {
    shown.current = view;
  }, [view]);

  const free = useRef(held === null);
  useLayoutEffect(() => {
    free.current = held === null;
  }, [held]);
  useEffect(() => dispatch({ type: "months-read", free: free.current, view }), [view, dispatch]);

  const ask = useCallback(
    async (id: string, tellPage: boolean) => {
      const n = ++newest.current;
      const page = onPage(shown.current, id);
      dispatch({ type: "asked", id, n, beside: page?.stamp ?? "" });
      const over = (gone: string | null) => {
        if (page === null) return;
        dispatch({ type: "found-over", click: { n, id, what: page.what, month: page.month }, gone });
      };
      try {
        const res = await fetch(`/api/items/${encodeURIComponent(id)}`);
        if (res.ok) {
          const detail = (await res.json()) as ItemDetail;
          dispatch({ type: "read-shown", id, n, detail });
          if (!tellPage || !differs(detail, page)) return;
          if (!isOpen(detail.item)) over(null);
          return readAgain();
        }
        const { error: message, problemId } = await refusal(res);
        const gone = tellPage && res.status === 404 && page !== null;
        dispatch(gone ? { type: "read-gone", id, n } : { type: "read-failed", id, n, message, problemId });
        if (!gone) return;
        over(message);
        readAgain();
      } catch {
        dispatch({ type: "read-failed", id, n, message: APP_NOT_RUNNING });
      }
    },
    [dispatch, newest, readAgain],
  );
  const read = useCallback((id: string) => void ask(id, true), [ask]);
  const pageShown = useCallback((page: ClickPage | null) => dispatch({ type: "page-shown", page }), [dispatch]);

  const press = async (id: string, pressed: Pressed): Promise<void> => {
    const send = itemSends(state, id, pressed, { held, page: onPage(view, id) });
    if (send === null) return;
    const n = ++newest.current;
    dispatch({ type: "sent", click: { ...send.click, n } });
    const { answer, status } = await sent(send);
    dispatch({ type: "answered", n, answer });
    const again = readsAfter(answer, status);
    if (again.item) void ask(id, false);
    // The lock first: once the months are read, a run that was in the way is either still going or over.
    if (again.lock) await refresh();
    if (again.months) readAgain();
  };

  return {
    links,
    panel: (place) => itemPanel(state, place, { held, page: onPage(view, place.id) }),
    tabs: (tabs) => tabsNamed(state, view, tabs),
    beside: (id) => proposalsBeside(state, view, id),
    asRead: (view) => asRead(view, state),
    apart: (at) => itemsApart(state, at),
    reopened: justReopened(state),
    read,
    openStep: (id, step) => {
      dispatch({ type: "step-opened", id, do: step });
      if (step === "reopen") void press(id, { do: "look" });
    },
    type: (id, because) => dispatch({ type: "typed", id, because }),
    cancel: (id) => dispatch({ type: "step-cancelled", id }),
    label: (id, label) => void press(id, { do: "label", label }),
    confirm: (id) => void press(id, { do: "confirm" }),
    putAway: (id) => dispatch({ type: "put-away", id }),
    pageShown,
  };
}

/** `status` is null when the server didn't answer. */
async function sent({ path, body, click }: ItemSend): Promise<{ answer: ClickAnswer; status: number | null }> {
  try {
    const res = await postJson(path, body);
    const said = res.ok ? ((await res.json()) as ItemSaved) : ((await refusal(res)) as ItemRefused);
    return { answer: answerOf(res.status, said), status: res.status };
  } catch {
    return { answer: unanswered(click.do), status: null };
  }
}
