// The one write path, run. `withLog(ports, context)` wraps one run's ports, real or fake: the sheets it
// opens log every change in the year's log before writing it, and refuse filled cells. Reads pass
// straight through, and a run's `Pick<>`s don't change.
//
// - A write call is one change, unless the run groups several under one Why with `change()`.
// - A run that holds the lock writes `run started` and `run finished`, even when it changes nothing. A
//   single action writes neither, so undo can tell the two apart.
// - Only an undo fills Undoes: `takeBack` and `takeBackEach` on every row they log, and `logUndone` and `logKept` on
//   theirs. A `log made` row never has it. Only the app's undo calls them, and a test says so.
// - A change goes in the log of the year it happened in; a missing log is made, one whose making stopped part-way is
//   finished, and its making is its first row.
// - A batch is the import's: addSheet, duplicateSheet, an updateSheetProperties only on a tab the same batch
//   added, updateCells and appendCells, walked over a working copy of each tab it touches and logged as one change.
//   Support's repair adds a cutPaste and a PASTE_FORMAT copyPaste, each of one cell only. A filled
//   cell refuses the whole batch, before anything is logged or written, unless the run's `under` names it in an
//   overwrite and it still shows the text named there. Any other request is refused the same way. A summarised
//   tab (the Import ledger) logs one "<n> lines" row per batch instead of a row per cell.
// - A cell the overwrite names as one that stays (`stays`) is compared before a write to its tab though it isn't written:
//   a row or a column that moved would else give the change to another. A changed one refuses a batch whole. In
//   `writeCells` it refuses its own row's cells, and every cell of the call when nothing is written to its row, as for
//   a header. Without such a cell, as in every tool's run, only the cells that are written are looked at.
// - columns.ts names each cell's column. A write call or batch to a Cash tab whose columns can't be trusted is refused
//   whole, before anything is logged or written. row-words.ts gives a Cash line its `Row is`.
// - The Drive and Gmail it opens log uploads, folders made, moves and label changes first (drive.ts, gmail.ts).
//   Every port method is a read or a write in its table, so a new one can't go around the log.
// - Sheets allows 60 read requests a minute per person, so a run keeps each spreadsheet's tab titles once
//   seen, until it adds or changes a tab there, and re-reads only the rows a write wrote. A later write costs two
//   reads: the tab before, the rows after.

import type { sheets_v4 } from "googleapis/build/src/apis/sheets/v4";
import { CASH_COLUMN_NAMES, hasCashLayout } from "../cash-book/layout";
import type { SpreadsheetTarget } from "../config";
import {
  buildLogRow,
  changeId,
  type Exact,
  exactOf,
  formatExact,
  type LogEntry,
  type LogKind,
  logName,
  type LogWhere,
} from "../log/format";
import { type FoundLog, type LogPort, LogStore } from "../log/store";
import { PlainError } from "../plain-error";
import type { Ports, SheetsPorts } from "../ports";
import { formatDate, fromSheetsSerial, tryParseDate } from "../dates";
import { formatMoney, tryParseMoney } from "../money";
import { localIso } from "../run-lock/record";
import {
  type CellInfo,
  type CellValue,
  type CellWrite,
  EMPTY_CELL,
  findHeader,
  isCellEmpty,
  sameCell,
} from "../sheet-cells";
import type { SeenCell } from "./admin-overwrite";
import type { Assigned, ChangeTarget, PathLog, PendingChange } from "./changes";
import { checkColumns, columnName } from "./columns";
import { loggedDrive } from "./drive";
import { loggedGmail } from "./gmail";
import {
  type CellChange,
  exactOfValue,
  isOnItsLine,
  type Overwrite,
  planWrite,
  type RefusalReason,
  showsSeen,
  WriteRefused,
} from "./plan";
import { cashRowIs } from "./row-words";

/** Who runs, and what the run is. */
export interface LogRunContext {
  /** The run lock's run ID; a single action's own, from `newRunId`. */
  run: string;
  /** "Name (email)", from `whoAmI`. */
  person: string;
  /** `app`, or `CLI <tool> <command>`. */
  via: string;
  version: string;
  /** The run's own reason, for a change that gives none: the tool's one line, or its tool and command. */
  why: string;
  /** A run that holds the run lock; false for an admin's single action. */
  holdsLock: boolean;
  /** The tool spreadsheet: the log is in its folder, and a write to it is logged as the tool spreadsheet's. */
  toolSpreadsheet: SpreadsheetTarget;
  /** This Mac's offset from UTC, in minutes, at an instant; local time's when absent. */
  offsetMinutes?: (at: Date) => number;
  /**
   * Tabs logged as one row per batch, "<n> lines", rather than a row per cell: the Import ledger.
   * Their writes stay on the path, logged first.
   */
  summarise?: readonly string[];
  /** The log as `findLog` found it on these same ports; without it, the first row logged looks for it. */
  log?: LogFound;
  /**
   * False: a year with no log in use gets none, and the write that would have made it throws `whyNoLog` with nothing
   * logged or written. For what holds no lock and may write beside a run, which could be making the same log.
   */
  makesLog?: false;
}

/** The year has no log yet, and this writer may not make one: the next run does. */
export class NoLogYetError extends PlainError {
  override name = "NoLogYetError";
}

/** Why the year has no log in use: none was made yet, or its file holds something else, which no run changes. */
export async function whyNoLog(store: Pick<LogStore, "wouldMake">, year: number): Promise<PlainError> {
  if (await store.wouldMake(year)) return new NoLogYetError(`There's no log for ${year} yet.`);
  return new PlainError(`The file named "${logName(year)}" in the Tool folder isn't a log.`);
}

/** Where the log is, looked up before there is anything to log. */
export interface LogFound {
  store: LogStore;
  year: number;
  /** That year's log; null when none is in use yet, and the first change then makes it or finishes it. */
  log: FoundLog | null;
}

/**
 * Finds the log of the year it is now, down to its tab, so that only one call to Google sits between the look at a cell
 * and the write to it. It only reads. A change logged after the year has turned goes to the new year's log all the same.
 */
export async function findLog(ports: LogPorts, tool: SpreadsheetTarget): Promise<LogFound> {
  const store = logStore(ports, tool);
  const now = ports.now();
  const year = Number(localIso(now, -now.getTimezoneOffset()).slice(0, 4));
  const log = await store.inUse(year);
  return { store, year, log };
}

type LogPorts = Pick<Ports, "openDrive" | "openSheets" | "now">;

