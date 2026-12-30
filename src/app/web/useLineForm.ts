// The screens' side of a bank line's Category and Tag: asks for a line when it is opened, sends its save, only on a click,
// and reads again what the save may have changed. What to draw, what to send and what to read again come from
// line-form.ts.
//
// The shell keeps the state (`useKeptLines`), as it keeps the items' (useItemClicks.ts): a save that was sent is answered
// whether or not its page is open by then, and what is picked in a line stays there while another is open.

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
import type { LineDetail, LineRefused, LineSaved, MonthsView } from "../api";
import type { FieldAction } from "./choice-field";
import { readsAfterUndo } from "./click-undo";
import type { ClickPage } from "./clicks";
import { APP_NOT_RUNNING, postJson, refusal } from "./http";
import {
  canSet,
  type LineFormView,
  lineForm,
  lineOnPage,
  type LinesOnPages,
  type LinesAction,
  linesApart,
  linesAsRead,
  type LineSend,
  lineSends,
  lineSets,
  linesReducer,
  type LinesState,
  lineUndoes,
  noLines,
  readsAfterSave,
  type RulesPress,
  type SaveAnswer,
  savedAs,
  saveUnanswered,
  type SetValues,
} from "./line-form";
import type { MonthsRead } from "./months-view";
import { sendUndo } from "./send-undo";
import { type KeptOffer, type OfferClicks, useKeptOffer, useOffer } from "./useOffer";
import type { StuckPanelLinks } from "./useStuck";
import type { Runs } from "./useRuns";

/** What was asked, picked and saved, for as long as the app's window is open. */
export interface KeptLines {
  state: LinesState;
  dispatch: Dispatch<LinesAction>;
  /** The newest question or save, by number. */
  newest: RefObject<number>;
  /** The vendor rules that the lines' newest saves may be worth. */
  offer: KeptOffer;
}

export function useKeptLines(): KeptLines {
  const [state, dispatch] = useReducer(linesReducer, noLines);
  const newest = useRef(0);
  const offer = useKeptOffer();
  return useMemo(() => ({ state, dispatch, newest, offer }), [state, offer]);
}

export interface LineClicks {
  /** For each way to Report a Problem. */
  links: StuckPanelLinks;
  /** The months as they were read last: an open line is read again beside each new read. */
  months: LinesOnPages | null;
  form: (key: string) => LineFormView;
  /** The months with each line's Category as it was read last. */
  asRead: (view: MonthsView) => MonthsView;
  /** The saves to tell of at the top of a page. */
  apart: (at: Parameters<typeof linesApart>[1]) => ReturnType<typeof linesApart>;
  /** Asks for a line: it was opened, or Try Again. */
  read: (key: string) => void;
  /** Asks for it again, since the months were read. */
  readBeside: (key: string) => void;
  /** Something was done in the Category field. */
  field: (key: string, act: FieldAction) => void;
  tag: (key: string, tag: string) => void;
  /** The press that takes what the vendor rules give. */
  useRules: (key: string, press: RulesPress) => void;
  cancel: (key: string) => void;
  save: (key: string) => void;
  /** Whether a button beside the form can set something on the line now, and why not. */
  canSet: (key: string, set: SetValues) => ReturnType<typeof canSet>;
  /** Such a button's press: the line's own save, of just that. */
  set: (key: string, set: SetValues) => void;
  /** Undo..., which only looks, or the open undo's button. */
  undo: (key: string) => void;
  cancelUndo: (key: string) => void;
  /** The line was closed on the page. */
  closed: (key: string) => void;
  /** The result of its save was closed. */
  putAway: (key: string) => void;
  /** The page on screen; null once it isn't. */
  pageShown: (page: ClickPage | null) => void;
  /** The vendor rule under the form. */
  offers: OfferClicks;
}

interface Around {
  months: { read: MonthsRead; readAgain: () => void };
  /** Why nothing can be saved now. */
  held: string | null;
  refresh: Runs["refresh"];
  links: StuckPanelLinks;
}

