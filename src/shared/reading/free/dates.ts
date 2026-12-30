// Free reading: every plausible date printed in a scan's text, and whether the one found is clearly the receipt's own.
// Pure: the run's today is passed in, and dateTokens and readDate never return a piece of the text.
//
// The forms: 13.10.2026, 3.4.2026, 13.10.26 (as 2026), 13/10/2026, 2026-10-13, and 13. Oktober 2026 or
// 13 Okt 2026 (German month names and their short forms). A date is plausible when it's a real calendar
// date, not after today and not before 1 January of last year, or of the oldest listed year when that is earlier.
// These are scan dates, never sheet dates:
// the sheet's strict DD.MM.YYYY (tryParseDate) is untouched, and a chosen date is stored with formatDate.
// printedDays and printedMinutes read more, for finding a bank line's day in the text (find-line.ts).

import { type CalendarDate, compareDates, formatDate, isValidDate, toDayNumber } from "../../dates";
import { fold, wordPattern } from "./words";

export interface DateToken {
  date: CalendarDate;
  /** 0-based line of the text. */
  line: number;
  /** On a line with a date label (Datum, Rechnungsdatum, Belegdatum, Kaufdatum, Leistungsdatum). */
  labelled: boolean;
}

/** Delivery and due dates are left out on purpose: they aren't the day the receipt was made. */
const LABELS = wordPattern(["datum", "rechnungsdatum", "belegdatum", "kaufdatum", "leistungsdatum"]);

/** Folded month names and short forms, by their first three letters. */
const MONTHS: Record<string, number> = {
  jan: 1,
  feb: 2,
  mae: 3,
  mar: 3,
  mrz: 3,
  apr: 4,
  mai: 5,
  may: 5,
  jun: 6,
  jul: 7,
  aug: 8,
  sep: 9,
  okt: 10,
  oct: 10,
  nov: 11,
  dez: 12,
  dec: 12,
};
/** The German names the strict forms take. The loose ones below take English ones too. */
const MONTH_NAMES = [
  "januar",
  "jan",
  "februar",
  "feb",
  "maerz",
  "marz",
  "maer",
  "mar",
  "mrz",
  "april",
  "apr",
  "mai",
  "juni",
  "jun",
  "juli",
  "jul",
  "august",
  "aug",
  "september",
  "sept",
  "sep",
  "oktober",
  "okt",
  "november",
  "nov",
  "dezember",
  "dez",
];

type Ymd = (m: RegExpMatchArray) => { year: number; month: number; day: number };

const FORMS: [RegExp, Ymd][] = [
  [
    /(?<![\p{N}.])(\d{1,2})\.(\d{1,2})\.(\d{4}|\d{2})(?!\p{N})(?![.,]\p{N})/gu,
    (m) => ({ day: Number(m[1]), month: Number(m[2]), year: fullYear(m[3]!) }),
  ],
  [
    /(?<![\p{N}/])(\d{1,2})\/(\d{1,2})\/(\d{4})(?![\p{N}/])/gu,
    (m) => ({ day: Number(m[1]), month: Number(m[2]), year: Number(m[3]) }),
  ],
  [
    /(?<![\p{N}-])(\d{4})-(\d{2})-(\d{2})(?![\p{N}-])/gu,
    (m) => ({ day: Number(m[3]), month: Number(m[2]), year: Number(m[1]) }),
  ],
  [
    new RegExp(String.raw`(?<!\p{N})(\d{1,2})\.?\s+(${MONTH_NAMES.join("|")})(?!\p{L})\.?\s+(\d{4})(?!\p{N})`, "gu"),
    (m) => ({ day: Number(m[1]), month: MONTHS[m[2]!.slice(0, 3)]!, year: Number(m[3]) }),
  ],
];

/** What may stand beside the day a receipt was made. Beside any other word a day may be one of printing or delivery. */
const OWN_DAY = new Set(
  "datum rechnungsdatum belegdatum kaufdatum verkauf kauf uhrzeit zeit uhr am vom um bon beleg kasse nr".split(" "),
);
/**
 * Part of a date that couldn't be read: a letter for a digit or a space inside it, a day with no year, or a year left
 * over from a form not read above.
 */
