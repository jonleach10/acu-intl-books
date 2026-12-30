// The receipts-inbox `file` run: matches each read scan in the manifest to its bank row, writes the chip
// into the sheet, then moves the scan from the inbox to its month folder under the standard name. The
// file keeps its Drive id, so the chip points at the scan that was uploaded. All I/O goes through the
// ports, so tests drive it with fakes; the matching, naming and sheet-planning rules live in match.ts,
// naming.ts and sheet-writes.ts. Which row a scan files on is the auto-file rule (auto-file.ts): the
// import record is read (never written) for the bank's purchase dates, from the reader the caller hands over or else
// from the finance sheet's Import ledger tab, when there is one. A scan that is
// not certain stays in the inbox and is reported. Nothing moves out of the inbox but a filing: a scan with no open row whose one filled row (amount, date window, vendor) already has a receipt is
// listed as a possible copy, naming that row, and a receipt paid with a personal card as "Personal card?";
// a person settles each (moveOutOfInbox, move-out.ts, is the move a person's action makes). A receipt paid
// in cash is listed under Paid in cash. A Missing Receipt Form (`mdr`) keeps its "_MDR" name and adds
// "Missing Receipt Form" after the row's Details.
//
// With `recover`, which only the app's step gives, what is on the sheet counts as filed when Google fails part-way. The
// months written before a failed one keep their receipts, the failed month's rows are looked at again, and a scan that
// couldn't be moved is moved by the next run, which knows it by the row that points at it (on-row.ts). The command line does
// none of this: a write that fails leaves every receipt of the run to the next one.

import { monthFolderPath, receiptsInboxPath } from "../../shared/config";
import { compareDates, formatDate } from "../../shared/dates";
import { bankLineSubjects } from "../../shared/items/bank-lines";
import { bankLineKey, type RowSubject } from "../../shared/items/key";
import { formatMoney } from "../../shared/money";
import { moneyOf } from "../../shared/program-format";
import type { CellInfo } from "../../shared/sheet-cells";
import type { Program } from "../../shared/program";
import { parseMonthTab } from "../../shared/tabs";
import { mdrBaseName, receiptBaseName, resolveNames } from "../amazon-receipts/naming";
import { checkLiveTargets, type LiveTargets } from "../amazon-receipts/sheet-rows";
import {
  driveFileUrl,
  type RowOutcome,
  type RowToWrite,
  type SheetsPort,
  writeSheetUpdates,
} from "../amazon-receipts/sheet-writes";
import { filesIn, findMonthFolders } from "../amazon-receipts/upload";
import type { SharedDrive, UploadOptions } from "../../shared/google/drive";
import type { AliasTable } from "../import-bank-statement/aliases";
import { LEDGER_TAB, type LedgerRow, readLedger } from "../import-bank-statement/ledger";
import { autoFile, type AutoFileReceipt } from "./auto-file";
import { listInboxes } from "./inboxes";
import { type InboxRow, type MatchHow, matchReceipts, type NeedsYouReason, vendorsAgree, windowOf } from "./match";
import { type LeftOnRow, type Manifest, type ManifestEntry, type Reading, readingOf } from "./manifest";
import type { MergedPdf } from "./merge";
import { lineFitsForm, MDR_NOTE } from "./mdr";
import { namesRow, type OnItsRow, receiptsOnTheirRow } from "./on-row";
import { NO_RECEIPT } from "../../shared/no-receipt";
import { type InboxSheetRow, readInboxRows } from "./rows";
import { type ChangeKeys, NO_KEYS } from "../../shared/write-path/changes";

/** Next to the inbox: receipts paid with a personal card, kept and never emptied with Duplicates. */
export const PERSONAL_FOLDER = "Personal cards";

export type InboxDrivePort = Pick<
  SharedDrive,
  "driveId" | "findFolder" | "findFolders" | "createFolder" | "listFiles" | "moveFile" | "upload"
>;

export interface InboxRunPorts {
  sheets: SheetsPort;
  drive: InboxDrivePort;
  /**
   * The import record's cells, where it isn't in the finance sheet: from go-live it is in the tool spreadsheet, one
   * for every year. Absent: the finance sheet's own tab.
   */
  importRecord?: () => Promise<CellInfo[][]>;
  /** merge.ts mergePdfs: the scans of one payment into one local PDF. */
  mergePdfs: (paths: readonly string[], outPath: string) => Promise<MergedPdf>;
  log: (line: string) => void;
  /** Groups each filing's writes into one Change in the log; none when the run isn't logged. */
  keys?: ChangeKeys;
  /**
   * The run lock's: asked before each combined file goes up and before each tab. Once true, no new payment is begun: one
   * whose combined file is up still gets its row, and a scan whose row is written still moves. The others stay in the inbox.
   */
  shouldStop?: () => boolean;
}

/** A filing's Why in the log, from the rule that placed it. */
export function filingWhy(how: MatchHow, mdr: boolean): string {
  if (mdr) return "Filed: a Missing Receipt Form for the row it names";
  if (how === "target") return "Filed: the row named for it";
  if (how === "vendor") return "Filed: the one open row with its amount and vendor";
  if (how === "purchase-date") return "Filed: the one open row bought on the receipt's date";
  if (how === "twin") return "Filed: twin receipts, one to each row";
  return "Filed: the one open row with its amount";
}

