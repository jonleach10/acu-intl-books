// What became of a new Cash line, by the log alone. A line is logged before it is written, and a person may type the very same
// one, so that a line shows a change's words doesn't say that it is the change's. Pure.
//
// - A change writes its line's cells first, and its Receipt cell in a second write, once Google has answered the first.
//   So a row for the line's Receipt says that the line is in.
// - When the first write fails, the write path reads the cells back and logs each that isn't there (`LANDED_DIFFERENTLY`).
//   With every one empty, the line never landed.
// - With neither, as when the app stopped in between, nobody can say. Undo then clears nothing.
// - An undo's own write can break off just as well. It is known not to have landed when the write path logged so.

import { CASH_BALANCE, CASH_RECEIPT, hasCashLayout } from "../cash-book/layout";
import { type LogChange, type LogRow, targetsOf } from "../log/read";
import { LANDED_DIFFERENTLY } from "../write-path/run";

/** The place of a line, as a change logged it. */
export interface LineAt {
  where: string;
  tab: string;
  row: number;
}

const FORMULA = "text:=";

/** A new line's balance, as it is first logged: the one formula the app writes. */
export const givesBalance = (row: LogRow): boolean =>
  row.kind === "cell" &&
  row.where === "Finance sheet" &&
  hasCashLayout(row.tab) &&
  row.column === CASH_BALANCE &&
  row.newExact.startsWith(FORMULA);

const isOnLine =
  (at: LineAt) =>
  (row: LogRow): boolean =>
    row.kind === "cell" && row.where === at.where && row.tab === at.tab && row.row === at.row;

const isEmptyNow = ({ why, newValue, newExact }: LogRow): boolean =>
  why === LANDED_DIFFERENTLY && newValue === "" && (newExact === "empty" || newExact === "");

/** What the log says of the line the change added there; null when it added none there. */
export function becameOf(change: LogChange, at: LineAt): "in" | "never in" | "unknown" | null {
  const rows = change.rows.filter(isOnLine(at));
  if (!rows.some(givesBalance)) return null;
  if (rows.some((r) => r.column === CASH_RECEIPT)) return "in";
  const newest = new Map(rows.map((r) => [r.column, r]));
  return [...newest.values()].every(isEmptyNow) ? "never in" : "unknown";
}

/** The lines the change added, each once, in log order. */
export const linesAddedBy = (change: LogChange): LineAt[] =>
  change.rows.filter(givesBalance).map(({ where, tab, row }) => ({ where, tab, row: row! }));

/** The change without the lines the log knows never landed: they are on no tab, whatever shows their words. */
export function withoutNeverIn(change: LogChange): LogChange {
  const never = linesAddedBy(change).filter((at) => becameOf(change, at) === "never in");
  if (never.length === 0) return change;
  const rows = change.rows.filter((r) => !never.some((at) => isOnLine(at)(r)));
  return { ...change, rows, targets: targetsOf(rows) };
}

/**
 * Whether an undo of the change broke off with nothing to say whether it had cleared the tab's cells: it logs them before
 * it writes them, all in one write.
 */
export function mayBeCleared(change: LogChange, { where, tab }: LineAt): boolean {
  const last = change.undoneBy.findLast((r) => r.kind === "cell" && r.where === where && r.tab === tab);
  return last !== undefined && !(last.why === LANDED_DIFFERENTLY && !isEmptyNow(last));
}
