// Opening a month of a finished year for changes and closing it again, on its page, as a pure view model: the button, the
// confirm behind it, and what came of it. Whether it is open is the server's word, read with the months. No DOM types here,
// so the tests run it on Node.

import type { FinishedYear, MonthNotOpened } from "../api";
import type { ReadFailure } from "./months-view";

export const OPEN_WORDS = {
  open: "Open for Changes",
  close: "Close Month",
  cancel: "Cancel",
  keep: "Keep It Open",
} as const;

type Step = "open" | "close";

export interface OpenState {
  /** The confirm that is open; null for none. */
  step: Step | null;
  /** Its click is on its way. */
  sending: boolean;
  /** Why the last click didn't do it. */
  failure: ReadFailure | null;
  /** What was changed since the month was opened, for the confirm to close it; null until that is read. */
  changes: string[] | null;
  /** Of the receipts filed there, how many have their file in a receipts inbox still. */
  halfFiled: number;
  /** Why it couldn't be read. The month can be closed all the same. */
  unread: string | null;
  /** It was closed here, and how many changes had been made; null for not known. */
  closed: { changes: number | null } | null;
}

export const openAtFirst: OpenState = {
  step: null,
  sending: false,
  failure: null,
  changes: null,
  halfFiled: 0,
  unread: null,
  closed: null,
};

export type OpenAction =
  | { type: "pressed"; step: Step }
  | { type: "cancelled" }
  | { type: "changes-read"; changes: string[]; halfFiled?: number }
  | { type: "changes-unread"; message: string }
  | { type: "sent" }
  | { type: "done" }
  | { type: "failed"; failure: ReadFailure };

export function openReducer(state: OpenState, action: OpenAction): OpenState {
  switch (action.type) {
    case "pressed":
      return state.sending ? state : { ...openAtFirst, step: action.step };
    case "cancelled":
      return state.sending ? state : openAtFirst;
    case "changes-read":
      return state.step === "close" ? { ...state, changes: action.changes, halfFiled: action.halfFiled ?? 0 } : state;
    case "changes-unread":
      return state.step === "close" ? { ...state, unread: action.message } : state;
    case "sent":
      return { ...state, sending: true, failure: null };
    case "done":
      return {
        ...openAtFirst,
        closed: state.step === "close" ? { changes: state.changes?.length ?? null } : null,
      };
    case "failed":
      return { ...state, sending: false, failure: action.failure };
  }
}

/** What a refused click says. */
export const notOpenedAs = ({ error: message, problemId }: MonthNotOpened): ReadFailure => ({ message, problemId });

export const OPEN_UNANSWERED: ReadFailure = {
  message: "The app didn't answer, so it isn't known whether this was done. Read the page again.",
};

export interface OpenStepView {
  title: string;
  says: string[];
  /** Under the sentences, once it is read: each change. */
  changes: string[];
  /** What is better finished before the month is closed. */
  first: string | null;
  /** After them. */
  then: string | null;
  confirm: string;
  cancel: string;
  /** A click does nothing for now, but the buttons keep the focus. */
  sending: boolean;
  /** Why it can't be confirmed now. */
  why: string | null;
}

export interface OpenMonthView {
  /** What came of the last click. */
  alert: ReadFailure | null;
  result: string | null;
  /** Null while its confirm is open. */
  button: { step: Step; label: string; why: string | null; note: string | null } | null;
  step: OpenStepView | null;
}

