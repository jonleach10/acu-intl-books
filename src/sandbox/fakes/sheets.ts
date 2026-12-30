// The one in-memory fake sheet. Tabs are CellInfo grids. It serves every tool's sheet port: overview, listTabs,
// contents, readCells (a whole tab or an A1 range, rows padded to equal width, as the API returns them), readTabs,
// readValidation, writeCells and batchUpdate.
//
// batchUpdate applies, all or nothing, every request a tool sends today: addSheet, deleteSheet,
// duplicateSheet, updateSheetProperties (title, hidden), insertDimension, deleteDimension, copyPaste,
// cutPaste, appendCells and updateCells (from a start cell or over a range), and setDataValidation for a
// dropdown on one column, as demo:setup sends it. It refuses any other request by name.
//
// writeCells sends the wrapper's own updateCells requests (buildUpdateCellsRequest), so a write shows the
// same either way. Each cell keeps a number format apart from its value, and a write changes only the
// fields it names, as the API does: a number written into a DATE cell shows as a date and into a CURRENCY
// cell as money (formatMoney's "€1,234.56"). Patterns aren't read. A cell made in a test with a number and
// no stored format counts as formatted the way its text shows: "€5.00" as CURRENCY, "08.07.2026" as DATE.
// Synthetic data only.

import type { sheets_v4 } from "googleapis/build/src/apis/sheets/v4";
import { formatDate, fromSheetsSerial, tryParseDate } from "../../shared/dates";
import type { ColumnValidation, TabContents, TabInfo } from "../../shared/google/sheets";
import type { SheetsPorts } from "../../shared/ports";
import { formatMoney, tryParseMoney } from "../../shared/money";
import {
  EMPTY_CELL,
  buildUpdateCellsRequest,
  isCellEmpty,
  type CellInfo,
  type CellWrite,
  type TabCells,
} from "../../shared/sheet-cells";

/** The six columns a tab made from row specs starts with: Date, Vendor, Amount, Category, Details, Receipt. */
export const HEADER = ["Date", "Vendor", "Amount", "Category", "Details", "Receipt"];

/** The seven columns of a month tab made with `addMonth`: HEADER plus Reference. */
export const MONTH_HEADERS = ["Date", "Vendor", "Amount", "Category", "Details", "Receipt", "Reference"];

/** A cell showing `text`. The second argument is either the entered number or any other CellInfo fields. */
export function cell(text: string, extra: Partial<CellInfo> | number | null = {}): CellInfo {
  if (extra === null || typeof extra === "number") return { ...EMPTY_CELL, text, numberValue: extra };
  return { ...EMPTY_CELL, text, ...extra };
}

export const headerRow = (headers = MONTH_HEADERS): CellInfo[] => headers.map((h) => cell(h));

/** One row of a tab made from row specs, in HEADER's columns. */
export interface RowSpec {
  date?: string;
  amount?: string;
  category?: string;
  receipt?: CellInfo;
  vendor?: string;
  details?: string;
}

export function sheetRow(o: RowSpec = {}): CellInfo[] {
  return [
    cell(o.date ?? "08.07.2026"),
    cell(o.vendor ?? "Amazon"),
    cell(o.amount ?? "€83.16"),
    cell(o.category ?? ""),
    cell(o.details ?? ""),
    o.receipt ?? EMPTY_CELL,
  ];
}

/** The Category dropdown a tab gets unless it says otherwise. */
export const RANGE_ALL: ColumnValidation = {
  options: ["Groceries", "PAYMENT", "refund", "Utilities", "Bank Fees", "House Items"],
  ranges: [{ startRow: 1, endRow: 1000 }],
};

type NumberFormat = sheets_v4.Schema$NumberFormat;

/** A cell's number format: absent when never set, null when a write removed it. */
type StoredFormat = NumberFormat | null | undefined;

export interface FakeTab {
  sheetId: number;
  title: string;
  hidden: boolean;
  grid: CellInfo[][];
  /** Each cell's number format, by row and column, beside the grid. */
  formats: StoredFormat[][];
  validation: ColumnValidation;
  /** The Tag column's own dropdown, set by hand on a real sheet; none when absent. */
  tagOptions?: string[];
  /** It holds a note, a chart or a formula with an empty answer: the fake keeps none, so a test says so here. */
  unseen?: boolean;
  /** How many rows it has, for a test of a full one: a cell write below them is refused, as Google does. No limit when absent. */
  rowCount?: number;
}