/** `opened`: the lines of each month of a finished year that is open for changes. */
export function useLineForm(
  { state, dispatch, newest, offer }: KeptLines,
  around: Around & { opened: LinesOnPages["months"] },
): LineClicks {
  const { months, held, refresh, links, opened } = around;
  const { read: monthsRead, readAgain } = months;
  const open = monthsRead.state === "shown" ? monthsRead.view : null;
  const view = useMemo(() => open && { months: [...open.months, ...opened] }, [open, opened]);
  // A line is asked for in the effects of the page that shows these months, which run after this.
  const shown = useRef(view);
  useLayoutEffect(() => {
    shown.current = view;
  }, [view]);

  const free = useRef(held === null);
  useLayoutEffect(() => {
    free.current = held === null;
  }, [held]);
  // A finished year is read after the months are. Until then its lines are from before, and would take the result of a save
  // for one that was changed since: they are left out until they come from a new read.
  const told = useRef<LinesOnPages["months"]>([]);
  useEffect(() => {
    const read = opened.filter((month) => !told.current.includes(month));
    told.current = opened;
    dispatch({ type: "months-read", free: free.current, view: open && { months: [...open.months, ...read] } });
  }, [open, opened, dispatch]);
  // By the unfinished years alone: a finished year that is read after them is no new read of the months.
  const { dispatch: tellOffer } = offer;
  useEffect(() => {
    tellOffer({ type: "months-read", free: free.current });
  }, [open, tellOffer]);

  const ask = useCallback(
    async (key: string, tellPage: boolean) => {
      const n = ++newest.current;
      const page = lineOnPage(shown.current, key);
      dispatch({ type: "asked", key, n, beside: page?.category ?? "" });
      try {
        const res = await fetch(`/api/lines/${encodeURIComponent(key)}`);
        if (res.ok) {
          const detail = (await res.json()) as LineDetail;
          dispatch({ type: "read-shown", key, n, detail });
          if (tellPage && page !== null && detail.line.category !== page.category) readAgain();
          return;
        }
        const { error: message, problemId } = await refusal(res);
        dispatch({ type: "read-failed", key, n, message, problemId });
        // It is gone, so the page has it as it was.
        if (tellPage && res.status === 409) readAgain();
      } catch {
        dispatch({ type: "read-failed", key, n, message: APP_NOT_RUNNING });
      }
    },
    [dispatch, newest, readAgain],
  );
  const read = useCallback(
    (key: string) => {
      tellOffer({ type: "line-opened", key });
      void ask(key, true);
    },
    [ask, tellOffer],
  );
  // The months were just read, so what the line says now doesn't have them read once more.
  const readBeside = useCallback((key: string) => void ask(key, false), [ask]);
  const pageShown = useCallback(
    (page: ClickPage | null) => {
      dispatch({ type: "page-shown", page });
      tellOffer({ type: "page-shown", page });
    },
    [dispatch, tellOffer],
  );
  const nowOf = (key: string) => ({ held, page: lineOnPage(view, key) });

  const readAfter = async (key: string, again: ReturnType<typeof readsAfterSave>): Promise<void> => {
    if (again.line) void ask(key, false);
    // The lock first: once the months are read, a run that was in the way is either still going or over.
    if (again.lock) await refresh();
    if (again.months) readAgain();
  };
  const offers = useOffer(offer, { newest, lines: state, held, readAfter });
  const send = async (toSend: LineSend | null, from: { beside?: true } = {}): Promise<void> => {
    if (toSend === null) return;
    const n = ++newest.current;
    dispatch({ type: "sent", save: { ...toSend.save, n }, ...from });
    const answer = await sent(toSend);
    dispatch({ type: "answered", n, answer });
    const { id: key, what, month, set } = toSend.save;
    // A button beside the form sets what a rule gives, so there is none to look for.
    if (answer.end.is === "done" && !from.beside) offers.find({ key, what, month: month!, set });
    await readAfter(key, readsAfterSave(answer));
  };
  const undo = async (key: string): Promise<void> => {
    const toSend = lineUndoes(state, key, { held });
    if (toSend === null) return;
    const { send, confirms } = toSend;
    const n = ++newest.current;
    dispatch({ type: "undo-sent", key, n, confirms });
    const answer = await sendUndo(send, "line");
    dispatch({ type: "undo-answered", n, answer });
    if (confirms) await readAfter(key, readsAfterUndo(answer));
  };

  return {
    links,
    months: view,
    form: (key) => lineForm(state, key, { held }),
    asRead: (view) => linesAsRead(view, state),
    apart: (at) => linesApart(state, at),
    read,
    readBeside,
    field: (key, act) => dispatch({ type: "field", key, act }),
    tag: (key, tag) => dispatch({ type: "tag", key, tag }),
    useRules: (key, { saves, inert }) => {
      if (inert) return;
      const used: LinesAction = { type: "rules-used", key };
      dispatch(used);
      if (saves) void send(lineSends(linesReducer(state, used), key, nowOf(key)));
    },
    cancel: (key) => dispatch({ type: "cancelled", key }),
    save: (key) => void send(lineSends(state, key, nowOf(key))),
    canSet: (key, set) => canSet(state, key, held, set),
    set: (key, set) => void send(lineSets(state, key, nowOf(key), set), { beside: true }),
    undo: (key) => void undo(key),
    cancelUndo: (key) => dispatch({ type: "undo-cancelled", key }),
    closed: (key) => {
      dispatch({ type: "line-closed", key });
      tellOffer({ type: "line-closed", key });
    },
    putAway: (key) => dispatch({ type: "put-away", key }),
    pageShown,
    offers,
  };
}

async function sent({ path, body }: LineSend): Promise<SaveAnswer> {
  try {
    const res = await postJson(path, body);
    return savedAs(res.status, (res.ok ? await res.json() : await refusal(res)) as LineSaved | LineRefused);
  } catch {
    return saveUnanswered;
  }
}
