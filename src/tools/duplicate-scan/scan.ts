// The duplicate scan, pure: receipt files in the month folders against the sheet's chips and links.
// No Google calls; the caller lists the folders and reads the cells.
//
// Four lists: same content (md5), same name stem with different content, files no cell points at, and
// files that two or more rows point at. A cell points at a file by a chip or a link; both URL forms
// ("/file/d/<id>/view" and "...?usp=drivesdk", or "open?id=<id>") hold the file id.
//
// The guessed row is a row in the folder's month tab with the file name's amount and the same date, or,
// when no row has the same date, a bank date 0 to 5 days after it (the receipt window of receipts-inbox
// matching; `dayGap` says how many days). A file that still has no row is "possibly paid in cash": it is
// matched against the Cash tab's payment rows (same amount, date within 3 days), unless a row with its
// amount and date exists in another month's tab, or its name has no amount and date (those carry a note).

import { compareDates, daysBetween, formatDate, fromSheetsSerial, tryParseDate, type CalendarDate } from "../../shared/dates";
import { type CellInfo, findHeader, isCellEmpty } from "../../shared/sheet-cells";
import { tryParseMoney } from "../../shared/money";
import { parseMonthTab } from "../../shared/tabs";
import { comparableName } from "../amazon-receipts/naming";
import { type Manifest } from "../receipts-inbox/manifest";
import { windowOf } from "../receipts-inbox/match";
import { parseReceiptName } from "./names";

const COLUMNS = ["Date", "Vendor", "Amount", "Receipt"] as const;

export const CASH_TAB = "Cash";
const CASH_PAYMENT = "cash payment";
/** A Cash tab payment can be this many days either side of the name's date. */
const CASH_DAYS = 3;

export interface ScanFile {
  id: string;
  name: string;
  md5Checksum?: string;
}

export interface ScanFolder {
  /** For the report, e.g. "2026 Demo Finances / (6) June 2026 Receipts". */
  path: string;
  year: number;
  month: number;
  files: readonly ScanFile[];
}

export interface ScanTab {
  title: string;
  cells: readonly (readonly CellInfo[])[];
}

/** A sheet row as the sheet shows it: 1-based. */
export interface RowRef {
  tab: string;
  row: number;
}

export interface Copy {
  id: string;
  name: string;
  folder: string;
  /** The rows whose chip or link points at this copy. */
  linkedRows: RowRef[];
}

/** A row with the file's amount and date. `other` means its Receipt already holds another file. */
export interface Guess extends RowRef {
  receipt: "empty" | "other";
  /** The name of the file the Receipt points at, when `receipt` is "other" and the name is known. */
  otherFile: string | null;
  /** Days between the name's date and the row's bank date (1-5). Absent when the dates are the same. */
  dayGap?: number;
}

export type UnlinkedCategory = "combined-part" | "spare" | "missing-chip" | "no-row";

/** A Cash tab payment row that fits an unlinked file. */
export interface CashMatch {
  /** The row as the Cash tab shows it: 1-based. */
  row: number;
  date: string;
  /** Days between the name's date and the payment's date, either way (0-3). */
  dayGap: number;
  /** "other": the payment's receipt cell holds a different file (named when known). */
  receipt: "empty" | "other";
  otherFile: string | null;
}

/** A "no-row" file that may have been paid in cash. `match` is null when no Cash tab payment fits. */
export interface CashCandidate {
  amountCents: number;
  /** DD.MM.YYYY, from the name. */
  date: string;
  match: CashMatch | null;
}

export interface Unlinked {
  id: string;
  name: string;
  folder: string;
  guesses: Guess[];
  category: UnlinkedCategory;
  /** The name of the linked combined file, for a "combined-part". */
  combinedInto: string | null;
  /** Set on a "no-row" file that is possibly paid in cash. */
  cash?: CashCandidate;
  /** Set on a "no-row" file that is not a cash candidate: why it has no row. */
  note?: string;
}