export interface InboxRunOptions {
  dryRun: boolean;
  manifest: Manifest;
  aliases: AliasTable;
  /**
   * The program: its vendorName (those rows belong to amazon-receipts), its personalCards (a receipt paid with
   * one is never filed by itself; it is listed as "Personal card?"), and the folder names of its month folders
   * and inbox.
   */
  program: Program;
  /** The years whose receipts inboxes are filed from. */
  years: readonly number[];
  /** Where combined PDFs are written locally, one per group, named by the main scan's file id. */
  mergedDir: string;
  targets: LiveTargets;
  /**
   * undoneKey(fileId, row) of each filing an undo took back: never filed there again; or undoneKey(fileId), to keep the
   * scan off every row. Empty by default.
   */
  undone?: ReadonlySet<string>;
  /** File IDs of the scans that file by themselves only on a row of their own vendor. None by default. */
  vendorMustAgree?: ReadonlySet<string>;
  /**
   * The scans this run is about, by file ID, a group by its main scan's; every scan by default. The others are neither
   * filed nor told of, but still count as wanting their rows, so a row two receipts want still goes to a person.
   */
  only?: ReadonlySet<string>;
  /**
   * Files what it can when Google fails part-way, and finishes what an earlier run left: a scan that a row points at is
   * moved out of the inbox (`receiptsToMove`), also one a person linked to a row it fits. Off by default, and the command
   * line never gives it: `file` does there what it always did, after a failure too.
   */
  recover?: boolean;
  /**
   * The bank line a person named for each scan, by file ID. With it nothing files by itself: a scan files on its named line
   * alone, found on the sheet as this run reads it, since rows move. One whose line is gone goes to a person as
   * `line-gone`, and one with no name whose line the filing rule can tell as `confirm?`. Only the app's step gives it. By
   * default a scan files as the rule says, or on its `target`.
   */
  named?: ReadonlyMap<string, RowSubject>;
  /**
   * What a named row's Details get for a receipt of another amount, by the main scan's file ID, after any text already
   * there. By default the two amounts, and only in an empty cell.
   */
  notes?: ReadonlyMap<string, string>;
  /**
   * What a combined file's upload carries beside its checksum, and the ID it gets, from its main scan. `folder` is the
   * month folder's path from the drive's root. Nothing by default.
   */
  mergedProperties?: (
    main: ManifestEntry,
    combined: { md5: string; folder: readonly string[] },
  ) => Promise<Pick<UploadOptions, "id" | "properties" | "appProperties">>;
  /**
   * The public properties a scan's move to the month folder `folder` sets. Asked for all of a receipt's scans before
   * anything of it is written, and again just before the first of them moves: when it throws for one, the receipt isn't put
   * on its row, or none moves. Nothing by default.
   */
  movedProperties?: (scan: ManifestEntry, folder: readonly string[]) => Promise<Record<string, string>>;
}

export type NeedsYouKind =
  | NeedsYouReason
  /** Paid with a card in personalCards: never filed by itself. */
  | "personal-card?"
  /** No open row, and one filled row of its amount, date window and vendor: that row is the candidate. */
  | "copy?"
  /** Only with `named`: the rule can tell its row, and nobody has named it. */
  | "confirm?"
  /** Only with `named`: the row a person named isn't on the sheet any more. */
  | "line-gone"
  | "rescan?"
  | "duplicate"
  | "unreadable"
  | "unread"
  | "part-unread"
  | "not-a-pdf"
  | "sheet-skip"
  | "error";

export interface NeedsYouItem {
  kind: NeedsYouKind;
  fileId: string;
  driveName: string;
  reading: Reading | null;
  /** The rows to choose from, for the kinds that have some. */
  candidates: InboxSheetRow[];
  /**
   * The bank lines it names, by tab, date, amount and place, never by row number: its candidates, or for a duplicate
   * the filled rows whose receipt has the same content. A row whose date or amount can't be read is left out.
   */
  lines: RowSubject[];
  message: string;
  /** Only with `recover`: its row has the receipt, only moving this scan failed, and the next run moves it. */
  onlyMoveFailed?: true;
}

/** A receipt that was on its row already, whose scans left the inbox now: an earlier run couldn't move them. */
export interface FinishedItem {
  /** Of the scan, or of a group's main scan. */
  fileId: string;
  row: InboxSheetRow;
  /** The scans moved, each under its name in the month folder. */
  scans: { fileId: string; driveName: string; name: string }[];
}

export interface FiledItem {
  /** Of the scan, or of a group's main scan. */
  fileId: string;
  driveName: string;
  reading: Reading;
  row: InboxSheetRow;
  how: MatchHow;
  /** The standard name in the month folder: of the scan, or of the combined file for several scans. */
  name: string;
  receipt: "chip" | "hyperlink";
  note: string | null;
  noteNotWritten: { note: string; found: string } | null;
  /** Several scans of one payment: each filed under its own name, main scan first; empty for one scan. */
  scans: { fileId: string; driveName: string; name: string }[];
  /** Pages in the combined file; null for one scan. */
  pages: number | null;
}

export interface WaitingItem {
  fileId: string;
  driveName: string;
  reading: Reading;
}

/** A receipt paid in cash: never filed by itself; it files once a person names its row. */
export interface CashItem {
  fileId: string;
  driveName: string;
  reading: Reading;
}

export interface DuplicateItem {
  driveName: string;
  /** The scan kept instead. */
  keptAs: string;
}

export interface DiscardedItem {
  driveName: string;
  /** The manifest's `discarded` reason. */
  reason: string;
}

/**
 * On the test Drive folder only: a waiting entry (or a part of its group) whose file is not in the test inbox.
 * A run on the test copy may file from a copy of production's manifest, whose waiting scans are in production's
 * inbox, so this is counted, not raised. On production the same entry is a Needs you error.
 */
export interface NotInTestInboxItem {
  driveName: string;
  /** The file not in the inbox: the entry's own, or the part of its group that is missing. */
  missing: string;
}

export interface InboxRunResult {
  dryRun: boolean;
  /** The manifest with the filed entries marked; unchanged in a dry run. */
  manifest: Manifest;
  /** The file IDs in every inbox the run read, as listed before any move. */
  inbox: string[];
  filed: FiledItem[];
  /** Not in `filed`: the run that wrote their rows, or a person, put them there. None without `recover`. */
  finished: FinishedItem[];
  needsYou: NeedsYouItem[];
  waiting: WaitingItem[];
  /** Paid in cash, with no row a person named: left in the inbox. */
  cash: CashItem[];
  /** Scans marked duplicateOf in the manifest: left in the inbox, never filed. */
  duplicates: DuplicateItem[];
  /** Scans marked discarded in the manifest: left in the inbox, never filed. */
  discarded: DiscardedItem[];
  /** Waiting entries whose file is not in the test inbox; null on the production Drive target, where each is an error. */
  notInTestInbox: NotInTestInboxItem[] | null;
  /** Rows with no receipt after this run, not Amazon and not a row that needs none. */
  stillWithoutReceipt: InboxSheetRow[];
  problems: string[];
  /** Where the bank's purchase dates came from, for the report: the Import ledger tab, or why there were none. */
  ledgerNote: string;
  counts: {
    filed: number;
    waiting: number;
    cash: number;
    alreadyFiled: number;
    needsYou: Partial<Record<NeedsYouKind, number>>;
    /** 0 on the production Drive target. */
    notInTestInbox: number;
    problems: number;
  };
}

const PDF = "application/pdf";

interface Part {
  entry: ManifestEntry;
  reading: Reading;
}

interface Matched {
  entry: ManifestEntry;
  reading: Reading;
  row: InboxSheetRow;
  how: FiledItem["how"];
  baseName: string;
  folder: string[];
  name: string;
  /** The other scans of a group; empty for one scan. */
  parts: Part[];
  /** For a group, each scan's own name, main scan first; empty for one scan. */
  scanNames: string[];
}

