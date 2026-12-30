// Thin wrapper over the Sheets API: list tabs, read values plus link/chip metadata,
// find columns by header text, write cells (text, Drive file chip, hyperlink) in batches of at most 10 chips.

import type { sheets_v4 } from "googleapis/build/src/apis/sheets/v4";
import type { OAuth2Client } from "google-auth-library";
import { describeApiError, isRateLimited, NoTabInAnswer } from "../google-errors";
import { googleClients } from "./clients";
import { sheetsReads } from "../sheets-reads";
import {
  EMPTY_CELL,
  buildUpdateCellsRequest,
  findHeader,
  isCellEmpty,
  type CellInfo,
  type CellValue,
  type CellWrite,
  type HeaderMatch,
  type TabCells,
} from "../sheet-cells";

// The pure cell helpers live in ../sheet-cells and the error text in ../google-errors, so the
// sandbox can use them without googleapis.
export { EMPTY_CELL, buildUpdateCellsRequest, describeApiError, findHeader, isCellEmpty };
export type { CellInfo, CellValue, CellWrite, HeaderMatch };

export interface TabInfo {
  sheetId: number;
  title: string;
  index: number;
  rowCount: number;
  columnCount: number;
  /** Optional so test fakes need not set it; absent means visible. */
  hidden?: boolean;
}

/** A tab with what is written in it. */
export interface TabContents {
  tab: TabInfo;
  /** What each cell shows. */
  rows: string[][];
  /**
   * It holds something that shows no text: a formula with an empty answer, a pivot table, a note, a chart, a slicer or a
   * protected range, or it has no grid of cells at all.
   */
  unseen: boolean;
}

/** The dropdown (list validation) on one column: its options and the rows it covers. */
export interface ColumnValidation {
  options: string[];
  /** 0-based row ranges, end exclusive, in ascending order. */
  ranges: { startRow: number; endRow: number }[];
}

/** Converts API cell data into CellInfo. Pure; exported for tests. */
export function toCellInfo(data: sheets_v4.Schema$CellData | undefined): CellInfo {
  if (!data) return EMPTY_CELL;

  const links = new Set<string>();
  if (data.hyperlink) links.add(data.hyperlink);
  for (const run of data.textFormatRuns ?? []) {
    if (run.format?.link?.uri) links.add(run.format.link.uri);
  }
  const formulaLink = hyperlinkFormulaTarget(data.userEnteredValue?.formulaValue);
  if (formulaLink) links.add(formulaLink);

  const chipUris = (data.chipRuns ?? []).flatMap((run) => {
    const uri = run.chip?.richLinkProperties?.uri;
    return uri ? [uri] : [];
  });

  return {
    text: data.formattedValue ?? "",
    links: [...links],
    chipUris,
    numberValue: data.userEnteredValue?.numberValue ?? null,
    ...(data.userEnteredValue?.formulaValue && !formulaLink ? { formula: true as const } : {}),
  };
}

function hyperlinkFormulaTarget(formula: string | null | undefined): string | null {
  const m = formula && /^=\s*HYPERLINK\(\s*"((?:[^"]|"")*)"/i.exec(formula);
  return m ? m[1]!.replaceAll('""', '"') : null;
}

/**
 * Reads the list validation of the first column of a grid read (one column's range). Rows without a
 * list rule split the ranges; the options are those of the first ruled row. Pure; exported for tests.
 */
export function toColumnValidation(grid: sheets_v4.Schema$GridData | undefined): ColumnValidation {
  const result: ColumnValidation = { options: [], ranges: [] };
  const first = grid?.startRow ?? 0;
  (grid?.rowData ?? []).forEach((row, i) => {
    const condition = row.values?.[0]?.dataValidation?.condition;
    if (condition?.type !== "ONE_OF_LIST") return;
    if (result.ranges.length === 0) {
      result.options = (condition.values ?? []).map((v) => v.userEnteredValue ?? "");
    }
    const last = result.ranges.at(-1);
    if (last && last.endRow === first + i) last.endRow++;
    else result.ranges.push({ startRow: first + i, endRow: first + i + 1 });
  });
  return result;
}

/** Column letters for an A1 range: 0 → "A", 26 → "AA". */
export function columnLetters(index: number): string {
  let s = "";
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}

