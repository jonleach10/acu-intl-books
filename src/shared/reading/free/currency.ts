// Free reading: does a receipt show money in a currency other than the euro? Pure: a yes or a no, never a piece of
// the text. A currency named in words is caught with the total (totals.ts), but not on an item's own line.

/** Every other currency's ISO code, from the platform's own list. Capitals only: "all" and "top" are words too. */
const CODES = Intl.supportedValuesOf("currency")
  .filter((code) => code !== "EUR")
  .join("|");
/** Any currency sign but the euro's, or another code beside a digit. */
const OTHER_CURRENCY = [
  /(?!€)\p{Sc}/u,
  new RegExp(String.raw`(?<![\p{L}\p{N}])(?:${CODES})\s*[-\u2212]?\d|\d\s*(?:${CODES})(?![\p{L}\p{N}])`, "u"),
];

export function showsOtherCurrency(text: string): boolean {
  return OTHER_CURRENCY.some((p) => p.test(text));
}
