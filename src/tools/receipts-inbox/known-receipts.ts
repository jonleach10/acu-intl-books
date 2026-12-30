// What this Mac knows of each receipt: its text, and the bank line it looks like. A run and a receipt's page both ask here,
// so they give the same answer. It files and stores nothing in Google.
//
// - A receipt's text is the PDF's own, else what the Mac reads from its picture. Nothing leaves the Mac.
// - The text is kept beside the scan's PDF, under the content's checksum, so it is read once on a Mac. It is only a copy:
//   one that is broken counts as none, and the other Mac makes its own.
// - The text is kept whole, also with a bank identifier in it (ADR 0002): the PDF beside it has the same one, and a long
//   number on it can be the one that names its bank line. The app deletes neither of the two. When the PDF is replaced in
//   Drive, the new one and its text take their places (drive-scan-store.ts).
// - The text is never written to Drive, the sheet, the log or a report, and no message here holds a piece of it.
// - A reading that is stored on the scan is used in place of its text.
// - All open receipts are judged together, so two that want one bank line are seen.
// - A line the admin said a receipt isn't on is no answer for it.
// - The bank's exports help to find a line, and nothing of them is given back.

import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { isUsableText } from "../../shared/blackout";
import { formatDate } from "../../shared/dates";
import { bankLineKey } from "../../shared/items/key";
import { formatMoney } from "../../shared/money";
import { pdfTextPages } from "../../shared/pdf-text";
import {
  type FindLineContext,
  findLines,
  type FoundLine,
  type FoundLines,
  type LineAnswer,
  type LineReading,
  readingOnLine,
} from "../../shared/reading/free/find-line";
import { MAC_TEXT_REASONS, type MacTextPort, type MacTextProblem } from "../../shared/reading/mac-text";
import type { BankBookings } from "../import-bank-statement/kept-exports";
import { withBank } from "./bank-side";
import { type Manifest, type ManifestEntry, type RawReading, readingOf } from "./manifest";
import type { ScanDisk } from "./scan-disk";
import type { LoadedScans, ScanStore } from "./scans";
import type { SheetLine } from "./sheet-lines";
import { lineMark } from "./stored-scan";

/** A receipt nobody has filed or set aside: its first page's scan, and all its pages, that one first. */
export interface OpenReceipt {
  entry: ManifestEntry;
  pages: ManifestEntry[];
  /** The lines the admin said it isn't on, as `lineMark` has each. */
  notLines?: readonly string[];
  /** Its reading was made for a bank line it isn't on, so it counts as none. */
  isReadForLine?: true;
}

/** `loaded`: what the manifest has no place for. */
export function openReceipts(
  { entries }: Manifest,
  { beside, readBy }: Partial<Pick<LoadedScans, "beside" | "readBy">> = {},
): OpenReceipt[] {
  const byName = new Map(entries.map((e) => [e.driveName, e]));
  const parts = new Set(entries.flatMap((e) => e.parts ?? []));
  return entries.flatMap((entry) => {
    const { status, duplicateOf, discarded, onSheet, personalCard } = entry;
    const isSetAside = [duplicateOf, discarded, onSheet, personalCard].some((mark) => mark !== undefined);
    if (status !== "new" || isSetAside || parts.has(entry.driveName)) return [];
    const pages = [entry, ...(entry.parts ?? []).map((name) => byName.get(name)!)];
    const notLines = beside?.get(entry.fileId)?.notLines;
    const isReadForLine = readBy?.get(entry.fileId) === "line";
    return [{ entry, pages, ...(notLines ? { notLines } : {}), ...(isReadForLine ? { isReadForLine } : {}) }];
  });
}

/** `stored`: a reading stored on the scan. `pdf`: the PDF's own text. `mac`: what the Mac read from its picture. */
export type TextFrom = "stored" | "pdf" | "mac";

/** `said`: a reading stored on the scan says that it can't be read. `still-reading`: the Mac is at it (`waitMs`). */
export type UnreadWhy = MacTextProblem | "not-fetched" | "page-missing" | "said" | "still-reading";

/** Set where the Mac or Drive failed at some of it, so that another look may find more. */
interface MayChange {
  mayChange?: true;
}

