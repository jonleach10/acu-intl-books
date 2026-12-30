// What a receipt's page is worked out from, on the app's own scans: which of the program's files it is, its reading, its
// pages as pictures, and the bank lines it may be on or is on. The app reaches the scans through here alone.
//
// - It only reads. Neither the Drive it takes nor the one it gives the store has a call that writes.
// - A file is known by the program's folders for this target having listed it, never by its ID alone: Drive would give the
//   account's other files too.
// - The text and the bank line come from `KnownReceipts`, as a run's do, so the two give the same answer.
// - One look serves every receipt. Its caller keeps it for a while: what an action writes is checked on a look of its own.
// - What filing a receipt would do is planned on it too (`forFiling`), and a click looks for itself by what `forClick` gives.

import { CASH_TAB } from "../../shared/cash-book/layout";
import { type DriveTarget, monthFolderPath, receiptsInboxPath, type SpreadsheetTarget } from "../../shared/config";
import type { CalendarDate } from "../../shared/dates";
import type { DriveFile } from "../../shared/google/drive";
import type { ItemLine } from "../../shared/items/line";
import { pdfTextPages } from "../../shared/pdf-text";
import { PlainError } from "../../shared/plain-error";
import type { DrivePorts, Ports } from "../../shared/ports";
import { codeOf } from "../../shared/problem-report/classify";
import type { Program } from "../../shared/program";
import type { FindLineContext } from "../../shared/reading/free/find-line";
import type { MacPagePort, MacTextPort } from "../../shared/reading/mac-text";
import type { PicturePort } from "../../shared/reading/picture";
import { parseMonthTab } from "../../shared/tabs";
import { DOC_KEY_PROPERTY } from "../amazon-receipts/upload";
import { KeptExports } from "../import-bank-statement/kept-exports";
import { type ByHandOn, type Look, lookedYear } from "./by-hand-look";
import { withoutCopies } from "./copies";
import { DriveScanStore, type DriveScanStorePorts } from "./drive-scan-store";
import { type KnownReceipt, KnownReceipts, NOT_FETCHED, type OpenReceipt, openReceipts } from "./known-receipts";
import type { Manifest, ManifestEntry } from "./manifest";
import { combinedAmong } from "./merged-from";
import { isOnCashTab } from "./on-lines";
import type { ScanDisk } from "./scan-disk";
import type { LoadedScans, ScanNoteKind } from "./scans";
import { type ImportRecord, linesIn, type LinesPort, type SheetLine } from "./sheet-lines";
import { contentMark, readStored } from "./stored-scan";

export { NOT_FETCHED, type PossibleLine, STILL_READING } from "./known-receipts";
export { type Reading, readingOf } from "./manifest";
export { COPY_REASON } from "./scans";
export { readImportRecord, type SheetLine } from "./sheet-lines";
export { LATER_VERSION } from "./stored-scan";

/** What reads, draws and keeps the receipts on this Mac. */
export interface ReceiptsOnThisMac {
  /** One for as long as the app runs: its first receipt can be slow. */
  mac: MacTextPort & MacPagePort;
  disk: ScanDisk;
  /** Opens the pictures in emails, for the run that brings in receipts. Without it, it can open none, and says so. */
  pictures?: PicturePort;
  /** How long a page waits for the reader at one file; READER_WAIT_MS when left out. A run waits as long as it takes. */
  waitMs?: number;
}

/**
 * A page takes the reader about half a second (mac-text-program.ts), so this is some twenty of them. The reader itself has
 * longer: after a macOS update its first receipt needs that, and what it finds is there for the next one who asks.
 */
const READER_WAIT_MS = 10_000;

/** This one file couldn't be fetched from Drive. What was read of the others still holds. */
export class ReceiptNotFetched extends PlainError {}

export interface LookedSheet {
  year: number | null;
  target: SpreadsheetTarget;
  sheets: LinesPort;
  /**
   * For a finished year's sheet, the month that is open for changes. A search finds its bank lines and a receipt can be filed
   * on one, but none is suggested. Of the year's folders in Drive only that month's is looked in. After the open years'.
   */
  onlyMonth?: number;
}

