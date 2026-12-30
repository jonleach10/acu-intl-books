// What the admin decides about one receipt: it goes on this bank line, it isn't on this line, or it belongs on none and is set
// aside. Nothing files by itself, so this is the only way a receipt gets on a bank line in the app. Only the app's click
// reaches it (file-receipt.ts), and a test says so: another way to it is a one-way door. "Not this line" has no
// route yet.
//
// Each is a plan and a write that rest on one function (`workOut`):
//
// 1. `planByHand` says what a click would do, on a look that serves every receipt (by-hand-look.ts), with a mark of what was
//    seen of the scan, its items and the bank line. It asks Google for little more, and mostly nothing.
// 2. `checkByHand` looks again, plans again, and goes on only when the mark is still the one the click sent. It names each
//    cell the write rests on, for the overwrite only the app may build.
// 3. `writeByHand` looks once more at just those things, and then writes. All of it is one Change, with the item settled in it.
//
// - A receipt never goes on another line than the one shown. The line is found by what stays true when rows move, the write
//   path compares its words and its columns in the read just before it writes, and a cell filled meanwhile refuses the
//   line's write whole.
// - Nor does it go on two lines, but for this: two Macs don't wait for each other. The scan's file is looked at last thing
//   before the line's write, and a receipt that has moved by then is refused. One that the other Mac has put on a line and
//   not moved yet, or puts there in the moment after that look, goes on both. The second is told that its file may not have
//   moved, and its page then says that the receipt is on another line.
// - The file is looked at once more before it moves, and Drive can't make a move depend on that look. The write path reads
//   the file and logs before it moves it, and with several pages the earlier ones move first. What the other Mac decides
//   about a scan in that time stays on the file, which moves all the same.
// - The line is this click's own choice, given in the call. It wins over an undo from before and over a line named for the
//   scan earlier, neither of which a run may go against.
// - Most receipts have no reading stored. What one reads as on the line is worked out here (known-receipts.ts), never taken
//   from the caller, and in the form the scan's file stores. The plan shows it, the mark covers it, and the click stores it as
//   read for that line (`line`): once the receipt is on none, it is worked out again. Where the total isn't sure, the admin
//   has to say that it is right.
// - The first filing of a month makes its folder, as the first receipt set aside in a year makes the folder it goes to, and
//   two Macs at once would make two. So that one thing is done under the run lock, before anything else is written; a click
//   takes no lock otherwise. Drive's search can still show the other Mac's folder late, and then there are two: the older one
//   gets the receipt, and either is looked in. Any folder that no click makes is an error when it is there twice.
// - The order is: what was decided, on the scan; the line; the file; the item. A write that stops leaves a receipt that the
//   next look, and the next run, know by its line, with the reading to finish it by. So asking again only does what is left,
//   whatever the mark says: it is what was asked for. An item closes last, so the admin still has it until everything else
//   is in.
// - Setting one aside moves its file and stores why in one call, so neither is ever there without the other. Of several files
//   the first goes last: until then the receipt is open and whole. It touches no finance sheet.

import { isDeepStrictEqual } from "node:util";
import { monthFolderPath, receiptsInboxPath, type SpreadsheetTarget } from "../../shared/config";
import { MONTH_NAMES } from "../../shared/dates";
import { filesTo } from "../../shared/files-to";
import { oldestYearOf } from "../../shared/finance-sheets/list";
import type { DriveFile } from "../../shared/google/drive";
import type { TabInfo } from "../../shared/google/sheets";
import { refusedByGoogle } from "../../shared/google-errors";
import { bankLineKey, fingerprintOf, formatKey } from "../../shared/items/key";
import { KINDS } from "../../shared/items/kinds";
import {
  addedNow,
  type FoundItem,
  isTypedIn,
  type ItemLine,
  LINE_TWICE,
  newestByKey,
  newLine,
  stateOf,
  type StoredLine,
  TYPED_IN_ITS_LINE,
} from "../../shared/items/line";
import { ItemLineRefused, ItemStore } from "../../shared/items/store";
import {
  checkReason,
  differenceNote,
  type FilingReason,
  reasonAsk,
  type ReasonAsk,
  reasonValue,
} from "../../shared/no-row/reason";
import type { GivenIds } from "../../shared/given-ids";
import type { DrivePorts, SheetsPorts } from "../../shared/ports";
import type { Program } from "../../shared/program";
import { formatDateFor, formatMoneyIn } from "../../shared/program-format";
import { readPayment } from "../../shared/reading/free/parse";
import { localIso } from "../../shared/run-lock/record";
import type { SeenCell } from "../../shared/write-path/admin-overwrite";
import { type CellWrite, EMPTY_CELL } from "../../shared/sheet-cells";
import { NO_KEYS } from "../../shared/write-path/changes";
import type { Overwrite } from "../../shared/write-path/plan";
import { type LoggedPorts, WriteRefused } from "../../shared/write-path/run";
import { parseMonthTab } from "../../shared/tabs";
import { findFolderPath, findMonthFolders } from "../amazon-receipts/upload";
import {
  type ByHandOn,
  type ByHandYear,
  cellsOf,
  type ClickLook,
  type FoundLine,
  headerRowOf,
  LINE_COLUMNS,
  type LineName,
  lineSeen,
  linesOf,
  type Look,
  lookByHand,
  type LookedYear,
  type LookPorts,
  readOnce,
} from "./by-hand-look";
import { type AsideFolder, asideFolders } from "./drive-scan-store";
import { ScansChangedError } from "./drive-scans";
import {
  type KnownContext,
  type KnownReceipt,
  type OpenReceipt,
  openReceipts,
  STILL_READING,
  storableVendor,
} from "./known-receipts";
import { type ManifestEntry, type RawReading, type Reading, readingOf } from "./manifest";
import { lineFitsForm, MDR_NOTE } from "./mdr";
import { combinedCarries } from "./merged-from";
import { moveOutOfInbox } from "./move-out";
import { isOnCashTab, sameFileOnLine, shownVendor } from "./on-lines";
import { planReadingItems } from "./reading-items";
import type { InboxSheetRow } from "./rows";
import { type InboxRunPorts, nameOnRow, runFile } from "./run";
import {
  type BesideManifest,
  COPY_REASON,
  isMarkedAside,
  type KeptScan,
  type ReadBy,
  type ScanNoteKind,
} from "./scans";
import type { SheetLine } from "./sheet-lines";
import { asStored, LATER_VERSION, lineMark, sayMore } from "./stored-scan";

export type { ByHandOn, Look };
export { readingOf };

/** What the admin asks. `scan` is the receipt's file ID, its first page's when it has several. */
export type Ask =
  | {
      do: "file";
      scan: string;
      line: LineName;
      reason?: FilingReason | null;
      words?: string | null;
      /**
       * The admin looked: the total the plan shows is right, on a line of money in the receipt is for that, and a line's date
       * in another month than its tab's is right.
       */
      isTotalRight?: boolean;
    }
  /** One line, or each of those shown for Neither Line. */
  | { do: "not this line"; scan: string; lines: readonly LineName[] }
  /** `copyOf` goes with "copy". What is left of one that stopped half way needs none. */
  | { do: "set aside"; scan: string; reason: AsideReason; copyOf?: CopyOf | null };

/** Why a receipt belongs on no bank line. */
export type AsideReason = "not-a-receipt" | "not-ours" | "copy";
/** What a copy is a copy of: the receipt on a bank line, or one that waits, by its first page's file ID. */
export type CopyOf = LineName | { scan: string };

/** The reason in words, for the log and, but for a copy, for the scan's file: a later load tells it by them. */
export const ASIDE_SAYS: Readonly<Record<AsideReason, string>> = {
  "not-a-receipt": "Not a receipt",
  "not-ours": "The program didn't pay",
  copy: "A copy",
};

/** What the receipt reads as, without its card. */
export interface PlanReads extends Pick<RawReading, "vendor" | "amount" | "date" | "kind" | "paidBy"> {
  /** The click stores it: the receipt had none. */
  isNew: boolean;
  /** False when the amount is only what the bank took: the receipt names no total, or several. */
  isTotalSure: boolean;
}

export interface Plan {
  ok: true;
  /** "Files to: Example Bakery, 20.10.2026, €14.00, October"; null when it goes on no line. */
  filesTo: string | null;
  /** The month's folder, and the file's name in it: one that the folder has already gets a number. Null as for `filesTo`. */
  goesTo: { folder: string; name: string } | null;
  /** That line. */
  line: LineName | null;
  /** Null when it goes on no line. */
  reads: PlanReads | null;
  /** What Details gets, after any text already there. */
  note: string | null;
  /** That the receipt takes the place of an old N/A, for the admin to read before the click; null when it replaces nothing. */
  replaces: string | null;
  /** Whether the amounts differ, so that the admin has to say why, and by how much. */
  differs: ReasonAsk;
  /** The item it becomes, by its kind's name. */
  raises: string | null;
  /** What the admin still has to give before it can be done. `total`, `money-in` and `month`: `isTotalRight`. */
  needs: { field: "total" | "money-in" | "month" | "reason" | "words"; why: string } | null;
  /** `begun`: an earlier click got part of the way, and this does the rest. `done`: there is nothing left to do. */
  state: "to do" | "begun" | "done";
  /** Stands for what was seen: the click sends it back. */
  mark: string;
}

