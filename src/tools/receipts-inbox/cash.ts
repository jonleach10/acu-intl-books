// What the app writes on a Cash tab: a receipt for a cash payment, onto a line that is there or on a new one with its running
// balance, and lines for the bank's cash withdrawals and their card fees. Three things reach it: the click for
// a receipt, the bank import's step and the Cash page's card for withdrawals. Each is a one-way door that a test holds.
//
// For a receipt, a scan in the inbox or a PDF the program made:
// 1. `planCash` says where it goes, by the same rule as every cash receipt (cash-book/plan-line.ts). It only reads.
// 2. `checkCash` is the click's check, with the outcome the admin confirmed: it looks and plans again, and names each cell
//    the write rests on for the overwrite only the app may build.
// 3. `fileOnCashTab` looks and plans once more, and then writes. All of it is one Change.
// For the bank's lines, `checkCashLines` and `addCashLines` do the same in a run.
//
// - The tab is opened through the view over the open finance sheets, never in its own sheet: the log keeps its name with the
//   year, and undo finds it by that. A line goes on the tab of its date's year.
// - A new line goes after the tab's last filled one, and its balance rests on the line above (cash-book/add-line.ts). So the
//   write path compares the line above and the empty cells in the read just before it writes, and refuses the line whole
//   when either changed.
// - The order is: a made PDF into the month's folder, the line, its chip, a scan into the month's folder with its reading,
//   its item. One that stops after the line says what is in and what isn't, and undo takes back what is: the line, a made
//   PDF to Duplicates, a scan to the inbox. Asking again finishes nothing, since by then the receipt is on a line.
// - What takes long is read first, the tab after it, and the scan last thing before the line's write, once its month's folder
//   is there. Two Macs don't wait for each other: see by-hand.ts for what that leaves.

import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { scrubBankIds } from "../../shared/bank-ids";
import { CANT_ADD, lastFilledRow, type LineToAdd, type PlacedLines, placeLines } from "../../shared/cash-book/add-line";
import { CASH_COLUMNS, CASH_MATCH_DAYS, cashLineKind, cashTabYear } from "../../shared/cash-book/layout";
import {
  type CashLineOutcome,
  type CashReceipt,
  type ExistingOutcome,
  type NewOutcome,
  planCashLine,
} from "../../shared/cash-book/plan-line";
import {
  planWithdrawalLines,
  TYPED_WITHIN_DAYS,
  type WithdrawalLinesInput,
  type WithdrawalLinesPlan,
} from "../../shared/cash-book/plan-withdrawals";
import { type CashLine, readCashAmount, readCashBook, unreadCashLines } from "../../shared/cash-book/read";
import { GivenIds } from "../../shared/given-ids";
import { monthFolderPath, receiptsInboxPath, type SpreadsheetTarget } from "../../shared/config";
import { addDays, type CalendarDate, daysBetween, formatDate } from "../../shared/dates";
import type { DriveFile } from "../../shared/google/drive";
import { refusedByGoogle } from "../../shared/google-errors";
import type { StoredLine } from "../../shared/items/line";
import { ItemReader, ItemStore } from "../../shared/items/store";
import { formatMoney } from "../../shared/money";
import { PlainError } from "../../shared/plain-error";
import type { SheetsPorts } from "../../shared/ports";
import type { Program } from "../../shared/program";
import { formatDateFor, moneyOf } from "../../shared/program-format";
import { localIso } from "../../shared/run-lock/record";
import { type CellInfo, type CellWrite, HeaderNotFoundError } from "../../shared/sheet-cells";
import { monthTabTitle } from "../../shared/tabs";
import { vendorNameProblem } from "../../shared/vendor-name";
import { checkColumns } from "../../shared/write-path/columns";
import { WriteRefused } from "../../shared/write-path/run";
import { resolveNames } from "../amazon-receipts/naming";
import { driveFileUrl } from "../amazon-receipts/sheet-writes";
import { filesIn, findFolderPath } from "../amazon-receipts/upload";
import {
  BY_HAND_SAYS,
  type ByHandBy,
  type ByHandWrites,
  monthFolder,
  OneChange,
  openItems,
  READ_AGAIN,
  type SeenAt,
  seenIn,
} from "./by-hand";
import { type ByHandOn, type LookPorts, readOnce, type ScannedYear } from "./by-hand-look";
import { ScansChangedError } from "./drive-scans";
import { type ManifestEntry, type RawReading, readingOf } from "./manifest";
import { cashLineWords, linesShowing, sameFileOnLine } from "./on-lines";
import { nameOnRow } from "./run";
import type { LoadedScans } from "./scans";
import { changesTo, contentMark, LATER_VERSION, NOTHING_STORED, type RecordKind } from "./stored-scan";

/** Where cash receipts are filed. */
export interface CashOn extends Pick<ByHandOn, "years" | "tool" | "drive" | "program" | "contents"> {
  /** The open finance sheets as one, whose Cash tabs have their year in their names. */
  finance: SpreadsheetTarget;
}

export type CashDocument =
  /** A scan in the inbox, by its file ID. */
  | { is: "scan"; scan: string }
  /** A PDF the program made of what the admin typed. */
  | { is: "made"; pdf: Uint8Array; record: RecordKind };

export interface CashAsk {
  document: CashDocument;
  /** As the admin has it: it becomes the document's reading. */
  receipt: CashReceipt;
  /** A new line's Category; null for none. */
  category: string | null;
}

/** An outcome the admin can confirm: the plan's own, or one of its choices. */
export type CashChoice = ExistingOutcome | NewOutcome;

/** What the admin saw, and what they chose of it: the plan's own outcome where there was no choice. */
export interface Confirmed {
  plan: CashLineOutcome;
  choice: CashChoice;
}