export interface ReceiptLookerPorts {
  drive: Pick<DrivePorts, "getFile" | "download" | "findFolders"> & ConstructorParameters<typeof KeptExports>[0];
  /** The open finance sheets, one a year. A null year is the one its newest month tab says. */
  financeSheets: readonly LookedSheet[];
  onMac: ReceiptsOnThisMac;
  now: () => Date;
}

export interface ReceiptLookerOptions {
  program: Program;
  target: DriveTarget;
  /** Where the PDFs are kept on this Mac, with the text read from them. */
  localDir: string;
}

/** What a file in the program's folders is, when it isn't a receipt somebody scanned or sent. */
export type OtherFile =
  | { is: "record"; kind: string }
  /** Several scans of one payment in one PDF. */
  | { is: "combined" }
  | { is: "amazon-invoice" }
  /** A later version of the app wrote what is stored on it. */
  | { is: "later-version" }
  | { is: "other" };

export interface ReceiptFacts {
  /** The receipt's files, in order. The first one names it. */
  files: [string, ...string[]];
  /** The name of the Drive folder it is in. */
  folder: string;
  /** Null for a receipt. */
  other: OtherFile | null;
  /** Its scan; null for a file that isn't one. */
  entry: ManifestEntry | null;
  /** The reading stored on it, and who made it: a `ReadingBy`, or a later version's word. */
  stored: { read: NonNullable<ManifestEntry["read"]>; by: string } | null;
  /** Nobody filed it or set it aside. */
  isOpen: boolean;
  /** Nobody filed it or set it aside, and another receipt is the same file, so it isn't on the list. */
  isSameFile: boolean;
  /** Not all its pages can be found, so a run leaves it out too. Then it isn't read. */
  isPartMissing: boolean;
  /** An open receipt's text and bank line; null for any other. */
  known: Pick<KnownReceipt, "text" | "answer" | "lines"> | null;
  /** The bank line that has it. */
  on: SheetLine | null;
  /** It's on the Cash tab. */
  isOnCash: boolean;
  /** The same, while its file is still in the inbox: a click stopped half way, or somebody linked it by hand. */
  isHalfOnCash: boolean;
}

const PDF = "application/pdf";
const PART_MISSING: readonly ScanNoteKind[] = ["page-unlinked", "pages-missing"];
const ON_A_LINE: readonly ScanNoteKind[] = ["row-outside-month"];

/** One year of a look. */
interface LookedYear {
  year: number;
  sheet: SpreadsheetTarget;
  onlyMonth: number | null;
  store: DriveScanStore;
  loaded: LoadedScans;
  /** Every file the program's folders for the year listed. */
  files: ReadonlyMap<string, DriveFile>;
  /** The folders' names, by ID. */
  folders: ReadonlyMap<string, string>;
  lines: readonly SheetLine[];
  twice: readonly MonthTwice[];
}

/**
 * A month with more than one folder in Drive, which two Macs can make. Only while a newer one holds a file: once
 * somebody has moved them, there is nothing to say.
 */
export interface MonthTwice {
  year: number;
  month: number;
  /** How many there are. */
  folders: number;
}

/** What is kept from one look to the next. */
interface OnMac extends ReceiptsOnThisMac {
  known: KnownReceipts;
  pages: DrawnPages;
  opts: ReceiptLookerOptions;
}

/** What a click brings beside its ports. */
export interface ClickOn extends Pick<ByHandOn, "tool" | "production" | "aliases" | "mergedDir"> {
  ports: Pick<Ports, "openSheets" | "openDrive">;
}

/** Keep one for the app's pages, and look one at a time: it knows the folders' IDs from the first look on. */
export class ReceiptLooker {
  private readonly years: YearReader[];
  private readonly onMac: OnMac;

  constructor(ports: ReceiptLookerPorts, opts: ReceiptLookerOptions) {
    this.years = ports.financeSheets.map((of) => new YearReader(of, ports, opts));
    // Every year's store keeps its PDFs in the one folder, so any of them fetches any scan.
    const localFile: DriveScanStore["localFile"] = (entry) => this.years[0]!.store!.localFile(entry);
    const { onMac, drive } = ports;
    const { waitMs = READER_WAIT_MS } = onMac;
    const known = new KnownReceipts({ scans: { localFile }, ...onMac, bank: new KeptExports(drive, opts) }, { waitMs });
    this.onMac = { ...onMac, known, pages: new DrawnPages(onMac.mac), opts };
  }