/** A1 sheet reference with the title quoted, e.g. 'Archive – all 2026'. */
export function quoteTabTitle(title: string): string {
  return `'${title.replaceAll("'", "''")}'`;
}

/**
 * The Sheets API refuses a batchUpdate with more than 10 Drive chips: "Invalid requests[10].updateCells:
 * The number of drive chip requests exceeds the limit of 10." (400).
 */
export const DRIVE_CHIPS_PER_BATCH = 10;

/** Splits writes, in order, into groups of at most `maxChips` Drive chips each. Pure. */
function chunkByChips(writes: readonly CellWrite[], maxChips: number): CellWrite[][] {
  const chunks: CellWrite[][] = [[]];
  let chips = 0;
  for (const w of writes) {
    if (w.value.kind === "fileChip") {
      if (chips === maxChips) {
        chunks.push([]);
        chips = 0;
      }
      chips++;
    }
    chunks.at(-1)!.push(w);
  }
  return chunks;
}

/** What a read of a spreadsheet's tabs asks for. */
const TAB_FIELDS = "sheets.properties(sheetId,title,index,hidden,gridProperties(rowCount,columnCount))";

/**
 * What a read of what is written in a spreadsheet asks for: its tabs, and all that would tell an empty one. Not its
 * comments, which Google leaves out unless a read asks for them with a parameter of its own (commentsViewMode).
 */
const CONTENT_FIELDS =
  "sheets(properties(sheetId,title,index,hidden,sheetType,gridProperties(rowCount,columnCount)),charts.chartId,slicers.slicerId,protectedRanges.protectedRangeId,data.rowData.values(formattedValue,userEnteredValue,note,pivotTable))";

function toTabInfos({ sheets }: sheets_v4.Schema$Spreadsheet): TabInfo[] {
  return (sheets ?? []).map(toTabInfo);
}

function toTabInfo({ properties: p }: sheets_v4.Schema$Sheet): TabInfo {
  return {
    sheetId: p?.sheetId ?? 0,
    title: p?.title ?? "",
    index: p?.index ?? 0,
    rowCount: p?.gridProperties?.rowCount ?? 0,
    columnCount: p?.gridProperties?.columnCount ?? 0,
    hidden: p?.hidden ?? false,
  };
}

/** A tab as `contents` reads it. Pure; exported for tests. */
export function toTabContents(sheet: sheets_v4.Schema$Sheet): TabContents {
  const cells = (sheet.data ?? []).flatMap((d) => (d.rowData ?? []).map((row) => row.values ?? []));
  const showsNothing = (c: sheets_v4.Schema$CellData): boolean => (c.formattedValue ?? "") === "";
  const entered = (c: sheets_v4.Schema$CellData): boolean =>
    Object.values(c.userEnteredValue ?? {}).some((v) => v !== null && v !== "");
  return {
    tab: toTabInfo(sheet),
    rows: cells.map((row) => row.map((c) => c.formattedValue ?? "")),
    unseen:
      (sheet.properties?.sheetType ?? "GRID") !== "GRID" ||
      [sheet.charts, sheet.slicers, sheet.protectedRanges].some((held) => (held ?? []).length > 0) ||
      cells.some((row) => row.some((c) => Boolean(c.note) || Boolean(c.pivotTable) || (showsNothing(c) && entered(c)))),
  };
}

/** What a read of cells asks for, within a sheet's `data`: what toCellInfo takes. */
const CELL_FIELDS =
  "rowData.values(formattedValue,hyperlink,userEnteredValue(formulaValue,numberValue),textFormatRuns.format.link.uri,chipRuns.chip.richLinkProperties.uri)";

/** The cells of the one range read on a sheet, its rows padded to equal width. */
function toCells(sheet: sheets_v4.Schema$Sheet | undefined): CellInfo[][] {
  const rows = (sheet?.data?.[0]?.rowData ?? []).map((row) => (row.values ?? []).map(toCellInfo));
  const width = Math.max(0, ...rows.map((r) => r.length));
  return rows.map((r) => [...r, ...Array.from({ length: width - r.length }, () => EMPTY_CELL)]);
}

