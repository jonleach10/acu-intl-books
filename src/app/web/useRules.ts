// The Rules page's side of /api/rules: reads the list, asks what a change would fill, and sends a change, only on a click.
// What to draw, what to ask and what to send come from rules-view.ts and rule-form.ts.
//
// The shell keeps the state (`useKeptRules`), as it keeps the bank lines' (useLineForm.ts): a save that was sent is
// answered whether or not the page is open by then, and what is typed stays there.

import { type Dispatch, type RefObject, useCallback, useEffect, useMemo, useReducer, useRef } from "react";
import type { RulePreview, RuleRefused, RuleSaveBody, RuleSaved, RulesView } from "../api";
import type { FieldAction } from "./choice-field";
import { readsAfterUndo } from "./click-undo";
import { CLICK_GOING } from "./clicks";
import { APP_NOT_RUNNING, postJson, refusal } from "./http";
import type { RuleList } from "./rule-columns";
import {
  lookedAs,
  noRules,
  readsAfterSave,
  ruleLooks,
  type RulesAction,
  ruleSends,
  rulesReducer,
  type RulesState,
  type RuleTask,
  ruleUndoes,
  type SaveAnswer,
  savedAs,
  saveUnanswered,
} from "./rule-form";
import { rulesPage, type RulesPageView } from "./rules-view";
import { sendUndo } from "./send-undo";
import type { StuckPanelLinks } from "./useStuck";
import type { Runs } from "./useRuns";

/** What was read, typed and saved, for as long as the app's window is open. */
export interface KeptRules {
  state: RulesState;
  dispatch: Dispatch<RulesAction>;
  /** The newest question or save, by number. */
  newest: RefObject<number>;
}

export function useKeptRules(): KeptRules {
  const [state, dispatch] = useReducer(rulesReducer, noRules);
  const newest = useRef(0);
  return useMemo(() => ({ state, dispatch, newest }), [state]);
}

export interface RuleClicks {
  /** For each way to Report a Problem. */
  links: StuckPanelLinks;
  page: RulesPageView;
  focus: RulesState["focus"];
  read: () => void;
  choose: (list: RuleList) => void;
  search: (text: string) => void;
  showToFix: (only: boolean) => void;
  open: (key: string, task: RuleTask) => void;
  cancel: (key: string) => void;
  type: (key: string, column: string, text: string) => void;
  /** Something was done in a field with a list. */
  act: (key: string, column: string, act: FieldAction) => void;
  /** The focus left a field. */
  left: (key: string) => void;
  /** What to ask of the open form, and how soon. */
  looks: (key: string) => ReturnType<typeof ruleLooks>;
  look: (key: string, of: string) => void;
  lookAgain: (key: string) => void;
  /** The form's button, or Try Again on a save that isn't finished. */
  save: (key: string) => void;
  /** Undo..., which only looks, or the open undo's button. */
  undo: (key: string) => void;
  cancelUndo: (key: string) => void;
  putAway: (key: string) => void;
  /** The list on screen; null once the page isn't. */
  pageShown: (list: RuleList | null) => void;
}

interface Around {
  months: { readAgain: () => void };
  /** Why nothing can be saved now. */
  held: string | null;
  refresh: Runs["refresh"];
  links: StuckPanelLinks;
}

