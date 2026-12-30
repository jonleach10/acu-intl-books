// What the app stores on a receipt's Drive file, as public properties: what Drive's folders and the finance sheet can't tell
// about a scan. Pure. Every file keeps its values for good, and both Macs and later versions read them: a key is never
// renamed, and a form never gets another meaning.
//
// scan.v              1
// scan.is             scan, batch or combined
// scan.page           a page: <its number>|<the batch's file ID>|<the checksum the batch had>
// scan.split          a batch: <how many pages it became>|<the checksum it was split at>
// scan.pages          a receipt's first page: how many pages it has
// scan.partOf         every other page: <its place, from 2>|<the first page's file ID>
// scan.mergedInto     a page: the file ID of the combined file it is in
// scan.mergedFrom     a combined file: the file ID of its first page
// scan.email          <which document of the email, from 1>|<the Gmail message>
// scan.duplicateOf    the file ID of the receipt kept instead: a scan, or the file on its bank line
// scan.discarded      why it isn't for the sheet
// scan.onSheet        the bank line it copies
// scan.target         the bank line a person named for it
// scan.personalCard   the card's last four digits
// scan.programExpense yes: paid with a personal card, and a program expense all the same
// scan.difference     why its total and its bank line differ: tip, or other|<the reason>
// scan.notLines       the bank lines a person said it isn't on, seven letters for each, newest last: <letters>|<letters>
// scan.record         a file the program made itself: missing-receipt-form, cash-payment or order-record
// reading.v           1
// reading.is          <content>|<by>|receipt or invoice|<total>|<date>|<paid by>|<card or ->|<vendor>
//                     <content>|<by>|unreadable|app|<the app's own word for why>
//                     <content>|<by>|unreadable|said|<why>
// reading.tries       <how many runs Claude failed on it>|<content>
//
// - What means something only together is one value, so that undoing a change, or two Macs saving at once, can't leave a
//   mixture. A text comes last, so it may hold a bar.
// - A bank line is <date>|<amount>|<its place among equal lines>|<tab>, never a row number.
// - An amount is 1234.56, and a checksum or a Gmail ID is written in letters, a to p for 0 to f: the log masks a run of eight
//   digits, and undo can't put back what it masks. <content> is the first seven letters of the checksum the file had when it
//   was read: another one there now means another receipt.
// - Drive's API could remove a key, and the tools never do: a value taken back is the word `none`, as undo leaves it. So a
//   version that is `none` or missing is version 1.
// - A key and its value have 124 bytes together. A text that is longer is cut between two words. None holds a bank
//   identifier, and only a tab's name may hold more than four digits in a row.
// - A file with a `scan.` or `reading.` key, a form or a word that this version doesn't know is held back: a later version
//   changed it. Its version alone can't tell, since undo may put that back. So a later key that is harmless to miss gets
//   another prefix. `by` and `record` are open: a word this version doesn't know is kept as it is.

import { scrubBankIds } from "../../shared/bank-ids";
import { type HoldReason, holdMessage } from "../../shared/blackout";
import { formatDate, tryParseDate } from "../../shared/dates";
import { bankLineKey, fingerprintOf, type RowSubject } from "../../shared/items/key";
import { formatMoney } from "../../shared/money";
import type { FilingReason } from "../../shared/no-row/reason";
import { PlainError } from "../../shared/plain-error";
import { CLAUDE_TEXT } from "../../shared/reading/claude-status";
import { type ManifestEntry, type RawReading, readingOf } from "./manifest";
import type { ScanDecisions } from "./scans";
import type { BatchMark, PageMark, SplitMarks } from "./split";

type Properties = Readonly<Record<string, string>>;

/** What the file is. A batch's pages and a scanned receipt are both a scan. */
export type StoredIs = "scan" | "batch" | "combined";
/** A file the program made itself, in place of a vendor's receipt. */
export type RecordKind = "missing-receipt-form" | "cash-payment" | "order-record";
/**
 * `ai`: Claude. `before`: handed over from the command line's manifest. `line`: what the receipt reads as on the bank line
 * the admin filed it on, some of which may be the line's own. It holds only while the receipt is on a line.
 */
export type ReadingBy = "text" | "ocr" | "ai" | "admin" | "before" | "line";

/** A bank line is named by what it says: whoever has the sheet's rows finds its row. */
export interface StoredDecisions extends Pick<
  ScanDecisions,
  "partOf" | "pages" | "duplicateOf" | "discarded" | "personalCard"
