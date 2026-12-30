// The gate on a problem report's final text. It runs on the rendered text before the admin
// sees it and again before it is saved, and fails closed. It parses the text back line by line: every line above
// `In your words:` is a known key with a value of its shape. No line may hold a bank identifier, an email, a
// link, a Drive-ID-shaped run of characters or an amount (the admin's own words may name an amount), and no part
// that isn't the report's fixed wording may hold a deny-list value. `Where:` names only a run kind from the
// catalogue or Settings from `SETTINGS`, so its names are fixed wording. A deny-list value is matched in Unicode's
// compatibility form, with any run of spaces or line breaks between its words (deny.ts). buildReport drops a
// frame's function name that holds one; the gate still fails closed on one that reaches the text another way. A
// failure names the rule and the line, never the value. cleanWords readies the admin's words before the
// report is built.

import {
  findIbanShapes,
  findLowerCaseIbanShapes,
  findUnsureIbanShapes,
  scrubBankIds,
  scrubSpacedOnly,
} from "../bank-ids";
import { LOG_KINDS, LOG_WHERE } from "../log/format";
import { PROBLEM_WORDS } from "./codes";
import { compatible, denyPattern, holdsDenied } from "./deny";
import { CARD_GROUPS } from "./bank-mask";
import { SERVER_FILE_SOURCE } from "./frames";
import { RUN_ID_SOURCE, SETTING_NAMES, type ReportCatalogue } from "./report";
import { UPDATE_STEPS } from "./update-check";

export type GateRule = "grammar" | "iban-shape" | "bank-id" | "email" | "link" | "long-id" | "money" | "deny";

/** Where a failure is: in the report's own lines, or in the admin's words. */
export type GatePart = "generated" | "words";

export type GateResult = { ok: true } | { ok: false; rule: GateRule; part: GatePart; line: number };

/** A run ID, or a log Change (a run ID and its number): typed, so the digit rule doesn't apply to it. */
const RUN_TOKEN = new RegExp(`${RUN_ID_SOURCE}(?:-\\d+)?`, "g");
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/;
const LINK = /https?:\/\//i;
/** A Drive file or folder ID's shape, and a spreadsheet's. */
const LONG_ID = /[A-Za-z0-9_-]{25,}/;
const MONEY = /[€£$]\s?\d|\d\s?[€£$]|\d+[.,]\d{2}(?![\d.,])/;

const FIRST_LINE = "Problem report v1";
const INDENT = "  ";

const RUN_ID = RUN_ID_SOURCE;
const STEP = /^step \d+ of \d+$/;
const COUNT = /^([a-z][a-z -]{0,30}) \d+$/;
const FUNCTION = String.raw`[A-Za-z_$][\w$.<>]{0,80}`;
/** A frame's place. A file of the installed app's server always has its line and column. */
const FILE = String.raw`src/(?![\w/.-]*\.\.)[\w/.-]+\.(?:ts|tsx)(?::\d+:\d+)?|${SERVER_FILE_SOURCE}:\d+:\d+|node_modules/(?:@[A-Za-z0-9._-]+/)?[A-Za-z0-9._-]+|node:internal|\(elsewhere\)`;
const FRAME = new RegExp(`^${INDENT}(${FUNCTION}|\\(anonymous\\)) \\((?:${FILE})\\)$`);
const LOG_ROW = new RegExp(
  `^${INDENT}(?:\\d+ earlier rows? not shown|(?:\\d{2}:\\d{2}:\\d{2}|--:--:--) · ${RUN_ID}-\\d+ · (?:${LOG_KINDS.join("|")}) · (?:${LOG_WHERE.join("|")}))$`,
);

const TIME = String.raw`\d{2}\.\d{2}\.\d{4} \d{2}:\d{2} \([+-]\d{2}:\d{2}\)`;
const RELEASE = String.raw`\d+\.\d+\.\d+`;

