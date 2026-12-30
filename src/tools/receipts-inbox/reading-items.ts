// The needs-attention items of the open receipts, from what the reading step knows of each: one item for a receipt, of the
// kinds and in the words filing has for them (items.ts). Pure: it stores nothing and stamps no time.
//
// An open item whose receipt is something else by now, such as one that waited for a bank line that has come in, is closed
// and raised again, since a stored item can't change what it says. The admin's label goes with it.

import { isDeepStrictEqual } from "node:util";
import { type CalendarDate, formatDate } from "../../shared/dates";
import { formatHolds, parseHolds } from "../../shared/items/holds";
import { formatKey, type ItemKey } from "../../shared/items/key";
import { KINDS } from "../../shared/items/kinds";
import { type FoundItem, type ItemLine, newestByKey, stateOf, type StoredLine } from "../../shared/items/line";
import type { NamedLines } from "../../shared/items/named-lines";
import { planLines } from "../../shared/items/plan";
import type { ShowFormat } from "../../shared/no-row/rows";
import { planReceiptItems, RECEIPT_KINDS, type ReceiptItem, type ReceiptItemsInput } from "./items";
import type { KnownReceipt } from "./known-receipts";
import { type Manifest, type ManifestEntry, type Reading, readingOf } from "./manifest";

export interface ReadingItemsInput {
  manifest: Manifest;
  /** The receipts this run has an answer for. Any other receipt's item stays, and one whose answer may change keeps its own. */
  known: readonly KnownReceipt[];
  /** The file IDs of the scans the load couldn't place, which may not be in the manifest: their items stay as they are. */
  noted: readonly string[];
  /** The receipts left out because another one is the same file, by file ID: their items are closed. None for a click's. */
  copies?: ReadonlySet<string>;
  arrived: ReadonlyMap<string, CalendarDate>;
  /**
   * The Needs attention tab's lines. Without the items whose scans are in the folders of a year that the load didn't read,
   * which would be settled as gone: an item holds no year.
   */
  stored: readonly ItemLine[];
  today: CalendarDate;
  /** Where the receipts are, as the list says it. */
  inbox: string;
  formats: ShowFormat;
}

export interface ReadingItemPlan {
  /** The items to add, each with the label its receipt's item had. */
  raise: (FoundItem & { label: string })[];
  /**
   * The open lines whose place an item in `raise` takes, to be closed with How `REPLACED` in the write that adds it:
   * the label would be lost between two.
   */
  replaces: StoredLine[];
  /** The other open lines to close, in the tab's order, each with How it closed. */
  settle: { line: StoredLine; how: string }[];
}

export const REPLACED = "A run found something else for this receipt";

export function planReadingItems(input: ReadingItemsInput): ReadingItemPlan {
  const { stored, manifest, noted, copies, arrived, today, formats } = input;
  const inbox = [...manifest.entries.flatMap((e) => (e.status === "new" ? [e.fileId] : [])), ...noted];
  const open = stored.filter((l): l is OpenLine => l.known && stateOf(l) === "open" && isReceipts(l.key));
  const hasItem = new Set(open.map((l) => fileOf(l.key)));
  const known = input.known.filter((k) => !(k.mayChange && hasItem.has(k.receipt.entry.fileId)));
  const result = { manifest, inbox, filed: [], finished: [], ...told(known) };
  const planned = (open: ReceiptItemsInput["open"]) =>
    planReceiptItems({ result, unread: [], arrived, copies, open, today, formats });

  const found = planned([]).raise.map((item) => itemOf(item, input.inbox));
  const { settle } = planned(open.map(({ key }) => ({ kind: key.kind, fileId: key.subject.fileId })));
  const over = new Map(settle.map(({ kind, fileId, how }) => [formatKey(keyOf(kind, fileId)), how]));

  // An open line that says what is no longer so counts as closed, so its item is raised as any other is.
  const changed = changedKeys(stored, open, found);
  const outdated = open.filter((l) => changed.has(formatKey(l.key)));
  const lined = stored.map((l) =>
    outdated.some((o) => o === l) ? { ...l, resolved: "now", dismissedBecause: "" } : l,
  );
  const plans = RECEIPT_KINDS.map((kind) =>
    planLines(lined, kind, {
      items: found.filter((item) => item.key.kind === kind),
      checked: (key) => over.has(formatKey(key)),
    }),
  );
  const closed = [...plans.flatMap(({ close }) => close), ...outdated].sort((a, b) => a.row - b.row);
  const labels = new Map(closed.flatMap((line) => (line.label === "" ? [] : [[fileOf(line.key), line.label]])));
  const raise = plans.flatMap(({ add }) => add.map((item) => ({ ...item, label: labels.get(fileOf(item.key)) ?? "" })));
  const raised = new Set(raise.map((item) => fileOf(item.key)));
  const isReplaced = (line: StoredLine): boolean => raised.has(fileOf(line.key));
  return {
    raise,
    replaces: closed.filter(isReplaced),
    settle: closed.filter((line) => !isReplaced(line)).map((line) => ({ line, how: over.get(formatKey(line.key))! })),
  };
}

