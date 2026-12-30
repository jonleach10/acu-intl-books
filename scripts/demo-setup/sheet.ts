// The sandbox's starting sheet as Sheets requests (#338): one batchUpdate that turns a new spreadsheet, with Google's
// one empty tab, into the tabs the sandbox loads into its fake sheet (src/sandbox/demo-data/sheet.ts). The first tab
// takes over the empty one, as tool-setup's first tab does; the rest are added after it. Each tab gets its cells,
// its hidden flag and its Category dropdown. Pure.

import type { sheets_v4 } from "googleapis/build/src/apis/sheets/v4";
import type { StartingSheet, DemoTab } from "../../src/sandbox/demo-data/types";
import { tryParseDate } from "../../src/shared/dates";
import type { TabInfo } from "../../src/shared/google/sheets";
import { tryParseMoney } from "../../src/shared/money";
import type { CellInfo } from "../../src/shared/sheet-cells";

/** The number formats the import writes a date and an amount in (import-bank-statement's sheet-plan.ts). */
const DATE_FORMAT: sheets_v4.Schema$NumberFormat = { type: "DATE", pattern: "dd.mm.yyyy" };
const MONEY_FORMAT: sheets_v4.Schema$NumberFormat = { type: "CURRENCY", pattern: '"€"#,##0.00' };

/** The requests, in order. `existing` is the new spreadsheet's tabs: exactly one, which the first tab takes over. */
export function startingSheetRequests(sheet: StartingSheet, existing: readonly TabInfo[]): sheets_v4.Schema$Request[] {
  if (existing.length !== 1) {
    throw new Error(
      `The starting sheet goes into a new spreadsheet, with one empty tab; this one has ${existing.length}`,
    );
  }
  const spare = existing[0]!;
  const requests: sheets_v4.Schema$Request[] = [];
  sheet.tabs.forEach((tab, i) => {
    // Google gives a tab added without an ID one of its own; given one, the requests after it can name it.
    const sheetId = i === 0 ? spare.sheetId : spare.sheetId + i;
    if (i === 0) {
      requests.push({
        updateSheetProperties: {
          properties: { sheetId, title: tab.title, hidden: tab.hidden },
          fields: "title,hidden",
        },
      });
    } else {
      requests.push({ addSheet: { properties: { sheetId, title: tab.title, hidden: tab.hidden } } });
    }
    requests.push(...tabRequests(tab, sheetId));
  });
  return requests;
}

function tabRequests(tab: DemoTab, sheetId: number): sheets_v4.Schema$Request[] {
  const requests: sheets_v4.Schema$Request[] = [];
  if (tab.grid.length > 0) {
    requests.push({
      updateCells: {
        start: { sheetId, rowIndex: 0, columnIndex: 0 },
        rows: tab.grid.map((row) => ({ values: row.map(cellData) })),
        fields: "userEnteredValue,userEnteredFormat.numberFormat",
      },
    });
  }
  if (tab.validation.ranges.length > 0) {
    const column = (tab.grid[0] ?? []).findIndex((c) => c.text === "Category");
    if (column < 0) throw new Error(`The tab "${tab.title}" has a dropdown but no Category column`);
    for (const { startRow, endRow } of tab.validation.ranges) {
      requests.push({
        setDataValidation: {
          range: {
            sheetId,
            startRowIndex: startRow,
            endRowIndex: endRow,
            startColumnIndex: column,
            endColumnIndex: column + 1,
          },
          rule: {
            condition: { type: "ONE_OF_LIST", values: tab.validation.options.map((o) => ({ userEnteredValue: o })) },
            strict: true,
            showCustomUi: true,
          },
        },
      });
    }
  }
  return requests;
}

/** A starting-sheet cell as the API writes it: text, or a number shown as a date or as money. */
function cellData(cell: CellInfo): sheets_v4.Schema$CellData {
  if (cell.links.length > 0 || cell.chipUris.length > 0) throw new Error("The starting sheet has no links or chips");
  if (cell.numberValue === null) return cell.text === "" ? {} : { userEnteredValue: { stringValue: cell.text } };
  const numberFormat = tryParseDate(cell.text) ? DATE_FORMAT : tryParseMoney(cell.text) !== null ? MONEY_FORMAT : null;
  if (numberFormat === null) throw new Error(`A number cell shows "${cell.text}", which is neither a date nor money`);
  return { userEnteredValue: { numberValue: cell.numberValue }, userEnteredFormat: { numberFormat } };
}
