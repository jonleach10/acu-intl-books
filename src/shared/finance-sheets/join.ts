// One view over every open finance sheet, one sheet a year. It offers the port one sheet offers, so marking rows and undo
// work over two years without knowing there are two. Filing needs more before it uses it: it has to be handed the import
// record from the tool spreadsheet (receipts-inbox/run.ts), or it breaks no tie by purchase date.
//
// - Names. A month tab keeps its title, which holds its year. Every other tab gets its sheet's year, `Cash 2027`, also
//   when only one sheet is open. The log and the stored scan decisions keep these names for good, so how they are made
//   never changes.
// - Numbers. Code writes to a tab by its number, and a sheet copied from another may hold the same numbers. The view
//   gives each tab one made of its year and its own number. It is always below zero, which Google never uses: a number
//   taken from a sheet itself names nothing here, and one from here names nothing in a sheet. Two views over the same
//   sheets give the same numbers.
// - The view goes below `withLog`, so the log records the view's names. Above it, `Cash` would mean two tabs.
// - The Import ledger isn't in it: the import record lives in the tool spreadsheet (ADR 0001). A sheet may still hold
//   an old hidden tab of that name.
//
// It never guesses: a name or a number it didn't give is refused, and so is a sheet whose month tabs are another
// year's, in words for whoever has to put the list right. open.ts makes it, and nothing else.

import type { sheets_v4 } from "googleapis/build/src/apis/sheets/v4";
import type { TabInfo } from "../google/sheets";
import { PlainError } from "../plain-error";
import type { SheetsPorts } from "../ports";
import type { CellInfo } from "../sheet-cells";
import { parseMonthTab } from "../tabs";

/** A finance sheet, opened, and the year it is for. */
export interface OpenFinanceSheet {
  year: number;
  sheets: SheetsPorts;
}

/** The import's tab, as src/tools/import-bank-statement/ledger.ts names it; shared/ can't import a tool. */
const IMPORT_LEDGER = "Import ledger";

/** Google's tab numbers are below this. */
const NUMBERS_PER_SHEET = 2 ** 31;

/** A tab of the view, and where it really is. */
interface JoinedTab {
  /** As the view lists it: its name and its number here. */
  info: TabInfo;
  from: OpenFinanceSheet;
  /** Its title and number in its own sheet. */
  title: string;
  sheetId: number;
}

/**
 * The open finance sheets as one. Each `listTabs` reads every sheet's tabs again and checks them. Any other call uses
 * the tabs last seen, and reads them again only for a name or number it doesn't know.
 */
export function joinSheets(open: readonly OpenFinanceSheet[]): SheetsPorts {
  const sheets = [...open].sort((a, b) => a.year - b.year);
  if (sheets.length === 0) throw new Error("There is no open finance sheet to read.");
  sheets.forEach(({ year }, i) => {
    if (!Number.isInteger(year) || year < 1000 || year > 9999) throw new Error(`"${year}" isn't a year.`);
    if (year === sheets[i - 1]?.year) throw new Error(`Two finance sheets are open for ${year}.`);
  });

  let seen: JoinedTab[] = [];
  const list = async (): Promise<JoinedTab[]> => {
    // A sheet refused now is refused for every later call too, not answered from the tabs seen before.
    seen = [];
    const perSheet = await Promise.all(sheets.map(async (from) => tabsOf(from, await from.sheets.listTabs())));
    seen = perSheet.flat().map((tab, index) => ({ ...tab, info: { ...tab.info, index } }));
    return seen;
  };
  const find = async (wanted: (tab: JoinedTab) => boolean): Promise<JoinedTab | undefined> =>
    seen.find(wanted) ?? (await list()).find(wanted);

  const named = async (name: string): Promise<JoinedTab> => {
    if (name === IMPORT_LEDGER) {
      throw new Error(
        `The finance sheets' "${IMPORT_LEDGER}" tabs aren't used. The import record is in the tool spreadsheet.`,
      );
    }
    const tab = await find((t) => t.info.title === name);
    if (tab === undefined) throw new Error(`No open finance sheet has a tab named "${name}"`);
    return tab;
  };
  const numbered = async (sheetId: number | null | undefined): Promise<JoinedTab> => {
    const tab = await find((t) => t.info.sheetId === sheetId);
    if (tab === undefined) throw new Error(`No open finance sheet has a tab with the number ${sheetId}`);
    return tab;
  };

  return {
    // Only a tool spreadsheet is asked its name, before a run takes the lock there.
    async overview() {
      throw new Error("The open finance sheets are several spreadsheets, so they have no one name.");
    },

    listTabs: async () => (await list()).map((tab) => ({ ...tab.info })),

    // Only a year's log is read whole, to see whether it is one.
    async contents() {
      throw new Error("The joined finance sheets don't take contents: open the one sheet to read whole.");
    },

    async readCells(name, a1Range) {
      const tab = await named(name);
      return tab.from.sheets.readCells(tab.title, a1Range);
    },

    /** One request for each sheet that has any of them. */
    async readTabs(names) {
      const tabs: JoinedTab[] = [];
      for (const name of names) tabs.push(await named(name));
      const cells = new Map<string, CellInfo[][]>();
      await Promise.all(
        sheets.map(async (from) => {
          const own = tabs.filter((tab) => tab.from === from);
          if (own.length === 0) return;
          const read = await from.sheets.readTabs(own.map((tab) => tab.title));
          own.forEach((tab, i) => cells.set(tab.info.title, read[i]!.cells));
        }),
      );
      return names.map((name) => ({ title: name, cells: cells.get(name)! }));
    },

    async readValidation(name, column) {
      const tab = await named(name);
      return tab.from.sheets.readValidation(tab.title, column);
    },

    async writeCells(sheetId, writes) {
      const tab = await numbered(sheetId);
      await tab.from.sheets.writeCells(tab.sheetId, writes);
    },

    async batchUpdate(requests) {
      if (requests.length === 0) return;
      requests.forEach(checkRequest);
      const tabs: JoinedTab[] = [];
      const own: sheets_v4.Schema$Request[] = [];
      /** The same place, by the tab's number in its own sheet. */
      const inOwnSheet = async <T extends { sheetId?: number | null }>(place: T): Promise<T> => {
        const tab = await numbered(place.sheetId);
        tabs.push(tab);
        return { ...place, sheetId: tab.sheetId };
      };
      for (const { appendCells, updateCells } of requests) {
        if (appendCells) own.push({ appendCells: await inOwnSheet(appendCells) });
        else if (updateCells?.start) {
          own.push({ updateCells: { ...updateCells, start: await inOwnSheet(updateCells.start) } });
        } else own.push({ updateCells: { ...updateCells, range: await inOwnSheet(updateCells!.range!) } });
      }
      // Two sheets can't be written all or nothing.
      const years = [...new Set(tabs.map((t) => t.from.year))].sort((a, b) => a - b);
      if (years.length > 1) {
        throw new Error(
          `One batch can't write to more than one finance sheet, and this one names ${years.join(" and ")}.`,
        );
      }
      await tabs[0]!.from.sheets.batchUpdate(own);
    },

    async addTab(title) {
      throw new Error(`The joined finance sheets don't take addTab ("${title}"): open the one sheet it goes in.`);
    },
  };
}

