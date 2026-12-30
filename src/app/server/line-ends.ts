// What setting a bank line's Category or Tag ends on the Needs attention tab: its No Category item, and an open vendor
// rule's proposal for a cell that changed. Worked out from the tab's lines as read, and nothing here writes.
//
// The cells and the items are two writes, so an earlier save may have got no further than its cells. The next save that
// sends such a cell as it is finishes that one, whatever else it changes. Whether there is one is the log's to say, whatever
// the screen last read: a cell somebody typed in the sheet, or one that a run or an undo filled, was set by no click, so it
// ends nothing.

import { scrubBankIds } from "../../shared/bank-ids";
import { formatKey, type ItemKey } from "../../shared/items/key";
import { KINDS } from "../../shared/items/kinds";
import { type ItemLine, newestByKey, stateOf, type StoredLine } from "../../shared/items/line";
import type { LogGroups } from "../../shared/log/read";
import { openProposals, sameValue } from "../../shared/rules/proposal";
import type { ValueCell, ValueColumn } from "../../shared/rules/set-value";
import { exactNow } from "../../shared/undo/plan";
import { columnName } from "../../shared/write-path/columns";
import type { FoundLine } from "./lines";

const NO_CATEGORY = 7;

/** How an item closes, and the Change its line names, which Reopen undoes. */
export interface Ending {
  how: string;
  /**
   * `cells`: the one that writes this save's cells. `items`: the one that closes the items, for a proposal that an earlier
   * save left, since an undo of that save's cells wouldn't open it. Or the ID of the earlier save's own.
   */
  names: "cells" | "items" | { change: string };
}

export interface LineEnds {
  /** The items' lines to close. */
  close: ({ line: StoredLine } & Ending)[];
  /** Set when a closed No Category line is added: nothing was kept of that item until now. */
  addNoCategory: Ending | null;
}

/** What goes with the cells a save writes. */
export function endedBy(cells: readonly ValueCell[], lines: readonly ItemLine[], found: FoundLine): LineEnds {
  const closing = (line: StoredLine, { column, value }: ValueCell) => ({ line, ...endingOf(column, value.kind) });
  const close = cells.flatMap((c) => openProposals(lines, found.subject, c.column).map((p) => closing(p.line, c)));
  const category = cells.find((c) => c.column === "Category");
  if (category?.value.kind !== "text") return { close, addNoCategory: null };
  const { newest, open } = noCategoryItem(lines, found);
  const isKept = newest !== undefined && stateOf(newest) !== "closed";
  return {
    close: [...close, ...open.map((line) => closing(line, category))],
    addNoCategory: category.seen.trim() === "" && !isKept ? endingOf("Category", "text") : null,
  };
}

const endingOf = (column: ValueColumn, kind: ValueCell["value"]["kind"]): Ending => ({
  how: whyOf([{ column, value: { kind } }]),
  names: "cells",
});

/**
 * What an earlier save left open, for the columns that this one sends and doesn't write. The log is read only when
 * something may be.
 */
export async function leftOpen(
  columns: readonly ValueColumn[],
  lines: readonly ItemLine[],
  found: FoundLine,
  readLog: () => Promise<LogGroups>,
): Promise<LineEnds> {
  const stale = columns.map((column) => {
    const holds = cellOf(column, found)?.cell.text ?? "";
    // One made for the value that the cell holds is about the cell as it is.
    const proposals = openProposals(lines, found.subject, column).filter((p) => !sameValue(column, p.holds, holds));
    return { column, holds, lines: proposals.map((p) => p.line) };
  });
  const { newest, open } = noCategoryItem(lines, found);
  const isFilled = stale.some((s) => s.column === "Category" && s.holds.trim() !== "");
  const mayEnd = isFilled && (newest === undefined || stateOf(newest) !== "dismissed");
  const nothing: LineEnds = { close: [], addNoCategory: null };
  if (!mayEnd && stale.every((s) => s.lines.length === 0)) return nothing;

  const groups = await readLog();
  const ends = nothing;
  for (const { column, holds, lines: proposals } of stale) {
    const click = clickThatSet(groups, column, found);
    if (click === null) continue;
    const { how } = endingOf(column, holds.trim() === "" ? "clear" : "text");
    ends.close.push(...proposals.map((line) => ({ line, how, names: "items" as const })));
    if (column !== "Category" || !mayEnd) continue;
    const ending = { how, names: { change: click.change } };
    ends.close.push(...open.map((line) => ({ line, ...ending })));
    if (click.wasMissing && open.length === 0 && newest?.change !== click.change) ends.addNoCategory = ending;
  }
  return ends;
}

const cellOf = (column: ValueColumn, { values }: FoundLine) => (column === "Category" ? values.category : values.tag);

/** The line's No Category item: its newest line, and every open one while that is open. Two Macs can each add one. */
function noCategoryItem(lines: readonly ItemLine[], found: FoundLine) {
  const key = formatKey(noCategoryKey(found));
  const newest = newestByKey(lines, KINDS).get(key);
  const isOpen = newest !== undefined && stateOf(newest) === "open";
  const own = lines.filter((l): l is StoredLine => l.known && formatKey(l.key, KINDS) === key);
  return { newest, open: isOpen ? own.filter((l) => stateOf(l) === "open") : [] };
}

export function noCategoryKey({ subject }: FoundLine): ItemKey {
  return { kind: NO_CATEGORY, subject, fingerprint: null };
}

/**
 * The admin's click that gave the cell what it holds, by the log's newest row for it. Null when that was a run or an undo,
 * or when the cell holds something else by now. A line with an equal goes by its row too, since the log has the same words
 * for both.
 */
function clickThatSet(
  groups: LogGroups,
  column: ValueColumn,
  found: FoundLine,
): { change: string; wasMissing: boolean } | null {
  const at = cellOf(column, found);
  if (at === null) return null;
  const { tab, values, hasEqual } = found;
  const name = columnName(tab.title, tab.cells, values.row, at.col);
  const rowIs = scrubBankIds(found.rowIs);
  const row = groups.rows.findLast(
    (r) =>
      r.kind === "cell" &&
      r.where === "Finance sheet" &&
      r.tab === tab.title &&
      r.column === name &&
      r.rowIs === rowIs &&
      (!hasEqual || r.row === values.row + 1),
  );
  const change = row && groups.changes.get(row.change);
  if (!row || !change || row.undoes !== "") return null;
  if (row.newExact !== exactNow(at.cell)) return null;
  if (groups.runs.find((r) => r.id === row.run)?.kind !== "single action") return null;
  return { change: change.id, wasMissing: row.oldValue.trim() === "" };
}

/** "The admin set the Category and Tag", "The admin set the Category and cleared the Tag". */
export function whyOf(cells: readonly { column: ValueColumn; value: { kind: ValueCell["value"]["kind"] } }[]): string {
  const parts = [...Map.groupBy(cells, (c) => c.value.kind)].map(
    ([kind, of]) => `${kind === "clear" ? "cleared" : "set"} the ${of.map((c) => c.column).join(" and ")}`,
  );
  return `The admin ${parts.join(" and ")}`;
}