/** It can't be done, and why. */
export interface NoPlan {
  ok: false;
  why: string;
}

/** A cell the write rests on, and what it showed: the app makes the overwrite from them. */
export interface SeenAt extends SeenCell {
  where: "Finance sheet" | "Tool spreadsheet";
}

export type CheckedByHand =
  | { ok: true; go: Worked; seen: SeenAt[] }
  /** `changed`: the plan isn't the one the admin saw. `plan` is how it stands now. */
  | { ok: false; changed: boolean; why: string; plan: Plan | NoPlan };

export type WrittenByHand =
  /** `change` is the Change to undo; null when there was nothing left to do. */
  | { is: "done"; change: string | null }
  /** It stopped half way: what is in and what isn't, each a sentence. `error` is for support's log alone. */
  /** `isRefused`: what stopped it isn't Google or the app: something changed meanwhile, or it can't be filed there. */
  | { is: "part"; done: string[]; left: string[]; change: string | null; error: unknown; isRefused?: true }
  /** Something changed since the check, and nothing was written. */
  | { is: "refused"; why: string; plan: Plan | NoPlan }
  /** The folder it goes to isn't there yet, and the lock to make it under is held. Nothing was written. */
  | { is: "locked"; why: string };

export type ByHandWrites = Pick<
  LoggedPorts,
  "openSheets" | "openDrive" | "now" | "under" | "assign" | "seeing" | "refused" | "rowsLogged"
>;

export interface ByHandBy {
  /** As the log names them. */
  person: string;
  /** Made of the check's `seen`. */
  overwrite: Overwrite;
  mergePdfs: InboxRunPorts["mergePdfs"];
  /** Runs `make` holding the run lock, or says who holds it: no run and no other Mac's click is making a folder then. */
  whileLocked: <T>(make: () => Promise<T>) => Promise<{ made: T } | { refused: string }>;
  /** The folders that clicks on this Mac made, kept from one click to the next. */
  folders: GivenIds;
  /**
   * Why nothing may be filed on the line's tab any more, asked anew; null when it may. It is asked as the last thing before
   * the line's write, since a click gets there a few seconds after its check.
   */
  whyShut?: () => Promise<string | null>;
}

export const BY_HAND_CHANGED = "Something about this receipt changed since you looked. Here is how it stands now.";
export const BY_HAND_SAYS = {
  notHere: "This receipt isn't in the program's folders any more. Read the page again.",
  beingMoved: "This receipt is being moved. Read the page again.",
  aPage: "This is a page of another receipt. Open that receipt instead.",
  pagesMissing: "Not every page of this receipt can be found, so nothing can be done with it yet.",
  notFetched: "This receipt couldn't be fetched from Google Drive. Try again.",
  stillReading: STILL_READING,
  setAside: "This receipt is set aside. Undo that first.",
  onCashLine: "This receipt is on a line of the finance sheet already.",
  filed: "This receipt is filed already, and its bank line can't be found.",
  lineGone: "That bank line has changed in the finance sheet, or is gone. Read the page again.",
  hasReceipt: "That bank line has something under Receipt already.",
  oldMark:
    "This bank line has an N/A under Receipt, from an earlier Category that needed no receipt. The receipt replaces the N/A and its note in Details.",
  otherForm: "This Missing Receipt Form is for another amount or date than that bank line.",
  detailsHeld:
    "The Details of that bank line hold a link or a formula, so the note about the amounts can't be added. Call support.",
  sameContent: "The month's folder has a file with the same content already, so this receipt may be a copy of it.",
  cantTell: "It can't be told where this receipt belongs. Read the page again.",
  copyOfWhat: "Choose the receipt or the bank line that this is a copy of.",
  keptGone:
    "That receipt can't be picked any more. It was moved or set aside, its bank line changed, or its year is finished. Pick another one, or click Leave for Later.",
  keptFileGone:
    "The receipt on that bank line can't be opened in Google Drive. It may be deleted or in the trash. Click Leave for Later, and tell support.",
} as const;

/** The kinds an open receipt has: with no row, unsure, couldn't read, waiting to read, and personal card. */
const ON_A_RECEIPT: readonly number[] = [2, 3, 4, 5, 6];

/** A receipt as the look has it. */
interface Receipt {
  year: LookedYear;
  main: ManifestEntry;
  /** All its pages, first page first. */
  pages: ManifestEntry[];
  beside: BesideManifest;
  /** What a line that has it points at: the scan, or its pages' combined file. */
  files: ReadonlySet<string>;
  noted: ReadonlySet<ScanNoteKind>;
}

interface Filing {
  line: FoundLine;
  /** The line has the receipt already. */
  isOn: boolean;
  reason: FilingReason | null;
}

/** Where a receipt that is set aside goes, and what is stored on each of its files. */
interface Aside {
  folder: AsideFolder;
  decision: Pick<ManifestEntry, "discarded" | "personalCard">;
  /** For a copy, the first page of the receipt it is a copy of. */
  kept: KeptScan | null;
}

/** With the label the receipt's item had. */
type Raised = FoundItem & { label: string };
type Readings = ReadonlyMap<string, RawReading>;
const NO_READINGS: Readings = new Map();

/** A plan with all that carries it out: a caller hands it from the check to the write, and reads nothing in it. */
export interface Worked {
  plan: Plan;
  ask: Ask;
  receipt: Receipt;
  /** The item lines it closes. */
  items: StoredLine[];
  /** What was seen of all its open items, those it leaves open too. */
  itemsSeen: string;
  raise: Raised | null;
  filing: Filing | null;
  /** Null also when it is set aside already, and only its item is left. */
  aside: Aside | null;
  /** What is to be stored on the first page beside its reading. */
  beside: BesideManifest;
  /** The reading to store on each page that has none, by file ID. */
  readings: Readings;
  /** The pages that still have to move, or for a decision that moves nothing, the first page. */
  moving: ManifestEntry[];
}

const no = (why: string): NoPlan => ({ ok: false, why });
const isNo = (x: Worked | NoPlan): x is NoPlan => "ok" in x;

/** What the click would do, or why it can't be done. */
export async function planByHand(look: Look, ask: Ask): Promise<Plan | NoPlan> {
  const worked = await workOut(look, ask);
  return isNo(worked) ? worked : worked.plan;
}

/**
 * What is left of a filing on this line that stopped half way; null when nothing is, or when it can't be done here, and
 * "still-reading" when only the Mac's reading of the receipt will tell.
 */
export async function planTheRest(
  look: Look,
  ask: Extract<Ask, { do: "file" }>,
): Promise<Plan | null | "still-reading"> {
  const receipt = receiptIn(look, ask.scan);
  const items = typeof receipt === "string" ? receipt : openItems(look.items, receipt);
  if (typeof receipt === "string" || typeof items === "string") return null;
  // Most receipts are done, and to say so is no reason to read one that has no reading stored.
  if (items.length === 0 && receipt.pages.every((p) => p.status === "filed")) return null;
  const plan = await planByHand(look, ask);
  if (!plan.ok) return plan.why === BY_HAND_SAYS.stillReading ? "still-reading" : null;
  return plan.state === "begun" ? plan : null;
}

/**
 * The mark that a click to set the receipt aside sends, whatever its reason. `rest`: it is set aside for this reason, and
 * its item is still open. Null when nothing can be set aside, or nothing is left to do.
 */
export async function planAside(look: Look, scan: string): Promise<{ mark: string; rest: AsideReason | null } | null> {
  const receipt = receiptIn(look, scan);
  const rest = typeof receipt === "string" ? null : asideFor(receipt.main);
  if (rest === "other") return null;
  const plan = await planByHand(look, { do: "set aside", scan, reason: rest ?? "not-a-receipt" });
  return plan.ok && plan.state !== "done" ? { mark: plan.mark, rest } : null;
}

/** Looks and plans again, for the click that sent `mark`. It only reads. */
export async function checkByHand(ports: LookPorts, on: ByHandOn, ask: Ask, mark: string): Promise<CheckedByHand> {
  const look = await lookByHand(ports, on, ask.scan, ask.do === "set aside" && ask.reason === "copy");
  const worked = await workOut(look, ask);
  if (isNo(worked)) return { ok: false, changed: false, why: worked.why, plan: worked };
  const { plan } = worked;
  // One that is begun is what the admin asked for, half done: the mark is of how it was before.
  if (plan.state === "to do" && plan.mark !== mark) return { ok: false, changed: true, why: BY_HAND_CHANGED, plan };
  if (plan.needs !== null) return { ok: false, changed: false, why: plan.needs.why, plan };
  return { ok: true, go: worked, seen: plan.state === "done" ? [] : await seenIn(look, worked) };
}

