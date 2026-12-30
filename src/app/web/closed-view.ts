// A month's closed and dismissed items, folded below its page, pure: what the fold shows while they are read, when they
// can't be, and each item's row. Their order, dates and words are the server's. No DOM types here, so the tests run it on
// Node.

import type { ClosedItemsView, ClosedItemView, ItemView } from "../api";
import { closedRowWords, type ItemWords } from "./item-view";
import type { PageState } from "./month-view";

/** The newest read of them. One that failed, or is on its way, keeps the list from before it. */
export interface ClosedRead {
  list: ClosedItemsView | null;
  failure: string | null;
  /** With `failure`: the problem to report. */
  problemId?: string;
}

export const notRead: ClosedRead = { list: null, failure: null };

export const CLOSED_WORDS = {
  title: "Closed Items",
  hint: "What was closed or dismissed, newest first.",
  columns: { item: "Item", when: "When", by: "By", how: "How" },
  tryAgain: "Try Again",
} as const;

export interface ClosedRow {
  key: string;
  id: string | null;
  name: string;
  /** "Closed" or "Dismissed". */
  tag: string;
  when: string;
  by: string;
  how: string;
  opened: ItemWords | null;
}

export interface ClosedView {
  open: boolean;
  loading: string | null;
  problem: string | null;
  problemId?: string;
  empty: string | null;
  rows: ClosedRow[];
}

const NOT_KNOWN = "Not known";

/**
 * `items` are the open ones as the page has them. One that was just reopened is among those before this list is read
 * again, and is never in both.
 */
export function closedView(
  { list, failure, problemId }: ClosedRead,
  { open, item }: PageState["closed"],
  items: readonly ItemView[],
): ClosedView {
  if (!open) return { open, loading: null, problem: null, empty: null, rows: [] };
  const reopened = new Set(items.flatMap((i) => i.id ?? []));
  const closed = (list?.closed ?? []).filter((c) => c.id === null || !reopened.has(c.id));
  return {
    open,
    loading: list === null && failure === null ? "Loading closed items..." : null,
    problem: failure,
    problemId,
    empty: list !== null && closed.length === 0 ? `No item of ${list.month} is closed or dismissed.` : null,
    rows: closed.map((c, i) => rowOf(c, c.id ?? `no-id-${i}`, item)),
  };
}

/** The ID of the closed item that is open on the page, if any. */
export function closedOpened({ rows }: ClosedView): string[] {
  return rows.flatMap((row) => (row.opened === null ? [] : (row.id ?? [])));
}

function rowOf(item: ClosedItemView, key: string, opened: string | null): ClosedRow {
  const { id, what, state, closedAt, closedBy, how, because } = item;
  const dismissed = state === "dismissed";
  return {
    key,
    id,
    name: what,
    tag: dismissed ? "Dismissed" : "Closed",
    when: closedAt || NOT_KNOWN,
    by: closedBy || NOT_KNOWN,
    how: (dismissed ? because : how) || NOT_KNOWN,
    opened: key === opened ? closedRowWords(item) : null,
  };
}
