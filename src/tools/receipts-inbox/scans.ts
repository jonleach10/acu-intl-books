// The app's scans, worked out from Drive's folders and the finance sheet's rows, in the manifest's shape, so every
// receipts function takes them as it takes the CLI's manifest file. Where a scan lies says what became of it, a row's
// chip says which row it's filed on, and what a person decided and what it reads come with the file. Pure: it reads
// nothing and never throws. What Drive and the sheet can't tell is in the notes. Two things nothing on them shows, so
// they aren't noted: a scan a person moved to a month folder by hand looks like an Amazon invoice, and a combined file
// whose pages are all gone looks like a filed scan.
//
// ScanStore is where the app gets its scans. Types only here; drive-scan-store.ts is the one over Drive.

import { join } from "node:path";
import { CASH_TAB } from "../../shared/cash-book/layout";
import type { CashLine } from "../../shared/cash-book/read";
import type { CalendarDate } from "../../shared/dates";
import type { RowSubject } from "../../shared/items/key";
import type { TabCells } from "../../shared/sheet-cells";
import { type Manifest, type ManifestEntry, validateManifest } from "./manifest";
import type { InboxSheetRow } from "./rows";
import { LATER_VERSION, type ReadingBy, type StoredDecisions } from "./stored-scan";

export type ScanFolder = "inbox" | "month" | "duplicates" | "personal-cards" | "not-business";

/** A row a decision names, 1-based; null when the bank line it was decided for isn't on the sheet any more. */
export interface DecidedRow {
  tab: string;
  row: number | null;
}

/**
 * What was decided about a scan. Another scan is named by its file ID, since a name can change or be used twice; the
 * manifest names it by its Drive name.
 */
export interface ScanDecisions extends Pick<ManifestEntry, "mdr" | "discarded" | "personalCard"> {
  target?: DecidedRow;
  onSheet?: DecidedRow;
  /** On every page but the first: the receipt's first page, and this page's place in it, from 2. */
  partOf?: { fileId: string; place: number };
  /** On the first page: how many pages the receipt has, this one included. */
  pages?: number;
  /** The scan kept instead of this one. */
  duplicateOf?: string;
}

/** One file in the program's receipt folders, as plain values. */
export interface ScanFile {
  fileId: string;
  name: string;
  /** Null for a file Drive gives no checksum, such as a Google Doc. */
  md5: string | null;
  mimeType: string | null;
  folder: ScanFolder;
  /** A later version of the app wrote what is stored on it, so its decisions and its reading aren't known. */
  later: boolean;
  /**
   * Drive says it was filed out of an inbox: `file` tags each scan it moves. A month folder also holds files that
   * never were in one, such as Amazon's invoices, and nothing else tells them apart.
   */
  fromInbox: boolean;
  /** The email and the document in it, from 1, when `pull-email` brought it in. */
  email: { gmailMessageId: string; part: number } | null;
  /** The combined file it is a page of, by file ID. */
  mergedInto: string | null;
  /** On a combined file: the first page of the receipt it was made of, by file ID. */
  mergedFrom?: string;
  /** The day it reached Drive. The manifest has no place for it: here it only puts the scans in order. */
  arrived: CalendarDate | null;
  decisions: ScanDecisions;
  read: ManifestEntry["read"];
}

export interface ScansInput {
  /** Every file in the inbox, the month folders, Duplicates, Personal cards and Not business, in any order. */
  files: readonly ScanFile[];
  /**
   * The month tabs' rows from `readInboxRows`, in the tabs' order. Read them with `forTargets`: a person may file a
   * scan on an Amazon row or on money in, and Amazon's rows come only with it.
   */
  rows: readonly Pick<InboxSheetRow, "tab" | "rowIndex" | "receiptFileId">[];
  /** The Cash tab's lines, from `readCashBook`. */
  cash: readonly Pick<CashLine, "row" | "receiptFileId">[];
  /** Where a scan's PDF is kept on this Mac, as "<file ID>.pdf". */
  localDir: string;
}