> {
  onSheet?: RowSubject;
  target?: RowSubject;
  programExpense?: true;
  difference?: FilingReason;
  /** Each as `lineMark` has it. Only the newest `MOST_NOT_LINES` are stored. */
  notLines?: readonly string[];
  /** A `RecordKind`, or a later version's. */
  record?: string;
}

/** A reading as the manifest has it, without its note: that may hold an address, and nothing reads it. */
export interface StoredReading {
  read: NonNullable<ManifestEntry["read"]>;
  /** A `ReadingBy`, or a later version's. */
  by: string;
  /** `contentMark` of the file it was read from. */
  content: string;
}

export interface StoredScan {
  /** Null for a file the app hasn't marked. */
  is: StoredIs | null;
  /** Which page of which batch it is. */
  page: PageMark | null;
  split: BatchMark | null;
  mergedInto: string | null;
  mergedFrom: string | null;
  email: { gmailMessageId: string; part: number } | null;
  decisions: StoredDecisions;
  reading: StoredReading | null;
  /** How many runs Claude failed on the file, while its content had this mark. */
  tries: { runs: number; content: string } | null;
}

export const NOTHING_STORED: StoredScan = {
  is: null,
  page: null,
  split: null,
  mergedInto: null,
  mergedFrom: null,
  email: null,
  decisions: {},
  reading: null,
  tries: null,
};

const VERSION = "1";
const GONE = "none";
const MAX_BYTES = 124;
/** As many as fit in one value. */
const MOST_NOT_LINES = 14;

const SCAN_KEYS = [
  "scan.is",
  "scan.page",
  "scan.split",
  "scan.pages",
  "scan.partOf",
  "scan.mergedInto",
  "scan.mergedFrom",
  "scan.email",
  "scan.duplicateOf",
  "scan.discarded",
  "scan.onSheet",
  "scan.target",
  "scan.personalCard",
  "scan.programExpense",
  "scan.difference",
  "scan.notLines",
  "scan.record",
] as const;
const READING_KEYS = ["reading.is", "reading.tries"] as const;
type Key = (typeof SCAN_KEYS)[number] | (typeof READING_KEYS)[number];
const PARTS = [
  { version: "scan.v", keys: SCAN_KEYS },
  { version: "reading.v", keys: READING_KEYS },
] as const;
const KNOWN: ReadonlySet<string> = new Set(PARTS.flatMap(({ version, keys }) => [version, ...keys]));

/** The file was written by a later version of the app, whose values this one can't read or change without spoiling them. */
export const LATER_VERSION =
  "This receipt's details were saved by a newer version of the app. Click Quit, then open the app again from the Dock: It updates as it opens. If you still see this message, call support.";

/** The word for each of the app's own reasons why a scan can't be read: its sentence is too long to store, and may change. */
const OWN_REASONS: Readonly<Record<string, string>> = {
  "no-text": holdMessage("no-text" satisfies HoldReason),
  uncleaned: holdMessage("uncleaned" satisfies HoldReason),
  "claude-failed": CLAUDE_TEXT.couldntRead,
};

export interface StoredRead {
  stored: StoredScan;
  /**
   * A later version of the app wrote it, so nothing of it is read: the scan may be decided, or read. Hold it back, and say
   * `LATER_VERSION`.
   */
  later: boolean;
}

/** What the file's properties say. */
export function readStored(properties: Properties): StoredRead {
  const { stored, unusable } = readAll(properties);
  return unusable.length > 0 ? { stored: NOTHING_STORED, later: true } : { stored, later: false };
}

