// Turns the rows to import into one list of Sheets requests, and checks the sheet afterwards. Pure:
// run.ts reads the sheet, passes what it read in, and applies the requests.
//
// One batch: [ledger tab], then per month tab oldest first either (header fix, append) or
// (duplicate Template, unhide, append), then the ledger rows. The Sheets API applies a batch all or
// nothing, so rows and their ledger entries always land together. With the ledger in the tool spreadsheet
// its rows are a second batch there, so the two can land apart: recover-plan.ts finds an import that did.

import type { sheets_v4 } from "googleapis/build/src/apis/sheets/v4";
import { scrubBankIds } from "../../shared/bank-ids";
import { compareDates, formatDate, fromSheetsSerial, toSheetsSerial, tryParseDate, type CalendarDate } from "../../shared/dates";
import type { ColumnValidation, TabInfo } from "../../shared/google/sheets";
import { buildUpdateCellsRequest, findHeader, isCellEmpty, type CellInfo } from "../../shared/sheet-cells";
import { tryParseMoney } from "../../shared/money";
import { monthTabTitle, parseMonthTab, TEMPLATE_TAB } from "../../shared/tabs";
import type { BankRow } from "./bank-format";
import type { SheetEntry } from "./entries";
import { ledgerCreationRows, ledgerRowCells, LEDGER_TAB, readLedger, type Ledger } from "./ledger";

export { TEMPLATE_TAB };
const BASE_HEADERS = ["Date", "Vendor", "Amount", "Category", "Details", "Receipt"] as const;
const ALL_HEADERS = [...BASE_HEADERS, "Reference"] as const;
/**
 * The Template is the one source of a new month tab's columns, so it also needs Tag (listed after Category).
 * Only the header is checked, not its place: every column is found by name.
 * A month tab without Tag still imports; its rows get no tag.
 */
const TEMPLATE_HEADERS = ["Date", "Vendor", "Amount", "Category", "Tag", "Details", "Receipt", "Reference"] as const;
/** Several tags go in one cell. */
export const TAG_SEPARATOR = ", ";
const APPEND_FIELDS = "userEnteredValue,userEnteredFormat.numberFormat";
const TEMPLATE_HELP = "See the README (Month tabs and the Template tab) for how to make it.";

export interface PlannedRow {
  row: BankRow;
  entry: SheetEntry;
  fingerprint: string;
}

export type ReviewKind =
  | "amazon-no-order-id"
  | "several-order-ids"
  | "foreign-not-read"
  | "out-of-order"
  | "possible-duplicate"
  /** A row the ledger may have already, by a text the bank has changed since. */
  | "in-other-words"
  | "outside-validation"
  | "not-hidden"
  | "no-tag-column"
  | "ledger-info";

export interface ReviewItem {
  kind: ReviewKind;
  text: string;
  /** On a possible duplicate, or one in other words, only: the row it is about, for a screen that words it itself. */
  row?: NamedRow;
}

/** A row of the file by what names it on a screen. `vendor` is the one the sheet gets. */
export interface NamedRow {
  date: CalendarDate;
  vendor: string;
  /** Signed: negative = debit. */
  amountCents: number;
}

export interface PlanInput {
  /** The rows to write (already diffed against the ledger). */
  rows: readonly PlannedRow[];
  tabs: readonly TabInfo[];
  /** Cells of the month tabs the rows land in, and of Template when read. */
  grids: ReadonlyMap<string, readonly (readonly CellInfo[])[]>;
  /** The Category column's dropdown on those tabs and on Template. */
  validation: ReadonlyMap<string, ColumnValidation>;
  ledger: Ledger;
  /**
   * The ledger tab's sheet ID when the ledger is in the tool spreadsheet, where it exists already: its rows are then a
   * write of their own, `recordRequests`. Absent: the ledger is this sheet's, in the one batch.
   */
  recordSheetId?: number;
  /** First run only. */
  start: CalendarDate | null;
  /** The full IBAN. */
  account: string;
  /** The file name, IBAN masked. */
  source: string;
  importedAt: Date;
}

