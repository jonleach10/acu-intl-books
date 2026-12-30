// Sheets v4's REST face over FakeSpreadsheets: spreadsheets.get (the tabs, ranges or every tab with grid data, a
// column's validation) and spreadsheets.batchUpdate with the eleven request kinds the code builds, applied by the fake
// sheet in order and all or nothing. Google's own rules are here too: a batch with more than 10 Drive chips is
// refused (400), and Google gives a new tab its sheet ID. Synthetic data only.

import type { sheets_v4 } from "googleapis/build/src/apis/sheets/v4";
import type { FakeSheets } from "../../src/sandbox/fakes/sheets";
import type { FakeSpreadsheets } from "../../src/sandbox/fakes/spreadsheets";
import type { CellInfo } from "../../src/shared/sheet-cells";
import { type Answer, type Call, GoogleError, jsonBody, notFound, onlyParams, Unsupported } from "./http";

/**
 * The request kinds the code in src/ builds, and setDataValidation, which demo:setup sends for the
 * starting sheet's Category dropdown (scripts/demo-setup/sheet.ts); the fake sheet takes only a list rule on one
 * column. Any other is refused.
 */
const REQUEST_KINDS = new Set([
  "addSheet",
  "deleteSheet",
  "updateCells",
  "updateSheetProperties",
  "insertDimension",
  "deleteDimension",
  "appendCells",
  "copyPaste",
  "cutPaste",
  "duplicateSheet",
  "setDataValidation",
]);

/** Google's limit on Drive chips in one batchUpdate (sheets.ts, DRIVE_CHIPS_PER_BATCH). */
const CHIPS_PER_BATCH = 10;

/** Answers a Sheets call, or null when the path isn't Sheets'. */
export function sheetsCall(spreadsheets: FakeSpreadsheets, call: Call): Promise<Answer> | null {
  const get = /^\/v4\/spreadsheets\/([^/:]+)$/.exec(call.path);
  if (get && call.method === "GET") return read(spreadsheets, call, get[1]!);
  const batch = /^\/v4\/spreadsheets\/([^/:]+):batchUpdate$/.exec(call.path);
  if (batch && call.method === "POST") return batchUpdate(spreadsheets, call, batch[1]!);
  return null;
}

function held(spreadsheets: FakeSpreadsheets, id: string): FakeSheets {
  if (!spreadsheets.has(id)) throw notFound(`Requested entity was not found.`);
  return spreadsheets.sheet(id);
}

async function read(spreadsheets: FakeSpreadsheets, call: Call, id: string): Promise<Answer> {
  onlyParams(call, ["ranges", "includeGridData"]);
  const sheet = held(spreadsheets, id);
  const tabs = await sheet.listTabs();
  const properties = (t: (typeof tabs)[number]) => ({
    sheetId: t.sheetId,
    title: t.title,
    index: t.index,
    sheetType: "GRID",
    hidden: t.hidden ?? false,
    gridProperties: { rowCount: t.rowCount, columnCount: t.columnCount },
  });
  const ranges = call.params.getAll("ranges");
  if (ranges.length === 0) {
    // Every tab with its cells; a chart stands for whatever the fake holds that shows no text.
    if (call.params.get("includeGridData") === "true") {
      const sheets = [];
      for (const t of tabs) {
        const charts = sheet.tab(t.title).unseen ? { charts: [{ chartId: 1 }] } : {};
        sheets.push({
          properties: properties(t),
          ...charts,
          data: [cellsGrid(await sheet.readCells(t.title), undefined)],
        });
      }
      return { json: { spreadsheetId: id, sheets } };
    }
    // The spreadsheet's name only when asked for, so a read that forgets to ask doesn't get it here either.
    const named = /(^|,)properties(\.title|\(title\))?(,|$)/.test(call.params.get("fields") ?? "properties");
    const title = named ? { properties: { title: (await sheet.overview()).name } } : {};
    return { json: { spreadsheetId: id, ...title, sheets: tabs.map((t) => ({ properties: properties(t) })) } };
  }
  if (call.params.get("includeGridData") !== "true") throw new Unsupported("a range read without grid data");
  const asked = ranges.map((range) => {
    const { title, a1 } = parseRange(range);
    const tab = tabs.find((t) => t.title === title);
    if (tab === undefined) throw new GoogleError(400, `Unable to parse range: ${range}`);
    return { tab, a1 };
  });
  const fields = call.params.get("fields") ?? "properties";
  // Google documents a grid for each range on a sheet, and no order for the sheets. Here they come in the spreadsheet's
  // own order, not the ranges'. A sheet's properties come only when asked for, as the spreadsheet's name does above.
  const sheets: sheets_v4.Schema$Sheet[] = [];
  for (const tab of tabs) {
    const data: sheets_v4.Schema$GridData[] = [];
    for (const { a1 } of asked.filter((r) => r.tab === tab)) {
      data.push(
        fields.includes("dataValidation")
          ? validationGrid(await sheet.readValidation(tab.title, rangeStart(a1).col))
          : cellsGrid(await sheet.readCells(tab.title, a1), a1),
      );
    }
    if (data.length > 0)
      sheets.push({ ...(fields.includes("properties") ? { properties: properties(tab) } : {}), data });
  }
  return { json: { spreadsheetId: id, sheets } };
}

