// Which receipts are older ones, for the pile of their own, and how long one with no bank line holds its month open. Pure.

import { addDays, type CalendarDate, compareDates, daysInMonth } from "../dates";
import type { YearMonth } from "./line";

/** Whether the month is before the last calendar month. One that isn't known isn't, so that its receipt is never put behind the others. */
export function isOlder(month: YearMonth | null, today: CalendarDate): boolean {
  return month !== null && monthsUpTo(month) < monthsUpTo(today) - 1;
}

const monthsUpTo = ({ year, month }: YearMonth): number => year * 12 + month;

/** How long a receipt with no bank line holds its month open. */
const HOLDS_ITS_MONTH_DAYS = 60;

/**
 * The day an open receipt's age counts from. Its item doesn't store the receipt's own day, so it is the day its wait counts
 * from when that is in its month, else the month's last day. The receipt's own day is never after it.
 */
export function receiptDay({ year, month }: YearMonth, waitFrom: CalendarDate | null): CalendarDate {
  if (waitFrom?.year === year && waitFrom.month === month) return waitFrom;
  return { year, month, day: daysInMonth(year, month) };
}

/** Whether a receipt with no bank line is too old to hold its month open. On its 60th day it still does. */
export function isPastItsMonth(day: CalendarDate, today: CalendarDate): boolean {
  return compareDates(today, addDays(day, HOLDS_ITS_MONTH_DAYS)) > 0;
}
