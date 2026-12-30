// The admin's own choice to change filled cells. Only the app's request handlers
// build one, from what the admin saw on screen: a structural test fails if any module under src/tools/ imports
// this one, so no tool can change a filled cell by itself.

import type { CellInfo } from "../sheet-cells";

declare const ADMIN: unique symbol;

/** A cell the admin chose to change, or one that says the change is still in the right place, and what it showed them. */
export interface SeenCell {
  tab: string;
  /** 0-based, as the write's row and column. */
  row: number;
  col: number;
  /** The cell's text as the admin saw it. */
  seen: string;
  /**
   * Set on a cell seen empty that the change fills. The write path then refuses it when it holds anything by the write:
   * the start of the very text the change writes, or a formula or a number that shows nothing.
   */
  holdsNothing?: true;
  /**
   * Set on a cell the change doesn't write, which says that it is still in the right place: the write path compares it
   * before a write to its tab, and refuses when it shows something else. A `logged` one also goes in the log of a batch
   * there, old and new the same: undo finds the row by it, and keeps the change when it says something else by then.
   */
  stays?: "compared" | "logged";
  /**
   * The date, vendor and amount of the cell's Cash line. A person adds lines above, and another line then has the row and
   * may show the same text in the cell, so the write path refuses the cell unless its row shows these too, and no other.
   */
  line?: readonly CellInfo[];
}

export interface AdminOverwrite {
  readonly [ADMIN]: true;
  readonly cells: readonly SeenCell[];
}

export function adminOverwrite(cells: readonly SeenCell[]): AdminOverwrite {
  return { cells } as unknown as AdminOverwrite;
}
