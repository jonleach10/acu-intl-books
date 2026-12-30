// Which row of the tool spreadsheet a change wrote. Its tabs have no Date, Vendor and Amount, so the log has no words for
// a row, only its number, and a person can sort the tab. So undo goes by the row's name: the cells of the columns below,
// as the change logged them. Pure.
//
// - Sure means that the change logged every column of the name, that no later change which stands took the name from a row
//   or gave it to one, and that exactly one row shows it now. Undo then acts on that row, wherever it is. The number is
//   never used. A person who gives one row another's old name by hand isn't in the log: to undo, that is the row.
// - In every other case the change is kept. That the row at the number still holds what the change left there proves
//   nothing: many rules share a Category or a date, so after a sort it can be another rule's.
// - A change names its row in the log's own columns when it writes the name's cells again, as they were or blank, in the
//   same write as the cell it changes, or has the write path log them as they are (`stays`). A new row names itself.
// - A reason names a later change only when that change was to this row, by its name. Otherwise it names nobody.

import { formatExact } from "../log/format";
import { isBefore, type LogChange, type LogRow, type LogTarget } from "../log/read";
import { ITEMS_TAB } from "../items/line";
import { CREDITS_TAB, TAGS_TAB, VENDORS_TAB } from "../rules/tabs";
import { CATEGORIES_TAB, SETTINGS_TAB } from "../settings";
import { type CellInfo, findHeader, type HeaderMatch } from "../sheet-cells";
import type { KeptReason } from "./plan";

/** The columns that together name a row, by the tool spreadsheet's tab. A tab that isn't here has no names. */
export const ROW_NAMES: ReadonlyMap<string, readonly string[]> = new Map([
  [SETTINGS_TAB, ["Setting"]],
  [CATEGORIES_TAB, ["Category"]],
  [VENDORS_TAB, ["Bank text starts with"]],
  [CREDITS_TAB, ["Counterparty starts with", "Text contains"]],
  [TAGS_TAB, ["Tag", "Vendor rule"]],
  // An item can have an older, closed line with the same key.
  [ITEMS_TAB, ["Key", "Added"]],
]);

/** The log's other changes, for what became of a name since. */
export interface LaterChanges {
  changes: ReadonlyMap<string, LogChange>;
  /** The Changes this undo has taken back so far. */
  undone: ReadonlySet<string>;
  /** Why a change is kept for this row of a later one. */
  reason(row: LogRow): KeptReason;
}

/** The row (0-based) the change wrote, found by its name, or why it can't be told. `now` gives a cell's exact form. */
export function namedRow(
  grid: readonly (readonly CellInfo[])[],
  target: { where: string; tab: string; row: number },
  by: LogChange,
  now: (row: number, col: number) => string,
  later: LaterChanges,
): number | KeptReason {
  const { tab } = target;
  const columns = ROW_NAMES.get(tab);
  const name = columns && nameLogged(columns, target, by);
  if (!columns || !name) return { kind: "row not named", tab, why: "not in the log" };
  // Before looking: the row that shows the name now may be another one, which took it since.
  const moved = nameMoved(columns, name, target, by, later);
  if (moved === "unsure") return { kind: "row not named", tab, why: "name moved" };
  if (moved !== null) return later.reason(moved);

  let header: HeaderMatch;
  try {
    header = findHeader(
      grid.map((r) => r.map((c) => c.text)),
      columns,
    );
  } catch {
    const has = (column: string) => grid.some((r) => r.some((c) => c.text.trim() === column));
    return { kind: "column not found", column: columns.find((c) => !has(c)) ?? columns[0]! };
  }
  const found = grid.flatMap((_, row) =>
    row > header.rowIndex && columns.every((c, i) => now(row, header.columns[c]!) === name[i]) ? [row] : [],
  );
  if (found.length === 1) return found[0]!;
  return { kind: "row not named", tab, why: found.length === 0 ? "gone" : "more than one" };
}

/**
 * What became of the name in later changes that stand: the row of the first that took it from the change's own row,
 * "unsure" when that first one gave it to a row, or may have taken it, and null when none did either. One made and taken
 * back since changes nothing.
 */
