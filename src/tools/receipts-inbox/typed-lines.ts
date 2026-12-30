// What a person types for a record's cover, as its lines, with no bank identifier left in (ADR 0002). Pure.
//
// The shared scrub leaves out an identifier that stands on one line. One that only reads as an identifier across a line
// break isn't cut up here: the text is refused, naming the lines, and the person takes it out. It is looked for in a
// copy with what can stand round a break gone (spaces, quote marks, punctuation), by the shared scrub: something runs
// over a break when the scrub reads the joined lines differently from the lines alone.
//
// Numbers people do type on lines of their own look the same, so what would stay on the cover decides: a number of one
// or two digits, or years, is let through, and a date, an amount with a currency sign or a code after it, or an Amazon
// order number parts the numbers round it. Lines that are all plain amounts with their cents are a column of amounts.
// Any other number of three digits or more is refused, once the joined lines read as an identifier.
//
// What still passes: an account or card number whose every run of digits is of one or two, or a year; the same after an
// IBAN's first part that was left out by itself; a card number parted by dots whose every line reads as an amount; a
// text pasted as raw mail source, where a line ends in "=20"; and what the shared scrub doesn't know on one line, such
// as a card in groups parted by different marks. A BIC over two lines passes too: it names a bank, not an account.

import {
  findIbanShapes,
  findLowerCaseIbanShapes,
  maskIban,
  scrubBankIds,
  scrubGoogleId,
  scrubLabelled,
  scrubSpacedOnly,
} from "../../shared/bank-ids";

export type TypedLines =
  | {
      ok: true;
      /** The lines with "…" for what was left out; no blank ones. */
      lines: string[];
      leftOut: boolean;
    }
  /** The first and last line, counted from 1 with blank ones, that together read as a bank identifier. */
  | { ok: false; from: number; to: number };

const BREAK = /\r\n|[\r\n\v\f\u0085\u2028\u2029]/;
/** Characters that show nothing, such as a zero-width space, but not a tab. */
const INVISIBLE = /\p{Default_Ignorable_Code_Point}|(?!\s)\p{Cc}/gu;

/**
 * The texts split at their line breaks and cleaned; an identifier can start in one text and end in the next. `asOneLine`
 * is for lines that will be shown as one, such as a vendor's name: there no number over a break is let through.
 */
export function cleanLines(texts: readonly string[], { asOneLine = false } = {}): TypedLines {
  const typed = texts
    .flatMap((text) => text.split(BREAK))
    .map((line) => line.replace(INVISIBLE, "").normalize("NFC").replace(/\s+/g, " ").trim());
  const across = overABreak(typed, asOneLine);
  if (across !== null) return { ok: false, ...across };
  const filled = typed.filter((line) => line !== "");
  const lines = filled.map(scrubLine);
  return { ok: true, lines, leftOut: lines.some((line, n) => line !== filled[n]) };
}

/** The scrub knows an IBAN in capitals and in groups of four. A line with one in small letters or odd groups goes whole. */
function scrubLine(line: string): string {
  const scrubbed = scrubBankIds(line);
  return findLowerCaseIbanShapes(line) + findIbanShapes(scrubbed) > 0 ? "…" : scrubbed;
}

