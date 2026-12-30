// Amounts are integer cents everywhere. The sheet shows them as "€1,234.56";
// CSV exports quote them ("€7,500.00"); the Sheets API can also hand back numbers.
//
// These four functions are the €1,234.56 Money (program-format.ts), by the names every caller knows.
// Amazon's store text (amazon.de, in €) stays here.

import { type Money, moneyOf, parseMoneyFormat } from "./program-format";

/** The Money of the Money format €1,234.56: the current program's, and amazon.de's. */
export const EURO_MONEY: Money = moneyOf({ moneyFormat: parseMoneyFormat("€1,234.56")! });

/** Parses a sheet amount into cents. Returns null if the text is not a valid amount. */
export function tryParseMoney(input: string | number): number | null {
  return EURO_MONEY.tryParse(input);
}

/**
 * Money in, which the sheet shows as "+€30.00" (number format with "+€" quoted before it): the cents of the number the
 * cell holds. Null when the text does not start with "+" or the cell holds no number.
 */
export function moneyInCents(text: string, numberValue: number | null): number | null {
  return EURO_MONEY.moneyIn(text, numberValue);
}

/** Parses a sheet amount into cents. Throws on invalid input. */
export function parseMoney(input: string | number): number {
  return EURO_MONEY.parse(input);
}

/** Formats cents in the sheet style: 123456 → "€1,234.56", -2000 → "-€20.00". */
export function formatMoney(cents: number): string {
  return EURO_MONEY.format(cents);
}