const SENTENCES = new Set(Object.values(PROBLEM_WORDS).map((w) => w.stuck));

/** A key's check: the parts of its value that aren't fixed wording, for the deny list, or null when malformed. */
type Check = (value: string, catalogue: ReportCatalogue) => string[] | null;

const fixed =
  (pattern: RegExp): Check =>
  (value) =>
    pattern.test(value) ? [] : null;
const oneOf =
  (values: readonly string[]): Check =>
  (value) =>
    values.includes(value) ? [] : null;

const KEYS: Readonly<Record<string, Check>> = {
  Report: fixed(new RegExp(`^${RUN_ID}$`)),
  Made: fixed(new RegExp(`^${TIME}$`)),
  "Update check": fixed(
    new RegExp(
      `^(?:time unknown|${TIME}), (?:no update|updated from ${RELEASE} to ${RELEASE}|failed|` +
        `failed: (?:the answer names no release|no answer \\(curl \\d{1,3}\\)), failing since ${TIME}|` +
        `the update to ${RELEASE} didn't install: (?:${Object.values(UPDATE_STEPS)
          .map((words) => words.replaceAll(".", "\\."))
          .join("|")}))$`,
    ),
  ),
  Version: fixed(
    /^(?:\d+\.\d+\.\d+(?:[-.][0-9A-Za-z.]+)?|unknown) · Node: (?:v\d+\.\d+\.\d+|unknown) · macOS: (?:\d+(?:\.\d+){0,3}|unknown)$/,
  ),
  Sheet: oneOf(["test copy", "finance sheet"]),
  "What went wrong": (value) => (SENTENCES.has(value) ? [] : null),
  Where: where,
  Outcome: oneOf(["finished", "stopped", "failed", "lost-lock"]),
  "Done before it stopped": done,
  Error: (value) => {
    const m = /^([A-Z][A-Za-z0-9]{0,40})(?: · status \d{3})?(?: · code E[A-Z_]{2,20})?$/.exec(value);
    return m ? [m[1]!] : null;
  },
  "Amazon page": oneOf(["ok", "signin", "captcha", "foreign"]),
  Log: fixed(
    new RegExp(
      `^run ${RUN_ID}, (?:not readable now|Log \\d{4}, \\d+ rows? \\(\\d+ masked\\), run started: (?:yes|no), run finished: (?:yes|no))$`,
    ),
  ),
  "Error text": fixed(
    new RegExp(`^(?:beside this report, |on the admin's Mac, problem-reports/)${RUN_ID}-error\\.txt$`),
  ),
};

/** Keys whose lines follow them, indented. */
const BLOCKS = { "In the code": "frames", "Log rows": "log rows", "In your words": "words" } as const;
type Section = "head" | (typeof BLOCKS)[keyof typeof BLOCKS];

function isBlock(key: string): key is keyof typeof BLOCKS {
  return Object.hasOwn(BLOCKS, key);
}

const REQUIRED = ["Report", "Made", "Version", "Sheet", "What went wrong"];

/** A step alone, a run kind from the catalogue with or without its step, or Settings named in `SETTINGS`. */
function where(value: string, catalogue: ReportCatalogue): string[] | null {
  if (STEP.test(value) || value === "Settings") return [];
  const settings = /^Settings: (.+)$/.exec(value);
  if (settings) return settings[1]!.split(", ").every((name) => SETTING_NAMES.has(name)) ? [] : null;
  const run = /^(.+), step \d+ of \d+$/.exec(value)?.[1] ?? value;
  return catalogue.runs.includes(run) ? [] : null;
}

function done(value: string): string[] | null {
  if (value === "nothing") return [];
  const names = value.split(", ").map((item) => COUNT.exec(item)?.[1]);
  return names.every((n) => n !== undefined) ? (names as string[]) : null;
}

/** One line of the report, as the gate reads it. */
interface Line {
  n: number;
  text: string;
  section: Section;
  /** The key, for a key line; null for a line in a block. */
  key: string | null;
}

