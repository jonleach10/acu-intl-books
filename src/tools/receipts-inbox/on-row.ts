// Pure: the receipts that are on their row already while a scan of theirs is still in the inbox, because the run that wrote
// the row couldn't move it. Only the move is left to do: matched again, such a receipt could go on a second row. Only the
// app's step asks for them.
//
// A person can link a scan in the inbox by hand too, perhaps to the wrong row, and moving a scan renames it. So a link by
// itself is no reason to move anything.

import { type LeftOnRow, type ManifestEntry, readingOf } from "./manifest";
import type { InboxSheetRow } from "./rows";

export interface OnItsRow {
  /** Its main scan. */
  entry: ManifestEntry;
  /** Its scans still in the inbox, in page order. */
  left: ManifestEntry[];
  /** The combined file its row points at; null for one scan, which its row points at itself. */
  combined: { fileId: string; name: string } | null;
  /** The rows that point at it: one, unless a person made more. */
  rows: InboxSheetRow[];
  /** A run says that it left the scans there. When false, one that ended before it could say so may have. */
  isLeftByRun: boolean;
}

export const namesRow = (target: { tab: string; row: number }, row: InboxSheetRow): boolean =>
  row.tab === target.tab && row.rowIndex === target.row - 1;

/**
 * Whether the row can be the one a run left a receipt on. Its number can change, so its date and amount tell: a run's word
 * for one row is none for another that a person linked since.
 */
export const isRowLeftOn = (row: InboxSheetRow, { date, amount }: Pick<LeftOnRow, "date" | "amount">): boolean =>
  row.dateText === date && row.amountText === amount;

/**
 * A run that couldn't move a scan writes on its entry which row it is on (`left`), and on a group's main scan which combined
 * file the row points at. One scan with nothing written on it counts too when one row alone points at it, no other is named
 * for it, and `couldHaveFiled` says that a run could have put it there. The rest of the run looks after any other, a scan
 * set aside and one with no reading to name it by.
 */
export function receiptsOnTheirRow(
  entries: readonly ManifestEntry[],
  rows: readonly InboxSheetRow[],
  isInInbox: (fileId: string) => boolean,
  couldHaveFiled: (entry: ManifestEntry, row: InboxSheetRow) => boolean,
): OnItsRow[] {
  const byName = new Map(entries.map((e) => [e.driveName, e]));
  const parts = new Set(entries.flatMap((e) => e.parts ?? []));
  const pointing = new Map<string, InboxSheetRow[]>();
  for (const row of rows)
    if (row.receiptFileId !== null) pointing.set(row.receiptFileId, [...(pointing.get(row.receiptFileId) ?? []), row]);

  return entries.flatMap((entry): OnItsRow[] => {
    const { duplicateOf, discarded, onSheet, personalCard, target } = entry;
    if ([duplicateOf, discarded, onSheet, personalCard].some((mark) => mark !== undefined)) return [];
    if (parts.has(entry.driveName) || (entry.status === "new" && !isInInbox(entry.fileId))) return [];
    const pages = [entry, ...(entry.parts ?? []).map((name) => byName.get(name)!)];
    const left = pages.filter((p) => p.status === "new" && isInInbox(p.fileId));
    if (left.length === 0 || left.some((p) => readingOf(p) === null)) return [];

    const combined = entry.parts ? (entry.left?.merged ?? entry.filed?.merged ?? null) : null;
    if (entry.parts && combined === null) return [];
    const its = pointing.get(combined?.fileId ?? entry.fileId) ?? [];
    const [row] = its;
    if (row === undefined) return [];
    const isLeftByRun = left.every((p) => p.left !== undefined && its.some((r) => isRowLeftOn(r, p.left!)));
    const mayBeLeft = (): boolean =>
      combined === null &&
      its.length === 1 &&
      (target === undefined || namesRow(target, row)) &&
      couldHaveFiled(entry, row);
    return isLeftByRun || mayBeLeft() ? [{ entry, left, combined, rows: its, isLeftByRun }] : [];
  });
}
