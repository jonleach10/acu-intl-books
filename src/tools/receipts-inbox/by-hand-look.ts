// What the admin's own filings are planned from (by-hand.ts): one look at the program's scans, its open finance sheets' bank
// lines and the Needs attention tab. Reads only.
//
// One look serves every receipt, so a page that lists them all plans each with no call of its own. It costs what each
// year's ScanStore.load does, one read of the tool spreadsheet, and one search in Drive for each receipt of several pages
// that isn't filed. A plan asks for more only where it has to: the PDF of a receipt this Mac hasn't read yet, which a run
// does before, and the bank's kept exports, once a look for the receipts with no reading.

import type { DriveTarget, SpreadsheetTarget } from "../../shared/config";
import { type CalendarDate, formatDate } from "../../shared/dates";
import { bankLineSubjects } from "../../shared/items/bank-lines";
import { bankLineKey, fingerprintOf, type RowSubject } from "../../shared/items/key";
import type { ItemLine } from "../../shared/items/line";
import { ItemReader } from "../../shared/items/store";
import type { Ports, SheetsPorts } from "../../shared/ports";
import type { Program } from "../../shared/program";
import { moneyOf } from "../../shared/program-format";
import { type CellInfo, EMPTY_CELL, findHeader, isCellEmpty } from "../../shared/sheet-cells";
import { parseMonthTab } from "../../shared/tabs";
import type { DriveScanStore } from "./drive-scan-store";
import type { KnownReceipts } from "./known-receipts";
import { combinedFilesOf } from "./merged-from";
import { type InboxSheetRow, readInboxRows } from "./rows";
import type { InboxRunOptions } from "./run";
import type { LoadedScans, LoadedTab } from "./scans";
import { type ImportRecord, linesIn, type SheetLine } from "./sheet-lines";

/** An open year and its finance sheet. */
export interface ByHandYear {
  year: number;
  sheet: SpreadsheetTarget;
}

/** With the scans in its folders. */
export interface ScannedYear extends ByHandYear {
  scans: Pick<DriveScanStore, "load" | "loadInbox" | "localFile" | "knows" | "fileOutside">;
}

/** Where the admin's filings are planned and made. */
export interface ByHandOn {
  /** One, or two around New Year. A scan of one year can go on a line of the other. */
  years: readonly ScannedYear[];
  tool: SpreadsheetTarget;
  record: ImportRecord;
  drive: DriveTarget;
  /** Whether production's records may be written. */
  production: boolean;
  program: Program;
  aliases: InboxRunOptions["aliases"];
  /** What this Mac knows of the receipts: the app's own, which its pages and runs ask too. */
  receipts: Pick<KnownReceipts, "lines" | "readingOn" | "read">;
  /** The day each scan reached the inbox, by file ID, for those where it is known. */
  arrived: ReadonlyMap<string, CalendarDate>;
  /**
   * The checksum of every file in the program's folders as the pages' last look listed them, by file ID. A click lists only
   * the inboxes, and a line it reads may have a file from another folder.
   */
  contents: ReadonlyMap<string, string>;
  /** Where combined PDFs are made on this Mac. */
  mergedDir: string;
}

/** A bank line by what stays true when rows move: its sheet's year, and `bankLineKey`'s text. */
export interface LineName {
  year: number;
  key: string;
}

/** A bank line where it is now. */
export interface FoundLine {
  name: LineName;
  year: ByHandYear;
  tab: LoadedTab;
  row: InboxSheetRow;
  subject: RowSubject;
  /** How many lines of its tab have its date and amount, this one included. */
  alike: number;
}

export interface LookedYear {
  of: ScannedYear;
  loaded: LoadedScans;
  /** Every row with a vendor, also one whose date or amount can't be read. */
  rows: InboxSheetRow[];
  lines: FoundLine[];
}

/** What a filing is planned from. The app's pages make one of what they have read already (receipt-look.ts). */
export interface Look {
  on: Pick<ByHandOn, "program" | "drive" | "aliases" | "receipts" | "arrived" | "contents">;
  today: CalendarDate;
  years: readonly LookedYear[];
  /** Every year's lines, as a receipt is looked for among them, in one array: `readingOn` goes by which array it is. */
  known: readonly SheetLine[];
  /** The Needs attention tab's lines. */
  items: readonly ItemLine[];
  /** The combined files made of each receipt that isn't filed, by its first page: a filing that stopped left one. */
  combined: ReadonlyMap<string, readonly { fileId: string }[]>;
}

/** A click's own. */
export interface ClickLook extends Look {
  /** The Needs attention tab. Asked again, it gives what this look read. */
  itemReader: ItemReader;
}

export type LookPorts = Pick<Ports, "openSheets" | "openDrive" | "now">;

/**
 * `scan`: the only receipt the look is for, a click's, by its first page's file ID. It then costs what an inbox does, but
 * for `everyFolder`: a click that rests on another receipt too, which may be filed.
 */
export async function lookByHand(
  ports: LookPorts,
  on: ByHandOn,
  scan?: string,
  everyFolder = false,
): Promise<ClickLook> {
  const itemReader = new ItemReader(readOnce(await ports.openSheets(on.tool)));
  // At once: neither rests on the other, and a click looks at both again before it writes.
  const [scans, items] = await Promise.all([scansFor(on, everyFolder ? undefined : scan), itemReader.read()]);
  const years = on.years.map((of, i) => lookedYear(of, scans[i]!, on.program));
  const known = scans.flatMap(({ tabs }) => linesIn(tabs, on.program, on.record));
  const several = scans.flatMap((s) =>
    s.manifest.entries.filter(
      (e) => e.parts !== undefined && e.status === "new" && (scan === undefined || scan === e.fileId),
    ),
  );
  const combined = new Map<string, { fileId: string; name: string }[]>();
  if (several.length > 0) {
    const drive = await ports.openDrive();
    for (const { fileId } of several) combined.set(fileId, await combinedFilesOf(drive, fileId));
  }
  const now = ports.now();
  const today = { year: now.getFullYear(), month: now.getMonth() + 1, day: now.getDate() };
  return { on, today, years, known, itemReader, items, combined };
}