/** The log beside this tool spreadsheet. The Drive is opened once, on first use: each opening is a call to Google. */
function logStore(ports: LogPorts, tool: SpreadsheetTarget): LogStore {
  let opened: ReturnType<LogPorts["openDrive"]> | null = null;
  const drive = () =>
    (opened ??= ports.openDrive().catch((err: unknown) => {
      opened = null;
      throw err;
    }));
  return new LogStore(
    {
      drive: {
        parentOf: async (id) => (await drive()).parentOf(id),
        findSpreadsheet: async (folder, name) => (await drive()).findSpreadsheet(folder, name),
        createSpreadsheet: async (folder, name) => (await drive()).createSpreadsheet(folder, name),
      },
      openSpreadsheet: (id) => ports.openSheets({ id, isProduction: tool.isProduction, label: `the log ${id}` }),
    },
    tool.id,
  );
}

/** A cell the path refused, for the run's report and, in the app, the screen. */
export interface Refused {
  where: LogWhere;
  tab: string;
  /** 1-based, as the sheet shows it. */
  row: number;
  column: string;
  reason: RefusalReason;
}

/** A Change to take back, and the rows (0-based) of its cells. */
export interface TakenBack {
  undoes: string;
  why: string;
  cells: readonly { tab: string; row: number }[];
}

export interface LoggedPorts extends Ports {
  /** Every write `body` makes is one change, with this Why. */
  change<T>(why: string, body: () => Promise<T>): Promise<T>;
  /**
   * Any later write to these cells or move of these files joins `key`'s Change, with this Why: a filing's
   * chip, Details and move are one Change even when one call writes several filings' cells.
   */
  assign(key: string, why: string, what: Assigned): void;
  /**
   * Every write `body` makes joins `key`'s Change: a combined file's upload, whose ID doesn't exist yet. With an
   * overwrite, those writes may change the filled cells it names while each still shows the text named there, and a
   * cell it names with text that is empty now is refused, though an empty cell it doesn't name isn't. `body` gets the
   * Change's ID, for a record that names the Change that made it. Asking for it numbers the Change, so one that then
   * writes nothing leaves its number unused.
   */
  under<T>(key: string, why: string, body: (changeId: () => string) => Promise<T>, overwrite?: Overwrite): Promise<T>;
  /**
   * The writes `body` makes are held against what the overwrite names, as in `under`, and each still joins the Change its
   * cell was assigned: one `writeCells` for many bank lines, a Change each. A refused cell refuses all of its Change's
   * cells in that call, so a line that moved, or one of whose cells was filled, is left alone whole.
   */
  seeing<T>(overwrite: Overwrite, body: () => Promise<T>): Promise<T>;
  /**
   * Undo's own `under`: every write `body` makes is one Change that takes back the Change `undoes`, and every row it logs
   * names that one in Undoes. A second call for the same one joins its Change. A cell is accepted or refused as in
   * `under`, but a refused one refuses its whole call: `writeCells` throws a WriteRefused then, with nothing logged or
   * written, so a change is never put back on part of a tab.
   */
  takeBack<T>(undoes: string, why: string, body: () => Promise<T>, overwrite?: Overwrite): Promise<T>;
  /**
   * `takeBack` for many Changes that one `writeCells` takes back: each row's cells go to the Change named for it, and every
   * log row names the one it takes back. A refused cell refuses its own Change whole, with nothing of it logged or written,
   * and leaves the others. `refused()` has the refused cells, also when the write then fails. No two may name one row.
   */
  takeBackEach(back: readonly TakenBack[], body: () => Promise<void>, overwrite: Overwrite): Promise<void>;
  /**
   * Says of each Change taken back that all of it is back, once it was read back: an `undo` row in the Change that took it
   * back, in one append. What an undo logs before each write says only that it was tried, so a Change without this row is
   * one whose undo broke off. One that `takeBack` logged nothing for gets no row.
   */
  logUndone(undoes: readonly string[]): Promise<void>;
  /** Logs one `undo` row for each, a Change of its own: undo kept the Change `undoes`, and why. It writes nothing else. */
  logKept(kept: readonly { undoes: string; why: string }[]): Promise<void>;
  /**
   * Logs that a summarised tab of the tool spreadsheet got no lines, and why: one `0 lines` row, a Change of its own. It
   * writes nothing else. Only finishing a stopped import does, for rows that were logged and never landed.
   */
  logNoLines(tab: string, why: string): Promise<void>;
  /** `run started`, for a run that holds the lock. */
  start(): Promise<void>;
  /** `run finished`, with the run's counts in plain words, for a run that holds the lock. */
  finish(summary: string): Promise<void>;
  /** The cells refused so far. */
  refused(): Refused[];
  /** The rows this run has logged, its `Log rows` count. A log's own `log made` row isn't counted. */
  rowsLogged(): number;
  /** The yearly logs this run made or finished making, its `Logs made` count: the `log made` rows it wrote. */
  logsMade(): number;
}

export const LANDED_DIFFERENTLY = "What landed differs from what was written";
/** The Why of an `undo` row that says a change was put back whole (`logUndone`). Any other `undo` row says it was kept. */
export const UNDONE_WHOLE = "All of it is back as it was";

/** The key of the Change that takes another back. */
const takesBack = (undoes: string): string => `\u0000takes back ${changeNamed(undoes)}`;

export { WriteRefused };

/**
 * The batch requests the path takes: the import's whole batch, and support's repair's one-cell cut and
 * format paste. Any other is refused before anything.
 */
const BATCH_REQUESTS = new Set([
  "addSheet",
  "duplicateSheet",
  "updateSheetProperties",
  "updateCells",
  "appendCells",
  "cutPaste",
  "copyPaste",
]);

/** Each Sheets method's place on the path: logged first, or passed through. A new method needs a decision. */
export const SHEETS_METHODS = {
  overview: "read",
  listTabs: "read",
  contents: "read",
  readCells: "read",
  readTabs: "read",
  readValidation: "read",
  writeCells: "write",
  batchUpdate: "write",
  addTab: "write",
} as const satisfies Record<keyof SheetsPorts, "read" | "write">;

