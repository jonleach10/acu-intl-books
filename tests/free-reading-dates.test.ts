import { describe, expect, it } from "vitest";
import { type CalendarDate, formatDate, fromDayNumber, toDayNumber } from "../src/shared/dates";
import { dateTokens, pickDates } from "../src/shared/reading/free/dates";

// Synthetic text only.
const TODAY: CalendarDate = { year: 2026, month: 11, day: 19 };
const found = (text: string): string[] => dateTokens(text, TODAY, null).map((t) => formatDate(t.date));
const picked = (text: string): string[] => pickDates(dateTokens(text, TODAY, null)).map(formatDate);

describe("dateTokens: the forms", () => {
  it.each([
    ["13.10.2026", "13.10.2026"],
    ["3.4.2026", "03.04.2026"],
    ["13.10.26", "13.10.2026"],
    ["13/10/2026", "13.10.2026"],
    ["2026-10-13", "13.10.2026"],
    ["13. Oktober 2026", "13.10.2026"],
    ["13 Okt 2026", "13.10.2026"],
    ["13. Okt. 2026", "13.10.2026"],
    ["2. März 2026", "02.03.2026"],
    ["2. Maerz 2026", "02.03.2026"],
    ["1. Dezember 2025", "01.12.2025"],
    ["13.10.2026  12:31", "13.10.2026"],
  ])("%s gives %s", (text, expected) => {
    expect(found(text)).toEqual([expected]);
  });
});

describe("dateTokens: no date", () => {
  it.each([
    ["an impossible day", "31.02.2026"],
    ["an impossible month", "13/13/2026"],
    ["an amount", "1.234,56 €"],
    ["an invoice number", "Rechnung 2026-0042"],
    ["a time", "12:31"],
  ])("%s: %s", (_, text) => {
    expect(found(text)).toEqual([]);
  });

  it("drops a date after today", () => {
    expect(found("20.11.2026")).toEqual([]);
  });

  it("keeps a date from 1 January of last year, and drops one before it", () => {
    expect(found("01.01.2025")).toEqual(["01.01.2025"]);
    expect(found("31.12.2024")).toEqual([]);
  });
});

describe("dateTokens: the years of the finance sheets", () => {
  const JANUARY: CalendarDate = { year: 2027, month: 1, day: 2 };
  const first = toDayNumber({ year: 2023, month: 1, day: 1 });
  const last = toDayNumber({ year: 2027, month: 12, day: 31 });
  const everyDay = Array.from({ length: last - first + 1 }, (_, i) => formatDate(fromDayNumber(first + i))).join("\n");
  const inJanuary = (oldestYear: number | null): string[] =>
    dateTokens(everyDay, JANUARY, oldestYear).map((t) => formatDate(t.date));

  it("keeps a date from 1 January of the oldest listed year, and drops one before it", () => {
    const days = inJanuary(2025);
    expect([days[0], days.at(-1), days.length]).toEqual(["01.01.2025", "02.01.2027", 365 + 365 + 2]);
  });

  it("is last year's 1 January with no list, and never later, whatever the list has", () => {
    const today = inJanuary(null);
    expect([today[0], today.length]).toEqual(["01.01.2026", 365 + 2]);
    expect(inJanuary(2026)).toEqual(today);
    expect(inJanuary(2027)).toEqual(today);
  });
});

describe("dateTokens: labels", () => {
  it("marks a date on a line with a date label", () => {
    expect(
      dateTokens("Rechnungsdatum: 13.10.2026\nLieferdatum 10.10.2026", TODAY, null).map((t) => t.labelled),
    ).toEqual([true, false]);
  });

  it.each(["Datum", "Rechnungsdatum", "Belegdatum", "Kaufdatum", "Leistungsdatum", "DATUM"])(
    "%s is a label",
    (label) => {
      expect(dateTokens(`${label} 13.10.2026`, TODAY, null)[0]!.labelled).toBe(true);
    },
  );

  it.each(["Lieferdatum", "Fälligkeitsdatum", "Fällig am"])("%s is not a label", (label) => {
    expect(dateTokens(`${label} 13.10.2026`, TODAY, null)[0]!.labelled).toBe(false);
  });
});

describe("pickDates", () => {
  it("one labelled date wins over the others", () => {
    expect(picked("Rechnungsdatum 13.10.2026\nLieferdatum 10.10.2026")).toEqual(["13.10.2026"]);
  });

  it("one date printed twice is one date", () => {
    expect(picked("13.10.2026\nBeleg vom 13.10.2026")).toEqual(["13.10.2026"]);
  });

  it("two distinct dates with no label are both kept, so neither is chosen", () => {
    expect(picked("13.10.2026\n14.10.2026")).toEqual(["13.10.2026", "14.10.2026"]);
  });

  it("two distinct labelled dates are both kept, labelled first", () => {
    expect(picked("01.10.2026\nDatum 13.10.2026\nBelegdatum 14.10.2026")).toEqual([
      "13.10.2026",
      "14.10.2026",
      "01.10.2026",
    ]);
  });

  it("no date gives none", () => {
    expect(picked("Muster Laden")).toEqual([]);
  });
});