/** Stands for a date, an amount or an order number: no letter, no digit and no punctuation. */
const APART = "\uE000";
const MONTH = "(?:Jan|Feb|Mar|Mär|Apr|May|Mai|Jun|Jul|Aug|Sep|Oct|Okt|Nov|Dec|Dez)";
/** What parts the numbers round it, each standing as its own word. */
const STANDS_APART = [
  // 03.12.2026, 3/12/26 and 2026-12-03, then 3 December 2026 and Dec 3, 2026.
  /(?<![\p{L}\d./-])(?:\d{1,2}([./-])\d{1,2}\1(?:(?:19|20)\d\d|\d\d)|(?:19|20)\d\d-\d\d-\d\d)(?![\p{L}\d]|[./-][\p{L}\d])/gu,
  new RegExp(String.raw`(?<!\p{L})${MONTH}\p{L}*\.? (?:\d{1,2}(?:st|nd|rd|th)?,? )?(?:19|20)\d\d(?!\d)`, "giu"),
  // An amount with its currency: €1,234.56 and 1.234,56 EUR.
  /\p{Sc} ?\d[\d.,']*/gu,
  /(?<![\p{L}\d.,'])\d{1,3}(?:[.,']\d{3})*(?:[.,]\d\d)? ?(?:\p{Sc}|(?:EUR|USD|GBP|CHF|PLN)(?![\p{L}\d]))/gu,
  // An Amazon order number.
  /(?<![\p{L}\d-])\d{3}-\d{7}-\d{7}(?![\p{L}\d-])/gu,
];

/** Numbers that people type on lines of their own. */
const QUANTITY = /^\d{1,2}$/;
const QUANTITY_OR_YEARS = /^(?:\d{1,2}|(?:(?:19|20)\d\d)+)$/;

/**
 * A line that is only an amount with its cents and no currency: 8.40, 1234,56 or 1,234.56. Joined, a column of them
 * reads as a card number in groups parted by dots. At most five digits in a row, so no two lines of them join into a
 * run of eight, which an account number can be.
 */
const PLAIN_AMOUNT = /^(?:\d{1,5}|\d{1,3}(?:[.,']\d{3})+)[.,]\d\d$/;

/** All that isn't a letter, a digit, a currency sign or a mark of ours, at either end of a line. */
const ENDS = /^[^\p{L}\p{N}\p{Sc}\uE000…]+|[^\p{L}\p{N}\p{Sc}\uE000…]+$/gu;

/** One way to look at the joined lines. */
interface View {
  /** A line as this view joins it to the next, with nothing between them. */
  seen: (line: string) => string;
  /** What the scrub makes of the joined text. */
  read: (text: string) => string;
  /** What stands before a break, and after one, with nothing to part it from the break. */
  before: RegExp;
  after: RegExp;
  /** Whether lines of years are let through. */
  years: boolean;
}

/** With no space at all, every IBAN, creditor ID, card and account number is a run that the scrub knows. */
const UNSPACED: View = {
  seen: (line) => line.replace(/\s/g, ""),
  read: (text) => readUnspaced(text, scrubBankIds),
  // An IBAN in small letters has them in its bank code, which a break can cut, and one by one in some accounts. The
  // scrub can take the middle of the part after a break and leave its end.
  before: /(?:[A-Z0-9]|(?<=\d)[a-z](?=\d|$))*$/,
  after: /^[a-z]{0,4}\d{0,2}[a-z]{0,4}(?:[A-Z0-9…]|[a-z](?=\d))*/,
  years: true,
};

/**
 * The part after a break can read as a card in groups by itself, parted by hyphens or dots. The joined lines then read
 * no differently, and the first group would stay. Without those groupings the digits beside the break run on.
 */
const UNSPACED_UNGROUPED: View = { ...UNSPACED, read: (text) => readUnspaced(text, scrubSpacedOnly) };
/** A hyphen or a dot between two groups: without one, the view above reads as the first does. */
const GROUP_MARK = /[\p{L}\p{N}] ?[-.\u2010-\u2013\u2212] ?[\p{L}\p{N}]/u;

/**
 * A label needs the spaces round it, so this view is for what a label names: no bare number, and no year. A hyphen
 * between digits stands without its spaces, or the groups after the first would be passed over.
 */
const BY_LABEL: View = {
  seen: (line) => line.replace(/(?<=\d) ([-\u2010-\u2013\u2212]) (?=\d)/g, "$1").replace(/(?<=\d) (?=\d)/g, ""),
  read: scrubGoogleId,
  before: /\S*$/,
  // What was left out can leave its last group: "… 929".
  after: /^\S*(?:(?<=…) \d+)?/,
  years: false,
};

const VIEWS: readonly View[] = [
  UNSPACED,
  UNSPACED_UNGROUPED,
  BY_LABEL,
  // The number after the break can read as a card by itself once its spaces are gone, and would stay with them.
  { ...BY_LABEL, read: scrubLabelled },
];

/** By the strict shared rule, which `maskIban` goes by for small letters: ten digits in a row after its first letters. */
function holdsAnIban(small: string): boolean {
  return maskIban(small) !== small;
}

/**
 * Words in capitals run together soon look like an IBAN to the scrub ("FOR 12 PEOPLE AT"), so the text is read in
 * capitals only when it holds one by the strict rule.
 */
function readUnspaced(text: string, scrub: (text: string) => string): string {
  return scrub(holdsAnIban(text.toLowerCase()) ? text.toUpperCase() : text.toLowerCase()).toLowerCase();
}

/** More than the longest identifier holds, so lines that far apart aren't read together. */
const LONGEST = 40;

/** The first lines that together read as a bank identifier and would leave part of it on the cover, or null. */
function overABreak(typed: readonly string[], asOneLine: boolean): { from: number; to: number } | null {
  const lines = typed
    .map((line, n) => {
      const text = STANDS_APART.reduce((t, one) => t.replace(one, APART), line.replaceAll("…", "."));
      return { n: n + 1, typed: text.replace(ENDS, ""), kept: scrubLine(text).replace(ENDS, "") };
    })
    .filter((line) => line.typed !== "");

  for (const start of lines.keys()) {
    const near = lines.slice(start, start + LONGEST + 2);
    const amounts = near.map((line) => PLAIN_AMOUNT.test(line.typed));
    // A column of amounts is let through only when all of it is amounts, so an amount never hides part of a card. It is
    // read once more with its amounts parted, since a column that reads as a card hides the label or number before it.
    const inColumn = amounts.map((amount, n) => amount && amounts[n - 1] === true);
    const grouped = near.some((line) => GROUP_MARK.test(line.typed));
    const readings = VIEWS.filter((view) => grouped || view !== UNSPACED_UNGROUPED).flatMap((view) =>
      (inColumn.includes(true) ? [false, true] : [false]).map((parted) => ({ view, parted })),
    );
    for (const { view, parted } of readings) {
      const seen = near.map((line, n) => (parted && inColumn[n] ? APART : "") + view.seen(line.typed));
      const end = endOfOne(seen, view);
      if (end === 0) continue;
      if (!asOneLine && amounts.slice(0, end + 1).every(Boolean)) continue;
      const kept = lines.slice(start, start + end + 1).map((line) => view.seen(line.kept));
      const pieces = kept.map((line, n) => {
        if (n === 0) return view.before.exec(line)![0];
        return n === end ? view.after.exec(line)![0] : line;
      });
      // Beside a part that was left out, four digits are its end, not a year, and two can be the next line's quantity.
      // Its last groups are one number there: 1-87.
      const partOut = kept.some((line) => line.includes("…"));
      const numbers = pieces.flatMap(
        (piece) => (partOut ? piece.replace(/(?<=\d)[-\u2010-\u2013\u2212](?=\d)/g, "") : piece).match(/\d+/g) ?? [],
      );
      const ordinary = view.years && !partOut ? QUANTITY_OR_YEARS : QUANTITY;
      const noneIs = asOneLine || (!partOut && startsAnIban(lines[start]!.typed, seen.slice(1, end + 1)));
      if (numbers.some((number) => noneIs || !ordinary.test(number))) {
        return { from: lines[start]!.n, to: lines[start + end]!.n };
      }
    }
  }
  return null;
}

/** Whether an IBAN's country starts a word in the line, "DE00" or its first letters at the end, and the rest follows. */
function startsAnIban(line: string, next: readonly string[]): boolean {
  const word = /(?<![\p{L}\d])[A-Za-z]{1,2}(?:\d.*)?$/u.exec(line)?.[0];
  return word !== undefined && holdsAnIban([word, ...next].join("").replace(/\s/g, "").toLowerCase());
}

/** The last line of something that starts in the first line and runs over its break; 0 when nothing does. */
function endOfOne(seen: readonly string[], { read, after }: View): number {
  const runsOver = (a: string, b: string): boolean => read(a + b) !== read(a) + read(b);
  const [first = "", ...next] = seen;
  let end = 0;
  let between = "";
  for (const [n, line] of next.entries()) {
    if (between.length > LONGEST) break;
    // The scrub lets an IBAN run on into the next words; without a digit there, they aren't its end.
    if (/\d/.test(after.exec(line)![0]) && runsOver(first + between, line)) end = n + 1;
    between += line;
  }
  return end > 0 && runsOver(first, next.slice(0, end).join("")) ? end : 0;
}