export interface PlannedTab {
  title: string;
  sheetId: number;
  isNew: boolean;
  /** 0-based row of the first appended row. */
  startRow: number;
  /** A "Reference" header is written next to Receipt. */
  headerFixed: boolean;
  /** The tab has a Tag column, so the rows' tags are written. */
  hasTag: boolean;
  rows: PlannedRow[];
}

export interface ExpectedRow {
  date: CalendarDate;
  vendor: string;
  /** Sheet amounts are positive. */
  amountCents: number;
  category: string;
  /** Checked only on a tab with a Tag column. */
  tag: string;
  details: string;
  reference: string;
}

export interface ExpectedTab {
  title: string;
  isNew: boolean;
  startRow: number;
  columns: Record<string, number>;
  /** Where the Reference header is written, when it is. */
  headerFix: { row: number; col: number } | null;
  rows: ExpectedRow[];
}

export interface ExpectedImport {
  tabs: ExpectedTab[];
  ledger: { isNew: boolean; counts: ReadonlyMap<string, number> };
}

export interface SheetPlan {
  requests: sheets_v4.Schema$Request[];
  /** The ledger rows' batch for the tool spreadsheet, to send after `requests`. With `recordSheetId` only. */
  recordRequests?: sheets_v4.Schema$Request[];
  tabs: PlannedTab[];
  ledgerIsNew: boolean;
  /** Plan-level review items; run.ts adds the row-level ones. */
  review: ReviewItem[];
  expected: ExpectedImport;
}

/** Why nothing can be planned: the sentence, and which refusal it is. */
export interface PlanRefused {
  fatal: string;
  refusal: "year-without-months" | "no-record" | "no-template" | "sheet-layout";
  /** The bookings' years with no month tab, with `year-without-months` only. */
  yearsWithoutMonths?: number[];
}

export type PlanResult = { plan: SheetPlan } | PlanRefused;

interface Columns {
  rowIndex: number;
  columns: Record<string, number>;
  headerFix: { row: number; col: number } | null;
}