export type { SheetsPorts };

export class FakeSheets implements SheetsPorts {
  tabs: FakeTab[] = [];
  /** Every batchUpdate, in order. */
  batches: sheets_v4.Schema$Request[][] = [];
  /** Every writeCells call, in order, by tab title. */
  writes: { title: string; writes: CellWrite[] }[] = [];
  /** How often each tab was read. */
  reads = new Map<string, number>();
  throwOnBatch: Error | null = null;
  /** writeCells to this tab throws. */
  throwOnTab: string | null = null;
  /** Each chip writeCells is sent is dropped, as Sheets can: the cell shows "@" and points at no file. */
  dropsChips = false;
  /** Runs on each read, before the copy is taken; lets a test change the sheet between reads. */
  onRead: ((title: string, count: number, grid: CellInfo[][]) => void) | null = null;
  /** Runs after a batch is committed; lets a test corrupt a cell. */
  afterWrite: ((sheets: FakeSheets) => void) | null = null;
  /** Runs after each committed writeCells or batchUpdate; FakeSpreadsheets keeps its shared journal with it. */
  onCommit: ((requests: readonly sheets_v4.Schema$Request[]) => void) | null = null;
  /** The spreadsheet's name, for a sheet no fake Drive holds. */
  name = "";
  /** The name of its file in the fake Drive, undefined when it has none; FakeSpreadsheets sets it. */
  driveName: (() => string | undefined) | null = null;
  /**
   * A Drive file's name now, undefined when no fake Drive holds it; FakeSpreadsheets sets it. A chip written shows it from
   * then on, whatever the file is called later, as in Sheets. Without a name it shows its "@".
   */
  fileName: ((id: string) => string | undefined) | null = null;
  private nextId = 1;

  /** Tabs from row specs, each under a HEADER row, in the order given. */
  constructor(tabs: Record<string, RowSpec[]> = {}) {
    for (const [title, rows] of Object.entries(tabs)) this.addTab(title, [headerRow(HEADER), ...rows.map(sheetRow)]);
  }

  /** Each tab's live grid by title. */
  get grids(): ReadonlyMap<string, CellInfo[][]> {
    return new Map(this.tabs.map((t) => [t.title, t.grid]));
  }

  /**
   * Sheets.addTab for the tools, which pass only a title, and the setup for tests, which pass a grid too.
   * The tab is there as soon as the call returns, so setup code need not await it.
   */
  async addTab(
    title: string,
    grid: CellInfo[][] = [],
    opts: { hidden?: boolean; validation?: ColumnValidation } = {},
  ): Promise<TabInfo> {
    this.requireFreshTitle(title);
    this.tabs.push({
      sheetId: this.nextId++,
      title,
      hidden: opts.hidden ?? false,
      grid,
      formats: [],
      validation: opts.validation ?? RANGE_ALL,
    });
    return (await this.listTabs()).find((t) => t.title === title)!;
  }

  /** A month tab with the seven headers and the given rows. */
  addMonth(title: string, rows: CellInfo[][] = [], validation?: ColumnValidation): Promise<TabInfo> {
    return this.addTab(title, [headerRow(), ...rows], { validation });
  }

  tab(title: string): FakeTab {
    const tab = this.tabs.find((t) => t.title === title);
    // Google answers a read of a tab that isn't there with a 400.
    if (!tab) throw Object.assign(new Error(`No tab ${title}`), { status: 400 });
    return tab;
  }

  titles(): string[] {
    return this.tabs.map((t) => t.title);
  }

  cellAt(title: string, row: number, col: number): CellInfo {
    return this.tab(title).grid[row]![col]!;
  }

  /** Sheets.overview: the name its Drive file has, or `name` for a sheet no fake Drive holds, and its tabs. */
  async overview(): Promise<{ name: string; tabs: TabInfo[] }> {
    return { name: this.driveName?.() ?? this.name, tabs: await this.listTabs() };
  }

  async listTabs(): Promise<TabInfo[]> {
    return this.tabs.map((t, index) => ({
      sheetId: t.sheetId,
      title: t.title,
      index,
      rowCount: t.rowCount ?? Math.max(1000, t.grid.length),
      columnCount: 10,
      hidden: t.hidden,
    }));
  }

