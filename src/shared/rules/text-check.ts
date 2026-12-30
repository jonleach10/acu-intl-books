// Rule text that holds a bank identifier (ADR 0002). A rule field that scrubBankIds would change is
// never written to the rule tabs: the reader flags it, the one-time import and the rule offer cut it, and the app
// refuses it.
//
// Cutting looks harder than the reader does. The reader's word stops every run that uses rules, so it says only what is
// surely one. A cut costs a glance: the rule is listed for support, or shown to the admin in the offer.

import { findIbanShapes, scrubBankIds } from "../bank-ids";

/** What is wrong with a rule's text, as a sentence, or null when it holds no bank identifier. */
export function ruleTextProblem(text: string): string | null {
  return scrubBankIds(text) === text ? null : "It holds a bank reference. Use the name part only.";
}

/** What may part the groups of a number written by hand or copied: a date's dots count too. */
const GAP = String.raw`[\s.,:/_\-]*`;
/** Eight digits or more, however they are grouped. */
const DIGITS_IN_GROUPS = new RegExp(String.raw`\d(?:${GAP}\d){7,}`);
/** Two letters, two digits and 11 to 30 more letters or digits, in any case and any grouping: an IBAN, a creditor ID. */
const IBAN_IN_GROUPS = new RegExp(String.raw`(?<![a-z0-9])[a-z]{2}${GAP}\d{2}(?:${GAP}[a-z0-9]){11,30}`, "gi");
/** An IBAN has at least this many digits. Fewer, and two letters and a number are only followed by words. */
const IBAN_DIGITS = 8;

/** Where the first thing starts that is a bank identifier, or may be one; null when nothing does. */
function firstBankId(text: string): number | null {
  const scrubbed = scrubBankIds(text);
  const starts = [
    ...(scrubbed === text ? [] : [scrubbed.indexOf("…")]),
    ...(DIGITS_IN_GROUPS.exec(text) === null ? [] : [text.search(DIGITS_IN_GROUPS)]),
    ...[...text.matchAll(IBAN_IN_GROUPS)]
      .filter((m) => m[0].replace(/\D/g, "").length >= IBAN_DIGITS)
      .map((m) => m.index),
    // Shapes with an O read for a 0, which no pattern above has a place for.
    ...(findIbanShapes(text) > 0 ? [Math.max(0, text.search(/(?<![a-z0-9])[a-z]{2}[\s.]*[0-9oil]{2}/i))] : []),
  ];
  return starts.length === 0 ? null : Math.min(...starts);
}

/** Whether the text holds a bank identifier, or anything that may be one: for what is written once and kept. */
export function mayHoldBankId(text: string): boolean {
  return firstBankId(text) !== null;
}

/** The text whole, or cut before the first thing that may be a bank identifier and trimmed; "" when nothing is left. */
export function cutBeforeBankId(text: string): { text: string; cut: boolean } {
  const start = firstBankId(text);
  if (start === null) return { text, cut: false };
  const kept = text.slice(0, start).trimEnd();
  // What is left before the first identifier holds none; a cut that still did would keep nothing.
  return { text: mayHoldBankId(kept) ? "" : kept, cut: true };
}
