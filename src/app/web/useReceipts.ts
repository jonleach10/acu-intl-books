// The screens' side of the receipts that wait: reads the pile, the receipt in front and the next one, and files or sets aside
// those the admin clicked, one after the other. What to draw, what to ask for and what to send come from receipts-view.ts.
//
// The shell keeps the state (`useKeptReceipts`), as it keeps the items' clicks (useItemClicks.ts): a filing that was sent
// is answered whether or not the screen is open by then, and the sidebar has the count.

import { type Dispatch, type RefObject, useCallback, useEffect, useMemo, useReducer, useRef } from "react";
import type {
  CashFiled,
  CashNotFiled,
  CashPreview,
  FoundBankLines,
  LineOffer,
  ReceiptFiled,
  ReceiptNotFiled,
  ScanDetail,
  SetAsideBody,
  WaitingReceipts,
} from "../api";
import type { AsideAction } from "./aside-choice";
import type { CashAction } from "./cash-form";
import { APP_NOT_RUNNING, postJson, refusal } from "./http";
import type { LineAction } from "./line-choice";
import {
  answerOf,
  cashAnswerOf,
  cashAsk,
  type Choice,
  type FileAnswer,
  type Held,
  isOnCashTab,
  lineGoesOn,
  linesToAsk,
  pageAddress,
  quitAsks,
  quitQuestion,
  quitsNow,
  type ReceiptsAction,
  receiptSaving,
  receiptsReducer,
  type ReceiptsState,
  receiptsToRead,
  type ReceiptsView,
  receiptsView,
  receiptToFile,
  receiptToSetAside,
  type Saving,
  startingWith,
  TOO_SOON_MS,
  type ToSave,
  unsavedToKeep,
  type Unseen,
  unseenToAsk,
} from "./receipts-view";
import type { Lifetime } from "./useLifetime";
import type { Runs } from "./useRuns";
import { type UndoClicks, useUndo, useUndoTakesLong } from "./useRunHistory";

export interface KeptReceipts {
  state: ReceiptsState;
  dispatch: Dispatch<ReceiptsAction>;
  /** The newest request or click, by number. */
  newest: RefObject<number>;
}

/** In the browser's own storage: how many receipts aren't saved yet, a number and nothing else of them. */
const UNSAVED = "receipts-not-saved";

function keptNumber(): string | null {
  try {
    return localStorage.getItem(UNSAVED);
  } catch {
    // The browser refuses storage: then nothing is said after a crash.
    return null;
  }
}

function keepNumber(n: number): void {
  try {
    if (n === 0) localStorage.removeItem(UNSAVED);
    else localStorage.setItem(UNSAVED, String(n));
  } catch {
    // As above.
  }
}

export function useKeptReceipts(): KeptReceipts {
  const [state, dispatch] = useReducer(receiptsReducer, null, () => startingWith(keptNumber()));
  const newest = useRef(0);
  const unsaved = unsavedToKeep(state);
  useEffect(() => keepNumber(unsaved), [unsaved]);
  useUndoTakesLong(state.undo, dispatch);
  return useMemo(() => ({ state, dispatch, newest }), [state]);
}

export interface Receipts {
  view: ReceiptsView;
  /**
   * The screen was opened: it starts with the new ones, those left for later are there again, and the pile is read again.
   * `asked`: the receipt the address asks to have in front.
   */
  opened: (asked: string | null) => void;
  readAgain: () => void;
  /** Reads the receipt in front and the next one, those that have to be. */
  readAhead: () => void;
  /** Yes, File It on this receipt, or the click that finishes what stopped half way. */
  file: (scan: string) => void;
  /** Sets it aside for this reason. */
  setAside: (scan: string, as: Pick<SetAsideBody, "reason" | "copyOf">) => void;
  /** Opens the reasons and the pick of a copy, and searches there. */
  aside: (scan: string, action: Extract<AsideAction, { type: "open" | "copy" | "typed" }>) => void;
  leaveForLater: (scan: string) => void;
  takeUpLater: () => void;
  /** To the older receipts, or back to the new ones. */
  goToOther: () => void;
  choose: (scan: string, choice: Partial<Choice>) => void;
  /** Another Line, the search for it and the pick. */
  lines: (scan: string, action: Extract<LineAction, { type: "another" | "typed" | "picked" }>) => void;
  /** The Cash tab's card: opening it, its fields, the choice of a line, and Try Again. */
  cash: (
    scan: string,
    action: Extract<CashAction, { type: "open" | "typed" | "category" | "picked" | "again" }>,
  ) => void;
  /** Try Again, on a receipt that couldn't be read or drawn. */
  tryAgain: (scan: string) => void;
  /** Its first page is on screen, couldn't be drawn, or isn't on the page any more. */
  picture: (scan: string, is: "shown" | "failed" | "gone") => void;
  undo: UndoClicks;
  /** Opens the list of those still being saved, or folds it. */
  pressLine: () => void;
  /** Take Back, by the number the list has. */
  takeOutOfLine: (n: number) => void;
}