  /** `onList` is asked once the sheets are read. It gives the receipts with an open item, by file ID. */
  async look(
    given: Promise<FindLineContext>,
    record: Promise<ImportRecord>,
    onList: () => Promise<ReadonlySet<string>> = async () => new Set(),
  ): Promise<ReceiptLook> {
    const [context, itsRecord, ...years] = await Promise.all([given, record, ...this.years.map((y) => y.read(record))]);
    const look = new ReceiptLook(years, this.onMac, context, itsRecord, await onList());
    // Now, so that no page waits for the bank's exports.
    await look.findLines();
    return look;
  }
}

/** One finance sheet and its year's folders. */
class YearReader {
  store: DriveScanStore | null = null;
  private year = 0;
  private listed: ReturnType<LinesPort["listTabs"]> | null = null;
  private readonly folders = new Map<string, string>();
  /** Each month's folders as they were last found, by their name: the oldest first. */
  private readonly monthFolders = new Map<string, readonly string[]>();
  private files = new Map<string, DriveFile>();

  constructor(
    private readonly of: ReceiptLookerPorts["financeSheets"][number],
    private readonly ports: ReceiptLookerPorts,
    private readonly opts: ReceiptLookerOptions,
  ) {}

  async read(record: Promise<ImportRecord>): Promise<LookedYear> {
    this.listed = null;
    const year = this.of.year ?? newestYear(await this.listTabs()) ?? this.ports.now().getFullYear();
    if (this.store === null || this.year !== year) this.store = this.storeOf(year);
    const { store } = this;
    this.year = year;
    const files = (this.files = new Map());
    const loaded = await store.load();
    // A click tells the store of a folder, which then isn't looked up here.
    for (const [id, name] of store.knownNames()) this.folders.set(id, name);
    // From the same read of the sheet, so the two can't disagree.
    const lines = linesIn(loaded.tabs, this.opts.program, await record);
    const twice = this.monthsTwice();
    const { target: sheet, onlyMonth = null } = this.of;
    return { year, sheet, onlyMonth, store, loaded, files, folders: this.folders, lines, twice };
  }

  private monthsTwice(): MonthTwice[] {
    const { program, target } = this.opts;
    const holding = new Set([...this.files.values()].map((file) => file.parents?.[0]));
    return Array.from({ length: 12 }, (_, i) => i + 1).flatMap((month) => {
      const name = monthFolderPath(program, target, this.year, month).at(-1)!;
      const [, ...newer] = this.monthFolders.get(name) ?? [];
      const isEmptied = !newer.some((id) => holding.has(id));
      return isEmptied ? [] : [{ year: this.year, month, folders: newer.length + 1 }];
    });
  }

  private storeOf(year: number): DriveScanStore {
    const { drive, onMac } = this.ports;
    return new DriveScanStore(
      {
        drive: this.driveFor(year, {
          driveId: drive.driveId,
          findFolder: async (parentId, name) => {
            const id = await drive.findFolder(parentId, name);
            if (id !== null) this.folders.set(id, name);
            return id;
          },
          findFolders: async (parentId, name) => {
            const ids = await drive.findFolders(parentId, name);
            for (const id of ids) this.folders.set(id, name);
            this.monthFolders.set(name, ids);
            return ids;
          },
          listFiles: async (folderId) => {
            const listed = await drive.listFiles(folderId);
            for (const file of listed) this.files.set(file.id, file);
            return listed;
          },
          getFile: (fileId) => drive.getFile(fileId),
          download: (fileId, path) => drive.download(fileId, path),
        }),
        sheets: { listTabs: () => this.listTabs(), readTabs: (titles) => this.of.sheets.readTabs(titles) },
        disk: onMac.disk,
      },
      { program: this.opts.program, target: this.opts.target, year, localDir: this.opts.localDir },
    );
  }

  private driveFor(year: number, drive: StoreDrive): StoreDrive {
    const { onlyMonth } = this.of;
    return onlyMonth === undefined ? drive : monthsDrive(drive, this.opts, { year, month: onlyMonth });
  }

