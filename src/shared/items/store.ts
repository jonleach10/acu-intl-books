// The Needs attention tab, read and written: adds lines at its end and does one of five things to a line that is there,
// and nothing else. There is no way here to delete a line, to clear one, or to change what it was raised with. A test
// lists what calls this: another route or run step that does opens a door.
//
// Which writes are one Change, and which filled cells may change, is the caller's to say, around the call:
// `ports.under(key, why, (changeId) => store.act([line], { do: "close", … }), overwrite)`. The store only says which cells
// an action writes (`cellsOf`), and never makes an overwrite. A run has none, so a line where somebody filled in a closing
// cell by hand is refused (WriteRefused): the run leaves that item open and says so.
//
// - An action writes its whole set of cells, so no item is left half closed: a dismissal's reason that outlived its
//   Resolved would turn the next run's close into a dismissal, and the item would never come back.
// - It is one batch, which the write path takes whole or refuses whole.
// - A line is told by its Key and Added, never by a row number: the tab may have been sorted, or gained rows, since it
//   was read. Which of an item's lines decides its state is `newestByKey`'s, so the caller picks the line.
// - Key and Added are written again as they are, in the same batch. Undo finds the line by what the change logged of them
//   (row-names.ts), and when another line has taken the row since the store looked, the write path refuses the batch.

import type { sheets_v4 } from "googleapis/build/src/apis/sheets/v4";
import type { SpreadsheetTarget } from "../config";
import type { CalendarDate } from "../dates";
import { unlessNoTab } from "../google-errors";
import { PlainError } from "../plain-error";
import type { SheetsPorts } from "../ports";
import { localIso } from "../run-lock/record";
import { buildUpdateCellsRequest, type CellInfo, EMPTY_CELL, findHeader } from "../sheet-cells";
import type { SeenCell } from "../write-path/admin-overwrite";
import type { LoggedPorts } from "../write-path/run";
import { formatKey, type ItemKey } from "./key";
import { KINDS, type Kinds } from "./kinds";
import {
  addedAt,
  addedNow,
  cellTexts,
  ITEM_COLUMNS,
  type ItemColumn,
  type ItemLine,
  ITEMS_TAB,
  type LineFields,
  lineTexts,
  type LineToWrite,
  newestByKey,
  readLines,
  rowOf,
  stateOf,
  type StoredLine,
} from "./line";

/** Who closed an item and when. `at` is ISO 8601 with an offset, as `localIso` gives it. */
interface Closing {
  at: string;
  by: NonNullable<LineFields["resolvedBy"]>;
  /** The Change that did it, from `ports.under`. */
  change: string;
}

/** What can be done to a line. */
export type LineAction =
  | ({ do: "close"; how: string } & Closing)
  | ({ do: "dismiss"; because: string } & Closing)
  | { do: "reopen" }
  /** "" takes the label off. */
  | { do: "label"; label: string }
  /** Its wait counts from this day now. */
  | { do: "wait"; from: CalendarDate };

/**
 * Why a line can't be changed: it isn't there; two have its Key and Added; a cell to change says something else than the
 * caller read; it is closed, or open, already.
 */
export type LineRefusal = "gone" | "two alike" | "changed" | "closed" | "open";

export class ItemLineRefused extends Error {
  override name = "ItemLineRefused";
  constructor(
    readonly reason: LineRefusal,
    /** As the caller gave it, so it can leave this one out and send the rest. */
    readonly line: StoredLine,
  ) {
    super(`The item's line can't be changed: ${reason}`);
  }
}

/** Without the tab there is nothing to write to, and the store never makes it. */
export class NoItemsTab extends PlainError {
  override name = "NoItemsTab";
  constructor() {
    super(`The tool spreadsheet has no ${ITEMS_TAB} tab. Ask support to run tool-setup.`);
  }
}

type Grid = readonly (readonly CellInfo[])[];

/** The tab as one read found it. */
interface Tab {
  grid: Grid;
  lines: ItemLine[];
  header: { rowIndex: number; columns: Record<string, number> };
}

/** A cell an action writes, and what it shows now. */
interface Target {
  row: number;
  col: number;
  now: string;
  text: string;
}

