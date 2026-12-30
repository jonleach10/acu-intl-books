// Free reading: how much of a bank line stands in a receipt's text. Pure: it gives levels and points, never a piece of
// the text. The levels and their points (docs/architecture.md, reading/free/) belong together with the 7 that a suggestion
// needs, so they aren't tuned on demo data.

import { type CalendarDate, toDayNumber } from "../../dates";
import { type AmountHow, type PrintedAmount, printedAmounts } from "./amounts";
import { printedDays, printedMinutes } from "./dates";
import { spellings, type VendorNames } from "./vendors";

/** A bank line to look for: a month tab's row, with what the bank says of it. */
export interface BankLine {
  /** As the sheet has it. */
  vendor: string;
  /** The day the bank booked it. */
  booked: CalendarDate;
  /** Without its sign. */
  amountCents: number;
  /** A card payment in another currency: its amount in that currency, in hundredths. Null for any other. */
  foreignCents: number | null;
  /** When the card was used, as "HH:MM" or "HH:MM:SS"; null when the bank doesn't say. */
  bought: { date: CalendarDate; time: string } | null;
  /** The bank's own name for who was paid. */
  counterparty: string;
  /** The bank's own words that may hold a reference number: the purpose and the reference. */
  texts: readonly string[];
  /** It has its receipt already. */
  filled: boolean;
  /** Only a person may name it (an Amazon row, or money in), so it is never found for a receipt. */
  targetOnly?: "amazon" | "money-in";
}

/** How each part of a line was found in the text. */
export interface Look {
  amount: AmountHow | "none";
  /**
   * "bought": the day the bank says it was bought. "near-booking": up to five days before the booking, where the bank
   * gives no day. "day-off": a day beside the day it was bought. "weeks": in the weeks before the booking.
   */
  date: "bought" | "near-booking" | "day-off" | "weeks" | "no-date" | "none";
  vendor: "name" | "word" | "none";
  /** The minute the card was used is printed. */
  minute: boolean;
  /** A reference number no other line has is printed. */
  reference: boolean;
}

const AMOUNT = { total: 4, printed: 3, slip: 2, none: 0 } as const;
const DATE = { bought: 2, "near-booking": 2, "day-off": 1, weeks: 0.5, "no-date": 0.5, none: 0 } as const;
const VENDOR = { name: 2, word: 1.5, none: 0 } as const;

export function pointsOf(look: Look): number {
  return (
    AMOUNT[look.amount] +
    DATE[look.date] +
    VENDOR[look.vendor] +
    (look.minute && look.date === "bought" ? 1 : 0) +
    (look.reference ? 2 : 0)
  );
}

// --- What to look for ---

interface Names {
  /** The vendor's whole names, as `spellings` writes them, and with no spaces. */
  names: { spelled: string; letters: string }[];
  /** The words of its names that say who it is. */
  words: string[];
}

export interface Wanted<L extends BankLine> {
  line: L;
  /** One object for all lines of one vendor and counterparty, so each name is looked for once in a text. */
  names: Names;
  references: string[];
  booked: number;
  bought: number | null;
  minute: number | null;
  /** Another line of this vendor has this amount too. */
  repeats: boolean;
}

/** Words that say nothing of who a vendor is. */
const NOT_A_NAME = new Set(
  "gmbh mbh ohg gbr inc llc ltd limited und the and der die das von haftungsbeschraenkt haftungsbeschrankt sagt danke".split(
    " ",
  ),
);
/** A word that this many vendors' bank texts have is a town or a payment service, not a name. */
const COMMON = 3;

/**
 * What to look for of each line that may be found: its vendor's names, the words of them few others have, and the
 * reference numbers no other line has. Every line counts for what is common, the ones only a person may name too.
 */