  /** Sheets.contents: every tab's cells as text, or one range's; none when there is no such tab. */
  async contents(part?: { title: string; a1Range: string }): Promise<TabContents[]> {
    const range = part === undefined ? undefined : parseA1(part.a1Range);
    return (await this.listTabs()).flatMap((tab) => {
      if (part !== undefined && tab.title !== part.title) return [];
      const { grid, unseen = false } = this.tab(tab.title);
      const cells = grid.slice(range?.startRow, range?.endRow).map((r) => r.slice(range?.startCol, range?.endCol));
      const linked = cells.some((r) => r.some((c) => c.text.trim() === "" && !isCellEmpty(c)));
      return [{ tab, rows: cells.map((r) => r.map((c) => c.text)), unseen: unseen || linked }];
    });
  }

  /** The whole tab, or only the A1 range with indexes relative to its start, as Sheets.readCells reads. */
  async readCells(title: string, a1Range?: string): Promise<CellInfo[][]> {
    const tab = this.tab(title);
    const count = (this.reads.get(title) ?? 0) + 1;
    this.reads.set(title, count);
    this.onRead?.(title, count, tab.grid);
    workOutBalances(tab.grid);
    const width = Math.max(0, ...tab.grid.map((r) => r.length));
    const range = a1Range === undefined ? undefined : parseA1(a1Range);
    return tab.grid.slice(range?.startRow, range?.endRow).map((r) => {
      const padded = r.map((c) => ({ ...c, links: [...c.links], chipUris: [...c.chipUris] }));
      while (padded.length < width) padded.push(EMPTY_CELL);
      return range === undefined ? padded : padded.slice(range.startCol, range.endCol);
    });
  }

  /** Each tab as readCells gives it, all as the sheet is at one moment. A missing tab fails before any is read. */
  async readTabs(titles: readonly string[]): Promise<TabCells[]> {
    for (const title of titles) this.tab(title);
    return Promise.all(titles.map(async (title) => ({ title, cells: await this.readCells(title) })));
  }

  /** The Category column's dropdown, or the Tag column's own when that is the one asked for. */
  async readValidation(title: string, column?: number): Promise<ColumnValidation> {
    const { grid, validation, tagOptions = [] } = this.tab(title);
    const isTag = column !== undefined && grid.slice(0, 10).some((r) => r[column]?.text.trim().toLowerCase() === "tag");
    if (!isTag) return structuredClone(validation);
    return { options: [...tagOptions], ranges: tagOptions.length === 0 ? [] : [{ startRow: 1, endRow: 1000 }] };
  }

  async writeCells(sheetId: number, writes: readonly CellWrite[]): Promise<void> {
    const tab = this.byId(sheetId);
    if (tab.title === this.throwOnTab) throw new Error("Sheets is down");
    this.writes.push({ title: tab.title, writes: [...writes] });
    const requests = writes.map((w) => buildUpdateCellsRequest(sheetId, w));
    const lands = (w: CellWrite): CellWrite =>
      this.dropsChips && w.value.kind === "fileChip" ? { ...w, value: { kind: "text", text: "@" } } : w;
    this.commit(writes.map((w) => buildUpdateCellsRequest(sheetId, lands(w))));
    this.onCommit?.(requests);
  }

  async batchUpdate(requests: sheets_v4.Schema$Request[]): Promise<void> {
    if (this.throwOnBatch) throw this.throwOnBatch;
    this.batches.push(requests);
    this.commit(requests);
    this.onCommit?.(requests);
    this.afterWrite?.(this);
  }

  /** Applies the requests in order, all or nothing. */
  private commit(requests: readonly sheets_v4.Schema$Request[]): void {
    // A write puts a new cell in place of the old one and never edits one, so copying the rows is enough to go back.
    const before = this.tabs.map((t) => ({
      ...t,
      grid: t.grid.map((r) => [...r]),
      formats: t.formats.map((r) => [...r]),
    }));
    try {
      for (const request of requests) this.apply(request);
      for (const { grid } of this.tabs) workOutBalances(grid);
    } catch (err) {
      this.tabs = before;
      throw err;
    }
  }

  private byId(sheetId: number | null | undefined): FakeTab {
    const tab = this.tabs.find((t) => t.sheetId === sheetId);
    if (!tab) throw new Error(`No sheet ${sheetId}`);
    return tab;
  }

