// Which receipt a combined file was made of: its first page's file ID, on the combined file. A line that points at the file
// then says which scans belong to it, when a run broke off before it moved them. This is the only place that knows how it
// is stored.

import type { DriveFile, UploadOptions } from "../../shared/google/drive";
import type { DrivePorts } from "../../shared/ports";
import type { ManifestEntry } from "./manifest";
import type { LoadedScans, ReadBy } from "./scans";
import { changesTo, NOTHING_STORED } from "./stored-scan";

const TAG = "mergedFrom";

/**
 * What a combined file is uploaded with: its first page's reading, as one of the combined file's own content, which page
 * that is, and that it isn't a scan itself. What was decided about that page, such as how many follow it, isn't true of
 * the combined file. `by`: who made a reading that is newer than the load.
 */
export async function combinedCarries(
  drive: Pick<DrivePorts, "generateIds">,
  loaded: LoadedScans,
  { fileId: firstPage, localPath, read }: ManifestEntry,
  { md5, folder }: { md5: string; folder: readonly string[] },
  by: ReadBy = new Map(),
): Promise<Pick<UploadOptions, "id" | "properties" | "appProperties">> {
  const [id] = await drive.generateIds(1);
  if (id === undefined) throw new Error("Drive gave no ID");
  // Its ID for a name: the one it gets may be a scan's in the inbox, and a link names a scan by its name.
  loaded.manifest.entries.push({ fileId: id, driveName: id, md5, localPath, status: "new", read });
  const readBy = by.get(firstPage) ?? loaded.readBy.get(firstPage);
  const reading = await loaded.propertiesOf(id, folder, new Map(readBy === undefined ? [] : [[id, readBy]]));
  const isCombined = changesTo({ ...NOTHING_STORED, is: "combined" }, {});
  return { id, properties: { ...reading, ...isCombined }, appProperties: { [TAG]: firstPage } };
}

/** The combined files made of the receipt with this first page: more than one when a run was tried again. */
export async function combinedFilesOf(
  drive: Pick<DrivePorts, "findAnywhereByAppProperty">,
  firstPage: string,
): Promise<{ fileId: string; name: string }[]> {
  return (await drive.findAnywhereByAppProperty(TAG, firstPage)).map(({ id, name }) => ({ fileId: id, name }));
}

/** The same for every receipt at once, by its first page, from files listed already. */
export function combinedAmong(files: Iterable<DriveFile>): Map<string, { fileId: string }[]> {
  return Map.groupBy(
    [...files].flatMap(({ id: fileId, appProperties: { [TAG]: firstPage } }) =>
      firstPage === undefined ? [] : [{ fileId, firstPage }],
    ),
    (file) => file.firstPage,
  );
}

/** The first page of the receipt a combined file was made of, for a file read already; undefined for any other file. */
export const firstPageIn = ({ appProperties }: Pick<DriveFile, "appProperties">): string | undefined =>
  appProperties[TAG];

/** The first page of the receipt a combined file was made of; null for any other file, and for one that is gone. */
export async function firstPageOf(drive: Pick<DrivePorts, "getFile">, fileId: string): Promise<string | null> {
  try {
    return (await drive.getFile(fileId)).appProperties[TAG] ?? null;
  } catch (err) {
    const { status, code } = err as { status?: unknown; code?: unknown };
    if ([status, code].some((s) => String(s) === "404")) return null;
    throw err;
  }
}