export interface DuplicateScan {
  sameContent: { md5: string; copies: Copy[] }[];
  sameStem: { stem: string; copies: Copy[] }[];
  unlinked: Unlinked[];
  linkedTwice: { id: string; name: string | null; rows: RowRef[] }[];
  skippedTabs: string[];
}

/** The Drive file id in a chip or link URL, or null. */
export function fileIdOf(uri: string): string | null {
  const m = /\/file\/d\/([\w-]+)/.exec(uri) ?? /[?&]id=([\w-]+)/.exec(uri);
  return m ? m[1]! : null;
}

/** The combined file a filed scan went into, found by the scan's file id or its Drive name or filed name. */
function combinedParts(manifest: Manifest | null): Map<string, { fileId: string; name: string }> {
  const found = new Map<string, { fileId: string; name: string }>();
  for (const e of manifest?.entries ?? []) {
    const merged = e.filed?.merged;
    if (!merged) continue;
    for (const key of [e.fileId, e.driveName, e.filed!.name]) found.set(key, merged);
  }
  return found;
}

function categoryOf(guesses: readonly Guess[]): UnlinkedCategory {
  if (guesses.some((g) => g.receipt === "empty")) return "missing-chip";
  return guesses.length > 0 ? "spare" : "no-row";
}

export function scanDuplicates(folders: readonly ScanFolder[], tabs: readonly ScanTab[], manifest: Manifest | null = null): DuplicateScan {
  const refs = linkedRows(tabs);
  const copyOf = (f: ScanFile, folder: ScanFolder): Copy => ({ id: f.id, name: f.name, folder: folder.path, linkedRows: refs.get(f.id) ?? [] });
  const all = folders.flatMap((folder) => folder.files.map((f) => ({ folder, file: f })));

  const byMd5 = new Map<string, Copy[]>();
  const byStem = new Map<string, { copy: Copy; content: string }[]>();
  for (const { folder, file } of all) {
    const copy = copyOf(file, folder);
    if (file.md5Checksum) byMd5.set(file.md5Checksum, [...(byMd5.get(file.md5Checksum) ?? []), copy]);
    const stem = comparableName(file.name);
    byStem.set(stem, [...(byStem.get(stem) ?? []), { copy, content: file.md5Checksum ?? `id:${file.id}` }]);
  }

  const skippedTabs: string[] = [];
  const fileNames = new Map(all.map(({ file }) => [file.id, file.name]));
  const combined = combinedParts(manifest);
  const payments = cashPayments(tabs);
  const unlinked = all
    .filter(({ file }) => !refs.has(file.id))
    .map(({ folder, file }): Unlinked => {
      const guesses = guessRows(file.name, folder, tabs, skippedTabs, fileNames);
      const into = combined.get(file.id) ?? combined.get(file.name);
      const base = { id: file.id, name: file.name, folder: folder.path, guesses };
      if (into !== undefined && refs.has(into.fileId)) return { ...base, category: "combined-part", combinedInto: into.name };
      const category = categoryOf(guesses);
      if (category !== "no-row") return { ...base, category, combinedInto: null };
      return { ...base, category, combinedInto: null, ...noRowDetail(file.name, folder, tabs, payments, fileNames) };
    });

  const linkedTwice = [...refs.entries()]
    .filter(([, rows]) => rows.length >= 2)
    .map(([id, rows]) => ({ id, name: all.find(({ file }) => file.id === id)?.file.name ?? null, rows }));

  return {
    sameContent: [...byMd5.entries()].filter(([, copies]) => copies.length >= 2).map(([md5, copies]) => ({ md5, copies })),
    sameStem: [...byStem.entries()]
      .filter(([, items]) => new Set(items.map((i) => i.content)).size >= 2)
      .map(([stem, items]) => ({ stem, copies: items.map((i) => i.copy) })),
    unlinked,
    linkedTwice,
    skippedTabs: [...new Set(skippedTabs)],
  };
}

