// A month's cash: what was withdrawn, what used it, and what is still open. Re-exported by src/app/api.ts. Every text is
// ready to show, but a `scan`, which is never shown.

import type { LineWords } from "./items";

/** What took cash from a withdrawal: a cash payment, or the bank's card fee, which is in the amount withdrawn. */
export interface CashUse {
  is: "payment" | "fee";
  /** "" for a payment with none. */
  vendor: string;
  date: string;
  /** How much of this withdrawal it took. */
  used: string;
  /** The whole payment, "€31.00", when this withdrawal covers only a part of it; null otherwise. */
  partOf: string | null;
  /** A payment with no receipt on the Cash tab. */
  noReceipt: boolean;
}

/** `withdrawn` is `used` and `left` together. */
export interface CashSums {
  withdrawn: string;
  used: string;
  left: string;
}

/**
 * A cash withdrawal on the bank, and where its cash went: `used` is what `usedBy` adds up to. The cash carried over from
 * the year before is one too, while that year isn't open.
 */
export interface CashWithdrawal extends CashSums {
  /** "Cash carried over" for that one. */
  vendor: string;
  date: string;
  /** In the order they used it. A payment of any month: each uses the oldest cash first. */
  usedBy: CashUse[];
}

/** A line behind a month's cash, and how much of it is open. The two are the same text when it is all of it. */
export interface CashPart extends LineWords {
  open: string;
}

/** What a month's cash is made of. */
export interface CashParts {
  /** Every cash withdrawal of the month, the oldest first. */
  withdrawals: CashWithdrawal[];
  /** All of them. */
  together: CashSums;
  /** Those of them with cash left, on their month tabs. */
  left: CashPart[];
  /** Cash tab payments that no cash withdrawn covers in full. */
  short: CashPart[];
  /** Cash tab payments with no receipt. */
  withoutReceipt: CashPart[];
}

/** A receipt paid in cash that isn't on the Cash tab yet. */
export interface CashReceipt {
  /** Its Drive file, for its place on the Receipts screen. */
  scan: string;
  /** "Example Kiosk, 12.10.2026, €8.40", or "Scan from 22.10.2026". */
  what: string;
}

/** A month in which cash was withdrawn or spent. */
export interface CashMonth {
  /** "2026-10": what the month's item on cash has as `of`. */
  key: string;
  /** "October 2026". */
  name: string;
  /** Null when something of it is open: then its item has the parts, and what is wrong. */
  balanced: CashParts | null;
}

/** The months' cash. */
export interface CashView {
  /** Every month with cash, newest first. */
  months: CashMonth[];
  /** The cash receipts still waiting, of every month: which cash one uses is known once it is on the Cash tab. */
  receipts: CashReceipt[];
  /** For each open year whose finance sheet has no Cash tab, a sentence. Not there when all have one. */
  noTab?: string[];
}
