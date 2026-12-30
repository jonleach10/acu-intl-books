// Filing receipts as a step of a run: `runFile` on the app's scans, and the needs-attention items it leads to. The
// caller builds the ports and stores the items; nothing here does.
//
// Nothing files by itself: a receipt goes only on the bank line a person named for it, and any other becomes an item that
// names the lines it may belong to.
//
// A receipt an undo took off a bank line never goes back there by itself. The step doesn't rest that on finding the line
// again: lines move, are edited and look alike. While the undo stands, the receipt is kept off every line, by its file ID,
// and so is any other scan that may be of it. Two purchases that look alike then go to a person too. The words the log keeps
// for the line only say which one to name to the admin.
//
// A scan's move carries what is changed in the load's own entries. What the step changes for the run, such as a named line
// it doesn't use, is no decision: so it works on a copy of the manifest, and the load's own entries stay as they were.

import { scrubBankIds } from "../../shared/bank-ids";
import { compareDates } from "../../shared/dates";
import { bankLineSubjects } from "../../shared/items/bank-lines";
import { bankLineKey, type RowSubject } from "../../shared/items/key";
import { fileIdIn } from "../../shared/log/format";
import { type LogGroups, type UndoneFiling, undoneFilings } from "../../shared/log/read";
import { PlainError } from "../../shared/plain-error";
import type { DrivePorts } from "../../shared/ports";
import { moneyOf } from "../../shared/program-format";
import type { Step } from "../../shared/run-steps";
import type { CellInfo, TabCells } from "../../shared/sheet-cells";
import { parseMonthTab } from "../../shared/tabs";
import { rowsShowing } from "../../shared/undo/plan";
import { splitRowIs } from "../../shared/write-path/row-words";
import { undoneKey } from "./auto-file";
import { planReceiptItems, type ReceiptItemPlan, type ReceiptItemsInput } from "./items";
import { type LeftOnRow, type Manifest, type ManifestEntry, type Reading, readingOf } from "./manifest";
import { vendorsAgree, windowOf } from "./match";
import { combinedCarries, combinedFilesOf, firstPageOf } from "./merged-from";
import { isOnCashTab } from "./on-lines";
import { isRowLeftOn } from "./on-row";
import { type InboxSheetRow, readInboxRows, targetRows } from "./rows";
import {
  type InboxDrivePort,
  type InboxRunOptions,
  type InboxRunPorts,
  type InboxRunResult,
  receiptsToMove,
  runFile,
} from "./run";
import type { ScanNote, ScanNoteKind, ScanStore } from "./scans";

export interface FileStepPorts extends Omit<InboxRunPorts, "log" | "drive"> {
  drive: InboxDrivePort & Pick<DrivePorts, "findAnywhereByAppProperty" | "getFile" | "generateIds">;
  scans: Pick<ScanStore, "years" | "load" | "localFile">;
}

export interface FileStepOptions
  extends
    Pick<InboxRunOptions, "dryRun" | "aliases" | "program" | "years" | "mergedDir" | "targets">,
    Pick<ReceiptItemsInput, "unread" | "arrived" | "open" | "today"> {
  /** Every year's log, read once the run holds the lock: a filing undone in a year left out would be done again. */
  log: LogGroups;
  /** The Cash tab of every open year, by its own name: a load knows its own year's alone, and a scan can be on the other's. */
  cash: readonly TabCells[];
}

/** Why a receipt is left out, in the words of the run's line. */
const LEFT_OUT = {
  "page-unlinked": "Nothing says which receipt a page belongs to",
  "pages-missing": "Some of the pages are missing",
  "row-outside-month": "Already on a line of the sheet, though still in the inbox",
  "page-not-here": "A page couldn't be fetched from Drive",
  "later-version": "Saved by a newer version of the app. Update the app on this Mac",
} as const satisfies Partial<Record<ScanNoteKind, string>> & Record<"page-not-here", string>;

export type LeftOutReason = keyof typeof LEFT_OUT;

