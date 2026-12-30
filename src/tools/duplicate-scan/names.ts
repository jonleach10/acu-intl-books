// Receipt file names in the month folders, read for their amount and date. Pure.
//
// The standard shape is "Vendor_€22.22_10.06.2026.pdf". A name typed by hand may have: a junk suffix after
// ".pdf" ("... .pdf (("), a space after the underscore ("_ €333.33"), an amount with no cents ("€111"),
// the date as MM.DD.YYYY when the first part is over 12, and several amounts joined by "+" (summed).

import { type CalendarDate, tryParseDate } from "../../shared/dates";
import { tryParseMoney } from "../../shared/money";

const AMOUNT = String.raw`€\s*[\d,]*\d(?:\.\d{1,2})?`;
const NAME = new RegExp(String.raw`^(.+)_\s*(${AMOUNT}(?:\s*\+\s*${AMOUNT})*)_(\d{2})\.(\d{2})\.(\d{4})`);

export interface ParsedName {
  vendor: string;
  amountCents: number;
  date: CalendarDate;
}

/** The vendor, amount (summed over "+" parts) and date in a receipt file name, or null. */
export function parseReceiptName(name: string): ParsedName | null {
  const m = NAME.exec(name.trim());
  if (!m) return null;

  let total = 0;
  for (const part of m[2]!.split("+")) {
    const cents = tryParseMoney(part.replace(/\s+/g, ""));
    if (cents === null) return null;
    total += cents;
  }

  // "09.18.2026": the second part cannot be a month, so the first is.
  const [a, b, year] = [m[3]!, m[4]!, m[5]!];
  const swap = Number(a) <= 12 && Number(b) > 12;
  const date = tryParseDate(swap ? `${b}.${a}.${year}` : `${a}.${b}.${year}`);
  return date === null ? null : { vendor: m[1]!, amountCents: total, date };
}
