// Correct a reading: why a scan is in front of the admin, in plain words, and which field to look at first.
// Pure. The item's source gives the head line, and the field and hint when it names one; otherwise the reason a
// fresh free parse wasn't sure gives them. It never decides that reason itself: judgeFreeReading (free/judge.ts) is
// that order's one home. Hints carry values from the scan or the bank line for the admin's screen only, and never
// a card's digits.

import type { CalendarDate } from "../../dates";
import { formatDateIn, formatMoneyIn } from "../../program-format";
import type { NeedsYouReason } from "../../../tools/receipts-inbox/match";
import type { Unsure } from "../free/judge";
import type { FreeParse } from "../free/parse";
import type { ReadingField, ShowFormat } from "./form";

/** Why the scan is in front of the admin: its item's kind and what the item holds. */
export type DoubtSource =
  /** The stored unreadable message, shown as stored. */
  | { kind: 4; message: string }
  /** Claude unavailable. */
  | { kind: 5; days: number }
  /** Holds { cash?: true; copyOf?: subject }. */
  | { kind: 2; cash: boolean; copy: boolean }
  /** Holds { reason, candidates }; row: the first candidate, resolved. */
  | { kind: 3; reason: NeedsYouReason; row: RowSeen | null }
  | { kind: 6 }
  /** Show Receipt on a filed receipt: no item. */
  | { kind: null };

/** A bank line as the panel resolved it: no row number. */
export interface RowSeen {
  vendor: string;
  amountCents: number;
  date: CalendarDate;
}

/** A free parse of the scan's text made for this view (never stored), and what judgeFreeReading said of it. */
export interface FreshParse {
  parse: FreeParse;
  why: Unsure | null;
}

export interface Doubt {
  /** The panel's head line: why it needs the admin. A stored message is passed through byte for byte. Null for kind null. */
  reason: string | null;
  /** The field to highlight, or null. */
  field: ReadingField | null;
  /** Values from the scan or the bank line, in the program's format. The screen only. */
  hint: string | null;
}

/** What a source says: its head line, and its field and hint when it names one. */
interface FromSource {
  reason: string | null;
  field: ReadingField | null;
  hint: string | null;
}

const CASH = "It was paid in cash, so no bank line fits.";
const PERSONAL_CARD = "This card is on your list of personal cards.";

/** Kind 3's words for each of the rule's reasons. A reason the rule adds is a type error here until it has words. */
const NEEDS_YOU_WORDS: Record<NeedsYouReason, (row: RowSeen | null, format: ShowFormat) => FromSource> = {
  ambiguous: () => ({ reason: "More than one bank line fits.", field: null, hint: null }),
  clash: () => ({ reason: "More than one bank line fits.", field: null, hint: null }),
  "tip?": (row, format) => ({
    reason: "The bank took more than this receipt shows. Was there a tip?",
    field: "total",
    hint: row ? `The bank line is ${formatMoneyIn(format.moneyFormat, row.amountCents)}.` : null,
  }),
  "vendor-disagrees": (row) => ({
    reason: "The vendor doesn't match the bank line it would go on.",
    field: "vendor",
    hint: row ? `The bank line's vendor is ${row.vendor}.` : null,
  }),
  "target-invalid": () => ({ reason: "The bank line named for this receipt isn't open.", field: null, hint: null }),
  undone: () => ({ reason: "This receipt was taken off this bank line before.", field: null, hint: null }),
};

export function doubtOf(source: DoubtSource, fresh: FreshParse | null, format: ShowFormat): Doubt {
  const said = fromSource(source, format);
  if (said.field !== null) return said;
  const parsed = fresh ? fromParse(fresh, format) : null;
  if (!parsed) return said;
  return { reason: source.kind === null ? parsed.reason : said.reason, field: parsed.field, hint: parsed.hint };
}

