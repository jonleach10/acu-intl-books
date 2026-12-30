// The screens' side of a rule offer: looks for one once a line's save is in, counts its bank lines again as the admin
// types, and sends taking it, stopping offers and the undo, each only on a click. What to draw, what to send and what to
// read again come from offer-view.ts.
//
// The shell keeps the state with the bank lines' (useLineForm.ts), which is where an offer comes from and what a rule
// changes: a click that was sent is answered whether or not its page is open by then.

import { type Dispatch, type RefObject, useCallback, useMemo, useReducer } from "react";
import type { OfferRefused, OfferTaken, RuleOfferAnswer } from "../api";
import { readsAfterUndo } from "./click-undo";
import { APP_NOT_RUNNING, postJson, refusal } from "./http";
import { type LinesState, offerStands } from "./line-form";
import {
  type OfferedOn,
  type OfferAction,
  type OfferAnswer,
  offerAsks,
  type OfferField,
  offerLooks,
  type OfferNow,
  offerReducer,
  offersApart,
  offerSends,
  type OfferSide,
  type OfferState,
  offerUndoes,
  offerView,
  type OfferView,
  noOffer,
  type PressSend,
  pressUnanswered,
  readsAfterPress,
  readsAgain,
  takenAs,
} from "./offer-view";
import { sendUndo } from "./send-undo";

/** The offer and what became of it, for as long as the app's window is open. */
export interface KeptOffer {
  state: OfferState;
  dispatch: Dispatch<OfferAction>;
}

export function useKeptOffer(): KeptOffer {
  const [state, dispatch] = useReducer(offerReducer, noOffer);
  return useMemo(() => ({ state, dispatch }), [state]);
}

export interface OfferClicks {
  /** Looks for the rule that a line's save may be worth, once that is in. */
  find: (on: OfferedOn) => void;
  /** Opens one that came while the admin was typing beside it. */
  show: (key: string) => void;
  view: (key: string) => OfferView;
  /** The presses to tell of at the top of a page. */
  apart: (at: Parameters<typeof offersApart>[1]) => ReturnType<typeof offersApart>;
  putAway: (key: string) => void;
  type: (key: string, field: OfferField, text: string) => void;
  side: (key: string, side: OfferSide) => void;
  /** Opens or closes one of the offer's folds, by its name (`MATCH_FOLD`, or a group's heading). */
  fold: (key: string, fold: string) => void;
  /** What to ask about the fields as they are, and how soon. */
  looks: (key: string) => ReturnType<typeof offerLooks>;
  look: (key: string, path: string, of: string) => void;
  lookAgain: (key: string) => void;
  /** Add Rule or Change Rule, or Try Again on one that isn't finished. */
  take: (key: string) => void;
  skip: (key: string) => void;
  stop: (key: string) => void;
  readAgain: (key: string) => void;
  /** Undo..., which only looks, or the open undo's button. */
  undo: (key: string) => void;
  cancelUndo: (key: string) => void;
}

interface Around {
  /** The newest question or click on a bank line, by number: an offer's are counted with them. */
  newest: RefObject<number>;
  lines: LinesState;
  /** Why nothing can be saved now. */
  held: string | null;
  readAfter: (key: string, again: ReturnType<typeof readsAfterPress>) => Promise<void>;
}

