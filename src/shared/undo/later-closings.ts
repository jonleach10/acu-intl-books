// A set-aside whose last write Google didn't make: the receipt's file is in the folder it was set aside to, and its item is
// open until a second click, or the next run, closes it. The log has the closing before the tab does, so the change's rows
// hold one that never landed. Undo then takes the change for what landed: without that closing, or with the later one in its
// place, so that the file is back in the inbox and the item is open. Pure. later-moves.ts does the same for a filing's move.
//
// - Nothing tells a closing that never landed from one whose cells a person cleared. The item is open either way, which is
//   all that undoing it could give, so undo writes nothing there.
// - A later change stands in for the closing only when it did nothing but close lines this one was to close, found them as
//   this one did, and is what the line shows now.
// - In every other case, such as an item that was dismissed since, the rows stay as they are, and undo answers as for any
//   change.

import { isBefore, type LogChange, type LogRow, type LogTarget, targetsOf } from "../log/read";
import { isFiling, isItemCell } from "./handlers";
import type { CellNow, PlanContext, Seen } from "./plan";

/** An item's line that is as it was before the change was to close it: undo leaves it. */
export interface StaysOpen {
  tab: string;
  /** 0-based: where the line is now. */
  row: number;
  /** Its cells that the change was to write, with the ones that name it. */
  cells: { col: number; seen: Seen }[];
}

type CellTarget = LogTarget & { kind: "cell" };
/** The cells a change logged on one item's line. */
type Closing = readonly CellTarget[];

/** Kept for a line's name: a closing logs these as they are. */
const NAME: readonly string[] = ["Key", "Added"];

/** The set-aside as it landed; the change itself when its closing did, or when what became of that can't be told. */
export function closingLanded(change: LogChange, ctx: PlanContext): { change: LogChange; open: StaysOpen[] } {
  const asLogged = { change, open: [] };
  if (!isSettingAside(change)) return asLogged;
  const never = new Set<LogRow>();
  const instead: LogRow[] = [];
  const open: StaysOpen[] = [];
  for (const closing of closingsIn(change)) {
    const now = closing.map((t) => ctx.cell({ ...t, rowIs: t.first.rowIs }, change));
    if (!now.every((cell): cell is CellNow => !("kind" in cell))) return asLogged;
    const shows = closing.map((t, i) => ({ column: t.column, exact: now[i]!.exact }));
    if (closing.every((t, i) => t.first.oldExact !== "" && now[i]!.exact === t.first.oldExact)) {
      const { tab, row } = now[0]!;
      open.push({ tab, row, cells: now.map(({ col, seen }) => ({ col, seen })) });
    } else {
      const by = laterClosing(change, closing, shows, ctx);
      if (by === null) return asLogged;
      instead.push(...rowsOf(ctx.groups.changes.get(by[0]!.first.change)!, by));
    }
    for (const row of rowsOf(change, closing)) never.add(row);
  }
  if (never.size === 0) return asLogged;
  const rows = [...change.rows.filter((r) => !never.has(r)), ...instead];
  return { change: { ...change, rows, targets: targetsOf(rows) }, open };
}

/** It moved a receipt's file and closed its item, wrote nothing in a finance sheet, and is no undo. */
const isSettingAside = (change: LogChange): boolean =>
  !isFiling(change) &&
  change.rows.some((r) => r.kind === "file moved") &&
  change.rows.some(isItemCell) &&
  change.rows.every((r) => r.undoes === "");

/** A change's cells on the Needs attention tab, line by line. */
function closingsIn(change: LogChange): Closing[] {
  const cells = change.targets.filter((t): t is CellTarget => t.kind === "cell" && isItemCell(t.first));
  return [...Map.groupBy(cells, (t) => t.row).values()];
}

/** A change's rows for the cells of one closing. */
const rowsOf = ({ rows }: LogChange, [cell]: Closing): LogRow[] =>
  rows.filter((r) => isItemCell(r) && r.row === cell!.row);

/** The closing of a later change that the line shows now, when that change did nothing else; null when there is none. */
function laterClosing(
  change: LogChange,
  closing: Closing,
  shows: readonly { column: string; exact: string }[],
  ctx: PlanContext,
): Closing | null {
  const own = closingsIn(change);
  for (const later of ctx.groups.changes.values()) {
    if (!isBefore(change.first, later.first) || ctx.isTakenBack(later)) continue;
    if (!later.rows.every((r) => r.kind === "cell" && isItemCell(r) && r.undoes === "")) continue;
    const theirs = closingsIn(later);
    if (!theirs.every((t) => own.some((o) => isSameLine(o, t) && isSameWay(o, t)))) continue;
    const is = theirs.find((t) => isSameLine(closing, t));
    if (is?.every((t) => shows.some((s) => s.column === t.column && s.exact === t.newest.newExact))) return is;
  }
  return null;
}

const cellAt = (closing: Closing, column: string): CellTarget | undefined => closing.find((t) => t.column === column);

function isSameLine(a: Closing, b: Closing): boolean {
  return NAME.every((column) => {
    const name = cellAt(a, column)?.newest.newExact ?? "";
    return name !== "" && name === cellAt(b, column)?.newest.newExact;
  });
}

/** Whether both wrote the same cells of the line, over the same. A masked value is blank in the log, and may be any. */
function isSameWay(a: Closing, b: Closing): boolean {
  const isAlike = (t: CellTarget): boolean => {
    const before = cellAt(a, t.column)?.first.oldExact ?? "";
    return before !== "" && before === t.first.oldExact && t.newest.newExact !== "";
  };
  return a.length === b.length && b.every(isAlike);
}