  private apply(request: sheets_v4.Schema$Request): void {
    if (request.addSheet) {
      const p = request.addSheet.properties!;
      this.requireFreshTitle(p.title!);
      this.tabs.push({
        sheetId: p.sheetId!,
        title: p.title!,
        hidden: p.hidden ?? false,
        grid: [],
        formats: [],
        validation: { options: [], ranges: [] },
      });
    } else if (request.deleteSheet) {
      const tab = this.byId(request.deleteSheet.sheetId);
      this.tabs = this.tabs.filter((t) => t !== tab);
    } else if (request.duplicateSheet) {
      const d = request.duplicateSheet;
      this.requireFreshTitle(d.newSheetName!);
      const source = this.byId(d.sourceSheetId);
      const copy: FakeTab = { ...structuredClone(source), sheetId: d.newSheetId!, title: d.newSheetName! };
      this.tabs.splice(d.insertSheetIndex ?? this.tabs.length, 0, copy);
    } else if (request.updateSheetProperties) {
      this.updateSheetProperties(request.updateSheetProperties);
    } else if (request.insertDimension) {
      const { range, inheritFromBefore } = request.insertDimension;
      insertDimension(this.byId(range!.sheetId), range!, inheritFromBefore ?? false);
    } else if (request.deleteDimension) {
      const { range } = request.deleteDimension;
      deleteDimension(this.byId(range!.sheetId), range!);
    } else if (request.copyPaste) {
      copyPaste(this.byId(request.copyPaste.source!.sheetId), request.copyPaste);
    } else if (request.cutPaste) {
      cutPaste(this.byId(request.cutPaste.source!.sheetId), request.cutPaste);
    } else if (request.appendCells) {
      const { sheetId, rows, fields } = request.appendCells;
      const tab = this.byId(sheetId);
      const start = lastRowWithData(tab.grid) + 1;
      (rows ?? []).forEach((row, i) => writeRow(tab, start + i, 0, this.withChipNames(row), fields));
    } else if (request.updateCells) {
      const { rows } = request.updateCells;
      this.updateCells({ ...request.updateCells, ...(rows ? { rows: rows.map((r) => this.withChipNames(r)) } : {}) });
    } else if (request.setDataValidation) {
      this.setDataValidation(request.setDataValidation);
    } else {
      throw new Error(`The fake sheet doesn't take ${Object.keys(request).join(",")}`);
    }
  }

  /** A row as written, with each chip's "@" replaced by the name its file has now. */
  private withChipNames(row: sheets_v4.Schema$RowData): sheets_v4.Schema$RowData {
    const named = (data: sheets_v4.Schema$CellData): sheets_v4.Schema$CellData => {
      const id = /\/d\/([^/]+)/.exec(data.chipRuns?.[0]?.chip?.richLinkProperties?.uri ?? "")?.[1];
      const name = id === undefined || data.userEnteredValue?.stringValue !== "@" ? undefined : this.fileName?.(id);
      return name === undefined ? data : { ...data, userEnteredValue: { stringValue: name } };
    };
    return { ...row, values: row.values?.map(named) };
  }

  private updateSheetProperties({ properties, fields }: sheets_v4.Schema$UpdateSheetPropertiesRequest): void {
    const tab = this.byId(properties!.sheetId);
    for (const field of (fields ?? "").split(",").map((f) => f.trim())) {
      if (field === "hidden") {
        tab.hidden = properties!.hidden ?? false;
      } else if (field === "title") {
        if (properties!.title !== tab.title) this.requireFreshTitle(properties!.title!);
        tab.title = properties!.title!;
      } else {
        throw new Error(`The fake sheet doesn't update the sheet property "${field}"`);
      }
    }
  }