export async function runFile(ports: InboxRunPorts, opts: InboxRunOptions): Promise<InboxRunResult> {
  const { sheets, drive, log } = ports;
  const keys = ports.keys ?? NO_KEYS;
  const { program } = opts;
  checkLiveTargets(opts.targets, opts.dryRun);
  const folderPath = (year: number, month: number): string[] =>
    monthFolderPath(program, opts.targets.drive, year, month);
  /** All that lies in a month, also when it has two folders: a copy or a name counts in either. */
  const filesOf = async (folder: readonly string[]) => filesIn(drive, await findMonthFolders(drive, folder, false));
  const inboxPaths = opts.years.map((year) => receiptsInboxPath(program, opts.targets.drive, year));
  if (opts.dryRun && (opts.targets.sheet.isProduction || opts.targets.drive.isProduction)) {
    log("Warning: dry run against PRODUCTION. Nothing is written.");
  }

  const manifest: Manifest = structuredClone(opts.manifest);
  /** Each month tab row's bank line, as a needs-attention item names it. */
  const lineAt = new Map<string, RowSubject>();
  const linesOf = (rows: readonly InboxSheetRow[]): RowSubject[] => rows.flatMap((r) => lineAt.get(rowKey(r)) ?? []);
  const needs: { order: number; item: NeedsYouItem }[] = [];
  const need = (
    order: number,
    kind: NeedsYouKind,
    { fileId, driveName }: { fileId: string; driveName: string },
    extra: Partial<NeedsYouItem> = {},
  ): void => {
    const lines = linesOf(extra.candidates ?? []);
    needs.push({
      order,
      item: { kind, fileId, driveName, reading: null, candidates: [], lines, message: "", ...extra },
    });
  };
  const waiting: WaitingItem[] = [];
  const cash: CashItem[] = [];
  const problems: string[] = [];
  const isAsked = (fileId: string): boolean => opts.only?.has(fileId) ?? true;

  // 1. The sheet, and the Import ledger, read only, for the bank's purchase dates.
  const allRows: InboxSheetRow[] = [];
  const tabs = await sheets.listTabs();
  const monthTabs = tabs.filter((t) => parseMonthTab(t.title));
  for (const tab of monthTabs) {
    const cells = await sheets.readCells(tab.title);
    allRows.push(...readInboxRows(tab.title, cells, program.vendorName, { forTargets: true }));
    for (const { row, subject } of bankLineSubjects(tab.title, cells, moneyOf(program)))
      if (subject) lineAt.set(rowKey({ tab: tab.title, rowIndex: row - 1 }), subject);
  }
  const rowAt = new Map(allRows.map((r) => [rowKey(r), r]));
  const lineGone = new Set<string>();
  if (opts.named) {
    const rowOfLine = new Map([...lineAt].map(([key, line]) => [bankLineKey(line), rowAt.get(key)]));
    for (const entry of manifest.entries) {
      const line = opts.named.get(entry.fileId);
      if (line === undefined) continue;
      const row = rowOfLine.get(bankLineKey(line));
      if (row) entry.target = { tab: row.tab, row: row.rowIndex + 1 };
      else {
        delete entry.target;
        lineGone.add(entry.fileId);
      }
    }
  }
  const ledger = ports.importRecord
    ? await handedLedger(ports.importRecord)
    : tabs.some((t) => t.title === LEDGER_TAB)
      ? await ledgerOf(() => sheets.readCells(LEDGER_TAB), `${LEDGER_TAB} tab`)
      : { rows: null, note: `No ${LEDGER_TAB} tab. ${NO_TIE_BROKEN}` };

  // 2. The inboxes: what is in them, and what is not a PDF. Each file by the inbox it is in, which its move leaves.
  const inboxes = await listInboxes(drive, inboxPaths);
  const inboxFiles = inboxes.flatMap((inbox) => inbox.files);
  const inInbox = new Map(inboxes.flatMap((inbox) => inbox.files.map((f) => [f.id, inbox.id])));
  log(`Inbox: ${inboxFiles.length} files; manifest: ${manifest.entries.length} entries`);

  // 3. The entries to match: a group by its main scan, which needs every part read and in the inbox.
  // Parts are filed with their main scan; duplicates are left out, and so, with `recover`, is a receipt on its row already.
  const toMove = opts.recover
    ? await receiptsToMove(drive, manifest.entries, allRows, (id) => inInbox.has(id), opts)
    : [];
  const onRow = new Map(toMove.map((on) => [on.entry, on]));
  // What an earlier run wrote on a scan that isn't on that row any more would vouch for a later link.
  const stillLeft = new Set(toMove.flatMap((on) => on.left));
  if (!opts.dryRun) for (const e of manifest.entries) if (!stillLeft.has(e)) delete e.left;
  const byName = new Map(manifest.entries.map((e) => [e.driveName, e]));
  const isPart = new Set(manifest.entries.flatMap((e) => e.parts ?? []));
  const duplicates: DuplicateItem[] = [];
  const discarded: DiscardedItem[] = [];
  const notInTestInbox: NotInTestInboxItem[] | null = opts.targets.drive.isProduction ? null : [];
  const readable: { order: number; entry: ManifestEntry; reading: Reading; parts: Part[] }[] = [];
  /** Whether the loop below takes the entry to match: all its pages new, read and in the inbox, and none set aside. */
  const couldFile = (entry: ManifestEntry): boolean =>
    entry.duplicateOf === undefined &&
    entry.discarded === undefined &&
    [entry, ...(entry.parts ?? []).map((name) => byName.get(name)!)].every(
      (page) => page.status === "new" && inInbox.has(page.fileId) && readingOf(page) !== null,
    );
  manifest.entries.forEach((entry, order) => {
    if (
      entry.status === "filed" ||
      entry.onSheet !== undefined ||
      entry.personalCard !== undefined ||
      isPart.has(entry.driveName) ||
      onRow.has(entry)
    )
      return;
    if (!isAsked(entry.fileId) && !couldFile(entry)) return;
    if (entry.duplicateOf !== undefined) {
      duplicates.push({ driveName: entry.driveName, keptAs: entry.duplicateOf });
    } else if (entry.discarded !== undefined) {
      discarded.push({ driveName: entry.driveName, reason: entry.discarded });
    } else if (!inInbox.has(entry.fileId)) {
      // On the test Drive folder, a part filed already is still an error, as it is below when the main scan is there.
      const filedPart = notInTestInbox
        ? (entry.parts ?? []).find((name) => byName.get(name)?.status === "filed")
        : undefined;
      if (filedPart)
        need(order, "error", entry, {
          reading: readingOf(entry),
          message: `Part ${filedPart} is not in the inbox folder any more`,
        });
      else if (notInTestInbox) notInTestInbox.push({ driveName: entry.driveName, missing: entry.driveName });
      else need(order, "error", entry, { message: "The file is not in the inbox folder any more" });
    } else if (entry.read === null) {
      need(order, "unread", entry, { message: "Not read yet: fill in `read` in the manifest" });
    } else if ("unreadable" in entry.read) {
      need(order, "unreadable", entry, { message: entry.read.unreadable });
    } else {
      const reading = readingOf(entry)!;
      const parts = (entry.parts ?? []).map((name) => byName.get(name)!);
      // A part filed already is an error on either target; a part only missing from the test inbox is counted.
      const missing = parts.find((p) => p.status === "filed" || (!inInbox.has(p.fileId) && !notInTestInbox));
      const notInTest = notInTestInbox ? parts.find((p) => !inInbox.has(p.fileId)) : undefined;
      const unread = parts.find((p) => readingOf(p) === null);
      if (missing) {
        need(order, "error", entry, {
          reading,
          message: `Part ${missing.driveName} is not in the inbox folder any more`,
        });
      } else if (notInTest) {
        notInTestInbox!.push({ driveName: entry.driveName, missing: notInTest.driveName });
      } else if (unread) {
        need(order, "part-unread", entry, {
          reading,
          message: `Part ${unread.driveName} has no reading: fill in its \`read\` in the manifest`,
        });
      } else {
        readable.push({ order, entry, reading, parts: parts.map((p) => ({ entry: p, reading: readingOf(p)! })) });
      }
    }
  });

  /**
   * Moves a receipt's scans to its row's month folder, each under its name, and marks each as filed; gives those that
   * moved. One that can't be moved is told of. With `recover` its entry says which row it is on, and a folder that can't be
   * found or made is a move that failed; without, that throws.
   */
  const moveScans = async (
    m: { order: number; entry: ManifestEntry; reading: Reading | null; row: InboxSheetRow; folder: string[] },
    scans: readonly { entry: ManifestEntry; name: string }[],
    combined: { fileId: string; name: string } | null,
  ): Promise<{ entry: ManifestEntry; name: string }[]> => {
    const moved: { entry: ManifestEntry; name: string }[] = [];
    const mergedOf = (s: { entry: ManifestEntry }) => (s.entry === m.entry && combined ? { merged: combined } : {});
    const notMoved = (s: { entry: ManifestEntry; name: string }, err: unknown): void => {
      const why = err instanceof Error ? err.message : String(err);
      problems.push(
        `${s.entry.driveName}: the receipt is in ${m.row.tab} row ${m.row.rowIndex + 1} but moving the file failed (${why}). Move it to ${m.folder.join(" / ")} and rename it ${s.name} by hand.`,
      );
      need(m.order, "error", s.entry, {
        reading: m.reading,
        candidates: [m.row],
        message: `Moving the file failed: ${why}`,
        ...(opts.recover ? { onlyMoveFailed: true } : {}),
      });
      if (opts.recover) s.entry.left = { ...leftOn(m.row), ...mergedOf(s) };
    };
    let folderId = opts.recover ? undefined : (await findMonthFolders(drive, m.folder, true))[0];
    const carried = new Map<ManifestEntry, Record<string, string>>();
    try {
      if (opts.movedProperties)
        for (const { entry } of scans) carried.set(entry, await opts.movedProperties(entry, m.folder));
    } catch (err) {
      for (const s of scans) notMoved(s, err);
      return moved;
    }
    for (const s of scans) {
      const properties = carried.get(s.entry);
      try {
        folderId ??= (await findMonthFolders(drive, m.folder, true))[0]!;
        await drive.moveFile(s.entry.fileId, {
          from: inInbox.get(s.entry.fileId)!,
          to: folderId,
          name: s.name,
          appProperties: { receiptMd5: s.entry.md5, ...(combined ? { mergedInto: combined.fileId } : {}) },
          ...(properties ? { properties } : {}),
        });
      } catch (err) {
        notMoved(s, err);
        continue;
      }
      s.entry.status = "filed";
      s.entry.filed = { tab: m.row.tab, row: m.row.rowIndex + 1, name: s.name, ...mergedOf(s) };
      delete s.entry.left;
      moved.push(s);
    }
    return moved;
  };

  // Receipts on their row already: only their scans are moved, before the month folders are read for the rest.
  const finished: FinishedItem[] = [];
  /** The row each of them is on, by its main scan. */
  const finishedOn = new Map<ManifestEntry, InboxSheetRow>();
  /** The names they take in each month folder, by its path: a dry run moves nothing, so the folder doesn't show them. */
  const wouldTake = new Map<string, string[]>();
  const namesIn = (folder: readonly string[], existing: readonly { name: string }[]): string[] => [
    ...existing.map((f) => f.name),
    ...(wouldTake.get(folder.join("/")) ?? []),
  ];
  for (const on of onRow.values()) {
    if (!isAsked(on.entry.fileId)) continue;
    if (!opts.dryRun && ports.shouldStop?.()) break;
    const order = manifest.entries.indexOf(on.entry);
    const reading = readingOf(on.entry);
    const [row] = on.rows as [InboxSheetRow];
    const cant = (message: string): void =>
      need(order, "error", on.entry, { reading, candidates: on.rows, message: `${message}, so its scan wasn't moved` });
    if (on.rows.length > 1) {
      cant("More than one row points at this receipt");
      continue;
    }
    if (row.date === null || row.amountCents === 0) {
      cant("This row points at the receipt, but its date or amount can't be read");
      continue;
    }
    // The number a person named before the run that wrote the row may be another row's by now; one named since is theirs.
    const { target, left } = on.entry;
    if (target && !namesRow(target, row) && !(left?.tab === target.tab && left.row === target.row))
      problems.push(
        `${on.entry.driveName}: an earlier run put this receipt in ${row.tab} row ${row.rowIndex + 1}, so the row named for it since, ${target.tab} row ${target.row}, wasn't used. If it belongs there, move it by hand.`,
      );
    const folder = folderPath(row.date.year, row.date.month);
    let names: string[];
    try {
      const existing = namesIn(folder, await filesOf(folder));
      names = resolveNames(
        on.left.map((page) => scanName(on, page, row)),
        existing,
      );
    } catch (err) {
      cant(`The month folder can't be read (${err instanceof Error ? err.message : String(err)})`);
      continue;
    }
    const scans = on.left.map((entry, i) => ({ entry, name: names[i]! }));
    keys.assign(on.entry.fileId, "Filed: its row had it already, and its scan was still in the inbox", {
      files: on.left.map((page) => page.fileId),
    });
    const m = { order, entry: on.entry, reading, row, folder };
    const moved = opts.dryRun ? scans : await moveScans(m, scans, on.combined);
    if (opts.dryRun) wouldTake.set(folder.join("/"), [...namesIn(folder, []), ...names]);
    if (moved.length === 0) continue;
    finishedOn.set(on.entry, row);
    finished.push({
      fileId: on.entry.fileId,
      row,
      scans: moved.map((s) => ({ fileId: s.entry.fileId, driveName: s.entry.driveName, name: s.name })),
    });
  }

  // 4. Match, by the auto-file rule.
  const receipts = readable.map(({ entry, reading }) => receiptOf(entry, reading, opts));
  const decisions = autoFile(receipts, allRows, opts.aliases, {
    ledger: ledger.rows,
    undone: opts.undone ?? new Set(),
  });

  // No open row: the one filled row with its amount, date window and vendor, if there is exactly one.
  const filledRows = allRows.filter((r) => r.hasReceipt && r.date !== null && r.amountCents > 0 && !r.targetOnly);
  const filledInWindow = (reading: Reading): InboxSheetRow[] => {
    const window = windowOf(reading);
    return filledRows.filter(
      (r) =>
        r.amountCents === reading.amountCents &&
        compareDates(r.date!, window.from) >= 0 &&
        compareDates(r.date!, window.to) <= 0 &&
        vendorsAgree(reading.vendor, r.vendor, opts.aliases),
    );
  };
  const filledRowOf = (reading: Reading): InboxSheetRow | null => {
    const rows = filledInWindow(reading);
    return rows.length === 1 ? rows[0]! : null;
  };
  // A rescan has a new MD5, so the month folder check misses it, and another open row of the same amount
  // would take it. An invoice's long window reaches other months' invoices, so only a filed scan that
  // reads the same counts for one.
  const rowsOfSameDocument = (entry: ManifestEntry, reading: Reading): InboxSheetRow[] =>
    manifest.entries.flatMap((other) => {
      const isFiled = other.status === "filed" || finishedOn.has(other);
      const read = other === entry || !isFiled ? null : readingOf(other);
      const same =
        read !== null &&
        read.amountCents === reading.amountCents &&
        compareDates(read.date, reading.date) === 0 &&
        vendorsAgree(reading.vendor, read.vendor, opts.aliases);
      if (!same) return [];
      const row = finishedOn.get(other) ?? rowAt.get(rowKey({ tab: other.filed!.tab, rowIndex: other.filed!.row - 1 }));
      return row ? [row] : [];
    });
  const alreadyFiled = (entry: ManifestEntry, reading: Reading): InboxSheetRow[] => [
    ...new Set([...(reading.kind === "receipt" ? filledInWindow(reading) : []), ...rowsOfSameDocument(entry, reading)]),
  ];
  // A filled row two documents point at keeps both waiting: one of them may be another payment of the same amount.
  const filledFor = decisions.map((d, i) => (d.status === "waiting" ? filledRowOf(readable[i]!.reading) : null));
  const filledPicks = new Map<string, number>();
  for (const r of filledFor) if (r) filledPicks.set(rowKey(r), (filledPicks.get(rowKey(r)) ?? 0) + 1);

  const matched: (Matched & { order: number })[] = [];
  decisions.forEach((d, i) => {
    const { order, entry, reading, parts } = readable[i]!;
    if (!isAsked(entry.fileId)) return;
    const filled = filledFor[i];
    const filledRow = filled && filledPicks.get(rowKey(filled)) === 1 ? filled : null;
    if (lineGone.has(entry.fileId)) {
      const fitting = d.status === "matched" ? [d.row] : d.status === "needs-you" ? d.candidates : [];
      need(order, "line-gone", entry, {
        reading,
        candidates: fitting.map((r) => rowAt.get(rowKey(r))!),
        message: "The row named for it isn't on the sheet any more",
      });
    } else if (filledRow) {
      need(order, "copy?", entry, {
        reading,
        candidates: [filledRow],
        message: "No open row; this row already has a receipt of its amount, date and vendor",
      });
    } else if (d.status === "waiting") {
      waiting.push({ fileId: entry.fileId, driveName: entry.driveName, reading });
    } else if (d.status === "personal") {
      // Never the card's digits: the report names the card only as personal.
      need(order, "personal-card?", entry, { reading, message: "Paid with a card listed as personal" });
    } else if (d.status === "cash") {
      cash.push({ fileId: entry.fileId, driveName: entry.driveName, reading });
    } else if (d.status === "needs-you") {
      need(order, d.reason, entry, {
        reading,
        candidates: d.candidates.map((c) => rowAt.get(rowKey(c))!),
        message: d.reason,
      });
    } else if (d.how !== "target" && alreadyFiled(entry, reading).length > 0) {
      need(order, "rescan?", entry, {
        reading,
        candidates: alreadyFiled(entry, reading),
        message: "A filled row may already hold this receipt: check it is another payment, then name the row",
      });
    } else {
      const row = rowAt.get(rowKey(d.row))!;
      const baseName = nameOnRow(entry, reading.vendor, row);
      matched.push({
        order,
        entry,
        reading,
        row,
        how: d.how,
        baseName,
        folder: folderPath(row.date!.year, row.date!.month),
        name: "",
        parts,
        scanNames: [],
      });
    }
  });

  // 5. Month folders: duplicates by MD5, then the names. A group takes the row's name for the combined
  // file and each scan's own reading for the scan.
  const byFolder = new Map<string, (Matched & { order: number })[]>();
  for (const m of matched) byFolder.set(m.folder.join("/"), [...(byFolder.get(m.folder.join("/")) ?? []), m]);
  const ready: (Matched & { order: number })[] = [];
  for (const group of byFolder.values()) {
    const existing = await filesOf(group[0]!.folder);
    const fresh = group.filter((m) => {
      if (m.entry.mdr && !lineFitsForm(m.row, m.reading)) {
        const form = `${formatMoney(m.reading.amountCents)} on ${formatDate(m.reading.date)}`;
        need(m.order, "target-invalid", m.entry, {
          reading: m.reading,
          candidates: [m.row],
          message: `The named row is ${m.row.amountText} on ${m.row.dateText}; the form is for ${form}`,
        });
        return false;
      }
      const sameContent = existing.filter(
        (f) =>
          f.md5Checksum !== undefined && [m.entry, ...m.parts.map((p) => p.entry)].some((e) => e.md5 === f.md5Checksum),
      );
      const same = sameContent[0];
      if (!same) {
        if (!opts.named || m.how === "target") return true;
        need(m.order, "confirm?", m.entry, {
          reading: m.reading,
          candidates: [m.row],
          message: "This row fits: name it to file the receipt there",
        });
        return false;
      }
      // The row's chip points at that file, or at the combined file it is a page of.
      const receipts = new Set(sameContent.flatMap((f) => [f.id, f.appProperties.mergedInto ?? f.id]));
      need(m.order, "duplicate", m.entry, {
        reading: m.reading,
        lines: linesOf(allRows.filter((r) => r.receiptFileId !== null && receipts.has(r.receiptFileId))),
        message: `The month folder already holds ${same.name} with the same content`,
      });
      return false;
    });
    const scanBases = (m: Matched): string[] =>
      m.parts.length === 0
        ? []
        : [m.reading, ...m.parts.map((p) => p.reading)].map((r) => receiptBaseName(r.vendor, r.amountCents, r.date));
    const names = resolveNames(
      fresh.flatMap((m) => [m.baseName, ...scanBases(m)]),
      namesIn(group[0]!.folder, existing),
    );
    let next = 0;
    for (const m of fresh) {
      const count = 1 + scanBases(m).length;
      const mine = names.slice(next, next + count);
      next += count;
      ready.push({ ...m, name: mine[0]!, scanNames: mine.slice(1) });
    }
  }
  ready.sort((a, b) => a.order - b.order);

  // 6. A group's scans are combined (in a dry run too, to look at) and, live, the combined file uploaded
  // to the month folder. Then the sheet, then the moves. A chip is written first: it points at the
  // file's id, which a move keeps.
  // Each filing is one Change, keyed by its main scan: its row's cells, every scan's move, the combined upload and
  // the chip written again after the rename.
  const whyOf = (m: Matched): string => filingWhy(m.how, m.entry.mdr === true);
  for (const m of ready) {
    keys.assign(m.entry.fileId, whyOf(m), {
      cells: [{ tab: m.row.tab, row: m.row.rowIndex }],
      files: [m.entry.fileId, ...m.parts.map((p) => p.entry.fileId)],
    });
  }

  const merged = new Map<Matched, { fileId: string; pages: number }>();
  const writable: (Matched & { order: number })[] = [];
  for (const m of ready) {
    // What was decided about a scan that changed since may be something else by now, so its row isn't written either.
    try {
      if (opts.movedProperties && !opts.dryRun)
        for (const { entry } of [m, ...m.parts]) await opts.movedProperties(entry, m.folder);
    } catch (err) {
      need(m.order, "error", m.entry, {
        reading: m.reading,
        candidates: [m.row],
        message: `Not filed: ${err instanceof Error ? err.message : String(err)}`,
      });
      continue;
    }
    if (m.parts.length === 0) {
      writable.push(m);
      continue;
    }
    const localPath = `${opts.mergedDir}/${m.entry.fileId}.pdf`;
    try {
      const pdf = await ports.mergePdfs(
        [m.entry, ...m.parts.map((p) => p.entry)].map((e) => e.localPath),
        localPath,
      );
      let fileId = m.entry.fileId;
      if (!opts.dryRun) {
        if (ports.shouldStop?.()) continue;
        const folderId = (await findMonthFolders(drive, m.folder, true))[0]!;
        const carried = (await opts.mergedProperties?.(m.entry, { md5: pdf.md5, folder: m.folder })) ?? {};
        fileId = (
          await keys.under(m.entry.fileId, whyOf(m), () =>
            drive.upload({
              folderId,
              name: m.name,
              localPath,
              mimeType: PDF,
              ...carried,
              appProperties: { ...carried.appProperties, receiptMd5: pdf.md5 },
            }),
          )
        ).id;
      }
      merged.set(m, { fileId, pages: pdf.pages });
      writable.push(m);
    } catch (err) {
      need(m.order, "error", m.entry, {
        reading: m.reading,
        candidates: [m.row],
        message: `Combining the scans failed: ${err instanceof Error ? err.message : String(err)}`,
      });
    }
  }
  /**
   * After the combined file was uploaded: the row was not written, so the upload is left over. After a failure nobody can
   * be sure of that, since Google can carry out a write after it said no: a receipt in use is never to be deleted, so with
   * `recover` the row has to be looked at first. A row the sheet check skipped was never sent.
   */
  const orphan = (m: Matched, mayBeWritten = false): void => {
    if (!merged.has(m) || opts.dryRun) return;
    const file = `${m.entry.driveName}: the combined file ${m.name} is in ${m.folder.join(" / ")}`;
    problems.push(
      mayBeWritten
        ? `${file}, and its row may not have it. Look at ${m.row.tab} row ${m.row.rowIndex + 1} first: only if no row has the file, delete it by hand before the next run.`
        : `${file} but the row was not written. Delete it by hand before the next run.`,
    );
  };

  const filed: FiledItem[] = [];
  /** Single scans chipped before their rename: a chip keeps the title it was made with. */
  const renamed: Matched[] = [];
  const toWrite: RowToWrite[] = writable.map((m) => ({
    row: {
      tab: m.row.tab,
      rowIndex: m.row.rowIndex,
      date: m.row.date,
      amountCents: m.row.amountCents,
      category: m.row.category,
      hasReceipt: false,
    },
    vendor: m.row.vendor,
    category: null,
    file: { id: merged.get(m)?.fileId ?? m.entry.fileId, name: m.name },
    note: m.entry.mdr
      ? MDR_NOTE
      : m.how === "target" && m.reading.amountCents !== m.row.amountCents
        ? (opts.notes?.get(m.entry.fileId) ??
          `Receipt ${formatMoney(m.reading.amountCents)}; charge ${formatMoney(m.row.amountCents)}`)
        : null,
    ...(m.entry.mdr || opts.notes?.has(m.entry.fileId) ? { appendNote: true } : {}),
  }));

  const combinedOf = (m: Matched): { fileId: string; name: string } | null =>
    merged.has(m) ? { fileId: merged.get(m)!.fileId, name: m.name } : null;
  /** What comes after a row that the sheet check let through or skipped: its scans move and it is filed, or it's told of. */
  const fileOutcome = async (
    m: Matched & { order: number },
    outcome: RowOutcome,
    failedTab: string | null = null,
  ): Promise<void> => {
    if (outcome.status === "not-reached") return;
    if (outcome.status === "skipped") {
      need(m.order, "sheet-skip", m.entry, {
        reading: m.reading,
        candidates: [m.row],
        message: `${outcome.reason}: ${outcome.found}`,
      });
      orphan(m);
      return;
    }
    const combined = combinedOf(m);
    const scans = combined
      ? [m.entry, ...m.parts.map((p) => p.entry)].map((entry, j) => ({ entry, name: m.scanNames[j]! }))
      : [{ entry: m.entry, name: m.name }];
    if (!opts.dryRun) {
      if ((await moveScans(m, scans, combined)).length === 0) return;
      if (!combined && outcome.receipt === "chip" && m.row.tab !== failedTab) renamed.push(m);
    }
    filed.push({
      fileId: m.entry.fileId,
      driveName: m.entry.driveName,
      reading: m.reading,
      row: m.row,
      how: m.how,
      name: m.name,
      receipt: outcome.receipt,
      note: outcome.noteSet,
      noteNotWritten: outcome.noteNotWritten,
      scans: combined ? scans.map((s) => ({ fileId: s.entry.fileId, driveName: s.entry.driveName, name: s.name })) : [],
      pages: merged.get(m)?.pages ?? null,
    });
  };
  const notWritten = (m: Matched & { order: number }, why: string): void =>
    need(m.order, "error", m.entry, { reading: m.reading, candidates: [m.row], message: why });

  const writing = {
    dryRun: opts.dryRun,
    shouldStop: ports.shouldStop,
    uploaded: new Set([...merged.values()].map((c) => c.fileId)),
  };
  if (opts.recover) {
    const written = await writeByMonth(sheets, toWrite, program.vendorName, writing);
    problems.push(...written.problems);
    for (const [i, outcome] of written.outcomes.entries()) {
      const m = writable[i]!;
      if (outcome.status !== "failed") {
        await fileOutcome(m, outcome, written.failedTab);
        continue;
      }
      notWritten(m, outcome.why);
      orphan(m, true);
      if (!outcome.wasSent) continue;
      // The row may have it yet: the next run then knows by this that a run put it there.
      const combined = combinedOf(m);
      m.entry.left = { ...leftOn(m.row), ...(combined ? { merged: combined } : {}) };
      for (const { entry } of m.parts) entry.left = leftOn(m.row);
    }
  } else if (toWrite.length > 0) {
    try {
      const written = await writeSheetUpdates(sheets, toWrite, writing);
      problems.push(...written.problems);
      for (const [i, outcome] of written.outcomes.entries()) await fileOutcome(writable[i]!, outcome);
    } catch (err) {
      const why = `Sheet write failed: ${err instanceof Error ? err.message : String(err)}`;
      for (const m of writable) {
        notWritten(m, why);
        orphan(m);
      }
    }
  }

  // The same chip again, now that the file has its new name, so the cell shows it.
  for (const tab of monthTabs) {
    const mine = renamed.filter((m) => m.row.tab === tab.title);
    if (mine.length === 0) continue;
    try {
      await sheets.writeCells(
        tab.sheetId,
        mine.map((m) => ({
          row: m.row.rowIndex,
          col: m.row.receiptCol,
          value: { kind: "fileChip", uri: driveFileUrl(m.entry.fileId) },
        })),
      );
    } catch (err) {
      problems.push(
        `${tab.title}: the receipts are filed, but refreshing their chips failed (${err instanceof Error ? err.message : String(err)}), so the cells may show the scans' old names.`,
      );
    }
  }

  // 7. Files in the inbox that are not PDFs.
  for (const f of inboxFiles) {
    if (f.mimeType !== undefined && f.mimeType !== PDF && isAsked(f.id))
      need(
        Infinity,
        "not-a-pdf",
        { fileId: f.id, driveName: f.name },
        { message: `${f.mimeType}: scan it again as a PDF` },
      );
  }

  // 8. What still lacks a receipt: not Amazon, not a row that needs none, not filled by this run.
  const done = new Set([
    ...filed.map((f) => rowKey(f.row)),
    ...needs.flatMap(({ item }) => (item.onlyMoveFailed ? item.candidates.map(rowKey) : [])),
  ]);
  const stillWithoutReceipt = allRows.filter(
    (r) => r.targetOnly !== "amazon" && !r.hasReceipt && !Object.hasOwn(NO_RECEIPT, r.category) && !done.has(rowKey(r)),
  );

  const needsYou = needs.sort((a, b) => a.order - b.order).map((n) => n.item);
  const byKind: Partial<Record<NeedsYouKind, number>> = {};
  for (const n of needsYou) byKind[n.kind] = (byKind[n.kind] ?? 0) + 1;
  return {
    dryRun: opts.dryRun,
    manifest,
    inbox: inboxFiles.map((f) => f.id),
    filed,
    finished,
    needsYou,
    waiting,
    cash,
    duplicates,
    discarded,
    notInTestInbox,
    stillWithoutReceipt,
    problems,
    ledgerNote: ledger.note,
    counts: {
      filed: filed.length,
      waiting: waiting.length,
      cash: cash.length,
      alreadyFiled: manifest.entries.filter((e) => e.status === "filed").length - (opts.dryRun ? 0 : filed.length),
      needsYou: byKind,
      notInTestInbox: notInTestInbox?.length ?? 0,
      problems: problems.length,
    },
  };
}