  /** Once for a look: the year is told by them before the store asks. */
  private listTabs(): ReturnType<LinesPort["listTabs"]> {
    return (this.listed ??= this.of.sheets.listTabs());
  }
}

type StoreDrive = DriveScanStorePorts["drive"];

/** Drive as a year's store sees it when of its folders only one month's is to be looked in: no inbox, and no other month. */
function monthsDrive(
  drive: StoreDrive,
  { program, target }: Pick<ReceiptLookerOptions, "program" | "target">,
  { year, month }: { year: number; month: number },
): StoreDrive {
  const inbox = receiptsInboxPath(program, target, year).at(-1)!;
  const its = monthFolderPath(program, target, year, month).at(-1)!;
  return {
    driveId: drive.driveId,
    findFolder: async (parentId, name) => (name === inbox ? null : drive.findFolder(parentId, name)),
    findFolders: async (parentId, name) => (name === its ? drive.findFolders(parentId, name) : []),
    listFiles: (folderId) => drive.listFiles(folderId),
    getFile: (fileId) => drive.getFile(fileId),
    download: (fileId, path) => drive.download(fileId, path),
  };
}

/** A finance sheet's year when nothing else names it: its newest month tab's. */
export function newestYear(tabs: readonly { title: string }[]): number | null {
  const years = tabs.flatMap((t) => parseMonthTab(t.title)?.year ?? []);
  return years.length === 0 ? null : Math.max(...years);
}

/** A picture is a few MB, and the admin goes from one receipt to the next. */
const PICTURES_KEPT = 8;
/** How many pages the Mac draws at once: each starts a program of its own. */
const DRAWN_AT_ONCE = 3;
/** Fewer than all of them, so that one whose pages hang leaves the others a place. */
const OF_ONE_RECEIPT = 2;

/** The pages the Mac drew lately, in memory only, and how many pages each file has. */
class DrawnPages {
  private readonly counts = new Map<string, number>();
  private readonly drawn = new Map<string, Promise<Uint8Array | null>>();
  /** The receipt of each page being drawn, and the pages that wait their turn, each by its receipt's first file. */
  private readonly drawing: string[] = [];
  private readonly waiting: { receipt: string; start: () => void }[] = [];
  /** The receipt in front, as far as it can be told. Its pages go first. */
  front: string | null = null;

  constructor(private readonly mac: MacPagePort) {}

  /** 0 for a file that can't be opened. */
  async count(md5: string, bytes: () => Promise<Uint8Array | null>): Promise<number> {
    const known = this.counts.get(md5);
    if (known !== undefined) return known;
    const read = await bytes();
    const count = (read && (await pdfTextPages(read)))?.length ?? 0;
    this.counts.set(md5, count);
    return count;
  }

  /** Null when the Mac can't draw it. The next one who asks makes it try again. */
  draw(receipt: string, md5: string, path: string, page: number): Promise<Uint8Array | null> {
    const key = `${md5} ${page}`;
    const drawing =
      this.drawn.get(key) ??
      this.inTurn(receipt, () => this.mac.draw(path, page)).then((png) => {
        if (png === null) this.drawn.delete(key);
        return png;
      });
    // The one asked for last goes last.
    this.drawn.delete(key);
    this.drawn.set(key, drawing);
    for (const old of [...this.drawn.keys()].slice(0, -PICTURES_KEPT)) this.drawn.delete(old);
    return drawing;
  }

  private async inTurn<T>(receipt: string, draw: () => Promise<T>): Promise<T> {
    await new Promise<void>((start) => {
      this.waiting.push({ receipt, start });
      this.startNext();
    });
    try {
      return await draw();
    } finally {
      this.drawing.splice(this.drawing.indexOf(receipt), 1);
      this.startNext();
    }
  }

  private startNext(): void {
    if (this.drawing.length >= DRAWN_AT_ONCE) return;
    const may = this.waiting.filter((w) => this.drawing.filter((r) => r === w.receipt).length < OF_ONE_RECEIPT);
    const next = may.find((w) => w.receipt === this.front) ?? may[0];
    if (next === undefined) return;
    this.waiting.splice(this.waiting.indexOf(next), 1);
    this.drawing.push(next.receipt);
    next.start();
  }
}

