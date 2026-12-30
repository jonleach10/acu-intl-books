// The tool spreadsheet's tabs (ADR 0001): each with its header row. The set-up step adds every tab
// here that the spreadsheet doesn't have yet. A tab a feature needs is added here.

import { FINANCE_SHEETS_HEADERS, FINANCE_SHEETS_TAB } from "../../shared/finance-sheets/list";
import { ITEM_COLUMNS, ITEMS_TAB } from "../../shared/items/line";
import {
  CREDITS_HEADERS,
  CREDITS_TAB,
  TAGS_HEADERS,
  TAGS_TAB,
  VENDORS_HEADERS,
  VENDORS_TAB,
} from "../../shared/rules/tabs";
import { RUN_LOCK_HEADERS, RUN_LOCK_NOTE, RUN_LOCK_TAB } from "../../shared/run-lock/record";
import { CATEGORIES_HEADERS, CATEGORIES_TAB, SETTINGS_HEADERS, SETTINGS_TAB } from "../../shared/settings";

export interface ToolTab {
  title: string;
  header: readonly string[];
  /** Rows written under the header when the tab is made, from row 2; an empty row stays empty. */
  rows?: readonly (readonly string[])[];
}

/** Every tab, in the order a new tool spreadsheet gets them. Settings is first: its rows come from settings.ts. */
export const TOOL_TABS: readonly ToolTab[] = [
  { title: SETTINGS_TAB, header: SETTINGS_HEADERS },
  { title: FINANCE_SHEETS_TAB, header: FINANCE_SHEETS_HEADERS },
  { title: CATEGORIES_TAB, header: CATEGORIES_HEADERS },
  // Row 2 is the record, blank while no run holds the lock.
  { title: RUN_LOCK_TAB, header: RUN_LOCK_HEADERS, rows: [[], [], [RUN_LOCK_NOTE]] },
  { title: ITEMS_TAB, header: ITEM_COLUMNS },
  { title: VENDORS_TAB, header: VENDORS_HEADERS },
  { title: CREDITS_TAB, header: CREDITS_HEADERS },
  { title: TAGS_TAB, header: TAGS_HEADERS },
];
