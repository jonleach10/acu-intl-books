// The blackout before reading: a pure check on a scan's own text that decides whether
// the scan may go to Claude as it is, as cleaned text only, or not at all. No I/O. It never returns a
// matched value, so no caller can log or store a bank identifier by mistake.

import {
  findGluedLabels,
  findIbanShapes,
  findLowerCaseIbanShapes,
  findNumberShapes,
  findUnsureIbanShapes,
  LABEL_GAP,
  scrubBankIds,
} from "./bank-ids";

/** "number" is what `findNumberShapes` counts, on a scan with no IBAN shape: a card, or an account after its label. */
export type TriggerKind = "iban" | "number" | "keyword" | "invoice";

export interface Trigger {
  kind: TriggerKind;
}

/** Why a scan is held before reading: it has no usable text, or its text still shows an IBAN once cleaned. */
export type HoldReason = "no-text" | "uncleaned";

/**
 * What goes to Claude: the scan itself, its cleaned text only, or nothing (held for a person, with the
 * reason).
 */
export type Route = { route: "scan" } | { route: "text"; text: string } | { route: "hold"; reason: HoldReason };

/**
 * Words that label bank details, matched case-blind and tolerant of OCR slips: 1 or l for the I of IBAN,
 * and the creditor label's umlaut dropped or written out (Glaubiger, Glaeubiger). A short label must stand
 * as its own word.
 */
const BANK_KEYWORDS = [
  /(?<!\p{L})[I1l]BAN/iu,
  /(?<!\p{L})BIC(?!\p{L})/iu,
  /(?<!\p{L})SWIFT(?!\p{L})/iu,
  /(?<!\p{L})BLZ(?!\p{L})/iu,
  /Bankverbindung/iu,
  new RegExp(String.raw`Konto${LABEL_GAP}(?:Nr|Nummer)`, "iu"),
  new RegExp(String.raw`(?<!\p{L})Kto\.?${LABEL_GAP}Nr`, "iu"),
  new RegExp(String.raw`(?<!\p{L})Account${LABEL_GAP}(?:No|Nr|Number)(?!\p{L})`, "iu"),
  new RegExp(String.raw`(?<!\p{L})Sort${LABEL_GAP}Code(?!\p{L})`, "iu"),
  /Bankleitzahl/iu,
  /Gl(?:\u00E4|a|ae)ubiger[- ]?Id/iu,
  /Mandatsreferenz/iu,
];

function hasBankKeyword(text: string): boolean {
  return BANK_KEYWORDS.some((keyword) => keyword.test(text));
}

/**
 * Words only an invoice prints. "Rechnung" alone isn't one: restaurant bills are
 * headed with it, and they stay on the scan route, which keeps the layout.
 */
const INVOICE_WORDS = [/Rechnungsnummer/iu, /Invoice\s+number/iu, /Zahlungsziel/iu, /zahlbar\s+bis/iu];

/** Usable text holds at least this many letters and digits in all... */
const MIN_LETTERS_AND_DIGITS = 40;
/** ...across at least this many words of 3 or more letters. */
const MIN_WORDS = 5;

/**
 * True when the pages hold enough text to check: a blank or unreadable scan, or one with only stray marks
 * from OCR, can't be checked for bank details.
 */
export function isUsableText(pages: string[]): boolean {
  const text = pages.join("\n");
  const lettersAndDigits = text.match(/[\p{L}\p{N}]/gu)?.length ?? 0;
  const words = text.match(/\p{L}{3,}/gu)?.length ?? 0;
  return lettersAndDigits >= MIN_LETTERS_AND_DIGITS && words >= MIN_WORDS;
}

/** Every trigger that fires on the text, at most one of each kind. */
export function bankDetailTriggers(text: string): Trigger[] {
  const triggers: Trigger[] = [];
  if (findIbanShapes(text) > 0) triggers.push({ kind: "iban" });
  else if (findNumberShapes(text) > 0) triggers.push({ kind: "number" });
  if (hasBankKeyword(text)) triggers.push({ kind: "keyword" });
  if (INVOICE_WORDS.some((word) => word.test(text))) triggers.push({ kind: "invoice" });
  return triggers;
}

/**
 * The text with its bank details taken out, for Claude to read in place of the scan, or held.
 *
 * 1. `scrubBankIds` replaces every identifier it knows. Then each line holding a bank keyword is blanked,
 *    with one line that has text below it for each such line: the value often stands one line below its
 *    label, or was misread, and a two-column footer reads as all its labels, then all its values.
 * 2. The second check: an IBAN shape the scrub missed holds the scan, checked before any line is blanked,
 *    since blanking can take part of a split IBAN and leave the rest. That includes every IBAN not in
 *    capitals, since the scrub knows only capitals, and a German one parted by dots or misread, whose digits the
 *    scrub may take as a card's and leave its ends. So does a bank label glued to a number: text read that badly
 *    can hide more, and the scrub can take the label's first letters for the IBAN's. A keyword can't survive the
 *    first pass, but would hold it too. An invoice word may stay, since it's what put the scan on this route.
 */
export function cleanForReading(text: string): { text: string } | { held: HoldReason } {
  if (findLowerCaseIbanShapes(text) + findUnsureIbanShapes(text) + findGluedLabels(text) > 0) {
    return { held: "uncleaned" };
  }
  const scrubbed = scrubBankIds(text);
  if (findIbanShapes(scrubbed) > 0) return { held: "uncleaned" };
  let valuesBelow = 0;
  const lines = scrubbed.split(/\r?\n/).map((line) => {
    if (hasBankKeyword(line)) {
      valuesBelow++;
      return "";
    }
    if (valuesBelow > 0 && line.trim() !== "") {
      valuesBelow--;
      return "";
    }
    return line;
  });
  const cleaned = lines.join("\n");
  if (bankDetailTriggers(cleaned).some((t) => t.kind !== "invoice")) return { held: "uncleaned" };
  return { text: cleaned };
}

/**
 * The route for one scan, from its text, one string per page (`null` when no text could be got): held
 * with no usable text, the scan itself when no trigger fires, and otherwise its cleaned text or held.
 */
export function routeScan(pages: string[] | null): Route {
  if (pages === null || !isUsableText(pages)) return { route: "hold", reason: "no-text" };
  const text = pages.join("\n\n");
  if (bankDetailTriggers(text).length === 0) return { route: "scan" };
  const cleaned = cleanForReading(text);
  return "held" in cleaned ? { route: "hold", reason: cleaned.held } : { route: "text", text: cleaned.text };
}

const HOLD_MESSAGES: Record<HoldReason, string> = {
  "no-text": "Held before reading: No text could be found on it, so it couldn't be checked for bank details.",
  uncleaned: "Held before reading: It shows bank details that couldn't be removed.",
};

/**
 * What the admin sees for a held scan, as an unreadable scan's message: why it's held, then what to do.
 * Plain ASCII, and it never quotes the scan. The plan's words, with a capital after the colon, as the voice
 * rules ask.
 */
export function holdMessage(reason: HoldReason): string {
  return `${HOLD_MESSAGES[reason]} Type its vendor, total and date.`;
}
