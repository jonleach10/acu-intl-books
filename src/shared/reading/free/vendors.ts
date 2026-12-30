// Free reading: the vendor rules a receipt names, and whether the one it names is who it's from. Pure: it returns
// the rules' own names, never a piece of the text.
//
// A name found somewhere in the text isn't enough: a grill inside a market, a voucher of another shop and an
// address beside a café all name a vendor that wasn't paid. A receipt opens with who it's from, so the name must
// open it, alone on its line but for a legal form, and until the first date or amount only an address may follow.

import { moneyTokens } from "./amounts";
import { withoutDates } from "./dates";
import { fold } from "./words";

/** The two names of a vendor rule: the sheet's and the bank's. */
export interface VendorNames {
  vendor: string;
  match: string;
}

/** A name shorter than this, in letters and digits, is too short to be sure of and isn't searched. */
const MIN_NAME_LENGTH = 4;

/** Words of a legal form, which may follow a name. */
const AFTER_NAME = new Set(
  "gmbh mbh ag kg kgaa ohg ug gbr eg ek se ltd inc llc co und haftungsbeschraenkt e k v i".split(" "),
);

/** A line of only these words is the document's name or its number, above or below the vendor's. */
const DOCUMENT_WORDS = new Set(
  "beleg bon kassenbon kassenbeleg kundenbeleg quittung rechnung rechnungsnummer nr datum uhr kasse".split(" "),
);

/** Between the parts of a line: "Musterweg 1, 12345 Musterstadt". */
const BETWEEN = /[,;|(\u00b7\u2022]|\s[-\u2013\u2014]\s/u;
/** One part of an address or of how to reach the vendor, and nothing else: any other word may be another firm's. */
const ADDRESS = [
  // The street is one word: "Fiktiv Grill Musterweg 12" names a firm first.
  /^\s*[\p{L}-]*(?:str|strasse|weg|platz|gasse|allee|ring|ufer|damm|hof|chaussee|promenade)\.?\s*\d+\s?\p{L}?\s*$/u,
  /^\s*(?:d-)?\d{5}\s+[\p{L}-]+\s*$/u,
  /^\s*(?:tel|telefon|fon|fax|filiale|steuer[- .]*nr|st[- .]*nr|ust[- .]*id[- .]*(?:nr)?)(?:[^\p{L}]|de)*$/u,
  /^\s*www\S*\s*$/u,
];
/** The place, which only counts after another part: alone, a word may be a firm. */
const PLACE = /^\s*[\p{L}-]+\s*$/u;

/** The distinct vendors the text names, and whether the one named isn't clearly who it's from. */
export function readVendor(
  text: string,
  rules: readonly VendorNames[],
  amazonVendor: string,
): { vendors: string[]; unclear: boolean } {
  const haystacks = spellings(text);
  // The Amazon vendor's rule is never searched, since only a person names its rows.
  const amazon = spellings(amazonVendor)[0];
  const found = new Map<string, string[]>();
  for (const rule of rules) {
    if (spellings(rule.vendor)[0] === amazon) continue;
    const names = [rule.vendor, rule.match]
      .flatMap(spellings)
      .filter((n) => n.replace(/ /g, "").length >= MIN_NAME_LENGTH);
    if (names.some((n) => haystacks.some((h) => h.includes(n))))
      found.set(rule.vendor, [...(found.get(rule.vendor) ?? []), ...names]);
  }
  const vendors = [...found.keys()];
  return { vendors, unclear: vendors.length === 1 && !isFrom(text, found.get(vendors[0]!)!) };
}

/** True when the receipt opens with one of the names, and no line near it may be the name of who was really paid. */
function isFrom(text: string, names: readonly string[]): boolean {
  const lines = text.split(/\r?\n/).filter((l) => l.trim() !== "");
  const end = lines.findIndex((l) => moneyTokens(l).length > 0 || withoutDates(l) !== fold(l));
  const [head = "", ...below] = lines.slice(0, end < 0 ? undefined : end).filter((l) => !isDocumentWords(l));
  const [name = "", ...rest] = head.split(BETWEEN);
  return (
    isName(name, names) &&
    (rest.every((p) => p.trim() === "") || isAddress(rest)) &&
    below.every((l) => isAddress(l.split(BETWEEN)))
  );
}

/** True for a line with no words but the document's own, a line of numbers among them. */
function isDocumentWords(line: string): boolean {
  return (fold(line).match(/\p{L}+/gu) ?? []).every((w) => DOCUMENT_WORDS.has(w));
}

/** One of the names, maybe with a legal form after it, and nothing else. */
function isName(part: string, names: readonly string[]): boolean {
  return spellings(part).some((s) =>
    names.some(
      (n) =>
        s.startsWith(n) &&
        s
          .slice(n.length)
          .split(" ")
          .every((w) => w === "" || AFTER_NAME.has(w)),
    ),
  );
}

function isAddress(parts: readonly string[]): boolean {
  const said = parts.map(fold).filter((p) => p.trim() !== "");
  return said.every((p, i) => ADDRESS.some((a) => a.test(p)) || (i > 0 && PLACE.test(p)));
}

/**
 * The text in the two spellings of ä ö ü (ae oe ue, and a o u), lower case, diacritics dropped, each run of
 * other characters one space, padded with a space at each end: a name found in either meets the other.
 */
export function spellings(text: string): string[] {
  const plain = text.normalize("NFC").toLowerCase().replace(/ß/g, "ss").normalize("NFKD").replace(/\p{M}/gu, "");
  return [...new Set([fold(text), plain])].map((s) => ` ${s.replace(/[^\p{L}\p{N}]+/gu, " ").trim()} `);
}