/** `readCount` goes up when a run ends, here or elsewhere. `undoing`: an undo is on its way, on this page or the Runs page. */
export function useReceipts(
  { state, dispatch, newest }: KeptReceipts,
  readCount: number,
  runs: Runs,
  undoing: boolean,
): Receipts {
  const { refresh } = runs;
  const held: Held = { runIsGoing: runs.view.banner !== null, noUndo: runs.undo.start.disabled };
  const view = receiptsView(state, held);

  const readAgain = useCallback(() => {
    const n = ++newest.current;
    dispatch({ type: "pile-asked", n });
    void ask<WaitingReceipts>(
      "/api/scans",
      (pile) => dispatch({ type: "pile-read", n, pile }),
      (refused) => dispatch({ type: "pile-failed", n, ...refused }),
    );
  }, [dispatch, newest]);
  useEffect(() => readAgain(), [readAgain, readCount]);

  const takeUpLater = useCallback(() => dispatch({ type: "take-up-later" }), [dispatch]);
  const opened = useCallback(
    (asked: string | null) => {
      dispatch({ type: "opened", asked });
      // The first read may still be on its way: it was sent as the app opened.
      if (newest.current > 0) readAgain();
    },
    [dispatch, readAgain, newest],
  );

  const readAhead = useCallback(() => {
    for (const scan of receiptsToRead(state)) {
      const n = ++newest.current;
      dispatch({ type: "asked", scan, n });
      void ask<ScanDetail>(
        `/api/scans/${encodeURIComponent(scan)}`,
        (detail) => dispatch({ type: "read", scan, n, detail }),
        (refused) => dispatch({ type: "read-failed", scan, n, ...refused }),
      );
    }
  }, [state, dispatch, newest]);

  const unseen = unseenToAsk(state);
  useEffect(() => {
    if (unseen === null) return;
    const n = ++newest.current;
    dispatch({ type: "unseen-asked", scan: unseen, n });
    void whyUnseen(unseen).then((why) => dispatch({ type: "unseen-told", scan: unseen, n, why }));
  }, [unseen, dispatch, newest]);

  // The bank lines for the receipt in front: what the search finds, once the typing stops, and what a picked line offers.
  const asks = linesToAsk(state) ?? { scan: null, search: null, forCopy: false, offer: null };
  const { scan: front, search, forCopy, offer } = asks;
  const { q, afterMs } = search ?? {};
  useEffect(() => {
    if (front === null || q === undefined) return;
    const timer = setTimeout(() => {
      const n = ++newest.current;
      const type = forCopy ? "aside" : "lines";
      const tell = (action: Extract<LineAction, { type: "searching" | "found" | "search-failed" }>) =>
        dispatch({ type, scan: front, action });
      tell({ type: "searching", n, q });
      void ask<FoundBankLines>(
        `/api/scans/${encodeURIComponent(front)}/bank-lines?q=${encodeURIComponent(q)}${forCopy ? "&taken=1" : ""}`,
        (found) => tell({ type: "found", n, found }),
        (refused) => tell({ type: "search-failed", n, ...refused }),
      );
    }, afterMs);
    return () => clearTimeout(timer);
  }, [front, q, afterMs, forCopy, dispatch, newest]);
  const { year, key } = offer ?? {};
  useEffect(() => {
    if (front === null || key === undefined) return;
    const n = ++newest.current;
    const tell = (action: LineAction) => dispatch({ type: "lines", scan: front, action });
    tell({ type: "offer-asked", n });
    void ask<LineOffer>(
      `/api/scans/${encodeURIComponent(front)}/offer?year=${year}&key=${encodeURIComponent(key)}`,
      (answer) => tell({ type: "offered", n, answer }),
      (refused) => tell({ type: "offer-failed", n, ...refused }),
    );
  }, [front, year, key, dispatch, newest]);

  // What filing it on the Cash tab would do: once when its card opens, and again once the typing stops.
  const { scan: onCash, key: values, afterMs: cashAfterMs } = cashAsk(state) ?? {};
  useEffect(() => {
    if (onCash === undefined || values === undefined) return;
    const timer = setTimeout(() => {
      const n = ++newest.current;
      const tell = (action: CashAction) => dispatch({ type: "cash", scan: onCash, action });
      tell({ type: "asked", n, key: values });
      void ask<CashPreview>(
        `/api/scans/${encodeURIComponent(onCash)}/cash/preview`,
        (preview) => tell({ type: "previewed", n, preview }),
        (refused) => tell({ type: "failed", n, ...refused }),
        JSON.parse(values),
      );
    }, cashAfterMs);
    return () => clearTimeout(timer);
  }, [onCash, values, cashAfterMs, dispatch, newest]);

  const justUp = state.stands === state.queue[0] ? undefined : state.queue[0];
  useEffect(() => {
    if (justUp === undefined) return;
    const timer = setTimeout(() => dispatch({ type: "stands", scan: justUp }), TOO_SOON_MS);
    return () => clearTimeout(timer);
  }, [justUp, dispatch]);

  const { runIsGoing } = held;
  // Two clicks can come before the screen is drawn again: the line takes the receipt once.
  const join = (saves: ToSave | null) => {
    if (saves !== null) dispatch({ type: "joined", n: ++newest.current, saves, runIsGoing, undoing });
  };

  // The line says which one goes: it is another object each time one is to be sent.
  const { going } = state.line;
  const lastSent = useRef<Saving | null>(null);
  useEffect(() => {
    if (going === null || going === lastSent.current) return;
    lastSent.current = going;
    void sent(going).then((answer) => {
      dispatch({ type: "answered", n: going.n, answer });
      // A run that was in the way shows its banner now, and not at the next look at the lock.
      if (answer.is === "run") void refresh();
    });
  }, [going, dispatch, refresh]);

  const { type: goesOn, ms: afterPause } = lineGoesOn(state, held) ?? {};
  useEffect(() => {
    if (goesOn === undefined) return;
    const timer = setTimeout(() => dispatch({ type: goesOn }), afterPause);
    return () => clearTimeout(timer);
  }, [goesOn, afterPause, dispatch]);

  const isSaving = receiptSaving(state) !== null;
  useEffect(() => {
    if (!isSaving) return;
    const asksFirst = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", asksFirst);
    return () => window.removeEventListener("beforeunload", asksFirst);
  }, [isSaving]);

  const picture = useCallback(
    (scan: string, is: "shown" | "failed" | "gone") =>
      dispatch(is === "gone" ? { type: "picture-gone", scan } : { type: "picture", scan, is }),
    [dispatch],
  );
  const undo = useUndo({ ...view, undoRunSeen: false }, runs, readAgain, dispatch);
  return {
    view,
    opened,
    readAgain,
    readAhead,
    file: (scan) => join(receiptToFile(state, scan)),
    setAside: (scan, as) => join(receiptToSetAside(state, scan, as)),
    aside: (scan, action) => dispatch({ type: "aside", scan, action }),
    leaveForLater: (scan) => dispatch({ type: "later", scan }),
    takeUpLater,
    goToOther: () => dispatch({ type: "other-pile" }),
    choose: (scan, choice) => dispatch({ type: "chosen", scan, choice }),
    lines: (scan, action) => dispatch({ type: "lines", scan, action }),
    cash: (scan, action) => dispatch({ type: "cash", scan, action }),
    tryAgain: (scan) => dispatch({ type: "again", scan }),
    picture,
    undo,
    pressLine: () => dispatch({ type: "line-pressed" }),
    takeOutOfLine: (n) => dispatch({ type: "take-back", n }),
  };
}