export function planWrites(input: PlanInput): PlanResult {
  const { rows, tabs, grids, ledger } = input;

  const years = new Set(tabs.flatMap((t) => parseMonthTab(t.title)?.year ?? []));
  const stray = [...new Set(rows.map((r) => r.row.bookingDate.year))].filter((y) => !years.has(y)).sort();
  if (stray.length > 0) {
    return {
      fatal: `Bookings dated ${stray.join(", ")} have no month tabs (the sheet holds ${[...years].sort().join(", ") || "no month tabs"}); start a new year's sheet.`,
      refusal: "year-without-months",
      yearsWithoutMonths: stray,
    };
  }

  const byTab = groupByTab(rows);
  const existing = new Map(tabs.map((t) => [t.title, t]));
  const needsTemplate = [...byTab.keys()].some((title) => !existing.has(title));
  const template = needsTemplate ? readTemplate(tabs, grids) : null;
  if (template && "fatal" in template) return template;

  if (!ledger.exists && !input.start) return { fatal: "A new import ledger needs a start date.", refusal: "no-record" };

  const freshId = makeFreshId(tabs.map((t) => t.sheetId));
  const requests: sheets_v4.Schema$Request[] = [];
  const review: ReviewItem[] = [];
  const planned: PlannedTab[] = [];
  const expectedTabs: ExpectedTab[] = [];
  const order = [...tabs].sort((a, b) => a.index - b.index).map((t) => t.title);

  const ledgerSheetId = input.recordSheetId ?? (ledger.exists ? (existing.get(LEDGER_TAB)?.sheetId ?? freshId()) : freshId());
  if (!ledger.exists) {
    requests.push(
      { addSheet: { properties: { sheetId: ledgerSheetId, title: LEDGER_TAB, hidden: true } } },
      { updateCells: { start: { sheetId: ledgerSheetId, rowIndex: 0, columnIndex: 0 }, rows: ledgerCreationRows(input.start!, input.account), fields: "userEnteredValue" } },
    );
  }

  const titles = [...byTab.keys()].sort((a, b) => monthKey(a) - monthKey(b));
  for (const title of titles) {
    const tabRows = byTab.get(title)!;
    const info = existing.get(title);
    const state = info ? existingState(title, grids.get(title) ?? []) : templateState(template!.grid);
    if ("fatal" in state) return state;

    const sheetId = info ? info.sheetId : freshId();
    const startRow = lastFilledRow(info ? (grids.get(title) ?? []) : template!.grid) + 1;
    const { columns } = state;

    if (info) {
      if (state.headerFix) {
        requests.push(buildUpdateCellsRequest(sheetId, { row: state.headerFix.row, col: state.headerFix.col, value: { kind: "text", text: "Reference" } }));
      }
    } else {
      const insertSheetIndex = insertionIndex(title, order);
      order.splice(insertSheetIndex, 0, title);
      requests.push(
        { duplicateSheet: { sourceSheetId: template!.sheetId, insertSheetIndex, newSheetId: sheetId, newSheetName: title } },
        { updateSheetProperties: { properties: { sheetId, hidden: false }, fields: "hidden" } },
      );
    }
    requests.push({
      appendCells: { sheetId, rows: tabRows.map((r) => ({ values: sheetCells(r, columns) })), fields: APPEND_FIELDS },
    });

    if (info) review.push(...existingTabReview(title, grids.get(title) ?? [], state, tabRows, ledger));
    review.push(...validationReview(title, startRow, tabRows.length, input.validation.get(info ? title : TEMPLATE_TAB)));
    const hasTag = columns.Tag !== undefined;
    const untagged = tabRows.filter((r) => r.entry.tags.length > 0).length;
    if (!hasTag && untagged > 0) {
      review.push({
        kind: "no-tag-column",
        text: `${title}: no Tag column; ${untagged} ${untagged === 1 ? "row has" : "rows have"} a tag to write, so add a Tag column after Category and fill the tags later.`,
      });
    }

    planned.push({ title, sheetId, isNew: !info, startRow, headerFixed: state.headerFix !== null, hasTag, rows: tabRows });
    expectedTabs.push({
      title,
      isNew: !info,
      startRow,
      columns,
      headerFix: state.headerFix,
      rows: tabRows.map(({ row, entry }) => ({
        date: row.bookingDate,
        vendor: entry.vendor,
        amountCents: Math.abs(row.amountCents),
        category: entry.category,
        tag: entry.tags.join(TAG_SEPARATOR),
        details: entry.details,
        reference: entry.reference,
      })),
    });
  }

  const elsewhere = input.recordSheetId !== undefined;
  // The finance sheet may hold a bank identifier; the tool spreadsheet may not (ADR 0002).
  const kept = elsewhere ? scrubBankIds : (s: string) => s;
  const lines = planned.map((tab) => ({
    title: tab.title,
    rows: tab.rows.map((r) => ({ row: r.row, fingerprint: r.fingerprint, vendor: kept(r.entry.vendor) })),
  }));
  const record = recordRequest(ledgerSheetId, lines, { importedAt: input.importedAt, source: kept(input.source) });
  if (!elsewhere) requests.push(record);

  const counts = new Map<string, number>();
  for (const r of ledger.rows) counts.set(r.fingerprint, (counts.get(r.fingerprint) ?? 0) + 1);
  for (const r of rows) counts.set(r.fingerprint, (counts.get(r.fingerprint) ?? 0) + 1);

  return {
    plan: {
      requests,
      ...(elsewhere ? { recordRequests: [record] } : {}),
      tabs: planned,
      ledgerIsNew: !ledger.exists,
      review,
      expected: { tabs: expectedTabs, ledger: { isNew: !ledger.exists, counts } },
    },
  };
}

