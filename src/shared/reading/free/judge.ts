// Free reading: the sure rule. Pure. A reading called sure may not be wrong in vendor, total or date, so it needs the
// bank's word: sure is a purchase by card whose bank line has this vendor, this total and, as the day it was bought,
// this date. A transfer is never sure, nor is an invoice with no word for a card: the bank can't say when it was written.
//
// The bank's word can still be about another payment. So nothing on the receipt may stand against what was read
// (parse.ts names what does), the row is the one the filing rule `file` uses gives it (matchReceipts, called here,
// never copied), and no other payment of the vendor's, with its receipt or without, could be the one meant.
//
// Anything else is unsure, with the first condition that failed as the reason. Sure never files: it only
// decides that the reading needs no one else. `file` still decides with the full rule.

import { type CalendarDate, compareDates } from "../../dates";
import type { AliasTable } from "../../../tools/import-bank-statement/aliases";
import {
  type InboxRow,
  matchReceipts,
  type ReadReceipt,
  vendorsAgreeByWords,
  windowOf,
} from "../../../tools/receipts-inbox/match";
import type { FreeParse, ParseDoubt } from "./parse";

export interface FreeContext {
  /** The open rows of every month tab, as `file` reads them (readInboxRows, then openRows). */
  rows: readonly InboxRow[];
  /** Every other dated row of those tabs: with its receipt already, or money in. A receipt may be one's copy or refund. */
  closedRows: readonly InboxRow[];
  /** The other readings that compete for rows: unfiled read entries not left out, and this run's sure readings so far. */
  pending: readonly ReadReceipt[];
  /** The day the bank says a row was bought; null when it doesn't say. */
  purchased: (row: InboxRow) => CalendarDate | null;
  rules: AliasTable;
}

/** Why a reading isn't sure: the first condition that failed, in this order. */
export const UNSURE = [
  "refund",
  "other-currency",
  "no-total",
  "several-totals",
  "no-date",
  "several-dates",
  "no-vendor",
  "several-vendors",
  "cash",
  "personal-card",
  // From here on only a payment by card is judged: what comes before is said of any document.
  "not-by-card",
  "total-unclear",
  "date-unclear",
  "vendor-unclear",
  "no-row",
  "several-rows",
  "vendor-not-row's",
  "date-unconfirmed",
] as const;
export type Unsure = (typeof UNSURE)[number];

/** A sure reading: what the scan says, ready to store (reading.ts). Always a purchase by card. */
export interface SureReading {
  /** The vendor rule's `vendor`. */
  vendor: string;
  amountCents: number;
  date: CalendarDate;
  /** The one last four the text showed, never a personal card's; null when none or several. */
  card: string | null;
}

export type FreeOutcome =
  | { sure: true; reading: SureReading; row: InboxRow }
  /** The only doubt is that no bank line fits yet. The reading comes with it, since that line can make it sure. */
  | { sure: false; why: "no-row"; reading: SureReading }
  | { sure: false; why: Exclude<Unsure, "no-row"> };

/** Stands for the scan being judged among the pending readings; matchReceipts never reads it. */
const THIS_SCAN = "free-reading";

/** The reading as the filing rule takes it, for the scan `id`. */
export function receiptOf(id: string, { vendor, amountCents, date }: SureReading): ReadReceipt {
  return { id, vendor, amountCents, date, kind: "receipt", target: null, personal: false, paidBy: "card" };
}

export function judgeFreeReading(parse: FreeParse, context: FreeContext): FreeOutcome {
  const unsure = (why: Exclude<Unsure, "no-row">): FreeOutcome => ({ sure: false, why });
  const doubted = (...doubts: ParseDoubt[]): ParseDoubt | undefined => doubts.find((d) => parse.doubts.includes(d));

  const whole = doubted("refund", "other-currency");
  if (whole) return unsure(whole);
  if (parse.totals.length !== 1) return unsure(parse.totals.length === 0 ? "no-total" : "several-totals");
  if (parse.dates.length !== 1) return unsure(parse.dates.length === 0 ? "no-date" : "several-dates");
  if (parse.vendors.length > 1) return unsure("several-vendors");
  const vendor = parse.vendors[0];
  // A vendor with "/" or "_" can't be stored as a reading (validateManifest) or a receipt name.
  if (vendor === undefined || /[/_]/.test(vendor)) return unsure("no-vendor");
  if (parse.paidBy === "cash") return unsure("cash");
  if (parse.personalCard) return unsure("personal-card");
  if (parse.paidBy !== "card") return unsure("not-by-card");
  const value = doubted("total-unclear", "date-unclear", "vendor-unclear");
  if (value) return unsure(value);

  const reading: SureReading = {
    vendor,
    amountCents: parse.totals[0]!,
    date: parse.dates[0]!,
    card: parse.cards.length === 1 ? parse.cards[0]! : null,
  };
  const receipt = receiptOf(THIS_SCAN, reading);
  // Another payment of the vendor's that this could be: with the same amount on any day only the date tells the two
  // apart, and with an amount like it in the same days only a digit does. Either may have been misread. And one of up
  // to a quarter more in those days may be this bill with a tip it doesn't show, as `file` asks of it (match.ts).
  const { from, to } = windowOf(receipt);
  const isVendors = (r: InboxRow): boolean => vendorsAgreeByWords(vendor, r.vendor, context.rules);
  const couldBe = (r: InboxRow): boolean =>
    isVendors(r) &&
    (r.amountCents === reading.amountCents ||
      (compareDates(r.date, from) >= 0 &&
        compareDates(r.date, to) <= 0 &&
        (couldBeMisread(r.amountCents, reading.amountCents) || couldHoldTip(r.amountCents, reading.amountCents))));
  if (context.closedRows.some(couldBe)) return unsure("several-rows");

  const decision = matchReceipts([...context.pending, receipt], context.rows, context.rules).at(-1)!;
  if (decision.status === "needs-you" && (decision.reason === "clash" || decision.reason === "ambiguous"))
    return unsure("several-rows");
  if (decision.status !== "matched" || decision.how === "target") return { sure: false, why: "no-row", reading };

  const { row } = decision;
  if (!isVendors(row)) return unsure("vendor-not-row's");
  if (context.rows.some((r) => r !== row && couldBe(r))) return unsure("several-rows");
  const bought = context.purchased(row);
  if (bought === null || compareDates(bought, reading.date) !== 0) return unsure("date-unconfirmed");
  return { sure: true, reading, row };
}

/** True when `paid` is more than the bill by up to a quarter. */
const couldHoldTip = (paid: number, bill: number): boolean => paid > bill && paid * 4 <= bill * 5;

/** True when one amount could be the other with one digit misread or lost, or each copy of it misread the same way. */
function couldBeMisread(a: number, b: number): boolean {
  const width = String(Math.max(a, b)).length;
  const [x, y] = [a, b].map((cents) => String(cents).padStart(width, "0")) as [string, string];
  return new Set([...x].flatMap((d, i) => (d === y[i] ? [] : [`${d}${y[i]}`]))).size <= 1;
}
