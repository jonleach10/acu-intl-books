// Which needs-attention lines a run adds and closes for one kind. Pure: it stamps no time and writes nothing. The caller
// adds each item as a `newLine` and fills in the closing cells of each line to close.

import { formatKey, type ItemKey } from "./key";
import { KINDS, type Kinds } from "./kinds";
import { type FoundItem, type ItemLine, newestByKey, stateOf, type StoredLine } from "./line";

/**
 * What the run looked at: every subject of the kind, or those the function says yes to. An item the run didn't look at isn't
 * gone, so a run that read one month, or only the files of a kind that also has bank lines, must say so.
 */
export type Checked = "everything" | ((key: ItemKey) => boolean);

export interface Found {
  /** Each item of the kind whose cause is there now. */
  items: readonly FoundItem[];
  checked: Checked;
}

export interface LinePlan {
  /** Items to add a line for, in the order found. */
  add: FoundItem[];
  /** Open lines to close: their cause is gone. In the tab's order. */
  close: StoredLine[];
}

/**
 * The newest line for a key decides. An item found gets a line when it has none, or when its newest is closed and not
 * dismissed. An item checked and not found closes, with every open line of its key. Dismissed items, unknown lines and
 * other kinds' lines are left alone, and so is an item with an open line whose Holds a later version wrote: that version
 * may look for a cause this one can't see, so only it closes the item.
 */
export function planLines(lines: readonly ItemLine[], kind: number, found: Found, kinds: Kinds = KINDS): LinePlan {
  if (!kinds.has(kind)) throw new Error(`No kind ${kind}`);
  const newest = newestByKey(lines, kinds);

  const add = new Map<string, FoundItem>();
  const there = new Set<string>();
  for (const item of found.items) {
    if (item.key.kind !== kind) throw new Error(`An item of kind ${item.key.kind} in a plan for kind ${kind}`);
    const key = formatKey(item.key, kinds);
    there.add(key);
    const last = newest.get(key);
    if (!add.has(key) && (last === undefined || stateOf(last) === "closed")) add.set(key, item);
  }

  const open = lines.filter(
    (line): line is StoredLine => line.known && line.key.kind === kind && stateOf(line) === "open",
  );
  const later = new Set(open.filter((l) => l.holds.state === "later").map((l) => formatKey(l.key, kinds)));
  const close = open.filter((line) => {
    const key = formatKey(line.key, kinds);
    if (there.has(key) || later.has(key) || stateOf(newest.get(key)!) !== "open") return false;
    return found.checked === "everything" || found.checked(line.key);
  });
  return { add: [...add.values()], close: close.sort((a, b) => a.row - b.row) };
}