/** A bank line's place in the ledger: its vendor as the month tab got it, with no bank identifier in the tool spreadsheet. */
export interface RecordLine {
  row: BankRow;
  fingerprint: string;
  vendor: string;
}

/** The append of an import's ledger lines, for the import itself and for finishing one that stopped: one form for both. */
export function recordRequest(
  sheetId: number,
  tabs: readonly { title: string; rows: readonly RecordLine[] }[],
  { importedAt, source }: { importedAt: Date; source: string },
): sheets_v4.Schema$Request {
  const rows = tabs.flatMap(({ title, rows }) =>
    rows.map((r) => ({ values: ledgerRowCells({ ...r, tab: title, importedAt, source }) })),
  );
  return { appendCells: { sheetId, rows, fields: "userEnteredValue" } };
}

/** Rows split by booking month, each tab's rows oldest first, same-day rows in reverse file order. */
export function groupByTab<R extends { row: BankRow }>(rows: readonly R[]): Map<string, R[]> {
  const sorted = [...rows].sort(
    (a, b) => compareDates(a.row.bookingDate, b.row.bookingDate) || b.row.fileIndex - a.row.fileIndex,
  );
  const byTab = new Map<string, R[]>();
  for (const r of sorted) {
    const title = monthTabTitle(r.row.bookingDate.year, r.row.bookingDate.month);
    const tabRows = byTab.get(title);
    if (tabRows) tabRows.push(r);
    else byTab.set(title, [r]);
  }
  return byTab;
}

function monthKey(title: string): number {
  const { year, month } = parseMonthTab(title)!;
  return year * 12 + month;
}

/** The same counter as migrate-monthly-tabs: IDs from 1000, skipping any in use. */
function makeFreshId(used: readonly number[]): () => number {
  const taken = new Set(used);
  let next = 1000;
  return () => {
    while (taken.has(next)) next++;
    taken.add(next);
    return next;
  };
}

/** Right after the latest earlier month tab, else before the earliest later one, else first. */
function insertionIndex(title: string, order: readonly string[]): number {
  const key = monthKey(title);
  const months = order.flatMap((t, position) => (parseMonthTab(t) ? [{ position, key: monthKey(t) }] : []));
  const earlier = months.filter((m) => m.key < key).sort((a, b) => b.key - a.key)[0];
  if (earlier) return earlier.position + 1;
  const later = months.filter((m) => m.key > key).sort((a, b) => a.key - b.key)[0];
  return later ? later.position : 0;
}

function readTemplate(
  tabs: readonly TabInfo[],
  grids: ReadonlyMap<string, readonly (readonly CellInfo[])[]>,
): { sheetId: number; grid: readonly (readonly CellInfo[])[] } | PlanRefused {
  const info = tabs.find((t) => t.title === TEMPLATE_TAB);
  if (!info) return { fatal: `A new month tab is needed but there is no "${TEMPLATE_TAB}" tab. ${TEMPLATE_HELP}`, refusal: "no-template" };
  const grid = grids.get(TEMPLATE_TAB) ?? [];
  let header;
  try {
    header = findHeader(texts(grid), TEMPLATE_HEADERS);
  } catch {
    return { fatal: `The "${TEMPLATE_TAB}" tab does not have the headers ${TEMPLATE_HEADERS.join(", ")}. ${TEMPLATE_HELP}`, refusal: "sheet-layout" };
  }
  if (lastFilledRow(grid) > header.rowIndex) {
    return { fatal: `The "${TEMPLATE_TAB}" tab has data rows below its header; it must be empty. ${TEMPLATE_HELP}`, refusal: "sheet-layout" };
  }
  return { sheetId: info.sheetId, grid };
}

function templateState(grid: readonly (readonly CellInfo[])[]): Columns {
  const header = findHeader(texts(grid), TEMPLATE_HEADERS);
  return { rowIndex: header.rowIndex, columns: header.columns, headerFix: null };
}