/** What support is told about a file, by kind. None of these sentences holds a name or an ID. */
export const SCAN_NOTES = {
  "later-version": LATER_VERSION,
  "not-a-pdf": "In the inbox, but not a PDF",
  "no-row": "In a month folder, but no row that can be read points at it",
  "several-rows": "More than one row points at it: the first is taken",
  "row-outside-month": "A row points at it, but it isn't in a month folder",
  "pages-on-row": "A row points at the file made of its pages, but it isn't in a month folder",
  "no-value": "Set aside without the row, card or reason its folder goes with",
  "page-unlinked": "A page of a receipt that can't be told: it stands alone",
  "pages-missing": "The first page of a receipt whose other pages aren't all there",
  "page-apart": "A page that isn't filed though its receipt is, or the other way round",
  "first-page-unknown": "A page of a combined file, and nothing says which page is first",
  "combined-gone": "The combined file it was filed in isn't in any folder",
  "copy-unlinked": "A copy of a scan that can't be told: it is left out",
  "line-gone": "The bank line it was decided for isn't on the sheet any more",
  "value-dropped": "Something stored on it can't be used, or doesn't fit where it lies",
  "listed-twice": "In two folders at once, so it was being moved: left for the next look",
  "unusable-file": "Its name or its checksum can't be used",
} as const;

export type ScanNoteKind = keyof typeof SCAN_NOTES;

/**
 * One thing Drive and the sheet couldn't tell. A filed scan's name holds its vendor and amount, so only `countNotes`
 * goes into a log or an error.
 */
export interface ScanNote {
  kind: ScanNoteKind;
  fileId: string;
  name: string;
}

export interface ScanPlan {
  /** Passes `validateManifest`. */
  manifest: Manifest;
  /** A file has at most one note of a kind, and can be in the manifest too. */
  notes: ScanNote[];
}

/** Who made each reading, by file ID. */
export type ReadBy = ReadonlyMap<string, ReadingBy>;

/** What a person decided about a scan that the manifest has no place for: its format is the command line's too. */
export type BesideManifest = Pick<StoredDecisions, "difference" | "notLines">;

export type LoadedTab = TabCells & { sheetId: number };

/**
 * The scans of one load, and what a move carries of what is changed in them. They are one thing, because that is compared
 * with the load: another load's manifest would say that whatever the other Mac decided in between was taken back.
 */
export interface LoadedScans extends ScanPlan {
  /** Change its entries in place. A copy of one is refused, since nothing says which load it was made from. */
  manifest: Manifest;
  /** By file ID, only for the scans that have any. Put a new value in to change one: `propertiesOf` then carries it. */
  readonly beside: Map<string, BesideManifest>;
  /** Who made the readings it was loaded with. A reading's note isn't stored, so nothing else tells a free one. */
  readBy: ReadBy;
  /**
   * The bank line stored on each scan as the one it is to be filed on, by file ID, also when it isn't on the sheet any
   * more. An entry's `target` is only the row it was in at the load.
   */
  named: ReadonlyMap<string, RowSubject>;
  /** The day each scan reached Drive, by file ID, for those where it is known. */
  arrived: ReadonlyMap<string, CalendarDate>;
  /** When each scan reached Drive, in milliseconds, by file ID: `arrived` can't tell two of one day apart. */
  cameIn: ReadonlyMap<string, number>;
  /** The contents, as checksums, of the files that need nobody any more, but for copies (`settledContent` in copies.ts). */
  settled: ReadonlySet<string>;
  /** Every file it read, by file ID, for what copies are copies of: that can be in another year's folders. */
  files: ReadonlyMap<string, Pick<ScanFile, "md5" | "folder" | "decisions">>;
  /**
   * The receipt that each scan is set aside as a copy of, by the copy's file ID: put one in and `propertiesOf` carries it.
   * An entry can't name it, since it may be another open year's.
   */
  readonly copyOf: Map<string, KeptScan>;
  /** The finance sheet's month tabs, its Cash tab and its import record, as this load read them: after the folders. */
  tabs: readonly LoadedTab[];
  /**
   * What a scan's move or upload to the folder `to` carries, as folder names from the drive's root, so that a decision and
   * its move are one write. An upload's entry is put in the manifest first. It refuses a file that changed since the load,
   * and a new reading not in `by`. A change of `parts` isn't carried: nothing joins or parts pages yet.
   *
   * Nothing covers the time from here to the move: what the other Mac decides in it is written over, and when that is the
   * same kind of decision nobody is told. So ask just before. Of a receipt with several pages, ask for them all, then file
   * the first page first. Setting one aside moves it last: until then the receipt is open and whole.
   */
  propertiesOf(fileId: string, to: readonly string[], by?: ReadBy): Promise<Record<string, string>>;
  /** Whether Drive has the file as this load left it. */
  isAsLoaded(fileId: string): Promise<boolean>;
}

/** The receipt kept instead of a copy, and the load that has it. */
export interface KeptScan {
  fileId: string;
  in: Pick<LoadedScans, "isAsLoaded">;
}