async function workOut(look: Look, ask: Ask): Promise<Worked | NoPlan> {
  const receipt = receiptIn(look, ask.scan);
  if (typeof receipt === "string") return no(receipt);
  const items = openItems(look.items, receipt);
  if (typeof items === "string") return no(items);
  if (ask.do === "not this line") return notThisLine(look, ask, receipt, items);
  if (ask.do === "set aside") return setAside(look, ask, receipt, items);
  const line = lineNamed(look, ask.line);
  return line === null ? no(BY_HAND_SAYS.lineGone) : onLine(look, ask, receipt, items, line);
}

function receiptIn(look: Look, scan: string): Receipt | string {
  for (const year of look.years) {
    const { manifest, notes, beside } = year.loaded;
    const main = manifest.entries.find((e) => e.fileId === scan);
    if (main === undefined) {
      const kinds = notes.filter((n) => n.fileId === scan).map((n) => n.kind);
      if (kinds.includes("later-version")) return LATER_VERSION;
      if (kinds.includes("listed-twice")) return BY_HAND_SAYS.beingMoved;
      if (kinds.includes("no-row")) return BY_HAND_SAYS.filed;
      continue;
    }
    if (manifest.entries.some((e) => e.parts?.includes(main.driveName))) return BY_HAND_SAYS.aPage;
    const pages = [main, ...(main.parts ?? []).map((name) => manifest.entries.find((e) => e.driveName === name)!)];
    const ids = new Set(pages.map((p) => p.fileId));
    const noted = new Set(notes.flatMap((n) => (ids.has(n.fileId) ? [n.kind] : [])));
    // One that is set aside links no pages, and only its item can be left to close.
    if (asideFor(main) === null && (noted.has("pages-missing") || noted.has("page-unlinked")))
      return BY_HAND_SAYS.pagesMissing;
    const combined = [...(look.combined.get(scan) ?? []), ...(main.filed?.merged ? [main.filed.merged] : [])];
    return {
      year,
      main,
      pages,
      beside: beside.get(scan) ?? {},
      files: new Set(pages.length === 1 ? [scan] : combined.map((c) => c.fileId)),
      noted,
    };
  }
  return BY_HAND_SAYS.notHere;
}

/** The lines of the receipt's open items, of any of its pages, or why they can't be closed. */
export function openItems(lines: readonly ItemLine[], { pages }: Pick<Receipt, "pages">): StoredLine[] | string {
  const ids = new Set(pages.map((p) => p.fileId));
  const newest = newestByKey(lines);
  const open = lines.filter((line): line is StoredLine => {
    if (!line.known || line.key.subject.type !== "file" || !ids.has(line.key.subject.fileId)) return false;
    const isOpen = stateOf(line) === "open" && stateOf(newest.get(formatKey(line.key))!) === "open";
    return ON_A_RECEIPT.includes(line.key.kind) && isOpen;
  });
  if (open.some((l) => l.holds.state === "later")) return LATER_VERSION;
  if (open.some(isTypedIn)) return TYPED_IN_ITS_LINE;
  const names = open.map((l) => `${formatKey(l.key)} ${l.added}`);
  return new Set(names).size < names.length ? LINE_TWICE : open;
}

/** What was seen of the items, but for their labels: a label changes nothing about the receipt. */
const seenOfItems = (items: readonly StoredLine[]): string =>
  fingerprintOf(items.map((l) => JSON.stringify([formatKey(l.key), l.added, l.holds])).sort());

/**
 * What was seen of the scan: its pages, what each says and what was decided. Not its name, nor a line's row number. The
 * readings and the decisions are as the click leaves them, so the same click still holds when it stopped after saving
 * them. The reason isn't in it: the admin gives it after the plan.
 */
function seenOfScan({ main, pages }: Receipt, beside: BesideManifest, readings: Readings): string {
  return fingerprintOf([
    ...pages.map((p) =>
      JSON.stringify([
        p.fileId,
        p.md5,
        p.status,
        readings.get(p.fileId) ?? p.read,
        [p.discarded, p.personalCard, p.duplicateOf, p.onSheet !== undefined, p.mdr === true],
      ]),
    ),
    JSON.stringify([main.fileId, beside.notLines]),
  ]);
}

const lineNamed = (look: Look, { year, key }: LineName): FoundLine | null => {
  const found = look.years.filter((y) => y.of.year === year).flatMap((y) => y.lines.filter((l) => l.name.key === key));
  return found.length === 1 ? found[0]! : null;
};

/** The line as receipts are looked for among them, with what the import record says of it. */
const knownLine = ({ known }: Look, { name }: FoundLine): SheetLine =>
  known.find((l) => bankLineKey(l.subject) === name.key)!;

/** The rows of every open sheet that have the receipt. */
const rowsWith = (look: Look, { files }: Receipt): InboxSheetRow[] =>
  look.years.flatMap((y) => y.rows.filter((r) => r.receiptFileId !== null && files.has(r.receiptFileId)));

/** Within one look. A month tab's title has its year, so no two sheets share one. */
const isSameRow = (a: InboxSheetRow, b: InboxSheetRow): boolean => a.tab === b.tab && a.rowIndex === b.rowIndex;

/** "Files to: …" */
const filesToWords = (look: Look, card: string | null, row: InboxSheetRow): string =>
  filesTo({ ...row, vendor: shownVendor(row.vendor, card) }, look.on.program);

/** As `runFile` files it there. */
function goesTo({ on }: Look, scan: ManifestEntry, { vendor, card }: Reading, row: InboxSheetRow): Plan["goesTo"] {
  const folder = monthFolderPath(on.program, on.drive, row.date!.year, row.date!.month).at(-1)!;
  return { folder, name: nameOnRow(scan, shownVendor(vendor, card), row) };
}

/** Why a receipt isn't open: it's on a line, it's filed or it's set aside. Null for one that waits in the inbox. */
function notOpen(look: Look, receipt: Receipt, except: InboxSheetRow | null = null): string | null {
  const { main, pages, files, noted } = receipt;
  const [other] = rowsWith(look, receipt).filter((r) => except === null || !isSameRow(r, except));
  if (other !== undefined) {
    const where = filesToWords(look, readingOf(main)?.card ?? null, other).replace("Files to: ", "");
    return `This receipt is on a bank line already: ${where}. Undo that first.`;
  }
  if (asideFor(main) !== null) return BY_HAND_SAYS.setAside;
  // Also when it's on `except`: on both, neither filing could be undone.
  const tabs = look.years.flatMap((y) => y.loaded.tabs);
  if (isOnCashTab(tabs, [...files, ...pages.map((p) => p.fileId)])) return BY_HAND_SAYS.onCashLine;
  if (except !== null) return null;
  if (pages.some((p) => p.status === "filed")) return BY_HAND_SAYS.filed;
  return noted.has("row-outside-month") ? BY_HAND_SAYS.onCashLine : null;
}

/** Why a scan is set aside; "other" for a reason that no click here gives, null when it isn't. */
function asideFor({ discarded, personalCard, duplicateOf, onSheet }: ManifestEntry): AsideReason | "other" | null {
  // A load can't name the receipt that is kept when that is gone, or when two files share its name.
  if (duplicateOf !== undefined || discarded === COPY_REASON) return "copy";
  if (personalCard !== undefined || discarded === ASIDE_SAYS["not-ours"]) return "not-ours";
  if (discarded === ASIDE_SAYS["not-a-receipt"]) return "not-a-receipt";
  return discarded !== undefined || onSheet !== undefined ? "other" : null;
}

const NO_DIFFERENCE: ReasonAsk = { ask: false };

function planned(
  { receipt, itemsSeen, beside, readings }: Pick<Worked, "receipt" | "itemsSeen" | "beside" | "readings">,
  what: string,
  over: Partial<Plan>,
): Plan {
  return {
    ok: true,
    filesTo: null,
    goesTo: null,
    line: null,
    reads: null,
    note: null,
    replaces: null,
    differs: NO_DIFFERENCE,
    raises: null,
    needs: null,
    state: "to do",
    mark: [seenOfScan(receipt, beside, readings), itemsSeen, what].join("-"),
    ...over,
  };
}

const contextOf = ({ on, today }: Look, { year }: Receipt): KnownContext => ({
  rules: on.aliases.vendors,
  personalCards: on.program.personalCards,
  today,
  oldestYear: oldestYearOf(on.program.financeSheets),
  named: year.loaded.named,
});

/** A receipt that is on no bank line. */
const asOpen = ({ main, pages, year }: Receipt): OpenReceipt => ({
  entry: main,
  pages,
  ...(isReadForLine(year, main) ? { isReadForLine: true } : {}),
});

const isReadForLine = ({ loaded }: LookedYear, { fileId }: ManifestEntry): boolean =>
  loaded.readBy.get(fileId) === "line";