/** The program's receipts and bank lines as they were read once. */
export class ReceiptLook {
  /** Every bank line of the open finance sheets, and of each month of a finished year that is open for changes. */
  readonly lines: readonly SheetLine[];
  /** Those of the open sheets alone, which a receipt is looked for among. */
  readonly openLines: readonly SheetLine[];
  private readonly yearOf: ReadonlyMap<SheetLine, number>;
  /** By file ID: each open receipt whose text was known when they were judged, all of them together. */
  private judged: Promise<ReadonlyMap<string, KnownReceipt>> | null = null;
  /** The years as a filing is planned from them. */
  private looked: Look["years"] | null = null;
  /** The combined files made of each receipt, by its first page. */
  private readonly combined: Look["combined"];
  /** The receipts left out because another one is the same file, by file ID. */
  private readonly copies: ReadonlySet<string>;
  /** Every listed file's checksum, by its ID. */
  private readonly contents: ByHandOn["contents"];
  /** Every open year's: a receipt in one year's inbox can be on the other's Cash tab. */
  private readonly tabs: LoadedScans["tabs"];

  constructor(
    private readonly years: readonly LookedYear[],
    private readonly onMac: OnMac,
    private readonly context: FindLineContext,
    /** What it was made with, for the next look and a click. */
    readonly record: ImportRecord,
    onList: ReadonlySet<string>,
  ) {
    this.lines = years.flatMap((y) => y.lines);
    // The one array when it can be: what the bank says of its lines is then asked once (`KnownReceipts.readingOn`).
    const openYears = years.filter((y) => y.onlyMonth === null);
    this.openLines = openYears.length === years.length ? this.lines : openYears.flatMap((y) => y.lines);
    this.yearOf = new Map(years.flatMap((y) => y.lines.map((line) => [line, y.year] as const)));
    const files = years.flatMap((y) => [...y.files.values()]);
    this.combined = combinedAmong(files);
    this.contents = new Map(files.flatMap((f) => (f.md5Checksum ? [[f.id, f.md5Checksum] as const] : [])));
    const loads = years.map((y) => y.loaded);
    this.tabs = loads.flatMap((l) => l.tabs);
    const open = loads.flatMap((l) => openReceipts(l.manifest, l));
    this.copies = new Set(withoutCopies(open, loads, onList).copies.map((r) => r.entry.fileId));
  }

  /** The day it was made. */
  get today(): CalendarDate {
    return this.context.today;
  }

  /** The months whose folder is there more than once, of every open year. */
  get monthsTwice(): MonthTwice[] {
    return this.years.flatMap((y) => y.twice);
  }

  /** Whether it is a PDF in the program's folders. */
  has(fileId: string): boolean {
    return this.pdfAt(fileId) !== null;
  }

  /** The year of the finance sheet a line of this look is in. */
  sheetYear(line: SheetLine): number {
    return this.yearOf.get(line)!;
  }

  /**
   * What each receipt that isn't on a line looks like, by its first file's ID; null for one that this Mac hasn't read yet, or
   * that has a page missing.
   */
  async findLines(): Promise<ReadonlyMap<string, Pick<KnownReceipt, "answer" | "lines"> | null>> {
    const judged = await (this.judged ??= this.judge());
    return new Map(this.openBut(ON_A_LINE).map(({ entry: { fileId } }) => [fileId, judged.get(fileId) ?? null]));
  }

  /**
   * The bank line of a receipt whose item is open and whose filing is still to be finished; null for any other. Either a
   * page of it isn't in a month folder yet, since a click stopped half way or somebody linked it by hand: a run leaves that.
   * Or a click stored the reading for its line, and at least its item is left. A click may still be unable to finish it.
   */
  lineToFinish(fileId: string): SheetLine | null {
    for (const year of this.years) {
      const { manifest, readBy } = year.loaded;
      const entry = manifest.entries.find((e) => e.fileId === fileId);
      if (entry === undefined) continue;
      const isLeft = readBy.get(fileId) === "line" || scansWith(entry, manifest).some((page) => page.status === "new");
      return isLeft ? this.lineOf(year, entry) : null;
    }
    return null;
  }

