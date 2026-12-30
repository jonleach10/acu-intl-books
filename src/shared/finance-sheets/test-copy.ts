// The wall between a test copy and production's finance sheets. A test copy's list is typed by hand, and the installed app
// has no config.json to know production's sheets by, so where a sheet is in Drive says what it is, whatever it is named:
//
// - A test copy's are in the test folder, `{year folder}/{Test folder}`, where every test receipt goes too. Production's
//   sheets are never in it.
// - In My Drive mode they are in the demo's own folder, at the top of the signed-in account's My Drive. Production's are on
//   its shared drive.
//
// Only a sheet found there is opened. Any other, and one Drive says nothing of, may be production's. This only reads.

import { type Config, templatePattern } from "../config";
import { PlainError } from "../plain-error";
import type { DrivePorts } from "../ports";

type Places = Pick<Config, "myDriveFolderName" | "testDriveFolder" | "yearFolderTemplate">;

/** `name`: the sheet in words, such as "The finance sheet for 2027". */
export const notInTestFolder = (name: string): string =>
  `${name} isn't in the test folder, so it may be production's. The app opened nothing. Call support.`;
export const notChecked = (name: string): string =>
  `The app couldn't check in Google Drive that ${name.replace(/^The/, "the")} is a test copy, so it opened nothing. ` +
  "Try again, and call support if it keeps happening.";

/** Throws, in words a screen may show, unless Drive says that this finance sheet is a test copy's. */
export async function checkTestCopy(
  openDrive: () => Promise<Pick<DrivePorts, "driveId" | "getFile">>,
  sheet: { id: string; name: string },
  places: Places,
): Promise<void> {
  let folders: string[] | null;
  try {
    folders = await foldersAbove(await openDrive(), sheet.id);
  } catch (cause) {
    throw new PlainError(notChecked(sheet.name), { cause });
  }
  if (folders === null || !isTestPlace(folders, places)) throw new PlainError(notInTestFolder(sheet.name));
}

function isTestPlace([year, test]: readonly string[], places: Places): boolean {
  if (places.myDriveFolderName !== undefined) return true;
  // Blank templates and folders prove nothing: the installed app has them until its Settings can be read.
  if (!places.testDriveFolder || !places.yearFolderTemplate) return false;
  return year !== undefined && templatePattern(places.yearFolderTemplate).test(year) && test === places.testDriveFolder;
}

/** The names of the folders a file is in, from the drive's root down; null when they don't lead to this root. */
async function foldersAbove(drive: Pick<DrivePorts, "driveId" | "getFile">, fileId: string): Promise<string[] | null> {
  const names: string[] = [];
  let at = fileId;
  while (at !== drive.driveId) {
    const { name, parents } = await drive.getFile(at);
    if (at !== fileId) names.unshift(name);
    const parent = parents?.[0];
    if (parent === undefined) return null;
    at = parent;
  }
  return names;
}
