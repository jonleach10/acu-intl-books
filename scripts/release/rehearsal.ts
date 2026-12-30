// What makes a build a rehearsal (#506): its own names in the launcher's scripts, and a made-up version. Pure:
// archive.ts reads and writes the files.
//
// A rehearsal runs the launcher's own scripts, with their names changed. The app's folder name (its home in Application
// Support, and its launcher in Applications): a rehearsal is installed beside the real app and never touches it. The
// name its notices show. And the names it asks a releases address for, release.json and the archive: neither can take
// the other's release, wherever its scripts are pointed, and a script pointed at the wrong place stops at its first
// request, with nothing downloaded and no release changed. The scripts a release carries aren't changed for this.

import { REHEARSAL_NAME } from "../../src/app/server/rehearsal";
import { APP_FOLDER, APP_ID, APP_NAME } from "../../src/shared/app-name";
import type { TermIndex } from "../guard/lists";
import { type ChangesEntry, compareVersions } from "./notes";

/** What a rehearsal is built with, beside the commit. */
export interface RehearsalBuild {
  /** The test account's own OAuth client, as its file's text. */
  oauthClient: string;
  /** The demo world's folder, at the top of the test account's My Drive. */
  myDriveFolderName: string;
  /** The version it goes by, with a made-up note, to rehearse an update; the commit's own when null. */
  as: string | null;
  /** The real-data lists its files are checked against, as a published release's are; null checks the shapes only. */
  lists: TermIndex | null;
}

/** The name a rehearsal's notices show. */
export const REHEARSAL_SHOWN = `${APP_NAME} Rehearsal`;
const ARCHIVE = `${APP_ID}-`;
const REHEARSAL_ARCHIVE = `${APP_ID}-rehearsal-`;
const LATEST = "/latest/download/release.json";
/** Where a rehearsal's scripts ask for the latest rehearsal's release.json, after the releases address. */
export const REHEARSAL_LATEST = "/latest/download/rehearsal-release.json";

export const archiveName = (version: string, rehearsal: boolean): string =>
  `${rehearsal ? REHEARSAL_ARCHIVE : ARCHIVE}${version}.tar.gz`;

/**
 * The launcher's files, and what each must hold for the change of names to separate a rehearsal from the real app: the
 * home, the launcher's place, release.json and the archive. A script that stops holding one, and so may take the name
 * from elsewhere, stops the build. `otherNames` finds a name that comes beside these.
 */
const NAMED: Readonly<Record<string, readonly string[]>> = {
  "install.sh": [
    `"$HOME/Library/Application Support/${APP_FOLDER}"`,
    `"$HOME/Applications/${APP_FOLDER}.app"`,
    `"$RELEASES${LATEST}"`,
    `/${ARCHIVE}$version.tar.gz`,
  ],
  "launch.sh": [`"$HOME/Library/Application Support/${APP_FOLDER}"`, `"$releases${LATEST}"`],
  "runtime.sh": [`/${ARCHIVE}$version.tar.gz`],
  "launcher.applescript": [`"${APP_FOLDER}"`],
};

/**
 * What a rehearsal's scripts may hold of these names: its own, and the variables only the launcher's tests set. The
 * name it shows is here too: without its apostrophe it is the folder's.
 */
const ITS_OWN = [
  REHEARSAL_LATEST,
  `/download/v$version/${REHEARSAL_ARCHIVE}$version.tar.gz`,
  REHEARSAL_ARCHIVE,
  REHEARSAL_NAME,
  /\bBOOKS_(?:RELEASES|NODE_DIST)\b/g,
];
/**
 * The one line of install.sh that says where releases come from by default: the app's public repo, or its placeholder.
 * The repo has the app's name, and a rehearsal may hold it there: what it asks that address for has a rehearsal's name,
 * which no release has, and --serve puts its own address in (serve.ts).
 */
export const RELEASES_LINE =
  /^( *RELEASES="\$\{BOOKS_RELEASES:-)https:\/\/github\.com\/[A-Za-z0-9-]+\/[A-Za-z0-9._-]+\/releases(\}")$/m;
/** Any word of the app's name, or an address after the releases one. */
const OTHER_NAMES = /acu|int(?:%27)?l|books|\blatest\/|\bdownload\/|\$\{?releases\}?\//i;

/**
 * The first line of a renamed script that still holds the real app's name, its folder's or a release's download, or
 * null. Whatever the spelling: what is a rehearsal's own is taken out, and then any one word is one too many, and so
 * is any other address after the releases one. Quotes, the name's apostrophe among them, and backslashes don't count.
 */
function otherNames(text: string): string | null {
  const bare = text.replace(/["'\\]/g, "");
  const left = ITS_OWN.reduce<string>((rest, own) => rest.replaceAll(own, " "), bare);
  return left.split("\n").find((line) => OTHER_NAMES.test(line)) ?? null;
}

/** The launcher's files by name, as a rehearsal carries them. Throws when one could still name the real app's. */
export function rehearsalLauncher(files: Readonly<Record<string, string>>): Record<string, string> {
  const refuse = (name: string, why: string): never => {
    throw new Error(
      `launcher/${name} ${why}, so a rehearsal might not stay apart from the real app. See scripts/release/rehearsal.ts.`,
    );
  };
  for (const [name, parts] of Object.entries(NAMED))
    for (const part of parts) if (!files[name]?.includes(part)) refuse(name, `doesn't hold ${part}`);
  return Object.fromEntries(
    Object.entries(files).map(([name, text]) => {
      const renamed = text
        .replaceAll(ARCHIVE, REHEARSAL_ARCHIVE)
        .replaceAll(LATEST, REHEARSAL_LATEST)
        .replaceAll(APP_FOLDER, REHEARSAL_NAME)
        .replaceAll(APP_NAME, REHEARSAL_SHOWN);
      // In install.sh alone, and there once: only its line is --serve's to fill in.
      const other = otherNames(name === "install.sh" ? renamed.replace(RELEASES_LINE, "") : renamed);
      if (other !== null)
        refuse(name, `names the real app or its release in a way this can't change (${other.trim()})`);
      return [name, renamed];
    }),
  );
}

/** package.json's or package-lock.json's text with another version, in both places the lock file has it. */
export function withVersion(json: string, version: string): string {
  const file = JSON.parse(json) as { version?: string; packages?: Record<string, { version?: string }> };
  file.version = version;
  const own = file.packages?.[""];
  if (own) own.version = version;
  return `${JSON.stringify(file, null, 2)}\n`;
}

/** The notes with a made-up entry for this version, newest first, as the app reads them after an update. */
export function withMadeUpEntry(entries: readonly ChangesEntry[], version: string): ChangesEntry[] {
  const madeUp = { version, notes: [`A made-up change, to rehearse the update to ${version}.`] };
  return [madeUp, ...entries.filter((e) => e.version !== version)].sort((a, b) =>
    compareVersions(b.version, a.version),
  );
}
