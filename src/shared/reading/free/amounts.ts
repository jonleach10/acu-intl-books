// Free reading: every amount printed in a scan's text, as cents. Pure: no I/O and no package, and moneyTokens
// returns numbers and positions only, never a piece of the text.
//
// The forms, each with an optional €, EUR or Euro before or after:
// - German: 24,50 and 1.234,56 (an optional dot per group of three);
// - whole euros with a dash: 250,- and 250,-- and 250,– and 5.250,-€;
// - whole euros right beside a currency mark: 250€, 250 €, EUR 250. Without the mark a bare number is a
//   year, a house number or an ID, never money;
// - dot decimals with a currency mark and exactly two decimals: €25.00, 25.00 EUR.
// A minus right before or after (-15,00, 15,00-) makes the token negative.
// printedAmounts reads more, for finding a bank line's amount in the text (find-line.ts).

import { fold } from "./words";

export interface MoneyToken {
  /** Signed: a printed minus makes it negative. */
  cents: number;
  /** 0-based line of the text. */
  line: number;
  /** Where the token starts in its line, and how many characters it takes. */
  column: number;
  length: number;
}

const CURRENCY = String.raw`(?:€|Euro|EUR)`;
/** Space inside a token: a space, a tab, a no-break space (U+00A0) or a narrow no-break space (U+202F). */
const GAP = String.raw`[ \t\u00a0\u202f]*`;
/** A whole number of euros, with or without a dot per group of three. */
const GERMAN_WHOLE = String.raw`(?:\d{1,3}(?:\.\d{3})+|\d+)`;
/** The same with commas, for the dot-decimal form. */
const DOT_WHOLE = String.raw`(?:\d{1,3}(?:,\d{3})+|\d+)`;

const NUMBER = [
  String.raw`(?<german>${GERMAN_WHOLE}),(?<germanCents>\d{2})`,
  String.raw`(?<dash>${GERMAN_WHOLE}),(?:--|[-–])`,
  String.raw`(?<dot>${DOT_WHOLE})\.(?<dotCents>\d{2})`,
  String.raw`(?<whole>${GERMAN_WHOLE})`,
].join("|");

/**
 * One token: a minus, a currency mark, the number, a minus, a currency mark. It may not start inside a word
 * or a number, nor end inside a number or before a percent sign.
 */
const TOKEN = new RegExp(
  String.raw`(?<![\p{L}\p{N}.,])(?<minusBefore>-)?(?:(?<currencyBefore>${CURRENCY})${GAP}(?<minusAfterMark>-)?)?(?:${NUMBER})(?![\p{N}])(?![.,]\p{N})(?<minusAfter>-(?![\p{N}]))?(?:${GAP}(?<currencyAfter>${CURRENCY})(?!\p{L}))?(?!${GAP}%)`,
  "gu",
);

/** Every amount in the text, in reading order. */
export function moneyTokens(text: string): MoneyToken[] {
  const tokens: MoneyToken[] = [];
  text.split(/\r?\n/).forEach((lineText, line) => {
    if (!/\d/.test(lineText)) return;
    for (const m of lineText.matchAll(TOKEN)) {
      const g = m.groups!;
      const marked = g.currencyBefore !== undefined || g.currencyAfter !== undefined;
      const unsigned = centsOf(g, marked);
      if (unsigned === null) continue;
      const negative = g.minusBefore !== undefined || g.minusAfterMark !== undefined || g.minusAfter !== undefined;
      tokens.push({ cents: negative ? -unsigned : unsigned, line, column: m.index, length: m[0].length });
    }
  });
  return tokens;
}

/** The text with every amount taken out, line by line: what a line says beside its amounts. */
export function withoutMoney(text: string): string {
  const lines = text.split(/\r?\n/);
  // From the last back, so what is before a token stays where it was.
  for (const t of moneyTokens(text).reverse()) {
    const line = lines[t.line]!;
    lines[t.line] = `${line.slice(0, t.column)} ${line.slice(t.column + t.length)}`;
  }
  return lines.join("\n");
}

/**
 * How an amount stands in a text: on a line that speaks of a total or a payment, or the line below one; anywhere else;
 * or only with a slip of the reader's, such as O for 0 or a space for the comma.
 */
export type AmountHow = "total" | "printed" | "slip";

export interface PrintedAmount {
  /** Without its sign. */
  cents: number;
  /** 0-based line of the text. */
  line: number;
  how: AmountHow;
}