/** A range as sheets.ts writes it: a quoted or bare title, then an optional A1 part after `!`. */
function parseRange(range: string): { title: string; a1?: string } {
  const quoted = /^'((?:[^']|'')*)'(?:!(.+))?$/.exec(range);
  if (quoted) return { title: quoted[1]!.replaceAll("''", "'"), ...(quoted[2] ? { a1: quoted[2] } : {}) };
  const [title, a1] = range.split("!");
  return { title: title!, ...(a1 ? { a1 } : {}) };
}

/** The 0-based row and column an A1 range starts at ("B2:C3" → 1, 1; "A:A" → 0, 0). */
function rangeStart(a1: string | undefined): { row: number; col: number } {
  const m = /^([A-Z]*)(\d*)/i.exec(a1 ?? "")!;
  const letters = m[1]!.toUpperCase();
  const col = letters === "" ? 0 : [...letters].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1;
  return { row: m[2] === "" ? 0 : Number(m[2]) - 1, col };
}

/** The fake's cells as Google's grid data: the one link shape the stand-in gives is `hyperlink`, then text runs. */
function cellsGrid(rows: CellInfo[][], a1: string | undefined): sheets_v4.Schema$GridData {
  const start = rangeStart(a1);
  return {
    startRow: start.row,
    startColumn: start.col,
    rowData: rows.map((row) => ({ values: row.map(cellData) })),
  };
}

function cellData(c: CellInfo): sheets_v4.Schema$CellData {
  const [first, ...rest] = c.links;
  return {
    ...(c.text === "" ? {} : { formattedValue: c.text }),
    ...(c.numberValue !== null
      ? { userEnteredValue: { numberValue: c.numberValue } }
      : c.text === ""
        ? {}
        : { userEnteredValue: { stringValue: c.text } }),
    ...(first === undefined ? {} : { hyperlink: first }),
    ...(rest.length === 0 ? {} : { textFormatRuns: rest.map((uri) => ({ startIndex: 0, format: { link: { uri } } })) }),
    ...(c.chipUris.length === 0
      ? {}
      : { chipRuns: c.chipUris.map((uri) => ({ startIndex: 0, chip: { richLinkProperties: { uri } } })) }),
  };
}