/** `held`: why no click may change anything now. Null for a year whose months can't be opened. */
export function openMonthView(
  { year, canOpen, opened }: FinishedYear,
  month: { key: string; name: string },
  state: OpenState,
  held: string | null,
): OpenMonthView | null {
  if (!canOpen) return null;
  const { failure: alert, closed, step } = state;
  const isOpen = opened?.key === month.key;
  const result = closed === null || isOpen ? null : closedWords(month.name, closed.changes);
  // The month was opened or closed elsewhere since the confirm was opened: that one is then for nothing.
  if (step !== null && isOpen === (step === "close"))
    return { alert, result, button: null, step: stepView(step, month.name, state, held) };
  const other = opened !== null && !isOpen ? `${opened.name} is open for changes. Close it first.` : null;
  const button = isOpen
    ? { step: "close" as const, label: OPEN_WORDS.close, note: "Select a bank line to change it." }
    : { step: "open" as const, label: OPEN_WORDS.open, note: null };
  const why = held ?? other;
  const unavailable = why === null ? null : `${button.label} is unavailable. ${why}`;
  return {
    alert,
    result,
    button: { ...button, note: why === null ? button.note : null, why: unavailable },
    step: null,
  };

  function stepView(step: Step, name: string, now: OpenState, held: string | null): OpenStepView {
    const common = {
      sending: now.sending,
      why:
        held === null || now.sending
          ? null
          : `${step === "open" ? OPEN_WORDS.open : OPEN_WORDS.close} is unavailable. ${held}`,
    };
    if (step === "open")
      return {
        ...common,
        title: `Open ${name} for changes?`,
        says: [
          "You can then change the Category and tag of its bank lines, file a receipt on a line that has none, and undo those changes. No run and no bank import goes into it.",
          `It stays open until somebody closes it. The rest of ${year} stays finished.`,
          "The finance contact may have read this month already. When you close it, the app lists what changed, so that you can tell them.",
        ],
        changes: [],
        first: null,
        then: null,
        confirm: OPEN_WORDS.open,
        cancel: OPEN_WORDS.cancel,
      };
    const { changes, unread } = now;
    return {
      ...common,
      title: `Close ${name}?`,
      says: [
        unread !== null
          ? `What was changed since it was opened can't be shown. ${unread}`
          : changes === null
            ? "Looking at what was changed..."
            : changes.length === 0
              ? "Nothing was changed since it was opened."
              : "Changed since it was opened:",
      ],
      changes: changes ?? [],
      first: now.halfFiled === 0 ? null : halfFiledWords(now.halfFiled),
      then:
        changes?.length === 0
          ? null
          : `If the finance contact has read ${name} already, tell them what changed. The app doesn't send them anything.`,
      confirm: OPEN_WORDS.close,
      cancel: OPEN_WORDS.keep,
    };
  }
}

/** Once the month is closed, the receipt's page no longer knows that a line has it. */
const halfFiledWords = (n: number): string =>
  n === 1
    ? "1 receipt is on its bank line, but its file is still in the receipts inbox. Finish it on the Receipts page before you close the month."
    : `${n} receipts are on their bank lines, but their files are still in the receipts inbox. Finish them on the Receipts page before you close the month.`;

function closedWords(name: string, changes: number | null): string {
  const closed = `${name} is closed.`;
  if (changes === 0) return `${closed} Nothing was changed.`;
  if (changes === null) return `${closed} The Runs page shows each change.`;
  return `${closed} ${changes} ${changes === 1 ? "change was" : "changes were"} made. The Runs page shows ${changes === 1 ? "it" : "each"}.`;
}

/** At the top of Months, for each month that is open: nothing else reminds the admin to close it. */
export function openNotices(years: readonly FinishedYear[]): { key: string; says: string; go: string }[] {
  return years.flatMap(({ opened }) =>
    opened === null
      ? []
      : [
          {
            key: opened.key,
            says: `${opened.name} is open for changes. ${openedWords(opened)}`,
            go: `Go to ${opened.name}`,
          },
        ],
  );
}

/** "Opened by Demo Admin on 12.01.2027." with what is known of it. */
export function openedWords({ on, by }: NonNullable<FinishedYear["opened"]>): string {
  const said = [...(by === "" ? [] : [`by ${by}`]), ...(on === null ? [] : [`on ${on}`])].join(" ");
  return said === "" ? "" : `Opened ${said}.`;
}
