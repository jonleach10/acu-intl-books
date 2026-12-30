// Equal files among the receipts, by the checksum Drive gives: of those that are open, one is a receipt on the list, and one
// that is equal to a settled file is none. Pure, and nothing of it is stored: each look works it out again, so a receipt
// whose equal is taken off its line is back by itself.
//
// A receipt that nobody would be shown is lost, so what isn't sure is shown. Two scans of one receipt aren't equal files.

import type { OpenReceipt } from "./known-receipts";
import type { LoadedScans, ScansInput } from "./scans";

/**
 * The contents, as checksums, of a year's files that need nobody any more: on a line of the sheet, or set aside, but for
 * the copies.
 */
export function settledContent({ files, rows, cash }: Pick<ScansInput, "files" | "rows" | "cash">): Set<string> {
  const onLine = new Set([...rows, ...cash].map((line) => line.receiptFileId));
  return new Set(
    files.flatMap(({ fileId, md5, mergedInto, folder, decisions }) => {
      const isOnLine = onLine.has(fileId) || (mergedInto !== null && onLine.has(mergedInto));
      const isSetAside =
        folder === "personal-cards" ||
        folder === "not-business" ||
        (folder === "inbox" && (decisions.discarded ?? decisions.personalCard) !== undefined);
      return md5 !== null && (isOnLine || isSetAside) ? [md5] : [];
    }),
  );
}

/**
 * The contents of the copies that need nobody any more. A copy counts only while the receipt it is a copy of is there, with
 * content of its own: of two with the same content, only the one kept says whether it is on a line. `files` are every open
 * year's: the one kept goes to another year's folder when it is filed on a line of that year.
 */
function settledCopies(files: LoadedScans["files"]): string[] {
  return [...files].flatMap(([fileId, { md5, folder, decisions }]) => {
    if (md5 === null || decisions.duplicateOf === undefined || folder === "month") return [];
    // What it copies may be set aside as a copy since. Two that are copies of each other lead to none that is kept.
    const passed = new Set([fileId]);
    let keptId = decisions.duplicateOf;
    let kept = files.get(keptId);
    while (kept?.decisions.duplicateOf !== undefined && !passed.has(keptId)) {
      passed.add(keptId);
      keptId = kept.decisions.duplicateOf;
      kept = files.get(keptId);
    }
    return kept !== undefined && !passed.has(keptId) && kept.md5 !== null && kept.md5 !== md5 ? [md5] : [];
  });
}

/**
 * The open receipts less those that are the same file as a settled one or as another open one. Give it those of every open
 * year together, and each year's load. Of equal ones the first that came in stays, or one that somebody decided something
 * about, so every Mac keeps the same. One that is decided about, has several pages or has a note is never left out.
 *
 * `onList` has the receipts with an open item, by file ID. One of those goes before any that has none, which nobody would
 * be shown yet. A run gives none: it gives the one that stays its item, and closes the others'.
 */
export function withoutCopies(
  open: readonly OpenReceipt[],
  loads: readonly Pick<LoadedScans, "notes" | "named" | "settled" | "files" | "cameIn">[],
  onList: ReadonlySet<string> = new Set(),
): { receipts: OpenReceipt[]; copies: OpenReceipt[] } {
  const isDecided = ({ entry, notLines }: OpenReceipt): boolean =>
    entry.mdr === true || notLines !== undefined || loads.some((l) => l.named.has(entry.fileId));
  // One whose time isn't known comes after the others.
  const timeOf = ({ entry }: OpenReceipt): number =>
    loads.flatMap((l) => l.cameIn.get(entry.fileId) ?? [])[0] ?? Number.MAX_SAFE_INTEGER;
  const isListed = ({ entry }: OpenReceipt): boolean => onList.has(entry.fileId);
  const inOrder = (a: OpenReceipt, b: OpenReceipt): number =>
    Number(isListed(b)) - Number(isListed(a)) ||
    Number(isDecided(b)) - Number(isDecided(a)) ||
    timeOf(a) - timeOf(b) ||
    (a.entry.fileId < b.entry.fileId ? -1 : 1);

  const noted = new Set(loads.flatMap((l) => l.notes.map((n) => n.fileId)));
  const whole = open.filter(({ entry, pages }) => pages.length === 1 && !noted.has(entry.fileId));
  const copied = settledCopies(new Map(loads.flatMap((l) => [...l.files])));
  const seen = new Set([...loads.flatMap((l) => [...l.settled]), ...copied]);
  const copies = new Set<OpenReceipt>();
  for (const receipt of whole.sort(inOrder)) {
    if (seen.has(receipt.entry.md5) && !isDecided(receipt)) copies.add(receipt);
    seen.add(receipt.entry.md5);
  }
  return { receipts: open.filter((r) => !copies.has(r)), copies: [...copies] };
}
