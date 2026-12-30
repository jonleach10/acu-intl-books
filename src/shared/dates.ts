// Calendar dates without time zones. The sheet and filenames use strict DD.MM.YYYY.

export interface CalendarDate {
  year: number;
  month: number; // 1–12
  day: number; // 1–31
}

/**
 * The year is from 1000, as tryParseDateIn's: formatDate writes a year below 1000 without its leading zero, so it
 * wouldn't round-trip, and `Date.UTC` reads years 0 to 99 as 1900 to 1999.
 */
const DMY = /^(\d{2})\.(\d{2})\.([1-9]\d{3})$/;

export const MONTH_NAMES = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
] as const;

export function isValidDate({ year, month, day }: CalendarDate): boolean {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return false;
  if (month < 1 || month > 12 || day < 1) return false;
  return day <= daysInMonth(year, month);
}

export function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/**
 * Parses strict DD.MM.YYYY, with a year from 1000. Returns null for anything else, including impossible dates like
 * 31.02.2026 and years with a leading zero like 01.01.0999.
 */
export function tryParseDate(input: string): CalendarDate | null {
  const m = DMY.exec(input.trim());
  if (!m) return null;
  const date = { day: Number(m[1]), month: Number(m[2]), year: Number(m[3]) };
  return isValidDate(date) ? date : null;
}

export function parseDate(input: string): CalendarDate {
  const date = tryParseDate(input);
  if (!date) throw new Error(`Not a valid DD.MM.YYYY date: ${JSON.stringify(input)}`);
  return date;
}

export function formatDate({ year, month, day }: CalendarDate): string {
  return `${pad2(day)}.${pad2(month)}.${year}`;
}

/** Days since 1970-01-01, for differences and ordering. */
export function toDayNumber({ year, month, day }: CalendarDate): number {
  return Date.UTC(year, month - 1, day) / 86_400_000;
}

/** Google Sheets date serial (days since 30.12.1899). */
const SHEETS_EPOCH_OFFSET = 25_569;

export function toSheetsSerial(date: CalendarDate): number {
  return toDayNumber(date) + SHEETS_EPOCH_OFFSET;
}

export function fromSheetsSerial(serial: number): CalendarDate {
  return fromDayNumber(Math.floor(serial) - SHEETS_EPOCH_OFFSET);
}

export function fromDayNumber(dayNumber: number): CalendarDate {
  const d = new Date(dayNumber * 86_400_000);
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() };
}

export function addDays(date: CalendarDate, days: number): CalendarDate {
  return fromDayNumber(toDayNumber(date) + days);
}

/** b − a in days. */
export function daysBetween(a: CalendarDate, b: CalendarDate): number {
  return toDayNumber(b) - toDayNumber(a);
}

export function compareDates(a: CalendarDate, b: CalendarDate): number {
  return toDayNumber(a) - toDayNumber(b);
}

function pad2(n: number): string {
  return n.toString().padStart(2, "0");
}
