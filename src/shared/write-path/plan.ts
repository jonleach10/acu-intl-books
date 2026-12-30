// The one write path's rules, pure. A change's cells are decided one by one against the cells as the
// sheet shows them just before the write:
// - an empty cell is accepted;
// - a filled cell is refused, unless the admin chose to change it and it still shows what the admin saw, else
//   it is refused as changed since they looked. A hand-filled cell is simply filled: it is the
//   admin's. The rule is the same on the test copy as on production. Support's repair names the
//   cells it fixes the same way, with the text it planned against. Undo names a Cash line's words with its cells,
//   and a cell whose row shows other words is refused the same way: the line has moved.
// - a cell named with text in it that is empty now was emptied since, so it is refused as changed too.
// - a cell named as holding nothing is refused when it holds anything, whatever the next rule says.
// - Two writes to a filled cell lose nothing and are accepted: the same chip or link again,
//   and text added after the cell's whole text.
// - The run's own cell is accepted, named or not: one this run wrote that still holds what its write left there, as a
//   dropped chip leaves "@" for the hyperlink that replaces it, or a call that failed part-way leaves for a retry.
// Each accepted cell gives one log row. A refused cell gives none: nothing changed.

import { type Exact, exactOf, formatExact, type LogEntry, type LogWhere } from "../log/format";
import { type CellInfo, type CellValue, holdsNothing, isCellEmpty, sameCell } from "../sheet-cells";
import type { AdminOverwrite, SeenCell } from "./admin-overwrite";
import { cashWordsAt } from "./row-words";
import type { SupportRepair } from "./support-repair";

/** One cell a change writes. */
export interface CellChange {
  tab: string;
  /** 0-based, as `writeCells` takes them. */
  row: number;
  col: number;
  /** The column's header name, for the log. */
  column: string;
  value: CellValue;
  /** The row in plain words, `DD.MM.YYYY · vendor · amount`. */
  rowIs?: string;
  /** What the cell will show, when the value doesn't say it: a chip's file name. */
  shows?: string;
}

/** The filled cells a change may overwrite: the admin's own choice, or support's repair. */
export type Overwrite = AdminOverwrite | SupportRepair;

/** One change: the unit undo works on. */
export interface WriteRequest {
  why: string;
  change: string;
  cells: readonly CellChange[];
  overwrite?: Overwrite;
  /** What this run's own earlier write left in a cell, if it wrote one there. */
  runWrote?: (tab: string, row: number, col: number) => CellInfo | undefined;
  /** How many rows the tab has, to look for a second Cash line with a named cell's words. */
  rows?: number;
}

/** Who writes, when and where: the same for every row of a run. */
export interface WriteContext {
  run: string;
  person: string;
  via: string;
  version: string;
  time: Date;
  offsetMinutes: number;
  where: LogWhere;
}

export type RefusalReason = "filled" | "changed since you looked";

/** A write the path refused whole, because of a filled cell or a Cash tab's columns: nothing was logged or written. */
export class WriteRefused extends Error {
  override name = "WriteRefused";
}

/** Refused for the value itself, which would leave a Cash tab's columns looking moved. No cell changed since it was seen. */
export class ColumnsRefused extends WriteRefused {}

export interface WritePlan {
  accepted: CellChange[];
  refused: { cell: CellChange; reason: RefusalReason }[];
  /** One per accepted cell, in order. */
  entries: LogEntry[];
}

export function planWrite(
  current: (tab: string, row: number, col: number) => CellInfo,
  request: WriteRequest,
  context: WriteContext,
): WritePlan {
  const plan: WritePlan = { accepted: [], refused: [], entries: [] };
  for (const cell of request.cells) {
    const now = current(cell.tab, cell.row, cell.col);
    const onItsLine = (named: SeenCell) =>
      isOnItsLine(named, request.rows ?? 0, (row, col) => current(cell.tab, row, col));
    const reason = refusal(now, cell, request.overwrite, request.runWrote?.(cell.tab, cell.row, cell.col), onItsLine);
    if (reason !== null) {
      plan.refused.push({ cell, reason });
      continue;
    }
    plan.accepted.push(cell);
    plan.entries.push({
      time: context.time,
      offsetMinutes: context.offsetMinutes,
      run: context.run,
      person: context.person,
      via: context.via,
      version: context.version,
      where: context.where,
      why: request.why,
      change: request.change,
      kind: "cell",
      tab: cell.tab,
      row: cell.row + 1,
      column: cell.column,
      oldValue: now.text,
      newValue: cell.shows ?? shown(cell.value),
      oldExact: exactOf(now),
      newExact: exactOfValue(cell.value),
      ...(cell.rowIs === undefined ? {} : { rowIs: cell.rowIs }),
    });
  }
  return plan;
}

