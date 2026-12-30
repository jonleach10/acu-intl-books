// The first request of a click: every tab of the tool spreadsheet that the click looks at before it decides, in one.
// Google allows 60 reads a minute for one person, and each of these tabs was a read of its own.
//
// What must hold:
// - A tab of it is handed out once, for the first look at it, and is gone then. Any later look asks Google, so the second
//   look at the lock, and whatever is compared just before a write, are real reads.
// - It serves only the read of Settings, the first look at the lock and the click's own check. Nothing that writes gets
//   it, and `drop` takes away what is left of it before the last look at the lock.
// - Each look gets only the tabs that are its own, so none takes the first look of another.
// - The lock is taken from it only when the record's row came with all its headings. Otherwise the look reads the tab itself.
// - When Google says that a tab isn't there, each look asks for its own, and says what it would have said by itself. Any
//   other failure is the failure of each: the wrapper has waited for the per-minute limit already, and nobody waits again.
//
// All its tabs are from one moment. So where the lock says that no run is going, the rules and the items beside it aren't
// from the middle of one.

import { FINANCE_SHEETS_TAB } from "../../shared/finance-sheets/list";
import { maybeNoTab } from "../../shared/google-errors";
import type { SheetsPorts } from "../../shared/ports";
import { readRecord, RUN_LOCK_TAB } from "../../shared/run-lock/record";
import { SETTINGS_TAB } from "../../shared/settings";
import type { CellInfo, TabCells } from "../../shared/sheet-cells";

/** The tabs every click looks at: Settings with the list of finance sheets, and the lock. */
export const EVERY_CLICK_OPENS: readonly string[] = [SETTINGS_TAB, FINANCE_SHEETS_TAB, RUN_LOCK_TAB];

type Cells = CellInfo[][];

export class OpeningRead {
  /** The tabs nobody has looked at yet. */
  private readonly left: Set<string>;

  /** `answer`: the one request for these tabs of the spreadsheet `id`, on its way. */
  constructor(
    private readonly id: string,
    titles: readonly string[],
    private readonly answer: Promise<readonly TabCells[]>,
  ) {
    this.left = new Set(titles);
    // Each look hears of a failure itself, and there may be none.
    answer.catch(() => {});
  }

  /** Every look from now on asks Google. */
  drop(): void {
    this.left.clear();
  }

  /** The check is done: what is compared with its answer is read anew, also on a tab it never looked at. */
  dropForCheck(): void {
    for (const title of this.left) if (!EVERY_CLICK_OPENS.includes(title)) this.left.delete(title);
  }

  /** The spreadsheet `id` for the read of Settings. */
  forSettings(
    sheets: Pick<SheetsPorts, "overview" | "readCells">,
    id: string,
  ): Pick<SheetsPorts, "overview" | "readCells"> {
    if (id !== this.id) return sheets;
    const isOwn = (title: string) => title === SETTINGS_TAB || title === FINANCE_SHEETS_TAB;
    return {
      overview: () => sheets.overview(),
      readCells: async (title, range) => (await this.cells(isOwn, title, range)) ?? sheets.readCells(title, range),
    };
  }

  /** The spreadsheet `id` for the first look at the lock. */
  forLock(
    sheets: Pick<SheetsPorts, "listTabs" | "readCells">,
    id: string,
  ): Pick<SheetsPorts, "listTabs" | "readCells"> {
    if (id !== this.id) return sheets;
    return {
      listTabs: () => sheets.listTabs(),
      readCells: async (title, range) => {
        const cells = await this.cells((t) => t === RUN_LOCK_TAB, title, range);
        return cells !== null && hasRecord(cells) ? cells : sheets.readCells(title, range);
      },
    };
  }

  /** The spreadsheet `id` for the click's check, which gets neither Settings, the list of finance sheets nor the lock. */
  forCheck(sheets: SheetsPorts, id: string): SheetsPorts {
    if (id !== this.id) return sheets;
    const isOwn = (title: string) => !EVERY_CLICK_OPENS.includes(title);
    return {
      ...sheets,
      readCells: async (title, range) => (await this.cells(isOwn, title, range)) ?? sheets.readCells(title, range),
      readTabs: async (titles) => (await this.take(isOwn, titles)) ?? sheets.readTabs(titles),
    };
  }

  private async cells(isOwn: (title: string) => boolean, title: string, range?: string): Promise<Cells | null> {
    const tabs = await this.take(isOwn, [title]);
    // A look at a part of the tab is a look at it all the same.
    return range === undefined && tabs !== null ? tabs[0]!.cells : null;
  }

  /** These tabs, when this is the first look at every one of them; null when Google has to be asked. */
  private async take(isOwn: (title: string) => boolean, titles: readonly string[]): Promise<TabCells[] | null> {
    // All of them are gone by this, before anything is waited for, also when one of them was gone already.
    const isFirst = titles.map((title) => isOwn(title) && this.left.delete(title)).every(Boolean);
    if (!isFirst) return null;
    try {
      const tabs = await this.answer;
      return titles.map((title) => tabs.find((t) => t.title === title)!);
    } catch (err) {
      if (maybeNoTab(err)) return null;
      throw err;
    }
  }
}

/**
 * Whether the lock's record is in these cells: every heading, and the row under them. A row that names no run but holds
 * something else isn't a free lock's. The tab has a note further down, so a row that is blank comes too.
 */
function hasRecord(cells: Cells): boolean {
  const rows = cells.map((row) => row.map((c) => c.text));
  try {
    const { row, record } = readRecord(rows);
    const isBlank = Object.values(record).every((text: string) => text.trim() === "");
    return row < rows.length && (record.run.trim() !== "" || isBlank);
  } catch {
    return false;
  }
}