  /** Those on the Cash tab whose file is still in the inbox, by their first file's ID. No click finishes one. */
  halfOnCash(): ReadonlySet<string> {
    const open = this.years.flatMap((year) =>
      openReceipts(year.loaded.manifest, year.loaded).filter(({ entry }) => this.lineOf(year, entry) === null),
    );
    const isOn = ({ pages }: OpenReceipt) =>
      isOnCashTab(
        this.tabs,
        pages.map((page) => page.fileId),
      );
    return new Set(open.filter(isOn).map(({ entry }) => entry.fileId));
  }

  /** The files of the receipt this one belongs to, in order; null for a file that isn't a PDF in the program's folders. */
  filesWith(fileId: string): ReceiptFacts["files"] | null {
    const found = this.pdfAt(fileId);
    if (found === null) return null;
    const { manifest } = found.year.loaded;
    const scan = manifest.entries.find((e) => e.fileId === fileId);
    const [first, ...others] = scan ? scansWith(scan, manifest) : [{ fileId }];
    return [first.fileId, ...others.map((e) => e.fileId)];
  }

  /** Null for a file that isn't a PDF in the program's folders. An open receipt is read now when this Mac hasn't its text. */
  async receipt(fileId: string): Promise<ReceiptFacts | null> {
    const found = this.pdfAt(fileId);
    if (found === null) return null;
    const { year, file } = found;
    const { manifest, notes, readBy } = year.loaded;
    const asked = manifest.entries.find((e) => e.fileId === fileId);
    if (asked === undefined) return this.otherFile(year, file);

    const [entry] = scansWith(asked, manifest);
    const files = this.filesWith(fileId)!;
    const first = year.files.get(entry.fileId)!;
    const { decisions } = readStored(first.properties ?? {}).stored;
    const isNoted = (kinds: readonly ScanNoteKind[]): boolean =>
      notes.some((n) => files.includes(n.fileId) && kinds.includes(n.kind));
    const on = this.lineOf(year, entry);
    // One that a line has already, and that a run broke off before it moved, is filed as far as the admin can tell.
    const isOnCash =
      entry.filed?.tab === CASH_TAB || (on === null && (isNoted(ON_A_LINE) || isOnCashTab(this.tabs, files)));
    const open = openReceipts(manifest, year.loaded).find((r) => r.entry === entry);
    const isSameFile = this.copies.has(entry.fileId);
    const isOpen = open !== undefined && on === null && !isOnCash && !isSameFile;
    const isPartMissing = isNoted(PART_MISSING);
    const hasReading = entry.read !== null && !(isOpen && open.isReadForLine);
    return {
      files,
      folder: folderOf(year, first),
      other: decisions.record === undefined ? null : { is: "record", kind: decisions.record },
      entry,
      stored: hasReading ? { read: entry.read!, by: readBy.get(entry.fileId)! } : null,
      isOpen,
      isSameFile,
      isPartMissing,
      known: isOpen && !isPartMissing ? await this.knownOf(open) : null,
      on,
      isOnCash,
      isHalfOnCash: open !== undefined && on === null && isOnCashTab(this.tabs, files),
    };
  }

  /** The file's bytes, fetched when this Mac hasn't them; null for a file that isn't a PDF in the program's folders. */
  async pdf(fileId: string): Promise<Uint8Array | null> {
    const found = this.pdfAt(fileId);
    if (found === null) return null;
    const bytes = await this.onMac.disk.read(await pathOf(found));
    return bytes !== null && startsAsPdf(bytes) ? bytes : null;
  }

  /**
   * How many pages these files have together; 0 when one can't be opened, since the others alone would mislead, and null
   * when one can't be fetched.
   */
  async pageCount(files: readonly string[]): Promise<number | null> {
    try {
      const counts = await Promise.all(files.map((f) => this.pagesIn(f)));
      return counts.includes(0) ? 0 : counts.reduce((sum, n) => sum + n, 0);
    } catch (err) {
      if (err instanceof ReceiptNotFetched) return null;
      throw err;
    }
  }

