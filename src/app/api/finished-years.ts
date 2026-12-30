// A finished year's types: its line in GET /api/months, and its months from GET /api/years/:year. Re-exported by
// src/app/api.ts.

import type { MonthBankLine } from "./months";

/** A finished year, by the list alone: naming it reads nothing of its sheet. */
export interface FinishedYear {
  year: number;
  /** "20.02.2026". */
  finishedOn: string;
  /** Whether a month of it can be opened for changes. */
  canOpen: boolean;
  /** The month that is open for changes; null for none. */
  opened: OpenedMonthView | null;
  /** Only when none can be opened because the list has something support must fix: what, in a sentence. */
  cantOpen?: string;
}

/** A month of a finished year that is open for changes. */
export interface OpenedMonthView {
  /** "2025-03", for the address. */
  key: string;
  /** "March 2025". */
  name: string;
  /** "12.01.2027"; null when the tool spreadsheet doesn't say. */
  on: string | null;
  /** Who opened it; "" when the tool spreadsheet doesn't say. */
  by: string;
}

/** POST /api/months/:key/open and /close, done; also when the month was as asked already. */
export interface MonthOpened {
  saved: true;
}

/**
 * Either, not done. 409: a run is going, another month of the year is open, or the list changed. 422: Settings need fixing,
 * or this month can't be opened. 502: something failed, and the sentence says whether part of it may be saved.
 */
export interface MonthNotOpened {
  error: string;
  /** When it failed: the problem that was kept. No refusal has one. */
  problemId?: string;
  /** Only when a run is going. */
  runGoing?: true;
}

/** GET /api/months/:key/changes: what was changed in the month since it was opened, oldest first, a sentence each. */
export interface OpenedChanges {
  changes: string[];
  /**
   * How many receipts are on a line of the month while their file is still in a receipts inbox, since the filing stopped half
   * way: only while the month is open does a receipt's page know that and finish it. Absent for none.
   */
  halfFiled?: number;
}

/** A finished year's bank line. No screen shows its state: nothing in a finished year needs anybody. */
export interface FinishedLine extends MonthBankLine {
  /** "" when it has none, or its tab has no Tag column. */
  tag: string;
}

export interface FinishedMonth {
  /** "2025-03", for the address. */
  key: string;
  /** "March 2025". */
  name: string;
  /** In the sheet's order. */
  lines: FinishedLine[];
}

/** GET /api/years/:year. 404 when the list has no such finished year. */
export interface FinishedYearView extends FinishedYear {
  sheet: "finance sheet" | "test copy";
  /** The day the sheet was read. */
  readOn: string;
  /** Oldest first, as a calendar has them. */
  months: FinishedMonth[];
}
