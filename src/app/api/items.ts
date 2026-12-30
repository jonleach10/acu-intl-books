// The needs-attention list's types: what GET /api/months gives of it, one item, and a month's closed items. Re-exported
// by src/app/api.ts. Every text is ready to show, but an `id`, a `key` and a `position`, which are never shown.

import type { CashParts } from "./cash";
import type { UndoPreview } from "./undo";

export type ItemState = "waiting" | "needs-you";

export interface ItemMonth {
  year: number;
  month: number;
  /** "2026-10", for the address. */
  key: string;
  /** "October 2026". */
  name: string;
}

/** A bank line or a Cash tab line in words. A date or amount that can't be read shows as the cell has it. */
export interface LineWords {
  /** The tab it's on, by title: "(10) October 2026", or the Cash tab's as it was read. */
  tab: string;
  date: string;
  vendor: string;
  /** Money in has a "+" before it. */
  amount: string;
}

/** A month tab's bank line, as the sheet has it now. */
export interface BankLineWords extends LineWords {
  /** The line as a key names it, so an item that names bank lines finds its own. Null when it can't be named. */
  key: string | null;
  /** "" when it has none. */
  category: string;
}

/** The bank line an item is on. */
export interface ItemBankLine extends BankLineWords {
  /** Its place among the tab's bank lines, from 1: the sheet's order. Not a row number, and not to be shown. */
  position: number;
  missingReceipt: boolean;
  /** While its missing receipt may still come: "Needs you from 17.11.2026". Null once it needs the admin, or with none missing. */
  receiptWaits: string | null;
  noCategory: boolean;
}

export interface ItemCash extends CashParts {
  /** The amount its first sentence is about; "" when that is about amounts that can't be read. */
  amount: string;
  /** The month whose cash it is, "2026-10", as `CashMonth.key` has it. Its page may be another month's, with a tab. */
  of: string;
}

/** Another item on the same bank line. */
export interface OtherItem {
  /** As an item's own ID. */
  id: string | null;
  kind: number;
  kindName: string;
}

/** A bank line an item names. */
export interface NamedLine {
  /** The line as `BankLineWords.key` has it, to find it on its month. */
  key: string;
  /** From the name alone, for one that is in another month or gone: "19.10.2026, €61.35, November 2026". */
  what: string;
}

/** An open item. */
export interface ItemView {
  /** For its address and its actions. Null when it can't be named: a bank line with no readable date or amount, cash with an impossible year, or a line this version doesn't know. */
  id: string | null;
  /** Null for a line this version doesn't know. */
  kind: number | null;
  kindName: string;
  /** What it's about: a bank line, a receipt's file, a month's cash or a grant of access. Null when not known. */
  about: "row" | "file" | "month" | "permission" | null;
  state: ItemState;
  /** The month whose page it's on; null for one in no month. */
  month: ItemMonth | null;
  /** Its name: "Example Books, 03.10.2026, €24.90, October 2026". */
  what: string;
  /** Where it is, in words: a tab's title, or what the run that added it wrote. */
  where: string;
  /** Null when it's on no bank line, or its bank line is gone. */
  line: ItemBankLine | null;
  /** Only for unaccounted cash. */
  cash: ItemCash | null;
  /** Sentences about it, in the order to show them. */
  says: string[];
  /** While it waits: the day it needs the admin, "17.11.2026". */
  needsYouOn: string | null;
  /** While it waits: "Needs you from 17.11.2026". */
  waits: string | null;
  /** "" when it has none. It changes no state. */
  label: string;
  /** The other items on its bank line, most specific first, for "Also on this bank line". */
  also: OtherItem[];
  /**
   * The bank lines a loose receipt names: a `choice` of those it may belong to, or filled ones whose receipt it may be a
   * `copy` of. Null when it names none.
   */
  names: { as: "choice" | "copy"; lines: NamedLine[] } | null;
  /** What its kind keeps with it, for the kind's own panel; null when the kind keeps nothing this version knows. */
  holds: object | null;
}