/**
 * The reading to store on each page that has none: what the receipt reads as on this line, all its pages together. One read
 * for a line before counts only while the receipt is on it: another line has another vendor, and may have another total.
 * Somebody can have linked it by hand on another since, so the vendor read has to be this line's. Another line of the same
 * vendor may have another total or day, and nothing says which line a reading was made for. So a page still in the inbox,
 * which gets its name yet, is read again, and what is stored counts when it says the same.
 * Null when its PDF can't be fetched, and "still-reading" while the Mac is at it.
 */
async function readingsOn(
  look: Look,
  receipt: Receipt,
  { line, isOn }: Pick<Filing, "line" | "isOn">,
): Promise<{ readings: Readings; isTotalSure: boolean } | null | "still-reading"> {
  const { main, pages, year } = receipt;
  const isOfLine = ({ read }: ManifestEntry): boolean =>
    read !== null &&
    !("unreadable" in read) &&
    read.vendor === asStored({ ...read, vendor: storableVendor(line.row.vendor) }, "line").vendor;
  const counts = (page: ManifestEntry): boolean =>
    !isReadForLine(year, page) || (isOn && page.status === "filed" && isOfLine(page));
  const unread = pages.filter((p) => readingOf(p) === null || !counts(p));
  if (unread.length === 0) return { readings: NO_READINGS, isTotalSure: true };
  let read = counts(main) ? main.read : null;
  let isTotalSure = true;
  if (read === null || "unreadable" in read) {
    const { known } = look;
    const picked = knownLine(look, line);
    const found = await look.on.receipts.readingOn(asOpen(receipt), picked, known, contextOf(look, receipt));
    if (found === null || found === "still-reading") return found;
    // As the scan's file gives it back: it names the file, and the sheet's vendor may hold a bank identifier.
    read = asStored(found.reading, "line");
    ({ isTotalSure } = found);
  }
  const reading = read;
  // A click stored just this, so where its total wasn't sure the admin has said already that it is right.
  if (isOn && unread.every((p) => isDeepStrictEqual(p.read, reading)))
    return { readings: NO_READINGS, isTotalSure: true };
  return { readings: new Map(unread.map((p) => [p.fileId, reading])), isTotalSure };
}

async function onLine(
  look: Look,
  ask: Extract<Ask, { do: "file" }>,
  receipt: Receipt,
  items: StoredLine[],
  line: FoundLine,
): Promise<Worked | NoPlan> {
  const { main, pages } = receipt;
  const { program } = look.on;
  const { row } = line;
  const isOn = row.receiptFileId !== null && receipt.files.has(row.receiptFileId);
  const why = notOpen(look, receipt, isOn ? row : null);
  if (why !== null) return no(why);
  if (!isOn && row.hasReceipt && !row.oldMark) return no(BY_HAND_SAYS.hasReceipt);
  const moving = pages.filter((p) => p.status === "new");
  const elsewhere = moving.length === 0 ? null : otherMonth(row, program);
  if (elsewhere !== null && !look.years.some((y) => y.of.year === row.date!.year)) return no(elsewhere.yearShut);
  const asFile = { md5s: pages.map((p) => p.md5), own: receipt.files, card: readingOf(main)?.card ?? null };
  const same = isOn ? null : sameFileOnLine(look.years, asFile, look.on.contents, program);
  if (same !== null) return no(same);
  const found = await readingsOn(look, receipt, { line, isOn });
  if (found === null) return no(BY_HAND_SAYS.notFetched);
  if (found === "still-reading") return no(BY_HAND_SAYS.stillReading);
  const { readings, isTotalSure } = found;
  const read = (readings.get(main.fileId) ?? main.read) as RawReading;
  const reading = readingOf({ ...main, read })!;
  if (main.mdr && !lineFitsForm(row, reading)) return no(BY_HAND_SAYS.otherForm);

  const differs = reasonAsk(reading.amountCents, row.amountCents);
  const isNoted = differs.ask || main.mdr === true;
  const { cell: details } = cellsOf(line).Details;
  if (!isOn && isNoted && (details.formula || details.links.length + details.chipUris.length > 0))
    return no(BY_HAND_SAYS.detailsHeld);
  const given = ask.reason ?? null;
  // On its line already, its note is there too: they are one write.
  const checked =
    isOn && given === null
      ? { ok: true as const, reason: null, words: null }
      : checkReason(differs, { reason: given, words: ask.words ?? null });
  const reason = checked.ok ? checked.reason : null;
  const words = checked.ok ? checked.words : null;
  const note = main.mdr
    ? MDR_NOTE
    : reason === null
      ? null
      : differenceNote(program, reading.amountCents, row.amountCents, reason, words);
  const total = formatMoneyIn(program.moneyFormat, reading.amountCents);
  // Also when it's on the line: a click stores the reading first, so without one somebody put its link there by hand.
  const isUnsaid = !isTotalSure && ask.isTotalRight !== true;
  // A purchase of the same amount would go there with nothing to stop it, and a refund can't always be told from one.
  const isMoneyIn = knownLine(look, line).moneyIn === true;
  const isUnasked = !isOn && isMoneyIn && ask.isTotalRight !== true;
  // One word answers all that is asked, so a line with two such questions has both in one.
  const toLookAt: Plan["needs"] = isUnasked
    ? {
        field: "money-in",
        why: `This bank line is money in. Look at the receipt, and say whether it is for a refund or other money in, of ${total}.`,
      }
    : isUnsaid
      ? {
          field: "total",
          why: `The receipt's total isn't sure. Look at the receipt, and say whether it is ${total}.`,
        }
      : null;
  const asksMonth: Plan["needs"] =
    elsewhere === null || ask.isTotalRight === true
      ? null
      : { field: "month", why: [elsewhere.asks, ...(toLookAt === null ? [] : [toLookAt.why])].join(" ") };

  const beside: BesideManifest = { ...receipt.beside };
  if (reason !== null) beside.difference = reason;
  else if (!isOn) delete beside.difference;
  const notLines = (beside.notLines ?? []).filter((m) => m !== lineMark(line.subject));
  if (notLines.length > 0) beside.notLines = notLines;
  else delete beside.notLines;

  const itemsSeen = seenOfItems(items);
  const { amount, date, kind, paidBy } = read;
  const vendor = shownVendor(read.vendor, reading.card);
  // A line that became money in since is another one to the admin, who wasn't asked about it.
  const seen = `${lineSeen(line, isNoted)}${isMoneyIn ? "-in" : ""}`;
  const plan = planned({ receipt, itemsSeen, beside, readings }, seen, {
    filesTo: filesToWords(look, reading.card, row),
    goesTo: goesTo(look, main, reading, row),
    line: line.name,
    reads: { vendor, amount, date, kind, paidBy, isNew: readings.has(main.fileId), isTotalSure },
    note: isOn ? null : note,
    replaces: row.oldMark ? BY_HAND_SAYS.oldMark : null,
    differs,
    needs: asksMonth ?? toLookAt ?? (checked.ok ? null : { field: checked.field, why: checked.why }),
    state: !isOn ? "to do" : moving.length + items.length > 0 ? "begun" : "done",
  });
  const filing = { line, isOn, reason };
  return { plan, ask, receipt, items, itemsSeen, raise: null, filing, aside: null, beside, readings, moving };
}

/**
 * What to say of a line whose date isn't in its tab's month, as when it was mistyped: the receipt's file goes by the date.
 * `yearShut` is for a year with no open finance sheet, whose receipts no page of the app shows. Null when the two agree.
 */
function otherMonth({ date, tab }: InboxSheetRow, program: Program): { asks: string; yearShut: string } | null {
  const own = parseMonthTab(tab)!;
  const { year, month } = date!;
  if (own.year === year && own.month === month) return null;
  const named = (of: { year: number; month: number }) => `${MONTH_NAMES[of.month - 1]!} ${of.year}`;
  const says = `This bank line is in ${named(own)}, but its date is ${formatDateFor(program, date!)}.`;
  return {
    asks: `${says} If the date is right, the receipt goes in the folder of ${named(date!)}. If it's wrong, ask support to correct it first.`,
    yearShut: `${says} The app has no open finance sheet for ${year}. Ask support to correct the date.`,
  };
}

/**
 * It's stored on the scan, and the receipt's item turns into the one a run would raise for a receipt that waits for its bank
 * line, whatever else might fit: another line is the next run's to offer. An open item that says it already stays, with the
 * day it has waited from.
 */
