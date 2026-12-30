// The app's ScanStore over Drive: it reads the program's receipt folders and the finance sheet into scans, so that either
// Mac opens the same list and carries on, and keeps the scans' PDFs on this Mac. It writes nothing on Drive: what a scan's
// move carries comes from drive-scans.ts. Nothing here logs a line, and no message has a name, an amount or a receipt's
// text in it.

import { createHash } from "node:crypto";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { CASH_TAB } from "../../shared/cash-book/layout";
import { type CashLine, readCashBook } from "../../shared/cash-book/read";
import { type DriveTarget, monthFolderPath, receiptsInboxPath } from "../../shared/config";
import { type CalendarDate, formatDate } from "../../shared/dates";
import type { DriveFile, SharedDrive } from "../../shared/google/drive";
import type { TabInfo } from "../../shared/google/sheets";
import { unlessGone } from "../../shared/google-errors";
import { type BankLineSubject, bankLineSubjects } from "../../shared/items/bank-lines";
import { bankLineKey, type RowSubject } from "../../shared/items/key";
import { PlainError } from "../../shared/plain-error";
import type { SheetsPorts } from "../../shared/ports";
import type { Program } from "../../shared/program";
import { moneyOf } from "../../shared/program-format";
import { parseMonthTab } from "../../shared/tabs";
import { settledContent } from "./copies";
import { DriveScans, type LoadedFile, rowKey } from "./drive-scans";
import { textPath } from "./known-receipts";
import type { ManifestEntry } from "./manifest";
import { firstPageIn } from "./merged-from";
import { type InboxSheetRow, readInboxRows } from "./rows";
import type { ScanDisk } from "./scan-disk";
import {
  type DecidedRow,
  isMarkedAside,
  type KeptScan,
  type LoadedScans,
  type LoadedTab,
  planScans,
  type ScanFile,
  type ScanFolder,
  type ScanStore,
} from "./scans";
import { isLinesTab } from "./sheet-lines";
import { contentMark, readStored, type StoredScan } from "./stored-scan";

/** Beside the inbox: receipts somebody said aren't the program's. */
const NOT_BUSINESS_FOLDER = "Not business";

/** A folder for scans that are set aside. */
export type AsideFolder = Exclude<ScanFolder, "inbox" | "month">;

/** Where each of them is in a year, as folder names from the drive's root. */
export function asideFolders(program: Program, target: DriveTarget, year: number): Record<AsideFolder, string[]> {
  const beside = (path: readonly string[], name: string): string[] => [...path.slice(0, -1), name];
  const inbox = receiptsInboxPath(program, target, year);
  return {
    duplicates: beside(monthFolderPath(program, target, year, 1), program.duplicatesFolder),
    "personal-cards": beside(inbox, program.personalCardsFolder),
    "not-business": beside(inbox, NOT_BUSINESS_FOLDER),
  };
}

export interface DriveScanStorePorts {
  drive: Pick<SharedDrive, "driveId" | "findFolder" | "findFolders" | "listFiles" | "getFile" | "download">;
  sheets: Pick<SheetsPorts, "listTabs" | "readTabs">;
  disk: ScanDisk;
}

export interface DriveScanStoreOptions {
  program: Program;
  /** The real folders, or the test folder. */
  target: DriveTarget;
  /** The year whose folders are read. */
  year: number;
  /** Where the PDFs are kept on this Mac, as "<file ID>.pdf". */
  localDir: string;
}

/** The finance sheet's bank lines, by row and by what a file stores of one. */
interface Lines {
  tabs: LoadedTab[];
  rows: InboxSheetRow[];
  cash: CashLine[];
  /** By `rowKey`. */
  subjects: ReadonlyMap<string, RowSubject>;
  /** By `bankLineKey`. */
  places: ReadonlyMap<string, DecidedRow>;
}

export class DriveScanStore implements ScanStore {
  /** Each folder found so far, by its path. One that isn't there is looked for again: another run may make it. */
  private readonly folders = new Map<string, string>();
  /** What a click told it, and the folders for set-aside scans found so far (`knows`), by path. */
  private readonly known = new Map<string, readonly string[]>();
  /** The inbox's ID as another store knew it, which may be old. */
  private inboxWas: string | null = null;
  /** The store that a click's own came from. */
  private from: DriveScanStore | null = null;
  /** The downloads under way, by file and checksum. */
  private readonly downloads = new Map<string, Promise<string>>();

  constructor(
    private readonly ports: DriveScanStorePorts,
    private readonly opts: DriveScanStoreOptions,
  ) {}