/** File id to the distinct rows (tab and row) with a chip or link to it, in tab and row order. */
function linkedRows(tabs: readonly ScanTab[]): Map<string, RowRef[]> {
  const found = new Map<string, RowRef[]>();
  for (const tab of tabs) {
    tab.cells.forEach((cells, i) => {
      for (const c of cells) {
        for (const uri of [...c.chipUris, ...c.links]) {
          const id = fileIdOf(uri);
          if (id === null) continue;
          const list = found.get(id) ?? [];
          if (!list.some((r) => r.tab === tab.title && r.row === i + 1)) list.push({ tab: tab.title, row: i + 1 });
          found.set(id, list);
        }
      }
    });
  }
  return found;
}

/**
 * Rows in the folder's month tab with the file name's amount, empty Receipt or not: those with the same
 * date, or when there are none, those booked 0 to 5 days later (the receipt window), each with its dayGap.
 */
function guessRows(name: string, folder: ScanFolder, tabs: readonly ScanTab[], skipped: string[], fileNames: ReadonlyMap<string, string>): Guess[] {
  const read = parseReceiptName(name);
  if (read === null) return [];

  const guesses: Guess[] = [];
  for (const tab of tabs) {
    const parsed = parseMonthTab(tab.title);
    if (!parsed || parsed.year !== folder.year || parsed.month !== folder.month) continue;
    const rows = tabRows(tab, skipped);
    if (rows === null) continue;
    const found = rows.flatMap((r) => {
      const gap = bankGap(read, r);
      return gap === null ? [] : [{ gap, r }];
    });
    const sameDay = found.filter((f) => f.gap === 0);
    for (const { gap, r } of sameDay.length > 0 ? sameDay : found) {
      const state = receiptState(r.receipt, fileNames);
      guesses.push({ tab: tab.title, row: r.row, ...state, ...(gap > 0 ? { dayGap: gap } : {}) });
    }
  }
  return guesses;
}

/** A month-tab row with an amount: the row as the sheet shows it (1-based), absolute cents, date, Receipt cell. */
interface SheetRow {
  row: number;
  cents: number;
  date: CalendarDate | null;
  receipt: CellInfo | undefined;
}

/** The tab's rows below its header, or null (noted in `skipped` when given) when the header is missing. */
function tabRows(tab: ScanTab, skipped: string[] | null): SheetRow[] | null {
  let header;
  try {
    header = findHeader(tab.cells.map((r) => r.map((c) => c.text)), COLUMNS);
  } catch (err) {
    skipped?.push(`${tab.title}: ${(err as Error).message}`);
    return null;
  }
  const col = header.columns;
  const rows: SheetRow[] = [];
  for (let i = header.rowIndex + 1; i < tab.cells.length; i++) {
    const r = tab.cells[i]!;
    const cents = tryParseMoney(r[col.Amount!]?.text ?? "");
    if (cents === null) continue;
    rows.push({ row: i + 1, cents: Math.abs(cents), date: cellDate(r[col.Date!]), receipt: r[col.Receipt!] });
  }
  return rows;
}

/** Days from the name's date to the row's bank date when the row can pay the receipt (receipts-inbox's receipt window), else null. */
function bankGap(read: { amountCents: number; date: CalendarDate }, row: SheetRow): number | null {
  if (row.date === null || row.cents !== read.amountCents) return null;
  const { from, to } = windowOf({ kind: "receipt", date: read.date });
  return compareDates(row.date, from) >= 0 && compareDates(row.date, to) <= 0 ? daysBetween(read.date, row.date) : null;
}

/** Whether a Receipt or receipt cell is empty, and if not, the file it holds when known. */
function receiptState(receipt: CellInfo | undefined, fileNames: ReadonlyMap<string, string>): Pick<Guess, "receipt" | "otherFile"> {
  if (isCellEmpty(receipt)) return { receipt: "empty", otherFile: null };
  const id = [...receipt!.chipUris, ...receipt!.links].map(fileIdOf).find((x) => x !== null) ?? null;
  return { receipt: "other", otherFile: id !== null ? fileNames.get(id) ?? null : receipt!.text.trim() || null };
}