interface NoPlan {
  ok: false;
  why: string;
}

export type CashPlan =
  | {
      ok: true;
      outcome: CashLineOutcome;
      /** The month's folder, and the file's name in it: one that the folder has already gets a number. */
      goesTo: { folder: string; name: string };
    }
  | NoPlan;

interface CashTab {
  title: string;
  sheetId: number;
  rowCount: number;
  cells: CellInfo[][];
}

/** A scan that waits in an inbox, in the load it came with. */
interface OpenScan {
  entry: ManifestEntry;
  loaded: LoadedScans;
  year: number;
}

/** Where on the tab the receipt goes: a row that is there, or lines to add, whose first is its own. 0-based. */
interface Place {
  row: number;
  placed: PlacedLines | null;
}

/** What was checked, with all that files it: a caller hands it to the write, and reads nothing in it. */
export interface WorkedCash {
  ask: CashAsk;
  confirmed: Confirmed;
  place: Place;
  scan: OpenScan | null;
}

export type CheckedCash =
  | { ok: true; go: WorkedCash; seen: SeenAt[] }
  /** `changed`: the outcome isn't one the plan gives now. `plan` is how it stands. */
  | { ok: false; changed: boolean; why: string; plan: CashPlan };

export type FiledOnCash =
  | {
      is: "done";
      /** The Change to undo. */
      change: string;
      /** What isn't in, though the receipt is filed. `error` is for support's log alone. */
      missed: string | null;
      error: unknown;
    }
  /** It stopped half way: what is in and what isn't, each a sentence. `isRefused`: the scan changed, and nothing failed. */
  | { is: "part"; done: string[]; left: string[]; change: string | null; error: unknown; isRefused?: true }
  /** Nothing was written. `plan` is how it stands now. */
  | { is: "refused"; why: string; plan: CashPlan }
  /** Its month has no folder yet, and the lock to make it under is held. Nothing was written. */
  | { is: "locked"; why: string };

/** `overwrite` is made of the check's `seen`. */
export type CashBy = Omit<ByHandBy, "mergePdfs">;

export const CASH_SAYS = {
  changed: "Something about this cash receipt or the Cash tab changed since you looked. Here is how it stands now.",
  notInInbox: "This receipt isn't in the receipts inbox any more. Read the page again.",
  severalPages: "This receipt has several pages, and only a receipt of one page can go on the Cash tab.",
  aForm: "This is a Missing Receipt Form, which goes on a bank line and not on the Cash tab.",
  withdrawalCategory: "That Category is for cash taken out of the bank. Choose another one for a payment.",
  ...CANT_ADD,
} as const;

const notOpen = (year: number): string =>
  `No finance sheet is open for ${year}, so nothing dated in ${year} can go on a Cash tab.`;
const noCashTab = (year: number): string => `The finance sheet for ${year} has no Cash tab. Tell support.`;

const PDF = "application/pdf";
const C = CASH_COLUMNS;
/** The log's Why. */
const WHY = {
  scan: "The admin filed a cash receipt",
  made: "The admin made and filed a record of a cash payment",
} as const;
/** How a receipt's item ended, as the list shows it. */
const HOW = "The admin filed it on the Cash tab";

const no = (why: string): NoPlan => ({ ok: false, why });

/** Where the receipt goes, or why it can't be filed. It writes nothing. */
export async function planCash(ports: LookPorts, on: CashOn, ask: CashAsk): Promise<CashPlan> {
  const looked = await lookAt(ports, on, ask);
  return looked.ok ? looked.plan : looked;
}

/** Looks and plans again, for the click that sends back what the admin saw and chose. It only reads. */
export async function checkCash(
  ports: LookPorts,
  on: CashOn,
  ask: CashAsk,
  confirmed: Confirmed,
): Promise<CheckedCash> {
  const looked = await lookAt(ports, on, ask);
  if (!looked.ok) return { ok: false, changed: false, why: looked.why, plan: looked };
  const { plan, tab, scan, across } = looked;
  if (!isGiven(plan.outcome, confirmed)) return { ok: false, changed: true, why: CASH_SAYS.changed, plan };
  // Beside lines to choose from, a new one is offered too: the payment may still be on the other year's tab.
  if (confirmed.choice.kind === "new" && across.why !== null)
    return { ok: false, changed: false, why: across.why, plan };
  const place = placeOf(on, ask, tab, confirmed.choice);
  if (!place.ok) return { ok: false, changed: false, why: place.why, plan: place };
  const itemReader = new ItemReader(readOnce(await ports.openSheets(on.tool)));
  const items = scan === null ? [] : openItems(await itemReader.read(), { pages: [scan.entry] });
  if (typeof items === "string") return { ok: false, changed: false, why: items, plan: no(items) };
  const seen = [
    ...seenOnTab(tab, place.placed, place.row),
    ...(await seenIn({ itemReader }, { filing: null, items, plan: { note: null } })),
  ];
  return { ok: true, go: { ask, confirmed, place, scan }, seen };
}

/**
 * Files what was checked. It throws only while nothing is logged or written. One that stops later says what is in and what
 * isn't, and undo takes back what is.
 */