function rowKey(r: Pick<InboxRow, "tab" | "rowIndex">): string {
  return `${r.tab}\u0000${r.rowIndex}`;
}

/** The row, as a scan's entry says that a run left the scan on it. */
function leftOn(row: InboxSheetRow): LeftOnRow {
  return { tab: row.tab, row: row.rowIndex + 1, date: row.dateText, amount: row.amountText };
}

/** The name a scan of a receipt on its row takes, as filing gives it: a group's page by its own reading. */
function scanName(on: OnItsRow, page: ManifestEntry, row: InboxSheetRow): string {
  const { vendor, amountCents, date } = readingOf(page)!;
  if (on.combined) return receiptBaseName(vendor, amountCents, date);
  return nameOnRow(page, vendor, row);
}

/**
 * The name of a receipt's one file on a row: by the row's amount and date. A Missing Receipt Form keeps its "_MDR" tag. A
 * name the month folder has already then gets a number.
 */
export function nameOnRow(
  { mdr }: Pick<ManifestEntry, "mdr">,
  vendor: string,
  { amountCents, date }: Pick<InboxSheetRow, "amountCents" | "date">,
): string {
  return (mdr ? mdrBaseName : receiptBaseName)(vendor, amountCents, date!);
}

/** `wasSent` is false when nothing of its month went to Google: the run failed before it, or while it read the month. */
type Written = RowOutcome | { status: "failed"; why: string; wasSent: boolean };

