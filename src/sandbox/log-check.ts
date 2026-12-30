// sandbox:run's log step (docs/sandbox.md, The run, step 14). The finance sheet is read
// before and after each step that writes it, and the tool spreadsheet around each of step 12's clicks, and every cell that changed must have a row in the rows that step logged: a
// `cell` or `row added` row for its tab, row and header, or a summarised tab's one `row added` row (the Import
// ledger, "<n> lines"). A tab the step made needs its `tab added` row; a month tab made from the Template is
// compared with the Template, so the cells it copied aren't counted as changed. Pure, over the fakes' cells.

import { LOG_COLUMNS, LOG_KINDS, LOG_WHERE } from "../shared/log/format";
import type { SheetsPorts } from "../shared/ports";
import { MarkdownReport } from "../shared/report";
import { type CellInfo, sameCell } from "../shared/sheet-cells";
import { parseMonthTab } from "../shared/tabs";
import { TEMPLATE_TAB } from "../tools/import-bank-statement/sheet-plan";
import { columnName } from "../shared/write-path/columns";

/** Every tab's cells, by title. */
export type Snapshot = ReadonlyMap<string, readonly (readonly CellInfo[])[]>;

export interface ChangedCell {
  tab: string;
  /** 1-based, as the sheet shows it. */
  row: number;
  /** As the log names it: the header's name, or a Cash tab's by its layout. */
  column: string;
}

export interface Coverage {
  /** Cells that differ between before and after. */
  changed: number;
  /** Changed cells the log has no row for. */
  unlogged: ChangedCell[];
  /** Tabs the step made that the log has no `tab added` row for. */
  tabsUnlogged: string[];
}

export interface LogCount {
  kind: string;
  where: string;
  rows: number;
}

const col = (name: (typeof LOG_COLUMNS)[number]): number => LOG_COLUMNS.indexOf(name);
const KIND = col("Kind");
const WHERE = col("Where");
const TAB = col("Tab");
const ROW = col("Row");
const COLUMN = col("Column");

export async function snapshotSheet(sheets: Pick<SheetsPorts, "listTabs" | "readCells">): Promise<Snapshot> {
  const tabs = new Map<string, CellInfo[][]>();
  for (const tab of await sheets.listTabs()) tabs.set(tab.title, await sheets.readCells(tab.title));
  return tabs;
}

export function checkCoverage(
  before: Snapshot,
  after: Snapshot,
  log: readonly (readonly string[])[],
  where: "Finance sheet" | "Tool spreadsheet" = "Finance sheet",
): Coverage {
  const here = log.filter((r) => r[WHERE] === where);
  const added = new Set(here.filter((r) => r[KIND] === "tab added").map((r) => r[TAB]));
  const summarised = new Set(here.filter((r) => r[KIND] === "row added" && r[ROW] === "").map((r) => r[TAB]));
  const logged = new Set(
    here
      .filter((r) => (r[KIND] === "cell" || r[KIND] === "row added") && r[ROW] !== "")
      .map((r) => key(r[TAB]!, Number(r[ROW]), r[COLUMN]!)),
  );

  let changed = 0;
  const unlogged: ChangedCell[] = [];
  const tabsUnlogged: string[] = [];
  for (const [tab, grid] of after) {
    let old = before.get(tab);
    if (old === undefined) {
      if (!added.has(tab)) tabsUnlogged.push(tab);
      old = parseMonthTab(tab) ? (before.get(TEMPLATE_TAB) ?? []) : [];
    }
    const rows = Math.max(grid.length, old.length);
    for (let r = 0; r < rows; r++) {
      const width = Math.max(grid[r]?.length ?? 0, old[r]?.length ?? 0);
      for (let c = 0; c < width; c++) {
        if (sameCell(old[r]?.[c], grid[r]?.[c])) continue;
        changed++;
        const column = columnName(tab, grid, r, c);
        if (summarised.has(tab) || logged.has(key(tab, r + 1, column))) continue;
        unlogged.push({ tab, row: r + 1, column });
      }
    }
  }
  return { changed, unlogged, tabsUnlogged };
}

/** The log's rows by Kind and Where, in the order the log's format lists them. */
export function logCounts(log: readonly (readonly string[])[]): LogCount[] {
  const counts: LogCount[] = [];
  for (const kind of LOG_KINDS) {
    for (const where of LOG_WHERE) {
      const rows = log.filter((r) => r[KIND] === kind && r[WHERE] === where).length;
      if (rows > 0) counts.push({ kind, where, rows });
    }
  }
  return counts;
}

export interface StepCoverage {
  step: number;
  name: string;
  coverage: Coverage;
}

/** Several checks as one, such as one for each click of a step. */
export function together(parts: readonly Coverage[]): Coverage {
  return {
    changed: parts.reduce((n, p) => n + p.changed, 0),
    unlogged: parts.flatMap((p) => p.unlogged),
    tabsUnlogged: parts.flatMap((p) => p.tabsUnlogged),
  };
}

/** True when every step's changed cells and new tabs have their log rows. */
export function allLogged(steps: readonly StepCoverage[]): boolean {
  return steps.every((s) => s.coverage.unlogged.length === 0 && s.coverage.tabsUnlogged.length === 0);
}

export function buildLogReport(
  today: string,
  counts: readonly LogCount[],
  steps: readonly StepCoverage[],
): MarkdownReport {
  const total = counts.reduce((n, c) => n + c.rows, 0);
  const report = new MarkdownReport()
    .heading(1, "Sandbox: the log")
    .paragraph(
      `${today}. The year's log in the test copy's Tool folder, as the run left it: ${total} rows under the header.`,
    )
    .heading(2, "Rows by Kind and Where")
    .table(
      ["Kind", "Where", "Rows"],
      counts.map((c) => [c.kind, c.where, c.rows]),
    )
    .heading(2, "Every changed cell has a log row")
    .paragraph(
      `The finance sheet before and after each step that writes it, and the tool spreadsheet before and after each click on an item, against the rows logged in between: steps ${stepList(steps)}.`,
    )
    .table(
      ["#", "Step", "Cells changed", "Without a log row", "New tabs without a tab added row"],
      steps.map((s) => [
        s.step,
        s.name,
        s.coverage.changed,
        s.coverage.unlogged.length,
        s.coverage.tabsUnlogged.length,
      ]),
    )
    .paragraph(`All logged: ${allLogged(steps) ? "yes" : "NO"}.`);
  const missing = steps.flatMap((s) => [
    ...s.coverage.unlogged.map((c) => `Step ${s.step}: ${c.tab} row ${c.row} ${c.column}`),
    ...s.coverage.tabsUnlogged.map((t) => `Step ${s.step}: tab ${t}`),
  ]);
  if (missing.length > 0) report.heading(2, "Without a log row").bullets(missing);
  return report;
}

/** The steps' numbers in words: "3, 4 and 5". */
export function stepList(steps: readonly StepCoverage[]): string {
  const numbers = [...new Set(steps.map((s) => String(s.step)))];
  return numbers.length < 2 ? numbers.join("") : `${numbers.slice(0, -1).join(", ")} and ${numbers.at(-1)}`;
}

function key(tab: string, row: number, column: string): string {
  return `${tab}\u0000${row}\u0000${column}`;
}