export async function fileOnCashTab(
  ports: ByHandWrites,
  on: CashOn,
  { ask, confirmed, place, scan }: WorkedCash,
  by: CashBy,
): Promise<FiledOnCash> {
  const { document, receipt } = ask;
  const change = new OneChange(ports, WHY[document.is], by.overwrite, by.folders);
  const refused = async (why: string = CASH_SAYS.changed): Promise<FiledOnCash> => ({
    is: "refused",
    why,
    plan: await planCash(ports, on, ask),
  });

  const { year, month: monthNumber } = receipt.date;
  const path = folderOf(on, receipt.date);
  const month = monthFolder(change, on, { date: receipt.date, tab: monthTabTitle(year, monthNumber) });
  const isThere = await month.isThere;
  const whyNotMade = isThere ? null : await month.whyNotMade();
  if (whyNotMade !== null) return { is: "refused", why: whyNotMade, plan: no(whyNotMade) };
  const drive = await change.drive();
  // There can be two folders of the month: neither may have the name yet, and the older one gets the file.
  const inMonth = await filesIn(drive, await month.ids());
  if (scan !== null && inMonth.some((f) => f.md5Checksum === scan.entry.md5))
    return { is: "refused", why: BY_HAND_SAYS.sameContent, plan: no(BY_HAND_SAYS.sameContent) };
  const names = inMonth.map((f) => f.name);
  const goesTo = { folder: path.at(-1)!, name: resolveNames([baseNameOf(receipt)], names)[0]! };
  const store = scan === null ? null : await ItemStore.open(ports, on.tool);
  const sheets = await ports.openSheets(on.finance);

  /** What the scan's file is to carry with its move, once a look says that it is still as the check found it. */
  const carried = (): Promise<Record<string, string>> =>
    scan!.loaded.propertiesOf(scan!.entry.fileId, path, new Map([[scan!.entry.fileId, "admin" as const]]));
  /** Whether the other Mac filed the scan, set it aside or changed it since the check. */
  const isScanChanged = async (): Promise<boolean> => {
    if (scan === null) return false;
    try {
      await carried();
      return false;
    } catch (err) {
      if (err instanceof ScansChangedError) return true;
      throw err;
    }
  };
  let inbox: string | null = null;
  if (scan !== null) {
    inbox = await findFolderPath(drive, receiptsInboxPath(on.program, on.drive, scan.year), false);
    // Changed only now, in the load's own entry: what a move carries is worked out from it.
    scan.entry.read = readingFrom(receipt, readingOf(scan.entry)?.kind);
    // The admin's own choice wins over a bank line named for it before.
    delete scan.entry.target;
    // Before a folder is made for it. The look that counts is the one below, last thing before the line's write.
    if (!isThere && (await isScanChanged())) return refused();
  }
  const across = await acrossNewYear(sheets, on, receipt, dayOf(ports));
  if (confirmed.choice.kind === "new" && across.why !== null) return refused(across.why);
  const tab = await cashTabIn(sheets, year);
  const plan = tab && planOn(on, ask, tab, across, dayOf(ports));
  if (!tab || !plan?.ok || !isGiven(plan.outcome, confirmed)) return refused();
  const now = placeOf(on, ask, tab, confirmed.choice);
  if (!now.ok || !isSamePlace(now, place)) return refused();

  const part = async (done: string[], left: string[]): Promise<FiledOnCash> => {
    if (!change.hasBegun) throw change.error ?? new Error("Nothing was written, and nothing says why");
    const { error } = change;
    const refusal = change.isScanChanged ? { isRefused: true as const } : {};
    // The log may be what failed, and then its Change can't be named either.
    return { is: "part", done, left, change: await change.changeId().catch(() => null), error, ...refusal };
  };

  if (!isThere) {
    try {
      const held = await month.makeUnderLock(by);
      if (held !== null) return { is: "locked", why: held };
    } catch (err) {
      change.error ??= err;
      return part([], ["The month's folder may not be there yet.", "Nothing is on the Cash tab."]);
    }
  }
  // Waiting for the lock takes a while, and the other Mac may have put the scan on a bank line in it.
  try {
    change.isScanChanged = await isScanChanged();
  } catch (err) {
    change.error ??= err;
    return part([], ["Nothing is on the Cash tab."]);
  }
  if (change.isScanChanged) return change.hasBegun ? part([], ["Nothing is on the Cash tab.", READ_AGAIN]) : refused();

  const done: string[] = [];
  let file: Pick<DriveFile, "id" | "name">;
  if (document.is === "scan") file = { id: document.scan, name: goesTo.name };
  else {
    const rowsBefore = ports.rowsLogged();
    try {
      file = await upload(drive, document, receipt, {
        folderId: (await month.ids())[0]!,
        ...goesTo,
      });
    } catch (err) {
      change.error ??= err;
      // Its row is logged before it is sent, so with no row it never was.
      if (refusedByGoogle(err) || ports.rowsLogged() === rowsBefore)
        return part([], [`The record isn't in the folder "${goesTo.folder}".`, "Nothing is on the Cash tab."]);
      const unsure = `It isn't known whether the record is in the folder "${goesTo.folder}": Google didn't answer.`;
      return part([], [unsure, "Nothing is on the Cash tab.", "If it's there, Undo moves it to Duplicates."]);
    }
    done.push(`The record is in the folder "${goesTo.folder}".`);
  }
  const toDuplicates = document.is === "made" ? ["Undo moves the record to Duplicates."] : [];

  if (now.placed !== null) {
    const put = await putLines(change, sheets, tab, now.placed);
    if (put === "refused" && !change.hasBegun) return refused();
    const isMade = document.is === "made";
    if (put === "unknown" || put === "unread") {
      const what =
        put === "unknown"
          ? "It isn't known whether the line is on the Cash tab: Google didn't answer."
          : "The line is on the Cash tab, but the receipt isn't on it: Google didn't answer.";
      return part(done, [what, isMade ? RECORD_WITHOUT_LINE : FINDS_LINE]);
    }
    if (put === "changed") return part(done, [LANDED_ANOTHER, ...(isMade ? [] : [IN_INBOX])]);
    if (put !== "in") {
      const why = put === "refused" ? ["The tab changed meanwhile. Read the page again."] : [];
      // The log has the line, so undo would take the same one, added since by somebody else, for this one.
      const first = isMade && put === "not in" ? ["Undo this first, and then file it again."] : [];
      return part(done, ["The line isn't on the Cash tab.", ...why, ...toDuplicates, ...first]);
    }
    done.push("The line is on the Cash tab.");
  }

  /** Undo clears a line it added, and leaves one that was there. */
  const undoFirst = now.placed === null ? UNDO_OFF_THE_LINE : UNDO_THEN_AGAIN;
  const { isOn, isLogged } = await putReceipt(change, sheets, tab, now, file);
  if (isOn !== true) {
    const notOn =
      isOn === null
        ? "It isn't known whether the receipt is on that line: Google didn't answer."
        : "The receipt isn't on that line.";
    const inInbox = scan === null ? [] : [IN_INBOX];
    if (!change.hasBegun && change.error instanceof WriteRefused) return refused();
    // Undo clears a new line only once the log has its receipt: without, it can't tell the line from one somebody typed.
    if (now.placed !== null && !isLogged)
      return part(done, [notOn, ...inInbox, scan === null ? RECORD_WITHOUT_LINE : FINDS_LINE]);
    // On a line that was there, there is nothing of a scan to undo when its chip isn't in.
    const next = now.placed !== null || (isOn === null && scan !== null) ? [undoFirst] : toDuplicates;
    return part(done, [notOn, ...inInbox, ...next]);
  }
  done.push("The receipt is on that line.");

  let missed: string | null = null;
  if (scan !== null) {
    const { fileId, md5 } = scan.entry;
    try {
      const to = (await month.ids())[0]!;
      const properties = await carried();
      await drive.moveFile(fileId, {
        from: inbox!,
        to,
        name: goesTo.name,
        // As `file` tags each scan it moves into a month's folder.
        appProperties: { receiptMd5: md5 },
        properties,
      });
    } catch (err) {
      change.error ??= err;
      change.isScanChanged = err instanceof ScansChangedError;
      if (change.isScanChanged) return part(done, [NOT_MOVED, now.placed === null ? TAKE_OFF : CLEAR_LINE]);
      return part(done, ["It isn't known whether its file is out of the receipts inbox.", undoFirst]);
    }
    const at = ports.now();
    const closing = { how: HOW, at: localIso(at, -at.getTimezoneOffset()), by: { person: by.person } };
    try {
      // Read now, and not at the check: the other Mac may have labelled the item since.
      const items = openItems(await store!.read(), { pages: [scan.entry] });
      if (typeof items === "string") throw new Error(items);
      if (items.length > 0) await closeItems(change, store!, items, closing);
    } catch (err) {
      change.error ??= err;
      // The write may have landed all the same.
      missed = "The receipt is filed, but the Needs attention tab may not say so.";
    }
  }
  const id = (await change.changeId())!;
  return { is: "done", change: id, missed, error: missed === null ? null : change.error };
}

