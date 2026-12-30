// The Cash page, pure: every month with cash, newest first, with its state in words, and what it is made of once it is open,
// from the same parts as the month's own cash row (cash-view.ts). A month that is balanced has one quiet line. No DOM types
// here, so the tests run it on Node.

import type { ItemView, MonthsView, MonthState } from "../api";
import type { CashOpened } from "./cash-view";
import { type ItemWords, rowItemWords, tagOf } from "./item-view";
import type { MonthsRead } from "./months-view";

export const CASH_PAGE_WORDS = {
  title: "Cash",
  months: "Months",
  loading: "Loading cash...",
  readAgain: "Read Again",
  none: "No cash to show. Cash is counted from the Cash tab in the finance sheet.",
  /** In a month in which cash was only spent. */
  onlySpent: "No cash was withdrawn in this month. What was spent in it is cash from another month.",
} as const;

export interface CashMonthRow {
  /** The month, "2026-10". */
  key: string;
  name: string;
  /** `tint` is null for one that is balanced: it needs nothing, so it stands out by nothing. */
  state: { label: string; tint: MonthState | null };
  /** What is wrong, in one sentence, and from when it needs the admin. Once it is open, only from when. */
  says: string | null;
  /** The label the admin gave it; null once it is open, where its item says it. */
  tag: string | null;
  open: boolean;
  /** Its item, for what can be done with it. */
  item: { id: string | null; name: string; words: ItemWords } | null;
  /** The month whose page the item is on. */
  page: string | null;
  cash: CashOpened;
  /** What to say of a balanced month that has no withdrawal to show. */
  note: string | null;
}

export interface CashPageView {
  lede: string;
  /** What isn't here: labels and receipts, and a year's cash. */
  missing: string[];
  rows: CashMonthRow[];
}

/** `open`: the month that is open, by its key. */
export function cashPage({ sheet, readOn, items, cash }: MonthsView, open: string | null): CashPageView {
  const itemOf = new Map(items.open.flatMap((item) => (item.cash === null ? [] : [[item.cash.of, item] as const])));
  return {
    lede: `What was withdrawn in each month and what used it, on the ${sheet}, read on ${readOn}. A payment uses the oldest cash first.`,
    missing: [...(items.missing === null ? [] : [items.missing]), ...(cash.noTab ?? [])],
    rows: cash.months.flatMap(({ key, name, balanced }): CashMonthRow[] => {
      const isOpen = key === open;
      const item = itemOf.get(key);
      if (balanced === null)
        return item === undefined ? [] : [openRow(item, { key, name, open: isOpen }, cash.receipts)];
      return [
        {
          ...{
            key,
            name,
            open: isOpen,
            state: { label: "Balanced", tint: null },
            says: null,
            tag: null,
            item: null,
            page: null,
          },
          // No receipt that waits can use its cash: all of it is used.
          cash: { parts: balanced, receipts: [] },
          note: balanced.withdrawals.length === 0 ? CASH_PAGE_WORDS.onlySpent : null,
        },
      ];
    }),
  };
}

function openRow(
  item: ItemView,
  of: Pick<CashMonthRow, "key" | "name" | "open">,
  receipts: CashOpened["receipts"],
): CashMonthRow {
  const { id, what, waits, says, month, label } = item;
  return {
    ...of,
    state: waits === null ? { label: "Needs You", tint: "needs-you" } : { label: "Waiting", tint: "waiting" },
    says: [!of.open && says[0], waits && `${waits}.`].filter(Boolean).join(" ") || null,
    tag: of.open ? null : tagOf(label),
    item: { id, name: what, words: rowItemWords(item) },
    page: month?.key ?? null,
    cash: { parts: item.cash!, receipts },
    note: null,
  };
}

/** A month's cash as an item, and the month whose page it is on, where what came of a click on it is kept. */
export interface CashItem {
  id: string;
  page: string | null;
}

function itemOfRow({ item, page }: CashMonthRow): CashItem[] {
  return item === null || item.id === null ? [] : [{ id: item.id, page }];
}

/** The open month's item, whose result goes when it is closed; null when there is none. */
export function openedItem({ rows }: CashPageView): CashItem | null {
  return rows.filter((row) => row.open).flatMap(itemOfRow)[0] ?? null;
}

/**
 * The items whose clicks this page tells of by itself while they aren't open: its months' own, and those it had when a
 * month was opened (`seen`), since one that is over by now has no month here any more.
 */
export function cashItems({ rows }: CashPageView, seen: readonly CashItem[]): CashItem[] {
  return [...new Map([...seen, ...rows.flatMap(itemOfRow)].map((item) => [item.id, item])).values()];
}

/** How many months' cash needs the admin, beside Cash in the sidebar; null when none does, or nothing was read. */
export function cashCount(read: MonthsRead): { shown: string; said: string } | null {
  if (read.state !== "shown") return null;
  const n = read.view.items.open.filter((item) => item.cash !== null && item.state === "needs-you").length;
  if (n === 0) return null;
  return { shown: String(n), said: n === 1 ? "1 month's cash needs you" : `${n} months' cash needs you` };
}
