// The screens' side of the Missing Receipt Forms: asks for a line's card, opens its preview in a new tab, files it and
// undoes that, each only on a click, and asks before what was typed goes. What to draw, what to send and what to read
// again come from form-view.ts.
//
// The shell keeps the state (`useKeptForms`), as it keeps the lines' (useLineForm.ts): a form that was sent is answered
// whether or not its page is open by then. Nothing typed is kept anywhere else.

import { type Dispatch, type RefObject, useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import type { FileFormBody, FormBody, FormFiled, FormNotFiled, FormRefused, PreparedForms } from "../api";
import { readsAfterUndo } from "./click-undo";
import type { ClickPage } from "./clicks";
import {
  allSends,
  type ApproveEnd,
  discardAsks,
  type DiscardQuestion,
  filedAs,
  FORM_UNANSWERED,
  formCards,
  type FormClicks,
  type FormLine,
  type FormsAction,
  formsApart,
  formSends,
  formsReducer,
  type FormsState,
  formUndoes,
  lineFormOf,
  makeBar,
  MAKING_PREVIEW,
  NO_TAB,
  noForms,
  previewSends,
  readsAfterForm,
} from "./form-view";
import { APP_NOT_RUNNING, postJson, refusal } from "./http";
import { openPreviewTab } from "./preview-tab";
import { sendUndo } from "./send-undo";
import type { StuckPanelLinks } from "./useStuck";
import type { Runs } from "./useRuns";

export interface KeptForms {
  state: FormsState;
  dispatch: Dispatch<FormsAction>;
  /** The newest question or click, by number. */
  newest: RefObject<number>;
}

export function useKeptForms(): KeptForms {
  const [state, dispatch] = useReducer(formsReducer, noForms);
  const newest = useRef(0);
  return useMemo(() => ({ state, dispatch, newest }), [state]);
}

/** The question that is open, in the words it had when it was asked, and what goes on once it is answered. */
interface Asking {
  asks: Pick<DiscardQuestion, "title" | "says">;
  /** Null: every form's. */
  keys: readonly string[] | null;
  then: () => void;
}

interface Around {
  months: { readAgain: () => void };
  /** Why nothing can be filed now. */
  held: string | null;
  refresh: Runs["refresh"];
  links: StuckPanelLinks;
}

export function useForms({ state, dispatch, newest }: KeptForms, around: Around): FormClicks {
  const { months, held, refresh, links } = around;
  const { readAgain: readMonths } = months;

  const prepare = async (lines: FormLine[]): Promise<void> => {
    const n = ++newest.current;
    dispatch({ type: "asked", n, lines });
    try {
      const res = await postJson("/api/forms/prepare", { lines: lines.map(({ year, key }) => ({ year, key })) });
      if (res.ok) dispatch({ type: "prepared", n, forms: ((await res.json()) as PreparedForms).forms });
      else {
        const { error: message, problemId } = await refusal(res);
        dispatch({ type: "prepare-failed", n, message, problemId });
      }
    } catch {
      dispatch({ type: "prepare-failed", n, message: APP_NOT_RUNNING });
    }
  };

  const preview = async (key: string): Promise<void> => {
    const body = previewSends(state, key);
    if (body === null) return;
    const n = ++newest.current;
    const ended = (refused: FormRefused | null) => dispatch({ type: "preview-ended", key, n, refused });
    // In the click itself: once anything is waited for, the browser would block the tab.
    const tab = openPreviewTab(MAKING_PREVIEW);
    dispatch({ type: "preview-sent", key, n });
    if (tab === null) return ended({ error: NO_TAB });
    const made = await previewed(body);
    if (made instanceof Blob) tab.show(made);
    else tab.close();
    ended(made instanceof Blob ? null : made);
  };

  const readAfter = async (again: { months: boolean; lock: boolean }): Promise<void> => {
    // The lock first: once the months are read, a run that was in the way is either still going or over.
    if (again.lock) await refresh();
    if (again.months) readMonths();
  };
  const file = async (key: string, body: FileFormBody): Promise<ApproveEnd> => {
    const n = ++newest.current;
    dispatch({ type: "sent", key, n });
    const end = await filed(body);
    dispatch({ type: "answered", n, end });
    return end;
  };
  // Two clicks can come before the screen is drawn again, and both would see the form as it was.
  const isFiling = useRef(false);
  const approve = async (key: string): Promise<void> => {
    const body = formSends(state, key, held);
    if (body === null || isFiling.current) return;
    isFiling.current = true;
    const end = await file(key, body);
    isFiling.current = false;
    await readAfter(readsAfterForm(end));
  };
  // What each of them sends is worked out at the click, and nothing on a card changes until the last one is answered.
  const isStopped = useRef(false);
  /** The question that is open, until it is answered. */
  const asked = useRef<PromiseWithResolvers<void> | null>(null);
  const approveAll = async (): Promise<void> => {
    const sends = allSends(state, held);
    if (sends === null || isFiling.current) return;
    isFiling.current = true;
    isStopped.current = false;
    dispatch({ type: "all", isGoing: true });
    const reads = { months: false, lock: false };
    for (const { key, body } of sends) {
      const end = await file(key, body);
      const { months, lock } = readsAfterForm(end);
      reads.months ||= months;
      reads.lock ||= lock;
      if (end.is !== "filed") break;
      // While the admin is asked whether to discard the rest, none of it is sent.
      await asked.current?.promise;
      if (isStopped.current) break;
    }
    dispatch({ type: "all", isGoing: false });
    isFiling.current = false;
    await readAfter(reads);
  };
  const undo = async (key: string): Promise<void> => {
    const toSend = formUndoes(state, key, held);
    const one = state.forms[key];
    if (toSend === null || one === undefined) return;
    const { send, confirms } = toSend;
    const n = ++newest.current;
    dispatch({ type: "undo-sent", key, n, confirms });
    const answer = await sendUndo(send, "line");
    dispatch({ type: "undo-answered", n, answer });
    if (!confirms) return;
    // Its line has no receipt again, so the form can be made once more, from what was typed.
    if (answer.end.is === "undone") void prepare([one.line]);
    await readAfter(readsAfterUndo(answer));
  };

  // What was typed goes only once the admin says so. `keys`: only what is on these forms.
  const [asking, setAsking] = useState<Asking | null>(null);
  const discard = (keys: readonly string[] | null, then: () => void): void => {
    const asks = discardAsks(state, keys);
    if (asks !== null) {
      asked.current ??= Promise.withResolvers<void>();
      return setAsking({ asks, keys, then });
    }
    dispatch({ type: "discarded", keys });
    then();
  };
  const leaving = discardAsks(state, null);
  const isSending = Object.values(state.forms).some((one) => one.click?.end === null);
  useAsksFirst(leaving !== null || isSending);
  useBackAsks(leaving !== null, (then) => discard(null, then));

  const pageShown = useCallback((page: ClickPage | null) => dispatch({ type: "page-shown", page }), [dispatch]);
  return {
    links,
    line: (key, noReceipt) => lineFormOf(state, key, { held, noReceipt }),
    apart: (at) => formsApart(state, at),
    choose: (line, kind) => {
      dispatch({ type: "chose", line, kind });
      if (kind === "lost" && !state.forms[line.key]?.prepared) void prepare([line]);
    },
    readAgain: (key) => {
      const one = state.forms[key];
      if (one === undefined || one.asking) return;
      void prepare([one.line]);
      // Something changed, so the page may have it as it was.
      if (one.click?.end?.is === "changed") readMonths();
    },
    type: (key, field, text) => dispatch({ type: "typed", key, field, text }),
    pickPaidBy: (key, paidBy) => dispatch({ type: "paid-by", key, paidBy }),
    sayPayment: (key, isPayment) => dispatch({ type: "is-payment", key, isPayment }),
    preview: (key) => void preview(key),
    approve: (key) => void approve(key),
    undo: (key) => void undo(key),
    cancelUndo: (key) => dispatch({ type: "undo-cancelled", key }),
    cancel: (key) => discard([key], () => {}),
    closed: (key) => dispatch({ type: "line-closed", key }),
    putAway: (key) => dispatch({ type: "put-away", key }),
    pageShown,
    isTicked: (key) => state.ticks.includes(key),
    tick: (key) => dispatch({ type: "ticked", key }),
    bar: (rows, lineOpen) => makeBar(state, rows, lineOpen),
    makeForms: (lines, month) => {
      const ticked = lines.filter(({ key }) => state.ticks.includes(key));
      dispatch({ type: "cards-opened", month, lines: ticked });
      void prepare(ticked);
    },
    cards: (month, name) => formCards(state, { month, name, held }),
    readCardsAgain: () => {
      const unread = (state.cards?.keys ?? []).flatMap((key) => state.forms[key] ?? []).filter((one) => !one.prepared);
      void prepare(unread.map((one) => one.line));
    },
    copy: (key) => dispatch({ type: "copied", key }),
    approveAll: () => void approveAll(),
    closeCards: () => discard(state.cards?.keys ?? [], () => dispatch({ type: "cards-closed" })),
    leave: (then) => (leaving === null ? then() : discard(null, then)),
    question: asking && {
      ...asking.asks,
      answer: (isDiscard) => {
        setAsking(null);
        // The rest of Approve All was typed too.
        isStopped.current = isDiscard;
        asked.current?.resolve();
        asked.current = null;
        if (!isDiscard) return;
        dispatch({ type: "discarded", keys: asking.keys });
        asking.then();
      },
    },
  };
}

/** Closing the window, or loading the page again, asks first. */
function useAsksFirst(asks: boolean): void {
  useEffect(() => {
    if (!asks) return;
    const onLeave = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", onLeave);
    return () => window.removeEventListener("beforeunload", onLeave);
  }, [asks]);
}

/**
 * The browser's Back asks first too. By the time the app hears of it the address has changed, so it's put back, and going
 * back for good waits for the answer. This listens before the pages do (usePage.ts and Months.tsx), and stops them.
 */
function useBackAsks(asks: boolean, ask: (then: () => void) => void): void {
  const latest = useRef(ask);
  useEffect(() => {
    latest.current = ask;
  });
  useEffect(() => {
    if (!asks) return;
    const here = window.location.pathname + window.location.search;
    const onBack = (event: PopStateEvent) => {
      event.stopImmediatePropagation();
      window.history.pushState(null, "", here);
      latest.current(() => {
        // This listener is still there until the page is drawn again.
        window.removeEventListener("popstate", onBack, true);
        window.history.back();
      });
    };
    window.addEventListener("popstate", onBack, true);
    return () => window.removeEventListener("popstate", onBack, true);
  }, [asks]);
}

async function previewed(body: FormBody): Promise<Blob | FormRefused> {
  try {
    const res = await postJson("/api/forms/preview", body);
    return res.ok ? await res.blob() : ((await refusal(res)) as FormRefused);
  } catch {
    return { error: APP_NOT_RUNNING };
  }
}

async function filed(body: FileFormBody): Promise<ApproveEnd> {
  try {
    const res = await postJson("/api/forms/approve", body);
    return filedAs((res.ok ? await res.json() : await refusal(res)) as FormFiled | FormNotFiled, res.status);
  } catch {
    return FORM_UNANSWERED;
  }
}