const IN_INBOX = "Its file is still in the receipts inbox.";
/** The plan looks at the tab first, so the line is never added twice. */
const FINDS_LINE = "File it again. If its line is on the Cash tab, the receipt goes on that one.";
const RECORD_WITHOUT_LINE =
  "Undo this, and then file it again. If it can't be undone, ask support to look at the line.";
/** Somebody typed in the same row between the write path's last look and Google's write. */
const LANDED_ANOTHER =
  "Somebody changed the Cash tab at the same moment, so what is there isn't what the app wrote. Ask support to look at its last lines.";
const UNDO_THEN_AGAIN = "Undo this, which clears the line, and then file it again.";
const UNDO_OFF_THE_LINE = "Undo this, which takes the receipt off the line, and then file it again.";
/** The scan was changed once its line was in: it may be on a bank line by now, so nothing says to file it again. */
const NOT_MOVED = "Something about this receipt changed meanwhile, so its file wasn't moved.";
const CLEAR_LINE = "Undo this, which clears the line. Then read the page again.";
const TAKE_OFF = "Undo this, which takes the receipt off the line. Then read the page again.";

const closeItems = (
  change: OneChange,
  store: ItemStore,
  items: readonly StoredLine[],
  closing: { how: string; at: string; by: { person: string } },
): Promise<unknown> => change.under((changeId) => store.replace(items, [], { ...closing, change: changeId() }));

/** The other year's tab around New Year, for what is planned on the receipt's own. */
interface AcrossNewYear {
  lines: CashLine[];
  /** Why no new line is added: the payment itself waits for its receipt there. Null when none does. */
  why: string | null;
}

type Looked =
  | {
      ok: true;
      plan: Extract<CashPlan, { ok: true }>;
      tab: CashTab;
      scan: OpenScan | null;
      across: AcrossNewYear;
    }
  | NoPlan;

async function lookAt(ports: LookPorts, on: CashOn, ask: CashAsk): Promise<Looked> {
  const { receipt, category, document } = ask;
  const vendorProblem = vendorNameProblem(receipt.vendor.trim());
  if (vendorProblem !== null) return no(vendorProblem);
  const { cashWithdrawalCategory } = on.program;
  // Its kind goes by the Category first, so the balance and the month would count it as cash taken out.
  if (category !== null && cashLineKind(category, "", cashWithdrawalCategory) === "withdrawal")
    return no(CASH_SAYS.withdrawalCategory);
  const { year } = receipt.date;
  if (!on.years.some((y) => y.year === year)) return no(notOpen(year));
  const scan = document.is === "scan" ? await scanIn(on, document.scan) : null;
  if (typeof scan === "string") return no(scan);
  const sheets = await ports.openSheets(on.finance);
  const tab = await cashTabIn(sheets, year);
  if (tab === null) return no(noCashTab(year));
  const across = await acrossNewYear(sheets, on, receipt, dayOf(ports));
  const plan = planOn(on, ask, tab, across, dayOf(ports));
  if (!plan.ok) return plan;
  // Nothing but a new line, or a copy by this year's lines, which isn't one while the payment itself waits on the other tab.
  if (across.why !== null && !givenBy(plan.outcome).some((g) => g.kind === "existing")) return no(across.why);
  return { ok: true, plan, tab, scan, across };
}

