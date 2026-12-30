// Where the guard finds the real files: three folders, named in one file in the home folder, written once for each Mac and
// good for every clone and worktree there. A setting stands in for a folder of the file's, for tests. There is no default
// for any of them. A folder nobody named, one named blank or in part, or one that isn't there stops the check and says
// which: with fewer files read, fewer names would be checked, and nothing would say so.

import { isAbsolute } from "node:path";

export interface Folders {
  /** The checkout that holds the program's config.json, config/ and downloads/. */
  realData: string;
  /** The folder of the bank's CSV exports. */
  bankExports: string;
  /** Support's control folder, where the optional names file is. */
  control: string;
}

/** The file, under the home folder. */
export const FOLDERS_FILE = ".config/acu-intl-books/guard.json";

const KEYS = ["realData", "bankExports", "control"] as const satisfies readonly (keyof Folders)[];

const SETTINGS: Readonly<Record<keyof Folders, string>> = {
  realData: "GUARD_REAL_DATA_DIR",
  bankExports: "GUARD_BANK_EXPORTS_DIR",
  control: "GUARD_CONTROL_DIR",
};

/** What to write in which file. The paths are made up. */
const HOW = [
  `Write ~/${FOLDERS_FILE}, once for each Mac, with the whole path of each folder:`,
  "{",
  '  "realData": "/Users/you/books",',
  '  "bankExports": "/Users/you/bank-exports",',
  '  "control": "/Users/you/books-control"',
  "}",
  "realData is the checkout that holds config.json, config/ and downloads/. bankExports holds the bank's CSV exports.",
  "control holds the optional names file, real-data-terms.txt.",
  "A clone with none of the real files sets GUARD_SHAPES_ONLY=1 instead: the git hooks and the gh check then look for",
  "shapes only. npm run guard takes --shapes-only. A release always needs the files.",
].join("\n");

export interface FolderPorts {
  /** The file's text; null when there is no such file. Throws when it's there and can't be read. */
  readFile(): string | null;
  isFolder(path: string): boolean;
}

/** The three folders. Throws, naming each setting or key that is wrong and never a path, unless all three are there. */
export function foldersFrom(env: Readonly<Record<string, string | undefined>>, ports: FolderPorts): Folders {
  const problems: string[] = [];
  const checked = (name: string, value: unknown): string => {
    if (typeof value !== "string" || value.trim() === "") problems.push(`${name} names no folder.`);
    else if (!isAbsolute(value)) problems.push(`${name} isn't a whole path, from / on.`);
    else if (!ports.isFolder(value)) problems.push(`${name} names a folder that isn't there.`);
    else return value;
    return "";
  };
  // The file isn't read when no folder is left for it to name.
  const file = KEYS.every((key) => env[SETTINGS[key]] !== undefined) ? {} : fileIn(ports);
  const folder = (key: keyof Folders): string => {
    const set = env[SETTINGS[key]];
    return set === undefined ? checked(`"${key}" in ~/${FOLDERS_FILE}`, file[key]) : checked(SETTINGS[key], set);
  };
  const folders = { realData: folder("realData"), bankExports: folder("bankExports"), control: folder("control") };
  if (problems.length > 0) refuse(problems.join(" "));
  return folders;
}

function fileIn(ports: FolderPorts): Record<string, unknown> {
  let text: string | null = null;
  try {
    text = ports.readFile();
  } catch {
    refuse(`~/${FOLDERS_FILE} can't be read.`);
  }
  if (text === null) return refuse("Nothing says where they are.");
  try {
    const value: unknown = JSON.parse(text);
    if (typeof value === "object" && value !== null && !Array.isArray(value)) return value as Record<string, unknown>;
  } catch {
    // Its own words could quote a path.
  }
  return refuse(`~/${FOLDERS_FILE} isn't a JSON object.`);
}

function refuse(why: string): never {
  throw new Error(`The guard can't find the real files, so nothing passes. ${why}\n${HOW}`);
}