/**
 * writeSheetUpdates, one month tab at a time, in the same order and with the same calls to Google. When a month fails, the
 * months before it keep their outcomes, its own rows are looked at again, since Google can fail a write that landed, and
 * no later month is written.
 */
async function writeByMonth(
  sheets: SheetsPort,
  rows: readonly RowToWrite[],
  amazonVendor: string,
  opts: Parameters<typeof writeSheetUpdates>[2],
): Promise<{ outcomes: Written[]; problems: string[]; failedTab: string | null }> {
  let tabs: ReturnType<SheetsPort["listTabs"]> | null = null;
  let wasSent = false;
  const listedOnce: SheetsPort = {
    listTabs: () => (tabs ??= sheets.listTabs()),
    readCells: (title) => sheets.readCells(title),
    writeCells: (sheetId, writes) => {
      wasSent = true;
      return sheets.writeCells(sheetId, writes);
    },
  };
  const outcomes: Written[] = new Array(rows.length);
  const problems: string[] = [];
  let failure: { tab: string; why: string } | null = null;
  for (const tab of new Set(rows.map((r) => r.row.tab))) {
    const at = rows.flatMap((r, i) => (r.row.tab === tab ? [i] : []));
    if (failure !== null) {
      for (const i of at) outcomes[i] = { status: "failed", why: failure.why, wasSent: false };
      continue;
    }
    const mine = at.map((i) => rows[i]!);
    wasSent = false;
    try {
      const written = await writeSheetUpdates(listedOnce, mine, opts);
      problems.push(...written.problems);
      written.outcomes.forEach((outcome, n) => (outcomes[at[n]!] = outcome));
    } catch (err) {
      const why = `Sheet write failed: ${err instanceof Error ? err.message : String(err)}`;
      failure = { tab, why };
      const seen = wasSent ? await rowsNow(sheets, tab, amazonVendor) : [];
      const looked = mine.map((row) => afterFailure(row, seen, { status: "failed", why, wasSent }));
      looked.forEach((outcome, n) => (outcomes[at[n]!] = outcome));
      const landed = looked.filter((o) => o.status === "filled").length;
      if (landed > 0)
        problems.push(`${tab}: ${why}. ${landed} of its receipts are on their rows all the same: check those rows.`);
    }
  }
  return { outcomes, problems, failedTab: failure?.tab ?? null };
}