/**
 * Around New Year the payment may be on the other year's tab already, and a new line would count it twice. One that waits
 * there with this vendor, or with none, stops it. Any other that fits is named in the plan's question. Only a line of the
 * receipt's own year can be filed on.
 */
async function acrossNewYear(
  sheets: SheetsPorts,
  { years, program }: CashOn,
  receipt: CashReceipt,
  today: CalendarDate,
): Promise<AcrossNewYear> {
  for (const days of [-CASH_MATCH_DAYS, CASH_MATCH_DAYS]) {
    const { year } = addDays(receipt.date, days);
    if (year === receipt.date.year || !years.some((y) => y.year === year)) continue;
    const tab = await cashTabIn(sheets, year);
    if (tab === null) continue;
    const lines = readCashBook(tab.cells, program);
    // Of several that fit, each by itself: one of them may be sure.
    const own = lines
      .map((line) => planCashLine({ lines: [line], receipt, today, program }))
      .flatMap((p) => (p.ok && p.outcome.kind === "existing" ? [p.outcome.line] : []))[0];
    if (own === undefined) return { lines, why: null };
    const line = cashLineWords({ ...own, cents: own.amountCents }, program);
    const why = `A payment on the Cash tab of ${year} fits this receipt: ${line}. If it's the same payment, ask support to put the receipt on that line. If not, correct the receipt's date.`;
    return { lines, why };
  }
  return { lines: [], why: null };
}

/** The plan on the tab as it was read. A new line that couldn't be added is told of before the click. */
function planOn(on: CashOn, ask: CashAsk, tab: CashTab, across: AcrossNewYear, today: CalendarDate): CashPlan {
  const { program } = on;
  const { receipt } = ask;
  const lines = readCashBook(tab.cells, program);
  const planned = planCashLine({ lines, otherYear: across.lines, receipt, today, program });
  if (!planned.ok) return planned;
  const { outcome } = planned;
  const [only, ...others] = givenBy(outcome);
  if (only?.kind === "new" && others.length === 0) {
    const place = placeOf(on, ask, tab, only);
    if (!place.ok) return place;
  }
  return { ok: true, outcome, goesTo: { folder: folderOf(on, receipt.date).at(-1)!, name: baseNameOf(receipt) } };
}

/** What an outcome gives to confirm. A copy has none. */
function givenBy(outcome: CashLineOutcome): CashChoice[] {
  if (outcome.kind === "copy") return [];
  return outcome.kind === "choose" ? outcome.choices.map((c) => c.files) : [outcome];
}

/** Whether the plan is still the one the admin saw, word for word and row for row, and gives what they chose. */
const isGiven = (now: CashLineOutcome, { plan, choice }: Confirmed): boolean =>
  isDeepStrictEqual(now, plan) && givenBy(now).some((g) => isDeepStrictEqual(g, choice));

/** Where the outcome is written. It refuses what the write path would: the admin is told in words, and nothing is begun. */
function placeOf(
  { program }: Pick<CashOn, "program">,
  { category }: Pick<CashAsk, "category">,
  tab: CashTab,
  outcome: CashChoice,
): ({ ok: true } & Place) | NoPlan {
  if (outcome.kind === "existing") {
    const problem = columnsProblem(tab, tab.cells);
    return problem === null ? { ok: true, row: outcome.line.row - 1, placed: null } : no(problem);
  }
  const line: LineToAdd = {
    kind: "payment",
    ...outcome.line,
    category: scrubBankIds((category ?? "").trim()),
    receipt: "",
  };
  const placed = placeOn(tab, [line], program);
  return placed.ok ? { ok: true, row: placed.placed.rows[0]!, placed: placed.placed } : placed;
}

function placeOn(
  tab: CashTab,
  lines: readonly LineToAdd[],
  program: Pick<Program, "moneyFormat">,
): ReturnType<typeof placeLines> {
  const placed = placeLines(tab, lines, moneyOf(program));
  const problem = placed.ok ? columnsProblem(tab, placed.placed.after) : null;
  return problem === null ? placed : no(problem);
}

/** Why the write path would take no write to the tab, or not this one, in its own words. */
function columnsProblem({ title, cells }: CashTab, after: CellInfo[][]): string | null {
  try {
    checkColumns(title, cells, () => after);
    return null;
  } catch (err) {
    if (err instanceof Error && err.cause instanceof PlainError) return err.cause.message;
    throw err;
  }
}

const isSamePlace = (a: Place, b: Place): boolean =>
  a.row === b.row &&
  isDeepStrictEqual(a.placed?.above, b.placed?.above) &&
  a.placed?.rows.length === b.placed?.rows.length;

/** The cells the write rests on: those it fills, all empty, and what tells the line it goes on or counts from. */
function seenOnTab({ title: tab, cells }: CashTab, placed: PlacedLines | null, row: number): SeenAt[] {
  const at = { where: "Finance sheet" as const, tab };
  const empty = (cell: { row: number; col: number }): SeenAt => ({ ...at, ...cell, seen: "", holdsNothing: true });
  const told =
    placed?.above ??
    [C.date, C.vendor, C.amount, C.details].map((col) => ({ row, col, seen: cells[row]?.[col]?.text ?? "" }));
  return [
    ...told.map((cell): SeenAt => ({ ...at, ...cell, stays: "compared" })),
    ...(placed?.fills ?? []).map(empty),
    // The chip's or the N/A's, which comes in a write of its own.
    ...(placed?.rows ?? [row]).map((r) => empty({ row: r, col: C.receipt })),
  ];
}