/** Adds the Tag column's index when the header row has one. */
function withTagColumn(columns: Record<string, number>, grid: readonly (readonly CellInfo[])[], rowIndex: number): Record<string, number> {
  const tag = (grid[rowIndex] ?? []).findIndex((c) => c.text.trim().toLowerCase() === "tag");
  return tag === -1 ? columns : { ...columns, Tag: tag };
}

/** Finds the seven columns of a month tab, or plans a Reference header when only that one is missing. */
function existingState(title: string, grid: readonly (readonly CellInfo[])[]): Columns | PlanRefused {
  const refuse = (why: unknown): PlanRefused => ({ fatal: `${title}: ${why}`, refusal: "sheet-layout" });
  try {
    const header = findHeader(texts(grid), ALL_HEADERS);
    return { rowIndex: header.rowIndex, columns: withTagColumn(header.columns, grid, header.rowIndex), headerFix: null };
  } catch (err) {
    if (!(err instanceof Error) || !err.message.startsWith("No header row")) {
      return refuse(err instanceof Error ? err.message : err);
    }
  }
  try {
    const header = findHeader(texts(grid), BASE_HEADERS);
    const col = header.columns.Receipt! + 1;
    if (!isCellEmpty(grid[header.rowIndex]?.[col])) {
      return refuse('there is no "Reference" header and the cell right of Receipt is not empty.');
    }
    const columns = withTagColumn({ ...header.columns, Reference: col }, grid, header.rowIndex);
    return { rowIndex: header.rowIndex, columns, headerFix: { row: header.rowIndex, col } };
  } catch (err) {
    return refuse(err instanceof Error ? err.message : err);
  }
}

function texts(grid: readonly (readonly CellInfo[])[]): string[][] {
  return grid.map((r) => r.map((c) => c.text));
}

/** The 0-based index of the last row with anything in it; -1 for an empty grid. */
function lastFilledRow(grid: readonly (readonly CellInfo[])[]): number {
  for (let r = grid.length - 1; r >= 0; r--) if (grid[r]!.some((c) => !isCellEmpty(c))) return r;
  return -1;
}

function sheetCells(planned: PlannedRow, columns: Record<string, number>): sheets_v4.Schema$CellData[] {
  const { row, entry } = planned;
  const cells: sheets_v4.Schema$CellData[] = Array.from({ length: Math.max(...Object.values(columns)) + 1 }, () => ({}));
  const text = (s: string): sheets_v4.Schema$CellData => (s === "" ? {} : { userEnteredValue: { stringValue: s } });
  cells[columns.Date!] = {
    userEnteredValue: { numberValue: toSheetsSerial(row.bookingDate) },
    userEnteredFormat: { numberFormat: { type: "DATE", pattern: "dd.mm.yyyy" } },
  };
  cells[columns.Vendor!] = text(entry.vendor);
  cells[columns.Amount!] = {
    userEnteredValue: { numberValue: Math.abs(row.amountCents) / 100 },
    userEnteredFormat: { numberFormat: { type: "CURRENCY", pattern: '"€"#,##0.00' } },
  };
  cells[columns.Category!] = text(entry.category);
  if (columns.Tag !== undefined) cells[columns.Tag] = text(entry.tags.join(TAG_SEPARATOR));
  cells[columns.Details!] = text(entry.details);
  cells[columns.Reference!] = text(entry.reference);
  return cells;
}

