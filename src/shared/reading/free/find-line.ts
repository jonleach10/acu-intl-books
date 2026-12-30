// Free reading: the bank line a receipt belongs to, found by looking for each line's amount, date and vendor in the
// receipt's text. Pure: it files, stores and logs nothing, and gives back the caller's own lines, how each was found and
// the reading it makes, never a piece of the text.
//
// A line is suggested at 7 points or more, with none as good: the amount and two other findings, or the amount and a
// reference number. A line that something on the receipt speaks against isn't suggested, only offered (against.ts).
//
// A suggestion can still be wrong, mostly while the bank hasn't booked the receipt's own payment yet and another one fits
// nearly as well. So a person confirms each.

import { type CalendarDate, daysBetween, fromDayNumber, toDayNumber } from "../../dates";
import { saysOf, speaksAgainst } from "./against";
import { dateTokens, pickDates } from "./dates";
import { type BankLine, type Look, lookFor, pointsOf, type Seen, see, type Wanted, WEEKS, wantedOf } from "./line-look";
import { readPayment, saysCash } from "./parse";
import { namedTotals } from "./totals";
import type { VendorNames } from "./vendors";

/** A receipt's text: one string per page, all the pages of one payment together. */
export interface ReceiptText<L extends BankLine = BankLine> {
  id: string;
  pages: readonly string[];
  /** The lines a person said it isn't on: they are no answer, whatever they hold. */
  isNotOn?: (line: L) => boolean;
}

export interface FindLineContext {
  rules: readonly VendorNames[];
  /** The program's personal cards' last fours. */
  personalCards: readonly string[];
  /** The run's day: a day printed with no year is this year's or last year's. */
  today: CalendarDate;
  /** The oldest year of the program's finance sheets: a receipt's own date may be of it. Null with no list. */
  oldestYear: number | null;
}

/** What each answer says to the admin. Only with "suggested" may the best line be shown as the suggestion. */
export const LINE_ANSWERS = {
  suggested: "This looks like its bank line.",
  copy: "It may be a copy: This bank line has its receipt already.",
  "as-good": "More than one bank line fits.",
  "wanted-twice": "Another receipt fits the same bank line.",
  "not-yet": "It may not be at the bank yet.",
  cash: "It was paid in cash, so it has no bank line.",
  "personal-card": "It was paid with a personal card, so it has no bank line.",
} as const;
export type LineAnswer = keyof typeof LINE_ANSWERS;

/** What the receipt reads as, if the line is its own. */
export interface LineReading {
  /** The line's. */
  vendor: string;
  /** The receipt's, where it shows one; else the line's own, as the sheet has it (`dateOf`). */
  date: CalendarDate;
  /** The bank's amount, or the receipt's own total when it names another one, such as a bill before its tip. */
  amountCents: number;
  /** The bank's amount, when the total is the receipt's own and another; else null. */
  paidCents: number | null;
  kind: "receipt" | "invoice";
  paidBy: "card" | "transfer";
  /** The one last four the text shows, a personal card's left out; null when none or several, or when no card paid. */
  card: string | null;
}

export interface FoundLine<L extends BankLine> {
  line: L;
  points: number;
  look: Look;
  reading: LineReading;
}

export interface FoundLines<L extends BankLine> {
  id: string;
  answer: LineAnswer;
  /** The best line first and up to three more. None for cash or a personal card. */
  lines: FoundLine<L>[];
}

const SUGGESTED_AT = 7;
/** Below this a line has nothing but a day some weeks off, or a word of its vendor's: too little to offer. */
const OFFERED_AT = 2;
const OFFERED = 4;

/**
 * The bank line of each receipt of one run, in the order given. `lines` are every line, filled ones too, since a filled
 * one that fits best says that the receipt may be a copy.
 */
export function findLines<L extends BankLine>(
  receipts: readonly ReceiptText<L>[],
  lines: readonly L[],
  context: FindLineContext,
): FoundLines<L>[] {
  const wanted = wantedOf(lines, context.rules, context.today);
  const found = receipts.map((receipt) => findLine(receipt, wanted, context));
  const wants = new Map<L, number>();
  for (const {
    answer,
    lines: [best],
  } of found)
    if (answer === "suggested") wants.set(best!.line, (wants.get(best!.line) ?? 0) + 1);
  return found.map((f) =>
    f.answer === "suggested" && wants.get(f.lines[0]!.line)! > 1 ? { ...f, answer: "wanted-twice" } : f,
  );
}