async function notThisLine(
  look: Look,
  ask: Extract<Ask, { do: "not this line" }>,
  receipt: Receipt,
  open: StoredLine[],
): Promise<Worked | NoPlan> {
  const why = notOpen(look, receipt);
  if (why !== null) return no(why);
  const lines = ask.lines.flatMap((name) => lineNamed(look, name) ?? []);
  if (lines.length === 0 || lines.length < ask.lines.length) return no(BY_HAND_SAYS.lineGone);

  const marks = lines.map((l) => lineMark(l.subject));
  const before = receipt.beside.notLines ?? [];
  const beside = { ...receipt.beside, notLines: [...before.filter((m) => !marks.includes(m)), ...marks] };
  const { program, arrived, receipts } = look.on;
  const it = asOpen(receipt);
  const [found] = await receipts.lines([it], [], contextOf(look, receipt));
  const known: KnownReceipt = {
    receipt: it,
    text: { ok: true, from: "stored", pages: [] },
    answer: found?.answer === "cash" ? "cash" : "not-yet",
    lines: [],
    mayChange: false,
  };
  const raised = (stored: readonly ItemLine[]): Raised | undefined =>
    planReadingItems({
      manifest: receipt.year.loaded.manifest,
      known: [known],
      noted: [],
      arrived,
      stored,
      today: look.today,
      inbox: program.receiptsInboxFolder,
      formats: program,
    }).raise[0];
  const item = raised([]);
  if (item === undefined) return no(BY_HAND_SAYS.cantTell);
  const raise = raised(look.items) ?? null;
  const items = raise === null ? open.filter((l) => formatKey(l.key) !== formatKey(item.key)) : open;
  const label = open.find((l) => l.label !== "")?.label ?? "";
  const itemsSeen = seenOfItems(open);
  const readings = NO_READINGS;
  const isSaid = marks.every((m) => before.includes(m));
  const plan = planned({ receipt, itemsSeen, beside, readings }, fingerprintOf(lines.map((l) => lineSeen(l, false))), {
    raises: KINDS.get(item.key.kind)!.name,
    state: !isSaid ? "to do" : raise === null && items.length === 0 ? "done" : "begun",
  });
  return {
    plan,
    ask,
    receipt,
    items,
    itemsSeen,
    raise: raise && { ...raise, label },
    filing: null,
    aside: null,
    beside,
    readings,
    moving: [receipt.main],
  };
}

/** The mark is the same for every reason: the page has one, and the admin gives the reason with the click. */
async function setAside(
  look: Look,
  ask: Extract<Ask, { do: "set aside" }>,
  receipt: Receipt,
  items: StoredLine[],
): Promise<Worked | NoPlan> {
  const { main, pages, beside } = receipt;
  let aside: Aside | null = null;
  if (asideFor(main) !== ask.reason) {
    const why = notOpen(look, receipt);
    if (why !== null) return no(why);
    const found = await whereAside(look, ask, receipt);
    if (typeof found === "string") return no(found);
    aside = found;
  }
  const itemsSeen = seenOfItems(items);
  const readings = NO_READINGS;
  const state = aside !== null ? "to do" : items.length > 0 ? "begun" : "done";
  const plan = planned({ receipt, itemsSeen, beside, readings }, "aside", { state });
  // The first page last: until it moves, the receipt is open and whole.
  const moving = aside === null ? [] : [...pages.slice(1), main];
  return { plan, ask, receipt, items, itemsSeen, raise: null, filing: null, aside, beside, readings, moving };
}

/** Where it goes for this reason and what is stored, or why it can't be. */
async function whereAside(
  look: Look,
  { reason, copyOf }: Extract<Ask, { do: "set aside" }>,
  receipt: Receipt,
): Promise<Aside | string> {
  if (reason === "copy") {
    const kept = copyOf ? await keptIn(look, receipt, copyOf) : BY_HAND_SAYS.copyOfWhat;
    return typeof kept === "string" ? kept : { folder: "duplicates", decision: {}, kept };
  }
  const card = reason === "not-ours" ? await personalCardOn(look, receipt) : { digits: null };
  if (typeof card === "string") return card;
  return card.digits === null
    ? { folder: "not-business", decision: { discarded: ASIDE_SAYS[reason] }, kept: null }
    : { folder: "personal-cards", decision: { personalCard: card.digits }, kept: null };
}

/**
 * The one card of Settings' Personal cards that the receipt shows. Any other card may be the program's own, or misread, so it
 * counts as none. Or why it can't be told yet: a click then writes nothing, or the receipt would go to the wrong folder.
 */
async function personalCardOn(look: Look, receipt: Receipt): Promise<{ digits: string | null } | string> {
  const { personalCards } = look.on.program;
  if (personalCards.length === 0) return { digits: null };
  const open = asOpen(receipt);
  const stored = open.isReadForLine ? null : readingOf(receipt.main);
  let cards = [stored?.card ?? ""];
  if (stored === null) {
    const text = await look.on.receipts.read(open);
    if (!text.ok && text.why === "not-fetched") return BY_HAND_SAYS.notFetched;
    if (!text.ok && text.why === "still-reading") return BY_HAND_SAYS.stillReading;
    cards = text.ok ? readPayment(text.pages.join("\n\n"), personalCards).cards : [];
  }
  const known = cards.filter((c) => personalCards.includes(c));
  return { digits: known.length === 1 ? known[0]! : null };
}

/**
 * The first page of the receipt that a copy is a copy of, or why it can't be noted. One that waits is looked for in every
 * open year's folders. For one on a bank line, the file under Receipt will do, however it got there and wherever it lies: it
 * is only read, and the copy keeps its ID.
 */
async function keptIn(look: Look, { main, year }: Receipt, copyOf: CopyOf): Promise<KeptScan | string> {
  if ("scan" in copyOf) {
    const kept = look.years.find(({ loaded }) =>
      openReceipts(loaded.manifest).some((r) => r.entry.fileId === copyOf.scan && r.entry !== main),
    );
    return kept === undefined ? BY_HAND_SAYS.keptGone : { fileId: copyOf.scan, in: kept.loaded };
  }
  // The search gives only lines with a file, so one with none, such as N/A, changed since.
  const receiptFileId = lineNamed(look, copyOf)?.row.receiptFileId ?? null;
  if (receiptFileId === null) return BY_HAND_SAYS.keptGone;
  for (const { loaded } of look.years) {
    const { entries } = loaded.manifest;
    const page = entries.find((e) => e.fileId === receiptFileId || e.filed?.merged?.fileId === receiptFileId);
    if (page === undefined) continue;
    const kept = entries.find((e) => e.parts?.includes(page.driveName)) ?? page;
    return asideFor(kept) === null ? { fileId: kept.fileId, in: loaded } : BY_HAND_SAYS.keptGone;
  }
  // A load leaves out what a later version saved, and the admin can update by themselves.
  if (look.years.some((y) => y.loaded.notes.some((n) => n.fileId === receiptFileId && n.kind === "later-version")))
    return LATER_VERSION;
  // No scan: an Amazon invoice, or a file that somebody linked by hand. One that is marked as set aside may be a copy of this
  // very receipt: then each would be left out for the other.
  for (const { loaded } of look.years) {
    const file = loaded.files.get(receiptFileId);
    if (file === undefined) continue;
    return isMarkedAside(file.decisions) ? BY_HAND_SAYS.keptGone : { fileId: receiptFileId, in: loaded };
  }
  // In no open year's folders, such as one in a finished year's.
  const outside = await year.of.scans.fileOutside(receiptFileId);
  return typeof outside === "string" ? OUTSIDE_SAYS[outside] : outside;
}

const OUTSIDE_SAYS = {
  gone: BY_HAND_SAYS.keptFileGone,
  "later-version": LATER_VERSION,
  "set-aside": BY_HAND_SAYS.keptGone,
} as const;

/** Every cell the write rests on: the line's and its columns' names, and those that close its items. */
export async function seenIn(
  { itemReader }: Pick<ClickLook, "itemReader">,
  {
    filing,
    items,
    plan,
  }: Pick<Worked, "items"> & {
    filing: Pick<Filing, "line" | "isOn"> | null;
    plan: Pick<Plan, "note">;
  },
): Promise<SeenAt[]> {
  const seen: SeenAt[] = [];
  if (filing !== null && !filing.isOn) {
    const { line } = filing;
    const tab = line.tab.title;
    const cells = cellsOf(line);
    const header = headerRowOf(line.tab);
    const at = { where: "Finance sheet" as const, tab, row: line.row.rowIndex };
    for (const name of LINE_COLUMNS)
      seen.push({ ...at, row: header, col: cells[name].col, seen: cells[name].header.text, stays: "compared" });
    for (const name of ["Date", "Vendor", "Amount"] as const)
      seen.push({ ...at, col: cells[name].col, seen: cells[name].cell.text, stays: "compared" });
    if (line.row.oldMark) {
      // The only filled cells a filing may write over. The Category says, with them, that the N/A is an old one.
      for (const name of ["Receipt", "Details"] as const)
        seen.push({ ...at, col: cells[name].col, seen: cells[name].cell.text });
      seen.push({ ...at, col: cells.Category.col, seen: cells.Category.cell.text, stays: "compared" });
    } else seen.push({ ...at, col: cells.Receipt.col, seen: "", holdsNothing: true });
    if (plan.note !== null && !line.row.oldMark) {
      const { col, cell } = cells.Details;
      seen.push({ ...at, col, seen: cell.text, ...(cell.text === "" ? { holdsNothing: true as const } : {}) });
    }
  }
  // Made-up values: which cells close a line is the same whatever the time, the person and the Change will be.
  const closing = { do: "close", how: "?", at: localIso(new Date(0), 0), by: { person: "?" }, change: "?" } as const;
  for (const line of items)
    for (const cell of await itemReader.cellsOf(line, closing)) seen.push({ ...cell, where: "Tool spreadsheet" });
  return seen;
}

