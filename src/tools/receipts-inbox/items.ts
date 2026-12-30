// Which receipts become needs-attention items after a `file` run, and which open items are over. Pure: it stores
// nothing and stamps no time. A receipt that was filed never gives an item. One that waits for the bank, was paid in
// cash, couldn't be read or needs an answer gives one, of the kind that says why. A scan the run couldn't decide on
// (unread, a page unread, not a PDF, a sheet or move error) gives none, and nor does one a person set aside.
// Waiting to Read Too Long isn't planned here: `planWaiting` (shared/reading/waiting.ts) does that.

import { scrubBankIds } from "../../shared/bank-ids";
import type { CalendarDate } from "../../shared/dates";
import type { RowSubject } from "../../shared/items/key";
import { KINDS } from "../../shared/items/kinds";
import type { YearMonth } from "../../shared/items/line";
import type { NamedAs } from "../../shared/items/named-lines";
import { isOlder } from "../../shared/items/older";
import type { ShowFormat } from "../../shared/no-row/rows";
import { formatDateIn, formatMoneyIn } from "../../shared/program-format";
import type { Reading } from "./manifest";
import type { InboxRunResult, NeedsYouItem, NeedsYouKind } from "./run";

/** An open item: its kind's number and its scan. */
export interface OpenReceiptItem {
  kind: number;
  fileId: string;
}

export interface ReceiptItemsInput {
  /**
   * What `runFile` said, or the reading step in its words. A dry run's gives the plan a live run would, so its caller stores
   * nothing.
   */
  result: Pick<InboxRunResult, "manifest" | "inbox" | "filed" | "finished"> & {
    needsYou: readonly Pick<NeedsYouItem, "kind" | "fileId" | "reading" | "lines" | "message">[];
    /** `reading` is null where nobody typed one and no bank line gives one. */
    waiting: readonly { fileId: string; reading: Reading | null }[];
    cash: readonly { fileId: string; reading: Reading | null }[];
  };
  /**
   * The file IDs of the scans the reader left unread, and of those the reading step has told what they are in the same run,
   * so that a receipt has one item. They give no item. An open one stays, unless its scan was filed, has left the inbox, or
   * a person set it aside or joined it to another.
   */
  unread: readonly string[];
  /** The day each scan reached the inbox, by file ID, for those where it is known. */
  arrived: ReadonlyMap<string, CalendarDate>;
  /** The scans left out because another one is the same file, by file ID. */
  copies?: ReadonlySet<string>;
  /**
   * The open items, of any kind; those of other kinds are left alone. Only those whose scans are in the inboxes this
   * run read, or were: an item holds no year, so one whose scan waits in an inbox the run didn't read (last year's,
   * from April) would be settled as "No longer in the inbox". The caller leaves those out.
   */
  open: readonly OpenReceiptItem[];
  today: CalendarDate;
  formats: ShowFormat;
}

/** A new item, as plain values. */
export interface ReceiptItem extends OpenReceiptItem {
  /** The receipt date's; the arrival day's for a scan with no reading; null when that isn't known. */
  month: YearMonth | null;
  /** As the list shows it: "Example Bakery, 21.10.2026, €13.40" or "Scan from 22.10.2026". */
  what: string;
  /**
   * The day its wait counts from; null needs the admin at once. A stored line with a blank Wait from counts from the day
   * it was added, so the line of a kind that waits has to say in its Holds that this one does not.
   */
  waitFrom: CalendarDate | null;
  /** `runFile`'s own word for what became of the scan. */
  reason: ItemReason;
  /** The bank lines it names, and whether they are to choose from or filled ones it may be a copy of. */
  lines: RowSubject[];
  linesAs: NamedAs;
  /** Why the scan couldn't be read; null for the other kinds. */
  message: string | null;
}

export type ItemReason = "waiting" | "cash" | NeedsYouKind;

/** An open item that is over, and why, as the list shows it. */
export interface SettledReceiptItem extends OpenReceiptItem {
  how: string;
}

export interface ReceiptItemPlan {
  /** In the manifest's order. */
  raise: ReceiptItem[];
  /** In the order given. An item whose scan's kind changed is here, and the scan's new item is in `raise`. */
  settle: SettledReceiptItem[];
}