  /**
   * A receipt's page as a picture, counted from 1 over all its files. "none" when there is no such page, null when the Mac
   * can't draw it.
   */
  async page(files: readonly string[], number: number): Promise<Uint8Array | "none" | null> {
    const [receipt] = files;
    // The screen asks for the later pages of the receipt in front alone, and for the first one of the next.
    if (number === 2) this.onMac.pages.front = receipt!;
    let before = 0;
    for (const fileId of files) {
      const count = await this.pagesIn(fileId);
      if (number > before && number <= before + count) {
        const found = this.pdfAt(fileId)!;
        return this.onMac.pages.draw(receipt!, found.file.md5Checksum!, await pathOf(found), number - before);
      }
      before += count;
    }
    return "none";
  }

  /**
   * What filing is planned from: this look, with the needs-attention list. It asks Google for nothing. `aliases` are the
   * vendor rules it was made with.
   */
  forFiling(items: readonly ItemLine[], aliases: ByHandOn["aliases"]): Look {
    const { program, target: drive } = this.onMac.opts;
    this.looked ??= this.years.map(({ year, sheet, store, loaded }) =>
      lookedYear({ year, sheet, scans: store }, loaded, program),
    );
    // Nothing is planned here that goes by the day a receipt came in.
    const { contents } = this;
    const on = { program, drive, aliases, receipts: this.onMac.known, arrived: new Map(), contents };
    return { on, today: this.today, known: this.lines, items, years: this.looked, combined: this.combined };
  }

  /**
   * What a click looks and files by: the same years and receipts, on its own ports. Of what this look has read it takes the
   * import record, which only an import changes, and the files' checksums, so that it lists no folder for them. Where the
   * inbox was is only where it begins to look.
   */
  async forClick({ ports, ...click }: ClickOn): Promise<ByHandOn> {
    const { known, disk, opts } = this.onMac;
    const { record, contents } = this;
    const drive = await ports.openDrive();
    const years = this.years.map(({ year, sheet, onlyMonth, store }) => {
      const sheets: LinesPort = {
        listTabs: async () => (await ports.openSheets(sheet)).listTabs(),
        readTabs: async (titles) => (await ports.openSheets(sheet)).readTabs(titles),
      };
      return {
        year,
        sheet,
        scans: store.forClick({
          drive: onlyMonth === null ? drive : monthsDrive(drive, opts, { year, month: onlyMonth }),
          sheets,
          disk,
        }),
      };
    });
    const { program, target } = opts;
    return { ...click, years, record, drive: target, program, receipts: known, arrived: new Map(), contents };
  }

  /** Fetches, reads and draws a receipt for later, so that opening it waits for nothing. It never throws. */
  async warm(fileId: string): Promise<void> {
    try {
      const facts = await this.receipt(fileId);
      if (facts !== null) await this.page(facts.files, 1);
    } catch {
      // Whoever opens the receipt is told.
    }
  }

  private pdfAt(fileId: string): { year: LookedYear; file: DriveFile } | null {
    for (const year of this.years) {
      const file = year.files.get(fileId);
      if (file !== undefined) return file.mimeType === PDF && file.md5Checksum ? { year, file } : null;
    }
    return null;
  }

  private async pagesIn(fileId: string): Promise<number> {
    const found = this.pdfAt(fileId);
    return found === null ? 0 : this.onMac.pages.count(found.file.md5Checksum!, () => this.pdf(fileId));
  }

  private async knownOf(receipt: OpenReceipt): Promise<ReceiptFacts["known"]> {
    const text = await this.onMac.known.read(receipt);
    const { fileId } = receipt.entry;
    let found = (await (this.judged ??= this.judge())).get(fileId);
    // Its text has come since the others were judged.
    if (found === undefined && text.ok) found = (await (this.judged = this.judge())).get(fileId);
    return found ?? { text, answer: null, lines: [] };
  }

  /** The open receipts, each once, that no Cash tab has, but those with one of these notes. */
  private openBut(kinds: readonly ScanNoteKind[]): OpenReceipt[] {
    return this.years.flatMap(({ loaded }) => {
      const { manifest, notes } = loaded;
      const isLeftOut = (fileId: string): boolean =>
        this.copies.has(fileId) || notes.some((n) => n.fileId === fileId && kinds.includes(n.kind));
      return openReceipts(manifest, loaded).filter(({ pages }) => {
        const ids = pages.map((page) => page.fileId);
        return !ids.some(isLeftOut) && !isOnCashTab(this.tabs, ids);
      });
    });
  }