function findLine<L extends BankLine>(
  { id, pages, isNotOn }: ReceiptText<L>,
  wanted: readonly Wanted<L>[],
  context: FindLineContext,
): FoundLines<L> {
  const text = pages.join("\n");
  const payment = readPayment(text, context.personalCards);
  const seen = see(text, context.today);
  const scored = wanted
    .filter((w) => !isNotOn?.(w.line))
    .map((w) => {
      const look = lookFor(seen, w);
      return { wanted: w, look, points: pointsOf(look) };
    })
    .filter((s) => s.points >= OFFERED_AT)
    // Among lines as good, those with no receipt first.
    .sort((a, b) => b.points - a.points || Number(a.wanted.line.filled) - Number(b.wanted.line.filled));
  const [best, next] = scored;

  const totals = namedTotals(text, seen.amounts);
  const fits = best !== undefined && best.points >= SUGGESTED_AT;
  const isAgainst = fits && speaksAgainst(saysOf(text, seen, totals, context.today), best.wanted, best.look);
  // With the bank's own minute or reference on the receipt, the bank did take the money, whatever else the receipt says:
  // a word for cash in the small print, or four digits that are a personal card's by chance.
  if (!(fits && !isAgainst && isBanksOwn(best.look))) {
    if (payment.personalCard) return { id, answer: "personal-card", lines: [] };
    if (saysCash(text, payment.paidBy)) return { id, answer: "cash", lines: [] };
  }

  const readingFor = readerOf(text, seen, totals, payment, context);
  const found = scored.slice(0, OFFERED).map(({ wanted: w, look, points }): FoundLine<L> => {
    return { line: w.line, points, look, reading: readingFor(w, look) };
  });
  const answer = !fits
    ? "not-yet"
    : next?.points === best.points
      ? "as-good"
      : isAgainst
        ? "not-yet"
        : best.wanted.line.filled
          ? "copy"
          : "suggested";
  return { id, answer, lines: found };
}

/** The receipt shows what only the bank's line of it has: the minute the card was used, or its reference number. */
const isBanksOwn = ({ date, minute, reference }: Look): boolean => (date === "bought" && minute) || reference;

/**
 * What the receipt reads as on the one line a person picked for it, whatever speaks against that line, and also one that
 * only a person may name. For a line that was found it is the reading found. With no text it is the line's own.
 * `isTotalSure` is false when its amount is only what the bank took: the receipt shows that nowhere, or not clearly, and
 * names no total or several.
 */
export function readingOnLine(
  pages: readonly string[],
  picked: BankLine,
  context: FindLineContext,
): { reading: LineReading; isTotalSure: boolean } {
  const line = { ...picked };
  delete line.targetOnly;
  const text = pages.join("\n");
  const seen = see(text, context.today);
  const wanted = wantedOf([line], context.rules, context.today)[0]!;
  const payment = readPayment(text, context.personalCards);
  const look = lookFor(seen, wanted);
  const reading = readerOf(text, seen, namedTotals(text, seen.amounts), payment, context)(wanted, look);
  const isShown = look.amount === "total" || look.amount === "printed";
  return { reading, isTotalSure: isShown || reading.paidCents !== null };
}

/** The reading each line makes of the text. */
function readerOf(
  text: string,
  seen: Seen,
  totals: readonly number[],
  payment: ReturnType<typeof readPayment>,
  { today, oldestYear, personalCards }: FindLineContext,
) {
  const cards = payment.cards.filter((c) => !personalCards.includes(c));
  const own = pickDates(dateTokens(text, today, oldestYear));
  return (wanted: Wanted<BankLine>, look: Look): LineReading => {
    const { line } = wanted;
    const amountCents = ownTotal(line, look, totals) ?? line.amountCents;
    const paidBy = line.bought !== null || payment.paidBy === "card" ? "card" : "transfer";
    return {
      vendor: line.vendor,
      date: dateOf(seen, wanted, own, toDayNumber(today)),
      amountCents,
      paidCents: amountCents === line.amountCents ? null : line.amountCents,
      kind: payment.kind,
      paidBy,
      card: paidBy === "card" && cards.length === 1 ? cards[0]! : null,
    };
  };
}

/**
 * The receipt's own total, when it names one and it isn't the bank's amount. Where the text shows the bank's amount too,
 * one a tip can't explain (up to a quarter more was paid) is some other sum. With a slip of the reader's in the bank's
 * amount, the other is likely a piece of it: "14 20 EUR" holds 20 EUR. A payment in another currency has none: its total
 * isn't in the sheet's.
 */
function ownTotal(line: BankLine, look: Look, totals: readonly number[]): number | null {
  const [total] = totals;
  if (total === undefined || totals.length > 1 || look.amount === "slip" || line.foreignCents !== null) return null;
  return look.amount === "none" || line.amountCents * 4 <= total * 5 ? total : null;
}

/**
 * The day of the receipt: the day the bank says it was bought, where that is printed; else its own one date, however far
 * from the line's; else the nearest printed that fits. With none it is the line's own date, which the person who picks the
 * line sees. The day it was bought isn't given then: neither the receipt nor the person said it.
 */
function dateOf(
  seen: Seen,
  { line, booked, bought }: Wanted<BankLine>,
  own: readonly CalendarDate[],
  today: number,
): CalendarDate {
  const bankDay = line.bought?.date ?? line.booked;
  if (bought !== null && seen.days.includes(bought)) return bankDay;
  if (own.length === 1) return own[0]!;
  const fits = (day: number): boolean => day >= booked - WEEKS.before && day <= Math.min(booked + WEEKS.after, today);
  const apart = (day: number): number => Math.abs(daysBetween(bankDay, fromDayNumber(day)));
  const nearest = seen.days.filter(fits).sort((a, b) => apart(a) - apart(b))[0];
  return nearest === undefined ? line.booked : fromDayNumber(nearest);
}
