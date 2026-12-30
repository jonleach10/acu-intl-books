// An error's own words with every bank identifier masked, for the error's file on the admin's Mac. An error quotes
// addresses, JSON and web pages, so an identifier can be written in ways the shared scrub (bank-ids.ts) doesn't know. The
// text is read with its escapes undone and its hidden marks dropped, and what looks like an identifier there is masked in
// the text as it was written: the words, paths and line numbers around it stay. It errs on the safe side, so a Google ID
// or a checksum goes too.

import { scrubBankIds } from "../bank-ids";

/** Three or more groups of four digits parted by hyphens or spaces (bank-ids.ts takes hyphens from four groups on). */
export const CARD_GROUPS = /\d{4}(?:[- ]\d{4}){2,}/;

/** A text to look in, and for each of its characters where it starts and ends in the text as it was written. */
interface Reading {
  text: string;
  from: number[];
  to: number[];
}

/** Each match of an escape replaced with what it stands for. */
function undone(read: Reading, escape: RegExp, plain: (match: RegExpMatchArray) => string): Reading {
  const parts: string[] = [];
  const from: number[] = [];
  const to: number[] = [];
  let next = 0;
  const keepUntil = (end: number): void => {
    parts.push(read.text.slice(next, end));
    for (; next < end; next++) {
      from.push(read.from[next]!);
      to.push(read.to[next]!);
    }
  };
  for (const match of read.text.matchAll(escape)) {
    keepUntil(match.index!);
    const end = next + match[0].length;
    const stands = plain(match);
    parts.push(stands);
    for (let i = 0; i < stands.length; i++) {
      from.push(read.from[next]!);
      to.push(read.to[end - 1]!);
    }
    next = end;
  }
  if (next === 0) return read;
  keepUntil(read.text.length);
  return { text: parts.join(""), from, to };
}

const character = (code: number): string => (code > 0x10ffff ? " " : String.fromCodePoint(code));