/** Waits before each retry of a rate-limited call: 2, 4, 8, 16, 32 s, 62 s in all, past the quota's one-minute refill. */
const RETRY_WAITS_MS = [2000, 4000, 8000, 16000, 32000];

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

export class Sheets {
  private readonly api: sheets_v4.Sheets;

  constructor(
    auth: OAuth2Client,
    readonly spreadsheetId: string,
    /**
     * The Sheets client: by default googleClients' for the sign-in. realPorts passes googleClients' for a test's target
     * (the Google stand-in), and unit tests a stand-in object.
     */
    api?: sheets_v4.Sheets,
    /** Tests pass a recorder, so a retry doesn't really wait. */
    private readonly wait: (ms: number) => Promise<void> = sleep,
  ) {
    this.api = api ?? googleClients(auth).sheets;
  }

  /**
   * One API call. Sheets allows 60 reads and 60 writes a minute per person, and refuses a call over that
   * with a 429 before doing anything, so the same call is sent again after each of RETRY_WAITS_MS. Any
   * other error is thrown at once: after a 5xx a write may have landed. Each read is counted (sheets-reads.ts), so that a
   * line of filings can leave room for what the admin clicks.
   */
  private async call<T>(kind: "read" | "write", fn: () => Promise<T>): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      try {
        if (kind === "read") sheetsReads.count();
        return await fn();
      } catch (err) {
        if (!isRateLimited(err)) throw err;
        const waitMs = RETRY_WAITS_MS[attempt];
        if (waitMs === undefined) {
          const totalSeconds = RETRY_WAITS_MS.reduce((sum, ms) => sum + ms, 0) / 1000;
          throw new Error(
            `Google Sheets refused the request for its per-minute limit ${attempt + 1} times over ${totalSeconds} s. Wait a minute and run again. (${describeApiError(err)})`,
            { cause: err },
          );
        }
        await this.wait(waitMs);
      }
    }
  }

  async listTabs(): Promise<TabInfo[]> {
    return toTabInfos(await this.getSpreadsheet(TAB_FIELDS));
  }

  /** The spreadsheet's name, as Google Drive shows it, and its tabs, in the one request listTabs makes. */
  async overview(): Promise<{ name: string; tabs: TabInfo[] }> {
    const data = await this.getSpreadsheet(`properties.title,${TAB_FIELDS}`);
    return { name: data.properties?.title ?? "", tabs: toTabInfos(data) };
  }

  /**
   * What is written in the spreadsheet, tab by tab, in one request: in every tab, or only in `part`, an A1 range of one
   * tab. With `part`, none when Google refuses the range (400), as it does for a tab that isn't there: the caller then
   * reads every tab to see why.
   */
  async contents(part?: { title: string; a1Range: string }): Promise<TabContents[]> {
    const ranges = part === undefined ? {} : { ranges: [`${quoteTabTitle(part.title)}!${part.a1Range}`] };
    try {
      const data = await this.getSpreadsheet(CONTENT_FIELDS, { ...ranges, includeGridData: true });
      return (data.sheets ?? []).map(toTabContents);
    } catch (err) {
      const { status, code } = err as { status?: unknown; code?: unknown };
      if (part !== undefined && Number(status ?? code) === 400) return [];
      throw err;
    }
  }

  private async getSpreadsheet(
    fields: string,
    grid: { ranges?: string[]; includeGridData?: boolean } = {},
  ): Promise<sheets_v4.Schema$Spreadsheet> {
    const { data } = await this.call("read", () =>
      this.api.spreadsheets.get({ spreadsheetId: this.spreadsheetId, ...grid, fields }),
    );
    return data;
  }

  /** The list validation (dropdown) of one whole column of a tab; empty when the column has none. */
  async readValidation(title: string, column: number): Promise<ColumnValidation> {
    const letters = columnLetters(column);
    const res = await this.call("read", () =>
      this.api.spreadsheets.get({
        spreadsheetId: this.spreadsheetId,
        ranges: [`${quoteTabTitle(title)}!${letters}:${letters}`],
        includeGridData: true,
        fields: "sheets.data(startRow,rowData.values.dataValidation(condition(type,values(userEnteredValue))))",
      }),
    );
    return toColumnValidation(res.data.sheets?.[0]?.data?.[0]);
  }

  async getTab(title: string): Promise<TabInfo> {
    const tab = (await this.listTabs()).find((t) => t.title === title);
    if (!tab) throw new Error(`No tab named "${title}"`);
    return tab;
  }

  /** Reads a whole tab (or an A1 range within it) with link and chip metadata. Rows are padded to equal width. */
  async readCells(title: string, a1Range?: string): Promise<CellInfo[][]> {
    const range = a1Range ? `${quoteTabTitle(title)}!${a1Range}` : quoteTabTitle(title);
    const res = await this.call("read", () =>
      this.api.spreadsheets.get({
        spreadsheetId: this.spreadsheetId,
        ranges: [range],
        includeGridData: true,
        fields: `sheets.data(${CELL_FIELDS})`,
      }),
    );
    // Indexes in the result are relative to the range start, so callers needing tab
    // coordinates should read whole tabs.
    return toCells(res.data.sheets?.[0]);
  }

  /**
   * Reads whole tabs in one request: for each title, in the order given, the cells readCells gives for it. A title with
   * no tab fails the whole read, as it fails readCells. The answer isn't split, so ask for a year's tabs, not for dozens
   * of long ones.
   */
  async readTabs(titles: readonly string[]): Promise<TabCells[]> {
    // With no range, Google would answer for the whole spreadsheet.
    if (titles.length === 0) return [];
    const res = await this.call("read", () =>
      this.api.spreadsheets.get({
        spreadsheetId: this.spreadsheetId,
        ranges: [...new Set(titles)].map(quoteTabTitle),
        includeGridData: true,
        fields: `sheets(properties.title,data(${CELL_FIELDS}))`,
      }),
    );
    // Google documents no order for the sheets in an answer, so each is found by its title.
    const found = new Map((res.data.sheets ?? []).map((sheet) => [sheet.properties?.title, sheet]));
    return titles.map((title) => {
      const sheet = found.get(title);
      if (sheet === undefined) throw new NoTabInAnswer(title);
      return { title, cells: toCells(sheet) };
    });
  }

  /**
   * Applies the writes for one tab in order, in one batchUpdate per DRIVE_CHIPS_PER_BATCH chips. Each
   * batch is atomic, but with more than 10 chips a refused batch leaves the earlier batches written. A
   * rate-limited batch is sent again on its own, so an earlier batch is never sent twice.
   */
  async writeCells(sheetId: number, writes: readonly CellWrite[]): Promise<void> {
    if (writes.length === 0) return;
    for (const chunk of chunkByChips(writes, DRIVE_CHIPS_PER_BATCH)) {
      await this.call("write", () =>
        this.api.spreadsheets.batchUpdate({
          spreadsheetId: this.spreadsheetId,
          requestBody: { requests: chunk.map((w) => buildUpdateCellsRequest(sheetId, w)) },
        }),
      );
    }
  }

  /** Raw batchUpdate; the requests apply in order and atomically. */
  async batchUpdate(requests: sheets_v4.Schema$Request[]): Promise<void> {
    if (requests.length === 0) return;
    await this.call("write", () =>
      this.api.spreadsheets.batchUpdate({ spreadsheetId: this.spreadsheetId, requestBody: { requests } }),
    );
  }

  async addTab(title: string): Promise<TabInfo> {
    const res = await this.call("write", () =>
      this.api.spreadsheets.batchUpdate({
        spreadsheetId: this.spreadsheetId,
        requestBody: { requests: [{ addSheet: { properties: { title } } }] },
      }),
    );
    const p = res.data.replies?.[0]?.addSheet?.properties;
    return {
      sheetId: p?.sheetId ?? 0,
      title: p?.title ?? title,
      index: p?.index ?? 0,
      rowCount: p?.gridProperties?.rowCount ?? 0,
      columnCount: p?.gridProperties?.columnCount ?? 0,
    };
  }

  async deleteTab(sheetId: number): Promise<void> {
    await this.call("write", () =>
      this.api.spreadsheets.batchUpdate({
        spreadsheetId: this.spreadsheetId,
        requestBody: { requests: [{ deleteSheet: { sheetId } }] },
      }),
    );
  }
}