  /** From a start cell, or over a range: with rows, written from its top left; without, the fields cleared. */
  private updateCells({ start, range, rows, fields }: sheets_v4.Schema$UpdateCellsRequest): void {
    if (start) {
      const { rowCount = Infinity } = this.byId(start.sheetId);
      const below = (start.rowIndex ?? 0) + (rows ?? []).length;
      if (below > rowCount) {
        const message = `Attempting to write row: ${below - 1}, beyond the last requested row of: ${rowCount - 1}`;
        throw Object.assign(new Error(message), { status: 400 });
      }
      (rows ?? []).forEach((row, i) =>
        writeRow(this.byId(start.sheetId), (start.rowIndex ?? 0) + i, start.columnIndex ?? 0, row, fields),
      );
      return;
    }
    if (!range) throw new Error("updateCells needs a start or a range");
    const tab = this.byId(range.sheetId);
    const r0 = range.startRowIndex ?? 0;
    const c0 = range.startColumnIndex ?? 0;
    if (rows) {
      rows.forEach((row, i) => writeRow(tab, r0 + i, c0, row, fields));
      return;
    }
    const height = Math.max(tab.grid.length, tab.formats.length);
    for (let r = r0; r < Math.min(range.endRowIndex ?? height, height); r++) {
      const width = Math.max(tab.grid[r]?.length ?? 0, tab.formats[r]?.length ?? 0);
      for (let c = c0; c < Math.min(range.endColumnIndex ?? width, width); c++) updateCell(tab, r, c, {}, fields);
    }
  }

  /**
   * A dropdown (a list rule) over rows of one column. The fake holds one column's dropdown per tab, the Category's: a
   * rule with the same options adds its rows, and one with other options takes its place.
   */
  private setDataValidation({ range, rule }: sheets_v4.Schema$SetDataValidationRequest): void {
    const condition = rule?.condition;
    if (condition?.type !== "ONE_OF_LIST") {
      throw new Error(`The fake sheet doesn't take setDataValidation with a ${condition?.type ?? "missing"} condition`);
    }
    const tab = this.byId(range?.sheetId);
    const { startColumnIndex, endColumnIndex, startRowIndex, endRowIndex } = range!;
    if (startColumnIndex == null || endColumnIndex == null || endColumnIndex - startColumnIndex !== 1) {
      throw new Error("The fake sheet sets a dropdown on one column only");
    }
    if (endRowIndex == null) throw new Error("The fake sheet sets a dropdown only over rows with an end row");
    const options = (condition.values ?? []).map((v) => v.userEnteredValue ?? "");
    const added = { startRow: startRowIndex ?? 0, endRow: endRowIndex };
    const held = tab.validation;
    const same = held.options.length === options.length && held.options.every((o, i) => o === options[i]);
    tab.validation = {
      options,
      ranges: same ? [...held.ranges, added].sort((a, b) => a.startRow - b.startRow) : [added],
    };
  }

  private requireFreshTitle(title: string): void {
    if (this.tabs.some((t) => t.title === title)) throw new Error(`A sheet named "${title}" already exists`);
  }
}

/** The last row with data, which Google appends after. A space is data, though the tools take such a cell for empty. */
function lastRowWithData(grid: CellInfo[][]): number {
  for (let r = grid.length - 1; r >= 0; r--) {
    if (grid[r]!.some((c) => c.text !== "" || !isCellEmpty(c))) return r;
  }
  return -1;
}

function writeRow(
  tab: FakeTab,
  rowIndex: number,
  col: number,
  row: sheets_v4.Schema$RowData,
  fields: string | null | undefined,
): void {
  while (tab.grid.length <= rowIndex) tab.grid.push([]);
  (row.values ?? []).forEach((data, i) => updateCell(tab, rowIndex, col + i, data, fields));
}

/** The cell fields the fake models. A write that names any other field is refused. */
const CONTENT_FIELDS = new Set(["userEnteredValue", "chipRuns", "textFormatRuns"]);
const FORMAT_FIELDS = new Set(["userEnteredFormat", "userEnteredFormat.numberFormat"]);
/** Notes aren't kept, so a write to them changes nothing. */
const IGNORED_FIELDS = new Set(["note"]);

/**
 * Applies one cell's data, changing only the named fields: the value (with its chips and link runs) when
 * the fields name it, the number format when they name that. The cell then shows its value in its format.
 */