export interface FileStepResult extends ReceiptItemPlan {
  /** Receipts this run didn't look at, by their first page, so none is filed in part or twice. */
  leftOut: { fileId: string; reason: LeftOutReason }[];
  /**
   * What went wrong with a receipt and has no item, in the tool's own words. They can hold a file's name and Google's
   * text, so the step puts none of them in a line.
   */
  problems: string[];
}

/** A receipt that isn't filed: its first page's scan, and all its pages. */
interface Unfiled {
  entry: ManifestEntry;
  pages: ManifestEntry[];
  /** A person decided that it isn't to be filed. */
  setAside: boolean;
}

/** A receipt an undo took off a line, and each filing taken back. */
interface TakenOff {
  receipt: Unfiled;
  filings: UndoneFiling[];
}

/** The month tabs as they are when the step begins. */
interface Months {
  tabs: { tab: string; cells: CellInfo[][] }[];
  rows: InboxSheetRow[];
  /** The bank line at each row, by `placeOf`. */
  subjects: ReadonlyMap<string, RowSubject>;
}

type Place = Pick<InboxSheetRow, "tab" | "rowIndex">;
const placeOf = ({ tab, rowIndex }: Place): string => `${tab}\u0000${rowIndex}`;

/** The step. `give` gets what the filing led to before the step ends; after a preview, it stores nothing. */
export function fileStep(
  ports: FileStepPorts,
  opts: FileStepOptions,
  give: (result: FileStepResult) => Promise<void>,
): Step {
  return {
    name: "Filing receipts",
    async run(ctx) {
      const { scans, ...filing } = ports;
      const { log, cash, unread, arrived, open, today, ...options } = opts;
      const notRead = options.years.filter((year) => !scans.years.includes(year));
      if (notRead.length > 0)
        throw new PlainError(
          `No receipt was filed: The app can't read the receipts of ${notRead.join(" and ")} yet. Call support.`,
        );
      const loaded = await scans.load();
      const { notes, readBy } = loaded;
      const manifest = structuredClone(loaded.manifest);
      const unfiled = unfiledReceipts(manifest);
      const receipts = unfiled.filter((r) => !r.setAside);
      const offLines = new Set(manifest.entries.flatMap((e) => (e.status === "new" ? [e.fileId] : [])));
      const undone = await byFirstPage(ports.drive, receipts.length > 0 ? undoneFilings(log, offLines) : [], offLines);
      const held = takenOff(receipts, unfiled, undone, opts.aliases);
      const notedOf = ({ pages }: Unfiled) =>
        notes.find((n) => n.kind in LEFT_OUT && pages.some((p) => p.fileId === n.fileId));

      // Most runs need none of this, so the tabs are read a second time only for one that does.
      const combined = await combinedFiles(ports.drive, receipts);
      const apart = pagesLeftBehind(manifest, notes);
      const needsMonths =
        held.size > 0 || combined.size > 0 || apart.length > 0 || receipts.some((r) => notedOf(r) !== undefined);
      const months = needsMonths ? await readMonths(ports.sheets, opts.program) : NO_MONTHS;

      // A reading made on this Mac: nobody but the tool has seen it, or it was made for one line, and only that line's vendor fits.
      const vendorMustAgree = new Set(
        [...readBy].flatMap(([id, by]) => (by === "text" || by === "ocr" || by === "line" ? [id] : [])),
      );
      const isReadForLine = (pages: readonly ManifestEntry[]): boolean =>
        pages.some(({ fileId }) => readBy.get(fileId) === "line");
      const problems: string[] = [];
      const leftOut: FileStepResult["leftOut"] = [];
      for (const { first, pages } of apart) {
        const left = leftByRun(first.filed!.merged!.fileId, months.rows, log, isReadForLine([first, ...pages]));
        if (left === null) leftOut.push({ fileId: first.fileId, reason: "row-outside-month" });
        else for (const page of pages) page.left = left;
      }
      for (const receipt of receipts)
        // Of several pages, a noted one was moved once, and a person put it back.
        if (receipt.pages.length === 1 || notedOf(receipt) === undefined)
          markLeftByRun(receipt, combined.get(receipt.entry) ?? [], months.rows, log, isReadForLine(receipt.pages));
      const toMove = needsMonths
        ? await receiptsToMove(ports.drive, manifest.entries, months.rows, (id) => offLines.has(id), {
            ...options,
            vendorMustAgree,
          })
        : [];
      const moves = new Set(toMove.map((on) => on.entry));
      const isOnLine = ({ entry, pages }: Unfiled): boolean => {
        const made = (combined.get(entry) ?? []).map((file) => file.fileId);
        return (
          made.some((id) => months.rows.some((r) => r.receiptFileId === id)) ||
          isOnCashTab(cash, [...made, ...pages.map((p) => p.fileId)])
        );
      };

      for (const receipt of receipts) {
        const { entry, pages } = receipt;
        if (moves.has(entry)) continue;
        // A line a person named, perhaps before the undo, is no leave to go back there.
        if (held.has(entry.fileId)) delete entry.target;
        const why = notedOf(receipt)?.kind ?? (isOnLine(receipt) ? "row-outside-month" : null);
        if (why !== null) leftOut.push({ fileId: entry.fileId, reason: why as LeftOutReason });
        else if (pages.length > 1 && entry.target && pages.every((p) => readingOf(p) !== null)) {
          try {
            for (const page of pages) page.localPath = await scans.localFile(page);
          } catch (err) {
            leftOut.push({ fileId: entry.fileId, reason: "page-not-here" });
            problems.push(`${entry.driveName}: ${err instanceof Error ? err.message : String(err)}`);
          }
        }
      }

      const out = new Set(leftOut.map((l) => l.fileId));
      const ids = manifest.entries.map((e) => e.fileId);
      const result = await runFile(
        { ...filing, log: () => {} },
        {
          ...options,
          manifest,
          only: new Set(ids.filter((id) => !out.has(id))),
          // One on its line already is kept off every other too, should `runFile` find by now that it can't move it.
          undone: new Set([...held.keys(), ...[...moves].map((e) => e.fileId)].map((id) => undoneKey(id))),
          vendorMustAgree,
          recover: true,
          named: new Map([...loaded.named].filter(([fileId]) => !held.has(fileId))),
          mergedProperties: (main, combined) => combinedCarries(ports.drive, loaded, main, combined),
          movedProperties: ({ fileId }, folder) => loaded.propertiesOf(fileId, folder),
        },
      );
      const failed = result.needsYou.filter((n) => n.kind === "error" || n.kind === "sheet-skip");
      // One that only couldn't be moved is in the run's problems already.
      const notFiled = failed.filter((n) => !n.onlyMoveFailed);
      problems.push(...notFiled.map((n) => `${n.driveName}: ${n.message}`));

      const say = (key: string, n: number, line: string): void => {
        if (n === 0) return;
        ctx.count(key, n);
        ctx.line(line);
      };
      ctx.count("filed", result.filed.length);
      const filed = receiptCount(result.filed.length);
      ctx.line(opts.dryRun ? `Would file ${filed}` : `${filed} filed`);
      const finished = receiptCount(result.finished.length);
      say(
        "finished",
        result.finished.length,
        opts.dryRun
          ? `Would move ${finished} on a bank line out of the inbox`
          : `${finished} on a bank line moved out of the inbox`,
      );
      say("notFiled", notFiled.length, `${receiptCount(notFiled.length)} not filed: The next run tries again`);
      const notMoved = countReceipts(
        manifest,
        failed.filter((n) => n.onlyMoveFailed).map((n) => n.fileId),
      );
      say(
        "notMoved",
        notMoved,
        `${receiptCount(notMoved)} on a bank line, but still in the inbox: The next run moves ${notMoved === 1 ? "it" : "them"} out`,
      );
      // Those in the inbox only: a filed one waits for nothing, and its name says what was bought.
      const later = notes.filter((n) => n.kind === "later-version" && result.inbox.includes(n.fileId));
      leftOut.push(...later.map(({ fileId }) => ({ fileId, reason: "later-version" as const })));
      if (later.length > 0) ctx.count("laterVersion", later.length);
      for (const [reason, why] of Object.entries(LEFT_OUT)) {
        const n = leftOut.filter((l) => l.reason === reason).length;
        const names = reason === "later-version" ? `: ${later.map((l) => l.name).join(", ")}` : "";
        if (n > 0) ctx.line(`${receiptCount(n)} left out: ${why}${names}`);
      }
      const lost = lostReceipts(held, months, new Set(result.finished.map((f) => f.fileId)));
      say("undoneNotFound", lost, `${receiptCount(lost)} not filed again after an undo: The bank line can't be found`);

      const items = planReceiptItems({
        result: withLinesTakenOff(result, held, months),
        unread,
        arrived,
        open,
        today,
        formats: opts.program,
      });
      await give({ ...items, leftOut, problems: [...result.problems, ...problems] });
    },
  };
}

