// A receipt's scans out of the inbox into another folder, each under its own name (" (2)" when taken), with the
// file ID kept. `file` never moves a copy of a filed receipt or a personal-card receipt by itself: it lists them
// for a person, and this is the move a person's action makes: setting a receipt aside in the app (by-hand.ts). One
// Change per receipt, keyed by its first scan here. The caller marks the manifest.

import type { SharedDrive } from "../../shared/google/drive";
import type { ChangeKeys } from "../../shared/write-path/changes";
import { filesIn, findMonthFolders } from "../amazon-receipts/upload";
import { freeName } from "../tidy-duplicates/run";

export const COPY_WHY = "A copy of a receipt already on the sheet";
export const PERSONAL_WHY = "Paid with a personal card";

export type MoveOutDrive = Pick<
  SharedDrive,
  "driveId" | "findFolder" | "findFolders" | "createFolder" | "listFiles" | "moveFile"
>;

export interface MoveOutOptions {
  inboxId: string;
  /** The folder to move to, as a path of folder names from the drive's root; made when missing, the older one of two. */
  path: readonly string[];
  /**
   * The receipt's scans in the order to move them, each with the public properties its move sets, if any. `name`: the
   * file's own in Drive, as Drive gives it. The move writes it, so never an entry's `driveName`, which can be its file ID.
   * `from`: the folder it is in, when that isn't the inbox.
   */
  scans: readonly { fileId: string; name: string; properties?: Record<string, string>; from?: string }[];
  /** The Change's Why in the log. */
  why: string;
  keys: ChangeKeys;
  dryRun: boolean;
  /** The names in each folder by path, read once and kept for the run: pass one map to every call of a run. */
  taken: Map<string, Set<string>>;
}

export interface MoveOutResult {
  /** The first scan's name in the folder (or, in a dry run, the name it would get); null when a move failed. */
  name: string | null;
  /** The file IDs moved, in order: none in a dry run. A failed move stops the rest. */
  moved: string[];
  /** Why a move failed: the scans not in `moved` stay in the inbox. */
  error: string | null;
}

export async function moveOutOfInbox(drive: MoveOutDrive, opts: MoveOutOptions): Promise<MoveOutResult> {
  opts.keys.assign(opts.scans[0]!.fileId, opts.why, { files: opts.scans.map((s) => s.fileId) });
  const key = opts.path.join("/");
  if (!opts.taken.has(key)) {
    const files = await filesIn(drive, await findMonthFolders(drive, opts.path, false));
    opts.taken.set(key, new Set(files.map((f) => f.name)));
  }
  const taken = opts.taken.get(key)!;
  const names = opts.scans.map((s) => ({ s, name: freeName(s.name, taken) }));
  if (opts.dryRun) return { name: names[0]!.name, moved: [], error: null };
  const moved: string[] = [];
  try {
    const folderId = (await findMonthFolders(drive, opts.path, true))[0]!;
    for (const { s, name } of names) {
      const { properties, from = opts.inboxId } = s;
      await drive.moveFile(s.fileId, { from, to: folderId, name, ...(properties ? { properties } : {}) });
      moved.push(s.fileId);
    }
  } catch (err) {
    return { name: null, moved, error: err instanceof Error ? err.message : String(err) };
  }
  return { name: names[0]!.name, moved, error: null };
}