const NO_ROW = kindNamed("Receipt With No Row");
const UNSURE = kindNamed("Unsure Match");
const COULDNT_READ = kindNamed("Couldn't Read");
const PERSONAL = kindNamed("Personal Card?");
/** The kinds an open receipt can have. */
export const RECEIPT_KINDS: readonly number[] = [NO_ROW, UNSURE, COULDNT_READ, PERSONAL];

/** The kind each needs-you outcome gives; null for one that decides nothing about the receipt: the next run tries again. */
const KIND_OF: Readonly<Record<NeedsYouKind, number | null>> = {
  "copy?": NO_ROW,
  duplicate: NO_ROW,
  ambiguous: UNSURE,
  clash: UNSURE,
  "tip?": UNSURE,
  "vendor-disagrees": UNSURE,
  "target-invalid": UNSURE,
  "rescan?": UNSURE,
  "confirm?": UNSURE,
  "line-gone": UNSURE,
  undone: UNSURE,
  "personal-card?": PERSONAL,
  unreadable: COULDNT_READ,
  unread: null,
  "part-unread": null,
  "not-a-pdf": null,
  "sheet-skip": null,
  error: null,
};

/** The outcomes whose lines are filled: the receipt may be the one they have. */
const COPIES: readonly ItemReason[] = ["copy?", "duplicate", "rescan?"];

const HOW = {
  filed: "Filed in a run",
  gone: "No longer in the inbox",
  setAside: "Set aside by hand",
  joined: "Joined to another scan",
  sameFile: "The same file as another receipt",
} as const;

/**
 * The items a `file` run raises and settles. A scan has one item at most: an item of the kind it has now is left as it
 * is, and one of another kind is settled as changed. An item is also settled once its scan is filed, has left the
 * inboxes the run read, was set aside or joined to another scan by a person, or is the same file as another receipt: that
 * holds whether or not the run could tell what the receipt is. Any other open item stays where the run couldn't tell (an unread scan, an error).
 */
export function planReceiptItems({
  result,
  unread,
  arrived,
  copies,
  open,
  today,
  formats,
}: ReceiptItemsInput): ReceiptItemPlan {
  const itemOf = (
    fileId: string,
    kind: number,
    reason: ItemReason,
    reading: Reading | null,
    extra: Partial<ReceiptItem> = {},
  ): ReceiptItem => {
    const { year, month } = reading?.date ?? arrived.get(fileId) ?? {};
    return {
      kind,
      fileId,
      month: year === undefined || month === undefined ? null : { year, month },
      what: whatOf(reading, arrived.get(fileId), formats),
      waitFrom: null,
      reason,
      lines: [],
      linesAs: COPIES.includes(reason) ? "copy" : "choice",
      message: null,
      ...extra,
    };
  };

  // An older receipt's bank line would have come long ago, so its wait isn't begun afresh on the day of the run.
  const waitsFrom = (fileId: string, reading: Reading | null): CalendarDate => {
    const came = arrived.get(fileId);
    return came !== undefined && isOlder(reading?.date ?? came, today) ? came : today;
  };

  const found = new Map<string, ReceiptItem>();
  const undecided = new Set<string>();
  for (const { fileId, reading } of result.waiting)
    found.set(fileId, itemOf(fileId, NO_ROW, "waiting", reading, { waitFrom: waitsFrom(fileId, reading) }));
  // Cash never comes through the bank, so there is nothing to wait for.
  for (const { fileId, reading } of result.cash) found.set(fileId, itemOf(fileId, NO_ROW, "cash", reading));
  for (const { kind: reason, fileId, reading, lines, message } of result.needsYou) {
    const kind = KIND_OF[reason];
    if (kind === null) undecided.add(fileId);
    else
      found.set(
        fileId,
        itemOf(fileId, kind, reason, reading, {
          waitFrom: kind === NO_ROW ? waitsFrom(fileId, reading) : null,
          lines,
          message: kind === COULDNT_READ ? scrub(message) : null,
        }),
      );
  }
  for (const fileId of unread) found.delete(fileId);

  const over = whyOver(result, undecided);
  const isOpen = new Set(open.map((o) => `${o.kind}/${o.fileId}`));
  const raise = result.manifest.entries.flatMap(({ fileId }) => {
    const item = found.get(fileId);
    return item && !isOpen.has(`${item.kind}/${fileId}`) ? [item] : [];
  });

  const settle = new Map<string, SettledReceiptItem>();
  for (const { kind, fileId } of open) {
    if (!RECEIPT_KINDS.includes(kind)) continue;
    const now = found.get(fileId)?.kind;
    const why = over(fileId) ?? (copies?.has(fileId) ? HOW.sameFile : null);
    const how = why ?? (now === undefined || now === kind ? null : `Changed to ${KINDS.get(now)!.name}`);
    if (how !== null) settle.set(`${kind}/${fileId}`, { kind, fileId, how });
  }
  return { raise, settle: [...settle.values()] };
}