  /**
   * The same scans for one click, on the click's own ports. It looks up every folder itself. Of this store it takes only
   * where the inbox was, to begin there (`loadInbox`).
   */
  forClick(ports: DriveScanStorePorts): DriveScanStore {
    const store = new DriveScanStore(ports, this.opts);
    store.inboxWas = this.folders.get(JSON.stringify(this.receiptFolders()[0]![1])) ?? null;
    store.from = this;
    return store;
  }

  /**
   * Where a folder is, or a month's folders, from a click that has just found or made them: they aren't looked up again. A
   * folder for set-aside scans isn't by the store the click's came from either, whose next look has to read it.
   */
  knows(path: readonly string[], ids: readonly string[]): void {
    this.known.set(JSON.stringify(path), ids);
    if (this.isAside(path)) this.from?.knows(path, ids);
  }

  /** By ID, the names of the folders it knows without looking: whoever saw them through its `drive` alone has not. */
  knownNames(): [id: string, name: string][] {
    return [...this.known].flatMap(([path, ids]) => {
      const name = (JSON.parse(path) as string[]).at(-1)!;
      return ids.map((id): [string, string] => [id, name]);
    });
  }

  private isAside(path: readonly string[]): boolean {
    const { program, target, year } = this.opts;
    return Object.values(asideFolders(program, target, year)).some((p) => isDeepStrictEqual(p, path));
  }

  get years(): readonly number[] {
    return [this.opts.year];
  }

  localFile({ fileId, md5 }: Pick<ManifestEntry, "fileId" | "md5">): Promise<string> {
    const key = `${fileId} ${md5}`;
    const underWay = this.downloads.get(key);
    if (underWay !== undefined) return underWay;
    const fetched = this.fetched(fileId, md5).finally(() => this.downloads.delete(key));
    this.downloads.set(key, fetched);
    return fetched;
  }

  /**
   * A file that no load of an open year listed, such as one in a finished year's folder, for a copy of it to name. Or why it
   * can't be one: it is gone, in the trash or not this account's to open; a later version of the app saved it; or it was
   * set aside itself, maybe as a copy of the very receipt that would name it. It is only read. Take the ID from the sheet,
   * never from a request: Drive gives the account's other files too.
   */
  async fileOutside(fileId: string): Promise<KeptScan | "gone" | "later-version" | "set-aside"> {
    const { drive } = this.ports;
    /** Its content, none for a file with no checksum, such as a Google Doc. Where it lies is no matter: the sheet has its ID. */
    const now = async (
      id: string,
    ): Promise<{ content: string | undefined } | "gone" | "later-version" | "set-aside"> => {
      const file = await unlessGone(() => drive.getFile(id));
      if (file === null || file.trashed) return "gone";
      const { stored, later } = readStored(file.properties ?? {});
      if (later) return "later-version";
      return isMarkedAside(stored.decisions) ? "set-aside" : { content: file.md5Checksum };
    };
    const found = await now(fileId);
    if (typeof found === "string") return found;
    const isAsLoaded = async (id: string): Promise<boolean> => isDeepStrictEqual(await now(id), found);
    return { fileId, in: { isAsLoaded } };
  }

  /** The PDF has its own name only once it is whole, so nobody opens one that is still arriving. */
  private async fetched(fileId: string, md5: string): Promise<string> {
    const { disk, drive } = this.ports;
    const path = join(this.opts.localDir, `${fileId}.pdf`);
    const was = md5Of(await disk.read(path));
    if (was === md5) return path;
    const part = await disk.make(path);
    try {
      await drive.download(fileId, part);
      if (md5Of(await disk.read(part)) !== md5)
        throw new PlainError(
          "The receipt's PDF didn't arrive whole, or it was replaced since the receipts were loaded. Load them again, then try again.",
        );
      await disk.rename(part, path);
      // The text read from the PDF that was here goes where the new one's is kept. It counts as none there, and the new text
      // takes its place. Mostly there is none.
      if (was !== null)
        await disk.rename(textPath({ localPath: path, md5: was }), textPath({ localPath: path, md5 })).catch(() => {});
      return path;
    } finally {
      await disk.remove(part).catch(() => undefined);
    }
  }

  /** The inbox first: a scan filed while the folders are read is then seen twice, which `planScans` notes, not missed. */
  private receiptFolders(): [ScanFolder, string[]][] {
    const { program, target, year } = this.opts;
    const months = this.monthsOf(year);
    const aside = asideFolders(program, target, year);
    return [
      ["inbox", receiptsInboxPath(program, target, year)],
      ...months.map((path): [ScanFolder, string[]] => ["month", path]),
      ["duplicates", aside.duplicates],
      ["personal-cards", aside["personal-cards"]],
      ["not-business", aside["not-business"]],
    ];
  }