const UNREAD = /(?<![\p{L}\p{N}])(?=\S*\d)[\doilsbz]{1,2}\s?([./-])\s?[\doilsbz]{1,2}\s?\1|(?<!\d)20[1-3]\d/u;
/** 03/04/2026 is 3 April here and 4 March elsewhere. */
const EITHER_WAY = /(?<!\d)(?:0?[1-9]|1[0-2])\/(?:0?[1-9]|1[0-2])\/\d{4}/u;

/** The dates on a folded line, plausible or not, in reading order. */
function datesOn(line: string): CalendarDate[] {
  return FORMS.flatMap(([pattern, ymd]) => [...line.matchAll(pattern)].map((m) => ({ index: m.index, date: ymd(m) })))
    .sort((a, b) => a.index - b.index)
    .map(({ date }) => date);
}

/** Every plausible date in the text, in reading order. `oldestYear`: of the program's finance sheets, null with no list. */
export function dateTokens(text: string, today: CalendarDate, oldestYear: number | null): DateToken[] {
  const earliest: CalendarDate = { year: Math.min(today.year - 1, oldestYear ?? today.year), month: 1, day: 1 };
  return fold(text)
    .split(/\r?\n/)
    .flatMap((lineText, line) =>
      datesOn(lineText)
        .filter((d) => isValidDate(d) && compareDates(d, today) <= 0 && compareDates(d, earliest) >= 0)
        .map((date) => ({ date, line, labelled: LABELS.test(lineText) })),
    );
}

/** The text folded, with every date in one of the forms taken out, plausible or not, line by line. */
export function withoutDates(text: string): string {
  return fold(text)
    .split(/\r?\n/)
    .map((line) => FORMS.reduce((rest, [pattern]) => rest.replace(pattern, " "), line))
    .join("\n");
}

/**
 * The date, and whether it's unclear that it is the receipt's own: another day is printed too, part of a date couldn't
 * be read, or every line with the date has a word that may make it another day.
 */
export function readDate(
  text: string,
  today: CalendarDate,
  oldestYear: number | null,
): { dates: CalendarDate[]; unclear: boolean } {
  const dates = pickDates(dateTokens(text, today, oldestYear));
  if (dates.length !== 1) return { dates, unclear: false };
  const lines = fold(text).split(/\r?\n/);
  const isOwnDay = (line: string): boolean =>
    datesOn(line).length > 0 && (withoutDates(line).match(/\p{L}{2,}/gu) ?? []).every((w) => OWN_DAY.has(w));
  const isClear =
    lines.flatMap(datesOn).every((d) => compareDates(d, dates[0]!) === 0) &&
    lines.some(isOwnDay) &&
    !lines.some((line) => EITHER_WAY.test(line) || UNREAD.test(withoutDates(line)));
  return { dates, unclear: !isClear };
}

/**
 * The dates the reading may take, distinct: the one labelled date when there's exactly one; else every date,
 * labelled ones first. The reading has a date only when this gives exactly one.
 */
export function pickDates(tokens: readonly DateToken[]): CalendarDate[] {
  const labelled = distinct(tokens.filter((t) => t.labelled).map((t) => t.date));
  if (labelled.length === 1) return labelled;
  return distinct([...labelled, ...tokens.map((t) => t.date)]);
}

const ANY_MONTH = String.raw`(jan|feb|maer|mar|mrz|apr|mai|may|jun|jul|aug|sep|okt|oct|nov|dez|dec)[a-z]*\.?`;
/** Day, month and maybe the year: "13.10.26", "13 / 10 / 2026", and with a slash the American order too. */
const LOOSE_NUMBERS = /(?<![\d.])(\d{1,2})\s?([./-])\s?(\d{1,2})\s?\2\s?(\d{4}|\d{2})(?!\d)/g;
const LOOSE_ISO = /(?<!\d)(20\d{2})\s?[-./]\s?(\d{1,2})\s?[-./]\s?(\d{1,2})(?!\d)/g;
/** "13. Oktober 2026", "13th of October", "13-Oct-26". */
const DAY_THEN_NAME = new RegExp(
  String.raw`(?<!\d)(\d{1,2})(?:st|nd|rd|th|\.)?[\s-]*(?:of )?${ANY_MONTH}(?!\p{L})[\s,-]*(\d{4}|\d{2}(?![\d:.]))?`,
  "gu",
);
/** "October 13, 2026", "Oct 13". */
const NAME_THEN_DAY = new RegExp(
  String.raw`(?<!\p{L})${ANY_MONTH}(?!\p{L})\s*(\d{1,2})(?:st|nd|rd|th)?(?!\d)(?:[\s,]+(\d{4}))?`,
  "gu",
);
/** "13.10." with no year. */
const NO_YEAR = /(?<![\d.,])(\d{2})\.(\d{2})\.(?!\s?\d)/g;

