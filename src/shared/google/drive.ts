// Thin wrapper over the Drive API, scoped to one shared drive: resolve folder paths,
// create folders and spreadsheets, list names, find files by appProperties, upload, set public properties.
// In My Drive mode (the demo environment only) a folder at the top of the account's My Drive is the root.

import { createHash } from "node:crypto";
import { once } from "node:events";
import { createReadStream, createWriteStream } from "node:fs";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { drive_v3 } from "googleapis/build/src/apis/drive/v3";
import type { OAuth2Client } from "google-auth-library";
import { checkByteLimit, checkUploadSource, FileTooLargeError, readWithin, type UploadSource } from "../drive-bytes";
import {
  IdTakenError,
  SameFolderNameError,
  SameNameError,
  SharedDriveNameError,
  SharedDriveNotSeenError,
} from "../google-errors";
import { googleClients, type GoogleTarget } from "./clients";
import { DOWNLOAD_MS } from "./time-limits";

const FOLDER_MIME = "application/vnd.google-apps.folder";
const SPREADSHEET_MIME = "application/vnd.google-apps.spreadsheet";
const FILE_FIELDS =
  "id,name,webViewLink,appProperties,properties,parents,md5Checksum,mimeType,trashed,createdTime,modifiedTime";

export interface DriveFile {
  id: string;
  name: string;
  webViewLink: string;
  /** Private to this OAuth app: the receipt tags (`receiptMd5`, `gmailMessageId`, ...). */
  appProperties: Record<string, string>;
  /**
   * Public properties, which any app with access can read: scan decisions. Always set on a file the
   * wrapper returns (empty when it has none); a test's file literal may leave it out.
   */
  properties?: Record<string, string>;
  /** The folders the file is in: one, on a shared drive. */
  parents?: string[];
  /** Binary files only (PDFs have it; Google Docs do not). */
  md5Checksum?: string;
  /** When it reached Drive (a move keeps it), and when it was last changed: ISO timestamps in UTC. */
  createdTime?: string;
  modifiedTime?: string;
  /** In the trash, itself or with a folder above it. Absent when it isn't. */
  trashed?: true;
  mimeType?: string;
}

const PERMISSION_FIELDS = "id,type,role,emailAddress,domain,displayName,expirationTime,deleted,permissionDetails";

/** One grant of access on a file, folder or shared drive. */
export interface PermissionInfo {
  id: string;
  /** user, group, domain or anyone. */
  type: string;
  role: string;
  deleted: boolean;
  /** True when every grant comes from a parent folder or the shared drive. */
  inherited: boolean;
  emailAddress?: string;
  domain?: string;
  displayName?: string;
  /** ISO timestamp. */
  expirationTime?: string;
}

export interface MoveOptions {
  /** The folder the file leaves and the one it enters. */
  from: string;
  to: string;
  name: string;
  appProperties?: Record<string, string>;
  /** Public properties set in the same update; merged into the file's, so a key not named is kept. */
  properties?: Record<string, string>;
}

/** A new file, from a local path or from bytes in memory, never both. */
export type UploadOptions = UploadSource & {
  /** An ID from `generateIds`: the write path logs the file under it before uploading. */
  id?: string;
  folderId: string;
  name: string;
  mimeType: string;
  appProperties?: Record<string, string>;
  /** Public properties the new file starts with. */
  properties?: Record<string, string>;
};

/** Escapes a value for a Drive query string literal. Pure; exported for tests. */
export function escapeQueryValue(value: string): string {
  return value.replaceAll("\\", "\\\\").replaceAll("'", "\\'");
}

/**
 * The signed-in Google account as "Name (email)", from Drive's about (the drive scope covers it). `target` is a test's
 * stand-in (clients.ts).
 */
export async function signedInAs(auth: OAuth2Client, target?: GoogleTarget): Promise<string> {
  const res = await googleClients(auth, target).drive.about.get({ fields: "user(displayName,emailAddress)" });
  const { displayName, emailAddress } = res.data.user ?? {};
  if (!emailAddress) throw new Error("Google didn't say which account is signed in");
  return displayName ? `${displayName} (${emailAddress})` : emailAddress;
}