export function withLog(ports: Ports, context: LogRunContext): LoggedPorts {
  const log = new RunLog(ports, context);
  return {
    ...ports,
    openDrive: async () => loggedDrive(await ports.openDrive(), log),
    openGmail: async () => loggedGmail(await ports.openGmail(), log),
    openSheets: async (target) => {
      const inner = await ports.openSheets(target);
      const where = target.id === context.toolSpreadsheet.id ? "Tool spreadsheet" : "Finance sheet";
      return loggedSheets(inner, where, log, target.id);
    },
    change: (why, body) => log.inChange(why, body),
    assign: (key, why, what) => log.assign(key, why, what),
    under: (key, why, body, overwrite) => log.under(key, why, body, overwrite),
    seeing: (overwrite, body) => log.seeing(overwrite, body),
    takeBack: (undoes, why, body, overwrite) => log.takeBack(undoes, why, body, overwrite),
    logUndone: (undoes) => log.logUndone(undoes),
    takeBackEach: (back, body, overwrite) => log.takeBackEach(back, body, overwrite),
    logKept: (kept) => log.logKept(kept),
    logNoLines: (tab, why) => log.logNoLines(tab, why),
    start: () => log.runRow("run started", context.why),
    finish: (summary) => log.runRow("run finished", summary),
    refused: () => [...log.refusals],
    rowsLogged: () => log.rows,
    logsMade: () => log.made,
  };
}

/** One run's side of the log: its changes, its rows, and the yearly logs it appends to. */
class RunLog implements PathLog {
  readonly refusals: Refused[] = [];
  /** What this run's writes left in each cell they changed, by `ownCellKey`: the run's own cells. */
  readonly wrote = new Map<string, CellInfo>();
  rows = 0;
  made = 0;
  private nextChange = 1;
  private grouped: { id: string; why: string } | null = null;
  /** Each key's Change: its Why, its ID once its first row is logged, and the Change it takes back. */
  private readonly keyed = new Map<string, { why: string; id: string | null; undoes?: string }>();
  private readonly cellKeys = new Map<string, string>();
  private readonly fileKeys = new Map<string, string>();
  private underKey: string | null = null;
  /** The filled cells the current `under` body may change; null outside one, or when it named none. */
  overwrite: Overwrite | null = null;
  /** While an undo takes a change back, a refused cell refuses its whole `writeCells`. */
  whole = false;
  /** In a `seeing` body, the keys one of whose cells was refused in a `writeCells`, and so all of them. */
  refusedKeys: Set<string> | null = null;
  /** Each year's log, as it is being opened too: two writes at once must not both make it. */
  private readonly logs = new Map<string, Promise<LogPort>>();
  private readonly store: LogStore;
  /** Each spreadsheet's tab titles by sheet ID, as the run last saw them. */
  private readonly tabTitles = new Map<string, Map<number, string>>();

  constructor(
    private readonly ports: Ports,
    readonly context: LogRunContext,
  ) {
    const { log } = context;
    this.store = log?.store ?? logStore(ports, context.toolSpreadsheet);
    if (log?.log) this.logs.set(String(log.year), Promise.resolve(log.log));
  }

  async inChange<T>(why: string, body: () => Promise<T>): Promise<T> {
    if (this.grouped !== null) throw new Error("A change can't hold another change");
    this.grouped = { id: changeId(this.context.run, this.nextChange++), why };
    try {
      return await body();
    } finally {
      this.grouped = null;
    }
  }

  assign(key: string, why: string, what: Assigned): void {
    this.register(key, why);
    for (const c of what.cells ?? []) this.cellKeys.set(cellKey(c.tab, c.row), key);
    for (const f of what.files ?? []) this.fileKeys.set(f, key);
  }

  async under<T>(
    key: string,
    why: string,
    body: (changeId: () => string) => Promise<T>,
    overwrite?: Overwrite,
  ): Promise<T> {
    if (this.underKey !== null) throw new Error("A keyed change can't hold another");
    this.register(key, why);
    this.underKey = key;
    this.overwrite = overwrite ?? null;
    try {
      return await body(() => (this.keyed.get(key)!.id ??= this.allocate()));
    } finally {
      this.underKey = null;
      this.overwrite = null;
    }
  }

  async seeing<T>(overwrite: Overwrite, body: () => Promise<T>): Promise<T> {
    if (this.underKey !== null || this.overwrite !== null) throw new Error("A keyed change names its own cells");
    this.overwrite = overwrite;
    this.refusedKeys = new Set();
    try {
      return await body();
    } finally {
      this.overwrite = null;
      this.refusedKeys = null;
    }
  }

  async takeBack<T>(undoes: string, why: string, body: () => Promise<T>, overwrite?: Overwrite): Promise<T> {
    const key = takesBack(undoes);
    if (!this.keyed.has(key)) this.keyed.set(key, { why, id: null, undoes });
    this.whole = true;
    try {
      return await this.under(key, why, body, overwrite);
    } finally {
      this.whole = false;
    }
  }

  async takeBackEach(back: readonly TakenBack[], body: () => Promise<void>, overwrite: Overwrite): Promise<void> {
    const rows = back.flatMap((b) => b.cells.map((c) => ({ row: cellKey(c.tab, c.row), key: takesBack(b.undoes) })));
    const byRow = new Map(rows.map(({ row, key }) => [row, key]));
    if (rows.some(({ row, key }) => byRow.get(row) !== key)) throw new Error("Two changes to take back name one row");
    for (const { undoes, why } of back) {
      const key = takesBack(undoes);
      if (!this.keyed.has(key)) this.keyed.set(key, { why, id: null, undoes });
    }
    for (const [row, key] of byRow) this.cellKeys.set(row, key);
    try {
      await this.seeing(overwrite, body);
    } finally {
      for (const row of byRow.keys()) this.cellKeys.delete(row);
    }
  }

  async logUndone(undoes: readonly string[]): Promise<void> {
    const rows = undoes.flatMap((change): LogEntry[] => {
      const id = this.keyed.get(takesBack(change))?.id;
      if (id == null) return [];
      return [
        { ...this.base(), kind: "undo", where: "Tool spreadsheet", why: UNDONE_WHOLE, change: id, undoes: change },
      ];
    });
    if (rows.length > 0) await this.append(rows);
  }

  async logKept(kept: readonly { undoes: string; why: string }[]): Promise<void> {
    const rows = kept.map(({ undoes, why }): LogEntry => {
      const change = { undoes: changeNamed(undoes), change: this.allocate() };
      return { ...this.base(), kind: "undo", where: "Tool spreadsheet", why, ...change };
    });
    if (rows.length > 0) await this.append(rows);
  }

  async logNoLines(tab: string, why: string): Promise<void> {
    const row = { kind: "row added", where: "Tool spreadsheet", tab, newValue: linesOf(0) } as const;
    await this.append([{ ...this.base(), ...row, why, change: this.allocate() }]);
  }