function receiptCount(n: number): string {
  return `${n} ${n === 1 ? "receipt" : "receipts"}`;
}

/** How many receipts these scans belong to. */
function countReceipts({ entries }: Manifest, fileIds: readonly string[]): number {
  const nameOf = new Map(entries.map((e) => [e.fileId, e.driveName]));
  const mainOf = new Map(entries.flatMap((e) => (e.parts ?? []).map((name) => [name, e.driveName] as const)));
  return new Set(fileIds.map((id) => mainOf.get(nameOf.get(id)!) ?? nameOf.get(id)!)).size;
}

function unfiledReceipts({ entries }: Manifest): Unfiled[] {
  const byName = new Map(entries.map((e) => [e.driveName, e]));
  const parts = new Set(entries.flatMap((e) => e.parts ?? []));
  return entries.flatMap((entry) => {
    if (entry.status !== "new" || parts.has(entry.driveName)) return [];
    const setAside = [entry.duplicateOf, entry.discarded, entry.onSheet, entry.personalCard].some(
      (m) => m !== undefined,
    );
    return [{ entry, pages: [entry, ...(entry.parts ?? []).map((name) => byName.get(name)!)], setAside }];
  });
}

/** The combined files made of each receipt of several pages: a run that broke off after its upload left one. */
async function combinedFiles(
  drive: FileStepPorts["drive"],
  receipts: readonly Unfiled[],
): Promise<Map<ManifestEntry, { fileId: string; name: string }[]>> {
  const found = new Map<ManifestEntry, { fileId: string; name: string }[]>();
  for (const { entry, pages } of receipts) {
    if (pages.length === 1) continue;
    const files = await combinedFilesOf(drive, entry.fileId);
    if (files.length > 0) found.set(entry, files);
  }
  return found;
}