/**
 * Where a search looks. A shared drive's searches name the drive. In My Drive mode they search the signed-in
 * account's own files: the whole of its My Drive, not just the folder, which is acceptable only because the demo
 * environment's test account holds nothing but demo files.
 */
type Corpus = { corpora: "drive"; driveId: string; includeItemsFromAllDrives: true } | { corpora: "user" };

export class SharedDrive {
  private constructor(
    private readonly api: drive_v3.Drive,
    /** The options a media upload call takes: the target's rootUrl, if any (clients.ts). */
    private readonly uploadOptions: { rootUrl?: string },
    /** The root every folder path starts from: the shared drive's ID, or in My Drive mode the folder's. */
    readonly driveId: string,
    readonly name: string,
    private readonly corpus: Corpus,
  ) {}

  /**
   * Finds the shared drive by exact name. Throws if it is missing or the name is not unique. `target` is a test's
   * stand-in (clients.ts).
   */
  static async open(auth: OAuth2Client, name: string, target?: GoogleTarget): Promise<SharedDrive> {
    const { drive: api, upload } = googleClients(auth, target);
    const res = await api.drives.list({ q: `name = '${escapeQueryValue(name)}'`, pageSize: 10 });
    const drives = (res.data.drives ?? []).filter((d) => d.name === name);
    if (drives.length === 0)
      throw new SharedDriveNotSeenError(`No shared drive named "${name}" is visible to this account`);
    if (drives.length > 1) throw new SharedDriveNameError(`More than one shared drive is named "${name}"`);
    const driveId = drives[0]!.id!;
    return new SharedDrive(api, upload, driveId, name, { corpora: "drive", driveId, includeItemsFromAllDrives: true });
  }

  /**
   * My Drive mode, for the demo environment only: finds a folder at the top of the signed-in account's
   * My Drive by exact name, and uses it in place of a shared drive. Throws if it is missing or the name is not unique.
   * Production uses `open`. `target` is a test's stand-in (clients.ts).
   */
  static async openMyDriveFolder(auth: OAuth2Client, name: string, target?: GoogleTarget): Promise<SharedDrive> {
    const { drive: api, upload } = googleClients(auth, target);
    const res = await api.files.list({
      q: `'root' in parents and name = '${escapeQueryValue(name)}' and mimeType = '${FOLDER_MIME}' and trashed = false`,
      corpora: "user",
      supportsAllDrives: true,
      pageSize: 10,
      fields: "files(id,name)",
    });
    const folders = (res.data.files ?? []).filter((f) => f.name === name);
    if (folders.length === 0) throw new Error(`No folder named "${name}" is at the top of this account's My Drive`);
    if (folders.length > 1)
      throw new Error(`More than one folder named "${name}" is at the top of this account's My Drive`);
    return new SharedDrive(api, upload, folders[0]!.id!, name, { corpora: "user" });
  }

  /** Folder ID for a path of folder names under the drive root, e.g. ["2026 Demo Finances", "(7) July 2026 Receipts"]. */
  async resolveFolderPath(names: readonly string[], { create = false } = {}): Promise<string> {
    let parentId = this.driveId;
    for (const name of names) {
      const existing = await this.findFolder(parentId, name);
      if (existing) {
        parentId = existing;
      } else if (create) {
        parentId = await this.createFolder(parentId, name);
      } else {
        throw new Error(`Folder "${name}" not found in ${this.name}/${names.slice(0, names.indexOf(name)).join("/")}`);
      }
    }
    return parentId;
  }

  async findFolder(parentId: string, name: string): Promise<string | null> {
    const folders = await this.list(foldersNamed(parentId, name));
    if (folders.length > 1) throw new SameFolderNameError(name);
    return folders[0]?.id ?? null;
  }

  /**
   * The IDs of every folder of this name in a parent, the oldest first: for a folder two Macs can make at once, where
   * `findFolder` would refuse both. Two made in the same moment go by ID, so every Mac puts the same one first.
   */
  async findFolders(parentId: string, name: string): Promise<string[]> {
    const folders = await this.list(foldersNamed(parentId, name));
    return folders.sort(byAge).map((f) => f.id);
  }

