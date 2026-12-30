// A rule tab's filled rows as they stand, whether readRules can read them or not: what the app lists and what a change
// is planned on. readRules leaves a row it can't read out of its rows, and that row is the one an admin has to find.
// Pure.

import { scrubBankIds } from "../bank-ids";
import { type CalendarDate, formatDate } from "../dates";
import { readDateCell } from "../settings";
import { type CellInfo, EMPTY_CELL, findHeader, type HeaderMatch } from "../sheet-cells";
import { type Cells, monthsText, readMonths, RULE_HEADERS, type RuleColumns, ruleKey, type RuleTab } from "./read";

/** What a row's cells say, by column. */
export type Shows<T extends RuleTab> = Record<RuleColumns[T], string>;

/** How the app names a rule it has shown: what makes it unique, and what it showed. Never its row number. */
export interface RuleRef<T extends RuleTab> {
  id: string;
  shows: Shows<T>;
}

export interface RuleLine<T extends RuleTab> {
  tab: T;
  /** 1-based, as the sheet shows it. */
  row: number;
  /** ruleKey's; null for a row without what makes it unique. */
  key: string | null;
  /** The key with no bank identifier, for a RuleRef. */
  id: string | null;
  /** The columns' cells as read. */
  cells: Record<RuleColumns[T], CellInfo>;
  /**
   * What each cell says, for the admin to read and for a change to be held against: no spare spaces and no bank
   * identifier (ADR 0002), months as "Sep, Oct" and a date as DD.MM.YYYY when they can be read.
   */
  shows: Shows<T>;
  /** Null while the rule is on, and "unreadable" when its Turned off on holds no date. */
  turnedOffOn: CalendarDate | null | "unreadable";
}

export interface RuleLines<T extends RuleTab> {
  header: HeaderMatch;
  /** Every row with something in one of the tab's columns, in tab order. */
  lines: RuleLine<T>[];
}

/** One line of text with no spare spaces, as the app writes it. */
export function tidy(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/** Null when the tab has no header row: readRules says so. */
export function ruleLines<T extends RuleTab>(tab: T, grid: Cells): RuleLines<T> | null {
  const columns: readonly RuleColumns[T][] = RULE_HEADERS[tab];
  let header: HeaderMatch;
  try {
    header = findHeader(
      grid.map((r) => r.map((c) => c.text)),
      columns,
    );
  } catch {
    return null;
  }
  const lines: RuleLine<T>[] = [];
  for (let i = header.rowIndex + 1; i < grid.length; i++) {
    const byColumn = <V>(of: (column: RuleColumns[T], cell: CellInfo) => V) =>
      Object.fromEntries(columns.map((c) => [c, of(c, grid[i]![header.columns[c]!] ?? EMPTY_CELL)])) as Record<
        RuleColumns[T],
        V
      >;
    const cells = byColumn((_, cell) => cell);
    if (columns.every((c) => cells[c].text.trim() === "")) continue;
    const shows = byColumn(cellShows);
    const key = ruleKey(tab, (c) => cells[c].text);
    const id = key === null ? null : ruleKey(tab, (c) => shows[c]);
    const turnedOffOn = readDateCell(grid[i]![header.columns["Turned off on"]!]);
    lines.push({ tab, row: i + 1, key, id, cells, shows, turnedOffOn });
  }
  return { header, lines };
}

function cellShows(column: string, cell: CellInfo): string {
  if (column === "Turned off on") {
    const off = readDateCell(cell);
    if (off !== null && off !== "unreadable") return formatDate(off);
  }
  return scrubBankIds(column === "Months" ? sameMonths(tidy(cell.text)) : tidy(cell.text));
}

/** Months the way the app writes them, or the text as it is when it isn't months. */
export function sameMonths(text: string): string {
  const months = text === "" ? "unreadable" : readMonths(text);
  return months === "unreadable" ? text : monthsText(months);
}
