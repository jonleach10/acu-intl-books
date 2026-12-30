// A program's money and date display (Settings: Money format and Date format). Pure. Storage stays integer
// cents and DD.MM.YYYY (invariants 1 and 2): these change only what a screen shows.
//
// A Money format is written as an example of 1234.56 as the sheet shows it, e.g. "€1,234.56" or
// "1.234,56 €": the text before the 1 is the prefix, the text after the 56 the suffix, the character between 1
// and 234 the grouping separator (none, a space, ",", "." or "'") and the one between 234 and 56 the decimal mark.

import { type CalendarDate, isValidDate } from "./dates";

/** The Date formats a program may show dates in. */
export const DATE_FORMATS = ["DD.MM.YYYY", "DD/MM/YYYY", "MM/DD/YYYY", "YYYY-MM-DD"] as const;
export type DateFormat = (typeof DATE_FORMATS)[number];

/**
 * Each format's strict pattern, with the day, month and year as named groups. The year has no leading zero:
 * formatDateIn never writes one, and formatDate's storage form of a year below 1000 isn't DD.MM.YYYY.
 */
const DATE_PATTERNS: Record<DateFormat, RegExp> = {
  "DD.MM.YYYY": /^(?<day>\d{2})\.(?<month>\d{2})\.(?<year>[1-9]\d{3})$/,
  "DD/MM/YYYY": /^(?<day>\d{2})\/(?<month>\d{2})\/(?<year>[1-9]\d{3})$/,
  "MM/DD/YYYY": /^(?<month>\d{2})\/(?<day>\d{2})\/(?<year>[1-9]\d{3})$/,
  "YYYY-MM-DD": /^(?<year>[1-9]\d{3})-(?<month>\d{2})-(?<day>\d{2})$/,
};

/**
 * A date written in the format, strictly: two-digit day and month, four-digit year from 1000, the format's own
 * separators, surrounding spaces trimmed, and a real calendar date. formatDateIn's inverse; null for anything else.
 */
export function tryParseDateIn(format: DateFormat, input: string): CalendarDate | null {
  const groups = DATE_PATTERNS[format].exec(input.trim())?.groups;
  if (!groups) return null;
  const date = { year: Number(groups.year), month: Number(groups.month), day: Number(groups.day) };
  return isValidDate(date) ? date : null;
}

/** A date in the format. */
export function formatDateIn(format: DateFormat, { year, month, day }: CalendarDate): string {
  const dd = String(day).padStart(2, "0");
  const mm = String(month).padStart(2, "0");
  const yyyy = String(year);
  switch (format) {
    case "DD.MM.YYYY":
      return `${dd}.${mm}.${yyyy}`;
    case "DD/MM/YYYY":
      return `${dd}/${mm}/${yyyy}`;
    case "MM/DD/YYYY":
      return `${mm}/${dd}/${yyyy}`;
    case "YYYY-MM-DD":
      return `${yyyy}-${mm}-${dd}`;
  }
}

/** How a program shows money, read from its Money format example. */
export interface MoneyFormat {
  /** Text before the number, e.g. "€" or "" (spaces kept). */
  readonly prefix: string;
  /** Text after the number, e.g. " €" or "" (spaces kept). */
  readonly suffix: string;
  /** Between groups of three digits; "" for none. */
  readonly group: string;
  /** Between the whole part and the cents. */
  readonly decimal: "." | ",";
}

const EXAMPLE = /^(?<prefix>[^\d-]*)1(?<group>[^\d]?)234(?<decimal>[.,])56(?<suffix>[^\d-]*)$/;

/**
 * Reads a Money format example of 1234.56. Null when it isn't one, or when it holds "_" or "/": amounts go into
 * receipt file names, where "_" separates the parts and "/" can't appear.
 */
export function parseMoneyFormat(example: string): MoneyFormat | null {
  const m = EXAMPLE.exec(example.trim());
  if (!m?.groups) return null;
  const { prefix = "", group = "", decimal, suffix = "" } = m.groups;
  if (group === decimal) return null;
  if (/[_/]/.test(`${prefix}${group}${suffix}`)) return null;
  return { prefix, suffix, group, decimal: decimal as "." | "," };
}

/**
 * An amount written in the format, into cents: tryParseMoney's algorithm, step for step, with the format's prefix,
 * suffix, grouping and decimal mark in place of "€", "," and ".". A number is taken as euros-and-cents and
 * rounded; outer double quotes (a CSV export's) are stripped; the minus may come before or after the prefix,
 * with no space after it; the symbol may be left out; the cents may be one or two digits or left out. A zero is 0,
 * never -0, with a minus or without. Null for anything else.
 */
export function tryParseMoneyIn(format: MoneyFormat, input: string | number): number | null {
  if (typeof input === "number") {
    return Number.isFinite(input) ? noMinusZero(Math.round(input * 100)) : null;
  }

  let s = input.trim();
  if (s.length >= 2 && s.startsWith('"') && s.endsWith('"')) s = s.slice(1, -1).trim();

  // The minus before or after the prefix: "-€20.00", "€-20.00", "-20.00".
  const prefix = format.prefix.trim();
  const suffix = format.suffix.trim();
  let negative = false;
  if (s.startsWith("-")) {
    negative = true;
    s = s.slice(1);
  }
  if (prefix !== "" && s.startsWith(prefix)) s = s.slice(prefix.length).trim();
  if (!negative && s.startsWith("-")) {
    negative = true;
    s = s.slice(1);
  }
  if (suffix !== "" && s.endsWith(suffix)) s = s.slice(0, -suffix.length).trimEnd();

  const { grouped, plain } = amountPatterns(format);
  if (!(grouped?.test(s) ?? false) && !plain.test(s)) return null;

  const [whole = "0", fraction = ""] = (format.group === "" ? s : s.replaceAll(format.group, "")).split(format.decimal);
  const cents = Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
  return noMinusZero(negative ? -cents : cents);
}

