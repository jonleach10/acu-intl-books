// What a sheet cell holds, when it counts as empty, the request that writes one, and where a tab's
// header row is. Pure: it loads neither googleapis nor anything that reaches Google, so the sandbox
// and its fakes can use it. The Sheets wrapper re-exports it.

import type { sheets_v4 } from "googleapis/build/src/apis/sheets/v4";

/** What a cell shows, and everything in it that points somewhere. */
export interface CellInfo {
  text: string;
  /** Cell hyperlink, rich-text link runs and HYPERLINK() formula targets. */
  links: string[];
  /** URIs of smart chips (Drive file chips and other rich links). */
  chipUris: string[];
  /** The entered number when the cell holds one; dates entered as dates are serial numbers. */
  numberValue: number | null;
  /** Set when a formula makes the text, but for one that only links (`links` has its target). Undo can't put it back. */
  formula?: true;
}

export const EMPTY_CELL: CellInfo = { text: "", links: [], chipUris: [], numberValue: null };

/** A tab as read: its title and every cell. */
export interface TabCells {
  title: string;
  cells: CellInfo[][];
}

export function isCellEmpty(cell: CellInfo | undefined): boolean {
  return !cell || (cell.text.trim() === "" && cell.links.length === 0 && cell.chipUris.length === 0);
}

/** Whether a cell holds nothing at all: a formula or a number that shows nothing is somebody's too. */
export function holdsNothing(cell: CellInfo): boolean {
  return isCellEmpty(cell) && cell.numberValue === null && !cell.formula;
}

/**
 * Whether a Receipt cell's text says that no receipt is needed: "N/A", as the tools write it, or as a person types it,
 * such as "n/a", "NA" or "N/A, bank fee".
 */
export function saysNotNeeded(text: string): boolean {
  return /^n\/?a\b/i.test(text.trim());
}

/** Whether two cells hold the same: text, number, links and chips. A missing cell is an empty one. */
export function sameCell(a: CellInfo | undefined, b: CellInfo | undefined): boolean {
  const x = a ?? EMPTY_CELL;
  const y = b ?? EMPTY_CELL;
  return (
    x.text === y.text &&
    x.numberValue === y.numberValue &&
    x.links.join("\n") === y.links.join("\n") &&
    x.chipUris.join("\n") === y.chipUris.join("\n")
  );
}

export interface HeaderMatch {
  /** 0-based row index of the header row. */
  rowIndex: number;
  /** 0-based column index per requested header name. */
  columns: Record<string, number>;
}

/**
 * A tab's header row isn't as the tool expects: a column is missing, or one appears twice. Its
 * class says "the sheet's layout changed", so a problem report can say so without reading the message.
 */
export class HeaderNotFoundError extends Error {
  override name = "HeaderNotFoundError";
}

/**
 * Finds the first row (within the first `maxScan` rows) that contains every header name,
 * matching case-insensitively after trimming. Throws a HeaderNotFoundError if none is found or a name appears twice.
 */
export function findHeader(rows: readonly (readonly string[])[], names: readonly string[], maxScan = 10): HeaderMatch {
  const wanted = names.map(normaliseHeader);
  for (let r = 0; r < Math.min(rows.length, maxScan); r++) {
    const row = (rows[r] ?? []).map(normaliseHeader);
    if (!wanted.every((name) => row.includes(name))) continue;

    const columns: Record<string, number> = {};
    names.forEach((name, i) => {
      const hits = row.flatMap((cell, c) => (cell === wanted[i] ? [c] : []));
      if (hits.length > 1) {
        throw new HeaderNotFoundError(`Header "${name}" appears more than once in row ${r + 1}`);
      }
      columns[name] = hits[0]!;
    });
    return { rowIndex: r, columns };
  }
  throw new HeaderNotFoundError(`No header row with ${names.join(", ")} in the first ${maxScan} rows`);
}

/** A header as `findHeader` compares it. */
export function normaliseHeader(s: string): string {
  return s.trim().replace(/\s+/g, " ").toLowerCase();
}

export type CellValue =
  | { kind: "text"; text: string }
  | { kind: "number"; value: number } // keeps the cell's number/date format
  | { kind: "clear" }
  | { kind: "fileChip"; uri: string }
  | { kind: "hyperlink"; url: string; label: string };

export interface CellWrite {
  /** 0-based row and column within the tab. */
  row: number;
  col: number;
  value: CellValue;
}

/** Builds the updateCells request for one write. Pure; exported for tests. */
export function buildUpdateCellsRequest(sheetId: number, write: CellWrite): sheets_v4.Schema$Request {
  const { value } = write;
  let cell: sheets_v4.Schema$CellData;
  let fields: string;

  switch (value.kind) {
    case "text":
      cell = { userEnteredValue: { stringValue: value.text } };
      fields = "userEnteredValue";
      break;
    case "number":
      cell = { userEnteredValue: { numberValue: value.value } };
      fields = "userEnteredValue";
      break;
    case "clear":
      // Writing an empty value also removes chip runs.
      cell = {};
      fields = "userEnteredValue,chipRuns,textFormatRuns";
      break;
    case "fileChip":
      // A chip is an "@" placeholder in the text with a chip run at that index.
      cell = {
        userEnteredValue: { stringValue: "@" },
        chipRuns: [{ startIndex: 0, chip: { richLinkProperties: { uri: value.uri } } }],
      };
      fields = "userEnteredValue,chipRuns";
      break;
    case "hyperlink":
      cell = { userEnteredValue: { formulaValue: `=HYPERLINK(${quote(value.url)}, ${quote(value.label)})` } };
      fields = "userEnteredValue";
      break;
  }

  return {
    updateCells: {
      start: { sheetId, rowIndex: write.row, columnIndex: write.col },
      rows: [{ values: [cell] }],
      fields,
    },
  };
}

function quote(s: string): string {
  return `"${s.replaceAll('"', '""')}"`;
}
