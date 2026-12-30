import { describe, expect, it } from "vitest";
import { addDays, daysBetween, formatDate, parseDate, tryParseDate } from "../src/shared/dates";

describe("parseDate", () => {
  it("parses strict DD.MM.YYYY", () => {
    expect(parseDate("25.03.2026")).toEqual({ day: 25, month: 3, year: 2026 });
    expect(parseDate(" 01.01.2026 ")).toEqual({ day: 1, month: 1, year: 2026 });
  });

  it("accepts 29 February only in leap years", () => {
    expect(tryParseDate("29.02.2028")).not.toBeNull();
    expect(tryParseDate("29.02.2026")).toBeNull();
  });

  it("takes years from 1000: a year below has a leading zero, which formatDate doesn't write", () => {
    expect(tryParseDate("01.01.1000")).toEqual({ day: 1, month: 1, year: 1000 });
    expect(tryParseDate("31.12.9999")).toEqual({ day: 31, month: 12, year: 9999 });
    expect(tryParseDate("31.12.0999")).toBeNull();
  });

  it.each([
    "",
    "1.3.2026",
    "25.3.2026",
    "25/03/2026",
    "2026-03-25",
    "31.04.2026",
    "00.01.2026",
    "15.13.2026",
    "25.03.26",
    "25.03.2026x",
    "01.01.0999",
    "29.02.0000",
    "24.09.0078",
    "01.01.0000",
  ])("rejects %j", (input) => {
    expect(tryParseDate(input)).toBeNull();
    expect(() => parseDate(input)).toThrow(/DD\.MM\.YYYY/);
  });
});

describe("formatDate", () => {
  it("zero-pads", () => {
    expect(formatDate({ day: 2, month: 6, year: 2026 })).toBe("02.06.2026");
  });
});

describe("date arithmetic", () => {
  it("counts days across month and year ends", () => {
    expect(daysBetween(parseDate("29.03.2026"), parseDate("01.04.2026"))).toBe(3);
    expect(daysBetween(parseDate("30.12.2026"), parseDate("02.01.2027"))).toBe(3);
    expect(daysBetween(parseDate("02.04.2026"), parseDate("30.03.2026"))).toBe(-3);
  });

  it("is unaffected by the DST change (29.03.2026 in Germany)", () => {
    expect(daysBetween(parseDate("28.03.2026"), parseDate("30.03.2026"))).toBe(2);
  });

  it("adds days", () => {
    expect(formatDate(addDays(parseDate("30.06.2026"), 3))).toBe("03.07.2026");
    expect(formatDate(addDays(parseDate("01.03.2026"), -1))).toBe("28.02.2026");
  });
});
