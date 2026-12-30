// Properties of dates (invariant 2: strict DD.MM.YYYY): strict text and calendar dates round-trip, impossible days and
// months and loose shapes are refused, in storage and in every Date format a program may show. The calendar here is
// the test's own (the Gregorian leap rule), not dates.ts's. Fixed seeds.

import { describe, expect, it } from "vitest";
import { type CalendarDate, formatDate, fromSheetsSerial, toSheetsSerial, tryParseDate } from "../src/shared/dates";
import { DATE_FORMATS, type DateFormat, formatDateIn, tryParseDateIn } from "../src/shared/program-format";
import { forAll, type Gen } from "./helpers/property";

const RUNS = 1000;

const isLeap = (y: number): boolean => y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0);
const DAYS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
const daysIn = (y: number, m: number): number => (m === 2 && isLeap(y) ? 29 : DAYS[m - 1]!);

const pad = (n: number): string => String(n).padStart(2, "0");

/** Day, month and year as written in the format, by the test's own rule. */
function write(format: DateFormat, { year, month, day }: CalendarDate): string {
  const [dd, mm] = [pad(day), pad(month)];
  return {
    "DD.MM.YYYY": `${dd}.${mm}.${year}`,
    "DD/MM/YYYY": `${dd}/${mm}/${year}`,
    "MM/DD/YYYY": `${mm}/${dd}/${year}`,
    "YYYY-MM-DD": `${year}-${mm}-${dd}`,
  }[format];
}

/** Years from 1000: DD.MM.YYYY's four digits with no leading zero. Leap days and month ends often. */
function date(g: Gen): CalendarDate {
  const year = g.pick([
    () => g.int(1000, 9999),
    () => g.int(1990, 2040),
    () => g.pick([1600, 1900, 2000, 2100, 2400]),
  ])();
  const month = g.int(1, 12);
  const day = g.pick([() => g.int(1, daysIn(year, month)), () => daysIn(year, month), () => 1])();
  return { year, month, day };
}

/** Any four-digit year, 0000 to 9999, most often below 1000 and below 100, where `Date.UTC` reads 1900 on. */
function anyYear(g: Gen): number {
  return g.pick([
    () => g.int(0, 9999),
    () => g.int(0, 999),
    () => g.int(0, 99),
    () => g.pick([0, 4, 100, 400, 999, 1000, 1600, 2000]),
  ])();
}

/** A real date, by the test's calendar, in any four-digit year. */
function anyYearDate(g: Gen): CalendarDate {
  const year = anyYear(g);
  const month = g.int(1, 12);
  const day = g.pick([() => g.int(1, daysIn(year, month)), () => daysIn(year, month), () => 1])();
  return { year, month, day };
}

/** DD.MM.YYYY with the year as four digits, leading zeros kept: "01.01.0999". */
const writeYear4 = ({ year, month, day }: CalendarDate): string =>
  `${pad(day)}.${pad(month)}.${String(year).padStart(4, "0")}`;

/** Years that aren't leap: two century years the 400 rule leaves out, and years around now. */
const NOT_LEAP = [1900, 2100, 2023, 2025, 2026, 2027];
/** A year from 1000 that isn't a multiple of 4: a leap year (from 1000, multiple of 4) plus 1 to 3. */
const notMultipleOf4 = (g: Gen): number => 1000 + 4 * g.int(0, 2249) + g.int(1, 3);

/**
 * A day or month that isn't one, with the rest real. A day past the month's end is most often the day just after it,
 * the realistic wrong day (31.04, 30.02 or 29.02, 32.01), since a check of `day <= 31` alone refuses the rest.
 */
function impossible(g: Gen): CalendarDate {
  const { year, month } = date(g);
  const end = daysIn(year, month);
  return g.pick([
    () => ({ year, month, day: g.int(end + 1, Math.max(end + 1, 31)) }),
    () => ({ year, month: g.pick([4, 6, 9, 11]), day: 31 }),
    () => ({ year, month: 2, day: g.int(daysIn(year, 2) + 1, 31) }),
    () => ({ year, month, day: g.int(32, 99) }),
    () => ({ year, month, day: 0 }),
    () => ({ year, month: g.int(13, 99), day: g.int(1, 28) }),
    () => ({ year, month: 0, day: g.int(1, 28) }),
    () => ({ year: g.pick(NOT_LEAP), month: 2, day: 29 }),
    () => ({ year: notMultipleOf4(g), month: 2, day: 29 }),
  ])();
}