  /** Makes a folder; with `id` (from `generateIds`), the folder gets that ID. */
  async createFolder(parentId: string, name: string, id?: string): Promise<string> {
    const res = await this.api.files
      .create({
        supportsAllDrives: true,
        requestBody: { ...(id ? { id } : {}), name, mimeType: FOLDER_MIME, parents: [parentId] },
        fields: "id",
      })
      .catch(asIdTaken);
    return res.data.id!;
  }

  /**
   * IDs for files and folders not made yet: the write path logs a new file under its ID before making it.
   * Same `drive` scope.
   */
  async generateIds(count: number): Promise<string[]> {
    const res = await this.api.files.generateIds({ count, space: "drive", type: "files" });
    const ids = res.data.ids ?? [];
    if (ids.length !== count) throw new Error(`Drive gave ${ids.length} IDs, not ${count}`);
    return ids;
  }

  /** The ID of the Google Sheets file with this name directly in a folder, or null. Throws when two share the name. */
  async findSpreadsheet(folderId: string, name: string): Promise<string | null> {
    const sheets = await this.list(
      `'${escapeQueryValue(folderId)}' in parents and name = '${escapeQueryValue(name)}' and mimeType = '${SPREADSHEET_MIME}' and trashed = false`,
    );
    if (sheets.length > 1) throw new SameNameError(name, folderId);
    return sheets[0]?.id ?? null;
  }

  /** The folder a file is in: the log finds the Tool folder as the tool spreadsheet's. */
  async parentOf(fileId: string): Promise<string> {
    const res = await this.api.files.get({ fileId, supportsAllDrives: true, fields: "parents" });
    const parent = res.data.parents?.[0];
    if (!parent) throw new Error(`Drive gives no folder for the file ${fileId}`);
    return parent;
  }

  /**
   * The ID of the shared drive a file is on, whichever drive this is: Drive gives a file by its ID from any drive the
   * account can see. Null for a file in someone's My Drive.
   */
  async driveOf(fileId: string): Promise<string | null> {
    const res = await this.api.files.get({ fileId, supportsAllDrives: true, fields: "driveId" });
    return res.data.driveId ?? null;
  }

  /** Makes an empty Google Sheets file in a folder and returns its ID. Google gives it one tab. */
  async createSpreadsheet(folderId: string, name: string): Promise<string> {
    const res = await this.api.files.create({
      supportsAllDrives: true,
      requestBody: { name, mimeType: SPREADSHEET_MIME, parents: [folderId] },
      fields: "id",
    });
    return res.data.id!;
  }

  /** Names of all non-trashed files directly in a folder. */
  async listFileNames(folderId: string): Promise<string[]> {
    const files = await this.list(`'${escapeQueryValue(folderId)}' in parents and trashed = false`);
    return files.map((f) => f.name);
  }

  /** All non-trashed files (not folders) directly in a folder, with their MIME type and MD5. */
  async listFiles(folderId: string): Promise<DriveFile[]> {
    return this.list(`'${escapeQueryValue(folderId)}' in parents and mimeType != '${FOLDER_MIME}' and trashed = false`);
  }

  /** Saves a binary file (a scanned PDF) to a local path. One that isn't there within the limit fails, however slow Drive is. */
  async download(fileId: string, localPath: string, limitMs = DOWNLOAD_MS): Promise<void> {
    const signal = AbortSignal.timeout(limitMs);
    const res = await this.api.files.get(
      { fileId, alt: "media", supportsAllDrives: true },
      { responseType: "stream", signal },
    );
    await pipeline(res.data, createWriteStream(localPath));
  }