function updateCell(
  tab: FakeTab,
  row: number,
  col: number,
  data: sheets_v4.Schema$CellData,
  fields: string | null | undefined,
): void {
  const names = (fields ?? "")
    .split(",")
    .map((f) => f.trim())
    .filter((f) => f !== "");
  if (names.length === 0) throw new Error("A cell write must name its fields");
  const all = names.includes("*");
  for (const name of names) {
    if (name !== "*" && !CONTENT_FIELDS.has(name) && !FORMAT_FIELDS.has(name) && !IGNORED_FIELDS.has(name)) {
      throw new Error(`The fake sheet doesn't model the cell field "${name}"`);
    }
  }
  let format = formatAt(tab, row, col);
  if (all || names.some((n) => FORMAT_FIELDS.has(n))) format = data.userEnteredFormat?.numberFormat ?? null;
  const isWritten = all || names.some((n) => CONTENT_FIELDS.has(n));
  const content = isWritten
    ? (balanceCell(data.userEnteredValue?.formulaValue, row, col) ?? contentOf(data))
    : (tab.grid[row]?.[col] ?? EMPTY_CELL);
  setCell(tab, row, col, content, format);
}

/** Sets one cell's value and format, growing the grid with empty rows and cells to reach it. */
function setCell(tab: FakeTab, row: number, col: number, content: CellInfo, format: StoredFormat): void {
  while (tab.grid.length <= row) tab.grid.push([]);
  const target = tab.grid[row]!;
  while (target.length <= col) target.push(EMPTY_CELL);
  target[col] = content.numberValue === null ? content : { ...content, text: showNumber(content.numberValue, format) };
  if (format === undefined && tab.formats[row]?.[col] === undefined) return;
  while (tab.formats.length <= row) tab.formats.push([]);
  const formats = tab.formats[row]!;
  while (formats.length <= col) formats.push(undefined);
  formats[col] = format;
}

/** The cell's number format: the stored one, or for a test's number cell with none, the one its text shows. */
function formatAt(tab: FakeTab, row: number, col: number): StoredFormat {
  const stored = tab.formats[row]?.[col];
  if (stored !== undefined) return stored;
  const shown = tab.grid[row]?.[col];
  if (!shown || shown.numberValue === null) return undefined;
  if (tryParseDate(shown.text)) return { type: "DATE" };
  if (shown.text.includes("€") && tryParseMoney(shown.text) !== null) return { type: "CURRENCY" };
  return undefined;
}

function showNumber(n: number, format: StoredFormat): string {
  if (format?.type === "DATE") return formatDate(fromSheetsSerial(n));
  if (format?.type === "CURRENCY") return formatMoney(Math.round(n * 100));
  return String(n);
}

/** What a cell holds after its value is entered, before its format is applied. */
function contentOf(data: sheets_v4.Schema$CellData): CellInfo {
  const value = data.userEnteredValue;
  const chipUris = (data.chipRuns ?? []).flatMap((run) =>
    run.chip?.richLinkProperties?.uri ? [run.chip.richLinkProperties.uri] : [],
  );
  if (value?.stringValue != null) return cell(value.stringValue, { chipUris });
  if (value?.numberValue != null) return cell(String(value.numberValue), value.numberValue);
  if (value?.formulaValue != null) {
    const link = hyperlinkFormula(value.formulaValue);
    if (!link) throw new Error(`The fake sheet can't work out the formula ${value.formulaValue}`);
    return cell(link.label, { links: [link.url] });
  }
  if (value && Object.keys(value).length > 0)
    throw new Error(`The fake sheet doesn't take the value ${JSON.stringify(value)}`);
  return EMPTY_CELL;
}

/**
 * The formulas of a cash book's running balance: how each takes its line's amount to the balance above. By the cell itself,
 * so a line keeps its own when rows move, where a real sheet changes the row numbers in it.
 */
const BALANCES = new WeakMap<CellInfo, "first" | "+" | "-">();
const [BALANCE_AMOUNT, BALANCE_COLUMN] = [2, 5];

/**
 * A cell with a running balance's formula, which shows nothing until it is worked out: `=C1` in F1, and in row n
 * `=F(n-1)-C(n)` or `=F(n-1)+C(n)`. Null for any other formula, and for one of these that names another row than its own.
 */
function balanceCell(formula: string | null | undefined, row: number, col: number): CellInfo | null {
  const m = /^=(?:F(\d+)([+-]))?C(\d+)$/.exec(formula ?? "");
  if (m === null || col !== BALANCE_COLUMN || Number(m[3]) !== row + 1) return null;
  if (m[1] === undefined ? row !== 0 : row === 0 || Number(m[1]) !== row) return null;
  const balance = cell("", { formula: true });
  BALANCES.set(balance, (m[2] as "+" | "-" | undefined) ?? "first");
  return balance;
}

