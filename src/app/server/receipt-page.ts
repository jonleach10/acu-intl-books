// One receipt's page in words, from what a look at the program's receipts found (receipt-look.ts), and the search for a bank
// line. Pure: it reads nothing. No text holds a row number, a bank identifier, or how many points a line got.

import { scrubBankIds } from "../../shared/bank-ids";
import { type CalendarDate, compareDates } from "../../shared/dates";
import { oldestYearOf } from "../../shared/finance-sheets/list";
import type { Held } from "../../shared/items/holds";
import { bankLineKey, formatKey, keyTextOf, parseKey } from "../../shared/items/key";
import { type ItemLine, newestByKey, stateOf, type YearMonth } from "../../shared/items/line";
import { namedIn, type NamedLines } from "../../shared/items/named-lines";
import { isOlder } from "../../shared/items/older";
import type { Program } from "../../shared/program";
import {
  formatDateFor,
  formatIncomingIn,
  formatMoneyFor,
  formatMoneyIn,
  tryParseMoneyIn,
} from "../../shared/program-format";
import {
  type Doubt,
  type DoubtSource,
  doubtOf,
  type FreshParse,
  listed,
  type RowSeen,
} from "../../shared/reading/correct/doubt";
import { formFromParse, formFromReading } from "../../shared/reading/correct/form";
import { LINE_ANSWERS } from "../../shared/reading/free/find-line";
import { judgeFreeReading } from "../../shared/reading/free/judge";
import { parseFreeReading } from "../../shared/reading/free/parse";
import { fold } from "../../shared/reading/free/words";
import type { RuleBook } from "../../shared/rules/read";
import { parseMonthTab } from "../../shared/tabs";
import {
  COPY_REASON,
  LATER_VERSION,
  type MonthTwice,
  NOT_FETCHED,
  type OtherFile,
  type PossibleLine,
  readingOf,
  type ReceiptFacts,
  type SheetLine,
  STILL_READING,
} from "../../tools/receipts-inbox/receipt-look";
import type {
  FilingOffer,
  FoundBankLines,
  LineMatch,
  LineOffer,
  PossibleReceiptLine,
  ReceiptField,
  ReceiptFields,
  ReceiptLine,
  ScanDetail,
  WaitingReceipt,
  WaitingReceipts,
} from "../api";
import type { Item } from "./items";
import { monthAndYear, monthKey } from "./month-words";

const UNSURE = 3;
/**
 * The kinds of item that are about one receipt that isn't placed: with no row, unsure, couldn't read, waiting to be read, and
 * personal card.
 */
const RECEIPT_KINDS: readonly number[] = [2, UNSURE, 4, 5, 6];

export const RECEIPT_SAYS = {
  partMissing: "Not every page of this receipt can be found, so nothing can be done with it yet.",
  onCash: "It's on the Cash tab.",
  lineGone: "It's filed, and its bank line can't be found.",
  personalCard: "It was paid with a personal card, so it's set aside.",
  aCopy: "It's a copy of another receipt, so it's set aside.",
  sameFile: "It's the same file as another receipt, so it isn't on your list.",
  allTaken: "It may be a copy: Each of the bank lines that fit has its receipt already.",
  taken: "It has a receipt already.",
  noLine: "No bank line fits.",
} as const;

const RECORDS: Readonly<Record<string, string>> = {
  "missing-receipt-form": "This is a Missing Receipt Form, made because there was no receipt.",
  "cash-payment": "This is a record of a cash payment, made because there was no receipt.",
  "order-record": "This is a record of an order, made because there was no receipt.",
};
const OTHERS: Readonly<Record<Exclude<OtherFile["is"], "record">, string>> = {
  combined: "These are all the scans of one payment in one PDF.",
  "amazon-invoice": "This is an Amazon invoice.",
  "later-version": LATER_VERSION,
  other: "This PDF didn't come in with the receipts.",
};

const TYPED = "Typed by you";
const OWN_TEXT = "Read from its own text";
const PICTURE = "Read from the picture on this Mac";
const READ_BY: Readonly<Record<string, string>> = {
  admin: TYPED,
  line: "Read when you filed it",
  text: OWN_TEXT,
  ocr: PICTURE,
  ai: "Read by Claude",
  before: "Read before the app",
};

const NO_FIELDS: ReceiptFields = { vendor: "", total: "", date: "", paidBy: "", card: "", kind: "" };

