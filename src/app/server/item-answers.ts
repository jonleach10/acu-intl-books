// What the app answers about needs-attention items, made from the list's planner (items.ts): the list with the months,
// one item, and a month's closed items. Only what a screen may have goes in: the planner's own status has row numbers,
// and what a line holds may be text this version can't check. Reads only.

import type { ClosedItemsView, ItemDetail, ItemsView, ItemView } from "../api";
import { fingerprintOf, keyTextOf, parseKey } from "../../shared/items/key";
import { KINDS } from "../../shared/items/kinds";
import { newestByKey, stateOf, type YearMonth } from "../../shared/items/line";
import { countsOf, inMonth, type Item, type ItemsInput, type ItemsPlan, ownMonth, planItems } from "./items";
import { tabMonthOf } from "./month-status";
import { dayOf, readTabs, type SheetReads } from "./month-tabs";
import { monthAndYear, monthKey } from "./month-words";
import type { StoredItems } from "./stored-items";

export const ITEM_PARTLY_READ = "The tool spreadsheet can't be read, so part of this item may be missing.";

/** Every month's open items and their counts. `stored` says why the stored ones aren't among them. */
export function itemsView(plan: ItemsPlan, stored: Pick<StoredItems, "missing" | "unread">): ItemsView {
  const loose = plan.open.filter((i) => i.month === null).length;
  return {
    open: plan.open.map(itemView),
    needsYou: plan.needsYou,
    waiting: plan.waiting,
    months: plan.status.months.map((m) => {
      const { open } = inMonth(plan, m);
      const isApart = ({ id }: Item) => id !== null && plan.apart.has(id);
      const holding = open.filter((i) => !isApart(i));
      return { month: monthKey(m), ...countsOf(holding), apart: open.filter(isApart).map((i) => i.id!) };
    }),
    noMonth:
      loose === 0
        ? null
        : loose === 1
          ? "1 item is in no month, so no month's page lists it."
          : `${loose} items are in no month, so no month's page lists them.`,
    missing: stored.missing,
    unread: stored.unread,
  };
}

function itemView({ holds, ...item }: Item): ItemView {
  return { ...item, holds: holds.state === "read" ? holds.data : null };
}

/** How the two reads below reach the sheet, and what they need to put an item into words. */
export interface ItemReads {
  sheets: () => Promise<SheetReads>;
  stored: () => Promise<StoredItems>;
  now: Date;
  program: ItemsInput["program"];
}

/** Stored items that couldn't be read were needed for the answer. Its cause is the error; none for a tool spreadsheet that can't be used. */
export class StoredUnread extends Error {}

/**
 * One item by its ID, open or as it ended; null when there is no such item. It reads the stored items, then only the
 * tabs the item is worked out from. Throws StoredUnread when it's one a run adds and those couldn't be read.
 */
export async function readItem(reads: ItemReads, id: string, labels: readonly string[]): Promise<ItemDetail | null> {
  const text = keyTextOf(id);
  const key = text === null ? null : parseKey(text);
  if (key === null) return null;
  const spec = KINDS.get(key.kind)!;
  const { lines, missing, unread, error } = await reads.stored();
  if (spec.source === "stored") {
    if (unread) throw new StoredUnread(undefined, { cause: error });
    if (!newestByKey(lines).has(text!)) return null;
  }

  const { sheets, now, program } = reads;
  const tabs = await readTabs(await sheets(), () => [key.subject]);
  const plan = planItems({ ...tabs, lines, program, today: dayOf(now), asked: id });
  const open = plan.open.find((i) => i.id === id);
  const closed = plan.closed.find((i) => i.id === id);
  const item = open === undefined ? closed : itemView(open);
  if (item === undefined) return null;
  return {
    item,
    labels: [...labels],
    offers: {
      // A label is kept on the tab, so there has to be one that can be read.
      label: open !== undefined && missing === null && labels.length > 0,
      dismiss: open !== undefined && spec.dismissable,
      // An item that a change closed reopens by undoing that change, so its line has to name one.
      reopen:
        item.state === "dismissed" || (item.state === "closed" && (newestByKey(lines).get(text!)?.change ?? "") !== ""),
    },
    missing: unread ? ITEM_PARTLY_READ : null,
    // Letters only, so nothing in it reads as a number of anybody's.
    seen: fingerprintOf([JSON.stringify(item, shown)]),
  };
}

/** Leaves out a line's place on its tab, which no screen shows and a line put in above it changes. */
function shown(key: string, value: unknown): unknown {
  return key === "position" ? undefined : value;
}

/**
 * The items on a month's page that are closed or dismissed. A line of a live kind can be closed while its cause is back,
 * so those lines' tabs are read too; the others need only the list of tabs. Throws StoredUnread when the stored items
 * couldn't be read.
 */
export async function readClosed(reads: ItemReads, month: YearMonth): Promise<ClosedItemsView> {
  const { lines, unread, error } = await reads.stored();
  if (unread) throw new StoredUnread(undefined, { cause: error });
  if (lines.length === 0) return { month: monthAndYear(month), closed: [] };

  const { sheets, now, program } = reads;
  const live = [...newestByKey(lines).values()].filter(
    (line) => stateOf(line) !== "open" && KINDS.get(line.key.kind)!.source === "live",
  );
  const tabs = await readTabs(await sheets(), (tabMonths) =>
    live.flatMap((line) => {
      const own = ownMonth(line);
      const on = own === null ? null : tabMonthOf(tabMonths, own);
      return on !== null && monthKey(on) === monthKey(month) ? [line.key.subject] : [];
    }),
  );
  const { closed } = planItems({ ...tabs, lines, program, today: dayOf(now), month });
  return { month: monthAndYear(month), closed };
}