/** The escapes of an address, of JSON and JavaScript (however many backslashes JSON inside JSON gives), and of HTML. */
const ESCAPES: readonly [RegExp, (match: RegExpMatchArray) => string][] = [
  [/(?:%[0-9a-f]{2})+/gi, ([run]) => Buffer.from(run.replaceAll("%", ""), "hex").toString("utf8")],
  [
    /(?<!\\)\\+(?:u\{([0-9a-f]{1,6})\}|u([0-9a-f]{4})|x([0-9a-f]{2})|[bfnrtv0])/gi,
    ([, braced, four, two]) => {
      const hex = braced ?? four ?? two;
      return hex === undefined ? " " : character(parseInt(hex, 16));
    },
  ],
  [
    /&(?:#x([0-9a-f]{1,6})|#([0-9]{1,7})|([a-z]{2,8}));/gi,
    ([, hex, decimal, name]) => {
      if (name !== undefined) return name.toLowerCase() === "amp" ? "&" : " ";
      return character(hex === undefined ? Number(decimal) : parseInt(hex, 16));
    },
  ],
];
/** How often the escapes are undone: an address in an address, or JSON in one, is escaped more than once. */
const ROUNDS = 3;
/** Marks that show nothing or join the letter before them. */
const HIDDEN = /(?!\s)[\p{Default_Ignorable_Code_Point}\p{Cf}\p{Cc}\p{M}]+/gu;

function reading(text: string): Reading {
  const from = Array.from({ length: text.length }, (_, i) => i);
  let read: Reading = { text, from, to: from.map((i) => i + 1) };
  for (let round = 0; round < ROUNDS; round++) {
    const before = read;
    for (const [escape, plain] of ESCAPES) read = undone(read, escape, plain);
    if (read === before) break;
  }
  read = undone(read, HIDDEN, () => "");
  // A fullwidth digit is a digit.
  return undone(read, /[^\0-\x7f]/gu, ([char]) => char.normalize("NFKC"));
}

/** A stretch of the text read: its first character, and the one after its last. */
type Stretch = [start: number, end: number];

/** White space between two groups, a line break and an indent too, but not the start of a stack's next frame. */
const SPACE = String.raw`\s{1,20}(?!at\s)`;
/** What else may part two groups: up to three marks, such as a hyphen, a plus sign or a JSON list's quotes and comma. */
const MARKS = String.raw`\s{0,2}[^\sA-Za-z0-9]{1,3}\s{0,2}`;
/** The groups after an IBAN's first are parted as the first two are, or by white space. */
const AGAIN = String.raw`(?:\1\s{0,3}|${SPACE})`;
/** A group with a digit, and a short one of letters before it: a bank's code. */
const GROUP = String.raw`(?:[a-z]{1,4}${AGAIN})?[a-z]*\d[a-z0-9]*`;

const digitsIn = (text: string): number => text.replace(/\D/g, "").length;

/** Each shape, and what a match must have to count, where its shape alone could be a path, a date or an address. */
const SHAPES: readonly [RegExp, (match: string) => boolean][] = [
  // An IBAN or a creditor ID, whole or in groups: two letters, two digits, then eight characters or more, with at least
  // five digits.
  [
    new RegExp(String.raw`[a-z]{2}\d{2}[a-z0-9]*(?:(${SPACE}|${MARKS})${GROUP}(?:${AGAIN}${GROUP})*)?`, "gi"),
    (match) => {
      const rest = match.slice(4).replace(/[^a-z0-9]/gi, "");
      return rest.length >= 8 && digitsIn(rest) >= 5;
    },
  ],
  // A long run of letters and digits.
  [/[a-z0-9]{12,}/gi, (match) => digitsIn(match) >= 5],
  // An account number, whole or in groups parted by white space.
  // Runs of digits start at their first digit: tried again from each one inside, a long run takes minutes.
  [/\d{8,}/g, () => true],
  [/(?<!\d)\d+(?:\s{1,3}\d+)+/g, (match) => digitsIn(match) >= 8],
  // A card number in groups of four, however they are parted, or in uneven ones.
  [
    new RegExp(String.raw`\d{4}(?:(?:${SPACE}|${MARKS})\d{4}){2,}(?:(?:${SPACE}|${MARKS})\d{1,3}(?!\d))?`, "g"),
    () => true,
  ],
  [
    new RegExp(String.raw`(?<!\d)\d+(${MARKS})\d+(?:\1\d+)+`, "g"),
    (match) => digitsIn(match) >= 12 && /\d{4}/.test(match),
  ],
];

/**
 * An Amazon order number, which stays: three groups of 3, 7 and 7, the first D and two digits for a digital order. Not
 * inside a longer number, nor after an IBAN's first four characters.
 */
const ORDER = /(?<![a-z0-9]|\d-|[a-z]{2}\d{2}[^a-z0-9]{1,3})(?:\d{3}|d\d{2})-\d{7}-\d{7}(?![a-z0-9]|-\d{3})/gi;

/** What may stand between a label and its value: a colon, quotes, a line's end. */
const GAP = String.raw`(?![A-Za-z])[^A-Za-z0-9\n]{0,6}(?:\n\s{0,3})?`;
/** A label in any case, then the value it names, which is the match's group and its end. */
const LABELLED: readonly RegExp[] = [
  String.raw`(?:konto(?:nummer|[\s_-]?nr)?|(?<![a-z])(?:kto(?:[.\s_-]{0,2}nr)?|blz)|bankleitzahl|account[\s_-]?(?:number|no|nr|id))${GAP}(\d+(?:[\s.\-/_+]{1,3}\d+)*)`,
  // "Mandat" or "mandate" alone counts before a colon or an equals sign, or a word with a digit: it is a word in a
  // sentence too. MndtId is a bank file's name for it, and a tag's end is no label.
  String.raw`(?:mandat[es]?[\s_.-]{0,2}(?:referenz|reference|ref|id|nr|no|nummer|number)(?:[\s_.-]{0,2}(?:nummer|number|nr|no))?|(?<![a-z])mandate?(?=["'\s]{0,3}[:=]|[^A-Za-z0-9\n]{1,6}[\w\-/.+]{0,40}\d)|(?<![a-z])mref|(?<!\/)mndtid)${GAP}([a-z0-9][\w\-/.+]*(?:[^\S\n]{1,2}[a-z]{0,6}\d[\w\-/]*)*)`,
  String.raw`(?<![a-z/])(?:bic(?:fi)?|swift)(?:[\s_-]?code)?${GAP}([a-z]{6}[a-z0-9]{2}(?:[a-z0-9]{3})?)(?![a-z0-9])`,
].map((source) => new RegExp(source, "gi"));

function found(read: string): Stretch[] {
  const stretches: Stretch[] = [];
  // Marks in an order number's place: too many to part two groups, so nothing is read across it.
  const text = read.replace(ORDER, (order) => "#".repeat(order.length));
  for (const [pattern, counts] of SHAPES) {
    const shape = new RegExp(pattern);
    for (let match = shape.exec(text); match !== null; match = shape.exec(text)) {
      const [whole] = match;
      if (counts(whole)) stretches.push([match.index, match.index + whole.length]);
      // One can start right after a word that only looks like a start. A long miss isn't read again: that takes too long.
      else if (whole.length < 100) shape.lastIndex = match.index + /^[a-z0-9]+/i.exec(whole)![0].length;
    }
  }
  for (const label of LABELLED)
    for (const { 0: match, 1: value, index } of text.matchAll(label)) {
      const end = index + match.length;
      stretches.push([end - value!.length, end]);
    }
  return stretches.sort((a, b) => a[0] - b[0]);
}

/** The text with everything that looks like a bank identifier replaced with "…", and the rest as it was written. */
export function maskBankDetails(text: string): string {
  const read = reading(text);
  let out = "";
  let at = 0;
  let masked = false;
  for (const [start, end] of found(read.text)) {
    const first = read.from[start]!;
    if (first > at || !masked) out += `${text.slice(at, first)}…`;
    at = Math.max(at, read.to[end - 1]!);
    masked = true;
  }
  return scrubBankIds(out + text.slice(at));
}