function nameMoved(
  columns: readonly string[],
  name: readonly string[],
  target: TabOf,
  by: LogChange,
  { changes, undone }: LaterChanges,
): LogRow | "unsure" | null {
  const isLater = (change: LogChange | undefined) => change !== undefined && isBefore(by.first, change.first);
  for (const change of changes.values()) {
    if (change.id === by.id || !isLater(change) || undone.has(change.id) || change.undoneWhole) continue;
    if (isLater(changes.get(change.rows[0]!.undoes))) continue;
    const moved = moveOf(columns, name, cellsOn(target, change));
    if (moved !== null) return moved;
  }
  return null;
}

/**
 * How a change's cells moved the name: the row of the cell that took it from a row, "unsure" when it gave it to one, or
 * logged only a part of it, which other rows can share; null when it did neither.
 */
function moveOf(columns: readonly string[], name: readonly string[], cells: CellTarget[]): LogRow | "unsure" | null {
  const names = cells.filter((t) => columns.includes(t.column));
  for (const row of Map.groupBy(names, (t) => t.row).values()) {
    const renamed = row.find((t) => t.first.oldExact !== t.newest.newExact);
    const was = row.every((t) => t.first.oldExact === name[columns.indexOf(t.column)]);
    const is = row.every((t) => t.newest.newExact === name[columns.indexOf(t.column)]);
    if (renamed !== undefined && (was || is)) return was && row.length === columns.length ? renamed.newest : "unsure";
  }
  return null;
}

/**
 * The newest row of a later change to this cell, for why it differs. It is looked for by the row's name: after a sort
 * its number can be another row's. "unsure" when a later change to the column doesn't name its row, or was made once the
 * name had moved, also when that was taken back since. A change that left the cell as it was isn't one, nor is one that
 * `counts` leaves out, which is asked for a cell that is `sure` to be this one, and for one that may be.
 */
export function laterOfNamed(
  target: CellTarget,
  by: LogChange,
  changes: ReadonlyMap<string, LogChange>,
  counts: (change: LogChange, cell: LogTarget, sure: boolean) => boolean,
): LogRow | "unsure" | null {
  const columns = ROW_NAMES.get(target.tab);
  const name = columns && nameLogged(columns, target, by);
  if (!columns || !name) return "unsure";
  let latest: LogRow | null = null;
  let unsure = false;
  let moved = false;
  for (const change of changes.values()) {
    if (change.id === by.id) continue;
    const cells = cellsOn(target, change);
    moved ||= isBefore(by.first, change.first) && moveOf(columns, name, cells) !== null;
    for (const cell of cells) {
      if (cell.column !== target.column || !isBefore(target.newest.place, cell.newest.place)) continue;
      // Two masked values are both "", and may differ.
      if (cell.first.oldExact !== "" && cell.first.oldExact === cell.newest.newExact) continue;
      const theirs = nameLogged(columns, cell, change);
      const sure = !moved && theirs !== null;
      if (!counts(change, cell, sure)) continue;
      if (!sure) unsure = true;
      else if (theirs.every((n, i) => n === name[i]) && (latest === null || isBefore(latest.place, cell.newest.place)))
        latest = cell.newest;
    }
  }
  return latest ?? (unsure ? "unsure" : null);
}

type CellTarget = LogTarget & { kind: "cell" };
type TabOf = { where: string; tab: string };

/** The cells a change wrote on a tab. */
function cellsOn({ where, tab }: TabOf, change: LogChange): CellTarget[] {
  return change.targets.filter((t): t is CellTarget => t.kind === "cell" && t.where === where && t.tab === tab);
}

/** The name as the change left it, a column each in its exact form; null when the log doesn't hold all of it. */
function nameLogged(columns: readonly string[], target: TabOf & { row: number }, by: LogChange): string[] | null {
  const cells = cellsOn(target, by);
  // A setting's own name may be in the Why instead: "Settings: the Duplicates folder". It says one row's name, so it
  // names none when the change wrote more than one.
  const oneRow = cells.every((t) => t.row === target.row);
  const told = target.tab === SETTINGS_TAB && oneRow ? /^Settings: (?:the )?(.+)$/.exec(by.why)?.[1] : undefined;
  const name = columns.map((column) => {
    const cell = cells.find((t) => t.row === target.row && t.column === column);
    // "" when the log masked it.
    if (cell !== undefined) return cell.newest.newExact;
    return told === undefined ? "" : formatExact({ kind: "text", text: told });
  });
  return name.includes("") || name.every((n) => n === "empty") ? null : name;
}