/** The Cash tab of the year's sheet as it is now, by its name in the view; null when the sheet has none. */
async function cashTabIn(sheets: SheetsPorts, year: number): Promise<CashTab | null> {
  const found = (await sheets.listTabs()).find((t) => cashTabYear(t.title) === year);
  if (found === undefined) return null;
  const [read] = await sheets.readTabs([found.title]);
  return { title: found.title, sheetId: found.sheetId, rowCount: found.rowCount, cells: read!.cells };
}

/** The scan, when it waits in an inbox and can go on a line by itself; or why it can't. */
async function scanIn(on: CashOn, fileId: string): Promise<OpenScan | string> {
  const loads = await Promise.all(
    on.years.map(async ({ year, scans }: ScannedYear) => ({ year, loaded: await scans.loadInbox() })),
  );
  if (linesShowing(loads, [fileId]).length > 0) return BY_HAND_SAYS.onCashLine;
  for (const { year, loaded } of loads) {
    const { entries } = loaded.manifest;
    const noted = new Set(loaded.notes.flatMap((n) => (n.fileId === fileId ? [n.kind] : [])));
    if (noted.has("later-version")) return LATER_VERSION;
    if (noted.has("listed-twice")) return BY_HAND_SAYS.beingMoved;
    const entry = entries.find((e) => e.fileId === fileId);
    if (entry === undefined) continue;
    const isPaged = entry.parts !== undefined || entries.some((e) => e.parts?.includes(entry.driveName));
    if (isPaged || noted.has("pages-missing") || noted.has("page-unlinked")) return CASH_SAYS.severalPages;
    if ([entry.discarded, entry.duplicateOf, entry.onSheet, entry.personalCard].some((d) => d !== undefined))
      return BY_HAND_SAYS.setAside;
    if (entry.mdr) return CASH_SAYS.aForm;
    const asFile = { md5s: [entry.md5], own: new Set([fileId]), card: null };
    return sameFileOnLine(loads, asFile, on.contents, on.program) ?? { entry, loaded, year };
  }
  return CASH_SAYS.notInInbox;
}

const folderOf = ({ program, drive }: Pick<CashOn, "program" | "drive">, { year, month }: CalendarDate): string[] =>
  monthFolderPath(program, drive, year, month);

const vendorOf = ({ vendor }: CashReceipt): string => scrubBankIds(vendor.trim());

const baseNameOf = (receipt: CashReceipt): string => nameOnRow({}, vendorOf(receipt), receipt);

const readingFrom = (receipt: CashReceipt, kind: RawReading["kind"] = "receipt"): RawReading => ({
  vendor: vendorOf(receipt),
  amount: formatMoney(receipt.amountCents),
  date: formatDate(receipt.date),
  kind,
  paidBy: "cash",
});

function dayOf({ now }: Pick<LookPorts, "now">): CalendarDate {
  const at = now();
  return { year: at.getFullYear(), month: at.getMonth() + 1, day: at.getDate() };
}

/** Uploads a PDF the program made, which says of itself what it is and what it reads. */
function upload(
  drive: Awaited<ReturnType<OneChange["drive"]>>,
  { pdf, record }: Extract<CashDocument, { is: "made" }>,
  receipt: CashReceipt,
  { folderId, name }: { folderId: string; name: string },
): Promise<DriveFile> {
  const md5 = createHash("md5").update(pdf).digest("hex");
  const reading = { read: readingFrom(receipt), by: "admin", content: contentMark(md5) };
  const properties = changesTo({ ...NOTHING_STORED, is: "scan", decisions: { record }, reading }, {});
  return drive.upload({ folderId, name, bytes: pdf, mimeType: PDF, appProperties: { receiptMd5: md5 }, properties });
}

/** Whether every cell of the lines placed is where it was put, and holds what was written. */
const areIn = (cells: readonly (readonly CellInfo[])[], { fills, after }: PlacedLines): boolean =>
  fills.every(({ row, col }) => {
    const [is, put] = [cells[row]?.[col], after[row]![col]!];
    if (put.formula) return is?.formula === true;
    return put.numberValue === null ? (is?.text ?? "") === put.text : is?.numberValue === put.numberValue;
  });

/** Twice, since what is known of a new line hangs on it. Null when Google gives it neither time. */
const readAgain = (sheets: SheetsPorts, { title }: CashTab): Promise<CellInfo[][] | null> =>
  sheets.readCells(title).catch(() => sheets.readCells(title).catch(() => null));

/**
 * Adds the lines in one write, and looks whether they are there.
 * - `refused`: the write path took none of them, since something on the tab changed.
 * - `not in`: Google said no, or gave no answer and the tab hasn't them. The write path has logged what isn't there.
 * - `unknown`: Google gave no answer, and the tab can't be read.
 * - `changed`: they were written, and the tab shows something else: somebody typed there at that very moment.
 * - `unread`: they were written, and the tab can't be read since, so nothing says that their rows are still theirs.
 */