/** The writes of one click, all of them one Change. A Missing Receipt Form's filing (records.ts) writes by it too. */
export class OneChange {
  private id: string | null = null;
  /** The first thing that went wrong in a call to Google. */
  error: unknown = null;
  /** The write path left the line alone: it changed in the moment since. */
  isLineRefused = false;
  /** The scan's file isn't as the check found it. */
  isScanChanged = false;
  /** The line or an item changed meanwhile, or the receipt can't be filed there: a refusal, and nothing that failed. */
  isRefused = false;
  /** A write of the line's cells failed with no clear no from Google: it may have landed. */
  isLineUnsure = false;
  uploaded = false;
  /** Whether the line's own write was sent. */
  isLineSent = false;
  /** The folders found so far, by their parent and name: a click looks each up once. One that clicks make can be two. */
  private readonly folders = new Map<string, string[]>();
  /** What `listAhead` found in a folder, until it is asked for. */
  private readonly lists = new Map<string, DriveFile[]>();
  private opened: DrivePorts | null = null;
  private readonly rowsBefore: number;

  constructor(
    readonly ports: ByHandWrites,
    private readonly why: string,
    private readonly overwrite: Overwrite,
    private readonly given: GivenIds,
  ) {
    this.rowsBefore = ports.rowsLogged();
  }

  /** Whether anything was logged, and so may be written. */
  get hasBegun(): boolean {
    return this.ports.rowsLogged() > this.rowsBefore;
  }

  under<T>(body: (changeId: () => string) => Promise<T>): Promise<T> {
    return this.noting(() => this.ports.under("by hand", this.why, body, this.overwrite));
  }

  /** The Change's ID; null when it has nothing in the log. */
  async changeId(): Promise<string | null> {
    if (this.id === null && this.hasBegun) await this.under(async (changeId) => void (this.id = changeId()));
    return this.id;
  }

  /**
   * Finds these folders and lists them now, for `runFile`, which takes each list once and asks again for any other. One that
   * fails is left for it to ask.
   */
  async listAhead(paths: readonly (readonly string[])[]): Promise<void> {
    const drive = await this.drive();
    await Promise.allSettled(
      paths.map(async (path) => {
        const id = await findFolderPath(drive, path, false);
        if (id !== null) this.lists.set(id, await drive.listFiles(id));
      }),
    );
  }

  /** One Drive for the whole click: it knows the folders it has been asked for, for the log, and would look again. */
  async drive(): Promise<DrivePorts> {
    this.opened ??= await this.ports.openDrive();
    const { folders, lists, opened: drive } = this;
    const lookUp = async (parent: string, name: string, list: () => Promise<string[]>): Promise<string[]> => {
      const key = `${parent}/${name}`;
      const known = folders.get(key);
      if (known !== undefined) return known;
      const found = await list();
      if (found.length > 0) this.given.seen(key);
      else {
        // Drive's search may not show at once what a click made, also one before this whose answer was lost.
        const made = await this.given.made(drive, { key, name, parent });
        if (made !== null) found.push(made);
      }
      if (found.length > 0) folders.set(key, found);
      return found;
    };
    return {
      ...drive,
      listFiles: async (folder) => {
        const listed = lists.get(folder);
        lists.delete(folder);
        return listed ?? drive.listFiles(folder);
      },
      findFolder: async (parent, name) => {
        const [found = null] = await lookUp(parent, name, async () => {
          const id = await drive.findFolder(parent, name);
          return id === null ? [] : [id];
        });
        return found;
      },
      findFolders: (parent, name) => lookUp(parent, name, () => drive.findFolders(parent, name)),
      createFolder: async (parent, name) => {
        const key = `${parent}/${name}`;
        const makeFolder = (id: string) => drive.createFolder(parent, name, id);
        const made = await this.under(() =>
          this.given.make(drive, () => undefined, { key, name, parent, make: makeFolder }),
        );
        folders.set(key, [made]);
        return made;
      },
      moveFile: (fileId, opts) => this.under(() => drive.moveFile(fileId, opts)),
      setProperties: (fileId, properties) => this.under(() => drive.setProperties(fileId, properties)),
      upload: async (opts) => {
        const file = await this.under(() => drive.upload(opts));
        this.uploaded = true;
        return file;
      },
    };
  }

  /**
   * The line's own tab, as `runFile` needs it. Until the line is written it is as the line was just found in it: the write
   * path reads it again right before that write, and compares. `lastLook` is asked just before then, and refuses by throwing.
   * `tabs` is the sheet's list of them, read beside that look at the line.
   */
  lineSheet(
    sheets: SheetsPorts,
    line: FoundLine,
    tabs: readonly TabInfo[],
    lastLook: () => Promise<unknown>,
  ): InboxRunPorts["sheets"] {
    const { tab, row } = line;
    this.ports.assign("by hand", this.why, { cells: [{ tab: tab.title, row: row.rowIndex }] });
    const cells = structuredClone(tab.cells);
    const { Receipt, Details } = cellsOf(line);
    /**
     * With an old N/A, what Details get once the receipt goes on: the filing's note, or nothing. Null once that is in, and
     * for any other line. `runFile` fills only empty cells, so it is given both as empty, and the write path has what they
     * hold to compare and to log. They always go in one write: with one of them in, nothing says any more that the N/A is
     * an old one.
     */
    let details: CellWrite | null = null;
    if (row.oldMark) {
      cells[row.rowIndex]![Receipt.col] = EMPTY_CELL;
      cells[row.rowIndex]![Details.col] = EMPTY_CELL;
      details = { row: row.rowIndex, col: Details.col, value: { kind: "clear" } };
    }
    return {
      listTabs: async () => tabs.filter((t) => t.title === tab.title),
      readCells: async (title, range) =>
        this.isLineSent ? this.noting(() => sheets.readCells(title, range)) : structuredClone(cells),
      writeCells: async (sheetId, asked) => {
        let writes = asked;
        if (details !== null) {
          details = asked.find((w) => w.col === Details.col) ?? details;
          // After a refused chip the note comes by itself first, and then the chip again.
          if (!asked.some((w) => w.col === Receipt.col)) return;
          writes = [...asked.filter((w) => w.col !== Details.col), details];
        }
        if (!this.isLineSent) await lastLook();
        this.isLineSent = true;
        const before = this.ports.refused().length;
        try {
          await this.noting(() => this.ports.seeing(this.overwrite, () => sheets.writeCells(sheetId, writes)));
        } catch (err) {
          this.isLineUnsure ||= !refusedByGoogle(err);
          throw err;
        }
        // The write path leaves such a line alone without a word, and `runFile` would take the write for made.
        if (this.ports.refused().length === before) return void (details = null);
        this.isLineRefused = true;
        throw new WriteRefused("The bank line changed since it was looked at");
      },
    };
  }

  async noting<T>(body: () => Promise<T>): Promise<T> {
    try {
      return await body();
    } catch (err) {
      this.error ??= err;
      throw err;
    }
  }
}

const DO_AGAIN = "Do it again to finish.";
export const READ_AGAIN = "Something about this receipt changed meanwhile. Read the page again.";

/**
 * Carries out what was checked. It throws only while nothing is logged or written. One that stops later says what is in and
 * what isn't, and asking again does the rest.
 */