function lines(text: string): Line[] {
  const raw = text.endsWith("\n") ? text.slice(0, -1).split("\n") : text.split("\n");
  let section: Section = "head";
  return raw.map((line, i) => {
    if (section === "words" || (i > 0 && line.startsWith(INDENT))) return { n: i + 1, text: line, section, key: null };
    const colon = line.indexOf(":");
    const key = colon < 0 ? line : line.slice(0, colon);
    section = isBlock(key) && line === `${key}:` ? BLOCKS[key] : "head";
    return { n: i + 1, text: line, section, key: i === 0 ? FIRST_LINE : key };
  });
}

function partOf(line: Line): GatePart {
  return line.section === "words" && line.key === null ? "words" : "generated";
}

/** Keys whose dates and versions can look like an amount. Their whole line is held to its shape. */
const NUMBERED: ReadonlySet<string> = new Set(["Made", "Version", "Update check"]);

/** The content rules, on one line. A frame and the Error line hold code identifiers, which can run long. */
function contentRule(line: Line): GateRule | null {
  // A hidden mark could split a value so no rule sees it. cleanWords drops them from the words.
  if (/[\p{Cc}\p{Cf}]/u.test(line.text)) return "grammar";
  const text = compatible(line.text);
  const neutral = text.replace(RUN_TOKEN, "RUN");
  const code = (line.section === "frames" && line.key === null) || line.key === "Error";
  const words = partOf(line) === "words";
  if (findIbanShapes(text) > 0) return "iban-shape";
  if (scrubBankIds(neutral) !== neutral || CARD_GROUPS.test(neutral)) return "bank-id";
  if (EMAIL.test(text)) return "email";
  if (LINK.test(text)) return "link";
  if (!code && LONG_ID.test(neutral)) return "long-id";
  if (!code && !words && !NUMBERED.has(line.key ?? "") && MONEY.test(neutral)) return "money";
  return null;
}

/** The line's parts that aren't fixed wording, or null when the line breaks the grammar. */
function grammar(line: Line, seen: Set<string>, catalogue: ReportCatalogue): string[] | null {
  if (line.n === 1) return line.text === FIRST_LINE ? [] : null;
  if (line.key === null) {
    if (line.section === "words") return line.text === "" || line.text.startsWith(INDENT) ? [line.text] : null;
    if (line.section === "frames") {
      const m = FRAME.exec(line.text);
      return m ? (m[1] === "(anonymous)" ? [] : [m[1]!]) : null;
    }
    if (line.section === "log rows") return LOG_ROW.test(line.text) ? [] : null;
    return null;
  }
  if (seen.has(line.key)) return null;
  seen.add(line.key);
  if (isBlock(line.key)) return line.text === `${line.key}:` ? [] : null;
  const check = Object.hasOwn(KEYS, line.key) ? KEYS[line.key] : undefined;
  const prefix = `${line.key}: `;
  if (check === undefined || !line.text.startsWith(prefix)) return null;
  return check(line.text.slice(prefix.length), catalogue);
}

/**
 * Checks a rendered report. `deny` holds the values that must never be in one: every text Setting, the tool
 * spreadsheet's and the log's IDs, who is signed in, the Mac's and the user's names, the home folder and the
 * launch token. Values shorter than four characters are ignored. `catalogue` is what `Where:` may name, as
 * buildReport was given it.
 */
