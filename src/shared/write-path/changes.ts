// The change a write joins. A run can tie a filing's cells and files to one key with
// `assign`, or every write in a body with `under`; each key is one Change. A write with no key follows the default rule:
// one Change per call, or the run's `change(why, …)` group. A Change is numbered only when its first row is logged,
// so numbers rise in the order Changes first reach the log, and a refused write uses none.

import type { LogEntry } from "../log/format";
import type { Overwrite } from "./plan";

/** What a write changes, to find the key it was assigned to. `row` is 0-based, as `writeCells` takes it. */
export interface ChangeTarget {
  cell?: { tab: string; row: number };
  fileId?: string;
}

/** The change a write joins. `id()` numbers it on first call: call it only when the write's rows are logged. */
export interface PendingChange {
  why: string;
  /** The Change it takes back, which every row it logs names. Only an undo's has one. */
  undoes?: string;
  id(): string;
}

/** What the logged Drive, Gmail and Sheets need from the run's log. */
export interface PathLog {
  change(target?: ChangeTarget): PendingChange;
  base(): Pick<LogEntry, "time" | "offsetMinutes" | "run" | "person" | "via" | "version">;
  append(entries: readonly LogEntry[]): Promise<void>;
}

/** The cells and files a key's Change holds. */
export interface Assigned {
  cells?: readonly { tab: string; row: number }[];
  files?: readonly string[];
}

/**
 * The part of the logged ports a run function uses to group its writes. `LoggedPorts` is one; a dry run or a run
 * that isn't logged gets `NO_KEYS`, which groups nothing.
 */
export interface ChangeKeys {
  assign(key: string, why: string, what: Assigned): void;
  /**
   * Every write `body` makes joins `key`'s Change. With an overwrite, those writes may change the filled cells it
   * names while each still shows the text it names (support's repair); without, a filled cell is refused. `body` gets the
   * Change's ID; "" when nothing is logged.
   */
  under<T>(key: string, why: string, body: (changeId: () => string) => Promise<T>, overwrite?: Overwrite): Promise<T>;
}

export const NO_KEYS: ChangeKeys = {
  assign: () => {},
  under: (_key, _why, body) => body(() => ""),
};