export function wantedOf<L extends BankLine>(
  lines: readonly L[],
  rules: readonly VendorNames[],
  today: CalendarDate,
): Wanted<L>[] {
  const matches = new Map<string, string[]>();
  for (const rule of rules) matches.set(rule.vendor, [...(matches.get(rule.vendor) ?? []), rule.match]);
  const vendorsWith = new Map<string, Set<string>>();
  for (const { vendor, counterparty } of lines)
    for (const word of wordsIn([vendor, counterparty]))
      vendorsWith.set(word, (vendorsWith.get(word) ?? new Set()).add(vendor));
  const isCommon = (word: string): boolean => (vendorsWith.get(word)?.size ?? 0) >= COMMON;

  const named = new Map<string, Names>();
  const namesOf = ({ vendor, counterparty }: BankLine): Names => {
    const key = `${vendor}\u0000${counterparty}`;
    const known = named.get(key);
    if (known !== undefined) return known;
    const texts = [vendor, counterparty, ...(matches.get(vendor) ?? [])];
    const says = (word: string): boolean => word.length >= 3 && !isCommon(word) && !NOT_A_NAME.has(word);
    const names: Names = {
      names: [...new Set(texts.flatMap(spellings))]
        .filter((n) => n.trim().split(" ").some(says))
        .map((n) => ({ spelled: n, letters: squashed(n) }))
        .filter((n) => n.letters.length >= 4),
      words: wordsIn(texts).filter((w) => !isCommon(w)),
    };
    named.set(key, names);
    return names;
  };

  const references = lines.map((line) => referencesOf(line, today));
  const linesWith = new Map<string, number>();
  for (const found of references) for (const r of found) linesWith.set(r, (linesWith.get(r) ?? 0) + 1);

  const priceOf = ({ vendor, amountCents }: BankLine): string => `${vendor}\u0000${amountCents}`;
  const timesPaid = new Map<string, number>();
  for (const line of lines) timesPaid.set(priceOf(line), (timesPaid.get(priceOf(line)) ?? 0) + 1);

  return lines.flatMap((line, i) => {
    if (line.targetOnly !== undefined) return [];
    const [hours, minutes] = line.bought?.time.split(":") ?? [];
    return [
      {
        line,
        names: namesOf(line),
        references: references[i]!.filter((r) => linesWith.get(r) === 1),
        booked: toDayNumber(line.booked),
        bought: line.bought && toDayNumber(line.bought.date),
        minute: line.bought && Number(hours) * 60 + Number(minutes),
        repeats: timesPaid.get(priceOf(line))! > 1,
      },
    ];
  });
}

function wordsIn(texts: readonly string[]): string[] {
  const words = texts.flatMap(spellings).flatMap((s) => s.trim().split(" "));
  return [...new Set(words)].filter((w) => w.length >= 4 && !/\d/.test(w) && !NOT_A_NAME.has(w));
}

/** "€116.00", as a filing's note in Details has it: any receipt of that amount shows the same digits. */
const SAYS_AMOUNT = /^[^\p{L}\d]*\d+\.\d{2}[^\p{L}\d]*$/u;

/** Runs of letters and digits with four digits or more. One that is a year with a few digits beside it says a date. */
function referencesOf({ texts }: BankLine, today: CalendarDate): string[] {
  const years = [-2, -1, 0, 1].map((n) => today.year + n).join("|");
  const saysDate = new RegExp(String.raw`^\d{0,4}(?:${years})\d{0,4}$`);
  const parts = texts
    .join(" ")
    .toLowerCase()
    .split(/[\s,;:+?]+/)
    .filter((t) => !SAYS_AMOUNT.test(t));
  return [...new Set(parts.map((t) => t.replace(/[^a-z0-9]/g, "")))].filter(
    (t) => t.length >= 5 && (t.match(/\d/g) ?? []).length >= 4 && !saysDate.test(t),
  );
}

const squashed = (text: string): string => text.replace(/ /g, "");

// --- What a text shows ---

export interface Seen {
  amounts: PrintedAmount[];
  /** Each amount's best way of standing in the text. */
  hows: Map<number, AmountHow>;
  days: number[];
  minutes: number[];
  /** The text in the two spellings, and with no spaces. */
  spelled: string[];
  squashed: string[];
  words: Set<string>;
  /** Every run of GRAM letters of `squashed`: most of what isn't in the text is told by this, without a search. */
  grams: Set<string>;
  /** The words long enough to be one letter off a name's, by their first three letters and by their last three. */
  byStart: Map<string, string[]>;
  byEnd: Map<string, string[]>;
  vendorOf: Map<Names, Look["vendor"]>;
}

/** A name's word is looked for inside others, or with one letter wrong, only from this length. */
const LONG_WORD = 7;
const GRAM = 5;