  /**
   * The change a write joins: its key's (from `under`, or the cell or file it was assigned), else the run's
   * group, else a Change of its own. A Change is numbered when its first row is logged.
   */
  change(target: ChangeTarget = {}): PendingChange {
    const key = this.keyOf(target);
    if (key !== null) {
      const k = this.keyed.get(key)!;
      return { why: k.why, undoes: k.undoes, id: () => (k.id ??= this.allocate()) };
    }
    if (this.grouped !== null) {
      const g = this.grouped;
      return { why: g.why, id: () => g.id };
    }
    let id: string | null = null;
    return { why: this.context.why, id: () => (id ??= this.allocate()) };
  }

  /** The key a write joins: `under`'s, or the one its cell or file was assigned; null for none. */
  keyOf(target: ChangeTarget): string | null {
    return (
      this.underKey ??
      (target.cell ? this.cellKeys.get(cellKey(target.cell.tab, target.cell.row)) : undefined) ??
      (target.fileId !== undefined ? this.fileKeys.get(target.fileId) : undefined) ??
      null
    );
  }

  private register(key: string, why: string): void {
    if (!this.keyed.has(key)) this.keyed.set(key, { why, id: null });
  }

  private allocate(): string {
    return changeId(this.context.run, this.nextChange++);
  }

  /** What every row of this run shares. */
  base(): Pick<LogEntry, "time" | "offsetMinutes" | "run" | "person" | "via" | "version"> {
    const time = this.ports.now();
    return {
      time,
      offsetMinutes: this.offset(time),
      run: this.context.run,
      person: this.context.person,
      via: this.context.via,
      version: this.context.version,
    };
  }

  async runRow(kind: "run started" | "run finished", why: string): Promise<void> {
    if (!this.context.holdsLock) return;
    await this.append([{ ...this.base(), kind, where: "Tool spreadsheet", why, change: "" }]);
  }

  /** Appends the entries to their years' logs, making a log that's missing. Throws, and so stops the run, on failure. */
  async append(entries: readonly LogEntry[]): Promise<void> {
    const byYear = new Map<string, LogEntry[]>();
    for (const e of entries) {
      const year = localIso(e.time, e.offsetMinutes).slice(0, 4);
      byYear.set(year, [...(byYear.get(year) ?? []), e]);
    }
    for (const [year, rows] of byYear) {
      const log = await this.logFor(Number(year), rows[0]!);
      await log.append(rows.map(buildLogRow));
      this.rows += rows.length;
    }
  }

  private logFor(year: number, first: LogEntry): Promise<LogPort> {
    const known = this.logs.get(String(year));
    if (known) return known;
    const opening = this.opened(year, first);
    this.logs.set(String(year), opening);
    // One that couldn't be opened is tried again by the next write.
    opening.catch(() => this.logs.delete(String(year)));
    return opening;
  }

  private async opened(year: number, first: LogEntry): Promise<LogPort> {
    if (this.context.makesLog === false) {
      const inUse = await this.store.inUse(year);
      if (inUse === null) throw await whyNoLog(this.store, year);
      return inUse;
    }
    const { log, made } = await this.store.open(year, (id) =>
      buildLogRow({
        ...first,
        kind: "log made",
        where: "Drive",
        why: `The first change of ${year} starts its log`,
        what: { name: `Log ${year}`, id },
        change: "",
        tab: undefined,
        row: undefined,
        column: undefined,
        oldValue: undefined,
        newValue: undefined,
        rowIs: undefined,
        oldExact: undefined,
        newExact: undefined,
        undoes: undefined,
      }),
    );
    if (made) this.made++;
    return log;
  }

  /** A tab's title, from the tabs this run last saw in that spreadsheet; undefined when not seen. */
  tabTitle(spreadsheet: string, sheetId: number): string | undefined {
    return this.tabTitles.get(spreadsheet)?.get(sheetId);
  }

  knowTabs(spreadsheet: string, tabs: readonly { sheetId: number; title: string }[]): void {
    this.tabTitles.set(spreadsheet, new Map(tabs.map((t) => [t.sheetId, t.title])));
  }

  /** After the run adds or changes a tab there: the next lookup reads the tab list again. */
  forgetTabs(spreadsheet: string): void {
    this.tabTitles.delete(spreadsheet);
  }

  private offset(at: Date): number {
    return this.context.offsetMinutes ? this.context.offsetMinutes(at) : -at.getTimezoneOffset();
  }
}

/** A summarised tab's New value: how many lines a batch gave it. */
function linesOf(n: number): string {
  return `${n} ${n === 1 ? "line" : "lines"}`;
}

/** The Change an undo names. A row with a blank Undoes would read as an ordinary change, so none is logged. */
function changeNamed(undoes: string): string {
  if (undoes.trim() === "") throw new Error("Undo needs the change it takes back or keeps");
  return undoes;
}