  private async judge(): Promise<ReadonlyMap<string, KnownReceipt>> {
    const named = new Map(this.years.flatMap((y) => [...y.loaded.named]));
    // As a run does: one with a page missing wants no line yet.
    const whole = this.openBut([...PART_MISSING, ...ON_A_LINE]);
    const known = await this.onMac.known.lines(whole, this.openLines, { ...this.context, named });
    return new Map(known.map((k) => [k.receipt.entry.fileId, k]));
  }

  /** The bank line that has the receipt with this first page, itself or the PDF its pages were made into. */
  private lineOf(year: LookedYear, first: ManifestEntry): SheetLine | null {
    const { properties, appProperties } = year.files.get(first.fileId)!;
    // A page that lies in the inbox again isn't filed, and its entry names no combined file. One that a filing never got to
    // move doesn't either, and only the combined file says what it was made of.
    const merged =
      first.filed?.merged?.fileId ?? readStored(properties ?? {}).stored.mergedInto ?? appProperties.mergedInto;
    const made = this.combined.get(first.fileId) ?? [];
    const files = this.filesWith(first.fileId)!;
    return this.lineWith([...files, ...(merged === undefined ? [] : [merged]), ...made.map((c) => c.fileId)]);
  }

  private lineWith(fileIds: readonly string[]): SheetLine | null {
    return this.lines.find((l) => l.receipt !== null && fileIds.includes(l.receipt)) ?? null;
  }

  private otherFile(year: LookedYear, file: DriveFile): ReceiptFacts {
    const { stored, later } = readStored(file.properties ?? {});
    const filed = year.loaded.manifest.entries.find((e) => e.filed?.merged?.fileId === file.id);
    const { reading } = stored;
    // The combined file carries a reading of its own; one made before that did not, and its first page has it.
    const own = reading !== null && reading.content === contentMark(file.md5Checksum!) ? reading : null;
    const first =
      filed?.read == null ? null : { read: filed.read, by: year.loaded.readBy.get(filed.fileId) ?? "before" };
    return {
      files: [file.id],
      folder: folderOf(year, file),
      other: later
        ? { is: "later-version" }
        : stored.decisions.record !== undefined
          ? { is: "record", kind: stored.decisions.record }
          : stored.is === "combined" || filed !== undefined
            ? { is: "combined" }
            : file.appProperties[DOC_KEY_PROPERTY] === undefined
              ? { is: "other" }
              : { is: "amazon-invoice" },
      entry: null,
      stored: own === null ? first : { read: own.read, by: own.by },
      isOpen: false,
      isSameFile: false,
      isPartMissing: false,
      known: null,
      on: this.lineWith([file.id]),
      isOnCash: filed?.filed?.tab === CASH_TAB,
      isHalfOnCash: false,
    };
  }
}

/** The scans of the receipt this one is a page of, its first page's first. */
function scansWith(scan: ManifestEntry, { entries }: Manifest): [ManifestEntry, ...ManifestEntry[]] {
  const first = entries.find((e) => e.parts?.includes(scan.driveName)) ?? scan;
  return [first, ...(first.parts ?? []).map((name) => entries.find((e) => e.driveName === name)!)];
}

/** By what Drive listed, not by what was asked for: the ID becomes a file's name on this Mac. */
async function pathOf({ year, file }: { year: LookedYear; file: DriveFile }): Promise<string> {
  try {
    return await year.store.localFile({ fileId: file.id, md5: file.md5Checksum! });
  } catch (err) {
    // A file that was replaced since it was listed, which the store says in its own words, needs a new look, and so does a
    // sign-in that is over.
    if (err instanceof PlainError || codeOf(err, "failed").code === "google-signed-out") throw err;
    throw new ReceiptNotFetched(NOT_FETCHED, { cause: err });
  }
}

const folderOf = ({ folders }: LookedYear, { parents }: DriveFile): string => folders.get(parents?.[0] ?? "") ?? "";

/** Drive's word for what a file is comes from whoever uploaded it. A few bytes may stand before a PDF's own first ones. */
function startsAsPdf(bytes: Uint8Array): boolean {
  return new TextDecoder("latin1").decode(bytes.subarray(0, 1024)).includes("%PDF-");
}
