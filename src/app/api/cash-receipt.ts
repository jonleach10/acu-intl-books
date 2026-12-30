// Filing a receipt on the Cash tab: what it would do with what the admin typed, and the click. Re-exported by
// src/app/api.ts. Every text is ready to show, but `mark` and `change`. No answer holds a row number.

import type { StoppedRunTold } from "./receipts";

/** What POST /api/scans/:id/cash/preview takes: the card's fields, as they are typed. */
export interface PreviewCashBody {
  vendor: string;
  total: string;
  date: string;
  /** What the cash was for; "" for nothing. */
  whatFor: string;
  /** One of `categories`, or "" for none. Null for the one the vendor rules give. */
  category: string | null;
}

/** A field that can hold what can't be filed. */
export type CashField = "vendor" | "total" | "date" | "category";

/**
 * What filing it would do. It only reads. A 502 with a ScanUnread when it couldn't be worked out, 404 as for the receipt,
 * and 400 for a body that isn't the card's.
 */
export interface CashPreview {
  /** Null when it can't be filed like this: `errors` or `why` says why. */
  plan: CashPlaces | null;
  /** By field, each a sentence. */
  errors: Partial<Record<CashField, string>>;
  why: string | null;
  /** The Category a new line gets: the one asked for, or the vendor rules'. "" for none. */
  category: string;
  /** Those to choose from. */
  categories: string[];
}

export interface CashPlaces {
  /** Stands for all that was shown here. The click sends it back as it is. */
  mark: string;
  /** What the admin has to say by choosing one of `places`, also when there is only one; null when it is sure. */
  asks: string | null;
  /** Where it can go: with `asks`, the lines that fit, and last a new one. */
  places: CashPlace[];
  /** The month's folder, by name, and the name the file gets there. A name that is taken gets a number. */
  filesTo: { folder: string; name: string };
}

export interface CashPlace {
  /** To choose it by: "Example Kiosk, 12.10.2026, €8.88", or "New Cash Line". */
  label: string;
  /** "Cash, Example Kiosk, 12.10.2026, €8.88", for what became of it. */
  name: string;
  /** "Files to: Cash, Example Kiosk, 12.10.2026, €8.88." */
  says: string;
  /** What a new line's Details get. Null for a line that is there: only its receipt is filled in. */
  details: string | null;
}

/** What POST /api/scans/:id/cash/file takes. */
export interface FileCashBody {
  /** The preview's own. */
  mark: string;
  /** Which of its places, from 0. */
  place: number;
  /** As a filing's on a bank line. */
  behind?: true;
}

export interface CashFiled extends StoppedRunTold {
  /** The Change to undo, for /api/undo/changes/:id. */
  change: string;
  /** What isn't in, though the receipt is filed. */
  missed?: string;
  /** With it: the problem that was kept, as Refused has it. */
  problemId?: string;
}

/**
 * Not filed, or not all of it.
 * - 409: the receipt or the Cash tab changed since the preview. Nothing was written: preview it again.
 * - 409 with `runGoing`: a run is going. With `notYetMs`: as a ReceiptNotFiled's.
 * - 422: it can't be filed so. With `refusesAll`: as a ReceiptNotFiled's.
 * - 502 with `left`: it stopped half way. Undoing `change` takes back what is done.
 * - 502 without: Google couldn't be reached, and nothing was written.
 * - 400: the request isn't a filing.
 */
export interface CashNotFiled extends StoppedRunTold {
  error: string;
  runGoing?: true;
  refusesAll?: true;
  notYetMs?: number;
  /**
   * With a 502, and a 422 when the lock or Settings couldn't be read: the problem that was kept, as Refused has it. A click
   * that a change made meanwhile stopped half way has none.
   */
  problemId?: string;
  /** What is done and what isn't, each a sentence. */
  done?: string[];
  left?: string[];
  /** With `left`: the Change that holds what is done, or null when it can't be named. */
  change?: string | null;
}