/** A real date written loosely: one-digit parts, other separators, the year first or short, or extra text. */
function loose(g: Gen): string {
  const d = date(g);
  const [dd, mm] = [pad(d.day), pad(d.month)];
  return g.pick([
    () => `${g.int(1, 9)}.${mm}.${d.year}`,
    () => `${dd}.${g.int(1, 9)}.${d.year}`,
    () => `${dd}.${mm}.${String(d.year).slice(2)}`,
    () => `${dd}${g.pick(["/", "-", " ", ",", ""])}${mm}${g.pick(["/", "-", " ", ","])}${d.year}`,
    () => `${d.year}-${mm}-${dd}`,
    () => `${dd}.${mm}.${d.year}${g.pick(["x", ".", " 12:00", "0"])}`,
    () => `${g.pick(["x", "+", "0"])}${dd}.${mm}.${d.year}`,
  ])();
}

describe("dates: strict DD.MM.YYYY", () => {
  it("formats then parses back to the same date", () => {
    forAll({ seed: 201, runs: RUNS }, date, (d) => {
      expect(tryParseDate(formatDate(d))).toEqual(d);
    });
  });

  it("parses then formats back to the same text, spaces around it trimmed", () => {
    forAll(
      { seed: 202, runs: RUNS },
      (g) => ({ text: write("DD.MM.YYYY", date(g)), around: g.pick(["", " ", "\t"]) }),
      ({ text, around }) => {
        expect(formatDate(tryParseDate(`${around}${text}${around}`)!)).toBe(text);
      },
    );
  });

  it("refuses a day or month that isn't one", () => {
    forAll(
      { seed: 203, runs: RUNS },
      (g) => write("DD.MM.YYYY", impossible(g)),
      (text) => {
        expect(tryParseDate(text)).toBeNull();
      },
    );
  });

  it("refuses a real date written loosely", () => {
    forAll({ seed: 204, runs: RUNS }, loose, (text) => {
      expect(tryParseDate(text)).toBeNull();
    });
  });

  it("reads a date back from its Sheets serial", () => {
    forAll({ seed: 205, runs: RUNS }, date, (d) => {
      expect(fromSheetsSerial(toSheetsSerial(d))).toEqual(d);
    });
  });

  it("refuses a year below 1000, and formats back to the same text every date it takes, for any four digits", () => {
    forAll(
      { seed: 206, runs: RUNS },
      (g) => writeYear4(anyYearDate(g)),
      (text) => {
        const d = tryParseDate(text);
        expect(d === null).toBe(Number(text.slice(6)) < 1000);
        if (d !== null) expect(formatDate(d)).toBe(text);
      },
    );
  });

  it("takes 29 February in exactly the leap years from 1000, by the Gregorian rule, for any four digits", () => {
    forAll(
      { seed: 207, runs: RUNS },
      (g) => g.pick([() => anyYear(g), () => 4 * g.int(0, 2499)])(),
      (year) => {
        const text = writeYear4({ year, month: 2, day: 29 });
        expect([text, tryParseDate(text) !== null]).toEqual([text, year >= 1000 && isLeap(year)]);
      },
    );
  });

  it("reads back from its Sheets serial every date it takes, for any four digits", () => {
    forAll({ seed: 208, runs: RUNS }, anyYearDate, (d) => {
      const parsed = tryParseDate(writeYear4(d));
      if (parsed !== null) expect(fromSheetsSerial(toSheetsSerial(parsed))).toEqual(d);
    });
  });
});

describe("dates: any program's Date format", () => {
  it("formats as the test writes it, then parses back to the same date", () => {
    forAll(
      { seed: 211, runs: RUNS },
      (g) => ({ format: g.pick(DATE_FORMATS), d: date(g) }),
      ({ format, d }) => {
        expect(formatDateIn(format, d)).toBe(write(format, d));
        expect(tryParseDateIn(format, write(format, d))).toEqual(d);
      },
    );
  });

  it("refuses a day or month that isn't one", () => {
    forAll(
      { seed: 212, runs: RUNS },
      (g) => ({ format: g.pick(DATE_FORMATS), d: impossible(g) }),
      ({ format, d }) => {
        expect(tryParseDateIn(format, write(format, d))).toBeNull();
      },
    );
  });
});