/** Where the app gets its scans. */
export interface ScanStore {
  /** The years whose folders a load reads. */
  readonly years: readonly number[];
  /** The scans as Drive and the sheet have them now. */
  load(): Promise<LoadedScans>;
  /** The path of the scan's PDF on this Mac, fetched first when it isn't there. */
  localFile(entry: Pick<ManifestEntry, "fileId" | "md5">): Promise<string>;
}

const PDF = "application/pdf";
/** Why a copy is left out when the scan kept can't be named, such as one in another year's folders. */
export const COPY_REASON = "A copy of another scan";
/** Why a copy of a bank line's receipt is left out when the line can't be found. */
const LINE_GONE_REASON = "A copy of a receipt on a bank line that isn't on the sheet any more";

type SetAside = "onSheet" | "personalCard" | "discarded" | "duplicateOf";
const SET_ASIDE: readonly SetAside[] = ["onSheet", "personalCard", "discarded", "duplicateOf"];
/** Whether a file has a mark that sets a scan aside. */
export const isMarkedAside = (decisions: Partial<Record<SetAside, unknown>>): boolean =>
  SET_ASIDE.some((d) => decisions[d] !== undefined);
/** The decisions each folder of scans set aside goes with. */
const FOLDER_VALUES: Partial<Record<ScanFolder, readonly SetAside[]>> = {
  duplicates: ["onSheet", "duplicateOf"],
  "personal-cards": ["personalCard"],
  "not-business": ["discarded"],
};

type AddNote = (kind: ScanNoteKind, file: ScanFile) => void;

/** A file that is a scan, and its entry so far. `copyOf` is the scan kept, while its name isn't known yet. */
interface Scan {
  file: ScanFile;
  entry: ManifestEntry;
  copyOf?: string;
}

/**
 * Every scan and its state. An inbox PDF is new. A month folder's scan is filed on the row that points at it, itself or
 * through its combined file. A scan in the other folders has the decision that put it there. The same files and rows
 * give the same answer whatever order the files come in, so two Macs agree.
 */
export function planScans({ files, rows, cash, localDir }: ScansInput): ScanPlan {
  const notes = new Map<string, ScanNote>();
  const note: AddNote = (kind, { fileId, name }) => {
    notes.set(JSON.stringify([kind, fileId]), { kind, fileId, name });
  };

  const rowsOf = rowsByFile(rows, cash);
  const byId = new Map(files.map((f) => [f.fileId, f]));
  const times = countBy(files, (f) => f.fileId);
  const combined = new Set(files.flatMap((f) => (f.mergedInto === null ? [] : [f.mergedInto])));
  const firstPages = new Set(files.flatMap((f) => (f.decisions.partOf ? [f.decisions.partOf.fileId] : [])));
  /** The first pages of receipts whose combined file is on a row. */
  const onRow = new Set(files.flatMap((f) => (rowsOf.has(f.fileId) ? [f.mergedFrom] : [])));

  const scans: Scan[] = [];
  for (const file of [...files].sort(byArrival)) {
    const { folder } = file;
    if (file.later) {
      note("later-version", file);
      continue;
    }
    if (combined.has(file.fileId) && folder !== "inbox") continue;
    if (times.get(file.fileId)! > 1) {
      note("listed-twice", file);
      continue;
    }
    if (folder === "inbox" && file.mimeType !== PDF) {
      note("not-a-pdf", file);
      continue;
    }
    if (folder === "month" && !file.fromInbox && file.email === null && file.mergedInto === null) continue;

    const own = rowsOf.get(file.fileId) ?? [];
    const pointing = [...own, ...(file.mergedInto === null ? [] : (rowsOf.get(file.mergedInto) ?? []))];
    if (folder !== "month" && pointing.length > 0) note("row-outside-month", file);
    // A filing that stopped before it moved the pages: nothing on them says yet which file they went into.
    else if (folder !== "month" && onRow.has(file.fileId)) note("pages-on-row", file);
    if (folder === "month" && pointing.length === 0) {
      note("no-row", file);
      continue;
    }

    const base = baseEntry(file, localDir, note);
    if (base === null) continue;
    if (folder !== "month") {
      const scan = setAside(base, file, note);
      if (scan !== null) scans.push(scan);
      continue;
    }

    if (pointing.length > 1) note("several-rows", file);
    if (isMarkedAside(file.decisions)) note("value-dropped", file);
    const filed: NonNullable<ManifestEntry["filed"]> = { ...pointing[0]!, name: file.name };
    // Only a receipt's first page names the combined file, and a page doesn't say by itself that it is the first.
    if (own.length === 0 && file.mergedInto !== null && file.decisions.partOf === undefined) {
      const merged = byId.get(file.mergedInto);
      if ((file.decisions.pages ?? 0) < 2 && !firstPages.has(file.fileId)) note("first-page-unknown", file);
      else if (merged === undefined || merged.name.trim() === "") note("combined-gone", file);
      else filed.merged = { fileId: merged.fileId, name: merged.name };
    }
    scans.push({ file, entry: { ...base, status: "filed", filed } });
  }

  linkCopies(scans, note);
  linkPages(scans, note);
  return { manifest: { entries: scans.map((s) => s.entry) }, notes: [...notes.values()] };
}

