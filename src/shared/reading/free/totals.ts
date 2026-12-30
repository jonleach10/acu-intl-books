// Free reading: the total a receipt shows, and whether the rest of the receipt bears it out. Pure: it returns numbers
// and a yes or a no, never a piece of the text.
//
// A total is easy to find and easy to get wrong: a subtotal, a tip, a deposit, a voucher, tax still to be added, a
// cancelled sale or a digit misread leaves a number that looks just like it. No list of warning words ends, so it goes
// the other way round: everything around the total must be something known. The amounts above it add up to it. Each
// amount below it is the total again, or the tax or net inside it. And no line that speaks of money, or that is three
// words or fewer, with a number or without, says a word that isn't known.

import { type MoneyToken, moneyTokens, type PrintedAmount } from "./amounts";
import { withoutDates } from "./dates";
import { fold, wordPattern } from "./words";

export interface TotalRead {
  /** Distinct totals in cents, positive. */
  totals: number[];
  /** There is one total, and something on the receipt isn't borne out by it. */
  unclear: boolean;
}

/** Words that name the total itself, as folded words on their own. */
const NAMES_TOTAL = [
  "summe",
  "gesamt",
  "gesamtbetrag",
  "gesamtsumme",
  "gesamtpreis",
  "endsumme",
  "endbetrag",
  "rechnungsbetrag",
  "rechnungsendbetrag",
  "rechnungssumme",
  "zahlbetrag",
  "zu zahlen",
  "total",
];
/** Words that may label a total, or one item's price. Alone they find a total and never make it certain. */
const MAY_NAME_TOTAL = ["betrag", "brutto", "preis"];
const TOTAL_WORDS = wordPattern([...NAMES_TOTAL, ...MAY_NAME_TOTAL]);
export const NAMED_TOTAL = wordPattern(NAMES_TOTAL);
const SUBTOTAL = /zwischen|sub[- ]?total/u;
/** A line with any of these is never a total line, even with a total word on it. */
const NOT_TOTAL = [
  wordPattern(["mwst", "ust", "tip"]),
  /netto|steuer|gegeben|rueckgeld|ruckgeld|wechselgeld|trinkgeld/u,
  SUBTOTAL,
];

/** A word that speaks of tax, a price or a payment. */
const MONEY_WORD =
  /zahl|geld|steuer|preis|pri[cx]|betra|amount|nett|brutt|summ|gesamt|total|waehrung|currenc|kart|card|visa|maestro|kontaktlos|^(?:mwst|ust|vat|tax|pay|paid|rabatt|rate)/u;
/** What a receipt says of money, or on a line of three words or fewer, when nothing is unusual. "a" to "e": tax codes. */
const KNOWN = new Set(
  [
    ...NAMES_TOTAL,
    ...MAY_NAME_TOTAL,
    "a b c d e eur euro in inkl incl enthaltene enthalten mwst ust steuer netto satz",
    "karte kartenzahlung kreditkarte girocard ec visa mastercard maestro debit kontaktlos zahlung bezahlt mit per",
    "artikel anzahl menge datum uhrzeit uhr kasse beleg bon kassenbon kundenbeleg quittung rechnung rechnungsdatum nr",
    "danke vielen dank fuer ihren einkauf auf wiedersehen",
  ].flatMap((words) => words.split(" ")),
);
/** The most words a line may have and still be a stamp, such as "Kauf wurde aufgehoben" or "Abbruch 10:05". */
const STAMP = 3;

const PERCENT = /\d+(?:[.,]\d+)?\s*%/gu;
/** "3 Artikel", "(3)": how many things were bought, which a total line may say. */
const COUNT = /\(\s*\d+\s*\)|(?<!\p{N})\d+\s*artikel(?!\p{L})/gu;
/** A total line, its amounts taken out, that still holds part of a number, a minus, or brackets that held an amount. */
const UNREAD = /\p{N}|[-\u2010-\u2015\u2212]|\s[.,]|\(\s*\)/u;
/** What is left of an amount that couldn't be read, "26, 50", or a dash that may have been its minus, or brackets. */
const BROKEN = /\d\s?[.,]\s?\d|(?<!\p{L})[-\u2010-\u2015\u2212](?!\p{L})|\(\s*\)/u;
const NAMES_TAX = wordPattern(["mwst", "ust", "steuer", "netto"]);
/** One page of several: the total of the rest is on another. */
const ONE_PAGE_OF = /(?:seite|page|blatt)\s*\d+\s*(?:von|of|\/)\s*(?!1(?!\d))\d/u;
const ONLY_PAGE = /(?:seite|page|blatt)\s*1\s*(?:von|of|\/)\s*1(?!\d)/u;
/** The VAT rates there are here. */
const VAT_RATES = [7, 19];