function loggedSheets(inner: SheetsPorts, where: LogWhere, log: RunLog, spreadsheet: string): SheetsPorts {
  /** A tab's title: from the run's tab list, read when the run hasn't one or the tab is new to it. */
  const titleOf = async (sheetId: number | null | undefined): Promise<string> => {
    const id = sheetId ?? 0;
    const known = log.tabTitle(spreadsheet, id);
    if (known !== undefined) return known;
    log.knowTabs(spreadsheet, await inner.listTabs());
    const title = log.tabTitle(spreadsheet, id);
    if (title === undefined) throw new Error(`No sheet ${id}`);
    return title;
  };

  /** The rows a write wrote, read back in one request, looked up by tab row and column. */
  const readRows = async (title: string, rows: readonly number[]): Promise<(row: number, col: number) => CellInfo> => {
    const first = Math.min(...rows);
    const read = await inner.readCells(title, `${first + 1}:${Math.max(...rows) + 1}`);
    return (row, col) => read[row - first]?.[col] ?? EMPTY_CELL;
  };

  /**
   * After a write to a Cash tab that failed, logs each cell that doesn't hold what the log says it was given, in the form
   * rule 6 has. A person may type the very same line later, and undo must not take it for the one that never landed
   * (undo/cash-lines.ts). On any other tab a row is found by its number, and nothing goes by this.
   */
  const logNotLanded = async (
    title: string,
    entries: readonly LogEntry[],
    now: (row: number, col: number) => CellInfo,
  ): Promise<void> => {
    if (!hasCashLayout(title)) return;
    const missing = entries.flatMap((e): LogEntry[] => {
      if (e.kind !== "cell" || e.row === undefined) return [];
      const landed = now(e.row - 1, CASH_COLUMN_NAMES.indexOf(e.column ?? ""));
      // A balance is logged as its formula, and the sheet shows its answer.
      const isFormula = e.newExact?.kind === "text" && e.newExact.text.startsWith("=");
      if (isFormula ? landed.formula === true : same(exactOf(landed), e.newExact ?? null)) return [];
      return [followUp(e, landed)];
    });
    if (missing.length > 0) await log.append(missing);
  };

  /** Rule 6's row: what is in the cell, where that differs from what was logged. */
  const followUp = (logged: LogEntry, landed: CellInfo): LogEntry => ({
    ...logged,
    ...log.base(),
    why: LANDED_DIFFERENTLY,
    oldValue: logged.newValue,
    oldExact: logged.newExact,
    newValue: landed.text,
    newExact: exactOf(landed),
  });

  /** The cells on this tab that the change leaves as they are, and is held against. */
  const stayingOn = (title: string): SeenCell[] =>
    (log.overwrite?.cells ?? []).filter((c) => c.stays !== undefined && c.tab === title);
  const changedOn = (title: string, grid: readonly (readonly CellInfo[])[]): SeenCell[] =>
    stayingOn(title).filter((named) => !showsSeen(grid[named.row]?.[named.col] ?? EMPTY_CELL, named));

  return {
    async overview() {
      const seen = await inner.overview();
      log.knowTabs(spreadsheet, seen.tabs);
      return seen;
    },
    // The tool's own call reads fresh, and the run keeps what it saw.
    async listTabs() {
      const tabs = await inner.listTabs();
      log.knowTabs(spreadsheet, tabs);
      return tabs;
    },
    contents: (part) => inner.contents(part),
    readCells: (title, range) => inner.readCells(title, range),
    readTabs: (titles) => inner.readTabs(titles),
    readValidation: (title, column) => inner.readValidation(title, column),

    async writeCells(sheetId, writes) {
      if (writes.length === 0) return;
      const title = await titleOf(sheetId);
      const grid = await inner.readCells(title);
      checkColumns(title, grid, () => withWrites(grid, writes));
      const cells: CellChange[] = writes.map((w) => cellChange(grid, title, w));

      // Each cell joins its key's Change, or the call's own; the groups keep first-seen order.
      const own = log.change();
      const groups = new Map<string | null, { change: PendingChange; cells: CellChange[] }>();
      for (const c of cells) {
        const target = { cell: { tab: title, row: c.row } };
        const key = log.keyOf(target);
        let group = groups.get(key);
        if (group === undefined) {
          group = { change: key === null ? own : log.change(target), cells: [] };
          groups.set(key, group);
        }
        group.cells.push(c);
      }

      const changed = changedOn(title, grid);
      const written = new Set(cells.map((c) => c.row));
      const isMoved = changed.some((c) => !written.has(c.row))
        ? () => true
        : (row: number) => changed.some((c) => c.row === row);

      const plan: { accepted: CellChange[]; entries: LogEntry[] } = { accepted: [], entries: [] };
      for (const [key, group] of groups) {
        const moved = group.cells.filter((c) => isMoved(c.row));
        const planned = planWrite(
          (_tab, row, col) => grid[row]?.[col] ?? EMPTY_CELL,
          {
            why: group.change.why,
            change: "",
            cells: group.cells.filter((c) => !isMoved(c.row)),
            ...(log.overwrite === null ? {} : { overwrite: log.overwrite }),
            runWrote: (tab, row, col) => log.wrote.get(ownCellKey(where, tab, row, col)),
            rows: grid.length,
          },
          { ...log.base(), where },
        );
        const refused = [
          ...moved.map((cell) => ({ cell, reason: "changed since you looked" as const })),
          ...planned.refused,
        ];
        for (const { cell, reason } of refused) {
          log.refusals.push({ where, tab: title, row: cell.row + 1, column: cell.column, reason });
        }
        if (log.whole && refused.length > 0) {
          throw new WriteRefused("The write path refused an undo's cells on a tab, nothing logged or written there");
        }
        if (log.refusedKeys !== null && key !== null && refused.length > 0) {
          log.refusedKeys.add(key);
          continue;
        }
        if (planned.accepted.length === 0) continue;
        const id = group.change.id();
        plan.accepted.push(...planned.accepted);
        plan.entries.push(...planned.entries.map((e) => ({ ...e, change: id, undoes: group.change.undoes })));
      }
      if (plan.accepted.length === 0) return;
      if (hasCashLayout(title)) {
        const left = withWrites(grid, plan.accepted);
        plan.entries = plan.entries.map((e) => withCashRowIs(e, grid, left));
      }
      await log.append(plan.entries);
      // The run's own cells: each cell this write changed, as it is now. A call that failed part-way may
      // have written some, so they are read back too, and a retry may write them again.
      const rememberOwn = (now: (row: number, col: number) => CellInfo): void => {
        for (const c of plan.accepted) {
          const landed = now(c.row, c.col);
          if (!sameCell(landed, grid[c.row]?.[c.col])) log.wrote.set(ownCellKey(where, title, c.row, c.col), landed);
        }
      };
      const acceptedRows = plan.accepted.map((c) => c.row);
      try {
        await inner.writeCells(
          sheetId,
          plan.accepted.map((c) => ({ row: c.row, col: c.col, value: c.value })),
        );
      } catch (err) {
        const partly = await readRows(title, acceptedRows).catch(() => null);
        if (partly !== null) {
          rememberOwn(partly);
          await logNotLanded(title, plan.entries, partly).catch(() => undefined);
        }
        throw err;
      }
      const after = await readRows(title, acceptedRows);
      rememberOwn(after);

      // Rule 6: where what landed differs from what was logged, a second row says what is there.
      const followUps = plan.accepted.flatMap((c, i): LogEntry[] => {
        const landed = after(c.row, c.col);
        if (same(exactOf(landed), exactOfValue(c.value))) return [];
        return [followUp(plan.entries[i]!, landed)];
      });
      if (followUps.length > 0) await log.append(followUps);
    },

    async batchUpdate(requests) {
      if (requests.length === 0) return;
      for (const r of requests) {
        const kind = Object.keys(r).find((k) => r[k as keyof sheets_v4.Schema$Request] != null) ?? "an empty request";
        if (!BATCH_REQUESTS.has(kind)) throw new Error(`The write path doesn't take ${kind} yet`);
        checkPaste(r);
      }

      // A working copy of each tab the batch touches, so a tab it adds is known to the requests after it, and the
      // tab as it was before the batch, which an overwrite's named text is checked against.
      type Copy = { title: string; grid: CellInfo[][]; before: readonly (readonly CellInfo[])[] };
      const copies = new Map<number, Copy>();
      const added = new Set<number>();
      const copyOf = async (sheetId: number | null | undefined): Promise<Copy> => {
        const id = sheetId ?? 0;
        const known = copies.get(id);
        if (known) return known;
        const title = await titleOf(id);
        const read = await inner.readCells(title);
        const copy = { title, grid: read.map((row) => [...row]), before: read };
        copies.set(id, copy);
        return copy;
      };
      const overwrite = log.overwrite;
      /** Why a request may not change this cell now; null when it may: empty and not named, or named and as named. */
      const refusalAt = (copy: Copy, row: number, col: number): RefusalReason | null => {
        const named = overwrite?.cells.find((c) => c.tab === copy.title && c.row === row && c.col === col);
        if (named === undefined) return isCellEmpty(copy.grid[row]?.[col]) ? null : "filled";
        // Checked against the tab before the batch, so a cell the batch itself emptied is still as named.
        const before = copy.before[row]?.[col] ?? EMPTY_CELL;
        if (showsSeen(before, named)) {
          const onLine = isOnItsLine(named, copy.before.length, (r, c) => copy.before[r]?.[c] ?? EMPTY_CELL);
          return onLine ? null : "changed since you looked";
        }
        // Empty since: this run's own earlier write emptied it, or somebody else did.
        const own = log.wrote.get(ownCellKey(where, copy.title, row, col));
        return isCellEmpty(before) && own !== undefined && sameCell(own, before) ? null : "changed since you looked";
      };
      /** The column's name in the log. Each tab it names a column of has its columns checked, once the batch is walked. */
      const named = new Set<Copy>();
      const nameOf = (copy: Copy, row: number, col: number): string => {
        named.add(copy);
        return columnName(copy.title, copy.grid, row, col);
      };
      /**
       * The same text again in a filled cell of the tool spreadsheet: a change writes the cells that name its row as they
       * are, so undo can find the row (row-names.ts). It changes nothing where the cell holds that text. A read doesn't
       * say whether a formula, a checkbox or a person's chip shows it, and one of those would become its text, so a caller
       * may do this only to cells the tools write as text. Never in the finance sheet, where people use formulas.
       */
      const namesItsRow = (now: CellInfo, data: sheets_v4.Schema$CellData): boolean =>
        where === "Tool spreadsheet" &&
        exactOf(now)?.kind === "text" &&
        !isCellEmpty(now) &&
        data.userEnteredValue?.stringValue === now.text;
      const refuse = (copy: Copy, row: number, col: number, reason: RefusalReason) =>
        refused.push({ where, tab: copy.title, row: row + 1, column: nameOf(copy, row, col), reason });
      /** A cell row: what the cell held, and what it will hold. */
      const cellRow = (
        copy: Copy,
        row: number,
        col: number,
        was: CellInfo,
        will: { shows: string; exact: Exact | null },
        why = change.why,
      ): LogEntry => ({
        ...log.base(),
        where,
        kind: "cell",
        why,
        change: "",
        tab: copy.title,
        row: row + 1,
        column: nameOf(copy, row, col),
        oldValue: was.text,
        newValue: will.shows,
        oldExact: exactOf(was),
        newExact: will.exact,
        ...optionalRowIs(copy.grid, row),
      });
      const summarised = new Set(log.context.summarise ?? []);
      const lines = new Map<string, number>();
      const countLines = (title: string, n: number) => lines.set(title, (lines.get(title) ?? 0) + n);

      const change = log.change();
      const entries: LogEntry[] = [];
      const refused: Refused[] = [];
      for (const r of requests) {
        if (r.addSheet) {
          const p = r.addSheet.properties ?? {};
          if (p.sheetId != null) {
            copies.set(p.sheetId, { title: p.title ?? "", grid: [], before: [] });
            added.add(p.sheetId);
          }
          entries.push(tabAdded(log, where, change, p.title ?? ""));
        } else if (r.duplicateSheet) {
          const d = r.duplicateSheet;
          if (d.newSheetId == null) throw new Error("The write path needs a duplicated tab's new sheet ID");
          const source = await copyOf(d.sourceSheetId);
          const grid = source.grid.map((row) => [...row]);
          copies.set(d.newSheetId, { title: d.newSheetName ?? "", grid, before: grid.map((row) => [...row]) });
          added.add(d.newSheetId);
          entries.push(tabAdded(log, where, change, d.newSheetName ?? ""));
        } else if (r.updateSheetProperties) {
          // The import unhides the month tab it just duplicated from the hidden Template. Nothing else.
          const id = r.updateSheetProperties.properties?.sheetId;
          if (id == null || !added.has(id)) {
            throw new Error("The write path changes a tab's properties only for a tab the same batch added");
          }
        } else if (r.updateCells) {
          const { start, rows } = r.updateCells;
          if (!start) throw new Error("The write path takes updateCells from a start cell only");
          const copy = await copyOf(start.sheetId);
          const { title, grid } = copy;
          if (summarised.has(title)) countLines(title, (rows ?? []).length);
          for (const [i, row] of (rows ?? []).entries()) {
            const at = (start.rowIndex ?? 0) + i;
            for (const [j, data] of (row.values ?? []).entries()) {
              const col = (start.columnIndex ?? 0) + j;
              const now = grid[at]?.[col] ?? EMPTY_CELL;
              // All or nothing: the batch never writes over a filled cell (invariant 4), unless the run's
              // overwrite names it and the cell still shows what was seen (support's repair).
              const value = valueOf(data, now);
              const reason = namesItsRow(now, data) ? null : refusalAt(copy, at, col);
              if (reason !== null) {
                refuse(copy, at, col, reason);
                continue;
              }
              if (value === null && isCellEmpty(now)) continue;
              grid[at] ??= [];
              grid[at][col] = value === null ? EMPTY_CELL : cellShowing(value, data);
              if (summarised.has(title)) continue;
              entries.push(cellRow(copy, at, col, now, value ?? { shows: "", exact: { kind: "empty" } }));
            }
          }
        } else if (r.cutPaste) {
          // Support's repair moves one cell's value to an empty cell: the source empties, the destination takes it.
          const { source, destination } = r.cutPaste;
          const copy = await copyOf(source!.sheetId);
          const [sr, sc] = [source!.startRowIndex ?? 0, source!.startColumnIndex ?? 0];
          const [dr, dc] = [destination!.rowIndex ?? 0, destination!.columnIndex ?? 0];
          const moving = copy.grid[sr]?.[sc] ?? EMPTY_CELL;
          const there = copy.grid[dr]?.[dc] ?? EMPTY_CELL;
          const fromReason = refusalAt(copy, sr, sc);
          const toReason = refusalAt(copy, dr, dc);
          if (fromReason !== null) refuse(copy, sr, sc, fromReason);
          if (toReason !== null) refuse(copy, dr, dc, toReason);
          if (fromReason !== null || toReason !== null) continue;
          entries.push(cellRow(copy, sr, sc, moving, { shows: "", exact: { kind: "empty" } }));
          entries.push(cellRow(copy, dr, dc, there, { shows: moving.text, exact: exactOf(moving) }));
          copy.grid[dr] ??= [];
          copy.grid[dr][dc] = moving;
          copy.grid[sr]![sc] = EMPTY_CELL;
        } else if (r.copyPaste) {
          // Support's repair gives one cell another's number format: its value stays, so old and new are the same.
          const { destination } = r.copyPaste;
          const copy = await copyOf(destination!.sheetId);
          const [row, col] = [destination!.startRowIndex ?? 0, destination!.startColumnIndex ?? 0];
          const now = copy.grid[row]?.[col] ?? EMPTY_CELL;
          const reason = refusalAt(copy, row, col);
          if (reason !== null) {
            refuse(copy, row, col, reason);
            continue;
          }
          const same = { shows: now.text, exact: exactOf(now) };
          entries.push(cellRow(copy, row, col, now, same, `${nameOf(copy, row, col)} format only`));
        } else {
          const { sheetId, rows } = r.appendCells!;
          const copy = await copyOf(sheetId);
          const { title, grid } = copy;
          if (summarised.has(title)) countLines(title, (rows ?? []).length);
          for (const row of rows ?? []) {
            const at = lastFilledRow(grid) + 1;
            grid[at] = (row.values ?? []).map(cellOf);
            if (summarised.has(title)) continue;
            for (const [col, data] of (row.values ?? []).entries()) {
              const value = valueOf(data);
              if (value === null) continue;
              entries.push({
                ...log.base(),
                where,
                kind: "row added",
                why: change.why,
                change: "",
                tab: title,
                row: at + 1,
                column: nameOf(copy, at, col),
                oldValue: "",
                newValue: value.shows,
                oldExact: { kind: "empty" },
                newExact: value.exact,
                ...optionalRowIs(grid, at),
              });
            }
          }
        }
      }

      for (const copy of copies.values()) {
        for (const { row, col, stays } of stayingOn(copy.title)) {
          if (stays !== "logged") continue;
          const now = copy.before[row]?.[col] ?? EMPTY_CELL;
          entries.push(cellRow(copy, row, col, now, { shows: now.text, exact: exactOf(now) }));
        }
        for (const { row, col } of changedOn(copy.title, copy.before))
          refuse(copy, row, col, "changed since you looked");
      }

      for (const copy of named) checkColumns(copy.title, copy.before, () => copy.grid);
      if (refused.length > 0) {
        log.refusals.push(...refused);
        const cells = refused.map((c) => `${c.reason} ${c.tab} row ${c.row} ${c.column}`).join("; ");
        throw new WriteRefused(`The write path refused the whole batch, nothing logged or written: ${cells}`);
      }
      for (const [title, n] of lines) {
        entries.push({
          ...log.base(),
          where,
          kind: "row added",
          why: change.why,
          change: "",
          tab: title,
          newValue: linesOf(n),
        });
      }
      let logged: LogEntry[] = [];
      if (entries.length > 0) {
        const id = change.id();
        // A Cash line's words come from the tab as the whole batch leaves it.
        const cash = new Map([...named].filter((c) => hasCashLayout(c.title)).map((c) => [c.title, c]));
        const inWords = (e: LogEntry): LogEntry => {
          const copy = cash.get(e.tab ?? "");
          return copy === undefined ? e : withCashRowIs(e, copy.before, copy.grid);
        };
        logged = entries.map((e) => ({ ...inWords(e), change: id, undoes: change.undoes }));
        await log.append(logged);
      }
      const changesTabs = requests.some((r) => r.addSheet || r.duplicateSheet || r.updateSheetProperties);
      try {
        await inner.batchUpdate(requests);
      } catch (err) {
        for (const [title, rows] of Map.groupBy(logged, (e) => e.tab ?? "")) {
          if (!hasCashLayout(title)) continue;
          const at = rows.flatMap((e) => (e.kind === "cell" && e.row !== undefined ? [e.row - 1] : []));
          const now = at.length === 0 ? null : await readRows(title, at).catch(() => null);
          if (now !== null) await logNotLanded(title, rows, now).catch(() => undefined);
        }
        throw err;
      } finally {
        if (changesTabs) log.forgetTabs(spreadsheet);
      }
    },

    async addTab(title) {
      const change = log.change();
      await log.append([{ ...tabAdded(log, where, change, title), change: change.id(), undoes: change.undoes }]);
      try {
        return await inner.addTab(title);
      } finally {
        log.forgetTabs(spreadsheet);
      }
    },
  };
}