/** The columns that together tell a line from every other (`ROW_NAMES`). */
const NAME: readonly ItemColumn[] = ["Key", "Added"];
/** What tells one closing from another, beside its time and its Change. */
const AS_ASKED: readonly ItemColumn[] = ["Resolved by", "How", "Dismissed because"];

/** The tab, for work that only reads: a run's preview, and the check before an admin's click. */
export class ItemReader {
  private tabId: number | null = null;

  constructor(
    private readonly sheets: Pick<SheetsPorts, "listTabs" | "readCells">,
    protected readonly kinds: Kinds = KINDS,
  ) {}

  /** Every line of the tab, in its order. */
  async read(): Promise<ItemLine[]> {
    return (await this.tab()).lines;
  }

  /**
   * The cells the action writes on the line, each with what it shows now: what the caller's overwrite names, so the
   * filled ones among them may change. None when the line says it all already. Throws an ItemLineRefused as `act` does.
   */
  async cellsOf(line: StoredLine, action: LineAction): Promise<SeenCell[]> {
    const targets = this.targets(await this.tab(), line, action);
    return targets.map(({ row, col, now }) => ({ tab: ITEMS_TAB, row, col, seen: now }));
  }

  /** The cells the action changes on the line where it is now, with the ones that name it; none when it changes none. */
  protected targets({ grid, lines, header }: Tab, line: StoredLine, action: LineAction): Target[] {
    const key = formatKey(line.key, this.kinds);
    const [found, ...more] = lines.filter(
      (l): l is StoredLine => l.known && formatKey(l.key, this.kinds) === key && l.added === line.added,
    );
    if (found === undefined) throw new ItemLineRefused("gone", line);
    if (more.length > 0) throw new ItemLineRefused("two alike", line);

    const row = found.row - 1;
    const at = (column: ItemColumn, text?: string): Target => {
      const col = header.columns[column]!;
      const now = (grid[row]?.[col] ?? EMPTY_CELL).text;
      return { row, col, now, text: text ?? now };
    };
    const [was, is] = [cellTexts(line), cellTexts(found)];
    const wanted = cellTexts(fieldsOf(action));
    // Closed or dismissed as asked already: sent again after an unclear failure, it has a new time and Change ID.
    const done = action.do === "close" || action.do === "dismiss";
    if (done && stateOf(found) !== "open" && AS_ASKED.every((column) => is[column] === wanted[column])) return [];

    const changes: Target[] = [];
    for (const [column, text] of Object.entries(wanted) as [ItemColumn, string][]) {
      const target = at(column, text);
      if (target.now === text) continue;
      // Words in a cell that reads as nothing, such as "after the holidays" in Wait from, are somebody's too.
      const unread = is[column] === "" && target.now.trim() !== "";
      if (was[column] !== is[column] || unread) throw new ItemLineRefused("changed", line);
      changes.push(target);
    }
    if (changes.length === 0) return [];
    const open = stateOf(found) === "open";
    if (open === (action.do === "reopen")) throw new ItemLineRefused(open ? "open" : "closed", line);
    return [...NAME.map((column) => at(column)), ...changes];
  }

  protected async tab(): Promise<Tab> {
    const grid = await unlessNoTab(this.sheets, [ITEMS_TAB], () => this.sheets.readCells(ITEMS_TAB));
    if (grid === null) throw new NoItemsTab();
    const header = findHeader(textsOf(grid), ITEM_COLUMNS);
    return { grid, lines: readLines(grid, this.kinds), header };
  }

  /** The tab's ID, looked up once: a missing tab is told as such, and not as Google's own error. */
  protected async sheetId(): Promise<number> {
    if (this.tabId === null) {
      const tab = (await this.sheets.listTabs()).find((t) => t.title === ITEMS_TAB);
      if (tab === undefined) throw new NoItemsTab();
      this.tabId = tab.sheetId;
    }
    return this.tabId;
  }
}

export class ItemStore extends ItemReader {
  private constructor(
    private readonly logged: SheetsPorts,
    kinds: Kinds,
  ) {
    super(logged, kinds);
  }

