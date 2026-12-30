// The logged Drive. `withLog`'s `openDrive` returns a Drive whose reads pass straight through and
// whose writes are logged first:
// - an upload or a folder made gets its ID from `generateIds` before its row, and is made with that ID, so the
//   row names the file it makes; a failed `generateIds` or log append makes nothing. An upload from bytes in memory
//   has the rows one from a local file has, and no row holds what is in the file;
// - a move logs the file's name now and after, and both folders as `path [id]`;
// - a spreadsheet made is logged right after, since Drive gives no ID before;
// - public properties, set by an upload, a move or `setProperties`, are one `file properties` row per key:
//   the key in Column, the value before and after, each typed `text:<value>` or `empty` for undo. An
//   upload's or a move's rows follow its own row, in the same Change and the same append.
// A write that fails after its row leaves a row for a file that isn't there: undo checks first.
// There is no delete: `DrivePorts` has none.
//
// Folder paths: a memo of folder ID to path, learned from the run's own `findFolder`, `findFolders` and `createFolder`
// calls; a folder the run never looked up is named by walking `parentOf` to the drive root and naming each with `getFile`.

import { checkUploadSource } from "../drive-bytes";
import type { Exact, LogEntry, LogFolder, LogItem, LogKind } from "../log/format";
import type { DrivePorts } from "../ports";
import type { ChangeTarget, PathLog } from "./changes";

/** Each Drive method's place on the path: logged first, or passed through. A new method needs a decision. */
export const DRIVE_METHODS = {
  driveId: "read",
  findFolder: "read",
  findFolders: "read",
  findSpreadsheet: "read",
  listFileNames: "read",
  listFiles: "read",
  findByAppProperty: "read",
  findAnywhereByAppProperty: "read",
  download: "read",
  readBytes: "read",
  parentOf: "read",
  driveOf: "read",
  getFile: "read",
  generateIds: "read",
  // The sharing check's read. No method that changes sharing is on the port.
  listPermissions: "read",
  upload: "write",
  createFolder: "write",
  moveFile: "write",
  createSpreadsheet: "write",
  setProperties: "write",
} as const satisfies Record<keyof DrivePorts, "read" | "write">;

const SEPARATOR = " / ";

/** The fields of one Drive row; `buildLogRow` scrubs every text in them. */
type DriveRow = Partial<LogEntry> & { kind: LogKind };

/** A property value as undo puts it back: a key the file didn't hold, or held empty, is `empty`. */
function propertyExact(value: string | undefined): Exact {
  return value === undefined || value === "" ? { kind: "empty" } : { kind: "text", text: value };
}

/** One `file properties` row per key written, with the value the file held before. */
function propertyRows(what: LogItem, before: Record<string, string>, written: Record<string, string>): DriveRow[] {
  return Object.entries(written).map(([key, value]) => ({
    kind: "file properties",
    what,
    column: key,
    oldValue: before[key] ?? "",
    newValue: value,
    oldExact: propertyExact(before[key]),
    newExact: propertyExact(value),
  }));
}