/** A `tab added` row; its change is set when the row is logged. */
function tabAdded(log: RunLog, where: LogWhere, change: PendingChange, title: string): LogEntry {
  return { ...log.base(), where, kind: "tab added" satisfies LogKind, why: change.why, change: "", tab: title };
}

/** A cell of the finance sheet or the tool spreadsheet, for the run's own cells. `row` and `col` are 0-based. */
function ownCellKey(where: LogWhere, tab: string, row: number, col: number): string {
  return `${where}\u0000${tab}\u0000${row}\u0000${col}`;
}

function cellKey(tab: string, row: number): string {
  return `${tab}\u0000${row}`;
}

function cellChange(grid: CellInfo[][], tab: string, w: CellWrite): CellChange {
  return {
    tab,
    row: w.row,
    col: w.col,
    column: columnName(tab, grid, w.row, w.col),
    value: w.value,
    ...optionalRowIs(grid, w.row),
  };
}

function same(a: Exact | null, b: Exact | null): boolean {
  return (a === null ? null : formatExact(a)) === (b === null ? null : formatExact(b));
}

/** A Cash line's log row with its `Row is`, from the tab before the write and as the whole write leaves it. */
function withCashRowIs(
  entry: LogEntry,
  before: readonly (readonly CellInfo[])[],
  after: readonly (readonly CellInfo[])[],
): LogEntry {
  const rowIs = entry.row === undefined ? null : cashRowIs(before, after, entry.row - 1);
  return rowIs === null ? entry : { ...entry, rowIs };
}