/** A receipt's text, all its pages together, or why it has none, with a sentence for the admin. */
export type ReceiptText = MayChange &
  ({ ok: true; from: TextFrom; pages: string[] } | { ok: false; why: UnreadWhy; message: string });

/** A bank line the receipt may be on. Its `line.texts` are the sheet's, which may hold a bank identifier: show none. */
export interface PossibleLine extends Omit<FoundLine<SheetLine>, "reading"> {
  /** What the receipt reads as if the line is its own, as the scan's file can store it. */
  reading: RawReading;
  /** What the bank took, where that isn't the reading's amount, such as a bill and its tip; else null. */
  paidCents: number | null;
}

export interface KnownReceipt {
  receipt: OpenReceipt;
  text: ReceiptText;
  /** Null when the receipt couldn't be read. */
  answer: LineAnswer | null;
  /** The best line first and up to three more. Only with `suggested` may the first be shown as the suggestion. */
  lines: PossibleLine[];
  /**
   * The Mac or Drive failed at something it rests on, and it suggests no line: what was found before may be more. So it is
   * told only where nothing is.
   */
  mayChange: boolean;
}

export interface KnownContext extends FindLineContext {
  /** The line a person named for each scan (`LoadedScans.named`): it isn't suggested to another receipt. */
  named: LoadedScans["named"];
}

export interface KnownReceiptsPorts {
  scans: Pick<ScanStore, "localFile">;
  mac: MacTextPort;
  disk: ScanDisk;
  /** What the bank's own exports say of a payment. */
  bank: BankBookings;
}

export interface KnownReceiptsOptions {
  /**
   * How long `read` waits for the Mac's reader at one file, in milliseconds; as long as it takes when left out. The reading
   * goes on after that, and is there for whoever asks once it is done.
   */
  waitMs?: number;
}

/** One scan's text, or why the Mac found none. */
type ScanText = MayChange & ({ ok: true; from: "pdf" | "mac"; pages: string[] } | { ok: false; why: MacTextProblem });

/** One scan's reading: null when the PDF couldn't be fetched. `late` comes when the reader has had `waitMs`. */
interface Reading {
  text: Promise<ScanText | null>;
  late: Promise<"late">;
}

export const NOT_FETCHED = "This receipt couldn't be fetched from Google Drive. The next run tries again.";
export const STILL_READING = "This receipt is taking a long time to read. Try again in a moment.";
/** What is so of the content itself, so asking again gives the same. */
const FOR_GOOD: readonly MacTextProblem[] = ["no-text", "locked", "broken"];
const VERSION = 1;

/** Keep one for a whole run, and one for the app's pages: the Mac's reader can be slow the first time it is used. */
export class KnownReceipts {
  /** The readings under way, by checksum. */
  private readonly underWay = new Map<string, Reading>();
  /** What isn't on the disk: a failure that may pass, or a text that couldn't be kept there. */
  private readonly remembered = new Map<string, ScanText>();
  /** The last answers, and the checksum of all they rest on: with a year's lines, looking takes seconds. */
  private found: { restsOn: string; answers: FoundLines<SheetLine>[] } | null = null;
  /** Lines given to `readingOn`, with what the bank says of each. Never given back. */
  private readonly bankSides = new WeakMap<readonly SheetLine[], Promise<SheetLine[]>>();

  constructor(
    private readonly ports: KnownReceiptsPorts,
    private readonly opts: KnownReceiptsOptions = {},
  ) {}

  /** The receipt's text, read now when this Mac hasn't it yet. It never throws: a receipt it can't read says why. */
  async read(receipt: OpenReceipt): Promise<ReceiptText> {
    const stored = storedText(receipt);
    if (stored !== null) return stored;
    const pages: (ScanText | null)[] = [];
    // One after the other: the reader takes the whole Mac.
    for (const page of receipt.pages) {
      const text = await this.scanText(page);
      if (text === "late") return { ok: false, why: "still-reading", message: STILL_READING, mayChange: true };
      pages.push(text);
    }
    return textOf(pages) ?? { ok: false, why: "not-fetched", message: NOT_FETCHED, mayChange: true };
  }