/** A month tab's rows as they are now; none when they can't be read. */
async function rowsNow(sheets: SheetsPort, tab: string, amazonVendor: string): Promise<InboxSheetRow[]> {
  try {
    return readInboxRows(tab, await sheets.readCells(tab), amazonVendor, { forTargets: true });
  } catch {
    return [];
  }
}

/** What became of a row whose tab's write failed, by what the tab shows since. */
function afterFailure({ row, file }: RowToWrite, now: readonly InboxSheetRow[], failed: Written): Written {
  if (!now.some((r) => r.receiptFileId === file.id)) return failed;
  return {
    status: "filled",
    row,
    file,
    receipt: "chip",
    category: null,
    categorySet: false,
    noteSet: null,
    noteNotWritten: null,
  };
}

type MatchOptions = Pick<InboxRunOptions, "aliases" | "program" | "targets" | "vendorMustAgree">;

/** The receipt as the auto-file rule takes it. */
function receiptOf(entry: ManifestEntry, reading: Reading, opts: MatchOptions): AutoFileReceipt {
  return {
    id: entry.fileId,
    name: entry.driveName,
    vendor: reading.vendor,
    amountCents: reading.amountCents,
    date: reading.date,
    kind: reading.kind,
    target: entry.target ?? null,
    personal: reading.card !== null && opts.program.personalCards.includes(reading.card),
    paidBy: reading.paidBy,
    vendorMustAgree: opts.vendorMustAgree?.has(entry.fileId) ?? false,
  };
}