  /** On a run's or a click's own logged ports, so every write is logged first: ports that log nothing don't fit here. */
  static async open(
    ports: Pick<LoggedPorts, "openSheets" | "under" | "refused">,
    tool: SpreadsheetTarget,
    kinds: Kinds = KINDS,
  ): Promise<ItemStore> {
    return new ItemStore(await ports.openSheets(tool), kinds);
  }

  /**
   * A write needs the tab's ID. It is looked up beside the read, since neither needs the other's answer, and it counts
   * first: nothing is begun when that fails.
   */
  protected override async tab(): Promise<Tab> {
    const reading = super.tab();
    reading.catch(() => undefined);
    await this.sheetId();
    return reading;
  }

  /**
   * Adds an open line for each item, in one write, and gives them as added. An item whose newest line is open or dismissed
   * now gets none and is returned: another Mac may have added it since the caller read the tab, or the admin dismissed it.
   * A line's Added is moved on when its key has a line as late, by another Mac's clock or in the same millisecond.
   */
  async add(lines: readonly LineToWrite[]): Promise<{ added: LineToWrite[]; there: ItemKey[] }> {
    if (lines.length === 0) return { added: [], there: [] };
    const tab = await this.tab();
    const { added, there } = this.toAdd(tab, lines);
    if (added.length > 0) await this.logged.batchUpdate([await this.appended(tab, added)]);
    return { added, there };
  }

  /** Which of the lines to add the tab can take, and with which Added. The lines `closing` closes in the same write count as closed. */
  private toAdd(
    tab: Tab,
    lines: readonly LineToWrite[],
    closing: readonly StoredLine[] = [],
  ): { added: LineToWrite[]; there: ItemKey[] } {
    const closes = new Set(closing.map((line) => `${formatKey(line.key, this.kinds)} ${line.added}`));
    const keys = lines.map((line) => formatKey(line.key, this.kinds));
    if (new Set(keys).size < keys.length) throw new Error("Two lines to add have the same key");
    for (const line of lines) {
      if (addedAt(line.added) === -Infinity) throw new Error("A line to add needs the time it is added");
      const { resolved, resolvedBy, how, change, dismissedBecause } = line;
      if (resolvedBy !== null || [resolved, how, change, dismissedBecause].some((t) => t !== "")) {
        throw new Error("A line is added open: close it with act");
      }
    }

    const newest = newestByKey(tab.lines, this.kinds);
    const added: LineToWrite[] = [];
    const there: ItemKey[] = [];
    lines.forEach((line, i) => {
      const last = newest.get(keys[i]!);
      const isOver = last === undefined || stateOf(last) === "closed" || closes.has(`${keys[i]!} ${last.added}`);
      if (!isOver) there.push(line.key);
      else added.push(last === undefined ? line : { ...line, added: laterThan(last.added, line.added) });
    });
    return { added, there };
  }

  /** The request that adds the lines at the tab's end, as they are. */
  private async appended(tab: Tab, lines: readonly LineToWrite[]) {
    const header = textsOf(tab.grid)[tab.header.rowIndex]!;
    const rows = lines.map((line) => ({ values: rowOf(lineTexts(line, this.kinds), header).map(cellData) }));
    return { appendCells: { sheetId: await this.sheetId(), rows, fields: "userEnteredValue" } };
  }

  /** The requests that do the action to every line given. */
  private async updates(tab: Tab, lines: readonly StoredLine[], action: LineAction) {
    const targets = lines.flatMap((line) => this.targets(tab, line, action));
    const sheetId = await this.sheetId();
    return targets.map(({ row, col, text }) =>
      buildUpdateCellsRequest(sheetId, { row, col, value: text === "" ? { kind: "clear" } : { kind: "text", text } }),
    );
  }