/** A column's list validation as Google's grid: one row each from the top, a rule on the rows it covers. */
function validationGrid(v: {
  options: string[];
  ranges: { startRow: number; endRow: number }[];
}): sheets_v4.Schema$GridData {
  const end = Math.max(0, ...v.ranges.map((r) => r.endRow));
  const ruled = (row: number) => v.ranges.some((r) => row >= r.startRow && row < r.endRow);
  const rule = { condition: { type: "ONE_OF_LIST", values: v.options.map((o) => ({ userEnteredValue: o })) } };
  return {
    startRow: 0,
    rowData: Array.from({ length: end }, (_, row) => (ruled(row) ? { values: [{ dataValidation: rule }] } : {})),
  };
}

async function batchUpdate(spreadsheets: FakeSpreadsheets, call: Call, id: string): Promise<Answer> {
  onlyParams(call, []);
  const sheet = held(spreadsheets, id);
  const body = jsonBody<sheets_v4.Schema$BatchUpdateSpreadsheetRequest>(call);
  const requests = body.requests ?? [];
  for (const [k] of Object.entries(body)) {
    if (k !== "requests") throw new Unsupported(`the batchUpdate field ${k}`);
  }
  requests.forEach((request) => {
    const kinds = Object.keys(request);
    const unknown = kinds.find((k) => !REQUEST_KINDS.has(k));
    if (unknown !== undefined) throw new Unsupported(`the batchUpdate request kind ${unknown}`);
    if (kinds.length !== 1) throw new GoogleError(400, `A request holds one kind, not ${kinds.join(", ")}`);
  });
  refuseOverChipLimit(requests);
  giveSheetIds(sheet, requests);
  try {
    await sheet.batchUpdate(requests);
  } catch (err) {
    throw new GoogleError(400, err instanceof Error ? err.message : String(err));
  }
  const tabs = await sheet.listTabs();
  const replies = requests.map((r) => {
    const made = r.addSheet
      ? r.addSheet.properties
      : r.duplicateSheet
        ? { sheetId: r.duplicateSheet.newSheetId }
        : null;
    if (!made) return {};
    const tab = tabs.find((t) => t.sheetId === made.sheetId)!;
    const properties = {
      sheetId: tab.sheetId,
      title: tab.title,
      index: tab.index,
      sheetType: "GRID",
      gridProperties: { rowCount: tab.rowCount, columnCount: tab.columnCount },
    };
    return r.addSheet ? { addSheet: { properties } } : { duplicateSheet: { properties } };
  });
  return { json: { spreadsheetId: id, replies } };
}

/** Google's refusal of a batch with an eleventh Drive chip, naming the request that holds it. */
function refuseOverChipLimit(requests: readonly sheets_v4.Schema$Request[]): void {
  let chips = 0;
  requests.forEach((request, i) => {
    for (const row of request.updateCells?.rows ?? []) {
      for (const value of row.values ?? []) {
        chips += (value.chipRuns ?? []).filter((run) => run.chip?.richLinkProperties?.uri).length;
      }
    }
    if (chips > CHIPS_PER_BATCH) {
      throw new GoogleError(
        400,
        `Invalid requests[${i}].updateCells: The number of drive chip requests exceeds the limit of ${CHIPS_PER_BATCH}.`,
      );
    }
  });
}

/** Google gives a new tab its sheet ID when the request names none; so does the stand-in, one after the highest. */
function giveSheetIds(sheet: FakeSheets, requests: sheets_v4.Schema$Request[]): void {
  let next = Math.max(0, ...sheet.tabs.map((t) => t.sheetId)) + 1;
  const taken = new Set(sheet.tabs.map((t) => t.sheetId));
  const fresh = (): number => {
    while (taken.has(next)) next++;
    taken.add(next);
    return next;
  };
  for (const r of requests) {
    if (r.addSheet) {
      r.addSheet.properties ??= {};
      if (r.addSheet.properties.sheetId == null) r.addSheet.properties.sheetId = fresh();
      else taken.add(r.addSheet.properties.sheetId);
    }
    if (r.duplicateSheet) {
      if (r.duplicateSheet.newSheetId == null) r.duplicateSheet.newSheetId = fresh();
      else taken.add(r.duplicateSheet.newSheetId);
    }
  }
}
