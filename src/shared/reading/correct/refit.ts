// Correct a reading: does a corrected reading still fit the bank line its receipt is filed on? Pure. It asks
// the filing rule `file` uses (matchReceipts, called here, never copied, as free/judge.ts does) about this one row,
// and only explains a no: the rule decides. A person's naming (a target) is the caller's to weigh.

import { compareDates, type CalendarDate } from "../../dates";
import { formatDateIn, formatMoneyIn } from "../../program-format";
import type { AliasTable } from "../../../tools/import-bank-statement/aliases";
import { matchReceipts, windowOf, type InboxRow, type ReadReceipt } from "../../../tools/receipts-inbox/match";
import type { Reading } from "../../../tools/receipts-inbox/manifest";
import type { ShowFormat } from "./form";

export interface RefitInput {
  rules: AliasTable;
  /** The program's personal cards' last fours. */
  personalCards: readonly string[];
}

/** Why a corrected reading no longer fits its row: the first that holds, in this order. */
export type NoLongerFits =
  | { reason: "personal-card" }
  | { reason: "cash" }
  /** The row takes only a named filing (Amazon, money in). */
  | { reason: "named-only" }
  /** Includes the rule's tip? case. */
  | { reason: "total"; totalCents: number; rowCents: number }
  | { reason: "date"; date: CalendarDate; rowDate: CalendarDate }
  /** An invoice, or a reading paid by transfer. */
  | { reason: "vendor"; vendor: string; rowVendor: string };

export type RefitOutcome = { fits: true } | { fits: false; why: NoLongerFits };

/** Stands for the receipt being asked about; matchReceipts never reads it. */
const THIS_SCAN = "corrected-reading";

/** Does the reading fit the row it's filed on, by the rule `file` uses? */
export function refit(reading: Reading, row: InboxRow, input: RefitInput): RefitOutcome {
  const no = (why: NoLongerFits): RefitOutcome => ({ fits: false, why });

  // The rule never files cash by itself (its `cash` status) and never matches a personal card: both are answered here first.
  if (reading.card !== null && input.personalCards.includes(reading.card)) return no({ reason: "personal-card" });
  if (reading.paidBy === "cash") return no({ reason: "cash" });

  const receipt: ReadReceipt = {
    id: THIS_SCAN,
    vendor: reading.vendor,
    amountCents: reading.amountCents,
    date: reading.date,
    kind: reading.kind,
    paidBy: reading.paidBy,
    target: null,
    personal: false,
  };
  const decision = matchReceipts([receipt], [row], input.rules)[0]!;
  if (decision.status === "matched") return { fits: true };

  if (row.targetOnly) return no({ reason: "named-only" });
  if (reading.amountCents !== row.amountCents)
    return no({ reason: "total", totalCents: reading.amountCents, rowCents: row.amountCents });
  const window = windowOf(reading);
  if (compareDates(row.date, window.from) < 0 || compareDates(row.date, window.to) > 0)
    return no({ reason: "date", date: reading.date, rowDate: row.date });
  if (decision.status === "needs-you" && decision.reason === "vendor-disagrees")
    return no({ reason: "vendor", vendor: reading.vendor, rowVendor: row.vendor });

  // With one receipt and one row, the rule has no other way to say no. A new one is a gap here, not a fit.
  throw new Error(
    `refit: the filing rule said ${decision.status}${decision.status === "needs-you" ? ` (${decision.reason})` : ""}, which refit can't explain`,
  );
}

/** The brass card's sentence, in the program's format. Never a row number. */
export function noLongerFitsWords(why: NoLongerFits, format: ShowFormat): string {
  const money = (cents: number): string => formatMoneyIn(format.moneyFormat, cents);
  const day = (date: CalendarDate): string => formatDateIn(format.dateFormat, date);
  switch (why.reason) {
    case "total":
      return `The total is now ${money(why.totalCents)}; the bank line is ${money(why.rowCents)}.`;
    case "date":
      return `The date is now ${day(why.date)}, too far from the bank line's ${day(why.rowDate)}.`;
    case "vendor":
      return `The vendor is now ${why.vendor}; the bank line's is ${why.rowVendor}.`;
    case "cash":
      return "It's now paid in cash, so it can't be on a bank line.";
    case "personal-card":
      return "It's now paid with a personal card.";
    case "named-only":
      return "Only a person can put a receipt on this bank line.";
  }
}
