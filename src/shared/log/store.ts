// Where the log lives: one spreadsheet per year, `Log <year>`, in the Tool folder, which is the tool
// spreadsheet's parent: that works wherever tool-setup put it, through the year's turn and a renamed
// folder. A log is found by its exact name; two of one name refuse, as `findSpreadsheet` does. A missing
// one is made with its header and, as its first row, the `log made` row. One whose making stopped part-way is
// finished the same way, and a file that holds anything else is refused and left as it is (state.ts says which is which).
//
// The log is never pruned: a `LogPort` can only append rows and read them. Nothing here can update
// or clear a row.
//
// Sheets allows 60 read requests a minute per person, so a log is opened with one read, of its tab's top two rows, and
// its port keeps the tab's ID. Only a log that read doesn't show to be in use is read whole.

import { refusedByGoogle } from "../google-errors";
import type { DrivePorts, SheetsPorts } from "../ports";
import { LOG_COLUMNS, LOG_TAB, logName } from "./format";
import { LOG_TOP, logInUse, type LogState, logState } from "./state";

/** A year's log: append-only. */
export interface LogPort {
  /** Adds the rows after the last one, in one request. */
  append(rows: readonly (readonly string[])[]): Promise<void>;
  /** Every row under the header. */
  read(): Promise<string[][]>;
}

type LogSheets = Pick<SheetsPorts, "listTabs" | "contents" | "readCells" | "batchUpdate">;
/** A log that is there, with its spreadsheet's ID. */
export interface FoundLog extends LogPort {
  id: string;
}

export interface LogStorePorts {
  drive: Pick<DrivePorts, "parentOf" | "findSpreadsheet" | "createSpreadsheet">;
  openSpreadsheet(id: string): Promise<LogSheets>;
}

/** The `Row` column holds a whole number; every other column is text. */
const ROW_COLUMN = LOG_COLUMNS.indexOf("Row");

export class LogStore {
  private folder: Promise<string> | null = null;
  /** The logs this store made, by year: Drive's search may not show a new file at once. */
  private readonly made = new Map<number, string>();
  /** The years whose file Google may have made without saying so. */
  private readonly unsure = new Set<number>();

  constructor(
    private readonly ports: LogStorePorts,
    private readonly toolSpreadsheetId: string,
  ) {}

  /** The Tool folder: the tool spreadsheet's parent folder. */
  toolFolder(): Promise<string> {
    this.folder ??= this.ports.drive.parentOf(this.toolSpreadsheetId).catch((err: unknown) => {
      this.folder = null;
      throw new Error(
        `Couldn't find the Tool folder, the tool spreadsheet's folder: ${err instanceof Error ? err.message : String(err)}`,
        { cause: err },
      );
    });
    return this.folder;
  }

  /** The year's log, or null when the Tool folder has none. A half-made one has no rows. */
  async find(year: number): Promise<FoundLog | null> {
    const id = await this.idOf(year);
    return id === null ? null : { id, ...this.port(id) };
  }

  /**
   * The year's log with its tab found, so that an append is one call to Google. Null when there is none in use: `open`
   * makes a missing one, finishes a half-made one, and says what is wrong with any other. Only reads.
   */
  async inUse(year: number): Promise<FoundLog | null> {
    const id = await this.idOf(year);
    if (id === null) return null;
    const state = await look(await this.ports.openSpreadsheet(id));
    return state.is === "in use" ? { id, ...this.port(id, state.tab) } : null;
  }

  /** Whether `open` would write a `log made` row: the year has no log, or a half-made one. Only reads. */
  async wouldMake(year: number): Promise<boolean> {
    const id = await this.idOf(year);
    return id === null || (await look(await this.ports.openSpreadsheet(id))).is === "half made";
  }