  /** The receipt's text when that needs no reading; null when it does. */
  async kept(receipt: OpenReceipt): Promise<ReceiptText | null> {
    return storedText(receipt) ?? textOf(await Promise.all(receipt.pages.map((page) => this.keptText(page))));
  }

  /**
   * The bank line of each receipt whose text is kept, in the order given; the others are left out. Give it every open
   * receipt, also to learn about one, and every line of every year, those with a receipt too. It reads no receipt: `read`
   * those that are wanted first. While nothing changed it gives the same again, at once, so an action can check what the
   * admin saw.
   */
  async lines(
    receipts: readonly OpenReceipt[],
    lines: readonly SheetLine[],
    { named, ...context }: KnownContext,
  ): Promise<KnownReceipt[]> {
    const texts = await Promise.all(receipts.map((receipt) => this.kept(receipt)));
    const known = receipts.flatMap((receipt, i) => (texts[i] ? [{ receipt, text: texts[i] }] : []));
    const marks = new Map(lines.map((line) => [lineMark(line.subject), bankLineKey(line.subject)]));
    const wanted = known.flatMap(({ receipt, text }) => {
      const { entry, notLines = [] } = receipt;
      if (!text.ok || withoutLine(receipt, context) !== null) return [];
      return [{ id: entry.fileId, pages: text.pages, notOn: notLines.flatMap((mark) => marks.get(mark) ?? []) }];
    });
    const isNothing = wanted.length === 0 || lines.length === 0;
    const { bookings, isWhole } = isNothing
      ? { bookings: [], isWhole: true }
      : await this.ports.bank.of(yearsOf(lines, context));
    const withSides = withBank(lines, bookings, context.rules);
    // So that `readingOn` asks the bank nothing more for these lines.
    if (!isNothing) this.bankSides.set(lines, Promise.resolve(withSides));
    const restsOn = checksum([wanted, lines, bookings, context]);
    if (this.found?.restsOn !== restsOn)
      this.found = {
        restsOn,
        answers: findLines(
          wanted.map(({ notOn, ...receipt }) => ({
            ...receipt,
            isNotOn: ({ subject }: SheetLine) => notOn.includes(bankLineKey(subject)),
          })),
          withSides,
          context,
        ),
      };
    const answers = new Map(this.found.answers.map((f) => [f.id, f]));

    const own = new Map(lines.map((line) => [JSON.stringify(line.subject), line]));
    const namedFor = receipts.flatMap(({ entry: { fileId } }) => {
      const line = named.get(fileId);
      return line === undefined ? [] : [{ fileId, line: bankLineKey(line) }];
    });
    return known.map(({ receipt, text }): KnownReceipt => {
      const { entry } = receipt;
      const its = answers.get(entry.fileId);
      if (its === undefined) {
        const answer = text.ok ? withoutLine(receipt, context) : null;
        return { receipt, text, answer, lines: [], mayChange: text.mayChange ?? false };
      }
      const possible = its.lines.map((found) => possibleLine(found, own, text, entry));
      const best = possible[0] && bankLineKey(possible[0].line.subject);
      const isAnothers = namedFor.some(({ fileId, line }) => fileId !== entry.fileId && line === best);
      const answer = its.answer === "suggested" && isAnothers ? "wanted-twice" : its.answer;
      const mayChange = answer !== "suggested" && (text.mayChange === true || !isWhole);
      return { receipt, text, answer, lines: possible, mayChange };
    });
  }

  /**
   * What the receipt reads as on a line a person picked for it, as the scan's file can store it: the same as `lines` gives
   * for that line. One that can't be read has the line's own vendor, date and amount. It is read now when it wasn't yet;
   * null when it couldn't be fetched, and "still-reading" while the Mac is at it: its own total may be another than the
   * line's. `lines` are every line, as for `lines`: hand over the same array for each receipt, and
   * the bank is asked once for all.
   */
  async readingOn(
    receipt: OpenReceipt,
    line: SheetLine,
    lines: readonly SheetLine[],
    context: FindLineContext,
  ): Promise<{ reading: RawReading; isTotalSure: boolean } | null | "still-reading"> {
    const text = await this.read(receipt);
    if (!text.ok && text.why === "not-fetched") return null;
    if (!text.ok && text.why === "still-reading") return text.why;
    const asked =
      this.bankSides.get(lines) ??
      this.ports.bank.of(yearsOf(lines, context)).then(({ bookings }) => withBank(lines, bookings, context.rules));
    this.bankSides.set(lines, asked);
    const known = (await asked).find((l) => bankLineKey(l.subject) === bankLineKey(line.subject))!;
    const { reading, isTotalSure } = readingOnLine(text.ok ? text.pages : [], known, context);
    return { reading: storable(reading), isTotalSure };
  }