/** An item that is over, as its newest line has it. */
export interface ClosedItemView {
  id: string | null;
  kind: number | null;
  kindName: string;
  state: "closed" | "dismissed";
  month: ItemMonth | null;
  what: string;
  where: string;
  /** "15.11.2026 at 08:40"; "" when its time can't be read. */
  closedAt: string;
  /** The person, or "A run"; "" when not known. */
  closedBy: string;
  how: string;
  /** Why the admin dismissed it; "" for a closed one. */
  because: string;
  label: string;
}

export interface ItemCounts {
  /** Items that need the admin. */
  needsYou: number;
  waiting: number;
}

/** What is left before a month is done. */
export interface MonthItems extends ItemCounts {
  /** "2026-10". */
  month: string;
  /** The IDs of its open items that don't count: old receipts with no bank line, which don't hold the month open. */
  apart: string[];
}

/** The open items of every month, in GET /api/months. Its counts are items; a month's tiles count bank lines. */
export interface ItemsView extends ItemCounts {
  /** In the order to show them. A month's page shows those whose `month.key` is its own. */
  open: ItemView[];
  /** Each month tab's own, newest first. */
  months: MonthItems[];
  /** "1 item is in no month, so no month's page lists it."; null when each is in a month. */
  noMonth: string | null;
  /** Why the items that runs added aren't in the list, in one sentence; null when they are. */
  missing: string | null;
  /** Some may be open that couldn't be read, so no month without items is known to be done. */
  unread: boolean;
}

/** GET /api/items/:id. 404 when it is no longer open, and was never closed. */
export interface ItemDetail {
  /** Open while its state is "waiting" or "needs-you". One that is closed or dismissed is given as it ended. */
  item: ItemView | ClosedItemView;
  /** The labels to choose from. */
  labels: string[];
  /** What can be done with it. A run that is going, or Settings to fix, isn't counted here: GET /api/lock says so. */
  offers: { label: boolean; dismiss: boolean; reopen: boolean };
  /** Why part of an open item may be missing, in one sentence; null when nothing is. */
  missing: string | null;
  /** Stands for all that `item` shows. An action sends it back, so one meant for something else isn't carried out. */
  seen: string;
}

/** What each of the three actions takes: the `seen` of the ItemDetail on the screen. */
interface ItemAsSeen {
  seen: string;
}

/** What POST /api/items/:id/label takes: a label from the item's `labels`, or "" to take it off. */
export interface LabelBody extends ItemAsSeen {
  label: string;
}

/** What POST /api/items/:id/dismiss takes. */
export interface DismissBody extends ItemAsSeen {
  because: string;
}

/**
 * What POST /api/items/:id/reopen takes. An item that a change closed reopens by undoing that change, which can be a whole
 * filing: without `digest` nothing is done, and the answer is a 409 whose `undo` shows it. Its digest confirms it.
 */
export interface ReopenBody extends ItemAsSeen {
  digest?: string;
}

/** Any of the three, done. */
export interface ItemSaved {
  saved: true;
  /**
   * Only for an item that a change closed, which reopens by undoing that change: what Google was asked to put back and
   * didn't show afterwards, in words. Absent when all of it is back.
   */
  missed?: string[];
}

/**
 * Any of the three, not done. 409: the item isn't as the screen showed it, and `item` is how it is now, null when it is
 * gone, and left out when it couldn't be read again. 409 with no `item`: a run is going, or a change closed the item, and
 * `undo` is what reopening it puts back, absent when that can't be undone. 404: it is gone. 422: Settings need fixing, or
 * it can't be done to this item. 502: something failed, and the sentence says whether part of it may be saved.
 */
export interface ItemRefused {
  error: string;
  item?: ItemDetail | null;
  undo?: UndoPreview;
  /** When it failed: the problem that was kept, as Refused has it. No refusal has one. */
  problemId?: string;
  /** Only when a run is going: the refusal is over once that run is. */
  runGoing?: true;
}

/** GET /api/items/closed?month=2026-10: the month's closed and dismissed items, newest first. */
export interface ClosedItemsView {
  /** "October 2026". */
  month: string;
  closed: ClosedItemView[];
}