export interface ReceiptPageInput {
  facts: ReceiptFacts;
  /** How many pages it has to show; null when they couldn't be fetched. */
  pages: number | null;
  /** Every bank line, for those that the receipt's item names. */
  lines: readonly SheetLine[];
  /** The year of the finance sheet a line is in. */
  sheetYear: (line: SheetLine) => number;
  rules: RuleBook["table"];
  /** The Needs attention tab's lines. */
  items: readonly ItemLine[];
  /** What filing it on each of its possible lines would do, in their order, or why it can't be filed there. */
  offers: readonly LineOffer[];
  /** What is left of filing it on the line it is on; "still-reading" while the Mac's reading of it has to say. */
  finish: FilingOffer | null | "still-reading";
  /** What it can be set aside with. */
  aside: ScanDetail["aside"];
  program: Program;
  today: CalendarDate;
}

export function receiptPage(input: ReceiptPageInput): ScanDetail {
  const { facts, sheetYear, program } = input;
  const { known, on } = facts;
  const lineOf = (line: SheetLine): ReceiptLine => receiptLine(line, sheetYear(line), program);
  const parsed = freshParse(input);
  const doubt = doubtAbout(input, parsed);
  const finish = input.finish === "still-reading" ? null : input.finish;
  const isStillRead =
    input.finish === "still-reading" || (known?.text.ok === false && known.text.why === "still-reading");
  return {
    id: facts.files[0],
    pages: input.pages ?? 0,
    files: facts.files,
    state: stateOfReceipt(facts),
    where: scrubBankIds(facts.folder),
    what: whatItIs(facts),
    fields: facts.other !== null && facts.other.is !== "combined" ? null : fieldsOf(facts, parsed, program),
    readBy: readBy(facts),
    reason: doubt.reason,
    ...(isStillRead ? { stillReading: true as const } : {}),
    check: doubt.field === null ? null : { field: doubt.field, hint: doubt.hint },
    ...(known?.answer === "cash" ? { paidInCash: true as const } : {}),
    on: on && lineOf(on),
    ...(facts.isOnCash ? { onCash: true as const } : {}),
    ...(facts.isHalfOnCash ? { halfOnCash: true as const } : {}),
    finish,
    aside: input.aside,
    bank: known && { says: bankSays(known, lineOf), lines: possibleLines(known, lineOf, input) },
  };
}

// --- What it is ---

function stateOfReceipt({ isOpen, on, isOnCash, entry }: ReceiptFacts): ScanDetail["state"] {
  if (isOpen) return "open";
  if (on !== null || isOnCash || entry?.status === "filed") return "filed";
  return entry === null ? "other" : "set-aside";
}

function whatItIs(facts: ReceiptFacts): string | null {
  const { other, entry, isOnCash, isOpen, on } = facts;
  if (other?.is === "record") return RECORDS[other.kind] ?? "This is a record, made because there was no receipt.";
  if (other !== null) return OTHERS[other.is];
  if (isOnCash) return RECEIPT_SAYS.onCash;
  if (isOpen || on !== null || entry === null) return null;
  if (facts.isSameFile) return RECEIPT_SAYS.sameFile;
  if (entry.personalCard !== undefined) return RECEIPT_SAYS.personalCard;
  const isCopy = entry.duplicateOf !== undefined || entry.onSheet !== undefined || entry.discarded === COPY_REASON;
  if (isCopy) return RECEIPT_SAYS.aCopy;
  if (entry.discarded !== undefined) return `It's set aside: ${scrubBankIds(entry.discarded).replace(/\.?$/, ".")}`;
  return RECEIPT_SAYS.lineGone;
}

// --- What it reads ---

/** The values its own text shows, for an open receipt whose reading isn't stored. */
function freshParse({ facts, rules, program, today }: ReceiptPageInput): FreshParse | null {
  const text = facts.known?.text;
  if (!text?.ok || text.from === "stored") return null;
  const { personalCards, vendorName: amazonVendor } = program;
  const oldestYear = oldestYearOf(program.financeSheets);
  const parse = parseFreeReading(text.pages, { rules, personalCards, today, oldestYear, amazonVendor });
  // The bank's word on it is `known`'s, for all receipts together. Without lines, this names only what the receipt itself
  // leaves open.
  const judged = judgeFreeReading(parse, { rows: [], closedRows: [], pending: [], purchased: () => null, rules });
  return { parse, why: judged.sure ? null : judged.why };
}

function fieldsOf({ stored }: ReceiptFacts, parsed: FreshParse | null, program: Program): ReceiptFields {
  const reading = stored && readingOf({ read: stored.read });
  if (reading !== null) return formFromReading(reading, program);
  return parsed === null ? NO_FIELDS : formFromParse(parsed.parse, program);
}