/** `unusable`: the keys this version doesn't know, and those whose value it can't use. */
function readAll(properties: Properties): { stored: StoredScan; unusable: string[] } {
  const unusable = Object.entries(properties).flatMap(([key, value]) => {
    if (value === GONE || !/^(scan|reading)\./.test(key)) return [];
    return !KNOWN.has(key) || (key.endsWith(".v") && value !== VERSION) ? [key] : [];
  });
  /** The value read by `as`; null for one that isn't there, was taken back or can't be used. */
  const get = <T>(key: Key, as: (text: string) => T | null): T | null => {
    const text = properties[key];
    if (text === undefined || text === GONE) return null;
    const value = as(text);
    if (value === null) unusable.push(key);
    return value;
  };
  const decisions = {
    partOf: get("scan.partOf", (t) =>
      fields<{ fileId: string; place: number }>(t, 2, ([place, id]) => ({ fileId: anId(id), place: whole(place, 2) })),
    ),
    pages: get("scan.pages", (t) => whole(t, 2)),
    duplicateOf: get("scan.duplicateOf", anId),
    discarded: get("scan.discarded", someText),
    onSheet: get("scan.onSheet", lineIn),
    target: get("scan.target", lineIn),
    personalCard: get("scan.personalCard", lastFour),
    programExpense: get("scan.programExpense", (t) => (t === "yes" ? true : null)),
    difference: get("scan.difference", differenceIn),
    notLines: get("scan.notLines", (t) => (/^[a-z]{7}(\|[a-z]{7})*$/.test(t) ? t.split("|") : null)),
    record: get("scan.record", aWord),
  };
  const stored: StoredScan = {
    is: get("scan.is", (t) => (t === "scan" || t === "batch" || t === "combined" ? t : null)),
    page: get("scan.page", (t) =>
      fields<PageMark>(t, 3, ([page, batchId, md5]) => ({
        batchId: anId(batchId),
        md5: unlettered(md5),
        page: whole(page, 1),
      })),
    ),
    split: get("scan.split", (t) =>
      fields<BatchMark>(t, 2, ([pages, md5]) => ({ md5: unlettered(md5), pages: whole(pages, 1) })),
    ),
    mergedInto: get("scan.mergedInto", anId),
    mergedFrom: get("scan.mergedFrom", anId),
    email: get("scan.email", (t) =>
      fields<{ gmailMessageId: string; part: number }>(t, 2, ([part, id]) => ({
        gmailMessageId: unlettered(id),
        part: whole(part, 1),
      })),
    ),
    decisions: Object.fromEntries(Object.entries(decisions).filter(([, value]) => value !== null)),
    reading: get("reading.is", readingIn),
    tries: get("reading.tries", (t) =>
      fields<{ runs: number; content: string }>(t, 2, ([runs, mark]) => ({
        runs: whole(runs, 1),
        content: aMark(mark),
      })),
    ),
  };
  return { stored, unusable };
}

/**
 * The properties to write so that the file says `stored`: only the ones that change, and `none` for a value that is over.
 * `held` is what the file held when `stored` was made from it: what another Mac has decided since would be wiped otherwise.
 * Throws for a file a later version wrote, and for a value that wouldn't read back.
 */
export function changesTo(stored: StoredScan, held: Properties): Record<string, string> {
  if (readStored(held).later) throw new PlainError(LATER_VERSION);
  const wanted = valuesOf(stored);
  const changes: Record<string, string> = {};
  for (const { version, keys } of PARTS) {
    for (const key of keys) {
      const next = wanted.get(key) ?? GONE;
      if (next === (held[key] ?? GONE)) continue;
      changes[key] = next;
      if (held[version] !== VERSION) changes[version] = VERSION;
    }
  }
  const { unusable } = readAll({ ...held, ...changes });
  if (unusable.length > 0) throw new Error(`What ${unusable.join(" and ")} would hold can't be read back`);
  return changes;
}

/** The reading as it comes back once it is stored: with no bank identifier, and a vendor too long for Drive cut. */
export function asStored(read: RawReading, by: ReadingBy): RawReading {
  const reading = { read, by, content: contentMark("0".repeat(32)) };
  return readStored(changesTo({ ...NOTHING_STORED, reading }, {})).stored.reading!.read as RawReading;
}

/** Whether the changes say more than that the file is a scan, which its next move says as well. */
export function sayMore(changes: Properties): boolean {
  return Object.keys(changes).some((key) => key !== "scan.v" && key !== "scan.is");
}