export function useRules({ state, dispatch, newest }: KeptRules, { months, held, refresh, links }: Around): RuleClicks {
  /** Reads the list. The caller shows it, so that it can come with an answer. */
  const readList = useCallback(async (): Promise<{ view: RulesView | null; show: () => void }> => {
    const n = ++newest.current;
    dispatch({ type: "read-sent", n });
    const failed = (message: string, problemId?: string) => ({
      view: null,
      show: () => dispatch({ type: "read-failed", n, message, problemId }),
    });
    try {
      const res = await fetch("/api/rules");
      if (!res.ok) {
        const { error, problemId } = await refusal(res);
        return failed(error, problemId);
      }
      const view = (await res.json()) as RulesView;
      return { view, show: () => dispatch({ type: "read-shown", n, view }) };
    } catch {
      return failed(APP_NOT_RUNNING);
    }
  }, [dispatch, newest]);
  const read = useCallback(() => void readList().then(({ show }) => show()), [readList]);

  // What was refused for a run, or couldn't be looked at while Settings needed fixing, can be again. A click that ends is
  // no such thing: what it was refused for has only just been said.
  const stopped = held !== null && held !== CLICK_GOING;
  useEffect(() => {
    if (!stopped) dispatch({ type: "looks-over" });
  }, [stopped, dispatch]);

  const look = useCallback(
    async (key: string, of: string) => {
      const n = ++newest.current;
      dispatch({ type: "look-sent", key, n, of });
      try {
        const res = await postJson("/api/rules/preview", JSON.parse(of));
        const body = (res.ok ? await res.json() : await refusal(res)) as RulePreview | RuleRefused;
        const answer = lookedAs(body);
        dispatch({ type: "look-answered", key, n, answer });
        if (answer.rule === null) read();
      } catch {
        dispatch({ type: "look-answered", key, n, answer: { end: { is: "failed", message: APP_NOT_RUNNING } } });
      }
    },
    [dispatch, newest, read],
  );

  /** Reads again what an answer may have changed, and shows the list and the answer at once. */
  const after = async (
    again: { rules: boolean; months: boolean; lock: boolean },
    tell: (view: RulesView | null) => void,
  ): Promise<void> => {
    const list = again.rules ? await readList() : null;
    tell(list?.view ?? null);
    list?.show();
    if (again.lock) await refresh();
    if (again.months) months.readAgain();
  };
  const save = async (key: string): Promise<void> => {
    const toSend = ruleSends(state, key, held);
    if (toSend === null) return;
    const n = ++newest.current;
    dispatch({ type: "sent", save: { ...toSend.save, n } });
    const answer = await sent(toSend.body);
    await after(readsAfterSave(answer), (view) => dispatch({ type: "answered", n, answer, view }));
  };
  const undo = async (key: string): Promise<void> => {
    const toSend = ruleUndoes(state, key, held);
    if (toSend === null) return;
    const { send, confirms } = toSend;
    const n = ++newest.current;
    dispatch({ type: "undo-sent", key, n, confirms });
    const answer = await sendUndo(send, "rule");
    const { months: changed, lock } = readsAfterUndo(answer);
    const again = { rules: confirms && changed, months: confirms && changed, lock: confirms && lock };
    await after(again, (view) => dispatch({ type: "undo-answered", n, answer, view }));
  };
  const pageShown = useCallback(
    (list: RuleList | null) => dispatch({ type: "page-shown", page: list === null ? null : { month: list } }),
    [dispatch],
  );

  return {
    links,
    page: rulesPage(state, held),
    focus: state.focus,
    read,
    choose: (list) => dispatch({ type: "list-chosen", list }),
    search: (text) => dispatch({ type: "searched", text }),
    showToFix: (only) => dispatch({ type: "to-fix", only }),
    open: (key, task) => dispatch({ type: "opened", key, task }),
    cancel: (key) => dispatch({ type: "cancelled", key }),
    type: (key, column, text) => dispatch({ type: "typed", key, column, text }),
    act: (key, column, act) => dispatch({ type: "chosen", key, column, act }),
    left: (key) => dispatch({ type: "left", key }),
    looks: (key) => ruleLooks(state, key),
    look: useCallback((key: string, of: string) => void look(key, of), [look]),
    lookAgain: (key) => dispatch({ type: "look-again", key }),
    save: (key) => void save(key),
    undo: (key) => void undo(key),
    cancelUndo: (key) => dispatch({ type: "undo-cancelled", key }),
    putAway: (key) => dispatch({ type: "put-away", key }),
    pageShown,
  };
}

async function sent(body: RuleSaveBody): Promise<SaveAnswer> {
  try {
    const res = await postJson("/api/rules/change", body);
    return savedAs(res.status, (res.ok ? await res.json() : await refusal(res)) as RuleSaved | RuleRefused);
  } catch {
    return saveUnanswered;
  }
}