/** Works the running balances out again, from the top, as Sheets does whenever a cell they rest on changes. */
function workOutBalances(grid: CellInfo[][]): void {
  /** An empty cell counts as zero, and a text that is no amount gives an error. */
  const centsAt = (row: number, col: number): number | null => {
    const { text, numberValue } = grid[row]?.[col] ?? EMPTY_CELL;
    return text === "" && numberValue === null ? 0 : tryParseMoney(numberValue ?? text);
  };
  grid.forEach((cells, row) => {
    const was = cells[BALANCE_COLUMN];
    const how = was && BALANCES.get(was);
    if (!how) return;
    const [above, amount] = [centsAt(row - 1, BALANCE_COLUMN), centsAt(row, BALANCE_AMOUNT)];
    const show = (cents: number | null): string => (cents === null ? "#VALUE!" : formatMoney(cents));
    // A formula that only names an empty cell shows nothing.
    const isBlank = how === "first" && (cells[BALANCE_AMOUNT]?.text ?? "") === "";
    const answer =
      how === "first" ? amount : above === null || amount === null ? null : above + (how === "+" ? 1 : -1) * amount;
    const text = isBlank ? "" : show(answer);
    if (text === was.text) return;
    const now = { ...was, text };
    BALANCES.set(now, how);
    cells[BALANCE_COLUMN] = now;
  });
}

/** =HYPERLINK("url", "label"), with "" for a quote inside either; the label defaults to the url. */
function hyperlinkFormula(formula: string): { url: string; label: string } | null {
  const m = /^=\s*HYPERLINK\(\s*"((?:[^"]|"")*)"\s*(?:,\s*"((?:[^"]|"")*)"\s*)?\)$/i.exec(formula);
  if (!m) return null;
  const url = m[1]!.replaceAll('""', '"');
  return { url, label: m[2] === undefined ? url : m[2].replaceAll('""', '"') };
}

/** Inserts empty rows or columns; with inheritFromBefore, they take the number format before them. */
function insertDimension(tab: FakeTab, range: sheets_v4.Schema$DimensionRange, inheritFromBefore: boolean): void {
  const { start, count } = span(range);
  if (range.dimension === "ROWS") {
    if (tab.grid.length > start) tab.grid.splice(start, 0, ...Array.from({ length: count }, () => []));
    if (tab.formats.length > start) {
      const inherited = inheritFromBefore ? (tab.formats[start - 1] ?? []) : [];
      tab.formats.splice(start, 0, ...Array.from({ length: count }, () => [...inherited]));
    }
  } else if (range.dimension === "COLUMNS") {
    for (const row of tab.grid)
      if (row.length > start) row.splice(start, 0, ...Array.from({ length: count }, () => EMPTY_CELL));
    for (const row of tab.formats) {
      if (row.length < start) continue;
      row.splice(start, 0, ...Array.from({ length: count }, () => (inheritFromBefore ? row[start - 1] : undefined)));
    }
  } else {
    throw new Error(`insertDimension needs ROWS or COLUMNS, not ${range.dimension}`);
  }
}

function deleteDimension(tab: FakeTab, range: sheets_v4.Schema$DimensionRange): void {
  const { start, count } = span(range);
  if (range.dimension === "ROWS") {
    tab.grid.splice(start, count);
    tab.formats.splice(start, count);
  } else if (range.dimension === "COLUMNS") {
    for (const row of [...tab.grid, ...tab.formats]) row.splice(start, count);
  } else {
    throw new Error(`deleteDimension needs ROWS or COLUMNS, not ${range.dimension}`);
  }
}

function span(range: sheets_v4.Schema$DimensionRange): { start: number; count: number } {
  const start = range.startIndex ?? 0;
  const end = range.endIndex;
  if (end == null || end <= start) throw new Error(`A dimension range needs an end after its start (${start}–${end})`);
  return { start, count: end - start };
}

interface Snapshot {
  content: CellInfo;
  format: StoredFormat;
}

