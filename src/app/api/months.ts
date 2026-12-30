// The months screen's types: what GET /api/months answers, each month's bank lines among it. Re-exported by
// src/app/api.ts.

import type { FinishedYear } from "./finished-years";
import type { CashView } from "./cash";
import type { BankLineWords, ItemsView } from "./items";

/** A month's state: Done, Waiting or Needs You. */
export type MonthState = "done" | "waiting" | "needs-you";

/** The year so far, as tiles. Every string is ready to show. Counts are bank lines. */
export interface Tiles {
  /** "2026 so far". */
  scope: string;
  bankLines: number;
  /** "August to November". */
  bankLinesNote: string;
  done: number;
  /** Whole percent of bank lines, 0 to 100, for the progress bar. */
  donePercent: number;
  /** "89% of bank lines". */
  doneNote: string;
  waiting: number;
  /** "No receipt yet, booked in the last 7 days". */
  waitingNote: string;
  needsYou: number;
  /** "In 2 months", or "" for none. */
  needsYouNote: string;
  /** What the bank lines with no receipt add up to, in the program's Money format. */
  missingAmount: string;
  /** "13 bank lines". */
  missingNote: string;
}

/** What a bank line's Receipt cell holds. */
export type LineReceipt =
  /** A Drive file: the first one, when the cell has several. */
  | { kind: "file"; fileId: string }
  /** Something that isn't a Drive file, such as a link to another site or a note. */
  | { kind: "other" }
  /** N/A. */
  | { kind: "not-needed" }
  | { kind: "none" };

export interface MonthBankLine extends BankLineWords {
  /** As the needs-attention list has it: a finished line that an item is on isn't done. */
  state: MonthState;
  receipt: LineReceipt;
}

/** One month tab of an open finance sheet. done + waiting + needsYou = bankLines. */
export interface MonthLine {
  /** The tab's title, such as "(11) November 2026". */
  tab: string;
  /** The month as the screen names it, such as "November 2026". */
  name: string;
  /** "2026-11", for the selection in the address. */
  key: string;
  state: MonthState;
  /** "Done", "Waiting" or "Needs You". */
  stateLabel: string;
  bankLines: number;
  done: number;
  waiting: number;
  needsYou: number;
  /** What the bank lines still missing a receipt add up to, in the program's Money format, such as "€1,234.56". */
  missingAmount: string;
  /** Gaps with no row, in no tile, such as "Cash unaccounted: €37.60." */
  notes: string[];
  /** Every bank line, in the sheet's order. An item on one has its `position` here. */
  lines: MonthBankLine[];
  /** The day the first of its waiting bank lines, or its waiting cash, needs the admin: "17.11.2026". */
  firstWait: string | null;
}

/**
 * GET /api/months: the month tabs, newest first, with their bank lines, and the needs-attention list. All of it comes from
 * one read, so the counts, the lines and the list never disagree.
 */
export interface MonthsView {
  /** Which sheet was read. */
  sheet: "finance sheet" | "test copy";
  /** The day the sheet was read, in the program's Date format. */
  readOn: string;
  /** The year so far: every month tab of the newest year that has a bank line. Null when there are no month tabs. */
  year: Tiles | null;
  /** Every unfinished year's. */
  months: MonthLine[];
  items: ItemsView;
  /** Newest first. Nothing above counts them, and none of their months is read with these. */
  finishedYears: FinishedYear[];
  /** Beside each month's cash, which its item in `items` has. */
  cash: CashView;
}