/** The tab's cells as these writes would leave them, before the sheet formats any number. */
function withWrites(grid: readonly (readonly CellInfo[])[], writes: readonly CellWrite[]): CellInfo[][] {
  const after = grid.map((r) => [...r]);
  for (const { row, col, value } of writes) {
    while (after.length <= row) after.push([]);
    const cells = after[row]!;
    while (cells.length <= col) cells.push(EMPTY_CELL);
    cells[col] = cellHolding(value);
  }
  return after;
}

function cellHolding(value: CellValue): CellInfo {
  switch (value.kind) {
    case "text":
      return { ...EMPTY_CELL, text: value.text };
    case "number":
      return { ...EMPTY_CELL, text: String(value.value), numberValue: value.value };
    case "clear":
      return EMPTY_CELL;
    case "fileChip":
      return { ...EMPTY_CELL, text: "@", chipUris: [value.uri] };
    case "hyperlink":
      return { ...EMPTY_CELL, text: value.label, links: [value.url] };
  }
}

/**
 * The row in plain words, `DD.MM.YYYY · vendor · amount`, when the tab has those three columns above it. A Cash tab
 * never does; its lines get theirs from `withCashRowIs`.
 */
function optionalRowIs(grid: readonly (readonly CellInfo[])[], row: number): { rowIs?: string } {
  let header;
  try {
    header = findHeader(
      grid.map((r) => r.map((c) => c.text)),
      ["Date", "Vendor", "Amount"],
    );
  } catch {
    return {};
  }
  if (row <= header.rowIndex) return {};
  const at = (name: string) => grid[row]?.[header.columns[name]!]?.text ?? "";
  return { rowIs: `${at("Date")} · ${at("Vendor")} · ${at("Amount")}` };
}

