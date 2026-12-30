// The receipts inboxes a run reads. `inboxYears` (config.ts) is the rule for which years; here it is asked of
// Drive, and the inboxes are found and listed. Only looks: a missing inbox is never made.

import { inboxYears } from "../../shared/config";
import type { CalendarDate } from "../../shared/dates";
import type { DriveFile, SharedDrive } from "../../shared/google/drive";
import { findFolderPath } from "../amazon-receipts/upload";

type FolderPort = Pick<SharedDrive, "driveId" | "findFolder" | "createFolder">;

/** A year's inbox as folder names from the drive's root: `receiptsInboxPath`, with the program and target bound. */
export type InboxPathOf = (year: number) => string[];

export interface Inbox {
  id: string;
  files: DriveFile[];
}

function noInbox(path: readonly string[]): Error {
  return new Error(`No inbox folder at ${path.join(" / ")}`);
}

/**
 * The years `inboxYears` gives for the folders in Drive, newest first; throws when there is no inbox to read. Last
 * year's folder is looked for only when the rule would read it, so nothing in it can stop a run in April to December.
 * A year asked for is given alone, and `listInboxes` stops the run when its inbox isn't there.
 */
export async function findInboxYears(
  drive: FolderPort,
  pathOf: InboxPathOf,
  today: CalendarDate,
  asked?: number,
): Promise<number[]> {
  if (asked !== undefined) return [asked];
  const found = new Map<number, boolean>();
  for (;;) {
    // A year not looked for yet counts as there; the rule is asked again once it has been looked for.
    const years = inboxYears(today, (year) => found.get(year) ?? true);
    const next = years.find((year) => !found.has(year));
    if (next !== undefined) {
      found.set(next, (await findFolderPath(drive, pathOf(next), false)) !== null);
    } else if (years.length > 0) {
      return years;
    } else {
      throw noInbox(pathOf(today.year));
    }
  }
}

/** The paths whose folder is there, in the order given. */
export async function existingInboxes(
  drive: FolderPort,
  paths: readonly (readonly string[])[],
): Promise<(readonly string[])[]> {
  const there: (readonly string[])[] = [];
  for (const path of paths) if ((await findFolderPath(drive, path, false)) !== null) there.push(path);
  return there;
}

/** Each inbox and its files, in the order given; throws when one isn't there. */
export async function listInboxes(
  drive: FolderPort & Pick<SharedDrive, "listFiles">,
  paths: readonly (readonly string[])[],
): Promise<Inbox[]> {
  const inboxes: Inbox[] = [];
  for (const path of paths) {
    const id = await findFolderPath(drive, path, false);
    if (id === null) throw noInbox(path);
    inboxes.push({ id, files: await drive.listFiles(id) });
  }
  return inboxes;
}