const PAYMENT_LINE =
  /total|summe|gesamt|betrag|zahlen|bezahlt|zahlung|amount|paid|charged|payment|balance due|visa|mastercard|girocard|kreditkarte|debit|karte|\bec\b/;
/**
 * 12,34 and 12.34 with no mark needed, groups of three set off by a dot, a comma or an apostrophe. At most three groups
 * here and below: a long row of them would be read again from each one, which takes minutes on a text made for it.
 */
const DECIMALS = /(?<![\d.,])(\d{1,3}(?:[.,'’]\d{3}){1,3}|\d+)[.,](\d{2})(?!\d)(?![.,]\d)(?!\s*%)/g;
/** The same with groups set off by a space. */
const SPACED_GROUPS = /(?<![\d.,])(\d{1,3}(?:[ \u00a0\u202f]\d{3}){1,3})[.,](\d{2})(?!\d)(?![.,]\d)(?!\s*%)/g;
/** Whole amounts beside another currency's mark. moneyTokens reads the euro's. */
const OTHER_WHOLE = [
  /(?:\$|£|\busd\b)\s*(\d{1,3}(?:[.,]\d{3})+|\d+)(?!\d)(?![.,]\d)/gi,
  /(?<![\d.,])(\d{1,3}(?:[.,]\d{3})+|\d+)\s*usd\b/gi,
];
const SLIPS = [
  /(?<![\p{L}\d.,])([\doOlI|SBZ]{1,5})\s?[.,]\s?([\doOlI|SBZ]{2})(?![\p{L}\d])(?![.,]\d)(?!\s*%)/gu,
  /(?<![\d.,])(\d{1,4}) (\d{2})(?=\s*(?:€|eur\b))/gi,
];
const AS_DIGIT: Record<string, string> = { o: "0", O: "0", l: "1", I: "1", "|": "1", S: "5", B: "8", Z: "2" };

/**
 * Every amount that may be printed, in more forms than moneyTokens reads. It is for looking for an amount that is
 * already known, so it may read too much: a date's "07.06." is 7.06 as well. The largest amount of the text counts as a
 * total wherever it stands.
 */
export function printedAmounts(text: string): PrintedAmount[] {
  const lines = text.split(/\r?\n/);
  const isPayment = fold(text)
    .split(/\r?\n/)
    .map((line) => PAYMENT_LINE.test(line));
  const howOn = (line: number): AmountHow => (isPayment[line] || isPayment[line - 1] ? "total" : "printed");
  const plain = moneyTokens(text).map((t) => ({ cents: Math.abs(t.cents), line: t.line }));
  const spaced: typeof plain = [];
  const slips: PrintedAmount[] = [];
  lines.forEach((lineText, line) => {
    if (!/\d/.test(lineText)) return;
    for (const m of lineText.matchAll(DECIMALS)) plain.push({ cents: joined(m[1]!, m[2]!), line });
    for (const form of OTHER_WHOLE)
      for (const m of lineText.matchAll(form)) plain.push({ cents: joined(m[1]!, "00"), line });
    for (const m of lineText.matchAll(SPACED_GROUPS)) spaced.push({ cents: joined(m[1]!, m[2]!), line });
    for (const form of SLIPS)
      for (const m of lineText.matchAll(form))
        if (/\d/.test(m[0])) slips.push({ cents: joined(asDigits(m[1]!), asDigits(m[2]!)), line, how: "slip" });
  });
  const largest = plain.reduce((max, { cents }) => Math.max(max, cents), 0);
  return [
    ...plain.map((a): PrintedAmount => ({ ...a, how: a.cents === largest ? "total" : howOn(a.line) })),
    ...spaced.map((a): PrintedAmount => ({ ...a, how: howOn(a.line) })),
    ...slips,
  ].filter((a) => a.cents > 0);
}

/** Cents from the digits before and after the decimal mark. */
function joined(whole: string, cents: string): number {
  return Number(whole.replace(/\D/g, "") + cents);
}

function asDigits(text: string): string {
  return text.replace(/\D/g, (c) => AS_DIGIT[c]!);
}

function centsOf(g: Record<string, string | undefined>, marked: boolean): number | null {
  if (g.german !== undefined) return euros(g.german, ".") * 100 + Number(g.germanCents);
  if (g.dash !== undefined) return euros(g.dash, ".") * 100;
  if (!marked) return null;
  if (g.dot !== undefined) return euros(g.dot, ",") * 100 + Number(g.dotCents);
  return euros(g.whole!, ".") * 100;
}

function euros(digits: string, groupMark: string): number {
  return Number(digits.split(groupMark).join(""));
}
