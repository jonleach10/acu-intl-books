// Receipt file names: "<vendor>_<amount>_<DD.MM.YYYY>.pdf", with a "(n)" suffix right before ".pdf"
// when the name is already taken. Pure functions; the caller supplies the names found in the folder.
// Names are compared exactly (case-sensitive) because Drive allows names that differ only by case.

import { type CalendarDate, compareDates, formatDate } from "../../shared/dates";
import { formatMoney } from "../../shared/money";

const SUFFIXED = /^(.*[^ ])\(([1-9]\d*)\)\.pdf$/;

/**
 * "Amazon_€20.00_15.06.2026.pdf". The amount is always positive: refunds too. A `marker` goes in brackets
 * before ".pdf" ("… (combined 3).pdf"); it is not a "(n)" suffix, so resolveNames leaves it alone.
 */
export function receiptBaseName(vendor: string, amountCents: number, date: CalendarDate, marker?: string): string {
  if (vendor === "" || vendor.includes("/") || vendor.includes("_")) {
    throw new Error(`Not a valid vendor name: ${JSON.stringify(vendor)}`);
  }
  if (!Number.isInteger(amountCents) || amountCents <= 0) {
    throw new Error(`Receipt amount must be a positive whole number of cents, got ${amountCents}`);
  }
  if (marker !== undefined && (marker === "" || /[/)]/.test(marker))) {
    throw new Error(`Not a valid name marker: ${JSON.stringify(marker)}`);
  }
  return `${vendor}_${formatMoney(amountCents)}_${formatDate(date)}${marker === undefined ? "" : ` (${marker})`}.pdf`;
}

/**
 * A Missing Receipt Form the program filled in for a row with no receipt: "Kaufmuster_€38.27_17.03.2026_MDR.pdf".
 * The "_MDR" tag is part of the base name, so a "(n)" suffix goes after it.
 */
export function mdrBaseName(vendor: string, amountCents: number, date: CalendarDate): string {
  return `${receiptBaseName(vendor, amountCents, date).slice(0, -".pdf".length)}_MDR.pdf`;
}

/** One invoice for several charges: the invoice total and the earliest linked bank date. */
export function sharedInvoiceBaseName(
  vendor: string,
  invoiceTotalCents: number,
  linkedBankDates: readonly CalendarDate[],
  marker?: string,
): string {
  const earliest = linkedBankDates.reduce<CalendarDate | null>(
    (best, date) => (best === null || compareDates(date, best) < 0 ? date : best),
    null,
  );
  if (earliest === null) throw new Error("A shared invoice needs at least one linked bank date");
  return receiptBaseName(vendor, invoiceTotalCents, earliest, marker);
}

/**
 * "X(3).pdf" → { base: "X.pdf", number: 3 }. Only "(digits)" right before ".pdf" counts, and the
 * number starts at 1: "X (3).pdf" and "X(0).pdf" are not suffixed.
 */
export function splitSuffix(name: string): { base: string; number: number | null } {
  const m = SUFFIXED.exec(name);
  if (!m) return { base: name, number: null };
  return { base: `${m[1]}.pdf`, number: Number(m[2]) };
}

/**
 * A file name in the form a base name has, for comparing an existing receipt with a proposed name:
 * a "(n)" or " (n)" suffix goes, and broken extensions (".PDF", "pdf.pdf", ".pdfk", none) become ".pdf".
 */
export function comparableName(name: string): string {
  const stem = name.replace(/(?:\.?pdf)*\.pdfk?$/i, "").replace(/ ?\([1-9]\d*\)$/, "");
  return `${stem}.pdf`;
}

/**
 * One final name per new base name, in input order, distinct from each other and from `existingNames`.
 * An unsuffixed existing "X.pdf" counts as number 1, so "X.pdf" and "X(1).pdf" are both number 1.
 * Existing files are never renamed.
 */
export function resolveNames(newBaseNames: readonly string[], existingNames: readonly string[]): string[] {
  for (const name of newBaseNames) {
    if (!name.endsWith(".pdf")) throw new Error(`New receipt name must end in .pdf: ${JSON.stringify(name)}`);
    if (splitSuffix(name).number !== null) {
      throw new Error(`New receipt name must not carry a (n) suffix: ${JSON.stringify(name)}`);
    }
  }

  const taken = new Map<string, number>();
  for (const name of existingNames) {
    const { base, number } = splitSuffix(name);
    taken.set(base, Math.max(taken.get(base) ?? 0, number ?? 1));
  }

  const groupSize = new Map<string, number>();
  for (const name of newBaseNames) groupSize.set(name, (groupSize.get(name) ?? 0) + 1);

  const given = new Map<string, number>();
  return newBaseNames.map((base) => {
    const already = taken.get(base) ?? 0;
    const index = (given.get(base) ?? 0) + 1;
    given.set(base, index);

    if (already === 0 && groupSize.get(base) === 1) return base;
    return `${base.slice(0, -".pdf".length)}(${already + index}).pdf`;
  });
}