  /** Null when the PDF couldn't be fetched, and "late" when the Mac's reader is still at it after `waitMs`. */
  private async scanText(scan: ManifestEntry): Promise<ScanText | null | "late"> {
    const kept = await this.keptText(scan);
    if (kept !== null) return kept;
    const { text, late } = this.underWay.get(scan.md5) ?? this.begin(scan);
    return Promise.race([text, late]);
  }

  /** The time counts from when the reader is started, so whoever asks for a late one again is told at once. */
  private begin(scan: ManifestEntry): Reading {
    const { waitMs } = this.opts;
    let isLate = (): void => {};
    const late = new Promise<"late">((done) => (isLate = () => done("late")));
    let timer: NodeJS.Timeout | undefined;
    const onMac: MacTextPort["read"] = (path) => {
      if (waitMs !== undefined) timer = setTimeout(isLate, waitMs);
      return this.ports.mac.read(path);
    };
    const text = this.readNow(scan, onMac).finally(() => {
      clearTimeout(timer);
      this.underWay.delete(scan.md5);
    });
    const reading = { text, late };
    this.underWay.set(scan.md5, reading);
    return reading;
  }

  private async readNow(scan: ManifestEntry, onMac: MacTextPort["read"]): Promise<ScanText | null> {
    const { scans, disk } = this.ports;
    let path: string;
    let bytes: Uint8Array | null;
    try {
      path = await scans.localFile(scan);
      bytes = await disk.read(path);
    } catch {
      return null;
    }
    if (bytes === null) return null;
    const own = await pdfTextPages(bytes);
    // A page with no text of its own, such as a scanned slip behind an invoice, is read with the rest.
    const isWhole = own !== null && own.length > 0 && own.every((page) => isUsableText([page]));
    const read: ScanText = isWhole ? { ok: true, from: "pdf", pages: own } : fromMac(await onMac(path));
    // Where the Mac can't, an invoice whose last page is blank still has its own text.
    const best: ScanText = !read.ok && own !== null && isUsableText(own) ? { ok: true, from: "pdf", pages: own } : read;
    const text: ScanText = read.ok || FOR_GOOD.includes(read.why) ? best : { ...best, mayChange: true };
    await this.keepText(scan, text);
    return text;
  }

  private async keepText(scan: ManifestEntry, text: ScanText): Promise<void> {
    if (!text.mayChange) {
      try {
        await this.write(scan, text);
        return;
      } catch {
        // A full disk, say. The text is still good for as long as this lives.
      }
    }
    this.remembered.set(scan.md5, text);
  }

  /** It has its own name only once it is whole. */
  private async write(scan: ManifestEntry, text: ScanText): Promise<void> {
    const { disk } = this.ports;
    const path = textPath(scan);
    const part = await disk.make(path);
    try {
      await disk.write(part, new TextEncoder().encode(asKept(scan, text)));
      await disk.rename(part, path);
    } finally {
      await disk.remove(part).catch(() => undefined);
    }
  }

  private async keptText(scan: ManifestEntry): Promise<ScanText | null> {
    const bytes = await this.ports.disk.read(textPath(scan)).catch(() => null);
    return (bytes && fromKept(scan, bytes)) ?? this.remembered.get(scan.md5) ?? null;
  }
}

function fromMac(read: Awaited<ReturnType<MacTextPort["read"]>>): ScanText {
  return read.ok ? { ok: true, from: "mac", pages: read.pages } : read;
}

// --- The copy on this Mac ---

