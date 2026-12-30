// A bank import's Why in the log: it names the export and the import's `Imported at`, the time its record's lines hold,
// so a stopped import can be found later. Its form is kept: a log row can't be changed, and the first imports logged
// only `IMPORT_WHY`. Here, not beside the importer, because undo and the Runs screen's history show a Why too. Pure.

import { scrubBankIds } from "../bank-ids";

/** What every import's Why starts with, and the first imports' whole Why. */
export const IMPORT_WHY = "Imported from the bank export";

const IMPORTED_AT = ", Imported at ";
/** The record's `Imported at`, as `ledgerRowCells` writes it: `Date.toISOString()`. */
const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

/**
 * The import's Change Why: `Imported from the bank export <masked name>, Imported at <ISO>`. The name is scrubbed as the
 * log scrubs it, so one holding a long number isn't changed there, and its rows aren't marked `Masked` for it.
 */
export function importWhy(source: string, importedAt: Date): string {
  return `${IMPORT_WHY} ${scrubBankIds(source)}${IMPORTED_AT}${importedAt.toISOString()}`;
}

/**
 * An import's Why read back. `unnamed`: `IMPORT_WHY` alone, as the first imports logged it. `lost`: more than that, with
 * no time that can be read. No version logs that, so someone changed the log.
 */
export type ImportWhy = { kind: "named"; source: string; importedAt: string } | { kind: "unnamed" } | { kind: "lost" };

/** What an import's Why names; null when the Why isn't an import's. The last `, Imported at ` counts. */
export function readImportWhy(why: string): ImportWhy | null {
  if (!why.startsWith(IMPORT_WHY)) return null;
  const rest = why.slice(IMPORT_WHY.length);
  const at = rest.lastIndexOf(IMPORTED_AT);
  if (rest.trim() === "") return { kind: "unnamed" };
  if (!rest.startsWith(" ") || at < 1) return { kind: "lost" };
  const source = rest.slice(1, at);
  const importedAt = rest.slice(at + IMPORTED_AT.length);
  if (source === "" || !ISO_TIME.test(importedAt)) return { kind: "lost" };
  return { kind: "named", source, importedAt };
}

/** The Why of the record lines added for an import that had stopped. `source` and `importedAt` are its own, as its Why has them. */
export function finishedWhy(source: string, importedAt: string): string {
  return `Finished a stopped import: ${source}${IMPORTED_AT}${importedAt}`;
}

/**
 * The Why of the row that lets go of a stopped import's rows for one month tab, once the sheet showed that none of them
 * landed. The check for a stopped import reads it back, so its form is kept too.
 */
export function neverLandedWhy(tab: string, source: string, importedAt: string): string {
  return `A stopped import's rows never reached ${tab}: ${source}${IMPORTED_AT}${importedAt}`;
}

const NEVER_LANDED = /^A stopped import's rows never reached (.+?): .+, Imported at (\S+)$/;

/** The month tab and the import that a `neverLandedWhy` names; null for any other Why, or one whose time was changed. */
export function readNeverLandedWhy(why: string): { tab: string; importedAt: string } | null {
  const [, tab, importedAt] = NEVER_LANDED.exec(why) ?? [];
  return tab === undefined || importedAt === undefined || !ISO_TIME.test(importedAt) ? null : { tab, importedAt };
}

const FINISH_WORDS = /^(Finished a stopped import|A stopped import's rows never reached .+?): .+, Imported at \S+$/;

/** What finishing a stopped import did, in words, from either of its Whys; null for any other Why. */
export function finishWords(why: string): string | null {
  return FINISH_WORDS.exec(why)?.[1] ?? null;
}

/** A Why as a person reads it: an import's or a finish's without its file name and time; any other as it is. */
export function shownWhy(why: string): string {
  return readImportWhy(why) === null ? (finishWords(why) ?? why) : IMPORT_WHY;
}
