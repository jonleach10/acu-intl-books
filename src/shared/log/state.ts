// What a year's log file is, by what is in it. Pure: it takes the tabs as read, and writes nothing.
//
// A log is made in two calls to Google. The first makes the file, with the one empty tab Google gives every new
// spreadsheet. The second names that tab `Log` and adds the header and the `log made` row, all of it or nothing. So a
// run that stops while it makes the log leaves no file, a file with nothing written in it, or a whole log.
//
// With a `Log` tab, only what is in that tab counts, and the file is never refused:
// - Half made: nothing is there, or only the header, in the first row. Only a person can leave it so.
// - In use: anything else. What a person did to its rows and columns can't be told from somebody's own text for sure,
//   and refusing a log would stop every run of the year.
//
// With no `Log` tab, the file is half made when nothing is written in any tab, and other when something is.

import type { TabContents } from "../google/sheets";
import { LOG_COLUMNS, LOG_TAB } from "./format";

export type LogState =
  /** Rows are added after what is there, and nothing else is written. */
  | { is: "in use"; tab: number }
  /** What finishes it: the tab to use, whether to name it `Log`, and whether its header is missing too. */
  | { is: "half made"; tab: number; rename: boolean; header: boolean }
  /** It has no `Log` tab, and something is written in it. */
  | { is: "other" };

/** The top of `Log`: the header, and in a log a run made, its `log made` row. */
export const LOG_TOP = "1:2";

/** The log's tab ID when its top two rows show text beside the header; null when only the whole file can tell. */
export function logInUse(top: readonly TabContents[]): number | null {
  const log = top.find((t) => t.tab.title === LOG_TAB);
  return log !== undefined && log.rows.some((row, i) => showsText(row) && !(i === 0 && isHeader(row)))
    ? log.tab.sheetId
    : null;
}

/** The state of the file, from everything in it. */
export function logState(tabs: readonly TabContents[]): LogState {
  const log = tabs.find((t) => t.tab.title === LOG_TAB);
  if (log === undefined) {
    // Google shows one tab at least, and a person opening the file should land on the log.
    const tab = tabs.find((t) => t.tab.hidden !== true);
    if (tab === undefined || !tabs.every(isEmpty)) return { is: "other" };
    return { is: "half made", tab: tab.tab.sheetId, rename: true, header: true };
  }

  const tab = log.tab.sheetId;
  if (isEmpty(log)) return { is: "half made", tab, rename: false, header: true };
  const [first = [], ...rest] = log.rows;
  if (isHeader(first) && !log.unseen && !rest.some(showsText)) {
    return { is: "half made", tab, rename: false, header: false };
  }
  // Also a tab that shows no text, with a note, say, or only spaces. No header is added: Google puts new rows after the
  // last one with data, so it could land under the first row.
  return { is: "in use", tab };
}

/** Nothing at all is written in it. A space is something: Google adds rows under it. */
const isEmpty = (t: TabContents): boolean => !t.unseen && t.rows.every((row) => row.every((text) => text === ""));

const showsText = (row: readonly string[]): boolean => row.some((text) => text.trim() !== "");

/** This version's header and nothing beside it. */
function isHeader(row: readonly string[]): boolean {
  return LOG_COLUMNS.every((name, i) => row[i] === name) && !showsText(row.slice(LOG_COLUMNS.length));
}