/** A year of a look, from what was loaded of it. */
export function lookedYear(of: ScannedYear, loaded: LoadedScans, program: Program): LookedYear {
  const tabs = loaded.tabs.filter((t) => parseMonthTab(t.title) !== null);
  return {
    of,
    loaded,
    rows: tabs.flatMap((tab) => rowsOf(tab, program)),
    lines: tabs.flatMap((tab) => linesOf(of, tab, program)),
  };
}

/**
 * Every folder's scans, or for one receipt the inboxes' alone, while they show it whole: open, with all its pages and
 * nothing noted of any. One that is filed, in part or whole, takes every folder to tell.
 */
async function scansFor({ years }: ByHandOn, scan: string | undefined): Promise<LoadedScans[]> {
  const inboxes = scan === undefined ? [] : await Promise.all(years.map(({ scans }) => scans.loadInbox()));
  const isWhole = inboxes.some(({ manifest: { entries }, notes }) => {
    const main = entries.find((e) => e.fileId === scan);
    const pages = entries.filter((e) => e === main || main?.parts?.includes(e.driveName));
    return main !== undefined && !notes.some((n) => pages.some((p) => p.fileId === n.fileId));
  });
  return isWhole ? inboxes : Promise.all(years.map(({ scans }) => scans.load()));
}

/** The spreadsheet as it was when each part of it was first asked for. */
export function readOnce(sheets: Pick<SheetsPorts, "listTabs" | "readCells">): typeof sheets {
  let listed: ReturnType<SheetsPorts["listTabs"]> | null = null;
  const read = new Map<string, ReturnType<SheetsPorts["readCells"]>>();
  return {
    listTabs: () => (listed ??= sheets.listTabs()),
    readCells: (title) => {
      const cells = read.get(title) ?? sheets.readCells(title);
      read.set(title, cells);
      return cells;
    },
  };
}

const rowsOf = ({ title, cells }: LoadedTab, program: Program): InboxSheetRow[] =>
  readInboxRows(title, cells, program.vendorName, { forTargets: true });

/** The bank lines of a tab that a receipt can go on or be told not to: those with a vendor, a date and an amount. */
export function linesOf(year: ByHandYear, tab: LoadedTab, program: Program): FoundLine[] {
  const subjects = bankLineSubjects(tab.title, tab.cells, moneyOf(program));
  const subjectAt = new Map(subjects.map((s) => [s.row - 1, s.subject]));
  const day = ({ date, cents }: RowSubject): string => `${formatDate(date)}|${cents}`;
  const alike = Map.groupBy(
    subjects.flatMap((s) => s.subject ?? []),
    day,
  );
  return rowsOf(tab, program).flatMap((row): FoundLine[] => {
    const subject = subjectAt.get(row.rowIndex) ?? null;
    if (subject === null || row.date === null || row.amountCents === 0) return [];
    const name = { year: year.year, key: bankLineKey(subject) };
    return [{ name, year, tab, row, subject, alike: alike.get(day(subject))!.length }];
  });
}

/** The cells of the line that tell it and that a filing writes, with their columns' names. */
export function cellsOf({
  tab,
  row,
}: FoundLine): Record<LineColumn, { col: number; header: CellInfo; cell: CellInfo }> {
  const texts = tab.cells.map((r) => r.map((c) => c.text));
  const { rowIndex, columns } = findHeader(texts, LINE_COLUMNS);
  const at = (name: LineColumn) => {
    const col = columns[name]!;
    return { col, header: tab.cells[rowIndex]![col]!, cell: tab.cells[row.rowIndex]?.[col] ?? EMPTY_CELL };
  };
  return Object.fromEntries(LINE_COLUMNS.map((name) => [name, at(name)])) as ReturnType<typeof cellsOf>;
}

export const LINE_COLUMNS = ["Date", "Vendor", "Amount", "Category", "Details", "Receipt"] as const;
export type LineColumn = (typeof LINE_COLUMNS)[number];

/** The row of the tab's column names. */
export function headerRowOf({ cells }: LoadedTab): number {
  return findHeader(
    cells.map((r) => r.map((c) => c.text)),
    LINE_COLUMNS,
  ).rowIndex;
}

/**
 * What the admin saw of a line, as seven letters: the words that name it, its receipt, and its Details when the filing adds
 * to them. With an old N/A it is Details and Category too, which say that it is one. A line with an equal can take the
 * other's place when a row moves, so there it is every cell of the row and how many there are.
 */
export function lineSeen(line: FoundLine, withDetails: boolean): string {
  const { Date, Vendor, Amount, Category, Details, Receipt } = cellsOf(line);
  const { oldMark } = line.row;
  const holds = ({ cell: { text, links, chipUris } }: { cell: CellInfo }) => JSON.stringify([text, links, chipUris]);
  const row = line.tab.cells[line.row.rowIndex]!;
  const whole =
    line.alike === 1
      ? []
      : row.flatMap((c, col) => (isCellEmpty(c) ? [] : [JSON.stringify([col, c.text, c.links, c.chipUris])]));
  return fingerprintOf([
    line.name.key,
    ...[Date, Vendor, Amount].map((c) => c.cell.text),
    holds(Receipt),
    ...(withDetails || oldMark ? [holds(Details)] : []),
    ...(oldMark ? [holds(Category)] : []),
    String(line.alike),
    ...whole,
  ]);
}