/** Out-of-order rows and possible hand-entered duplicates in a tab that already has rows. */
function existingTabReview(
  title: string,
  grid: readonly (readonly CellInfo[])[],
  state: Columns,
  tabRows: readonly PlannedRow[],
  ledger: Ledger,
): ReviewItem[] {
  const items: ReviewItem[] = [];
  const { Date: dateCol, Amount: amountCol } = state.columns;

  const body = grid.slice(state.rowIndex + 1);
  const dates = body.flatMap((r) => {
    const d = readDate(r[dateCol!]);
    return d ? [d] : [];
  });
  const lastDate = dates.at(-1);
  if (lastDate) {
    for (const { row } of tabRows) {
      if (compareDates(row.bookingDate, lastDate) < 0) {
        items.push({
          kind: "out-of-order",
          text: `${title}: ${formatDate(row.bookingDate)} is earlier than the tab's last dated row (${formatDate(lastDate)}); out of date order, sort by hand if wanted.`,
        });
      }
    }
  }

  const key = (date: CalendarDate, cents: number) => `${formatDate(date)}|${cents}`;
  const inTab = new Map<string, number>();
  for (const r of body) {
    const d = readDate(r[dateCol!]);
    const cents = readAmount(r[amountCol!]);
    if (d && cents !== null) inTab.set(key(d, Math.abs(cents)), (inTab.get(key(d, Math.abs(cents))) ?? 0) + 1);
  }
  const inLedger = new Map<string, number>();
  for (const r of ledger.rows) {
    if (r.tab !== title || !r.bookingDate || r.amountCents === null) continue;
    const k = key(r.bookingDate, Math.abs(r.amountCents));
    inLedger.set(k, (inLedger.get(k) ?? 0) + 1);
  }
  for (const { row, entry } of tabRows) {
    const k = key(row.bookingDate, Math.abs(row.amountCents));
    if ((inTab.get(k) ?? 0) > (inLedger.get(k) ?? 0)) {
      items.push({
        kind: "possible-duplicate",
        text: `${title}: ${formatDate(row.bookingDate)} ${(Math.abs(row.amountCents) / 100).toFixed(2)} (line ${row.line}): same date and amount already in the tab, not from an import.`,
        row: { date: row.bookingDate, vendor: entry.vendor, amountCents: row.amountCents },
      });
    }
  }
  return items;
}

/** The appended rows that no part of the Category dropdown covers. */
function validationReview(title: string, startRow: number, count: number, validation: ColumnValidation | undefined): ReviewItem[] {
  const outside = Array.from({ length: count }, (_, i) => startRow + i).filter(
    (r) => !validation?.ranges.some((range) => r >= range.startRow && r < range.endRow),
  );
  if (outside.length === 0) return [];
  return [
    {
      kind: "outside-validation",
      text: `${title}: ${rowList(outside.map((r) => r + 1))} outside the Category dropdown range; extend the validation to the whole column.`,
    },
  ];
}

function rowList(numbers: readonly number[]): string {
  const runs: string[] = [];
  for (let i = 0; i < numbers.length; ) {
    let j = i;
    while (numbers[j + 1] === numbers[j]! + 1) j++;
    runs.push(j === i ? `${numbers[i]}` : `${numbers[i]}-${numbers[j]}`);
    i = j + 1;
  }
  return `${numbers.length === 1 ? "row" : "rows"} ${runs.join(", ")} ${numbers.length === 1 ? "is" : "are"}`;
}

/** A month tab's Date cell. */
export function readDate(cell: CellInfo | undefined): CalendarDate | null {
  if (!cell) return null;
  return tryParseDate(cell.text) ?? (cell.numberValue !== null ? fromSheetsSerial(cell.numberValue) : null);
}

/** A month tab's Amount cell, in cents. */
export function readAmount(cell: CellInfo | undefined): number | null {
  if (!cell) return null;
  return cell.numberValue !== null ? Math.round(cell.numberValue * 100) : tryParseMoney(cell.text);
}

export interface AfterState {
  tabs: readonly TabInfo[];
  /** Every touched tab and the ledger, as read after the write. */
  grids: ReadonlyMap<string, readonly (readonly CellInfo[])[]>;
}

