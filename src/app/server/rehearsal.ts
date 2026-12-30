// A rehearsal: the installed app on the demo world, for support to try an install, an update and a roll-back on their
// own Mac. Its release holds rehearsal.json, which names a folder in the test account's My Drive; that folder stands in
// for the shared drive. Without the file nothing here changes what the installed app does. Pure: main.ts reads the file.
//
// A rehearsal never meets the program's data. It has a home of its own, which its launcher's scripts name
// (scripts/release/rehearsal.ts), and starts in no other. And it opens only the demo world's tool spreadsheet: it
// refuses production's and the program's test copy's by their own Settings, each time it reads them.

import { posix } from "node:path";
import { APP_FOLDER } from "../../shared/app-name";
import { launchFromDataFolder, type Program } from "../../shared/program";
import { readSettings } from "../../shared/settings";
import type { CellInfo } from "../../shared/sheet-cells";
import { whoseByName } from "../../shared/tool-spreadsheet";

/** The name a rehearsal goes by: its home in Application Support, and its launcher in Applications. */
export const REHEARSAL_NAME = `${APP_FOLDER} Rehearsal`;

/** The file at the top of a rehearsal's release. No release to publish may hold one (scripts/release/check.ts). */
export const REHEARSAL_FILE = "rehearsal.json";

export function rehearsalText(myDriveFolderName: string): string {
  return `${JSON.stringify({ v: 1, myDriveFolderName }, null, 2)}\n`;
}

/** The demo folder's name. A file that doesn't give one throws: a rehearsal never starts as a release would. */
export function parseRehearsal(text: string): string {
  const { v, myDriveFolderName: folder } = objectIn(text);
  if (v !== 1 || typeof folder !== "string" || folder.trim() === "")
    throw new Error(`This is a rehearsal, and its ${REHEARSAL_FILE} names no demo folder, so it can't start.`);
  return folder;
}

function objectIn(text: string): { v?: unknown; myDriveFolderName?: unknown } {
  try {
    return (JSON.parse(text) as object | null) ?? {};
  } catch {
    return {};
  }
}

/**
 * The installed app's launch program in this home. `rehearsal` is its release's rehearsal.json, or null in a release,
 * whose program names nothing: Settings name it all.
 */
export function installedProgram(home: string, rehearsal: string | null): Program {
  if (rehearsal === null) return launchFromDataFolder(null);
  const folder = parseRehearsal(rehearsal);
  if (posix.basename(home) !== REHEARSAL_NAME)
    throw new Error(`This is a rehearsal, so it starts only in its own folder, ${REHEARSAL_NAME}.`);
  return launchFromDataFolder(null, folder);
}

const ONLY_DEMO = "A rehearsal opens only the demo world's.";

/**
 * Why a rehearsal must not use the tool spreadsheet of this name and Settings, or null. `settings` is its Settings
 * tab's cells, null when it has none. Production's have no Test folder, and the program's test copy names its shared
 * drive; the demo world has a Test folder and no shared drive. Settings that say neither give null, and the app's own
 * check of them says what is missing.
 */
export function notTheDemoWorlds(name: string, settings: readonly (readonly CellInfo[])[] | null): string | null {
  const productions = (by: string): string =>
    `This is a rehearsal, and that is production's tool spreadsheet, going by ${by}. ${ONLY_DEMO}`;
  if (whoseByName(name) === "production") return productions("its name");
  const { testFolder, sharedDrive } = settings === null ? {} : readSettings(settings).values;
  if (testFolder === null) return productions("its Settings, which have no Test folder");
  if (sharedDrive)
    return `This is a rehearsal, and that tool spreadsheet's Settings name a shared drive, so it is the program's. ${ONLY_DEMO}`;
  return null;
}