function lastFilledRow(grid: readonly (readonly CellInfo[])[]): number {
  for (let r = grid.length - 1; r >= 0; r--) {
    if ((grid[r] ?? []).some((c) => c.text !== "" || c.links.length > 0 || c.chipUris.length > 0)) return r;
  }
  return -1;
}

/**
 * A one-cell cut or format paste, the only pastes the path takes (support's repair); throws, before
 * anything is logged, for any other paste.
 */
function checkPaste(r: sheets_v4.Schema$Request): void {
  const oneCell = (g: sheets_v4.Schema$GridRange | undefined): boolean =>
    g !== undefined &&
    (g.endRowIndex ?? 0) - (g.startRowIndex ?? 0) === 1 &&
    (g.endColumnIndex ?? 0) - (g.startColumnIndex ?? 0) === 1;
  if (r.cutPaste) {
    const { source, destination, pasteType } = r.cutPaste;
    if ((pasteType ?? "PASTE_NORMAL") !== "PASTE_NORMAL") {
      throw new Error(`The write path takes a cutPaste only as PASTE_NORMAL, not ${pasteType}`);
    }
    if (!oneCell(source ?? undefined) || !destination) throw new Error("The write path cuts one cell at a time only");
    if ((destination.sheetId ?? 0) !== (source!.sheetId ?? 0))
      throw new Error("The write path cuts within one tab only");
  }
  if (r.copyPaste) {
    const { source, destination, pasteType } = r.copyPaste;
    if (pasteType !== "PASTE_FORMAT") {
      throw new Error(`The write path takes a copyPaste only as PASTE_FORMAT, not ${pasteType ?? "PASTE_NORMAL"}`);
    }
    if (!oneCell(source ?? undefined) || !oneCell(destination ?? undefined)) {
      throw new Error("The write path pastes a format onto one cell at a time only");
    }
  }
}

/** A working-copy cell that shows a written value: its text, its number when it is one, and its chips. */
function cellShowing(value: { shows: string; exact: Exact | null }, data: sheets_v4.Schema$CellData): CellInfo {
  const numberValue = value.exact?.kind === "number" ? value.exact.value : null;
  const chipUris = (data.chipRuns ?? []).flatMap((run) => run.chip?.richLinkProperties?.uri ?? []);
  return { ...EMPTY_CELL, text: value.shows, numberValue, chipUris };
}

/**
 * What a written cell holds, or null for a cell with no value. A number sent with no format shows as the cell it
 * goes into showed, since the sheet keeps that cell's format: a date serial over a date, as a date.
 */
function valueOf(data: sheets_v4.Schema$CellData, over: CellInfo = EMPTY_CELL): { shows: string; exact: Exact } | null {
  const v = data.userEnteredValue;
  if (v == null) return null;
  if (v.stringValue != null) return { shows: v.stringValue, exact: { kind: "text", text: v.stringValue } };
  if (v.numberValue != null) {
    return { shows: shownNumber(v.numberValue, data, over), exact: { kind: "number", value: v.numberValue } };
  }
  if (v.boolValue != null) {
    const text = v.boolValue ? "TRUE" : "FALSE";
    return { shows: text, exact: { kind: "text", text } };
  }
  if (v.formulaValue != null) return { shows: v.formulaValue, exact: { kind: "text", text: v.formulaValue } };
  return null;
}

/**
 * A number as the sheet shows it under the format sent with it: the bank import sends Date as a date serial and
 * Amount as a number, each with its format, so the log's New value and Row is read as the sheet does.
 */
function shownNumber(n: number, data: sheets_v4.Schema$CellData, over: CellInfo): string {
  const type = data.userEnteredFormat?.numberFormat?.type;
  if (type === "DATE") return formatDate(fromSheetsSerial(n));
  if (type === "CURRENCY") return formatMoney(Math.round(n * 100));
  if (type === undefined && over.numberValue !== null) {
    if (tryParseDate(over.text) !== null) return formatDate(fromSheetsSerial(n));
    if (over.text.includes("€") && tryParseMoney(over.text) !== null) return formatMoney(Math.round(n * 100));
  }
  return String(n);
}

function cellOf(data: sheets_v4.Schema$CellData): CellInfo {
  const value = valueOf(data);
  return value === null ? EMPTY_CELL : cellShowing(value, data);
}