export function useOffer({ state, dispatch }: KeptOffer, { newest, lines, held, readAfter }: Around): OfferClicks {
  const stands = (key: string) => offerStands(lines, key, state.lines[key]?.on.set ?? {});
  const nowOf = (key: string): OfferNow => ({ held, stands: stands(key) });

  /** Not a click: it only reads, so nothing waits for it, and nothing holds it back. */
  const find = async (on: OfferedOn, isAgain: boolean): Promise<void> => {
    const asks = offerAsks(on);
    if (asks === null) return;
    const { key } = on;
    const n = ++newest.current;
    dispatch({ type: "asked", on, n, isAgain });
    try {
      const res = await postJson(asks.path, asks.body);
      if (!res.ok) {
        const { error: message, problemId } = await refusal(res);
        return dispatch({ type: "not-found", key, n, message, problemId });
      }
      const answer = (await res.json()) as RuleOfferAnswer;
      dispatch({ type: "found", key, n, answer, isTyping: isTypingBeside() });
    } catch {
      dispatch({ type: "not-found", key, n, message: APP_NOT_RUNNING });
    }
  };

  const look = useCallback(
    async (key: string, path: string, of: string) => {
      const n = ++newest.current;
      dispatch({ type: "look-sent", key, n, of });
      try {
        const res = await postJson(path, JSON.parse(of));
        if (res.ok) return dispatch({ type: "look-shown", key, n, answer: (await res.json()) as RuleOfferAnswer });
        const { error: message } = await refusal(res);
        dispatch({ type: "look-failed", key, n, message, ended: res.status === 410 });
      } catch {
        dispatch({ type: "look-failed", key, n, message: APP_NOT_RUNNING, ended: false });
      }
    },
    [dispatch, newest],
  );

  const send = async (press: PressSend | null): Promise<void> => {
    if (press === null) return;
    const n = ++newest.current;
    dispatch({ type: "sent", press: { ...press, n } });
    const answer = await sent(press);
    dispatch({ type: "answered", n, answer });
    await readAfter(press.id, readsAfterPress(press, answer));
  };
  const undo = async (key: string): Promise<void> => {
    const toSend = offerUndoes(state, key, held);
    if (toSend === null) return;
    const { send, confirms } = toSend;
    const n = ++newest.current;
    dispatch({ type: "undo-sent", key, n, confirms });
    const answer = await sendUndo(send, "rule");
    dispatch({ type: "undo-answered", n, answer });
    if (confirms) await readAfter(key, readsAfterUndo(answer));
  };

  return {
    find: (on) => void find(on, false),
    show: (key) => dispatch({ type: "shown", key }),
    view: (key) => offerView(state, key, nowOf(key)),
    apart: (at) => offersApart(state, at),
    putAway: (key) => dispatch({ type: "put-away", key }),
    type: (key, field, text) => dispatch({ type: "typed", key, field, text }),
    side: (key, side) => dispatch({ type: "side", key, side }),
    fold: (key, fold) => dispatch({ type: "fold", key, fold }),
    looks: (key) => offerLooks(state, key, stands(key)),
    look: useCallback((key: string, path: string, of: string) => void look(key, path, of), [look]),
    lookAgain: (key) => dispatch({ type: "look-again", key }),
    take: (key) => void send(offerSends(state, key, "take", nowOf(key))),
    skip: (key) => dispatch({ type: "skipped", key }),
    stop: (key) => void send(offerSends(state, key, "stop", nowOf(key))),
    readAgain: (key) => {
      const on = readsAgain(state, key, nowOf(key));
      if (on !== null) void find(on, true);
    },
    undo: (key) => void undo(key),
    cancelUndo: (key) => dispatch({ type: "undo-cancelled", key }),
  };
}

async function sent(press: PressSend): Promise<OfferAnswer> {
  try {
    const res = await postJson(press.send.path, press.send.body);
    return takenAs(press, res.status, (res.ok ? await res.json() : await refusal(res)) as OfferTaken | OfferRefused);
  } catch {
    return pressUnanswered;
  }
}

/**
 * The admin is typing in a field that isn't a bank line's form, such as why an item is dismissed. An offer that opens would
 * move it: the form's own fields stand above the offer.
 */
function isTypingBeside(): boolean {
  const at = page.document.activeElement;
  return at !== null && at.matches("input, textarea") && at.closest(".line-form__and-offer") === null;
}

/** What this needs of the page, by hand: the tests' helpers import this file's types where there are none of the DOM's. */
const page = globalThis as unknown as {
  document: { activeElement: { matches(selector: string): boolean; closest(selector: string): unknown } | null };
};