async function putLines(
  change: OneChange,
  sheets: SheetsPorts,
  tab: CashTab,
  placed: PlacedLines,
): Promise<"in" | "refused" | "not in" | "unknown" | "changed" | "unread"> {
  let isWritten = true;
  try {
    await change.under(() => sheets.batchUpdate(placed.requests));
  } catch (err) {
    if (err instanceof WriteRefused || err instanceof HeaderNotFoundError) return "refused";
    // Whatever shows there now, it isn't this write's.
    if (refusedByGoogle(err)) return "not in";
    isWritten = false;
  }
  const cells = await readAgain(sheets, tab);
  if (cells === null) return isWritten ? "unread" : "unknown";
  if (areIn(cells, placed)) return "in";
  return isWritten ? "changed" : "not in";
}

/** Writes cells of the Cash tab, and once more when the log had no row of it: the first try then never got to Google. */
async function putCells(change: OneChange, sheets: SheetsPorts, tab: CashTab, cells: CellWrite[]): Promise<void> {
  const putOnce = async (): Promise<void> => {
    const before = change.ports.refused().length;
    await change.under(() => sheets.writeCells(tab.sheetId, cells));
    // The write path leaves such a cell alone without a word.
    if (change.ports.refused().length > before) throw new WriteRefused("The Cash line changed since it was looked at");
  };
  const before = change.ports.rowsLogged();
  try {
    await putOnce();
  } catch (err) {
    const isRefusal = err instanceof WriteRefused || err instanceof HeaderNotFoundError;
    if (isRefusal || change.ports.rowsLogged() > before) throw err;
    await putOnce();
  }
}

/**
 * Puts the file's chip on the line, or a link where Sheets refuses or drops the chip, as in the month tabs. `isOn`: true
 * once the tab shows the file, false when it doesn't, and null when that isn't known. `isLogged`: the log has the line's
 * receipt, which tells undo that a new line is the change's (undo/cash-lines.ts).
 */
async function putReceipt(
  change: OneChange,
  sheets: SheetsPorts,
  tab: CashTab,
  { row }: Pick<Place, "row">,
  { id, name }: Pick<DriveFile, "id" | "name">,
): Promise<{ isOn: boolean | null; isLogged: boolean }> {
  const at = { row, col: C.receipt };
  const url = driveFileUrl(id);
  const link: CellWrite = { ...at, value: { kind: "hyperlink", url, label: name } };
  const before = change.ports.rowsLogged();
  const read = (): Promise<CellInfo[][]> => sheets.readCells(tab.title);
  const isOn = (cells: CellInfo[][]): boolean =>
    cells.some((r) => [...(r[C.receipt]?.chipUris ?? []), ...(r[C.receipt]?.links ?? [])].some((u) => u.includes(id)));
  const found = (is: boolean | null) => ({ isOn: is, isLogged: change.ports.rowsLogged() > before });
  try {
    try {
      await putCells(change, sheets, tab, [{ ...at, value: { kind: "fileChip", uri: url } }]);
    } catch (err) {
      const { status, code } = err as { status?: unknown; code?: unknown };
      if (Number(status ?? code) !== 400) throw err;
      await putCells(change, sheets, tab, [link]);
    }
    const after = await read();
    if (isOn(after)) return found(true);
    // Sheets can drop a chip it was sent, leaving "@". Anything else there is somebody's, typed at that very moment.
    if (!["", "@"].includes(after[row]?.[C.receipt]?.text.trim() ?? "")) return found(false);
    await putCells(change, sheets, tab, [link]);
    return found(isOn(await read()));
  } catch (err) {
    change.error ??= err;
    const cells = await read().catch(() => null);
    return found(cells === null ? null : isOn(cells));
  }
}

/** Where the bank's cash withdrawals are added: any run's own ports open it. */
export interface CashLinesOn {
  years: readonly Pick<ScannedYear, "year">[];
  /** As `CashOn`'s. */
  finance: SpreadsheetTarget;
  program: Pick<Program, "cashWithdrawalCategory" | "moneyFormat" | "dateFormat">;
}

/** The withdrawals that belong on the Cash tabs, what is known of their card fees, and which of them the lines are for. */
export type CashLinesAsk = Omit<WithdrawalLinesInput, "lines" | "program">;

/** Where a year's Cash tab stands: a line added at its end changes it. */
export interface CashTabEnd {
  year: number;
  /** Its last filled row, 0-based; -1 for none. */
  last: number;
  /** That row's balance, 0 on an empty tab; null when it has none that can be read. */
  balanceCents: number | null;
}

/** What was checked: a caller hands it to the write. `plan` says what is added, what isn't, and which fees aren't known. */
export interface WorkedLines {
  ask: CashLinesAsk;
  plan: WithdrawalLinesPlan;
  /** Of the tabs that were read, the oldest first. */
  ends: CashTabEnd[];
  /** Oldest year first; none when there is nothing to add. */
  tabs: { tab: CashTab; placed: PlacedLines }[];
}

export type AddedLines =
  /** `change` is null when there was nothing to add. `missed`: what isn't in, though every line is, and `error` why. */
  | { is: "done"; change: string | null; added: number; missed?: string; error?: unknown }
  /** Around New Year the lines go on two tabs, which are two writes. `added` counts those that are in. */
  | { is: "part"; added: number; left: string[]; change: string | null; error: unknown }
  /** Nothing was written. */
  | { is: "refused"; why: string };

const LINES_CHANGED = "The Cash tab changed while the withdrawals were being added to it, so none was added.";
/** The Why of the Change that adds them. */
export const WHY_LINES = "Cash withdrawals from the bank";
/**
 * No scan or paper belongs to one. It goes in once the lines are known to be in, so that the log shows that they are
 * (undo/cash-lines.ts). A line without it counts all the same, and is found again, so it is never added twice.
 */
const NO_RECEIPT_NEEDED = "N/A";
const WITHOUT_MARK =
  "The lines for cash withdrawals are on the Cash tab, but some may not say N/A under Receipt. They count all the same.";