function readBy({ stored, known, other }: ReceiptFacts): string | null {
  if (other !== null && other.is !== "combined") return null;
  if (stored !== null) return "unreadable" in stored.read ? null : (READ_BY[stored.by] ?? null);
  if (!known?.text.ok) return null;
  return known.text.from === "mac" ? PICTURE : OWN_TEXT;
}

// --- Why it needs a look ---

const NO_DOUBT: Doubt = { reason: null, field: null, hint: null };

function doubtAbout(input: ReceiptPageInput, parsed: FreshParse | null): Doubt {
  const { facts, program } = input;
  if (facts.isPartMissing && facts.isOpen) return { ...NO_DOUBT, reason: RECEIPT_SAYS.partMissing };
  // Whatever its reading leaves open, it can't be looked at.
  if (input.pages === null) return { ...NO_DOUBT, reason: NOT_FETCHED };
  if (input.finish === "still-reading") return { ...NO_DOUBT, reason: STILL_READING };
  if (facts.known === null) return NO_DOUBT;
  const source = sourceOf(facts.known, input);
  const doubt = doubtOf(source, parsed, program);
  const [best] = facts.known.lines;
  const isSettled =
    source.kind === null && facts.known.answer === "suggested" && settledBy(best!, parsed).includes(doubt.field);
  return isSettled ? NO_DOUBT : doubt;
}

function sourceOf(
  { text, answer, lines: [best] }: NonNullable<ReceiptFacts["known"]>,
  input: ReceiptPageInput,
): DoubtSource {
  if (!text.ok) return { kind: 4, message: scrubBankIds(text.message) };
  if (answer === "cash" || answer === "copy") return { kind: 2, cash: answer === "cash", copy: answer === "copy" };
  if (answer === "personal-card") return { kind: 6 };
  if (answer === "suggested" && best!.paidCents !== null) {
    const { amountCents } = readingOf({ read: best!.reading })!;
    if (best!.paidCents > amountCents) return { kind: UNSURE, reason: "tip?", row: seenRow(best!.line) };
  }
  return itemSource(input) ?? { kind: null };
}

/** What only the receipt's own item can say, from what somebody did or named before. */
function itemSource({ facts, items, lines }: ReceiptPageInput): DoubtSource | null {
  const key = formatKey({ kind: UNSURE, subject: { type: "file", fileId: facts.files[0] }, fingerprint: null });
  const item = newestByKey(items).get(key);
  if (item === undefined || stateOf(item) !== "open" || item.holds.state !== "read") return null;
  const { why } = item.holds.data as NamedLines;
  if (why !== "undone" && why !== "vendor-disagrees" && why !== "target-invalid") return null;
  const [named] = namedIn(item.holds)!.lines;
  const line = named && lines.find((l) => bankLineKey(l.subject) === bankLineKey(named));
  return { kind: UNSURE, reason: why, row: line ? seenRow(line) : null };
}

const seenRow = ({ vendor, amountCents, booked: date }: SheetLine): RowSeen => ({
  vendor: scrubBankIds(vendor),
  amountCents,
  date,
});

/**
 * The fields a suggested line leaves no doubt about, since the bank's own value is on the receipt: a vendor who isn't on the
 * list, or which of two totals was paid. That it looks like a refund stays.
 */
function settledBy({ look }: PossibleLine, parsed: FreshParse | null): (ReceiptField | null)[] {
  if (parsed?.why === "refund") return [];
  return [
    ...(look.vendor === "none" ? [] : (["vendor"] as const)),
    ...(look.date === "bought" || look.date === "near-booking" ? (["date"] as const) : []),
    ...(look.amount === "total" || look.amount === "printed" ? (["total"] as const) : []),
  ];
}

// --- Its bank line ---

function bankSays(
  { answer, lines }: NonNullable<ReceiptFacts["known"]>,
  lineOf: (line: SheetLine) => ReceiptLine,
): string | null {
  const [best] = lines;
  switch (answer) {
    case "suggested":
      return `This looks like ${lineOf(best!.line).name}.`;
    case "copy":
      return `It may be a copy of the receipt on ${lineOf(best!.line).name}.`;
    case "as-good":
      return lines.every((l) => l.points < best!.points || l.line.filled)
        ? RECEIPT_SAYS.allTaken
        : LINE_ANSWERS[answer];
    case "wanted-twice":
    case "not-yet":
      return LINE_ANSWERS[answer];
    // Why it needs a look says it already.
    case "cash":
    case "personal-card":
    case null:
      return null;
  }
}

