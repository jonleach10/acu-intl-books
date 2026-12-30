// An invoice item's name as a proposal stores it: with no bank identifier and no card in it, cut to a length. Pure.
//
// Other digits stay, since most in a name are the product's: a length, a size, a model. So this isn't the problem report's
// mask (problem-report/bank-mask.ts), which errs the other way: it takes a model such as QZ123C45FB6K7, a size such as
// 1000 × 2000 × 3000 and the brand after "BIC", and it leaves a card's last four digits.

import { scrubBankIds } from "../../shared/bank-ids";

const DASHES = String.raw`\-\u2010-\u2015`;
/** What parts the groups of a number as printed. Not "×" or a comma, which part a product's sizes. */
const GAP = String.raw`[\s./_${DASHES}]{1,3}`;

/** A card whole: four groups of four, which three digits can follow, or groups of four, six and four or five. */
const CARD = new RegExp(String.raw`\d{4}(?:(?:${GAP}\d{4}){3}(?:${GAP}\d{1,3}(?!\d))?|${GAP}\d{6}${GAP}\d{4,5})`, "g");

/** An IBAN in groups of four, in any case, and a German one in any groups. In one piece, the shared scrub knows it. */
const IBAN = new RegExp(
  String.raw`(?<![a-z0-9])[a-z]{2}\d{2}(?:${GAP}[a-z0-9]{4}){2,7}(?:${GAP}[a-z0-9]{1,4})?(?![a-z0-9])` +
    String.raw`|de\d{2}(?:[\s./_${DASHES}]{0,3}\d){18}`,
  "gi",
);

/** A card's last digits, after what stands for the others. Each keeps its first group. */
const CARD_ENDS = [
  // After a row of marks, such as "•••• 9010" and "XXXX-XXXX-XXXX-9010".
  new RegExp(String.raw`((?:[•·∙●*#]{2,}|x{4,})[\s${DASHES}]*)\d{2,}`, "gi"),
  // After a mark that a name can have too, such as "*9010" and "...9010": four digits and nothing more. Not after a
  // number, which makes it a range or a size: "100...2400 W", "12 V * 2000 mAh".
  /(?<!\d\s?\p{L}{0,3}\s?)((?:\*|(?<!\.)\.{2,}|…|(?<!\p{L})x{2,3})(?:(?=\d{4}(?![\p{L}\d]))|\s(?=\d{4}(?!\s?[\p{L}\d]))))\d{4}/giu,
  // After the words for them.
  /((?<!\p{L})(?:end(?:ing|s) (?:in|with)|ende(?:t|nd) (?:auf|mit)|mit (?:der )?Endung|Endziffern?|letzten? (?:4|vier) (?:Ziffern|Stellen)|last (?:4|four)(?: digits)?)[^\p{L}\d]{0,6})\d{2,}/giu,
];

/** The most characters of a name that are read. A name has a few hundred; one of many thousands takes too long to clean. */
const LONGEST = 500;
/** What goes from the end of a longer one, so no part of a number cut in two stays there. */
const AT_THE_CUT = 60;

/** The name with neither in it, at most `length` characters, the last a "…" when it was cut. */
export function itemName(name: string, length: number): string {
  const whole = name.trim();
  const read = cleanName(whole.slice(0, LONGEST));
  const clean = whole.length <= LONGEST ? read : cleanName(`${read.slice(0, -AT_THE_CUT).trimEnd()}…`);
  return clean.length <= length ? clean : cleanName(`${clean.slice(0, length - 1).trimEnd()}…`);
}

/**
 * Cleaned until nothing more is found: a value taken out can bring a label next to another number, and the item store
 * scrubs a name again as it is read. Each round takes digits or letters out, so it ends.
 */
function cleanName(name: string): string {
  // Every IBAN has fifteen characters or more, and eight digits or more after its first two. A cartridge for three
  // models ("QT24 2100/2200") has fewer of the one, and four short words after a "QT60" fewer of the other.
  const isLongEnough = (found: string): boolean =>
    found.replace(/[^a-z0-9]/gi, "").length >= 15 && found.replace(/\D/g, "").length >= 10;
  const noIban = name.replace(IBAN, (found) => (isLongEnough(found) ? "…" : found));
  const whole = scrubBankIds(noIban.replace(CARD, "…"));
  const clean = CARD_ENDS.reduce((text, end) => text.replace(end, "$1…"), whole);
  return clean === name ? name : cleanName(clean);
}