/** `rest` is the text folded, line by line, with its dates and its amounts taken out. */
export function readTotal(text: string, rest: string): TotalRead {
  const lines = fold(text).split(/\r?\n/);
  const bare = rest.split("\n");
  const left = bare.map((line) => line.replace(PERCENT, " "));
  const tokens = moneyTokens(text);
  const on = (i: number): MoneyToken[] => tokens.filter((t) => t.line === i);
  const isTotalLine = (i: number): boolean => !NOT_TOTAL.some((p) => p.test(lines[i]!));

  const totalLines = totalLinesIn(lines, TOTAL_WORDS, isTotalLine, (i) => on(i).length > 0);
  const found = totalLines.flatMap(({ at }) => (at === null ? [] : on(at)));
  if (found.length === 0) {
    // The one amount of the whole text may be the price of one thing among several, so it's never certain.
    const prices = distinct(tokens);
    return prices.length === 1 ? { totals: prices, unclear: true } : { totals: [], unclear: false };
  }
  const totals = distinct(found);
  if (totals.length !== 1) return { totals, unclear: false };

  const total = totals[0]!;
  const first = Math.min(...found.map((t) => t.line));
  const isNamed = totalLines.some(({ label, at }) => at !== null && NAMED_TOTAL.test(lines[label]!));
  // "Der Betrag wird abgebucht" is a sentence; "Endbetrag ____" is a total nobody could read.
  const isRead = totalLines.every(({ label, at }) =>
    at === null
      ? !NAMED_TOTAL.test(lines[label]!)
      : [label, at].every((i) => !UNREAD.test(left[i]!.replace(COUNT, " "))),
  );

  // What each line above the total comes to is its last amount. With nothing above, the total must be printed twice.
  const above = lines.flatMap((line, i) => (i < first && !SUBTOTAL.test(line) ? on(i).slice(-1) : []));
  const addsUp =
    above.length > 0
      ? sumOf(above) === total
      : new Set(tokens.filter((t) => t.cents === total).map((t) => t.line)).size > 1;

  const below = lines.map((_, i) => (i > first ? on(i).map((t) => t.cents) : []));
  const rows = below.filter(isTaxRow);
  const rowsAddUp = rows.reduce((sum, row) => sum + Math.max(...row), 0) === total;
  const inside = insideOf(total);
  // Any amount may come to the tax inside by chance, so it's taken for that only on a line that names tax.
  const isBorneOut = (row: number[], i: number): boolean =>
    (rowsAddUp && rows.includes(row)) ||
    row.every((c) => c === total || (NAMES_TAX.test(lines[i]!) && inside.includes(c)));

  const start = lines.findIndex((line, i) => on(i).length > 0 || withoutDates(line) !== line);
  /** The items' own lines aren't judged: they may be called anything, and what they cost has been added up. */
  const isKnown = (i: number): boolean => {
    if (i < start || (i < first && on(i).length > 0)) return true;
    const words = left[i]!.replace(ONLY_PAGE, " ").match(/\p{L}+|\+/gu) ?? [];
    const ofMoney = on(i).length > 0 || left[i] !== bare[i] || words.some((w) => MONEY_WORD.test(w));
    if (!ofMoney && words.length > STAMP) return true;
    return (
      words.every((w) => KNOWN.has(w)) &&
      !(ofMoney && BROKEN.test(left[i]!)) &&
      !(isNetAlone(lines[i]!) && on(i).length === 0)
    );
  };

  const isClear =
    isNamed &&
    isRead &&
    addsUp &&
    below.every(isBorneOut) &&
    lines.every((_, i) => isKnown(i)) &&
    !lines.some((line) => ONE_PAGE_OF.test(line));
  return { totals, unclear: !isClear };
}

/** Each line with one of the words, and the line its amounts are on: its own, or the next when it holds none. */
function totalLinesIn(
  lines: readonly string[],
  words: RegExp,
  mayBeTotal: (line: number) => boolean,
  hasAmount: (line: number) => boolean,
): { label: number; at: number | null }[] {
  return lines.flatMap((line, i) => {
    if (!words.test(line) || !mayBeTotal(i)) return [];
    if (hasAmount(i)) return [{ label: i, at: i }];
    let next = i + 1;
    while (next < lines.length && lines[next]!.trim() === "") next++;
    return [{ label: i, at: next < lines.length && mayBeTotal(next) && hasAmount(next) ? next : null }];
  });
}

/** A line about tax or a saving, in English as in German: "Total VAT 2.27", "Gesamt gespart 3,00". */
const NOT_OWN_TOTAL = /(?<!\p{L})(?:vat|tax|net)(?!\p{L})|gespart|erspar|saved|saving|rabatt|discount/u;

/** The distinct amounts on the lines that name the receipt's total, a slip of the reader's left out. */
export function namedTotals(text: string, amounts: readonly PrintedAmount[]): number[] {
  const lines = fold(text).split(/\r?\n/);
  const read = amounts.filter((a) => a.how !== "slip");
  const withAmount = new Set(read.map((a) => a.line));
  const mayBeTotal = (i: number): boolean => ![...NOT_TOTAL, NOT_OWN_TOTAL].some((p) => p.test(lines[i]!));
  const found = new Set(totalLinesIn(lines, NAMED_TOTAL, mayBeTotal, (i) => withAmount.has(i)).map(({ at }) => at));
  return [...new Set(read.filter((a) => found.has(a.line)).map((a) => a.cents))];
}

/** "Netto 20,59", and not a tax table's "Netto MwSt Brutto". */
function isNetAlone(line: string): boolean {
  return line.includes("netto") && !line.includes("brutto");
}

/** A row of a tax table: a net, its tax and their sum, in any order. */
function isTaxRow(cents: readonly number[]): boolean {
  return cents.length === 3 && cents.every((c) => c > 0) && sum(cents) === 2 * Math.max(...cents);
}

/**
 * The tax inside a total and the net, at each rate. On a total of a euro or so, a tax added on top rounds to the same
 * cent as the one inside, so it can't be told apart and isn't here.
 */
function insideOf(total: number): number[] {
  const onTop = VAT_RATES.map((rate) => Math.round((total * rate) / 100));
  return VAT_RATES.map((rate) => Math.round((total * rate) / (100 + rate)))
    .flatMap((tax) => [tax, total - tax])
    .filter((c) => !onTop.includes(c));
}

const sum = (cents: readonly number[]): number => cents.reduce((a, b) => a + b, 0);
const sumOf = (tokens: readonly MoneyToken[]): number => sum(tokens.map((t) => t.cents));

/** The distinct positive amounts, in reading order. */
function distinct(tokens: readonly MoneyToken[]): number[] {
  return [...new Set(tokens.map((t) => t.cents).filter((c) => c > 0))];
}