function possibleLines(
  { answer, lines }: NonNullable<ReceiptFacts["known"]>,
  lineOf: (line: SheetLine) => ReceiptLine,
  { offers, program }: ReceiptPageInput,
): PossibleReceiptLine[] {
  return lines.map(({ line, look, reading, paidCents }, i) => {
    const { offer = null, why = null } = offers[i] ?? {};
    return {
      ...lineOf(line),
      on: matchesOf(look),
      foundBy: foundBy(look),
      receiptSays: paidCents === null ? null : formatMoneyFor(program, readingOf({ read: reading })!.amountCents),
      suggested: i === 0 && answer === "suggested",
      file: offer,
      ...(why === null ? {} : { whyNot: why }),
    };
  });
}

/** What of the bank line is on the receipt. */
function matchesOf({ amount, date, vendor, minute, reference }: PossibleLine["look"]): LineMatch[] {
  const isThere: Record<LineMatch, boolean> = {
    amount: amount === "total" || amount === "printed",
    date: date === "bought" || date === "near-booking",
    time: minute && date === "bought",
    vendor: vendor !== "none",
    reference,
  };
  return (Object.keys(isThere) as LineMatch[]).filter((match) => isThere[match]);
}

function foundBy(look: PossibleLine["look"]): string {
  const on = matchesOf(look).map((match) => (match === "reference" ? "the reference number" : `the ${match}`));
  const all = listed(on);
  return [
    ...(on.length === 0
      ? []
      : [`${all[0]!.toUpperCase()}${all.slice(1)} ${on.length === 1 ? "is" : "are"} on the receipt.`]),
    ...(look.amount === "slip" ? ["The amount is almost the same."] : []),
    ...(look.date === "day-off" ? ["The date is one day off."] : []),
    ...(look.date === "weeks" ? ["The date is some days or weeks off."] : []),
  ].join(" ");
}

export function receiptLine(line: SheetLine, year: number, program: Program): ReceiptLine {
  const { subject, amountCents, moneyIn, filled } = line;
  const vendor = scrubBankIds(line.vendor);
  const date = formatDateFor(program, line.booked);
  const amount =
    moneyIn === true ? formatIncomingIn(program.moneyFormat, amountCents) : formatMoneyFor(program, amountCents);
  return {
    year,
    key: bankLineKey(subject),
    name: [vendor, date, amount].join(", "),
    vendor,
    date,
    amount,
    month: monthAndYear(parseMonthTab(subject.tab)!),
    taken: filled ? RECEIPT_SAYS.taken : null,
    takenBy: line.receipt,
  };
}

// --- The search for another ---

const MOST_SHOWN = 30;

/**
 * The lines that have every word typed, in the vendor, the month, the date or the amount: those with no receipt first, and
 * of those the newest. With nothing typed, that is every line.
 */
export function searchLines(
  lines: readonly SheetLine[],
  typed: string,
  sheetYear: (line: SheetLine) => number,
  program: Program,
): FoundBankLines {
  const words = fold(typed)
    .split(/\s+/)
    .filter((w) => /[\p{L}\p{N}]/u.test(w));
  const found = lines
    .filter((line) => {
      const has = wordIn(line, program);
      return words.every(has);
    })
    .sort((a, b) => Number(a.filled) - Number(b.filled) || compareDates(b.booked, a.booked));
  return {
    lines: found.slice(0, MOST_SHOWN).map((line) => receiptLine(line, sheetYear(line), program)),
    says:
      found.length === 0
        ? RECEIPT_SAYS.noLine
        : found.length > MOST_SHOWN
          ? `The first ${MOST_SHOWN} of ${found.length} bank lines. Type more to find yours.`
          : null,
  };
}

/** Whether the line has a word as it is typed: a date with or without its zeros, an amount with either decimal mark. */
function wordIn({ vendor, booked, subject, amountCents }: SheetLine, program: Program): (word: string) => boolean {
  const text = fold(`${vendor} ${monthAndYear(parseMonthTab(subject.tab)!)}`);
  const date = noZeros(formatDateFor(program, booked));
  const amount = formatMoneyIn({ prefix: "", suffix: "", group: "", decimal: "." }, amountCents);
  return (word) => {
    if (text.includes(word)) return true;
    const typed = word.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
    if (/\p{L}/u.test(typed)) return false;
    const day = noZeros(typed);
    return (
      date.startsWith(day) ||
      [".", "/", "-"].some((mark) => date.includes(mark + day)) ||
      amount.startsWith(typed.replace(",", ".")) ||
      tryParseMoneyIn(program.moneyFormat, typed) === amountCents
    );
  };
}

const noZeros = (date: string): string => date.replace(/(?<!\d)0+(?=\d)/g, "");

// --- The receipts that wait ---