function valuesOf(stored: StoredScan): ReadonlyMap<Key, string> {
  const { is, page, split, mergedInto, mergedFrom, email, decisions, reading, tries } = stored;
  const values = new Map<Key, string>();
  const put = (key: Key, ...parts: readonly (string | number)[]): void => {
    const value = parts.join("|");
    if (bytes(key + value) > MAX_BYTES) throw new Error(`The value of ${key} is too long for Drive`);
    values.set(key, value);
  };
  /** With a person's text, or the document's, at the end. */
  const putText = (key: Key, before: readonly string[], text: string): void =>
    void values.set(key, withText(key, before.map((part) => `${part}|`).join(""), text));

  if (is !== null) put("scan.is", is);
  if (page !== null) put("scan.page", page.page, page.batchId, lettered(page.md5));
  if (split !== null) put("scan.split", split.pages, lettered(split.md5));
  if (mergedInto !== null) put("scan.mergedInto", mergedInto);
  if (mergedFrom !== null) put("scan.mergedFrom", mergedFrom);
  if (email !== null) put("scan.email", email.part, lettered(email.gmailMessageId));

  const { partOf, pages, duplicateOf, discarded, onSheet, target, personalCard, programExpense, record } = decisions;
  const { difference, notLines = [] } = decisions;
  if (partOf) put("scan.partOf", partOf.place, partOf.fileId);
  if (pages !== undefined) put("scan.pages", pages);
  if (duplicateOf !== undefined) put("scan.duplicateOf", duplicateOf);
  if (discarded !== undefined) putText("scan.discarded", [], discarded);
  if (onSheet) put("scan.onSheet", ...lineParts(onSheet));
  if (target) put("scan.target", ...lineParts(target));
  if (personalCard !== undefined) put("scan.personalCard", personalCard);
  if (programExpense) put("scan.programExpense", "yes");
  if (difference?.kind === "tip") put("scan.difference", "tip");
  if (difference?.kind === "other") putText("scan.difference", ["other"], difference.text);
  if (notLines.length > 0) put("scan.notLines", ...notLines.slice(-MOST_NOT_LINES));
  if (record !== undefined) put("scan.record", record);

  if (reading !== null) {
    const { read, by, content } = reading;
    if ("unreadable" in read) {
      const [own] = Object.entries(OWN_REASONS).find(([, sentence]) => sentence === read.unreadable) ?? [];
      if (own !== undefined) put("reading.is", content, by, "unreadable", "app", own);
      else putText("reading.is", [content, by, "unreadable", "said"], read.unreadable);
    } else {
      const { amountCents, date, kind, paidBy, card, vendor } = readingOf({ read } as ManifestEntry)!;
      const before = [content, by, kind, amountText(amountCents), formatDate(date), paidBy, card ?? "-"];
      putText("reading.is", before, vendor);
    }
  }
  if (tries !== null) put("reading.tries", tries.runs, tries.content);
  return values;
}

/** The tab as the sheet has it, a space at its end too: the line is found again by it. */
const lineParts = ({ date, cents, place, tab }: RowSubject) => [
  formatDate(date),
  amountText(cents),
  place,
  scrubBankIds(tab),
];

/** The marks a split leaves, in these keys. The two that read throw for a file a later version of the app wrote. */
export function splitMarks(otherFolders: SplitMarks["otherFolders"]): SplitMarks {
  const read = (properties: Properties): StoredScan => {
    const { stored, later } = readStored(properties);
    if (later) throw new PlainError(LATER_VERSION);
    return stored;
  };
  return {
    ofPage: (page: PageMark) => changesTo({ ...NOTHING_STORED, is: "scan", page }, {}),
    pageOf: (properties) => read(properties).page,
    ofBatch: (split: BatchMark) => changesTo({ ...NOTHING_STORED, is: "batch", split }, {}),
    splitAt: (properties) => read(properties).split?.md5 ?? null,
    otherFolders,
  };
}

/** What a scan keeps of a bank line it isn't on: a whole line for each would soon be more than Drive takes. */
export function lineMark(line: RowSubject): string {
  return fingerprintOf([bankLineKey(line)]);
}

/** What a reading keeps of the checksum its file had: when the file's own mark is another one, it isn't this file's reading. */
export function contentMark(md5: string): string {
  return lettered(md5).slice(0, 7);
}

function readingIn(text: string): StoredReading | null {
  const [mark, by = "", kind, ...rest] = text.split("|");
  const content = aMark(mark);
  if (content === null || aWord(by) === null) return null;
  if (kind === "unreadable") {
    const [from, ...words] = rest;
    const why = words.join("|");
    const unreadable = from === "app" ? OWN_REASONS[why] : from === "said" ? someText(why) : null;
    return unreadable == null ? null : { read: { unreadable }, by, content };
  }
  const [total = "", date = "", paidBy, card = "", ...names] = rest;
  const cents = centsIn(total);
  const vendor = someText(names.join("|"));
  if (kind !== "receipt" && kind !== "invoice") return null;
  if (paidBy !== "card" && paidBy !== "cash" && paidBy !== "transfer") return null;
  if (cents === null || cents === 0 || dateIn(date) === null || (card !== "-" && lastFour(card) === null)) return null;
  // As the manifest takes one: a vendor goes into a file's name.
  if (vendor === null || /[/_]/.test(vendor)) return null;
  const read = { vendor, amount: formatMoney(cents), date, kind, paidBy, ...(card === "-" ? {} : { card }) } as const;
  return { read, by, content };
}