/**
 * The undone filings by the scans they were of. The log may name only the combined file, when the run broke off before it
 * moved a page: then it is its receipt's first page that was taken off.
 */
async function byFirstPage(
  drive: FileStepPorts["drive"],
  filings: readonly UndoneFiling[],
  inInbox: ReadonlySet<string>,
): Promise<UndoneFiling[]> {
  const found: UndoneFiling[] = [];
  for (const filing of filings) {
    const fileId = inInbox.has(filing.fileId) ? filing.fileId : await firstPageOf(drive, filing.fileId);
    if (fileId !== null && inInbox.has(fileId)) found.push({ ...filing, fileId });
  }
  return found;
}

/**
 * The pages still in the inbox of each receipt whose first page is filed: the run couldn't move them. One that carries its
 * combined file's tag was moved, and a person put it back (`row-outside-month`).
 */
function pagesLeftBehind(
  { entries }: Manifest,
  notes: readonly ScanNote[],
): { first: ManifestEntry; pages: ManifestEntry[] }[] {
  const byName = new Map(entries.map((e) => [e.driveName, e]));
  const putBack = new Set(notes.flatMap((n) => (n.kind === "row-outside-month" ? [n.fileId] : [])));
  return entries.flatMap((first) => {
    if (first.status !== "filed" || !first.filed?.merged) return [];
    const pages = (first.parts ?? [])
      .map((part) => byName.get(part)!)
      .filter((page) => page.status === "new" && !putBack.has(page.fileId));
    return pages.length === 0 ? [] : [{ first, pages }];
  });
}