function fromSource(source: DoubtSource, format: ShowFormat): FromSource {
  const only = (reason: string | null, field: ReadingField | null = null): FromSource => ({
    reason,
    field,
    hint: null,
  });
  switch (source.kind) {
    case 4:
      return only(source.message);
    case 5:
      return only(`Claude hasn't been available for ${source.days} ${source.days === 1 ? "day" : "days"}.`);
    case 2:
      // A copy is told first: typing its details wouldn't place it.
      if (source.copy) return only("This looks like a copy of a receipt already on a bank line.");
      return source.cash ? only(CASH, "paidBy") : only("No bank line fits yet.");
    case 3:
      return NEEDS_YOU_WORDS[source.reason](source.row, format);
    case 6:
      return only(PERSONAL_CARD, "card");
    case null:
      return only(null);
  }
}

/** The field the parse's reason names, its hint, and the head line Show Receipt gives it. Null when it names none. */
function fromParse(
  { parse, why }: FreshParse,
  format: ShowFormat,
): { reason: string; field: ReadingField; hint: string | null } | null {
  const shows = (values: readonly string[]): string => `The receipt shows ${listed(values)}.`;
  switch (why) {
    case "no-total":
      return { reason: "No total could be found on this receipt.", field: "total", hint: null };
    case "several-totals":
      return {
        reason: `${parse.totals.length === 2 ? "Two" : "Several"} totals on this receipt: Which one was paid?`,
        field: "total",
        hint: shows(parse.totals.map((cents) => formatMoneyIn(format.moneyFormat, cents))),
      };
    case "no-date":
      return { reason: "No date could be found on this receipt.", field: "date", hint: null };
    case "several-dates":
      return {
        reason: "More than one date on this receipt: Which is the day it was paid?",
        field: "date",
        hint: shows(parse.dates.map((date) => formatDateIn(format.dateFormat, date))),
      };
    case "no-vendor":
      return { reason: "This vendor isn't in your vendor list yet.", field: "vendor", hint: null };
    case "several-vendors":
      // The vendor rules' names the parse found, never text from the scan.
      return {
        reason: "More than one vendor is named on this receipt.",
        field: "vendor",
        hint: `The receipt names ${listed(parse.vendors)}.`,
      };
    case "cash":
      return { reason: CASH, field: "paidBy", hint: null };
    case "personal-card":
      return { reason: PERSONAL_CARD, field: "card", hint: null };
    // The reasons below doubt the one value found, so each names what to check and shows it.
    case "refund":
      return { reason: "This looks like a refund, not a payment.", field: "total", hint: null };
    case "other-currency":
      return { reason: "This receipt shows an amount in another currency.", field: "total", hint: null };
    case "total-unclear":
      return {
        reason: "The total found on this receipt may not be what was paid.",
        field: "total",
        hint: shows(parse.totals.map((cents) => formatMoneyIn(format.moneyFormat, cents))),
      };
    case "date-unclear":
      return {
        reason: "The date found on this receipt may not be the day it was paid.",
        field: "date",
        hint: shows(parse.dates.map((date) => formatDateIn(format.dateFormat, date))),
      };
    case "date-unconfirmed":
      return {
        reason: "The bank doesn't show this date for the payment, so check that it was read right.",
        field: "date",
        hint: shows(parse.dates.map((date) => formatDateIn(format.dateFormat, date))),
      };
    case "not-by-card":
      return {
        reason: "This doesn't show a card payment, so its date can't be checked with the bank.",
        field: "date",
        hint: shows(parse.dates.map((date) => formatDateIn(format.dateFormat, date))),
      };
    case "vendor-unclear":
      return {
        reason: "The vendor named on this receipt may not be who was paid.",
        field: "vendor",
        hint: `The receipt names ${listed(parse.vendors)}.`,
      };
    case "no-row":
    case "several-rows":
    case "vendor-not-row's":
    case null:
      return null;
  }
}

/** "a", "a and b", "a, b and c". */
export function listed(values: readonly string[]): string {
  if (values.length <= 1) return values.join("");
  return `${values.slice(0, -1).join(", ")} and ${values.at(-1)!}`;
}
