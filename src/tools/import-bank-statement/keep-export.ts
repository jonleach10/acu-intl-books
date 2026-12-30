// Keeping the bank's file: an import's step before its rows go in. The file goes into the Bank statements folder of its
// year folder byte for byte, under its masked name, unless that folder has the same content already. It holds bank
// identifiers, which may sit there and in the finance sheet only (ADR 0002), so nothing of it is in what this returns or
// throws, and it goes from memory to Drive, never by the disk.
//
// Its writes join the import's Change: the key is the import's own Why, so the rows get the same `now` and the same keys.
// It makes the Bank statements folder only: the year folder and the test folder are made by hand, and
// one that isn't there is more likely misnamed in Settings than new.

import { createHash } from "node:crypto";
import { maskExportName } from "../../shared/bank-ids";
import { bankStatementsPath, type DriveTarget } from "../../shared/config";
import { SameFolderNameError } from "../../shared/google-errors";
import { importWhy } from "../../shared/log/import-why";
import { PlainError } from "../../shared/plain-error";
import type { DrivePorts } from "../../shared/ports";
import type { Program } from "../../shared/program";
import type { ChangeKeys } from "../../shared/write-path/changes";
import { detectFormat, FORMATS } from "./bank-format";
import { importYears } from "./years";

export interface KeepExportPorts {
  /** The run's logged Drive. */
  drive: Pick<DrivePorts, "driveId" | "findFolder" | "createFolder" | "listFiles" | "upload">;
  keys: ChangeKeys;
  /** The run lock: asked before each write. */
  shouldStop: () => boolean;
}

export interface KeepExportOptions {
  /** The file as the admin chose it. */
  file: { name: string; bytes: Uint8Array };
  program: Program;
  target: DriveTarget;
  /** The instant the import of its rows gets too: the log ties the two together by it. */
  now: Date;
}

export interface KeptExport {
  /** Files added to Drive: 0 when its content was there already. */
  kept: 0 | 1;
  /** What was done, for the run's lines. */
  line: string;
}

/** What a file that couldn't be kept says. Each stops the import before its rows. */
export const KEEP_FAILED = {
  failed:
    "The app couldn't make sure the file is kept in Drive, so no row was added. Import the file again, and call support if it keeps happening.",
  lockLost:
    "This Mac may have lost the run lock before the file was kept in Drive, so no row was added. Choose the file again and check the new preview.",
  changed: "The file in Drive isn't the same as the one you chose, so no row was added. Call support.",
  noBookings: "This file has no booked rows, so there's no year folder to keep it in. No row was added.",
  noSetting:
    "The Bank statements folder has no name in Settings, so the file wasn't kept and no row was added. Call support.",
  noFolder: (name: string) =>
    `The folder "${name}" isn't in Drive, so the file wasn't kept and no row was added. Call support.`,
  twoFolders: (name: string) =>
    `There are two folders named "${name}" in one place in Drive, so the file wasn't kept and no row was added. Call support.`,
} as const;

/**
 * Keeps the file, and says what it did. A try that failed half-way is finished by the next one: the folder is found by
 * its name, and a file that landed by its content.
 */
export async function keepExport(ports: KeepExportPorts, opts: KeepExportOptions): Promise<KeptExport> {
  const name = maskExportName(opts.file.name);
  const why = importWhy(name, opts.now);
  try {
    return await ports.keys.under(why, why, () => keep(ports, opts, name));
  } catch (err) {
    if (err instanceof PlainError) throw err;
    // Trying again never helps: a person has to take one away. Two Macs can each make the folder in the same moment.
    const why = err instanceof SameFolderNameError ? KEEP_FAILED.twoFolders(err.folderName) : KEEP_FAILED.failed;
    throw new PlainError(why, { cause: err });
  }
}

/**
 * Whether the file is kept already, by its content. Only reads: a folder that isn't there yet holds nothing. With two
 * folders of one name it isn't known, so it says no, and `keepExport` then says what is wrong.
 */
export async function isKept(
  drive: Pick<DrivePorts, "driveId" | "findFolder" | "listFiles">,
  { bytes, program, target }: { bytes: Uint8Array; program: Program; target: DriveTarget },
): Promise<boolean> {
  if (!program.bankStatementsFolder) return false;
  try {
    const files = await filesKept(drive, { program, target, year: lastBookedYear(bytes, program) });
    return sameContent(files, md5Of(bytes)) !== undefined;
  } catch (err) {
    if (err instanceof SameFolderNameError) return false;
    throw err;
  }
}