/** Why a scan needs no item any more, whatever kind it had; null while it still may. */
function whyOver(
  { manifest, inbox, filed, finished }: ReceiptItemsInput["result"],
  undecided: ReadonlySet<string>,
): (fileId: string) => string | null {
  const entries = new Map(manifest.entries.map((e) => [e.fileId, e]));
  const parts = new Set(manifest.entries.flatMap((e) => e.parts ?? []));
  // A scan of a filed group whose own move failed is still in the inbox, with an error.
  const filedNow = new Set(
    [...filed, ...finished]
      .flatMap((f) => [f.fileId, ...f.scans.map((s) => s.fileId)])
      .filter((id) => !undecided.has(id)),
  );
  const inInbox = new Set(inbox);
  return (fileId) => {
    const entry = entries.get(fileId);
    const isFiled = entry?.status === "filed" && !undecided.has(fileId);
    if (filedNow.has(fileId) || isFiled) return HOW.filed;
    if (!inInbox.has(fileId)) return entry?.status === "filed" ? HOW.filed : HOW.gone;
    if (entry === undefined) return null;
    if ([entry.duplicateOf, entry.discarded, entry.onSheet, entry.personalCard].some((mark) => mark !== undefined))
      return HOW.setAside;
    return parts.has(entry.driveName) ? HOW.joined : null;
  };
}

/** The receipt as its reading has it, or the day the scan came in. */
function whatOf(reading: Reading | null, arrived: CalendarDate | undefined, f: ShowFormat): string {
  if (reading === null) return arrived === undefined ? "Scan" : `Scan from ${formatDateIn(f.dateFormat, arrived)}`;
  // The scrubs first: cutting the card's four digits out of an IBAN would hide the rest of it from them.
  const vendor = scrub(reading.vendor);
  return [
    reading.card === null ? vendor : vendor.replaceAll(reading.card, "…"),
    formatDateIn(f.dateFormat, reading.date),
    formatMoneyIn(f.moneyFormat, reading.amountCents),
  ].join(", ");
}

const DAY_OR_MONTH = String.raw`(?:0?[1-9]|[12]\d|3[01])`;
const CURRENCY = String.raw`(?:\p{Sc}|(?<!\p{L})EURO?(?!\p{L}))`;

/**
 * Four digits standing alone, or the whole date or amount that holds four. A date is written in digits, with a year of
 * this century; an amount has cents or a currency beside it, and "4321 €13.40" is four digits, then an amount.
 */
const FOUR_DIGITS = new RegExp(
  [
    String.raw`(?<!\d)${DAY_OR_MONTH}(?<mark>[./-])${DAY_OR_MONTH}\k<mark>20\d{2}(?!\d)`,
    String.raw`(?<!\d)20\d{2}-\d{2}-\d{2}(?!\d)`,
    String.raw`(?<!\d)\d{4}[.,]\d{2}(?![.,]?\d)`,
    String.raw`(?<!\d\s?)${CURRENCY}\s?\d{4}(?!\d)`,
    String.raw`(?<!\d)\d{4}\s?${CURRENCY}(?!\s?\d)`,
    String.raw`(?<!\d)\d{4}(?!\d)`,
  ].join("|"),
  "giu",
);

/**
 * A vendor or a couldn't-read message with no bank identifier, and no four digits standing alone: they may be a card's,
 * and no list of the words that speak of a card is ever complete. So a shop's own number and a year alone go as well.
 * A date and an amount stay.
 */
function scrub(text: string): string {
  // Only four digits standing alone are four characters long: a date or an amount is longer.
  return scrubBankIds(text).replace(FOUR_DIGITS, (found) => (found.length > 4 ? found : "…"));
}

/** The number of the kind with this name in the one list of kinds (shared/items/kinds.ts). */
function kindNamed(name: string): number {
  for (const kind of KINDS.values()) if (kind.name === name) return kind.number;
  throw new Error(`No kind of item is called ${name}`);
}
