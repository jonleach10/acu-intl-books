// The batch scans that wait to be split, and what their pages are called. Pure: the caller lists the inbox's parent
// folder, and gives the marks that tell a batch that is split already, and a page, from a new one.

import type { DriveFile } from "../../shared/google/drive";
import type { SplitMarks } from "./split";

const PDF = "application/pdf";
/** How much of the file ID goes in a page's name. An ID in Drive's present form starts with a 1 and differs from there. */
const ID_CHARACTERS = 8;

/** One order on every Mac, whatever its language, with a number in a name read as a number: "Scan 9" before "Scan 10". */
const byName = new Intl.Collator("en", { numeric: true });

const stem = (name: string): string => name.replace(/\.pdf$/i, "");

/**
 * The batches in the inbox's parent folder that aren't split yet, oldest name first. One whose content was replaced
 * since it was split is new again. A file that isn't a PDF isn't a batch, nor is a page that somebody moved there.
 */
export function newBatches(files: readonly DriveFile[], marks: Pick<SplitMarks, "pageOf" | "splitAt">): DriveFile[] {
  const isNew = ({ md5Checksum, properties = {} }: DriveFile): boolean =>
    marks.pageOf(properties) === null && marks.splitAt(properties) !== md5Checksum;
  return files
    .filter((f) => f.mimeType === PDF && isNew(f))
    .sort((a, b) => byName.compare(stem(a.name), stem(b.name)) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/**
 * What a batch's pages are called, less their numbers: `runSplit`'s `pagesAs`. Scanners use a name again, so it holds
 * the start of the file ID. Two files of one name whose IDs start alike would share it: the second one's split then
 * stops before an upload while the first one's pages still have their names.
 */
export function batchPagesName(name: string, fileId: string): string {
  return `${stem(name)} ${fileId.slice(0, ID_CHARACTERS)}`;
}