/**
 * The receipts on their row already whose scans `runFile` moves out of the inbox with `recover`, and matches to no row:
 * those a run says it left there, and one that no run speaks for when a run would have put it on that row: a person named
 * the row or the filing rule fits it there, a Missing Receipt Form has the row's amount and date, and the month folder
 * doesn't hold its content.
 */
export async function receiptsToMove(
  drive: Pick<InboxDrivePort, "driveId" | "findFolder" | "findFolders" | "createFolder" | "listFiles">,
  entries: readonly ManifestEntry[],
  rows: readonly InboxSheetRow[],
  isInInbox: (fileId: string) => boolean,
  opts: MatchOptions,
): Promise<OnItsRow[]> {
  const couldHaveFiled = (entry: ManifestEntry, row: InboxSheetRow): boolean => {
    const reading = readingOf(entry)!;
    const { date } = row;
    if (date === null || row.amountCents === 0 || (entry.mdr && !lineFitsForm(row, reading))) return false;
    // `target` can only name this row here, and then nothing else has to fit, as when `file` puts a receipt there.
    if (entry.target) return true;
    return matchReceipts([receiptOf(entry, reading, opts)], [{ ...row, date }], opts.aliases)[0]!.status === "matched";
  };
  const isCopy = async ({ entry, rows: [row] }: OnItsRow): Promise<boolean> => {
    const { year, month } = row!.date!;
    const folders = await findMonthFolders(
      drive,
      monthFolderPath(opts.program, opts.targets.drive, year, month),
      false,
    );
    return (await filesIn(drive, folders)).some((f) => f.md5Checksum === entry.md5);
  };
  const toMove: OnItsRow[] = [];
  for (const on of receiptsOnTheirRow(entries, rows, isInInbox, couldHaveFiled))
    if (on.isLeftByRun || !(await isCopy(on))) toMove.push(on);
  return toMove;
}

const NO_TIE_BROKEN = "No tie was broken by the bank's purchase date or as twins.";

type LedgerRead = { rows: LedgerRow[] | null; note: string };

/**
 * The record the caller hands over. One with no lines is no record: it says nothing of the sheet's rows, where an empty
 * tab of the sheet's own says that none was imported. Read as dates unknown, it would pair equal receipts with rows
 * bought on two days.
 */
async function handedLedger(read: () => Promise<CellInfo[][]>): Promise<LedgerRead> {
  const where = `${LEDGER_TAB} tab in the tool spreadsheet`;
  const ledger = await ledgerOf(read, where);
  return ledger.rows?.length === 0 ? { rows: null, note: `The ${where} is empty. ${NO_TIE_BROKEN}` } : ledger;
}

/** The import record's rows, read only; null with a note when it can't be read. */
async function ledgerOf(read: () => Promise<CellInfo[][]>, where: string): Promise<LedgerRead> {
  try {
    return { rows: readLedger(await read()).rows, note: `Purchase dates: the ${where}, read only.` };
  } catch (err) {
    return {
      rows: null,
      note: `The ${where} can't be read (${err instanceof Error ? err.message : String(err)}). ${NO_TIE_BROKEN}`,
    };
  }
}