function endOf({ title, cells }: CashTab): CashTabEnd {
  const last = lastFilledRow(cells);
  const balance = last < 0 ? 0 : readCashAmount(cells[last]![C.balance]);
  return { year: cashTabYear(title)!, last, balanceCents: balance === "unreadable" ? null : balance };
}

/** The lines the Cash tabs lack for these withdrawals, and the cells adding them rests on. It only reads. */
export async function checkCashLines(
  ports: Pick<LookPorts, "openSheets">,
  on: CashLinesOn,
  ask: CashLinesAsk,
): Promise<{ ok: true; go: WorkedLines; seen: SeenAt[] } | NoPlan> {
  const sheets = await ports.openSheets(on.finance);
  const asked = ask.withdrawals.filter((w) => ask.isAsked?.(w) ?? true);
  const needed = new Set(asked.flatMap((w) => (w.date === null ? [] : [w.date.year])));
  const open = on.years.map((y) => y.year);
  const tabs: CashTab[] = [];
  // Every open year's: around New Year a line may have been typed on the other one.
  for (const year of [...new Set([...needed, ...open])].sort((a, b) => a - b)) {
    if (!open.includes(year)) return no(notOpen(year));
    const tab = await cashTabIn(sheets, year);
    if (tab !== null) tabs.push(tab);
    else if (needed.has(year)) return no(noCashTab(year));
  }
  const { program } = on;
  const plan = planWithdrawalLines({ ...ask, program, lines: tabs.flatMap((t) => readCashBook(t.cells, program)) });
  // Such a line may be the very one that seems to be missing.
  for (const { title, cells } of tabs)
    for (const { date } of unreadCashLines(cells, program)) {
      const isNear = (l: { date: CalendarDate }): boolean =>
        date === null || Math.abs(daysBetween(l.date, date)) <= TYPED_WITHIN_DAYS;
      if (!plan.add.some(isNear)) continue;
      const which = date === null ? "with no date that can be read" : `of ${formatDateFor(program, date)}`;
      return no(`The amount of a line ${which} on the ${title} tab can't be read. Ask support to correct it.`);
    }
  const worked: WorkedLines = { ask, plan, ends: tabs.map(endOf), tabs: [] };
  for (const tab of tabs) {
    const lines = plan.add.filter((l) => l.date.year === cashTabYear(tab.title));
    if (lines.length === 0) continue;
    const placed = placeOn(
      tab,
      lines.map((l) => ({ ...l, receipt: "" })),
      program,
    );
    if (!placed.ok) return placed;
    worked.tabs.push({ tab, placed: placed.placed });
  }
  const seen = worked.tabs.flatMap(({ tab, placed }) => seenOnTab(tab, placed, placed.rows[0]!));
  return { ok: true, go: worked, seen };
}

/** Adds what was checked, all of it one Change. It throws only while nothing is logged or written. */
export async function addCashLines(
  ports: ByHandWrites,
  on: CashLinesOn,
  { ask, plan, tabs }: WorkedLines,
  { overwrite }: Pick<CashBy, "overwrite">,
): Promise<AddedLines> {
  if (tabs.length === 0) return { is: "done", change: null, added: 0 };
  const now = await checkCashLines(ports, on, ask);
  const isSame =
    now.ok &&
    isDeepStrictEqual(now.go.plan, plan) &&
    now.go.tabs.every(({ placed }, i) =>
      isSamePlace({ row: placed.rows[0]!, placed }, { row: tabs[i]!.placed.rows[0]!, placed: tabs[i]!.placed }),
    );
  if (!isSame) return { is: "refused", why: now.ok ? LINES_CHANGED : now.why };

  const change = new OneChange(ports, WHY_LINES, overwrite, new GivenIds());
  const sheets = await ports.openSheets(on.finance);
  let added = 0;
  let isMarked = true;
  for (const { tab, placed } of now.go.tabs) {
    const put = await putLines(change, sheets, tab, placed);
    if (put === "in" || put === "unread") {
      added += placed.rows.length;
      // Once it can't be told where the lines are, nothing more is written there.
      isMarked = put === "in" && (await markNoReceipt(change, sheets, tab, placed)) && isMarked;
      continue;
    }
    if (!change.hasBegun) {
      if (put === "refused") return { is: "refused", why: LINES_CHANGED };
      throw change.error ?? new Error("Nothing was written, and nothing says why");
    }
    const missing = plan.add.length - added;
    const lines = missing === 1 ? "1 line" : `${missing} lines`;
    const left =
      put === "unknown"
        ? `It isn't known whether ${lines} for cash withdrawals are on the Cash tab: Google didn't answer.`
        : put === "changed"
          ? LANDED_ANOTHER
          : `${lines} for cash withdrawals couldn't be added to the Cash tab.`;
    return { is: "part", added, left: [left], change: await change.changeId().catch(() => null), error: change.error };
  }
  const missed = isMarked ? {} : { missed: WITHOUT_MARK, error: change.error };
  return { is: "done", change: await change.changeId().catch(() => null), added, ...missed };
}

/** Says of all these lines, in one write, that no receipt belongs to them. False when that may not be in on each. */
async function markNoReceipt(
  change: OneChange,
  sheets: SheetsPorts,
  tab: CashTab,
  { rows }: PlacedLines,
): Promise<boolean> {
  const value = { kind: "text" as const, text: NO_RECEIPT_NEEDED };
  try {
    await putCells(
      change,
      sheets,
      tab,
      rows.map((row) => ({ row, col: C.receipt, value })),
    );
  } catch (err) {
    change.error ??= err;
  }
  const cells = await readAgain(sheets, tab);
  return cells !== null && rows.every((row) => cells[row]?.[C.receipt]?.text === NO_RECEIPT_NEEDED);
}