  /**
   * Closes every line given, as `act` does, and adds a line for each item in `over` that is closed as it is added: a live
   * item has no line until something is kept of it. All in one write. An item whose newest line is open or dismissed now
   * gets none, as in `add`. `changeOf` gives the Change each line names, which reopening its item undoes. `how` is one for
   * all, or each line's own.
   */
  async close(
    lines: readonly StoredLine[],
    over: readonly LineToWrite[],
    { how, ...closing }: Pick<Closing, "at" | "by"> & { how: string | ((key: ItemKey) => string) },
    changeOf: (key: ItemKey) => string,
  ): Promise<void> {
    if (lines.length === 0 && over.length === 0) return;
    const tab = await this.tab();
    const howOf = typeof how === "string" ? () => how : how;
    const as = ({ key }: { key: ItemKey }) =>
      ({ do: "close", ...closing, how: howOf(key), change: changeOf(key) }) as const;
    const requests: sheets_v4.Schema$Request[] = [];
    for (const line of lines) requests.push(...(await this.updates(tab, [line], as(line))));
    const added = this.toAdd(tab, over).added.map((line) => ({ ...line, ...fieldsOf(as(line)) }));
    if (added.length > 0) requests.push(await this.appended(tab, added));
    if (requests.length > 0) await this.logged.batchUpdate(requests);
  }

  /**
   * Closes every line given, as `act` does, and adds an open line for each item in `raise`, as `add` does, all in one
   * write: a receipt whose item turns into another is never left with none. An item may be closed and raised again.
   */
  async replace(
    lines: readonly StoredLine[],
    raise: readonly LineToWrite[],
    closing: Closing & { how: string },
  ): Promise<void> {
    const tab = await this.tab();
    const requests: sheets_v4.Schema$Request[] = await this.updates(tab, lines, { do: "close", ...closing });
    const { added } = this.toAdd(tab, raise, lines);
    if (added.length > 0) requests.push(await this.appended(tab, added));
    if (requests.length > 0) await this.logged.batchUpdate(requests);
  }

  /**
   * Does the action to every line given, as the caller read them, in one write. A line that says it all already isn't
   * written, so an action sent again after an unclear failure does nothing. When one line can't be changed none is:
   * throws an ItemLineRefused, or the write path's WriteRefused for a filled cell the caller's overwrite doesn't name,
   * with nothing logged or written.
   */
  async act(lines: readonly StoredLine[], action: LineAction): Promise<void> {
    if (lines.length === 0) return;
    const requests = await this.updates(await this.tab(), lines, action);
    if (requests.length > 0) await this.logged.batchUpdate(requests);
  }
}

const OPEN = { resolved: "", resolvedBy: null, how: "", change: "", dismissedBecause: "" } as const;

/** Every field an action sets, blank ones too. Throws on one that would leave the line in no state, or in another. */
function fieldsOf(action: LineAction): Partial<LineFields> {
  switch (action.do) {
    case "close":
      return { ...OPEN, ...closing(action), how: action.how };
    case "dismiss":
      if (action.because.trim() === "") throw new Error("A dismissal needs its reason");
      return { ...OPEN, ...closing(action), dismissedBecause: action.because };
    case "reopen":
      return OPEN;
    case "label":
      return { label: action.label };
    case "wait":
      return { waitFrom: action.from };
  }
}

function closing({ at, by, change }: Closing): Pick<LineFields, "resolved" | "resolvedBy" | "change"> {
  if (addedAt(at) === -Infinity) throw new Error("Closing an item needs the time it is closed");
  return { resolved: at, resolvedBy: by, change };
}

/**
 * This Added, or the second after the last one when that is as late, in this one's own offset and with its own
 * milliseconds: two Macs that both have to move theirs on still give two.
 */
function laterThan(last: string, added: string): string {
  if (addedAt(added) > addedAt(last)) return added;
  const [, sign, hours, minutes] = /([+-])(\d{2}):(\d{2})$/.exec(added) ?? ["", "+", "0", "0"];
  const offset = (sign === "-" ? -1 : 1) * (Number(hours) * 60 + Number(minutes));
  const ms = addedAt(added) % 1000;
  const next = new Date((Math.floor(addedAt(last) / 1000) + 1) * 1000 + ms);
  return ms === 0 ? localIso(next, offset) : addedNow(next, offset);
}

function textsOf(grid: Grid): string[][] {
  return grid.map((row) => row.map((c) => c.text));
}

/** As text always, so no cell is read as a formula or a number; an empty one is left empty. */
function cellData(text: string) {
  return text === "" ? {} : { userEnteredValue: { stringValue: text } };
}