/** 0 for -0: a zero with a minus ("-€0.00") or a number that rounds to minus zero (-0.001) is 0 cents. */
function noMinusZero(cents: number): number {
  return cents === 0 ? 0 : cents;
}

/** money.ts's GROUPED and PLAIN for the format. No grouped pattern when the format has no grouping. */
function amountPatterns(format: MoneyFormat): { grouped: RegExp | null; plain: RegExp } {
  const g = escapeRegExp(format.group);
  const d = escapeRegExp(format.decimal);
  return {
    grouped: format.group === "" ? null : new RegExp(`^\\d{1,3}(?:${g}\\d{3})+(?:${d}\\d{1,2})?$`),
    plain: new RegExp(`^\\d+(?:${d}\\d{1,2})?$`),
  };
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** A character for inside a regular expression's [...]. */
function escapeClassChar(s: string): string {
  return s.replace(/[\]\\^-]/g, "\\$&");
}

/** Text as a Sheets number-format literal: "" for none, a double quote inside escaped as \". */
function sheetLiteral(text: string): string {
  return text === "" ? "" : `"${text.replaceAll('"', '"\\""')}"`;
}

/** A program's money: how it writes, reads and patterns amounts. Storage stays integer cents (invariant 1). */
export interface Money {
  /** Cents as text in the format. For €1,234.56, formatMoney's text. Throws on cents that aren't an integer. */
  format(cents: number): string;
  /** Text in the format, or a number, into cents; null when it isn't an amount. For €1,234.56, tryParseMoney. */
  tryParse(input: string | number): number | null;
  /** tryParse, throwing on anything that isn't an amount. For €1,234.56, parseMoney. */
  parse(input: string | number): number;
  /** Money in, which the sheet shows with a leading "+": the cents of the number the cell holds. moneyInCents. */
  moneyIn(text: string, numberValue: number | null): number | null;
  /** The amount part of a receipt name's pattern, for parseReceiptName: the symbol is required, spaces allowed. */
  readonly namePattern: string;
  /** The Sheets number-format pattern for Amount cells: the prefix and suffix quoted around the number pattern, with or without thousands separators. */
  readonly sheetPattern: string;
}

/** The program's Money, built once from its Money format. Its functions don't use `this`, so they can be passed. */
export function moneyOf(program: { readonly moneyFormat: MoneyFormat }): Money {
  const f = program.moneyFormat;
  const tryParse = (input: string | number): number | null => tryParseMoneyIn(f, input);
  const prefix = f.prefix.trim();
  const suffix = f.suffix.trim();
  return {
    format: (cents) => formatMoneyIn(f, cents),
    tryParse,
    parse: (input) => {
      const cents = tryParse(input);
      if (cents === null) throw new Error(`Not a valid amount: ${JSON.stringify(input)}`);
      return cents;
    },
    moneyIn: (text, numberValue) =>
      text.trim().startsWith("+") && numberValue !== null ? tryParse(numberValue) : null,
    namePattern:
      (prefix === "" ? "" : `${escapeRegExp(prefix)}\\s*`) +
      (f.group === "" ? "\\d*" : `[\\d${escapeClassChar(f.group)}]*`) +
      `\\d(?:${escapeRegExp(f.decimal)}\\d{1,2})?` +
      (suffix === "" ? "" : `\\s*${escapeRegExp(suffix)}`),
    sheetPattern: `${sheetLiteral(f.prefix)}${f.group === "" ? "0.00" : "#,##0.00"}${sheetLiteral(f.suffix)}`,
  };
}

/** Cents as the program shows money. For the current program, exactly formatMoney's text. */
export function formatMoneyFor(program: { readonly moneyFormat: MoneyFormat }, cents: number): string {
  return formatMoneyIn(program.moneyFormat, cents);
}

/** A date as the program shows dates. For the current program, exactly formatDate's text. */
export function formatDateFor(program: { readonly dateFormat: DateFormat }, date: CalendarDate): string {
  return formatDateIn(program.dateFormat, date);
}

/**
 * Money in as the sheet shows it: a "+" before the amount in the format, e.g. "+€30.00" (the sheet's number format
 * with "+€" quoted before the number) or "+30,00 €". Money's moneyIn reads such a cell back. `cents` is the amount, as InboxSheetRow keeps it.
 */
export function formatIncomingIn(format: MoneyFormat, cents: number): string {
  return `+${formatMoneyIn(format, cents)}`;
}

/** Cents in the format: the minus sign comes first, e.g. "-€20.00" or "-20,00 €". */
export function formatMoneyIn(format: MoneyFormat, cents: number): string {
  if (!Number.isInteger(cents)) throw new Error(`Cents must be an integer, got ${cents}`);
  const abs = Math.abs(cents);
  const whole = Math.floor(abs / 100)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, format.group);
  const fraction = (abs % 100).toString().padStart(2, "0");
  return `${cents < 0 ? "-" : ""}${format.prefix}${whole}${format.decimal}${fraction}${format.suffix}`;
}
