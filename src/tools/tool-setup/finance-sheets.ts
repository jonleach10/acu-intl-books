// The row config.json's finance sheet gets in the Finance sheets tab: its year, read from its month tabs, and its link.
// Each year's folder has its own config.json, so running the set-up from each adds each year's row. The plan is pure; the
// year is read through a narrow port that can't write. No sentence holds a sheet ID.

import { FINANCE_SHEETS_HEADERS, FINANCE_SHEETS_TAB, financeSheetRows } from "../../shared/finance-sheets/list";
import type { SheetsPorts } from "../../shared/ports";
import { type CellInfo, type CellWrite, isCellEmpty } from "../../shared/sheet-cells";
import { parseMonthTab } from "../../shared/tabs";
import { isBlank } from "./empty-tab";

/** config.json's finance sheet. Only its tab names are read. */
export interface FinanceSheetSource {
  /** Null when config.json names no sheet of the kind this run is for: a test copy's list never gets production's. */
  spreadsheetId: string | null;
  openFinanceSheet: () => Promise<Pick<SheetsPorts, "listTabs">>;
}

export interface FinanceSheetPlan {
  writes: CellWrite[];
  /** 0-based. */
  row: number;
  year: number;
}

const noRow = (why: string) => ({ problems: [`The ${FINANCE_SHEETS_TAB} tab got no row: ${why}`] });

/** The one year the finance sheet's month tabs are of, or the sentence that says why it has none. */
async function yearOf(source: FinanceSheetSource): Promise<number | string> {
  const tabs = await (await source.openFinanceSheet()).listTabs();
  const years = new Set(tabs.flatMap((t) => parseMonthTab(t.title)?.year ?? []));
  if (years.size === 0) return "config.json's finance sheet has no month tab, so its year isn't known.";
  if (years.size > 1) {
    return `config.json's finance sheet has month tabs from ${[...years].sort((a, b) => a - b).join(" and ")}, and each year needs a sheet of its own.`;
  }
  return [...years][0]!;
}

/** `cells`: the tab as readCells returns it, or [] for a tab not made yet. Null when the sheet is listed already. */
export async function planFinanceSheet(
  cells: readonly (readonly CellInfo[])[],
  source: FinanceSheetSource,
): Promise<FinanceSheetPlan | { problems: string[] } | null> {
  const own = source.spreadsheetId;
  if (own === null) return noRow('config.json has no "testSpreadsheetId", the test copy\'s finance sheet.');
  const year = await yearOf(source);
  if (typeof year === "string") return noRow(year);

  let row = 1;
  let columns = Object.fromEntries(FINANCE_SHEETS_HEADERS.map((h, i) => [h, i])) as Record<
    (typeof FINANCE_SHEETS_HEADERS)[number],
    number
  >;
  if (!isBlank(cells)) {
    const tab = financeSheetRows(cells);
    // The run says itself what is wrong with a tab's header.
    if (tab === null) return { problems: [] };
    if (tab.problems.length > 0) return { problems: tab.problems.map((p) => `${FINANCE_SHEETS_TAB}: ${p.message}`) };
    const sameYear = tab.list.find((s) => s.year === year);
    const sameSheet = tab.list.find(({ spreadsheetId }) => spreadsheetId === own);
    if (sameSheet !== undefined && sameSheet === sameYear) return null;
    if (sameYear !== undefined) return noRow(`${year} is there with another finance sheet than config.json's.`);
    if (sameSheet !== undefined) {
      return noRow(
        `config.json's finance sheet is there under ${sameSheet.year}, but its month tabs are from ${year}.`,
      );
    }
    columns = tab.columns;
    row =
      Math.max(
        tab.headerRow,
        cells.findLastIndex((r) => !r.every(isCellEmpty)),
      ) + 1;
  }
  const put = (column: "Year" | "Finance sheet", text: string): CellWrite => ({
    row,
    col: columns[column],
    value: { kind: "text", text },
  });
  const link = `https://docs.google.com/spreadsheets/d/${own}`;
  return { writes: [put("Year", String(year)), put("Finance sheet", link)], row, year };
}
