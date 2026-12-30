// Free reading: what on a receipt speaks against the bank line that fits it best. Pure: it gives a yes or a no, never a
// piece of the text.
//
// Wrong suggestions come from receipts whose own payment isn't at the bank yet, where another payment to the same vendor
// fits nearly as well: yesterday's of the same price, last month's of a subscription, one of what a single thing on the
// receipt cost, or the purchase that a refund takes back. The points can't tell those, since they only count what fits.
// Each rule here only takes a suggestion away, so none can make a wrong one. But each takes right ones too, so they are
// narrow: wider ones would take away more right suggestions than wrong ones.

import type { CalendarDate } from "../../dates";
import { moneyTokens, type PrintedAmount } from "./amounts";
import { labelledDays } from "./dates";
import { type BankLine, type Look, type Seen, type Wanted, WEEKS } from "./line-look";
import { NAMED_TOTAL } from "./totals";
import { fold } from "./words";

/** What a receipt says of itself, read once for all its lines. */
export interface Says {
  seen: Seen;
  /** The totals it names, in cents. */
  totals: readonly number[];
  /** The days that may be its own: the labelled ones, else every one printed. */
  days: readonly number[];
  /** The amounts on a line that speaks of paying, or the line below one, in words that count for no points. */
  paid: ReadonlySet<number>;
  /** The amounts of a line of its own that says money is given back; "all" when such a line has none. */
  takenBack: ReadonlySet<number> | "all";
  /** The amounts below nothing on the lines that name a total, without their sign. */
  minusTotals: ReadonlySet<number>;
}

/** Words for paying that amounts.ts doesn't know: they count here only, and give no points. */
const PAID_TOO = /maestro|credit card|gezahlt|gebucht|lastschrift/u;

/** The words of a slip for money given back. */
const GIVEN_BACK =
  /storno|storniert|stornierung|gutschrift|gutgeschrieben|erstatt|r(?:ue|u)ckzahlung|r(?:ue|u)ckbuchung|retoure|refund(?!s)|credit note|chargeback|reversal/u;
/** The same words in a link or in the terms: "Refund policy", "Kostenlose Stornierung". */
const OF_TERMS = /policy|recht|bedingung|kosten|frist|keine?(?!\p{L})|(?<!\p{L})(?:no|get|request|non)(?!\p{L})/u;
/** The most words a line may have and still be a stamp or a heading. */
const STAMP = 3;

export function saysOf(text: string, seen: Seen, totals: readonly number[], today: CalendarDate): Says {
  const lines = fold(text).split(/\r?\n/);
  const on = new Map<number, PrintedAmount[]>();
  for (const a of seen.amounts) {
    if (a.how === "slip") continue;
    const found = on.get(a.line);
    if (found) found.push(a);
    else on.set(a.line, [a]);
  }

  const paid = new Set<number>();
  for (const [i, amounts] of on)
    if (PAID_TOO.test(lines[i]!) || PAID_TOO.test(lines[i - 1] ?? "")) for (const { cents } of amounts) paid.add(cents);

  const back = new Set<number>();
  let isAllBack = false;
  lines.forEach((line, i) => {
    if (!GIVEN_BACK.test(line) || OF_TERMS.test(line) || (line.match(/\p{L}+/gu) ?? []).length > STAMP) return;
    const amounts = on.get(i);
    if (amounts === undefined) isAllBack = true;
    else for (const { cents } of amounts) back.add(cents);
  });

  const minusTotals = new Set<number>();
  for (const { cents, line } of moneyTokens(text))
    if (cents < 0 && NAMED_TOTAL.test(lines[line]!)) minusTotals.add(-cents);

  const labelled = labelledDays(text, today);
  return {
    seen,
    totals,
    days: labelled.size > 0 ? [...labelled] : seen.days,
    paid,
    takenBack: isAllBack ? "all" : back,
    minusTotals,
  };
}

/** True when something on the receipt says that the payment isn't its own, however well it fits. */
export function speaksAgainst(says: Says, wanted: Wanted<BankLine>, look: Look): boolean {
  return (
    isAnotherAmount(says, wanted, look) ||
    isAnotherDay(says, wanted, look) ||
    isLongBeforeOrAfter(says, wanted, look) ||
    isTakenBack(says, wanted)
  );
}

const amountsOf = ({ line }: Wanted<BankLine>): number[] =>
  [line.amountCents, line.foreignCents].filter((c): c is number => c !== null);

/**
 * The receipt names its total, and the line's amount is another that stands on no line about a total or a payment: a
 * price. On such a line it speaks for itself, since the total named is often a misread one, or a bill before a voucher.
 */
function isAnotherAmount({ totals, paid }: Says, wanted: Wanted<BankLine>, look: Look): boolean {
  if (look.amount !== "printed" || totals.length === 0) return false;
  return !amountsOf(wanted).some((c) => totals.includes(c) || paid.has(c));
}

/**
 * The day beside the one it was bought is right for a purchase in another time zone, or billed the next day. With a
 * time of day that isn't the bank's, or at a vendor that is paid this amount again and again, it's another purchase.
 */
function isAnotherDay({ seen }: Says, wanted: Wanted<BankLine>, look: Look): boolean {
  return look.date === "day-off" && !look.minute && (seen.minutes.length > 0 || wanted.repeats);
}

/**
 * None of its own days is near the booking, such as last month's payment of a subscription, or last year's. A reference
 * number that only this line has says more than the days: an invoice may be paid long before or after its date.
 */
function isLongBeforeOrAfter({ days }: Says, { booked }: Wanted<BankLine>, look: Look): boolean {
  if (look.reference || days.length === 0) return false;
  return !days.some((d) => d >= booked - WEEKS.before && d <= booked + WEEKS.after);
}

/** It gives this amount back, so the line is the purchase's, whose own receipt is another. */
function isTakenBack({ takenBack, minusTotals }: Says, wanted: Wanted<BankLine>): boolean {
  return takenBack === "all" || amountsOf(wanted).some((c) => takenBack.has(c) || minusTotals.has(c));
}