  private monthsOf(year: number): string[][] {
    const { program, target } = this.opts;
    return Array.from({ length: 12 }, (_, i) => monthFolderPath(program, target, year, i + 1));
  }

  load(): Promise<LoadedScans> {
    return this.read(this.receiptFolders());
  }

  /** The inbox's scans only. A page or a copy whose receipt is in another folder is noted as unlinked. */
  async loadInbox(): Promise<LoadedScans> {
    const [inbox] = this.receiptFolders();
    const { inboxWas } = this;
    if (inboxWas === null) return this.read([inbox!]);
    // The inbox is looked up by name all the same, beside the reading. When it's another folder by now, or gone, that
    // reading was for nothing.
    const looked = this.folderAt(inbox![1]);
    const early = this.read([inbox!], inboxWas);
    early.catch(() => undefined);
    return (await looked) === inboxWas ? early : this.read([inbox!]);
  }

  /** `inboxAt`: the inbox's ID, when it isn't to be looked up first. */
  private async read(
    [inbox, ...others]: [ScanFolder, string[]][],
    inboxAt: string | null = null,
  ): Promise<LoadedScans> {
    const { drive } = this.ports;
    const list = async ([folder, path]: [ScanFolder, string[]], at: string | null = null) => {
      const ids = at === null ? await this.foldersAt(path) : [at];
      const files = await Promise.all(ids.map((id) => drive.listFiles(id)));
      return files.flat().map((file) => ({ folder, file }));
    };
    // For the inbox alone, which tabs there are is asked for beside it.
    const listing = others.length === 0 ? this.ports.sheets.listTabs() : null;
    listing?.catch(() => undefined);
    const found = await list(inbox!, inboxAt);
    found.push(...(await Promise.all(others.map((of) => list(of)))).flat());
    // The sheet last: filing writes the row and then moves the scan, so a scan seen in a month folder has its row.
    const lines = await this.readLines(await (listing ?? this.ports.sheets.listTabs()));

    const loaded = new Map<string, LoadedFile>();
    const files = found.map(({ folder, file }): ScanFile => {
      const properties = { ...file.properties };
      const { stored, later } = readStored(properties);
      const arrived = dayOf(file.createdTime);
      loaded.set(file.id, { md5: file.md5Checksum, folder: file.parents?.[0], arrived, properties, stored });
      return scanFile(file, folder, stored, later, lines);
    });
    const { rows, cash } = lines;
    const plan = {
      ...planScans({ files, rows, cash, localDir: this.opts.localDir }),
      settled: settledContent({ files, rows, cash }),
      files: new Map(files.map((f) => [f.fileId, f])),
      cameIn: new Map(
        found.flatMap(({ file }) => {
          const time = Date.parse(file.createdTime ?? "");
          return Number.isNaN(time) ? [] : [[file.id, time] as const];
        }),
      ),
    };
    return new DriveScans(plan, loaded, lines, {
      getFile: (fileId) => drive.getFile(fileId),
      foldersAt: (path) => this.foldersAt(path),
    });
  }

  /**
   * The folder at a path, or the folders of a month or for set-aside scans, the oldest first: two Macs can each make one. A
   * month's are looked for each time, but for those a click has just found. Those for set-aside scans are looked for until
   * there is one, and again by each click that needs them. Any other that is there twice is an error.
   */
  private async foldersAt(path: readonly string[]): Promise<readonly string[]> {
    const known = this.known.get(JSON.stringify(path));
    if (known !== undefined) return known;
    const { year } = this.opts;
    // A scan can go on a line of the year beside its own.
    const isMonth = [year - 1, year, year + 1].flatMap((y) => this.monthsOf(y)).some((m) => isDeepStrictEqual(m, path));
    const isAside = this.isAside(path);
    const id = await this.folderAt(isMonth || isAside ? path.slice(0, -1) : path);
    if (id === null) return [];
    if (!isMonth && !isAside) return [id];
    const ids = await this.ports.drive.findFolders(id, path.at(-1)!);
    if (isAside && ids.length > 0) this.knows(path, ids);
    return ids;
  }

  private async folderAt(path: readonly string[]): Promise<string | null> {
    const { drive } = this.ports;
    const known = this.folders.get(JSON.stringify(path));
    if (known !== undefined) return known;
    let id = drive.driveId;
    for (const [i, name] of path.entries()) {
      const key = JSON.stringify(path.slice(0, i + 1));
      const found = this.folders.get(key) ?? (await drive.findFolder(id, name));
      if (found === null) return null;
      this.folders.set(key, found);
      id = found;
    }
    return id;
  }

