// Where this Mac keeps the scans' PDFs and the text read from them. They are people's receipts, so the folder and each file
// are for this user only, as problem reports are, and closed again when somebody opened them. A link is never followed: the
// receipts would go, or come from, somewhere else.

import { randomBytes } from "node:crypto";
import { constants } from "node:fs";
import * as nodeFs from "node:fs/promises";
import { basename, dirname, join } from "node:path";

/** The file calls the scan store makes, and the reading of the scans. */
export interface ScanDisk {
  /** Null for a file that isn't there. */
  read(path: string): Promise<Uint8Array | null>;
  /**
   * Makes an empty file for a download or `write` to fill, beside `path`, and the folder. Gives the file's own path. What
   * a download that was cut off by a crash left there is removed.
   */
  make(path: string): Promise<string>;
  /** Fills a file that `make` made. */
  write(path: string, bytes: Uint8Array): Promise<void>;
  /** In one step, in the place of a file that has the name already. */
  rename(from: string, to: string): Promise<void>;
  /** Does nothing for a file that isn't there. */
  remove(path: string): Promise<void>;
}

const PART = /^\..+\.(\d+)-[0-9a-f]{12}\.part$/;
/** The downloads under way in this process, by path. */
const underWay = new Set<string>();

export const macScanDisk: ScanDisk = {
  async read(path) {
    let file: nodeFs.FileHandle;
    try {
      if (!(await isClosed(dirname(path)))) return null;
      file = await nodeFs.open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    } catch (err) {
      // ELOOP: a link.
      if (["ENOENT", "ELOOP"].includes(String((err as { code?: unknown } | null)?.code))) return null;
      throw err;
    }
    try {
      const stat = await file.stat();
      if (!stat.isFile()) return null;
      if ((stat.mode & 0o077) !== 0) await file.chmod(0o600);
      return await file.readFile();
    } finally {
      await file.close();
    }
  },
  async make(path) {
    const dir = dirname(path);
    await nodeFs.mkdir(dir, { recursive: true, mode: 0o700 });
    if (!(await isClosed(dir))) throw Object.assign(new Error("ENOTDIR: the receipts' folder"), { code: "ENOTDIR" });
    for (const name of await nodeFs.readdir(dir)) {
      const pid = Number(PART.exec(name)?.[1]);
      if (pid > 0 && !isUnderWay(join(dir, name), pid)) await nodeFs.rm(join(dir, name), { force: true });
    }
    const part = join(dir, `.${basename(path)}.${process.pid}-${randomBytes(6).toString("hex")}.part`);
    underWay.add(part);
    // A download into a file that is there keeps its rights.
    await (await nodeFs.open(part, "wx", 0o600)).close();
    return part;
  },
  write: (path, bytes) => nodeFs.writeFile(path, bytes),
  rename: (from, to) => nodeFs.rename(from, to),
  async remove(path) {
    await nodeFs.rm(path, { force: true });
    underWay.delete(path);
  },
};

/** Whether the folder is one itself, not a link to one. Then it is made this user's alone. */
async function isClosed(dir: string): Promise<boolean> {
  const folder = await nodeFs.lstat(dir);
  if (!folder.isDirectory()) return false;
  if ((folder.mode & 0o077) !== 0) await nodeFs.chmod(dir, 0o700);
  return true;
}

/** Whether a download still fills it: here, or in another process that runs. */
function isUnderWay(part: string, pid: number): boolean {
  if (pid === process.pid) return underWay.has(part);
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // Not allowed to signal it, so it runs.
    return (err as { code?: unknown } | null)?.code === "EPERM";
  }
}