  /**
   * A file's bytes in memory, never on the disk, for a file of up to `maxBytes`; a larger one throws a
   * FileTooLargeError. Drive's own size refuses a large file before any of it is sent. Drive can give no size or a
   * wrong one, so the bytes are counted as they come in too. Where Drive gives a checksum they must match it: an answer cut
   * half-way can end like a whole one.
   */
  async readBytes(fileId: string, maxBytes: number, limitMs = DOWNLOAD_MS): Promise<Uint8Array> {
    checkByteLimit(maxBytes);
    const signal = AbortSignal.timeout(limitMs);
    const { data } = await this.api.files.get(
      { fileId, supportsAllDrives: true, fields: "size,md5Checksum" },
      { signal },
    );
    if (Number(data.size) > maxBytes) throw new FileTooLargeError(fileId, maxBytes);
    const res = await this.api.files.get(
      { fileId, alt: "media", supportsAllDrives: true },
      { responseType: "stream", signal },
    );
    const bytes = await readWithin(res.data, fileId, maxBytes);
    if (data.md5Checksum && createHash("md5").update(bytes).digest("hex") !== data.md5Checksum)
      throw new Error(`The file ${fileId} didn't arrive whole`);
    return bytes;
  }

  /** Moves and renames a file in one update. The file id stays the same, so links and chips keep working. */
  async moveFile(fileId: string, opts: MoveOptions): Promise<DriveFile> {
    const res = await this.api.files.update({
      fileId,
      supportsAllDrives: true,
      addParents: opts.to,
      removeParents: opts.from,
      requestBody: {
        name: opts.name,
        ...(opts.appProperties ? { appProperties: opts.appProperties } : {}),
        ...(opts.properties ? { properties: opts.properties } : {}),
      },
      fields: FILE_FIELDS,
    });
    return toDriveFile(res.data);
  }

  /**
   * Sets public properties on a file, merged into what it holds: a key not named is kept. The type takes no null,
   * so no key is ever removed (a withdrawn decision is written `none`).
   */
  async setProperties(fileId: string, properties: Record<string, string>): Promise<DriveFile> {
    const res = await this.api.files.update({
      fileId,
      supportsAllDrives: true,
      requestBody: { properties },
      fields: FILE_FIELDS,
    });
    return toDriveFile(res.data);
  }

  async findByAppProperty(folderId: string, key: string, value: string): Promise<DriveFile[]> {
    return this.list(
      `'${escapeQueryValue(folderId)}' in parents and trashed = false and appProperties has { key='${escapeQueryValue(key)}' and value='${escapeQueryValue(value)}' }`,
    );
  }

  /** Every non-trashed file in the drive, in any folder, with this app property. */
  async findAnywhereByAppProperty(key: string, value: string): Promise<DriveFile[]> {
    return this.list(
      `trashed = false and appProperties has { key='${escapeQueryValue(key)}' and value='${escapeQueryValue(value)}' }`,
    );
  }

  /** Any one non-trashed file of this type anywhere in the drive, or null. */
  async findAnyByMimeType(mimeType: string): Promise<DriveFile | null> {
    const res = await this.api.files.list({
      q: `mimeType = '${escapeQueryValue(mimeType)}' and trashed = false`,
      ...this.corpus,
      supportsAllDrives: true,
      pageSize: 1,
      fields: `files(${FILE_FIELDS})`,
    });
    const file = res.data.files?.[0];
    return file ? toDriveFile(file) : null;
  }

  /** One file by id, wherever it is in the drive (trashed files too). */
  async getFile(id: string): Promise<DriveFile> {
    const res = await this.api.files.get({ fileId: id, supportsAllDrives: true, fields: FILE_FIELDS });
    return toDriveFile(res.data);
  }

  /** Everyone who can open a file, folder or the shared drive itself (pass its id), all pages. */
  async listPermissions(fileOrDriveId: string): Promise<PermissionInfo[]> {
    const permissions: PermissionInfo[] = [];
    let pageToken: string | undefined;
    do {
      const res = await this.api.permissions.list({
        fileId: fileOrDriveId,
        supportsAllDrives: true,
        pageSize: 100,
        pageToken,
        fields: `nextPageToken,permissions(${PERMISSION_FIELDS})`,
      });
      permissions.push(...(res.data.permissions ?? []).map(toPermissionInfo));
      pageToken = res.data.nextPageToken ?? undefined;
    } while (pageToken);
    return permissions;
  }