/** How many notes there are of each kind, in words that are safe in a log. */
export function countNotes(notes: readonly ScanNote[]): [string, number][] {
  const counts = countBy(notes, (n) => n.kind);
  return (Object.keys(SCAN_NOTES) as ScanNoteKind[]).flatMap((kind): [string, number][] =>
    counts.has(kind) ? [[SCAN_NOTES[kind], counts.get(kind)!]] : [],
  );
}

/** The scan as new, with what is stored on it that the manifest takes; null, with a note, when it can't be an entry. */
function baseEntry(file: ScanFile, localDir: string, note: AddNote): ManifestEntry | null {
  let entry = checked({
    fileId: file.fileId,
    driveName: file.name,
    md5: file.md5 ?? "",
    localPath: join(localDir, `${file.fileId}.pdf`),
    status: "new",
    read: null,
  });
  if (entry === null) {
    note("unusable-file", file);
    return null;
  }
  const { target, mdr } = file.decisions;
  if (target?.row === null) note("line-gone", file);
  const stored: Partial<ManifestEntry>[] = [
    { read: file.read },
    ...(target === undefined || target.row === null ? [] : [{ target: { tab: target.tab, row: target.row } }]),
    ...(mdr === undefined ? [] : [{ mdr }]),
    ...(file.email === null ? [] : [{ source: file.email }]),
  ];
  for (const values of stored) {
    const next = checked({ ...entry, ...values });
    if (next === null) note("value-dropped", file);
    else entry = next;
  }
  return entry;
}

/**
 * A scan outside the month folders, with the decision to leave it out, if there is one: its folder's own, else the only
 * one it has. Null when it lies in a folder for scans set aside and nothing says why. A copy of a bank line's receipt
 * stays out when the line is gone: as an open scan it would be filed a second time.
 */
function setAside(base: ManifestEntry, file: ScanFile, note: AddNote): Scan | null {
  const { decisions, folder } = file;
  const wanted = FOLDER_VALUES[folder] ?? [];
  const lineGone = decisions.onSheet?.row === null;
  const stored = SET_ASIDE.filter((d) => decisions[d] !== undefined);
  const usable = stored.filter(
    (d) =>
      d === "duplicateOf" || (d === "onSheet" && lineGone) || checked({ ...base, [d]: decisions[d] } as ManifestEntry),
  );
  const taken = usable.find((d) => wanted.includes(d)) ?? (usable.length === 1 ? usable[0] : undefined);
  if (stored.some((d) => d !== taken)) note("value-dropped", file);
  if (wanted.length > 0 && (taken === undefined || !wanted.includes(taken))) note("no-value", file);
  if (taken === undefined) return wanted.length === 0 ? { file, entry: base } : null;
  if (taken === "duplicateOf") return { file, entry: base, copyOf: decisions.duplicateOf! };
  if (taken === "onSheet" && lineGone) {
    note("line-gone", file);
    return { file, entry: { ...base, discarded: LINE_GONE_REASON } };
  }
  return { file, entry: checked({ ...base, [taken]: decisions[taken] } as ManifestEntry)! };
}

/**
 * Each copy names the scan kept, by its Drive name. When that can't be done, a copy is still left out, with the reason:
 * as an open scan it would be filed a second time.
 */
function linkCopies(scans: readonly Scan[], note: AddNote): void {
  const byId = new Map(scans.map((s) => [s.file.fileId, s]));
  const names = countBy(scans, (s) => s.entry.driveName);
  for (const { file, entry, copyOf } of scans) {
    if (copyOf === undefined) continue;
    const kept = byId.get(copyOf);
    if (
      kept !== undefined &&
      kept.copyOf === undefined &&
      kept.file.decisions.partOf === undefined &&
      names.get(kept.entry.driveName) === 1
    ) {
      entry.duplicateOf = kept.entry.driveName;
    } else {
      entry.discarded = COPY_REASON;
      note("copy-unlinked", file);
    }
  }
}