function refusal(
  now: CellInfo,
  cell: CellChange,
  overwrite: Overwrite | undefined,
  runWrote: CellInfo | undefined,
  onItsLine: (named: SeenCell) => boolean,
): RefusalReason | null {
  const chosen = overwrite?.cells.find((c) => c.tab === cell.tab && c.row === cell.row && c.col === cell.col);
  if (chosen === undefined ? isCellEmpty(now) : showsSeen(now, chosen)) {
    // Before the run's own cell: another line may hold what the run left at this row number.
    return chosen === undefined || onItsLine(chosen) ? null : "changed since you looked";
  }
  // The run's own cell. It wrote this cell and it still holds what that write left there (a dropped
  // chip's "@", or a cell a part-failed call wrote), so nothing a person wrote can change.
  if (runWrote !== undefined && sameCell(runWrote, now)) return null;
  if (chosen !== undefined) return "changed since you looked";
  if (rewritesSameFile(now, cell.value) || keepsWholeText(now, cell.value)) return null;
  return "filled";
}

/** Whether a named cell still shows what was seen in it. One that was filled and is empty now doesn't: it was emptied. */
export function showsSeen(now: CellInfo, { seen, holdsNothing: isToFill }: SeenCell): boolean {
  if (isToFill) return holdsNothing(now);
  return isCellEmpty(now) ? seen.trim() === "" : seen === now.text;
}

/**
 * Whether a named cell's row still shows its Cash line's words, and none of the tab's other `rows` does. True for a cell
 * that names none, as off a Cash tab.
 */
export function isOnItsLine(named: SeenCell, rows: number, at: (row: number, col: number) => CellInfo): boolean {
  const { line } = named;
  if (line === undefined) return true;
  const shows = (row: number): boolean => cashWordsAt((col) => at(row, col)).every((c, i) => sameCell(c, line[i]));
  for (let row = 0; row < rows; row++) if (row !== named.row && shows(row)) return false;
  return shows(named.row);
}

/**
 * A chip or link written again with the same exact form, as `file` refreshes a scan's chip after
 * renaming it. The file the cell points at stays the same, so nothing the admin wrote can change.
 */
function rewritesSameFile(now: CellInfo, value: CellValue): boolean {
  const was = exactOf(now);
  const will = exactOfValue(value);
  if (was === null || will === null || (was.kind !== "chip" && was.kind !== "link")) return false;
  return formatExact(was) === formatExact(will);
}

/**
 * Text added after the cell's text, which stays as it was (trailing spaces aside), as the
 * Missing Receipt Form note is added to Details. Old and new are logged, so undo can put the old text back.
 */
function keepsWholeText(now: CellInfo, value: CellValue): boolean {
  if (value.kind !== "text" || exactOf(now)?.kind !== "text") return false;
  const old = now.text.trimEnd();
  return value.text.length > old.length && value.text.startsWith(old);
}

/** What a written value shows, as near as the write path can tell. */
function shown(value: CellValue): string {
  switch (value.kind) {
    case "text":
      return value.text;
    case "number":
      return String(value.value);
    case "clear":
      return "";
    case "fileChip":
      return value.uri;
    case "hyperlink":
      return value.label;
  }
}

/** A written value's exact form; null for a chip that isn't a Drive file. */
export function exactOfValue(value: CellValue): Exact | null {
  switch (value.kind) {
    case "text":
      return { kind: "text", text: value.text };
    case "number":
      return { kind: "number", value: value.value };
    case "clear":
      return { kind: "empty" };
    case "fileChip":
      return exactOf({ text: "@", links: [], chipUris: [value.uri], numberValue: null });
    case "hyperlink":
      return { kind: "link", url: value.url, label: value.label };
  }
}