/** Quit, which asks first while receipts are still being saved. */
export interface QuitClicks {
  question: ReturnType<typeof quitQuestion>;
  ask: () => void;
  /** Keep the App Open. */
  stay: () => void;
  /** Quit without those that wait, once the one on its way is saved. */
  leave: () => void;
}

export function useQuit({ state, dispatch }: KeptReceipts, { quit }: Pick<Lifetime, "quit">): QuitClicks {
  const isNow = quitsNow(state);
  useEffect(() => {
    if (!isNow) return;
    dispatch({ type: "quit-sent" });
    // Refused, as while a run is going: the line goes on, and the screen says why.
    void quit().then((stops) => stops || dispatch({ type: "quit-refused" }));
  }, [isNow, dispatch, quit]);
  return {
    question: quitQuestion(state),
    ask: () => (quitAsks(state) ? dispatch({ type: "quit-asked" }) : void quit()),
    stay: () => dispatch({ type: "quit-stay" }),
    leave: () => dispatch({ type: "quit-without" }),
  };
}

async function sent({ scan, body, behind }: Saving): Promise<FileAnswer> {
  try {
    const at = `/api/scans/${encodeURIComponent(scan)}`;
    const to = isOnCashTab(body) ? "cash/file" : "line" in body ? "file" : "set-aside";
    const sends: Saving["body"] = behind ? { ...body, behind } : body;
    const res = await postJson(`${at}/${to}`, sends);
    const told = (res.ok ? await res.json() : await refusal(res)) as ReceiptFiled | ReceiptNotFiled;
    return isOnCashTab(body) ? cashAnswerOf(res.status, told as CashFiled | CashNotFiled) : answerOf(res.status, told);
  } catch {
    return { is: "unheard" };
  }
}

/** Asks for its first page once more, for the answer that the picture's own request doesn't give. A refusal is no failure. */
async function whyUnseen(scan: string): Promise<Unseen> {
  try {
    const res = await fetch(pageAddress(scan, 1));
    if (res.status < 500) return { says: null };
    const { error: says, problemId } = await refusal(res);
    return { says, problemId };
  } catch {
    return { says: APP_NOT_RUNNING };
  }
}

/** A POST when there is a body. `failed` gets what the server said, with the problem it kept, if it kept one. */
async function ask<T>(
  path: string,
  read: (answer: T) => void,
  failed: (refused: { message: string; problemId?: string }) => void,
  body?: unknown,
): Promise<void> {
  try {
    const res = await (body === undefined ? fetch(path) : postJson(path, body));
    if (res.ok) return read((await res.json()) as T);
    const { error: message, problemId } = await refusal(res);
    failed({ message, problemId });
  } catch {
    failed({ message: APP_NOT_RUNNING });
  }
}
