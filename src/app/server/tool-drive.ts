// What the app checks about the drive its log is on. Drive finds the tool spreadsheet, and so its folder, by ID from any
// drive, but a search for a log looks on the drive Settings name alone. On another drive the year's log looks missing,
// and a run would make a second one of the same name; with two, no run can take either.

import { SameNameError, SharedDriveNameError } from "../../shared/google-errors";
import { PlainError } from "../../shared/plain-error";
import type { DrivePorts, Ports } from "../../shared/ports";

/** Settings' Shared drive names a drive the tool spreadsheet isn't on: a setting to fix, worded as settingsErrors' are. */
export const NOT_ON_THIS_DRIVE = "Shared drive: the tool spreadsheet isn't on this drive.";

/**
 * What to fix when the drive these ports open isn't the tool spreadsheet's own, or null. It asks Drive which drive the
 * file is on, so it doesn't rest on how Drive answers a search of one drive for a folder on another. A name that finds
 * no drive is null: a run then stops at opening it, before it writes, and says so itself. Any other failure throws, so
 * a drive that couldn't be checked is never taken for the right one.
 */
export async function sharedDriveToFix(ports: Pick<Ports, "openDrive">, toolId: string): Promise<string | null> {
  let drive: DrivePorts;
  try {
    drive = await ports.openDrive();
  } catch (err) {
    if (err instanceof SharedDriveNameError) return null;
    throw err;
  }
  return (await drive.driveOf(toolId)) === drive.driveId ? null : NOT_ON_THIS_DRIVE;
}

/**
 * The ports for one click, on which the drive is looked up by its name once however often it is opened. Never for longer:
 * Settings can name another one by the next click. A look-up that failed isn't kept.
 */
export function openingDriveOnce(ports: Ports): Ports {
  let opened: Promise<DrivePorts> | null = null;
  return {
    ...ports,
    openDrive: () =>
      (opened ??= ports.openDrive().catch((err: unknown) => {
        opened = null;
        throw err;
      })),
  };
}

/** Two logs have the year's name. */
export class TwoLogsError extends PlainError {}

/**
 * Opens the log with `open`, and says in the admin's words when two logs have the year's name. The tools never delete,
 * so support removes one by hand. The command-line tools keep the error's own words.
 */
export async function namingTwoLogs<T>(ports: Pick<Ports, "openDrive">, open: () => Promise<T>): Promise<T> {
  try {
    return await open();
  } catch (err) {
    if (!(err instanceof SameNameError)) throw err;
    const folder = await (await ports.openDrive()).getFile(err.folderId);
    throw new TwoLogsError(
      `The folder "${folder.name}" holds more than one log named "${err.fileName}". ` +
        "Support has to remove one before a run can start.",
      { cause: err },
    );
  }
}