function differenceIn(text: string): FilingReason | null {
  if (text === "tip") return { kind: "tip" };
  const why = text.startsWith("other|") ? someText(text.slice("other|".length)) : null;
  return why === null ? null : { kind: "other", text: why };
}

function lineIn(text: string): RowSubject | null {
  const [day = "", amount = "", at = "", ...names] = text.split("|");
  const [date, cents, place] = [dateIn(day), centsIn(amount), whole(at, 1)];
  const tab = names.join("|");
  if (date === null || cents === null || place === null || tab.trim() === "") return null;
  return { type: "row", tab: scrubBankIds(tab), date, cents, place };
}

/** The value's parts, each read by `as`; null when there aren't this many, or one can't be used. */
function fields<T extends object>(
  text: string,
  count: number,
  as: (parts: string[]) => { [K in keyof T]: T[K] | null },
): T | null {
  const parts = text.split("|");
  const value = parts.length === count ? as(parts) : null;
  return value === null || Object.values(value).includes(null) ? null : (value as T);
}

const amountText = (cents: number): string => {
  if (!Number.isSafeInteger(cents) || cents < 0) throw new Error("An amount is stored in whole cents");
  return `${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, "0")}`;
};
const centsIn = (text: string): number | null =>
  /^(0|[1-9]\d{0,11})\.\d{2}$/.test(text) ? Number(text.replace(".", "")) : null;
const dateIn = (text: string) => {
  const date = tryParseDate(text);
  return date !== null && formatDate(date) === text ? date : null;
};
const whole = (text: string | undefined, from: number): number | null => {
  const n = /^(0|[1-9]\d*)$/.test(text ?? "") ? Number(text) : NaN;
  return Number.isSafeInteger(n) && n >= from ? n : null;
};
const anId = (text: string | undefined): string | null => (/^[\w-]+$/.test(text ?? "") && text !== GONE ? text! : null);
const aMark = (text: string | undefined): string | null => (/^[a-p]{7}$/.test(text ?? "") ? text! : null);
const aWord = (text: string): string | null => (/^[a-z]+(-[a-z]+)*$/.test(text) && text !== GONE ? text : null);
const lastFour = (text: string): string | null => (/^\d{4}$/.test(text) ? text : null);
/** Any app can write a public property, so a text is scrubbed again as it's read. */
const someText = (text: string): string | null => (text.trim() === "" ? null : clean(text));

/** One for each of the digits 0 to f. Those aren't spelled out: the release check would take them for a long number. */
const LETTERS = "abcdefghijklmnop";
/** A checksum or a Gmail ID in letters. */
function lettered(hex: string): string {
  if (!/^[0-9a-f]+$/.test(hex)) throw new Error("A checksum or a Gmail ID is written in the digits 0 to f");
  return [...hex].map((c) => LETTERS[parseInt(c, 16)]).join("");
}
const unlettered = (text: string | undefined): string | null =>
  /^[a-p]+$/.test(text ?? "") ? [...text!].map((c) => LETTERS.indexOf(c).toString(16)).join("") : null;

/**
 * In one line, with no bank identifier and no run of more than four digits. The line first: a number broken over two lines is
 * one once they are joined. Until nothing changes, since what a scrub leaves may read as another number.
 */
function clean(text: string): string {
  const line = text.trim().replace(/\s+/g, " ");
  const next = scrubBankIds(line).replace(/\d{5,}/g, "…");
  return next === text ? next : clean(next);
}
const bytes = (text: string): number => new TextEncoder().encode(text).length;

const letters = new Intl.Segmenter("en", { granularity: "grapheme" });

/** What comes before the text, and the text cut to what Drive takes: a vendor is told by its whole words. */
function withText(key: Key, before: string, value: string): string {
  const text = clean(value);
  if (text === "") throw new Error(`${key} has no text`);
  if (before === "" && text === GONE) return "None";
  if (bytes(key + before + text) <= MAX_BYTES) return before + text;
  let cut = "";
  for (const { segment } of letters.segment(text)) {
    if (bytes(`${key}${before}${cut}${segment}…`) > MAX_BYTES) break;
    cut += segment;
  }
  // One word that fills it all is cut inside.
  if (text[cut.length] !== " " && cut.includes(" ")) cut = cut.slice(0, cut.lastIndexOf(" "));
  return `${before}${cut.trimEnd()}…`;
}