/** Writes on a receipt's entries that a run left it on its line, when the log says so of its scan or its combined file. */
function markLeftByRun(
  { entry, pages }: Unfiled,
  combined: readonly { fileId: string; name: string }[],
  rows: readonly InboxSheetRow[],
  log: LogGroups,
  isReadForLine: boolean,
): void {
  const files = pages.length === 1 ? [{ fileId: entry.fileId, name: entry.driveName }] : combined;
  for (const file of files) {
    const left = leftByRun(file.fileId, rows, log, isReadForLine);
    if (left === null) continue;
    for (const page of pages) if (page.status === "new") page.left = left;
    if (pages.length > 1) entry.left = { ...left, merged: file };
    return;
  }
}

/**
 * The line that points at the file, as it was when a filing that stands put the file there; null when no run did. The log
 * has a write before Google gets it, so a filing that never landed is in it too: a line with another date or amount was
 * linked by hand, and so was one with another vendor while the filing's own line is still there. With that line gone, the
 * vendor's name was changed since; but `isReadForLine`, a reading that has its vendor from that line, fits no other name.
 */
function leftByRun(
  fileId: string,
  rows: readonly InboxSheetRow[],
  log: LogGroups,
  isReadForLine: boolean,
): LeftOnRow | null {
  const pointing = rows.filter((r) => r.receiptFileId === fileId);
  if (pointing.length === 0) return null;
  for (const { targets, undoneBy } of log.changes.values()) {
    if (undoneBy.length > 0) continue;
    for (const t of targets) {
      if (t.kind !== "cell" || t.where !== "Finance sheet" || fileIdIn(t.newest.newExact) !== fileId) continue;
      const [date = "", vendor = "", amount = ""] = splitRowIs(t.first.rowIs) ?? [];
      const left = { tab: t.tab, row: t.row, date, amount };
      const like = rows.filter((r) => isRowLeftOn(r, left));
      const own = like.filter((r) => scrubBankIds(r.vendor) === vendor.trim());
      if ((own.length > 0 || isReadForLine ? own : like).some((r) => pointing.includes(r))) return left;
    }
  }
  return null;
}

/**
 * Those of `receipts` an undo took off a line, by their first page, each with the receipts taken off. Another scan that may
 * be of such a receipt is one too, also when that one is set aside by now: one marked as the other's copy, either way
 * round, the same content, or a page that reads the same total and vendor within the days a bank line may take.
 */
function takenOff(
  receipts: readonly Unfiled[],
  unfiled: readonly Unfiled[],
  undone: readonly UndoneFiling[],
  aliases: FileStepOptions["aliases"],
): Map<string, TakenOff[]> {
  const isNear = (x: Reading, y: Reading): boolean => {
    const { from, to } = windowOf(x);
    return compareDates(y.date, from) >= 0 && compareDates(y.date, to) <= 0;
  };
  const readsTheSame = (p: ManifestEntry, q: ManifestEntry): boolean => {
    const [x, y] = [readingOf(p), readingOf(q)];
    return (
      x !== null &&
      y !== null &&
      x.amountCents === y.amountCents &&
      (isNear(x, y) || isNear(y, x)) &&
      vendorsAgree(x.vendor, y.vendor, aliases)
    );
  };
  const isCopy = (p: ManifestEntry, q: ManifestEntry): boolean =>
    p.duplicateOf === q.driveName || q.duplicateOf === p.driveName;
  const mayBeSame = (a: Unfiled, b: Unfiled): boolean =>
    a.entry === b.entry ||
    a.pages.some((p) => b.pages.some((q) => p.md5 === q.md5 || isCopy(p, q) || readsTheSame(p, q)));

  const off = unfiled.flatMap((receipt): TakenOff[] => {
    const filings = undone.filter((f) => receipt.pages.some((p) => p.fileId === f.fileId));
    return filings.length === 0 ? [] : [{ receipt, filings }];
  });
  return new Map(
    receipts.flatMap((receipt) => {
      const its = off.filter((o) => mayBeSame(o.receipt, receipt));
      return its.length === 0 ? [] : [[receipt.entry.fileId, its] as const];
    }),
  );
}