/** That a month has two folders, and what the admin can do about it: the app moves, renames and deletes neither. */
export function monthTwiceWords({ folders, ...month }: MonthTwice): string {
  const [many, first, others, all] =
    folders === 2
      ? ["two", "older one", "newer one's", "both"]
      : [String(folders), "oldest one", "others'", "all of them"];
  return `${monthAndYear(month)} has ${many} folders in Google Drive. The app files receipts in the ${first} and finds them in ${all}. You can move the ${others} files into the ${first} in Google Drive: Each folder's details say when it was created.`;
}

/** The file an item about a receipt names; null for any other item. */
export function receiptIn(itemId: string): string | null {
  const text = keyTextOf(itemId);
  const key = text === null ? null : parseKey(text);
  return key?.subject.type === "file" && RECEIPT_KINDS.includes(key.kind) ? key.subject.fileId : null;
}

/** The older receipts among the open items, each with its item's month. One in no month isn't there. */
export function olderReceipts(items: readonly ItemLine[], today: CalendarDate): Map<string, YearMonth> {
  const older = new Map<string, YearMonth>();
  for (const line of newestByKey(items).values()) {
    const { key, month } = line;
    // An item that is over keeps the month it had, which may not be the one the receipt's open item has.
    if (stateOf(line) !== "open" || key.subject.type !== "file") continue;
    if (month !== null && isOlder(month, today)) older.set(key.subject.fileId, month);
  }
  return older;
}

/**
 * The open items' receipts in the order to go through them: those with a suggested line first, by its day, then those that
 * need the admin, as the list has them. One that only waits for the bank is counted, and is there once its line has come.
 * `found` has every receipt that can be filed; one that this Mac hasn't read goes by what its item says. `isToFinish`: it
 * is on its line or set aside already, and the rest of that is there to be finished. The `older` ones come after all the
 * others, the newest first.
 */
export function receiptPile(
  open: readonly Pick<Item, "id" | "state" | "what" | "holds">[],
  found: ReadonlyMap<string, Pick<NonNullable<ReceiptFacts["known"]>, "answer" | "lines"> | null>,
  isToFinish: (scan: string) => boolean = () => false,
  older: ReadonlyMap<string, YearMonth> = new Map(),
): Pick<WaitingReceipts, "receipts" | "waiting" | "forBank"> {
  const seen = new Set<string>();
  const pile = open.flatMap(({ id, state, what, holds }) => {
    const scan = id === null ? null : receiptIn(id);
    if (scan === null || seen.has(scan)) return [];
    const isBegun = isToFinish(scan);
    // Two items can name one receipt. One with nothing left to do but its item has that until the next run closes it.
    if (!isBegun && !found.has(scan)) return [];
    seen.add(scan);
    // One to finish is never put behind the others.
    if (isBegun) return [{ scan, item: id!, what, state: "needs-you" as const, line: null, month: null }];
    const known = found.get(scan);
    const line = known ? (known.answer === "suggested" ? known.lines[0]!.line.booked : null) : lineToConfirm(holds);
    return [{ scan, item: id!, what, state, line, month: older.get(scan) ?? null }];
  });
  const shown = (group: WaitingReceipt["group"]) => (r: (typeof pile)[number]) => {
    const { scan, item, what, month } = r;
    return { scan, item, what, group, isOlder: month !== null };
  };
  const inOrder = (receipts: typeof pile, oldestFirst: boolean) => {
    const way = oldestFirst ? 1 : -1;
    const sure = receipts.flatMap(({ line, ...r }) => (line === null ? [] : [{ ...r, line }]));
    sure.sort((a, b) => way * compareDates(a.line, b.line));
    const others = receipts.filter((r) => r.line === null && r.state === "needs-you");
    return [...sure.map(shown("suggested")), ...others.map(shown("look"))];
  };
  const [fresh, old] = [pile.filter((r) => r.month === null), pile.filter((r) => r.month !== null)];
  old.sort((a, b) => monthKey(b.month!).localeCompare(monthKey(a.month!)));
  const forBank = pile.flatMap(({ line, state, scan, what }) =>
    line === null && state === "waiting" ? [{ scan, what }] : [],
  );
  return {
    receipts: [...inOrder(fresh, true), ...inOrder(old, false)],
    waiting: forBank.length,
    ...(forBank.length === 0 ? {} : { forBank }),
  };
}

/** The day of the line that a run suggested. */
function lineToConfirm(holds: Held): CalendarDate | null {
  const named = holds.state === "read" ? (holds.data as Partial<NamedLines>) : {};
  return named.why === "confirm?" ? (namedIn(holds)?.lines[0]?.date ?? null) : null;
}