  /**
   * The year's log, made when missing and finished when half made; `made` says it was either. A new log's only tab is
   * `Log`, taking over the empty tab Google gives a new spreadsheet, with the header and then `madeRow(itsId)`, the
   * `log made` row. Refuses a file that holds something else. Two at once could both make it: a run holds the run lock,
   * and opens each year's log once.
   */
  async open(year: number, madeRow: (logId: string) => readonly string[]): Promise<{ log: LogPort; made: boolean }> {
    const found = this.made.get(year) ?? (await this.idOf(year));
    const id = found ?? (await this.create(year));
    const sheets = await this.ports.openSpreadsheet(id);
    const state: LogState =
      found === null
        ? { is: "half made", tab: (await sheets.listTabs())[0]!.sheetId, rename: true, header: true }
        : await look(sheets);
    if (state.is === "in use") return { log: this.port(id, state.tab), made: false };
    if (state.is === "other") {
      throw new Error(
        `The log ${id} has no ${LOG_TAB} tab, and something else is written in it, so it was left as it is`,
      );
    }
    // In one batch, which Google applies whole or not at all.
    const { tab, rename, header } = state;
    await sheets.batchUpdate([
      ...(rename ? [{ updateSheetProperties: { properties: { sheetId: tab, title: LOG_TAB }, fields: "title" } }] : []),
      appendRequest(tab, [...(header ? [[...LOG_COLUMNS]] : []), madeRow(id)]),
    ]);
    return { log: this.port(id, tab), made: true };
  }

  private async idOf(year: number): Promise<string | null> {
    return this.ports.drive.findSpreadsheet(await this.toolFolder(), logName(year));
  }

  /** Makes the year's file, once: a second try might make a second one, and with two no run can start. */
  private async create(year: number): Promise<string> {
    if (this.unsure.has(year)) {
      throw new Error(
        `Google didn't say whether it made ${logName(year)}, and it isn't in the Tool folder yet. Start the run again.`,
      );
    }
    try {
      const id = await this.ports.drive.createSpreadsheet(await this.toolFolder(), logName(year));
      this.made.set(year, id);
      return id;
    } catch (err) {
      if (!refusedByGoogle(err)) this.unsure.add(year);
      throw err;
    }
  }

  /** A log's port. Its `Log` tab's ID is looked up on the first append, unless the log was opened to write. */
  private port(id: string, logTab?: number): LogPort {
    const sheets = () => this.ports.openSpreadsheet(id);
    let tabId = logTab;
    return {
      append: async (rows) => {
        if (rows.length === 0) return;
        const open = await sheets();
        if (tabId === undefined) {
          const tab = (await open.listTabs()).find((t) => t.title === LOG_TAB);
          if (tab === undefined) throw new Error(`The log ${id} has no ${LOG_TAB} tab`);
          tabId = tab.sheetId;
        }
        await open.batchUpdate([appendRequest(tabId, rows)]);
      },
      read: async () => {
        const open = await sheets();
        let cells;
        try {
          cells = await open.readCells(LOG_TAB);
        } catch (err) {
          if (await hasNoLogTabYet(open)) return [];
          throw err;
        }
        return cells.slice(1).map((r) => r.map((c) => c.text));
      },
    };
  }
}

/** What the file is: from its `Log` tab's top when that shows a log in use, else from everything in it. */
async function look(sheets: LogSheets): Promise<LogState> {
  const tab = logInUse(await sheets.contents({ title: LOG_TAB, a1Range: LOG_TOP }));
  return tab === null ? logState(await sheets.contents()) : { is: "in use", tab };
}

/** Whether a log that couldn't be read is a half-made one with no `Log` tab. False when that can't be read either. */
async function hasNoLogTabYet(sheets: LogSheets): Promise<boolean> {
  try {
    // The tab list first: a whole log that couldn't be read isn't read again.
    if ((await sheets.listTabs()).some((t) => t.title === LOG_TAB)) return false;
    return logState(await sheets.contents()).is === "half made";
  } catch {
    return false;
  }
}

function appendRequest(sheetId: number, rows: readonly (readonly string[])[]) {
  return {
    appendCells: {
      sheetId,
      fields: "userEnteredValue",
      rows: rows.map((row) => ({
        values: row.map((text, col) =>
          col === ROW_COLUMN && /^\d+$/.test(text)
            ? { userEnteredValue: { numberValue: Number(text) } }
            : { userEnteredValue: { stringValue: text } },
        ),
      })),
    },
  };
}