const NO_MONTHS: Months = { tabs: [], rows: [], subjects: new Map() };

async function readMonths(sheets: FileStepPorts["sheets"], program: FileStepOptions["program"]): Promise<Months> {
  const tabs: Months["tabs"] = [];
  const rows: InboxSheetRow[] = [];
  const subjects = new Map<string, RowSubject>();
  for (const { title: tab } of (await sheets.listTabs()).filter((t) => parseMonthTab(t.title))) {
    const cells = await sheets.readCells(tab);
    tabs.push({ tab, cells });
    rows.push(...readInboxRows(tab, cells, program.vendorName, { forTargets: true }));
    for (const { row, subject } of bankLineSubjects(tab, cells, moneyOf(program)))
      if (subject) subjects.set(placeOf({ tab, rowIndex: row - 1 }), subject);
  }
  return { tabs, rows, subjects };
}

/** The rows, on any month tab, that show the words the log keeps for a filing's line: several where they look the same. */
function placesShowing({ tabs }: Months, { rowIs }: UndoneFiling): Place[] {
  return tabs.flatMap(({ tab, cells }) => rowsShowing(cells, rowIs).map((rowIndex) => ({ tab, rowIndex })));
}

/** How many receipts were taken off a line that can't be found now, but for one that is on a line again (`finished`). */
function lostReceipts(
  held: ReadonlyMap<string, readonly TakenOff[]>,
  months: Months,
  finished: ReadonlySet<string>,
): number {
  const off = new Set([...held].flatMap(([fileId, its]) => (finished.has(fileId) ? [] : its)));
  return [...off].filter((o) => o.filings.some((f) => placesShowing(months, f).length === 0)).length;
}

/**
 * The result with each receipt an undo took off a line told as that, naming the line where it is open: also where nothing
 * fits it any more, such as one a person had filed on a line of another amount. A line this run gave another receipt isn't
 * offered, and a receipt left with none waits.
 */
function withLinesTakenOff(
  result: InboxRunResult,
  held: ReadonlyMap<string, readonly TakenOff[]>,
  months: Months,
): InboxRunResult {
  const taken = [
    ...result.filed.map((f) => f.row),
    ...result.needsYou.flatMap((n) => (n.onlyMoveFailed ? n.candidates : [])),
  ].map(placeOf);
  const given = new Set(taken.flatMap((place) => months.subjects.get(place) ?? []).map(bankLineKey));
  const open = new Set(targetRows(months.rows).map(placeOf));
  const offered = (fileId: string, more: readonly RowSubject[]): RowSubject[] => {
    const filings = (held.get(fileId) ?? []).flatMap((o) => o.filings);
    const own = filings
      .flatMap((f) => placesShowing(months, f))
      .map(placeOf)
      .flatMap((place) => (open.has(place) ? (months.subjects.get(place) ?? []) : []));
    const distinct = new Map([...own, ...more].map((s) => [bankLineKey(s), s]));
    return [...distinct].flatMap(([key, subject]) => (given.has(key) ? [] : [subject]));
  };

  const waiting: InboxRunResult["waiting"] = [];
  const needsYou: InboxRunResult["needsYou"] = [];
  const settle = (fileId: string, driveName: string, reading: Reading, more: readonly RowSubject[]): void => {
    const lines = offered(fileId, more);
    if (lines.length === 0) waiting.push({ fileId, driveName, reading });
    else needsYou.push({ kind: "undone", fileId, driveName, reading, candidates: [], lines, message: "undone" });
  };
  for (const w of result.waiting) settle(w.fileId, w.driveName, w.reading, []);
  for (const n of result.needsYou) {
    if (n.kind === "undone") settle(n.fileId, n.driveName, n.reading!, n.lines);
    else needsYou.push(n);
  }
  return { ...result, waiting, needsYou };
}