/**
 * Every day that may be printed, as day numbers (toDayNumber), in more forms than dateTokens reads and after today too.
 * It is for looking for a day that is already known, so it may read too much: a day with no year is this year's and last
 * year's, and 03/04/2026 is two days.
 */
export function printedDays(text: string, today: CalendarDate): Set<number> {
  const folded = fold(text);
  const days = new Set<number>();
  const add = (year: number, month: number, day: number): void => {
    const date = { year, month, day };
    if (year >= today.year - 2 && year <= today.year + 1 && isValidDate(date)) days.add(toDayNumber(date));
  };
  const addNamed = (year: string | undefined, name: string, day: string): void => {
    const years = year === undefined ? [today.year - 1, today.year] : [fullYear(year)];
    for (const y of years) add(y, MONTHS[name.slice(0, 3)]!, Number(day));
  };
  for (const [, day, mark, month, year] of folded.matchAll(LOOSE_NUMBERS)) {
    add(fullYear(year!), Number(month), Number(day));
    if (mark === "/") add(fullYear(year!), Number(day), Number(month));
  }
  for (const [, year, month, day] of folded.matchAll(LOOSE_ISO)) add(Number(year), Number(month), Number(day));
  for (const [, day, name, year] of folded.matchAll(DAY_THEN_NAME)) addNamed(year, name!, day!);
  for (const [, name, day, year] of folded.matchAll(NAME_THEN_DAY)) addNamed(year, name!, day!);
  for (const [, day, month] of folded.matchAll(NO_YEAR))
    for (const year of [today.year - 1, today.year]) add(year, Number(month), Number(day));
  return days;
}

/** A label for the day a receipt was made, in German or English. */
const OWN_LABEL = wordPattern([
  ..."datum rechnungsdatum belegdatum kaufdatum verkaufsdatum ausstellungsdatum date".split(" "),
  ..."paid on|issued on|purchased on".split("|"),
]);
/** What makes a day another one: "Due date", "Next billing date", "Datum der Lieferung". */
const OTHER_DAY =
  /due|next|renew|expir|until|deliver|ship|print|start|end(?!\p{L})|faellig|fallig|gueltig|gultig|liefer|druck|zahlbar|reise/u;

/** The days of printedDays, up to today, that stand beside a label for the receipt's own, or on the line below one. */
export function labelledDays(text: string, today: CalendarDate): Set<number> {
  const lines = fold(text)
    .split(/\r?\n/)
    .filter((l) => l.trim() !== "");
  const last = toDayNumber(today);
  const upToToday = (line: string): number[] => [...printedDays(line, today)].filter((d) => d <= last);
  return new Set(
    lines.flatMap((line, i) => {
      if (!OWN_LABEL.test(line) || OTHER_DAY.test(line)) return [];
      const beside = upToToday(line);
      return beside.length > 0 ? beside : upToToday(lines[i + 1] ?? "");
    }),
  );
}

/** Every time of day printed, in minutes since midnight. */
export function printedMinutes(text: string): Set<number> {
  const minutes = new Set<number>();
  for (const [, hours, mins, half] of fold(text).matchAll(
    /(?<![\d:.,])([01]?\d|2[0-3])\s?:\s?([0-5]\d)(?!\d)(?::[0-5]\d)?\s*(am|pm)?/g,
  )) {
    const hour = Number(hours);
    const in24 = half === "pm" && hour < 12 ? hour + 12 : half === "am" && hour === 12 ? 0 : hour;
    minutes.add(in24 * 60 + Number(mins));
  }
  return minutes;
}

function distinct(dates: readonly CalendarDate[]): CalendarDate[] {
  const seen = new Map<string, CalendarDate>();
  for (const d of dates) if (!seen.has(formatDate(d))) seen.set(formatDate(d), d);
  return [...seen.values()];
}

function fullYear(digits: string): number {
  return digits.length === 2 ? 2000 + Number(digits) : Number(digits);
}
