// How long a receipt with no bank line holds its month open (#672): which day its age counts from, and the 60 days.

import { describe, expect, it } from "vitest";
import { formatDate, parseDate } from "../src/shared/dates";
import { isPastItsMonth, receiptDay } from "../src/shared/items/older";

const OCTOBER = { year: 2026, month: 10 };
const NOVEMBER = { year: 2026, month: 11 };
const FEBRUARY = { year: 2026, month: 2 };

describe("the day an open receipt's age counts from", () => {
  it.each([
    ["the day its wait counts from, when that is in its month", OCTOBER, "27.10.2026", "27.10.2026"],
    ["its month's last day, when it doesn't wait", NOVEMBER, null, "30.11.2026"],
    ["its month's last day, when its wait counts from a later month", FEBRUARY, "05.12.2026", "28.02.2026"],
    ["its month's last day, when its wait counts from that month a year later", FEBRUARY, "05.02.2027", "28.02.2026"],
  ])("is %s", (_, month, waitFrom, day) => {
    expect(formatDate(receiptDay(month, waitFrom === null ? null : parseDate(waitFrom)))).toBe(day);
  });
});

describe("a receipt with no bank line", () => {
  it.each([
    ["27.10.2026", "26.12.2026", "27.12.2026"],
    ["30.11.2026", "29.01.2027", "30.01.2027"],
    ["28.02.2026", "29.04.2026", "30.04.2026"],
  ])("of %s still holds its month on its 60th day, %s, and doesn't on %s", (day, sixtieth, next) => {
    const isPast = (today: string) => isPastItsMonth(parseDate(day), parseDate(today));
    expect([isPast(day), isPast(sixtieth), isPast(next)]).toEqual([false, false, true]);
  });
});
