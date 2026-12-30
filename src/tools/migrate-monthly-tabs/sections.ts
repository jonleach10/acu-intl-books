// Finds the month sections of a single tab that holds the whole year: a divider row has a month name
// in the Date column ("January", "February", …) and the section runs to the next divider.

import { MONTH_NAMES, tryParseDate } from "../../shared/dates";

export type Grid = readonly (readonly string[])[];

export interface Section {
  month: number; // 1–12
  /** 0-based row indexes; `start` is the row after the divider, `end` is exclusive. */
  dividerRow: number;
  start: number;
  end: number;
}

export function monthFromName(text: string | undefined): number | null {
  const name = (text ?? "").trim().toLowerCase();
  const i = MONTH_NAMES.findIndex((m) => m.toLowerCase() === name);
  return i === -1 ? null : i + 1;
}

export function hasContent(row: readonly string[] | undefined, columns: readonly number[]): boolean {
  return columns.some((c) => (row?.[c] ?? "").trim() !== "");
}

/**
 * Sections in sheet order. Throws if there is no divider, a month repeats or is out of order,
 * or entries sit between the header and the first divider (they would belong to no tab).
 */
export function findSections(rows: Grid, headerRow: number, dateCol: number, columns: readonly number[]): Section[] {
  const dividers: { row: number; month: number }[] = [];
  for (let r = headerRow + 1; r < rows.length; r++) {
    const month = monthFromName(rows[r]?.[dateCol]);
    if (month) dividers.push({ row: r, month });
  }
  if (dividers.length === 0) throw new Error("No month divider rows (January, February, …) found");

  for (let r = headerRow + 1; r < dividers[0]!.row; r++) {
    if (hasContent(rows[r], columns)) {
      throw new Error(`Row ${r + 1} has entries before the first month divider; move it into a month first`);
    }
  }
  for (let i = 1; i < dividers.length; i++) {
    if (dividers[i]!.month <= dividers[i - 1]!.month) {
      throw new Error(
        `Month dividers out of order: ${MONTH_NAMES[dividers[i - 1]!.month - 1]} (row ${dividers[i - 1]!.row + 1}) ` +
          `then ${MONTH_NAMES[dividers[i]!.month - 1]} (row ${dividers[i]!.row + 1})`,
      );
    }
  }

  return dividers.map((d, i) => ({
    month: d.month,
    dividerRow: d.row,
    start: d.row + 1,
    end: dividers[i + 1]?.row ?? rows.length,
  }));
}

/** The most common year among valid dates in the sections. */
export function inferYear(rows: Grid, sections: readonly Section[], dateCol: number): number {
  const counts = new Map<number, number>();
  for (const s of sections) {
    for (let r = s.start; r < s.end; r++) {
      const year = tryParseDate(rows[r]?.[dateCol] ?? "")?.year;
      if (year) counts.set(year, (counts.get(year) ?? 0) + 1);
    }
  }
  const best = [...counts].sort((a, b) => b[1] - a[1])[0];
  if (!best) throw new Error("No valid dates found, so the year isn't known.");
  return best[0];
}