export function see(text: string, today: CalendarDate): Seen {
  const amounts = printedAmounts(text);
  const hows = new Map<number, AmountHow>();
  for (const { cents, how } of amounts) if (AMOUNT[how] > AMOUNT[hows.get(cents) ?? "none"]) hows.set(cents, how);
  const spelled = spellings(text);
  const letters = spelled.map(squashed);
  const words = new Set(spelled.flatMap((s) => s.trim().split(" ")));
  const grams = new Set<string>();
  for (const s of letters) for (let i = 0; i + GRAM <= s.length; i++) grams.add(s.slice(i, i + GRAM));
  const byStart = new Map<string, string[]>();
  const byEnd = new Map<string, string[]>();
  for (const word of words) {
    if (word.length < LONG_WORD - 1) continue;
    for (const [by, end] of [
      [byStart, word.slice(0, 3)],
      [byEnd, word.slice(-3)],
    ] as const) {
      const known = by.get(end);
      if (known) known.push(word);
      else by.set(end, [word]);
    }
  }
  return {
    amounts,
    hows,
    days: [...printedDays(text, today)],
    minutes: [...printedMinutes(text)],
    spelled,
    squashed: letters,
    words,
    grams,
    byStart,
    byEnd,
    vendorOf: new Map(),
  };
}

/** True when the letters, GRAM of them or more, stand in the text in a row, whatever spaces are between them. */
function holds(seen: Seen, letters: string): boolean {
  return (
    seen.grams.has(letters.slice(0, GRAM)) &&
    seen.grams.has(letters.slice(-GRAM)) &&
    seen.squashed.some((s) => s.includes(letters))
  );
}

/** The days either side of a booking within which a printed day may be the receipt's. */
export const WEEKS = { before: 60, after: 7 };

export function lookFor<L extends BankLine>(seen: Seen, wanted: Wanted<L>): Look {
  const { amountCents, foreignCents } = wanted.line;
  const euro = seen.hows.get(amountCents) ?? "none";
  const foreign = foreignCents === null ? "none" : (seen.hows.get(foreignCents) ?? "none");
  let vendor = seen.vendorOf.get(wanted.names);
  if (vendor === undefined) {
    vendor = vendorLook(seen, wanted.names);
    seen.vendorOf.set(wanted.names, vendor);
  }
  const { minute } = wanted;
  return {
    amount: AMOUNT[foreign] > AMOUNT[euro] ? foreign : euro,
    date: dateLook(seen.days, wanted),
    vendor,
    // The till's clock and the bank's may differ a little.
    minute: minute !== null && seen.minutes.some((m) => Math.abs(m - minute) <= 2),
    reference: wanted.references.some((r) => holds(seen, r)),
  };
}

function dateLook(
  days: readonly number[],
  { booked, bought }: Pick<Wanted<BankLine>, "booked" | "bought">,
): Look["date"] {
  const within = (from: number, to: number): boolean => days.some((d) => d >= from && d <= to);
  if (days.length === 0) return "no-date";
  if (bought !== null && days.includes(bought)) return "bought";
  if (bought !== null && within(bought - 1, bought + 1)) return "day-off";
  if (bought === null && within(booked - 5, booked)) return "near-booking";
  return within(booked - WEEKS.before, booked + WEEKS.after) ? "weeks" : "none";
}

function vendorLook(seen: Seen, { names, words }: Names): Look["vendor"] {
  const isNamed = ({ spelled, letters }: Names["names"][number]): boolean =>
    letters.length >= LONG_WORD ? holds(seen, letters) : seen.spelled.some((s) => s.includes(spelled));
  if (names.some(isNamed)) return "name";
  const hasWord = (word: string): boolean => {
    if (word.length < LONG_WORD || seen.words.has(word)) return seen.words.has(word);
    // One wrong letter leaves the word's first three or its last three as they are.
    const isLike = (w: string): boolean => isOneOff(w, word);
    return (
      (seen.byStart.get(word.slice(0, 3))?.some(isLike) ?? false) ||
      (seen.byEnd.get(word.slice(-3))?.some(isLike) ?? false) ||
      (holds(seen, word) && seen.spelled.some((s) => s.includes(word)))
    );
  };
  return words.some(hasWord) ? "word" : "none";
}

/** True when one letter is wrong, missing or added. */
function isOneOff(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 1) return false;
  let start = 0;
  while (start < a.length && a[start] === b[start]) start++;
  let end = 0;
  while (end < a.length && a[a.length - 1 - end] === b[b.length - 1 - end]) end++;
  return start + end >= Math.max(a.length, b.length) - 1;
}