/** One sheet's tabs as the view lists them, without the Import ledger. Refuses a tab the view can't name safely. */
function tabsOf(from: OpenFinanceSheet, tabs: readonly TabInfo[]): JoinedTab[] {
  return tabs
    .filter((tab) => tab.title !== IMPORT_LEDGER)
    .map((tab) => ({
      info: { ...tab, title: nameOf(from.year, tab.title), sheetId: numberOf(from.year, tab.sheetId) },
      from,
      title: tab.title,
      sheetId: tab.sheetId,
    }));
}

/** A tab's number in the view. Outside Google's range, a number could be another year's too, so it's refused. */
function numberOf(year: number, sheetId: number): number {
  if (!Number.isInteger(sheetId) || sheetId < 0 || sheetId >= NUMBERS_PER_SHEET) {
    throw new Error(`The finance sheet for ${year} has a tab with the number ${sheetId}, which Google doesn't use.`);
  }
  return -(year * NUMBERS_PER_SHEET + sheetId);
}

/**
 * A tab's name in the view: a month tab's title, or the title and the sheet's year. Refuses a tab that the view can't name
 * safely.
 */
export function nameOf(year: number, title: string): string {
  const month = parseMonthTab(title);
  if (month !== null) {
    if (month.year === year) return title;
    throw new PlainError(`The finance sheet for ${year} has a month tab from ${month.year}, "${title}". Call support.`);
  }
  const name = `${title} ${year}`;
  // A tab named "(3) March" would become the month tab's name, and be read and written as one.
  if (parseMonthTab(name) !== null) {
    throw new PlainError(
      `The finance sheet for ${year} has a tab named "${title}", like a month tab without its year. Call support.`,
    );
  }
  return name;
}

/** Refuses a request that isn't exactly one `updateCells` or `appendCells`, each naming its tab in one place. */
function checkRequest(request: sheets_v4.Schema$Request): void {
  const kinds = Object.keys(request).filter((k) => request[k as keyof sheets_v4.Schema$Request] != null);
  const [kind] = kinds;
  if (kinds.length !== 1 || (kind !== "updateCells" && kind !== "appendCells")) {
    throw new Error(`The joined finance sheets don't take ${kinds.join(" with ") || "an empty request"}`);
  }
  // A table's ID wins over the tab's number, and a copied sheet may hold the same table IDs.
  if (request.appendCells?.tableId != null) {
    throw new Error("The joined finance sheets don't take appendCells to a table");
  }
  const { start, range } = request.updateCells ?? {};
  if (kind === "updateCells" && (start == null) === (range == null)) {
    throw new Error("The joined finance sheets take updateCells from a start cell or over a range, one of the two");
  }
}