export async function writeByHand(
  ports: ByHandWrites,
  on: ByHandOn,
  worked: Worked,
  by: ByHandBy,
): Promise<WrittenByHand> {
  const { plan, ask, receipt, filing, aside } = worked;
  if (plan.state === "done") return { is: "done", change: null };
  const refused = async (why: string = BY_HAND_CHANGED): Promise<WrittenByHand> => ({
    is: "refused",
    why,
    plan: await planByHand(await lookByHand(ports, on), ask),
  });

  const change = new OneChange(ports, whyOf(worked), by.overwrite, by.folders);
  // Asked beside the look, since it takes a few calls. What it says, a failure too, counts only once the look has passed.
  const month = filing !== null && worked.moving.length > 0 ? monthFolder(change, on, filing.line.row) : null;
  const asideTo = aside && asideFolder(change, asideFolders(on.program, on.drive, receipt.year.of.year)[aside.folder]);
  (month ?? asideTo)?.isThere.catch(() => undefined);
  // The look once more, at just what this rests on: the check was a few calls to Google ago.
  // What it reads now also says where the items' lines are when they are closed: the write path compares them once more.
  const openOnce = async (target: SpreadsheetTarget): Promise<SheetsPorts> => {
    const sheets = await ports.openSheets(target);
    return { ...sheets, ...readOnce(sheets) };
  };
  const store = await ItemStore.open({ ...ports, openSheets: openOnce }, on.tool);
  // The tab the line is written on goes by this list, so it is read again too, before anything is written.
  const tabsNow = async () => (await ports.openSheets(filing!.line.year.sheet)).listTabs();
  const [line, itemLines, tabs] = await Promise.all([
    filing === null ? null : lineStill(ports, on, filing.line, worked),
    store.read(),
    month === null ? [] : tabsNow(),
  ]);
  if (filing !== null && line === null) return refused();
  const items = openItems(itemLines, receipt);
  if (typeof items === "string" || seenOfItems(items) !== worked.itemsSeen) return refused();

  /** `next`: what to do about it; none where the same click again would only stop at the same place. */
  const part = async (done: string[], left: string[], next: string[] = [DO_AGAIN]): Promise<WrittenByHand> => {
    if (!change.hasBegun) {
      if (change.isScanChanged) return refused();
      throw change.error ?? new Error("Nothing was written, and nothing says why");
    }
    const { error } = change;
    // The log may be what failed, and then its Change can't be named either.
    const id = await change.changeId().catch(() => null);
    const open = worked.items.length > 0 ? [ITEM_OPEN] : [];
    const refusal = change.isRefused || change.isScanChanged ? { isRefused: true as const } : {};
    return { is: "part", done, left: [...left, ...open, ...next], change: id, error, ...refusal };
  };

  /** Makes the folder when it isn't there. Null once it is; else how the click ends, with `done` and `left` so far. */
  const withFolder = async (folder: ClickFolder, done: string[], left: string[]): Promise<WrittenByHand | null> => {
    try {
      if (!(await folder.isThere)) {
        const why = await folder.whyNotMade();
        // Asked again, it could only be refused again, so there is no plan to offer.
        if (why !== null) return { is: "refused", why, plan: no(why) };
        const held = await folder.makeUnderLock(by);
        if (held !== null) return { is: "locked", why: held };
      }
      // It's there by now, and this click has its ID: neither of them asks Google again.
      receipt.year.of.scans.knows(folder.path, await folder.ids());
      return null;
    } catch (err) {
      change.error ??= err;
      return part(done, left);
    }
  };

  /** Closes its items, and raises the new one. */
  const settled = async (done: string[]): Promise<WrittenByHand> => {
    if (worked.items.length > 0 || worked.raise !== null) {
      const now = ports.now();
      const offset = -now.getTimezoneOffset();
      const raise = [worked.raise ?? []].flat().map(({ label, ...item }) => ({
        ...newLine(item, addedNow(now, offset)),
        label,
      }));
      const closing = { how: howOf(ask), at: localIso(now, offset), by: { person: by.person } };
      try {
        await change.under((changeId) => store.replace(worked.items, raise, { ...closing, change: changeId() }));
      } catch (err) {
        const isChanged = err instanceof ItemLineRefused || err instanceof WriteRefused;
        if (isChanged && !change.hasBegun) return refused();
        change.isRefused ||= isChanged;
        return part(done, worked.raise === null ? [] : ["The Needs attention tab couldn't be updated."]);
      }
    }
    return { is: "done", change: await change.changeId() };
  };

  if (ask.do === "set aside") {
    if (aside === null || asideTo === null) return settled(["It's set aside."]);
    const notMade = `The folder "${asideTo.name}" may not be there yet.`;
    const stopped = await withFolder(asideTo, [], [notMade, "Its file is still in the receipts inbox."]);
    if (stopped !== null) return stopped;
    try {
      await moveAside(change, worked, aside, asideTo.path);
    } catch (err) {
      change.isScanChanged ||= err instanceof ScansChangedError;
      change.error ??= err;
      return part([], [notMoved(receipt)], change.isScanChanged ? [READ_AGAIN] : [DO_AGAIN]);
    }
    return settled([`It's set aside in the folder "${asideTo.name}".`]);
  }

  const { loaded } = receipt.year;
  const { main, pages } = receipt;
  const inbox = receiptsInboxPath(on.program, on.drive, receipt.year.of.year);
  // Changed only now, in the load's own entries: what is saved and what a move carries are worked out from them.
  loaded.beside.set(main.fileId, worked.beside);
  // The click's own choice wins over a line named before it, or the next run would file the receipt there.
  delete main.target;
  const readBy: ReadBy = new Map([...worked.readings.keys()].map((fileId) => [fileId, "line"]));
  for (const page of pages) page.read = worked.readings.get(page.fileId) ?? page.read;
  const decided = new Map<string, Record<string, string>>();
  try {
    for (const { fileId } of worked.moving) decided.set(fileId, await loaded.propertiesOf(fileId, inbox, readBy));
  } catch (err) {
    if (err instanceof ScansChangedError) return refused();
    throw err;
  }
  if (filing !== null && !filing.isOn && pages.length > 1)
    for (const page of pages) page.localPath = await receipt.year.of.scans.localFile(page);

  if (month !== null) {
    const { isOn } = filing!;
    const stopped = await withFolder(month, isOn ? [ON_LINE] : [], [NO_FOLDER, ...(isOn ? [] : [NOT_ON_LINE])]);
    if (stopped !== null) return stopped;
  }

  const done: string[] = [];
  // Before the line, so that a run can finish the filing by it, and the reason isn't lost. A move carries its own.
  if (!filing?.isOn) {
    const saving = [...decided].filter(([, changes]) => sayMore(changes));
    // Beside the saving, which changes nothing that a list of a folder is asked for.
    const folders = month === null ? [] : [inbox, month.path];
    const listing = change.listAhead(folders).catch(() => undefined);
    try {
      const drive = await change.drive();
      for (const [fileId, changes] of saving) await drive.setProperties(fileId, changes);
    } catch {
      return part([], ["What was decided about the receipt may not be saved.", ...(filing ? [NOT_ON_LINE] : [])]);
    } finally {
      await listing;
    }
    if (saving.length > 0 || filing === null) done.push("What was decided about the receipt is saved.");
  }
  if (line !== null) {
    const isIn = worked.moving.length === 0;
    const filed: FiledOn = isIn
      ? { isOnLine: true, isMoved: true, refused: null }
      : await fileOn(change, on, worked, { line, tabs }, by, readBy).catch((err: unknown) => {
          // It throws only on a read before the line's write, but by now what was decided may be saved.
          if (!change.hasBegun) throw err;
          change.error ??= err;
          return { isOnLine: false, isMoved: false, refused: null };
        });
    if (filed.refused !== null && !change.hasBegun) return refused(filed.refused);
    if (!filed.isOnLine) {
      change.isRefused ||= filed.refused !== null;
      const notOn = change.isLineUnsure
        ? "It isn't known whether the receipt is on the bank line: Google didn't answer."
        : change.isScanChanged
          ? // The other Mac may have put it there.
            "This click didn't put the receipt on the bank line."
          : NOT_ON_LINE;
      const ONE_PDF = "Its pages are one PDF in the month's folder.";
      if (change.uploaded)
        done.push(change.isLineUnsure ? ONE_PDF : `${ONE_PDF} It stays there, and nothing points at it.`);
      if (filed.refused === BY_HAND_CHANGED) return part(done, [notOn], [READ_AGAIN]);
      return filed.refused === null ? part(done, [notOn]) : part(done, [notOn, filed.refused], []);
    }
    done.push(ON_LINE);
    if (!filed.isMoved) return part(done, [notMoved(receipt)], change.isScanChanged ? [READ_AGAIN] : [DO_AGAIN]);
    done.push("Its file is in the month's folder.");
  }
  return settled(done);
}

/** Moves the files that are left, each with why it is set aside. */
async function moveAside(
  change: OneChange,
  { receipt, moving }: Worked,
  { decision, kept }: Aside,
  path: readonly string[],
): Promise<void> {
  const { main, pages, year } = receipt;
  const { loaded } = year;
  // Only in the load's own entries, which what a move carries is worked out from: a page isn't saved from there. They have
  // to hold together, so no page of a receipt that is set aside is linked.
  delete main.parts;
  for (const page of pages) {
    for (const before of ["discarded", "personalCard", "onSheet"] as const) delete page[before];
    Object.assign(page, decision);
    if (kept !== null) loaded.copyOf.set(page.fileId, kept);
  }

  const drive = await change.drive();
  const folders = await findMonthFolders(drive, path, false);
  // Its name too: an entry may have its file ID for one, which a move would write to Drive.
  const lying = await Promise.all(
    moving.map(async ({ fileId }) => {
      const { name, parents } = await drive.getFile(fileId);
      // One in no folder isn't as it was loaded, which the last look refuses.
      return { fileId, name, from: parents?.[0] ?? "" };
    }),
  );
  // An earlier click may have moved some, into either folder. The first page is open, so it is in the inbox.
  const left = lying.filter(({ from }) => !folders.includes(from));
  // The last look at each file.
  const scans = await Promise.all(
    left.map(async (file) => ({ ...file, properties: await loaded.propertiesOf(file.fileId, path) })),
  );
  const { error } = await moveOutOfInbox(drive, {
    inboxId: lying.at(-1)!.from,
    path,
    scans,
    why: "",
    keys: NO_KEYS,
    dryRun: false,
    taken: new Map(),
  });
  if (error !== null) throw change.error ?? new Error(error);
}

