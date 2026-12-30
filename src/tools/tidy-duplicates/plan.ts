// The tidy-duplicates plan, pure: a duplicate scan in, the moves and the skipped groups out.
// No Google calls; the caller lists the folders and reads the cells.
//
// Only same-content groups (same MD5) are touched. In a group with exactly one linked copy, every
// unlinked copy is planned to move. A linked file is never planned. Spares (unlinked files that only
// share an amount and date with a row) are not copies of anything: they are listed for a person.

import type { DuplicateScan, Unlinked } from "../duplicate-scan/scan";

export interface PlannedMove {
  fileId: string;
  name: string;
  /** The month folder path the file leaves, as in the scan. */
  folder: string;
  /** The linked copy it duplicates, for the report. */
  keptName: string;
  keptFolder: string;
}

export type SkipReason = "no-linked-copy" | "several-linked-copies";

export interface SkippedGroup {
  md5: string;
  reason: SkipReason;
  copies: { name: string; folder: string; linked: boolean }[];
}

export interface TidyPlan {
  moves: PlannedMove[];
  skipped: SkippedGroup[];
  /** Unlinked files that share an amount and date with a row holding another receipt. Never moved. */
  spares: Unlinked[];
}

export function planTidy(scan: DuplicateScan): TidyPlan {
  const moves: PlannedMove[] = [];
  const skipped: SkippedGroup[] = [];
  const seen = new Set<string>();

  for (const group of scan.sameContent) {
    const linked = group.copies.filter((c) => c.linkedRows.length > 0);
    if (linked.length !== 1) {
      skipped.push({
        md5: group.md5,
        reason: linked.length === 0 ? "no-linked-copy" : "several-linked-copies",
        copies: group.copies.map((c) => ({ name: c.name, folder: c.folder, linked: c.linkedRows.length > 0 })),
      });
      continue;
    }
    const kept = linked[0]!;
    for (const c of group.copies) {
      if (c.linkedRows.length > 0 || seen.has(c.id)) continue;
      seen.add(c.id);
      moves.push({ fileId: c.id, name: c.name, folder: c.folder, keptName: kept.name, keptFolder: kept.folder });
    }
  }

  return { moves, skipped, spares: scan.unlinked.filter((u) => u.category === "spare") };
}