export function checkReport(text: string, deny: readonly string[], catalogue: ReportCatalogue): GateResult {
  const all = lines(text);
  const fail = (rule: GateRule, line: Line): GateResult => ({ ok: false, rule, part: partOf(line), line: line.n });

  for (const line of all) {
    const rule = contentRule(line);
    if (rule !== null) return fail(rule, line);
  }
  // An IBAN can wrap onto a second line; the loose rule finds it across the break.
  if (findIbanShapes(text) > 0) {
    const words = all.filter((l) => partOf(l) === "words");
    const inWords = findIbanShapes(words.map((l) => l.text).join("\n")) > 0;
    return fail("iban-shape", (inWords ? words[0] : all[0]) ?? all[0]!);
  }

  const seen = new Set<string>();
  const free: [Line, string[]][] = [];
  for (const line of all) {
    const parts = grammar(line, seen, catalogue);
    if (parts === null) return fail("grammar", line);
    free.push([line, parts]);
  }
  const missing = REQUIRED.find((key) => !seen.has(key));
  if (missing !== undefined) return fail("grammar", all[0]!);

  const denied = denyPattern(deny);
  for (const [line, parts] of free) {
    if (parts.some((p) => holdsDenied(p, denied))) return fail("deny", line);
  }
  // A value can be broken over two lines of the words.
  const words = all.filter((l) => partOf(l) === "words");
  if (words.length > 0 && holdsDenied(words.map((l) => l.text).join("\n"), denied)) return fail("deny", words[0]!);
  return { ok: true };
}

/** The most characters the admin's words keep. */
export const MAX_WORDS = 2000;

export type WordsRefusal = "bank-details" | "email" | "link" | "long-id";

/** What the preview says when the admin's words are refused. */
export const WORDS_REFUSED: Readonly<Record<WordsRefusal, string>> = {
  "bank-details": "Your words look like they hold bank details. Take them out and try again.",
  email: "Your words hold an email address. Take it out and try again.",
  link: "Your words hold a link. Take it out and try again.",
  "long-id": "Your words hold what looks like a file or sheet ID. Take it out and try again.",
};

/** Control characters (but the line break) and the marks that change a text's direction or hide in it. */
const UNSEEN = /(?!\n)[\p{Cc}\p{Cf}]/gu;

export type CleanWords = { ok: true; words: string; changed: boolean } | { ok: false; refused: WordsRefusal };

/**
 * The admin's words, ready for a report: in Unicode's compatibility form, every deny-list value replaced
 * with "…", bank identifiers scrubbed, then cut to at most 2000 characters. Refused while an IBAN shape, an
 * email, a link or an ID-shaped run remains anywhere in them, so the cut can't leave the head of one behind.
 * `changed` is true when the words lost anything but spacing, so the preview can say so.
 */
export function cleanWords(words: string, deny: readonly string[]): CleanWords {
  const normal = compatible(words)
    .replace(/\r\n?/g, "\n")
    .replace(/\t/g, " ")
    .replace(UNSEEN, "")
    .split("\n")
    .map((line) => line.trimEnd())
    .join("\n")
    .trim();
  const denied = denyPattern(deny);
  const kept = denied === null ? normal : normal.replace(denied, "…");
  // The IBAN scrub first: the card rule would take an IBAN's middle and leave its country and check digits.
  const scrubbed = scrubBankIds(kept).replace(new RegExp(CARD_GROUPS.source, "g"), "…");
  // The scrub knows IBANs in capitals only, and its digit rules can take part of a lower-case one and leave the
  // rest, so a lower-case IBAN is refused as it was typed.
  if (findIbanShapes(scrubbed) + findLowerCaseIbanShapes(normal) + findUnsureIbanShapes(kept) > 0) {
    return { ok: false, refused: "bank-details" };
  }
  // A card grouped with hyphens or dots can stand inside one of these, and its "…" would hide the rest.
  const looked = [scrubbed, scrubSpacedOnly(kept).replace(new RegExp(CARD_GROUPS.source, "g"), "…")];
  if (looked.some((t) => EMAIL.test(t))) return { ok: false, refused: "email" };
  if (looked.some((t) => LINK.test(t))) return { ok: false, refused: "link" };
  if (looked.some((t) => LONG_ID.test(t))) return { ok: false, refused: "long-id" };
  const text = scrubbed.slice(0, MAX_WORDS).trimEnd();
  return { ok: true, words: text, changed: text !== normal };
}