/**
 * Each receipt's first page names its other pages, by Drive name and in page order. A page whose name another scan has too,
 * as an undo can leave it, has its file ID for a name here: nothing in Drive changes. A page stands alone, with a note,
 * when the manifest can't hold the link: its first page isn't a scan here, is a page itself or is left out with a
 * reason, or its place isn't its own.
 */
function linkPages(scans: readonly Scan[], note: AddNote): void {
  const byId = new Map(scans.map((s) => [s.file.fileId, s]));
  const names = countBy(scans, (s) => s.entry.driveName);
  const pagesOf = new Map<string, { scan: Scan; place: number }[]>();
  /** The first pages that a page with no usable place names. */
  const misplaced = new Set<string>();
  for (const scan of scans) {
    const { partOf } = scan.file.decisions;
    if (partOf === undefined) continue;
    const first = byId.get(partOf.fileId);
    if (first === undefined || first.file.decisions.partOf !== undefined) note("page-unlinked", scan.file);
    else if (!Number.isInteger(partOf.place) || partOf.place < 2) {
      note("page-unlinked", scan.file);
      misplaced.add(partOf.fileId);
    } else pagesOf.set(partOf.fileId, [...(pagesOf.get(partOf.fileId) ?? []), { scan, place: partOf.place }]);
  }

  for (const first of scans) {
    if (first.file.decisions.partOf !== undefined) continue;
    const pages = (pagesOf.get(first.file.fileId) ?? []).sort((a, b) => a.place - b.place);
    const places = countBy(pages, (p) => p.place);
    const linked = pages.filter(({ scan, place }) => {
      const fits = first.entry.discarded === undefined && places.get(place) === 1;
      if (!fits) note("page-unlinked", scan.file);
      else if (names.get(scan.entry.driveName)! > 1) scan.entry.driveName = scan.file.fileId;
      return fits;
    });
    // Whole only when the pages linked are exactly the second to the last: one that couldn't be linked is missing too, or
    // the first page would be filed by itself as the whole receipt.
    const count = first.file.decisions.pages ?? Math.max(1, ...places.keys());
    const whole = linked.length === count - 1 && linked.every(({ place }) => place <= count);
    if (!whole || misplaced.has(first.file.fileId)) note("pages-missing", first.file);
    if (linked.length === 0) continue;
    first.entry.parts = linked.map(({ scan }) => scan.entry.driveName);
    for (const { scan } of linked) {
      if (scan.entry.status !== first.entry.status) note("page-apart", scan.file);
      // A page goes where its receipt goes: it can't be a copy by itself.
      if (scan.entry.duplicateOf === undefined && scan.entry.discarded !== COPY_REASON) continue;
      delete scan.entry.duplicateOf;
      delete scan.entry.discarded;
      note("value-dropped", scan.file);
    }
  }
}

/** Oldest first, then by name and ID. A scan with no known day comes last. */
function byArrival(a: ScanFile, b: ScanFile): number {
  const day = ({ arrived: d }: ScanFile): number =>
    d === null ? Number.MAX_SAFE_INTEGER : (d.year * 100 + d.month) * 100 + d.day;
  return day(a) - day(b) || compareText(a.name, b.name) || compareText(a.fileId, b.fileId);
}

/** By character code, so every Mac sorts alike whatever its language. */
function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function countBy<T, K>(items: readonly T[], keyOf: (item: T) => K): Map<K, number> {
  const counts = new Map<K, number>();
  for (const item of items) counts.set(keyOf(item), (counts.get(keyOf(item)) ?? 0) + 1);
  return counts;
}

/** The rows that point at each file, 1-based: the month tabs' first, then the Cash tab's. */
function rowsByFile(rows: ScansInput["rows"], cash: ScansInput["cash"]): Map<string, { tab: string; row: number }[]> {
  const byFile = new Map<string, { tab: string; row: number }[]>();
  const put = (fileId: string | null, tab: string, row: number): void => {
    if (fileId !== null) byFile.set(fileId, [...(byFile.get(fileId) ?? []), { tab, row }]);
  };
  for (const r of rows) put(r.receiptFileId, r.tab, r.rowIndex + 1);
  for (const l of cash) put(l.receiptFileId, CASH_TAB, l.row);
  return byFile;
}

/** The entry as a load gives it back, by the manifest's own checks; null when they refuse it. Not for its links. */
function checked(entry: ManifestEntry): ManifestEntry | null {
  try {
    return validateManifest({ entries: [entry] }).entries[0]!;
  } catch {
    return null;
  }
}