  /**
   * Uploads a local file, or bytes. googleapis never sends an upload again by itself, so a retry is another call here.
   * Each call makes its own stream, from the start of the file or the bytes, since a failed call has used up its own.
   * The call takes the upload options too: googleapis sends an upload by the call's own root.
   */
  async upload(opts: UploadOptions): Promise<DriveFile> {
    checkUploadSource(opts);
    // One chunk, copied: a stream made of the bytes themselves would give them one number at a time.
    const body = opts.bytes === undefined ? createReadStream(opts.localPath) : Readable.from([Buffer.from(opts.bytes)]);
    // googleapis doesn't listen to the stream: a file that isn't there would hang the call and end the process.
    if (opts.localPath !== undefined) await once(body, "open");
    const res = await this.api.files
      .create(
        {
          supportsAllDrives: true,
          requestBody: {
            ...(opts.id ? { id: opts.id } : {}),
            name: opts.name,
            parents: [opts.folderId],
            appProperties: opts.appProperties,
            ...(opts.properties ? { properties: opts.properties } : {}),
          },
          media: { mimeType: opts.mimeType, body },
          fields: FILE_FIELDS,
        },
        this.uploadOptions,
      )
      .catch(asIdTaken);
    return toDriveFile(res.data);
  }

  private async list(q: string): Promise<DriveFile[]> {
    const files: DriveFile[] = [];
    let pageToken: string | undefined;
    do {
      const res = await this.api.files.list({
        q,
        ...this.corpus,
        supportsAllDrives: true,
        pageSize: 1000,
        pageToken,
        fields: `nextPageToken,files(${FILE_FIELDS})`,
      });
      files.push(...(res.data.files ?? []).map(toDriveFile));
      pageToken = res.data.nextPageToken ?? undefined;
    } while (pageToken);
    return files;
  }
}

/** Google's 409 for a new file or folder whose ID is in use as its own kind of error; any other goes on as it is. */
function asIdTaken(err: unknown): never {
  if ((err as { status?: unknown } | null)?.status !== 409) throw err;
  throw new IdTakenError("Something in Drive has this ID already", { cause: err });
}

function foldersNamed(parentId: string, name: string): string {
  return `'${escapeQueryValue(parentId)}' in parents and name = '${escapeQueryValue(name)}' and mimeType = '${FOLDER_MIME}' and trashed = false`;
}

/** Oldest first, then by ID. Drive writes every time in UTC with milliseconds, so the texts sort as the times do. */
function byAge(a: DriveFile, b: DriveFile): number {
  const [one, two] = [a, b].map((f) => `${f.createdTime ?? ""} ${f.id}`) as [string, string];
  return one < two ? -1 : one > two ? 1 : 0;
}

function toPermissionInfo(p: drive_v3.Schema$Permission): PermissionInfo {
  const details = p.permissionDetails ?? [];
  return {
    id: p.id ?? "",
    type: p.type ?? "",
    role: p.role ?? "",
    deleted: p.deleted ?? false,
    // Inherited only when every grant comes from a parent; Drive gives no details outside shared drives.
    inherited: details.length > 0 && details.every((d) => d.inherited === true),
    ...(p.emailAddress ? { emailAddress: p.emailAddress } : {}),
    ...(p.domain ? { domain: p.domain } : {}),
    ...(p.displayName ? { displayName: p.displayName } : {}),
    ...(p.expirationTime ? { expirationTime: p.expirationTime } : {}),
  };
}

function toDriveFile(f: drive_v3.Schema$File): DriveFile {
  return {
    id: f.id ?? "",
    name: f.name ?? "",
    webViewLink: f.webViewLink ?? `https://drive.google.com/file/d/${f.id}/view`,
    appProperties: (f.appProperties as Record<string, string> | undefined) ?? {},
    properties: (f.properties as Record<string, string> | undefined) ?? {},
    ...(f.parents ? { parents: f.parents } : {}),
    ...(f.md5Checksum ? { md5Checksum: f.md5Checksum } : {}),
    ...(f.createdTime ? { createdTime: f.createdTime } : {}),
    ...(f.modifiedTime ? { modifiedTime: f.modifiedTime } : {}),
    ...(f.mimeType ? { mimeType: f.mimeType } : {}),
    ...(f.trashed ? { trashed: true as const } : {}),
  };
}
