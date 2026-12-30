// Support's repair of a month tab. A repair exists to change filled cells, so it may overwrite them, and
// the path takes it as it takes the admin's own choice: each filled cell the repair
// changes is named with the text the repair planned against, and a cell that no longer shows that text is refused
// as changed since you looked. Every fix is logged with its old value. The repair itself isn't in this repo, and nothing
// here may build one: a structural test fails if any other module imports this one as a value.

import type { SeenCell } from "./admin-overwrite";

declare const SUPPORT: unique symbol;

export interface SupportRepair {
  readonly [SUPPORT]: true;
  /** The filled cells the repair changes, each with the text it planned against. */
  readonly cells: readonly SeenCell[];
}

export function supportRepair(cells: readonly SeenCell[]): SupportRepair {
  return { cells } as unknown as SupportRepair;
}
