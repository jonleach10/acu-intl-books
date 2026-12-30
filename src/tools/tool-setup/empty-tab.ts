// Where the rows go in a tab that is filled once: only while it has none. Pure.

import {
  type CellInfo,
  type CellWrite,
  EMPTY_CELL,
  findHeader,
  HeaderNotFoundError,
  isCellEmpty,
} from "../../shared/sheet-cells";

type Cells = readonly (readonly CellInfo[])[];

/** The row under the header, 0-based, and each column's place. */
export interface EmptyTab<H extends string> {
  firstRow: number;
  columns: Readonly<Record<H, number>>;
}

export function isBlank(cells: Cells): boolean {
  return cells.every((row) => row.every(isCellEmpty));
}

/**
 * Where the first row goes in a tab that has none, or null for one that has any, or whose header can't be read.
 * `cells`: the tab as readCells returns it, or [] for a tab not made yet, which gets its header in row 1.
 */
export function emptyTab<H extends string>(cells: Cells, headers: readonly H[]): EmptyTab<H> | null {
  if (isBlank(cells)) {
    return { firstRow: 1, columns: Object.fromEntries(headers.map((h, i) => [h, i])) as Record<H, number> };
  }
  let header;
  try {
    header = findHeader(
      cells.map((r) => r.map((c) => c.text)),
      headers,
    );
  } catch (err) {
    if (!(err instanceof HeaderNotFoundError)) throw err;
    return null;
  }
  if (!isBlank(cells.slice(header.rowIndex + 1))) return null;
  return { firstRow: header.rowIndex + 1, columns: header.columns as Record<H, number> };
}

/** The first row under the header that isn't empty, as the sheet numbers it, for a tab `emptyTab` has no place in; null when its header can't be read. */
export function firstFilledRow(cells: Cells, headers: readonly string[]): number | null {
  try {
    const { rowIndex } = findHeader(
      cells.map((r) => r.map((c) => c.text)),
      headers,
    );
    const at = cells.findIndex((r, i) => i > rowIndex && !r.every(isCellEmpty));
    return at === -1 ? null : at + 1;
  } catch (err) {
    if (!(err instanceof HeaderNotFoundError)) throw err;
    return null;
  }
}

/** The tab once its header, when it is still blank, and the writes are in it. */
export function withWrites(cells: Cells, headers: readonly string[], writes: readonly CellWrite[]): CellInfo[][] {
  const after = isBlank(cells) ? [headers.map((text) => ({ ...EMPTY_CELL, text }))] : cells.map((r) => [...r]);
  for (const { row, col, value } of writes) {
    while (after.length <= row) after.push([]);
    const line = after[row]!;
    while (line.length <= col) line.push(EMPTY_CELL);
    line[col] = value.kind === "text" ? { ...EMPTY_CELL, text: value.text } : EMPTY_CELL;
  }
  return after;
}
