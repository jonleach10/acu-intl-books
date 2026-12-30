// The shapes real data takes that need no list: a bank identifier, a long digit run, an email address, a Google
// ID; and two credentials', a Claude login and a GitHub token. Bank identifiers' own patterns live in
// src/shared/bank-ids.ts; this adds the rest and the house's exemptions.

import { findIbanShapes, scrubGoogleId } from "../../src/shared/bank-ids";

/** What stands in a printed text for a value it mustn't show. */
export const MASK = "…";

export const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/;
/** A spreadsheet's or a Drive file's ID: 44 characters of Google's ID alphabet, standing on their own. */
export const GOOGLE_ID = /(?<![A-Za-z0-9_-])[A-Za-z0-9_-]{44}(?![A-Za-z0-9_-])/;

/**
 * Where a credential may start: not inside a word, so `task-ant-…` is no login; but right after a string's escape
 * such as `\n` or `\t`, whose letter is no part of a word.
 */
const STARTS = String.raw`(?:(?<![A-Za-z0-9])|(?<=\\[A-Za-z]))`;
/**
 * A Claude login: `sk-ant-`, its kind (`oat01`, `api03`), then the secret, standing at a word's start.
 */
const CLAUDE_LOGIN = new RegExp(`${STARTS}sk-ant-[a-z0-9]+-[A-Za-z0-9_-]{8,}`);
/**
 * A GitHub token: a classic one's prefix and 36 letters and digits; or a fine-grained one's prefix, then two runs
 * of letters and digits parted by an underscore (22 and 59 long today), so a snake_case name is none.
 */
const GITHUB_TOKEN = new RegExp(`${STARTS}(?:gh[pousr]_[A-Za-z0-9]{36}|github_pat_[A-Za-z0-9]{20,}_[A-Za-z0-9]{40,})`);

export type CredentialKind = "claude-login" | "github-token";
export type ShapeKind = "bank-id" | "digits" | "email" | "google-id" | CredentialKind;

/**
 * The credentials' shapes the text holds, each once. They are no fixture's: unlike the other shapes, an allowed
 * file's lines are still checked for them.
 */
export function credentialsIn(text: string): CredentialKind[] {
  const found: CredentialKind[] = [];
  if (CLAUDE_LOGIN.test(text)) found.push("claude-login");
  if (GITHUB_TOKEN.test(text)) found.push("github-token");
  return found;
}

/**
 * A synthetic IBAN or creditor ID: DE00 and the rest in one piece, or a German IBAN's 18 digits in groups of four
 * with the last two. Fixtures use these by rule. Exact forms only, standing on their own, so it never runs on into
 * a real IBAN printed after it.
 */
const SYNTHETIC_IBAN = /(?<![A-Z0-9])DE00(?:[A-Z0-9]{11,30}|(?: \d{4}){4} \d{2})(?![A-Z0-9])/g;
/** A card number in groups of four, parted by spaces or hyphens. */
const CARD_GROUPS = /\d{4}(?:[- ]\d{4}){2,}/;
/** Hex that holds a letter, such as a commit SHA: its digits aren't a number. */
const HEX_ID = /(?<![A-Za-z0-9])(?=[0-9a-f]*[a-f])[0-9a-f]{7,64}(?![A-Za-z0-9])/gi;
const DIGITS = /\d{8,}/;
/** Domains reserved for examples and tests (RFC 2606): example.org, .com and .net, and the .example, .test and .invalid TLDs. */
export const EXAMPLE_DOMAIN = /@(?:[A-Za-z0-9-]+\.)*(?:example\.(?:org|com|net)|example|test|invalid)$/i;

/**
 * The shapes the text holds, each once, the credentials' among them. `digits` adds a run of eight or more digits,
 * after hex IDs are taken out: on for prose, off for code, where long numbers are common.
 */
export function shapesIn(text: string, opts: { digits: boolean }): ShapeKind[] {
  const found: ShapeKind[] = [];
  const real = text.replace(SYNTHETIC_IBAN, " ");
  if (findIbanShapes(real) > 0 || scrubGoogleId(real) !== real || CARD_GROUPS.test(real)) found.push("bank-id");
  if (opts.digits && DIGITS.test(real.replace(HEX_ID, " "))) found.push("digits");
  if (emails(text).some((e) => !EXAMPLE_DOMAIN.test(e))) found.push("email");
  if (googleIds(text).some(isMixed)) found.push("google-id");
  found.push(...credentialsIn(text));
  return found;
}

function googleIds(text: string): string[] {
  return text.match(new RegExp(GOOGLE_ID.source, "g")) ?? [];
}

/** Google's IDs are random: upper case, lower case and digits all appear. A long kebab-case name has no capitals. */
export function isMixed(id: string): boolean {
  return /[A-Z]/.test(id) && /[a-z]/.test(id) && /\d/.test(id);
}

function emails(text: string): string[] {
  return text.match(new RegExp(EMAIL.source, "g")) ?? [];
}