  private async readLines(all: readonly TabInfo[]): Promise<Lines> {
    const { program } = this.opts;
    const listed = new Map(all.map((t) => [t.title, t.sheetId]));
    // The import record isn't the scans', but goes in the same request: whoever needs it reads the sheet no second time.
    const titles = [...listed.keys()].filter((t) => isLinesTab(t) || t === CASH_TAB);
    const tabs = (await this.ports.sheets.readTabs(titles)).map((t) => ({ ...t, sheetId: listed.get(t.title)! }));
    const rows: InboxSheetRow[] = [];
    const cash: CashLine[] = [];
    const subjects = new Map<string, RowSubject>();
    const places = new Map<string, DecidedRow>();
    for (const { title: tab, cells } of tabs) {
      let lines: readonly BankLineSubject[];
      if (tab === CASH_TAB) {
        cash.push(...readCashBook(cells, program));
        lines = cashSubjects(cash);
      } else if (parseMonthTab(tab) === null) continue;
      else {
        rows.push(...readInboxRows(tab, cells, program.vendorName, { forTargets: true }));
        lines = bankLineSubjects(tab, cells, moneyOf(program));
      }
      for (const { row, subject } of lines) {
        if (subject === null) continue;
        subjects.set(rowKey({ tab, row }), subject);
        places.set(bankLineKey(subject), { tab, row });
      }
    }
    return { tabs, rows, cash, subjects, places };
  }
}

const md5Of = (bytes: Uint8Array | null): string | null =>
  bytes === null ? null : createHash("md5").update(bytes).digest("hex");

/** What `planScans` takes. A reading of other content than the file has now is none; the decisions stay. */
function scanFile(file: DriveFile, folder: ScanFolder, stored: StoredScan, later: boolean, lines: Lines): ScanFile {
  const { gmailMessageId, part, receiptMd5, mergedInto } = file.appProperties;
  const { partOf, pages, duplicateOf, discarded, personalCard, onSheet, target, record } = stored.decisions;
  const rowOf = (subject: RowSubject): DecidedRow =>
    lines.places.get(bankLineKey(subject)) ?? { tab: subject.tab, row: null };
  const tagged = gmailMessageId === undefined ? null : { gmailMessageId, part: Number(part) };
  return {
    fileId: file.id,
    name: file.name,
    md5: file.md5Checksum ?? null,
    mimeType: file.mimeType ?? null,
    folder,
    later,
    // A combined file has the tag too, and never was in an inbox.
    fromInbox: stored.is === null ? receiptMd5 !== undefined : stored.is === "scan",
    email: stored.email ?? tagged,
    mergedInto: stored.mergedInto ?? mergedInto ?? null,
    mergedFrom: firstPageIn(file),
    arrived: dayOf(file.createdTime),
    decisions: {
      ...(partOf ? { partOf } : {}),
      ...(pages === undefined ? {} : { pages }),
      ...(duplicateOf === undefined ? {} : { duplicateOf }),
      ...(discarded === undefined ? {} : { discarded }),
      ...(personalCard === undefined ? {} : { personalCard }),
      ...(onSheet ? { onSheet: rowOf(onSheet) } : {}),
      ...(target ? { target: rowOf(target) } : {}),
      ...(record === "missing-receipt-form" ? { mdr: true as const } : {}),
    },
    read: stored.reading !== null && isOf(stored.reading.content, file) ? stored.reading.read : null,
  };
}

/** Whether this mark is of the content the file has now. */
const isOf = (content: string, { md5Checksum }: DriveFile): boolean =>
  md5Checksum !== undefined && contentMark(md5Checksum) === content;

/** The day in UTC, so that two Macs agree whatever their clocks say. */
function dayOf(time: string | undefined): CalendarDate | null {
  const at = new Date(time ?? NaN);
  if (Number.isNaN(at.getTime())) return null;
  return { year: at.getUTCFullYear(), month: at.getUTCMonth() + 1, day: at.getUTCDate() };
}

/** The Cash tab's lines as a file names one: like a bank line, by its place among the lines of its date and amount. */
function cashSubjects(lines: readonly CashLine[]): BankLineSubject[] {
  const seen = new Map<string, number>();
  return lines.map(({ row, date, cents }) => {
    if (date === null) return { row, subject: null };
    const equal = `${formatDate(date)}|${cents}`;
    const place = (seen.get(equal) ?? 0) + 1;
    seen.set(equal, place);
    return { row, subject: { type: "row", tab: CASH_TAB, date, cents, place } };
  });
}