function cellDate(cell: CellInfo | undefined): CalendarDate | null {
  if (!cell) return null;
  return tryParseDate(cell.text) ?? (cell.numberValue !== null ? fromSheetsSerial(cell.numberValue) : null);
}

export function isCashTab(title: string): boolean {
  return title.trim().toLowerCase() === CASH_TAB.toLowerCase();
}

/** A Cash tab payment row: Details start with CASH PAYMENT. The tab has no header: A Date, C Amount, E Details, G receipt. */
interface CashPayment {
  row: number;
  date: CalendarDate;
  cents: number;
  receipt: CellInfo | undefined;
}

function cashPayments(tabs: readonly ScanTab[]): CashPayment[] {
  const found: CashPayment[] = [];
  for (const tab of tabs.filter((t) => isCashTab(t.title))) {
    tab.cells.forEach((r, i) => {
      const cents = tryParseMoney(r[2]?.text ?? "");
      const date = cellDate(r[0]);
      if (cents === null || date === null || !(r[4]?.text ?? "").trim().toLowerCase().startsWith(CASH_PAYMENT)) return;
      found.push({ row: i + 1, date, cents: Math.abs(cents), receipt: r[6] });
    });
  }
  return found;
}

/** Why a file with no row has none: a note, or the cash check (the Cash tab payment that fits it, if any). */
function noRowDetail(
  name: string,
  folder: ScanFolder,
  tabs: readonly ScanTab[],
  payments: readonly CashPayment[],
  fileNames: ReadonlyMap<string, string>,
): { cash: CashCandidate } | { note: string } {
  const read = parseReceiptName(name);
  if (read === null) return { note: "No amount and date in the name." };

  for (const tab of tabs) {
    const parsed = parseMonthTab(tab.title);
    if (!parsed || (parsed.year === folder.year && parsed.month === folder.month)) continue;
    const hit = tabRows(tab, null)?.find((r) => bankGap(read, r) !== null);
    if (hit) return { note: `A row with this amount and date is in another month's tab: ${tab.title} row ${hit.row}.` };
  }

  let best: CashPayment | null = null;
  for (const p of payments) {
    const gap = Math.abs(daysBetween(read.date, p.date));
    if (p.cents === read.amountCents && gap <= CASH_DAYS && (best === null || gap < Math.abs(daysBetween(read.date, best.date)))) best = p;
  }
  const match = best === null ? null : { row: best.row, date: formatDate(best.date), dayGap: Math.abs(daysBetween(read.date, best.date)), ...receiptState(best.receipt, fileNames) };
  return { cash: { amountCents: read.amountCents, date: formatDate(read.date), match } };
}

export interface CashSummary {
  /** Cash candidates whose amount and date are on the Cash tab (the tab links another file or none). */
  onTab: Unlinked[];
  notOnTab: Unlinked[];
  /** The sums count each file name once, copies "(n)" aside. */
  onTabCents: number;
  notOnTabCents: number;
  totalCents: number;
}

/** The possibly-paid-in-cash files from a scan's unlinked list, split by whether the Cash tab has them, with totals. */
export function cashSummary(unlinked: readonly Unlinked[]): CashSummary {
  const candidates = unlinked.filter((u) => u.cash !== undefined);
  const onTab = candidates.filter((u) => u.cash!.match !== null);
  const notOnTab = candidates.filter((u) => u.cash!.match === null);
  const total = (items: readonly Unlinked[]) => {
    const seen = new Set<string>();
    let sum = 0;
    for (const u of items) {
      const key = comparableName(u.name);
      if (seen.has(key)) continue;
      seen.add(key);
      sum += u.cash!.amountCents;
    }
    return sum;
  };
  const onTabCents = total(onTab);
  const notOnTabCents = total(notOnTab);
  return { onTab, notOnTab, onTabCents, notOnTabCents, totalCents: onTabCents + notOnTabCents };
}
