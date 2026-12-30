// What the reading step found, written on the Needs attention tab by the run that had it read. Every write is logged first,
// on the run's own ports.
//
// - A receipt whose item turns into another changes in one write, so it is never without one, and as a Change of its own,
//   so that reopening it undoes nothing else. So is each item that is only closed. The new items are one Change together,
//   written 50 at a time.
// - A run writes over nothing that a person typed. Such a line stays, and its receipt gets no second item beside it.
// - The plan was made from the tab as it was then. A line that is gone or closed by now is the next run's to look at, and
//   the others go on.
// - A run that breaks off between two writes leaves each receipt with its old item or its new one. The next run plans from
//   the tab as it is, and does the rest.
// - What is only closed goes last: it can be the item of a file equal to one that is just added, and one of the two has to
//   be on the list.

import type { SpreadsheetTarget } from "../../shared/config";
import { formatKey } from "../../shared/items/key";
import { addedNow, isTypedIn, type LineToWrite, newLine, type StoredLine } from "../../shared/items/line";
import { ItemLineRefused, ItemStore } from "../../shared/items/store";
import { localIso } from "../../shared/run-lock/record";
import { WriteRefused } from "../../shared/write-path/plan";
import type { LoggedPorts } from "../../shared/write-path/run";
import { type ReadingItemPlan, REPLACED } from "./reading-items";

export interface StoreItemsPorts {
  logged: Pick<LoggedPorts, "openSheets" | "under" | "refused" | "now">;
  /** The run lock's. Asked before each write. Once true, nothing more is written. */
  lockLost: () => boolean;
}

export interface StoredItemCounts {
  /** Receipts that had no open item before. */
  added: number;
  /** Receipts whose line somebody typed in, so it stays as it is. */
  leftOpen: number;
}

/** Each filled cell has a row in the log, sent in one request: a full inbox at once would be more than Google advises. */
const ADDED_AT_ONCE = 50;

export async function storeReadingItems(
  { logged, lockLost }: StoreItemsPorts,
  on: { tool: SpreadsheetTarget; runId: string },
  { raise, replaces, settle }: ReadingItemPlan,
): Promise<StoredItemCounts> {
  const leftOpen = new Set<string>();
  let added = 0;
  if (raise.length === 0 && settle.length === 0) return { added, leftOpen: 0 };

  const store = await ItemStore.open(logged, on.tool);
  const now = logged.now();
  const offset = -now.getTimezoneOffset();
  const closing = { at: localIso(now, offset), by: { run: on.runId } };
  const add = new Map(
    raise.map(({ label, ...item }): [string, LineToWrite] => [
      fileOf(item),
      { ...newLine(item, addedNow(now, offset)), label },
    ]),
  );
  /** Changes a receipt's lines, unless somebody typed in one of them. */
  const change = async (fileId: string, lines: readonly StoredLine[], write: () => Promise<void>): Promise<void> => {
    if (lines.some(isTypedIn)) return void leftOpen.add(fileId);
    try {
      await write();
    } catch (err) {
      if (err instanceof WriteRefused) leftOpen.add(fileId);
      else if (!(err instanceof ItemLineRefused)) throw err;
      else if (err.reason === "changed" || err.reason === "two alike") leftOpen.add(fileId);
    }
  };

  for (const [fileId, lines] of Map.groupBy(replaces, fileOf)) {
    if (lockLost()) break;
    const item = add.get(fileId)!;
    add.delete(fileId);
    await change(fileId, lines, () =>
      logged.under(`receipt ${fileId}`, REPLACED, (id) =>
        store.replace(lines, [item], { ...closing, how: REPLACED, change: id() }),
      ),
    );
  }
  const fresh = [...add.values()];
  for (let from = 0; from < fresh.length; from += ADDED_AT_ONCE) {
    if (lockLost()) break;
    const lines = fresh.slice(from, from + ADDED_AT_ONCE);
    const done = await logged.under("receipts on the list", "Receipts that wait for the admin", () => store.add(lines));
    added += done.added.length;
  }
  for (const { line, how } of settle) {
    if (lockLost()) break;
    await change(fileOf(line), [line], () =>
      logged.under(`item ${formatKey(line.key)}`, how, (id) => store.close([line], [], { ...closing, how }, id)),
    );
  }
  return { added, leftOpen: leftOpen.size };
}

const fileOf = ({ key: { subject } }: Pick<StoredLine, "key">): string =>
  subject.type === "file" ? subject.fileId : "";