/** Compares the sheet after the write with the plan. Returns the problems; none means all landed. */
export function checkImport(expected: ExpectedImport, after: AfterState): string[] {
  const problems: string[] = [];

  for (const tab of expected.tabs) {
    const info = after.tabs.find((t) => t.title === tab.title);
    if (!info) {
      problems.push(`${tab.title}: the tab is missing after the write.`);
      continue;
    }
    if (tab.isNew && info.hidden) problems.push(`${tab.title}: the new tab is still hidden.`);
    const grid = after.grids.get(tab.title) ?? [];

    if (tab.headerFix && grid[tab.headerFix.row]?.[tab.headerFix.col]?.text.trim() !== "Reference") {
      problems.push(`${tab.title}: the Reference header was not written.`);
    }
    problems.push(...checkRows(tab, grid));
  }

  const ledgerInfo = after.tabs.find((t) => t.title === LEDGER_TAB);
  if (!ledgerInfo) {
    problems.push(`${LEDGER_TAB}: the tab is missing after the write.`);
  } else {
    if (expected.ledger.isNew && !ledgerInfo.hidden) problems.push(`${LEDGER_TAB}: the new tab should be hidden but is visible.`);
    problems.push(...checkLedger(expected.ledger.counts, after.grids.get(LEDGER_TAB) ?? []));
  }
  return problems;
}

function checkRows(tab: ExpectedTab, grid: readonly (readonly CellInfo[])[]): string[] {
  const problems: string[] = [];
  let offset = 0;
  const first = tab.rows[0];
  if (first && differences(grid[tab.startRow], first, tab.columns).length > 0) {
    const found = grid.findIndex((r, i) => i > tab.startRow && differences(r, first, tab.columns).length === 0);
    if (found !== -1) {
      offset = found - tab.startRow;
      problems.push(`${tab.title}: rows landed ${offset} row(s) lower than predicted (row ${found + 1} instead of ${tab.startRow + 1}); another row was added meanwhile.`);
    }
  }
  tab.rows.forEach((expected, i) => {
    const r = tab.startRow + offset + i;
    const row = grid[r];
    if (!row || row.every((c) => isCellEmpty(c))) {
      problems.push(`${tab.title} row ${r + 1}: missing after the write.`);
      return;
    }
    const diffs = differences(row, expected, tab.columns);
    if (diffs.length > 0) problems.push(`${tab.title} row ${r + 1}: changed (${diffs.join("; ")}).`);
  });
  return problems;
}

/** What differs between a sheet row and the row that was meant to be written. */
function differences(row: readonly CellInfo[] | undefined, expected: ExpectedRow, columns: Record<string, number>): string[] {
  const at = (name: string) => row?.[columns[name]!];
  const out: string[] = [];
  const date = readDate(at("Date"));
  if (!date || compareDates(date, expected.date) !== 0) out.push(`Date: expected ${formatDate(expected.date)}, found ${at("Date")?.text ?? ""}`);
  const cents = readAmount(at("Amount"));
  if (cents === null || Math.abs(cents) !== expected.amountCents) out.push(`Amount: expected ${expected.amountCents / 100}, found ${at("Amount")?.text ?? ""}`);
  for (const [name, want] of [
    ["Vendor", expected.vendor],
    ["Category", expected.category],
    ["Tag", expected.tag],
    ["Details", expected.details],
    ["Reference", expected.reference],
  ] as const) {
    if (name === "Tag" && columns.Tag === undefined) continue;
    const found = at(name)?.text ?? "";
    if (found !== want) out.push(`${name}: expected "${want}", found "${found}"`);
  }
  return out;
}

function checkLedger(expected: ReadonlyMap<string, number>, grid: readonly (readonly CellInfo[])[]): string[] {
  let ledger: Ledger;
  try {
    ledger = readLedger(grid);
  } catch (err) {
    return [`${LEDGER_TAB}: cannot be read after the write (${err instanceof Error ? err.message : err}).`];
  }
  const actual = new Map<string, number>();
  for (const r of ledger.rows) actual.set(r.fingerprint, (actual.get(r.fingerprint) ?? 0) + 1);
  let missing = 0;
  let total = 0;
  for (const [fp, count] of expected) {
    total += count;
    missing += Math.max(0, count - (actual.get(fp) ?? 0));
  }
  return missing > 0 ? [`${LEDGER_TAB}: ${missing} of ${total} ledger rows are missing after the write.`] : [];
}