type ReceiptKey = ItemKey & { subject: { type: "file"; fileId: string } };
type OpenLine = StoredLine & { key: ReceiptKey };

const keyOf = (kind: number, fileId: string): ReceiptKey => ({
  kind,
  subject: { type: "file", fileId },
  fingerprint: null,
});
const isReceipts = (key: ItemKey): key is ReceiptKey => RECEIPT_KINDS.includes(key.kind) && key.subject.type === "file";
const fileOf = ({ subject }: ItemKey): string => (subject.type === "file" ? subject.fileId : "");

/** What filing would say of each receipt, so that one word means one thing in the list. */
function told(known: readonly KnownReceipt[]): Pick<ReceiptItemsInput["result"], "needsYou" | "waiting" | "cash"> {
  const result = {
    needsYou: [] as ReceiptItemsInput["result"]["needsYou"][number][],
    waiting: [] as { fileId: string; reading: Reading | null }[],
    cash: [] as { fileId: string; reading: Reading | null }[],
  };
  for (const { receipt, text, answer, lines } of known) {
    const { fileId } = receipt.entry;
    const stored = readingOf(receipt.entry);
    const [best] = lines;
    const need = (kind: (typeof result.needsYou)[number]["kind"], named: KnownReceipt["lines"], message = ""): void => {
      // A receipt that may be on several lines is called by none of them.
      const reading = stored ?? (named.length === 1 ? readingOn(named[0]!) : null);
      result.needsYou.push({ kind, fileId, reading, lines: named.map((l) => l.line.subject), message });
    };
    if (!text.ok) need("unreadable", [], text.message);
    else if (answer === "suggested") need("confirm?", [best!]);
    else if (answer === "wanted-twice") need("clash", [best!]);
    else if (answer === "copy") need("copy?", [best!]);
    else if (answer === "as-good") {
      const asGood = lines.filter((l) => l.points === best!.points);
      const open = asGood.filter((l) => !l.line.filled);
      if (open.length > 0) need("ambiguous", open);
      else need("copy?", asGood);
    } else if (answer === "personal-card") need("personal-card?", []);
    else if (answer === "cash") result.cash.push({ fileId, reading: stored });
    else result.waiting.push({ fileId, reading: stored });
  }
  return result;
}

/** With the vendor as the bank line has it: the reading's is made for a file's name. */
function readingOn({ reading, line }: KnownReceipt["lines"][number]): Reading {
  return { ...readingOf({ read: reading } as ManifestEntry)!, vendor: line.vendor };
}

/** A receipt's item as the Needs attention tab stores one, whichever step planned it. */
export function itemOf(item: ReceiptItem, inbox: string): FoundItem {
  const { kind, fileId, month, what, waitFrom, reason, lines, linesAs, message } = item;
  const named: NamedLines = {
    as: linesAs,
    lines: lines.map(({ tab, date, cents, place }) => ({ tab, date: formatDate(date), cents, place })),
    why: reason,
  };
  // The kinds that store nothing have no form for it.
  const holds = KINDS.get(kind)!.holds === undefined ? null : message === null ? named : { message };
  return { key: keyOf(kind, fileId), month, what, where: inbox, waitFrom, holds };
}

/**
 * The keys of the items found whose newest line is open and holds something else than was found. None with an open line that
 * a later version wrote, as in `planLines`.
 */
function changedKeys(
  stored: readonly ItemLine[],
  open: readonly OpenLine[],
  found: readonly FoundItem[],
): ReadonlySet<string> {
  const newest = newestByKey(stored);
  const later = new Set(open.filter((l) => l.holds.state === "later").map((l) => formatKey(l.key)));
  return new Set(
    found.flatMap((item) => {
      const key = formatKey(item.key);
      const line = newest.get(key);
      if (line === undefined || stateOf(line) !== "open" || later.has(key)) return [];
      // As the tab would give it back.
      const codec = KINDS.get(item.key.kind)!.holds;
      return isDeepStrictEqual(line.holds, parseHolds(formatHolds(item.holds, codec), codec)) ? [] : [key];
    }),
  );
}