export function loggedDrive(inner: DrivePorts, log: PathLog): DrivePorts {
  const paths = new Map<string, string>([[inner.driveId, ""]]);
  const learn = (parent: string, name: string, id: string): void => {
    const above = paths.get(parent);
    if (above !== undefined) paths.set(id, above === "" ? name : `${above}${SEPARATOR}${name}`);
  };

  /** A folder's path from the drive root, from the memo or by walking its parents. */
  const pathOf = async (folderId: string): Promise<string> => {
    const known = paths.get(folderId);
    if (known !== undefined) return known;
    const names: string[] = [];
    let at = folderId;
    for (let depth = 0; depth < 50; depth++) {
      const memo = paths.get(at);
      if (memo !== undefined) {
        const path = [...(memo === "" ? [] : [memo]), ...names.reverse()].join(SEPARATOR);
        paths.set(folderId, path);
        return path;
      }
      names.push((await inner.getFile(at)).name);
      at = await inner.parentOf(at);
    }
    throw new Error(`The folder ${folderId} is more than 50 folders deep`);
  };
  const folder = async (id: string): Promise<LogFolder> => ({ path: await pathOf(id), id });

  /**
   * A Drive write's rows, in one append, in the change it belongs to: a file's key's, when it has one. No rows, no
   * Change number.
   */
  const logRows = async (target: ChangeTarget, rows: readonly DriveRow[]): Promise<void> => {
    if (rows.length === 0) return;
    const change = log.change(target);
    const { why, undoes } = change;
    const base = { ...log.base(), where: "Drive" as const, why, change: change.id(), undoes };
    await log.append(rows.map((fields) => ({ ...base, ...fields })));
  };

  /** A new item's ID, from `generateIds`. */
  const newId = async (): Promise<string> => {
    const [id] = await inner.generateIds(1);
    if (id === undefined) throw new Error("Drive gave no ID");
    return id;
  };

  return {
    driveId: inner.driveId,
    findFolder: async (parent, name) => {
      const id = await inner.findFolder(parent, name);
      if (id !== null) learn(parent, name, id);
      return id;
    },
    findFolders: async (parent, name) => {
      const ids = await inner.findFolders(parent, name);
      for (const id of ids) learn(parent, name, id);
      return ids;
    },
    findSpreadsheet: (folderId, name) => inner.findSpreadsheet(folderId, name),
    listFileNames: (folderId) => inner.listFileNames(folderId),
    listFiles: (folderId) => inner.listFiles(folderId),
    findByAppProperty: (folderId, key, value) => inner.findByAppProperty(folderId, key, value),
    findAnywhereByAppProperty: (key, value) => inner.findAnywhereByAppProperty(key, value),
    download: (fileId, localPath) => inner.download(fileId, localPath),
    readBytes: (fileId, maxBytes) => inner.readBytes(fileId, maxBytes),
    parentOf: (fileId) => inner.parentOf(fileId),
    driveOf: (fileId) => inner.driveOf(fileId),
    getFile: (id) => inner.getFile(id),
    generateIds: (count) => inner.generateIds(count),
    listPermissions: (fileOrDriveId) => inner.listPermissions(fileOrDriveId),

    async upload(opts) {
      checkUploadSource(opts);
      // Copied before anything is waited for: the caller may use its bytes again while the row is logged.
      const source = opts.bytes === undefined ? opts : { ...opts, bytes: Uint8Array.from(opts.bytes) };
      const id = opts.id ?? (await newId());
      const what = { name: opts.name, id };
      await logRows({}, [
        { kind: "file uploaded", what, to: await folder(opts.folderId) },
        ...propertyRows(what, {}, opts.properties ?? {}),
      ]);
      return inner.upload({ ...source, id });
    },

    async createFolder(parentId, name, given) {
      const id = given ?? (await newId());
      await logRows({}, [{ kind: "folder made", what: { name, id }, to: await folder(parentId) }]);
      const made = await inner.createFolder(parentId, name, id);
      learn(parentId, name, made);
      return made;
    },

    async moveFile(fileId, opts) {
      const now = await inner.getFile(fileId);
      const what = { name: opts.name, id: fileId };
      await logRows({ fileId }, [
        {
          kind: "file moved",
          what,
          oldValue: now.name,
          newValue: opts.name,
          from: await folder(opts.from),
          to: await folder(opts.to),
        },
        ...propertyRows(what, now.properties ?? {}, opts.properties ?? {}),
      ]);
      return inner.moveFile(fileId, opts);
    },

    async createSpreadsheet(folderId, name) {
      const id = await inner.createSpreadsheet(folderId, name);
      await logRows({}, [{ kind: "spreadsheet made", what: { name, id }, to: await folder(folderId) }]);
      return id;
    },

    async setProperties(fileId, properties) {
      const now = await inner.getFile(fileId);
      await logRows({ fileId }, propertyRows({ name: now.name, id: fileId }, now.properties ?? {}, properties));
      return inner.setProperties(fileId, properties);
    },
  };
}
