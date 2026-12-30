// The folder this Mac keeps problem reports in: logs/problem-reports/ in the installed app's home (paths.ts), and
// problem-reports/ under npm run app. An error's file holds real values, so the folder and each file saved are for this
// user only: a looser one is tightened, and another user's refused. A file is there whole or not at all and is never
// written over, and nothing is written or read when the folder, or the one it is in, is a link. Links further up are the
// Mac's own business. The app removes no report. Only Send to Support saves, and the folder is made then.

import { randomBytes } from "node:crypto";
import type { Stats } from "node:fs";
import * as nodeFs from "node:fs/promises";
import { dirname, join } from "node:path";
import { RUN_ID_SOURCE } from "../../shared/problem-report/report";

export interface ReportFiles {
  /**
   * Keeps a file: whole, or not at all when it throws. A file that is there already with this text stays as it is, so
   * a report sent twice is kept once; one with another text throws EEXIST. Any error may name the folder: log its code
   * alone.
   */
  save(name: string, text: string): Promise<void>;
  /** The names of the files kept, in any order: none before the first save. */
  names(): Promise<string[]>;
  /** A kept file's text, or null when there's none of this name. An error is as `save`'s. */
  read(name: string): Promise<string | null>;
}

/** The file calls it makes; a test gives some of its own. */
export type ReportFs = Pick<
  typeof nodeFs,
  "chmod" | "link" | "lstat" | "mkdir" | "open" | "readdir" | "readFile" | "rm"
>;

/** The code when the folder is another user's. A link or a file in its place is Node's ENOTDIR. */
export const NOT_OWNED = "EOWNER";

/** One of a report's files (reportFileNames): no other name is used here. */
const FILE_NAME = new RegExp(`^${RUN_ID_SOURCE}(?:-error|-tool|-sent)?\\.txt$`);

export function diskReportFiles(dir: string, fs: ReportFs = nodeFs): ReportFiles {
  /** The folder as it is, and null while there's none. Throws when it isn't the app's to use. Changes nothing. */
  const checkFolder = async (): Promise<Stats | null> => {
    let folder: Stats | null = null;
    // The one it is in too, the installed app's logs/. lstat: through a link, the error's text would go somewhere else.
    for (const path of [dirname(dir), dir]) {
      folder = await fs.lstat(path).catch((err: unknown) => {
        if (errorCode(err) === "ENOENT") return null;
        throw err;
      });
      if (folder === null) return null;
      if (!folder.isDirectory()) throw coded("ENOTDIR");
    }
    if (!isOurs(folder!)) throw coded(NOT_OWNED);
    return folder;
  };

  return {
    async save(name, text) {
      if (!FILE_NAME.test(name)) throw coded("EINVAL");
      const bytes = Buffer.from(text, "utf8");
      // Looked at before it is made too, so nothing is made where a link points.
      await checkFolder();
      await fs.mkdir(dir, { recursive: true, mode: 0o700 });
      const folder = await checkFolder();
      if (folder !== null && othersCan(folder)) await fs.chmod(dir, 0o700);
      // Written under another name first, then linked to its own: a crash leaves no half report under a report's name,
      // and link() refuses a name that is taken, where a rename would replace the file.
      const part = join(dir, `.${name}.${randomBytes(6).toString("hex")}.part`);
      try {
        const file = await fs.open(part, "wx", 0o600);
        try {
          await file.writeFile(bytes);
          await file.sync();
        } finally {
          await file.close();
        }
        await fs.link(part, join(dir, name)).catch(async (err: unknown) => {
          if (errorCode(err) !== "EEXIST" || !(await holds(fs, join(dir, name), bytes))) throw err;
        });
      } finally {
        await fs.rm(part, { force: true }).catch(() => undefined);
      }
    },

    async names() {
      if ((await checkFolder()) === null) return [];
      const entries = await fs.readdir(dir, { withFileTypes: true });
      return entries.filter((e) => e.isFile() && FILE_NAME.test(e.name)).map((e) => e.name);
    },

    async read(name) {
      if (!FILE_NAME.test(name)) throw coded("EINVAL");
      if ((await checkFolder()) === null) return null;
      const path = join(dir, name);
      const file = await fs.lstat(path).catch((err: unknown) => {
        if (errorCode(err) === "ENOENT") return null;
        throw err;
      });
      if (file === null) return null;
      // What it holds goes to Google Drive, so a link to some other file is never followed.
      if (!file.isFile() || !isOurs(file)) throw coded(NOT_OWNED);
      return fs.readFile(path, "utf8");
    },
  };
}

/** Whether the path is this user's file itself, not a link to one, with exactly these bytes: then it is made theirs alone. */
async function holds(fs: ReportFs, path: string, bytes: Buffer): Promise<boolean> {
  const file = await fs.lstat(path);
  if (!file.isFile() || !isOurs(file) || !(await fs.readFile(path)).equals(bytes)) return false;
  if (othersCan(file)) await fs.chmod(path, 0o600);
  return true;
}

const isOurs = (it: Stats): boolean => it.uid === process.getuid?.();
/** Whether anyone but its owner can read it, write in it or open it. */
const othersCan = (it: Stats): boolean => (it.mode & 0o077) !== 0;

/** A Node error's code, such as ENOSPC, or null. Its message names the path, so nothing else of it is ever shown. */
export function errorCode(err: unknown): string | null {
  const code = typeof err === "object" && err !== null ? (err as { code?: unknown }).code : undefined;
  return typeof code === "string" && /^E[A-Z0-9_]{1,30}$/.test(code) ? code : null;
}

function coded(code: string): Error {
  return Object.assign(new Error(`${code}: the problem reports' folder`), { code });
}