/**
 * The folder `keepExport` would stop at because it isn't in Drive: the year folder of the file's last booking, or the
 * test folder in it. Null when they are there. Only reads. Two folders of one name are left for `keepExport` to say.
 */
export async function missingFolder(
  drive: Pick<DrivePorts, "driveId" | "findFolder">,
  { bytes, program, target }: { bytes: Uint8Array; program: Program; target: DriveTarget },
): Promise<string | null> {
  try {
    const above = await folderAbove(drive, bankStatementsPath(program, target, lastBookedYear(bytes, program), ""));
    return "missing" in above ? above.missing : null;
  } catch (err) {
    if (err instanceof SameFolderNameError) return null;
    throw err;
  }
}

/** The folder that holds the last one of a path, or the first folder above it that isn't there. */
async function folderAbove(
  drive: Pick<DrivePorts, "driveId" | "findFolder">,
  path: readonly string[],
): Promise<{ id: string } | { missing: string }> {
  let id = drive.driveId;
  for (const name of path.slice(0, -1)) {
    const found = await drive.findFolder(id, name);
    if (found === null) return { missing: name };
    id = found;
  }
  return { id };
}

/** Every file in a year's Bank statements folder; none while there is no such folder. Two of one name throw. */
export async function filesKept(
  drive: Pick<DrivePorts, "driveId" | "findFolder" | "listFiles">,
  { program, target, year }: { program: Program; target: DriveTarget; year: number },
): Promise<Awaited<ReturnType<DrivePorts["listFiles"]>>> {
  const { bankStatementsFolder } = program;
  if (!bankStatementsFolder) return [];
  let folderId: string | null = drive.driveId;
  for (const name of bankStatementsPath(program, target, year, bankStatementsFolder)) {
    folderId = await drive.findFolder(folderId, name);
    if (folderId === null) return [];
  }
  return drive.listFiles(folderId);
}

const md5Of = (bytes: Uint8Array): string => createHash("md5").update(bytes).digest("hex");
const sameContent = <F extends { md5Checksum?: string }>(files: readonly F[], md5: string): F | undefined =>
  files.find((f) => f.md5Checksum === md5);

async function keep(
  { drive, shouldStop }: KeepExportPorts,
  { file: { bytes }, program, target }: KeepExportOptions,
  masked: string,
): Promise<KeptExport> {
  const checkLock = (): void => {
    if (shouldStop()) throw new PlainError(KEEP_FAILED.lockLost);
  };
  const { bankStatementsFolder } = program;
  if (!bankStatementsFolder) throw new PlainError(KEEP_FAILED.noSetting);
  const year = lastBookedYear(bytes, program);

  const above = await folderAbove(drive, bankStatementsPath(program, target, year, bankStatementsFolder));
  if ("missing" in above) throw new PlainError(KEEP_FAILED.noFolder(above.missing));
  let folderId = await drive.findFolder(above.id, bankStatementsFolder);
  if (folderId === null) {
    checkLock();
    folderId = await drive.createFolder(above.id, bankStatementsFolder);
  }

  const there = await drive.listFiles(folderId);
  const md5 = md5Of(bytes);
  const same = sameContent(there, md5);
  if (same) return { kept: 0, line: `${bankStatementsFolder}: This file is already there, as ${same.name}` };

  const name = freeName(masked, new Set(there.map((f) => f.name)));
  checkLock();
  const file = await drive.upload({ folderId, name, bytes, mimeType: "text/csv" });
  if (file.md5Checksum !== md5) throw new PlainError(KEEP_FAILED.changed);
  return { kept: 1, line: `${bankStatementsFolder}: ${name} added` };
}

/** The year of the file's last booking date. A pending row has no booking date, so it has no year. */
function lastBookedYear(bytes: Uint8Array, program: Program): number {
  const text = new TextDecoder().decode(bytes);
  const format = detectFormat(
    text,
    FORMATS.filter((f) => f.id === program.bankFormat),
  );
  const last = importYears(format.parse(text).booked).at(-1);
  if (last === undefined) throw new PlainError(KEEP_FAILED.noBookings);
  return last.year;
}

/** The name, or with " (2)", " (3)" before its extension the first one that no file there has. */
function freeName(name: string, taken: ReadonlySet<string>): string {
  const [, stem = name, extension = ""] = /^(.+)(\.[^.]*)$/.exec(name) ?? [];
  let free = name;
  for (let n = 2; taken.has(free); n++) free = `${stem} (${n})${extension}`;
  return free;
}