export const textPath = ({ localPath, md5 }: Pick<ManifestEntry, "localPath" | "md5">): string =>
  join(dirname(localPath), `${md5}.text.json`);

function asKept({ md5 }: ManifestEntry, text: ScanText): string {
  return JSON.stringify({ v: VERSION, sum: sumOf(md5, text), text });
}

/** Null for a copy that is cut off, changed, of other content or of another version. */
function fromKept({ md5 }: ManifestEntry, bytes: Uint8Array): ScanText | null {
  try {
    const { v, sum, text } = JSON.parse(new TextDecoder().decode(bytes)) as { v: number; sum: string; text: ScanText };
    return v === VERSION && sum === sumOf(md5, text) ? text : null;
  } catch {
    return null;
  }
}

const checksum = (of: unknown): string => createHash("sha256").update(JSON.stringify(of)).digest("hex");
const sumOf = (md5: string, text: ScanText): string => checksum([md5, text]);

// --- One receipt of several scans ---

/** Null while a page is missing. With text on any page, a page that has none is no hindrance. */
function textOf(pages: readonly (ScanText | null)[]): ReceiptText | null {
  if (pages.includes(null)) return null;
  const read = pages.filter((page) => page !== null);
  const texts = read.filter((page) => page.ok);
  const mayChange: MayChange = read.some((page) => page.mayChange) ? { mayChange: true } : {};
  if (texts.length === 0) {
    const { why } = read.find((page) => !page.ok)!;
    return { ok: false, why, message: MAC_TEXT_REASONS[why], ...mayChange };
  }
  const from = texts.some((page) => page.from === "mac") ? "mac" : "pdf";
  return { ok: true, from, pages: texts.flatMap((page) => page.pages), ...mayChange };
}

/** The receipt's reading as a text to find its line by; null when none is stored. */
function storedText({ entry, isReadForLine }: OpenReceipt): ReceiptText | null {
  if (entry.read === null || isReadForLine) return null;
  if ("unreadable" in entry.read) return { ok: false, why: "said", message: entry.read.unreadable };
  const { vendor, date, amount, paidBy } = entry.read;
  // How it was paid is said in words, or a vendor called "Bar" would read as cash.
  const paid = paidBy === "transfer" ? "Überweisung" : "Kartenzahlung";
  return { ok: true, from: "stored", pages: [[vendor, date, `Summe ${amount}`, paid].join("\n")] };
}

// --- The bank line ---

/** The years whose exports can have these lines' bookings. */
const yearsOf = (lines: readonly SheetLine[], { today }: FindLineContext) => ({
  first: Math.min(...lines.map((l) => l.booked.year)),
  last: today.year,
});

/** `own` are the caller's lines: what the bank's exports say of a line stays in here (bank-side.ts). */
function possibleLine(
  { line, points, look, reading }: FoundLine<SheetLine>,
  own: ReadonlyMap<string, SheetLine>,
  text: ReceiptText,
  entry: ManifestEntry,
): PossibleLine {
  const stored = text.ok && text.from === "stored" ? (entry.read as RawReading) : null;
  return {
    line: own.get(JSON.stringify(line.subject))!,
    points,
    look,
    reading: stored ?? storable(reading),
    paidCents: reading.paidCents,
  };
}

/** What a stored reading says of the payment: with cash or a personal card there is no bank line to look for. */
function withoutLine(
  { entry, isReadForLine }: OpenReceipt,
  { personalCards }: FindLineContext,
): "cash" | "personal-card" | null {
  const stored = isReadForLine ? null : readingOf(entry);
  if (stored === null) return null;
  if (stored.card !== null && personalCards.includes(stored.card)) return "personal-card";
  return stored.paidBy === "cash" ? "cash" : null;
}

/** A vendor goes into a file's name, which can hold neither / nor _. */
export const storableVendor = (vendor: string): string => vendor.replace(/[/_]+/g, "-");

function storable({ vendor, date, amountCents, kind, paidBy, card }: LineReading): RawReading {
  return {
    vendor: storableVendor(vendor),
    amount: formatMoney(amountCents),
    date: formatDate(date),
    kind,
    paidBy,
    ...(card === null ? {} : { card }),
  };
}