const ITEM_OPEN = "Its item on the Needs attention tab is still open.";
const ON_LINE = "The receipt is on the bank line.";
const NOT_ON_LINE = "The receipt isn't on the bank line.";
const NO_FOLDER = "The month's folder may not be there yet.";
/** A move whose answer was lost may have landed. */
const notMoved = ({ pages }: Receipt): string =>
  `It isn't known whether ${pages.length > 1 ? "all of its pages are" : "its file is"} out of the receipts inbox.`;

/** A folder that a click puts a receipt in: a month's, or one for receipts that are set aside. */
export interface ClickFolder {
  path: readonly string[];
  name: string;
  isThere: Promise<boolean>;
  /** Empty when it isn't there. There can be two, the older one first. */
  ids: () => Promise<string[]>;
  /** Why the click does not make it; null when it can. */
  whyNotMade: () => Promise<string | null>;
  /** Gives who holds the lock when it can't be made now. */
  makeUnderLock: (by: Pick<ByHandBy, "whileLocked">) => Promise<string | null>;
}

/** `said`: what it is called in a sentence. The click makes the last folder of the path, and none above that. */
function clickFolder(change: OneChange, path: readonly string[], said: string): ClickFolder {
  const foldersNow = async () => findMonthFolders(await change.drive(), path, false);
  return {
    path,
    name: path.at(-1)!,
    isThere: foldersNow().then((found) => found.length > 0),
    ids: foldersNow,
    whyNotMade: async () => {
      const drive = await change.drive();
      for (let depth = 1; depth < path.length; depth++)
        if ((await findFolderPath(drive, path.slice(0, depth), false)) === null)
          return `Google Drive has no folder "${path[depth - 1]!}" for ${said} to go in. Tell support.`;
      return null;
    },
    makeUnderLock: async ({ whileLocked }) => {
      const drive = await change.drive();
      // It looks again once it holds the lock: the other Mac may have made it since.
      const held = await whileLocked(() => findMonthFolders(drive, path, true));
      return "refused" in held ? held.refused : null;
    },
  };
}

const asideFolder = (change: OneChange, path: readonly string[]): ClickFolder =>
  clickFolder(change, path, `the folder "${path.at(-1)!}"`);

/**
 * The folder of the line's month, which the click makes only when that is the month of the tab the line is on: a year typed
 * wrong in the line's date would get a folder that no page of the app looks in.
 */
export function monthFolder(
  change: OneChange,
  on: Pick<ByHandOn, "program" | "drive">,
  { date, tab }: Pick<InboxSheetRow, "date" | "tab">,
): ClickFolder {
  const path = monthFolderPath(on.program, on.drive, date!.year, date!.month);
  const folder = clickFolder(change, path, "the month's folder");
  const own = parseMonthTab(tab);
  if (own !== null && own.year === date!.year && own.month === date!.month) return folder;
  const why = `The date on that bank line isn't in the month of its tab, "${tab}", and Google Drive has no folder "${folder.name}". Ask support to look at it.`;
  return { ...folder, whyNotMade: async () => why };
}

function whyOf({ ask, aside, filing }: Worked): string {
  if (ask.do === "set aside")
    return aside === null
      ? "The admin finished setting a receipt aside"
      : `The admin set a receipt aside: ${ASIDE_SAYS[ask.reason]}`;
  if (filing === null) return "The admin said a receipt isn't on that bank line";
  if (filing.isOn) return "The admin finished filing a receipt";
  const what = "The admin filed a receipt";
  return filing.reason === null ? what : `${what}: ${reasonValue(filing.reason)}`;
}

/** How its item ended, as the list shows it. */
const howOf = (ask: Ask): string => HOW[ask.do];
const HOW: Readonly<Record<Ask["do"], string>> = {
  file: "The admin filed it",
  "not this line": "The admin said it isn't on that bank line",
  "set aside": "The admin set it aside",
};

/** The line as it is now, when it is where it was and shows what it showed; else null. */
async function lineStill(
  ports: ByHandWrites,
  on: ByHandOn,
  was: FoundLine,
  { plan, receipt }: Worked,
): Promise<FoundLine | null> {
  const year: ByHandYear = was.year;
  const sheets = await ports.openSheets(year.sheet);
  const tab = { ...was.tab, cells: await sheets.readCells(was.tab.title) };
  const isNoted = plan.differs.ask || receipt.main.mdr === true;
  const [now, ...more] = linesOf(year, tab, on.program).filter((l) => l.name.key === was.name.key);
  if (now === undefined || more.length > 0 || now.row.rowIndex !== was.row.rowIndex) return null;
  return lineSeen(now, isNoted) === lineSeen(was, isNoted) ? now : null;
}

interface FiledOn {
  isOnLine: boolean;
  /** All its pages are out of the inbox. */
  isMoved: boolean;
  /** Why nothing was written, when something else than Google was in the way. */
  refused: string | null;
}

/** Files the receipt on the line by `runFile`, which sees only this receipt and this line's tab. */
async function fileOn(
  change: OneChange,
  on: ByHandOn,
  { receipt, plan, filing }: Worked,
  { line, tabs }: { line: FoundLine; tabs: readonly TabInfo[] },
  by: ByHandBy,
  readBy: ReadBy,
): Promise<FiledOn> {
  const { loaded, of } = receipt.year;
  const { main } = receipt;
  const { year, row } = line;
  const sheets = await change.ports.openSheets(year.sheet);
  const drive = await change.drive();
  const pages = structuredClone(receipt.pages);
  const left = { tab: row.tab, row: row.rowIndex + 1, date: row.dateText, amount: row.amountText };
  for (const page of pages) {
    if (page.fileId === main.fileId) page.target = { tab: row.tab, row: row.rowIndex + 1 };
    if (!filing!.isOn || page.status !== "new") continue;
    page.left = left;
    // Its name isn't used again: the file is there.
    if (page.fileId === main.fileId && pages.length > 1)
      page.left = { ...left, merged: { fileId: row.receiptFileId!, name: "" } };
  }
  const shut: { why: string | null } = { why: null };
  /** Once this click has written the line, it moves the file too, whatever was closed since: half a filing helps nobody. */
  const mayGoOn = async (): Promise<void> => {
    if (change.isLineSent) return;
    const why = (await by.whyShut?.()) ?? null;
    if (why === null) return;
    shut.why = why;
    throw new WriteRefused(why);
  };
  /** What the page's file is to carry, once a look says that it is still as this click left it. */
  const carried = async (fileId: string): Promise<Record<string, string>> => {
    try {
      const folder = monthFolderPath(on.program, on.drive, row.date!.year, row.date!.month);
      const [properties] = await change.noting(() =>
        Promise.all([loaded.propertiesOf(fileId, folder, readBy), mayGoOn()]),
      );
      return properties;
    } catch (err) {
      change.isScanChanged ||= err instanceof ScansChangedError;
      throw err;
    }
  };
  const lastLook = () => Promise.all(receipt.pages.map((p) => carried(p.fileId)));
  const result = await runFile(
    {
      sheets: change.lineSheet(sheets, line, tabs, lastLook),
      drive,
      mergePdfs: (paths, outPath) => change.noting(() => by.mergePdfs(paths, outPath)),
      log: () => {},
      keys: NO_KEYS,
    },
    {
      dryRun: false,
      manifest: { entries: pages },
      aliases: on.aliases,
      program: on.program,
      years: [of.year],
      mergedDir: on.mergedDir,
      targets: { sheet: year.sheet, drive: on.drive, production: on.production },
      only: new Set([main.fileId]),
      recover: true,
      ...(plan.note === null ? {} : { notes: new Map([[main.fileId, plan.note]]) }),
      mergedProperties: (first, combined) => combinedCarries(drive, loaded, first, combined, readBy),
      // It also asks before anything is written, only to have a changed scan refused: `lastLook` does that closer to the
      // line's write. With several pages their PDF goes up first, so then it is asked for that too.
      movedProperties: async ({ fileId }) =>
        filing!.isOn || change.isLineSent || pages.length > 1 ? carried(fileId) : {},
    },
  );
  const stuck = result.needsYou.some((n) => n.onlyMoveFailed);
  const isOnLine = result.filed.length + result.finished.length > 0 || stuck;
  if (isOnLine) return { isOnLine, isMoved: !stuck, refused: shut.why };
  if (shut.why !== null) return { isOnLine, isMoved: false, refused: shut.why };
  // The other Mac may have moved it since: it is then missing in the inbox, or is itself the same content in the folder.
  if (change.error === null) await lastLook().catch(() => undefined);
  const isSame = !change.isScanChanged && result.needsYou.some((n) => n.kind === "duplicate");
  const isChanged = change.isLineRefused || change.isScanChanged || result.needsYou.some((n) => n.kind !== "error");
  return { isOnLine, isMoved: false, refused: isSame ? BY_HAND_SAYS.sameContent : isChanged ? BY_HAND_CHANGED : null };
}