/** The cells of a bounded range, by row then column, each with its value and format. */
function snapshot(
  tab: FakeTab,
  range: sheets_v4.Schema$GridRange,
): { rows: number; cols: number; cells: Snapshot[][] } {
  const r0 = range.startRowIndex ?? 0;
  const c0 = range.startColumnIndex ?? 0;
  if (range.endRowIndex == null || range.endColumnIndex == null)
    throw new Error("The fake sheet copies only from a range with an end row and column");
  const rows = range.endRowIndex - r0;
  const cols = range.endColumnIndex - c0;
  const cells = Array.from({ length: rows }, (_, i) =>
    Array.from({ length: cols }, (_, j) => ({
      content: tab.grid[r0 + i]?.[c0 + j] ?? EMPTY_CELL,
      format: formatAt(tab, r0 + i, c0 + j),
    })),
  );
  return { rows, cols, cells };
}

/**
 * Pastes the source over the destination, repeated to fill it when the destination is larger. Takes
 * PASTE_NORMAL (value and format), PASTE_VALUES and PASTE_FORMAT.
 */
function copyPaste(tab: FakeTab, { source, destination, pasteType }: sheets_v4.Schema$CopyPasteRequest): void {
  const type = pasteType ?? "PASTE_NORMAL";
  if (!["PASTE_NORMAL", "PASTE_VALUES", "PASTE_FORMAT"].includes(type))
    throw new Error(`The fake sheet doesn't paste ${type}`);
  if (destination!.sheetId !== source!.sheetId) throw new Error("The fake sheet pastes only within one tab");
  const from = snapshot(tab, source!);
  const r0 = destination!.startRowIndex ?? 0;
  const c0 = destination!.startColumnIndex ?? 0;
  const rows = Math.max(from.rows, (destination!.endRowIndex ?? r0) - r0);
  const cols = Math.max(from.cols, (destination!.endColumnIndex ?? c0) - c0);
  for (let i = 0; i < rows; i++) {
    for (let j = 0; j < cols; j++) {
      const src = from.cells[i % from.rows]![j % from.cols]!;
      const r = r0 + i;
      const c = c0 + j;
      const content = type === "PASTE_FORMAT" ? (tab.grid[r]?.[c] ?? EMPTY_CELL) : src.content;
      const format = type === "PASTE_VALUES" ? formatAt(tab, r, c) : (src.format ?? null);
      setCell(tab, r, c, content, format);
    }
  }
}

/** Moves the source's values and formats to the destination cell, leaving the source empty. PASTE_NORMAL only. */
function cutPaste(tab: FakeTab, { source, destination, pasteType }: sheets_v4.Schema$CutPasteRequest): void {
  if ((pasteType ?? "PASTE_NORMAL") !== "PASTE_NORMAL")
    throw new Error(`The fake sheet doesn't cut and paste ${pasteType}`);
  if (destination!.sheetId !== source!.sheetId) throw new Error("The fake sheet pastes only within one tab");
  const from = snapshot(tab, source!);
  const r0 = source!.startRowIndex ?? 0;
  const c0 = source!.startColumnIndex ?? 0;
  for (let i = 0; i < from.rows; i++)
    for (let j = 0; j < from.cols; j++) setCell(tab, r0 + i, c0 + j, EMPTY_CELL, null);
  for (let i = 0; i < from.rows; i++) {
    for (let j = 0; j < from.cols; j++) {
      const { content, format } = from.cells[i]![j]!;
      setCell(tab, (destination!.rowIndex ?? 0) + i, (destination!.columnIndex ?? 0) + j, content, format ?? null);
    }
  }
}

/** An A1 range within a tab ("B2:C3", "A3:B", "B1", "A:A") as 0-based bounds, ends exclusive. */
function parseA1(a1: string): { startRow: number; endRow: number; startCol: number; endCol: number } {
  const [first = "", second = first] = a1.split(":");
  const start = parseA1Cell(first, a1);
  const end = parseA1Cell(second, a1);
  return {
    startRow: start.row ?? 0,
    endRow: end.row === undefined ? Infinity : end.row + 1,
    startCol: start.col ?? 0,
    endCol: end.col === undefined ? Infinity : end.col + 1,
  };
}

function parseA1Cell(ref: string, whole: string): { row?: number; col?: number } {
  const m = /^([A-Z]*)(\d*)$/i.exec(ref.trim());
  if (!m || (m[1] === "" && m[2] === "")) throw new Error(`Not an A1 range: ${whole}`);
  const letters = m[1]!.toUpperCase();
  const col = letters === "" ? undefined : [...letters].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1;
  return { col, row: m[2] === "" ? undefined : Number(m[2]) - 1 };
}
