// In-memory Drive fakes. FakeDrive is a DrivePort (amazon-receipts upload); FakeInboxDrive adds listing
// with MD5 and MIME type, and a move that changes folder, name, appProperties and public properties but keeps the
// file id. A spreadsheet made here is a file whose ID opens a fake sheet. Public properties are merged
// within Drive's limits, and every write of them is in `propertyWrites`. Sharing is read only: `permissions` holds the
// grants a test or the sandbox sets up, and `listPermissions` lists them as Drive does.

import { createHash } from "node:crypto";
import { checkByteLimit, checkUploadSource, FileTooLargeError } from "../../shared/drive-bytes";
import type { DriveFile, MoveOptions, PermissionInfo, UploadOptions } from "../../shared/google/drive";
import { IdTakenError, SameFolderNameError, SameNameError } from "../../shared/google-errors";
import type { DrivePort } from "../../tools/amazon-receipts/upload";
import { AnyOrder } from "./any-order";
import type { MemoryDisk } from "./disk";
import { FakeSpreadsheets } from "./spreadsheets";

const SPREADSHEET_MIME = "application/vnd.google-apps.spreadsheet";
/** Drive's limits on public properties: a key and its value together, in UTF-8 bytes, and keys on one file. */
const PROPERTY_BYTES = 124;
const PUBLIC_PROPERTIES = 30;
/** The fake's clock until `now` is set: when a file made here reached Drive, and was last changed. */
export const FAKE_UPLOADED_AT = "2026-01-01T00:00:00.000Z";

function md5Of(bytes: Uint8Array): string {
  return createHash("md5").update(bytes).digest("hex");
}

/** Drive's answer for a file it doesn't have, or that the account may not see. */
function notFound(id: string): Error {
  return Object.assign(new Error(`File not found: ${id}`), { status: 404 });
}

/** The wrapper's error for an ID that is in use, in the trash too. */
function idTaken(): Error {
  return new IdTakenError("Something in Drive has this ID already");
}

export class FakeDrive implements DrivePort {
  readonly driveId = "drive";
  /** In the order they were made. A test that needs two of one name out of that order gives them a `createdTime`. */
  folders: { id: string; parentId: string; name: string; createdTime?: string }[] = [];
  files: (DriveFile & { folderId: string })[] = [];
  uploads: UploadOptions[] = [];
  /** Every write that set public properties (upload, move, `setProperties`), in order. */
  propertyWrites: { fileId: string; properties: Record<string, string> }[] = [];
  failFolder: string | null = null;
  /** When set, `generateIds` throws it: a failure before any row or file. */
  failGenerateIds: Error | null = null;
  /**
   * The IDs of files and folders a person put in the trash: what is in such a folder is there with it. `getFile` still
   * gives them, trashed. `findFolders`, `listFiles`, `listFileNames` and the stand-in's lists leave them out, as Drive's
   * do.
   */
  readonly trash = new Set<string>();
  /** Drive's search is late: it doesn't show the folders made from now on, which are in `unlisted` until a test takes them out. */
  isSearchLate = false;
  readonly unlisted = new Set<string>();
  private registry!: FakeSpreadsheets;
  /** Where a spreadsheet made in this Drive opens; fakePorts shares its own registry here. */
  get spreadsheets(): FakeSpreadsheets {
    return this.registry;
  }
  /** A spreadsheet's name is its Drive file's, as in Google. */
  set spreadsheets(registry: FakeSpreadsheets) {
    this.registry = registry;
    registry.nameOf = (id) => this.files.find((f) => f.id === id)?.name;
  }
  /**
   * The grants given on each file, folder or the shared drive itself (by `driveId`: its members), as a test or the
   * sandbox sets them up. `listPermissions` adds the grants on the folders above as inherited. No port method
   * changes them: the tools only read sharing.
   */
  readonly permissions = new Map<string, PermissionInfo[]>();
  /** When a file made here reached Drive; fakePorts gives its own clock's time. */
  now: () => Date = () => new Date(FAKE_UPLOADED_AT);
  private next = 1;
  private nextGenerated = 1;
  private readonly order = new AnyOrder();

  constructor() {
    this.spreadsheets = new FakeSpreadsheets();
  }

  /** Holds copies of another fake Drive's folders and files, and goes on from its last ID, so no new one is taken. */
  copyFrom(other: FakeDrive): void {
    this.folders = structuredClone(other.folders);
    this.files = structuredClone(other.files);
    this.next = other.next;
    this.nextGenerated = other.nextGenerated;
  }

  /** SharedDrive.generateIds: `gen1`, `gen2`, ... in order, never reused. */
  async generateIds(count: number): Promise<string[]> {
    if (this.failGenerateIds) throw this.failGenerateIds;
    return Array.from({ length: count }, () => `gen${this.nextGenerated++}`);
  }

  /** The file as Drive gives it this time: a new object at each request, with its properties in whatever order. */
  protected given<T extends DriveFile>(file: T): T {
    const { id, appProperties, properties } = file;
    return {
      ...file,
      appProperties: this.order.give(`${id} own`, appProperties),
      ...(properties ? { properties: this.order.give(id, properties) } : {}),
    };
  }

  /** SharedDrive.getFile: a file or a folder by ID; an unknown ID throws, as Drive's 404 does. */
  async getFile(id: string): Promise<DriveFile> {
    const file = this.files.find((f) => f.id === id);
    if (file) return this.inTrash(id) ? { ...this.given(file), trashed: true } : this.given(file);
    const folder = this.folders.find((f) => f.id === id);
    if (folder) {
      return {
        ...(this.inTrash(id) ? { trashed: true as const } : {}),
        id,
        name: folder.name,
        webViewLink: "",
        appProperties: {},
        // The drive's own ID for a folder at its root, as Google gives it.
        parents: [folder.parentId],
        mimeType: "application/vnd.google-apps.folder",
      };
    }
    throw notFound(id);
  }

  /**
   * A Drive file for a spreadsheet `spreadsheets` already holds, in a folder: a tool spreadsheet a test or the
   * sandbox set up by ID, so the log can find the Tool folder as its parent.
   */
  placeSpreadsheet(folderId: string, id: string, name: string): void {
    const file = this.addFile(folderId, name);
    Object.assign(file, { id, mimeType: SPREADSHEET_MIME });
  }

  addPath(names: readonly string[]): string {
    let parentId = this.driveId;
    for (const name of names) {
      parentId =
        this.folders.find((f) => f.parentId === parentId && f.name === name)?.id ?? this.makeFolder(parentId, name);
    }
    return parentId;
  }

  /**
   * A file in `folderId`. Like a file the wrapper returns, it has `properties` (empty), `parents`, its folder, and the
   * time it reached Drive.
   */
  addFile(folderId: string, name: string, appProperties: Record<string, string> = {}): DriveFile {
    const file = {
      id: `file${this.next++}`,
      name,
      webViewLink: "",
      appProperties,
      properties: {},
      parents: [folderId],
      createdTime: this.now().toISOString(),
      folderId,
    };
    this.files.push(file);
    return file;
  }

  folderName(folderId: string): string {
    return this.folders.find((f) => f.id === folderId)!.name;
  }

  /**
   * Everything the drive holds, folders first, each as Drive lists a file: a folder with the folder MIME type and its
   * parent, a file with its folder as its one parent. Copies, so reading changes nothing. The Google stand-in's
   * `files.list` evaluates Drive's query over these (tests/google-stand-in/).
   */
  entries(): DriveFile[] {
    const folders = this.folders.map((f) => ({
      id: f.id,
      name: f.name,
      webViewLink: "",
      appProperties: {},
      properties: {},
      parents: [f.parentId],
      mimeType: "application/vnd.google-apps.folder",
      ...(f.createdTime === undefined ? {} : { createdTime: f.createdTime }),
    }));
    const files = this.files.map(({ folderId, ...file }) => ({
      ...this.given(structuredClone(file)),
      parents: [folderId],
    }));
    return [...folders, ...files].map((f) => (this.inTrash(f.id) ? { ...f, trashed: true } : f));
  }

  /** Whether it is in the trash, itself or with a folder above it. */
  private inTrash(id: string): boolean {
    if (this.trash.has(id)) return true;
    const above =
      this.files.find((f) => f.id === id)?.folderId ?? this.folders.find((f) => f.id === id)?.parentId ?? this.driveId;
    return above !== this.driveId && this.inTrash(above);
  }

  /** SharedDrive.findFolder: two folders of one name in a parent throw, as Drive's do. */
  async findFolder(parentId: string, name: string): Promise<string | null> {
    const found = this.folders.filter((f) => f.parentId === parentId && f.name === name && !this.unlisted.has(f.id));
    if (found.length > 1) throw new SameFolderNameError(name);
    return found[0]?.id ?? null;
  }

  /** SharedDrive.findFolders: every folder of this name in a parent, the oldest first. */
  async findFolders(parentId: string, name: string): Promise<string[]> {
    const age = (f: { createdTime?: string }): string => f.createdTime ?? "";
    return this.folders
      .filter((f) => f.parentId === parentId && f.name === name && !this.inTrash(f.id) && !this.unlisted.has(f.id))
      .sort((a, b) => (age(a) < age(b) ? -1 : age(a) > age(b) ? 1 : 0))
      .map((f) => f.id);
  }

  /** SharedDrive.createFolder. An ID something already has is refused with a 409, as an upload's is. */
  async createFolder(parentId: string, name: string, id?: string): Promise<string> {
    if (id !== undefined && this.taken(id)) throw idTaken();
    return this.makeFolder(parentId, name, id);
  }

  /** SharedDrive.findSpreadsheet: a Google Sheets file of this name in the folder; two of one name throw. */
  async findSpreadsheet(folderId: string, name: string): Promise<string | null> {
    const found = this.files.filter(
      (f) => f.folderId === folderId && f.name === name && f.mimeType === SPREADSHEET_MIME,
    );
    if (found.length > 1) throw new SameNameError(name, folderId);
    return found[0]?.id ?? null;
  }

  /**
   * SharedDrive.createSpreadsheet: a Google Sheets file whose ID opens a new fake sheet in `spreadsheets`. Like
   * Google's, it starts with one empty tab, with no dropdown.
   */
  async createSpreadsheet(folderId: string, name: string): Promise<string> {
    const file = this.addFile(folderId, name);
    Object.assign(file, { id: `sheet${this.next++}`, mimeType: SPREADSHEET_MIME });
    await this.spreadsheets.add(file.id).addTab("Sheet1", [], { validation: { options: [], ranges: [] } });
    return file.id;
  }

  /** SharedDrive.parentOf: the folder a file or folder is in; a file it doesn't hold throws, as Drive's 404 does. */
  async parentOf(fileId: string): Promise<string> {
    const parent =
      this.files.find((f) => f.id === fileId)?.folderId ?? this.folders.find((f) => f.id === fileId)?.parentId;
    if (parent === undefined) throw notFound(fileId);
    return parent;
  }

  /** SharedDrive.driveOf: this drive, for every file and folder it holds; one it doesn't hold throws, as Drive's 404 does. */
  async driveOf(fileId: string): Promise<string | null> {
    await this.getFile(fileId);
    return this.driveId;
  }

  /**
   * SharedDrive.listPermissions: who can open a file, a folder or the shared drive, as Drive lists them on a shared
   * drive. The item's own grants are direct; the grants on each folder above it and the drive's members are
   * inherited, with the same permission ID. A grant both given here and inherited is direct, as Drive's
   * `permissionDetails` make it. Copies, from the drive down; an unknown ID throws, as Drive's 404 does.
   */
  async listPermissions(fileOrDriveId: string): Promise<PermissionInfo[]> {
    const chain = [fileOrDriveId];
    for (let at = fileOrDriveId; at !== this.driveId;) {
      at = await this.parentOf(at);
      chain.unshift(at);
    }
    const listed = new Map<string, PermissionInfo>();
    for (const id of chain) {
      for (const p of this.permissions.get(id) ?? []) {
        listed.set(p.id, { ...p, inherited: id !== fileOrDriveId });
      }
    }
    return [...listed.values()];
  }

  async listFileNames(folderId: string): Promise<string[]> {
    return this.files.filter((f) => f.folderId === folderId && !this.inTrash(f.id)).map((f) => f.name);
  }

  async listFiles(folderId: string): Promise<DriveFile[]> {
    return this.files.filter((f) => f.folderId === folderId && !this.inTrash(f.id)).map((f) => this.given(f));
  }

  async findByAppProperty(folderId: string, key: string, value: string): Promise<DriveFile[]> {
    return this.files
      .filter((f) => f.folderId === folderId && f.appProperties[key] === value)
      .map((f) => this.given(f));
  }

  /** SharedDrive.findAnywhereByAppProperty: every file in the drive, in any folder, with this app property. */
  async findAnywhereByAppProperty(key: string, value: string): Promise<DriveFile[]> {
    return this.files.filter((f) => f.appProperties[key] === value).map((f) => this.given(f));
  }

  /** SharedDrive.setProperties: merged into the file's, within Drive's limits; an unknown ID throws, as Drive's 404 does. */
  async setProperties(fileId: string, properties: Record<string, string>): Promise<DriveFile> {
    const file = this.files.find((f) => f.id === fileId);
    if (!file) throw notFound(fileId);
    this.applyProperties(file, properties);
    return this.given(file);
  }

  /** SharedDrive.upload. An ID a file already has is refused with a 409, as Drive refuses a retry of one that landed. */
  async upload(opts: UploadOptions): Promise<DriveFile> {
    checkUploadSource(opts);
    if (this.failFolder !== null && this.folderName(opts.folderId) === this.failFolder)
      throw new Error("Drive is down");
    if (opts.id !== undefined && this.taken(opts.id)) throw idTaken();
    if (opts.properties) this.checkProperties({}, opts.properties);
    this.uploads.push(opts);
    const file = this.addFile(opts.folderId, opts.name, opts.appProperties);
    file.id = this.uploadId(opts) ?? file.id;
    if (opts.properties) this.applyProperties(file, opts.properties);
    return file;
  }

  /** The ID an upload gets: the one it is given, else the fake's next `file<n>`. Called after `uploads` grows. */
  protected uploadId(opts: UploadOptions): string | undefined {
    return opts.id;
  }

  /**
   * Merges public properties into a file's and records the write. Refuses, writing nothing, what Drive refuses
   * (a key and value over 124 bytes, a 31st key) and a null, which on Drive would remove the key: the tools never
   * remove one, so a test proves it here.
   */
  protected applyProperties(file: DriveFile, properties: Record<string, string>): void {
    this.checkProperties(file.properties ?? {}, properties);
    file.properties = { ...file.properties, ...properties };
    this.propertyWrites.push({ fileId: file.id, properties: { ...properties } });
  }

  private checkProperties(held: Record<string, string>, properties: Record<string, string>): void {
    for (const [key, value] of Object.entries(properties)) {
      if (value === null || value === undefined) throw new Error(`The write removes the property ${key}`);
      const bytes = new TextEncoder().encode(key + value).length;
      if (bytes > PROPERTY_BYTES)
        throw new Error(`The property ${key} is ${bytes} bytes with its value; Drive allows ${PROPERTY_BYTES} bytes`);
    }
    const keys = new Set([...Object.keys(held), ...Object.keys(properties)]);
    if (keys.size > PUBLIC_PROPERTIES)
      throw new Error(`A file can hold ${PUBLIC_PROPERTIES} public properties; this write gives it ${keys.size}`);
  }

  private taken(id: string): boolean {
    return this.files.some((f) => f.id === id) || this.folders.some((f) => f.id === id);
  }

  private makeFolder(parentId: string, name: string, given?: string): string {
    const id = given ?? `folder${this.next++}`;
    this.folders.push({ id, parentId, name });
    if (this.isSearchLate) this.unlisted.add(id);
    return id;
  }
}

/**
 * With a disk, the fake keeps each file's bytes: an upload reads its local file from the disk (and fails
 * when it isn't there, as Drive's client does), its md5 is the bytes', and a download writes them back to
 * the disk. Without one, a local file's md5 is the receiptMd5 it is tagged with and nothing is read. An upload from
 * bytes needs no disk: the fake keeps a copy of them, and the md5 is theirs.
 */
export class FakeInboxDrive extends FakeDrive {
  moves: { fileId: string; opts: MoveOptions }[] = [];
  failMove: string | null = null;
  /** Each file's bytes by id, for the files the fake knows them for. */
  readonly bytes = new Map<string, Uint8Array>();

  constructor(readonly disk: MemoryDisk | null = null) {
    super();
  }

  /** A scanned file in `folderId`, with an MD5 and a MIME type (a PDF unless said otherwise). */
  addScan(folderId: string, id: string, name: string, md5: string, mimeType = "application/pdf"): DriveFile {
    const file = this.addFile(folderId, name);
    Object.assign(file, { id, md5Checksum: md5, mimeType });
    return file;
  }

  /** A file with its bytes in `folderId`, as a scanner puts one there: the md5 is the bytes'. */
  putFile(folderId: string, name: string, bytes: Uint8Array, mimeType = "application/pdf"): DriveFile {
    const file = this.addFile(folderId, name);
    Object.assign(file, { md5Checksum: md5Of(bytes), mimeType, modifiedTime: file.createdTime });
    this.bytes.set(file.id, Uint8Array.from(bytes));
    return file;
  }

  /**
   * An upload keeps the ID it is given (from `generateIds`), or gets one of its own ("upload1", ...), apart
   * from the scans' "file<n>" ids.
   */
  override async upload(opts: UploadOptions): Promise<DriveFile> {
    checkUploadSource(opts);
    const bytes =
      opts.bytes !== undefined
        ? Uint8Array.from(opts.bytes)
        : this.disk
          ? await this.disk.readFile(opts.localPath)
          : null;
    const file = await super.upload(opts);
    Object.assign(file, {
      md5Checksum: bytes ? md5Of(bytes) : opts.appProperties?.receiptMd5,
      mimeType: opts.mimeType,
      modifiedTime: file.createdTime,
    });
    if (bytes) this.bytes.set(file.id, bytes);
    return file;
  }

  protected override uploadId(opts: UploadOptions): string {
    return opts.id ?? `upload${this.uploads.length}`;
  }

  /** SharedDrive.download: the file's bytes to the disk at `localPath`. */
  async download(fileId: string, localPath: string): Promise<void> {
    const bytes = this.bytesOf(fileId);
    if (!this.disk) throw new Error(`The fake Drive holds no bytes for ${fileId}`);
    await this.disk.writeFile(localPath, bytes);
  }

  /** SharedDrive.readBytes: a copy of the file's bytes, refused as the wrapper refuses them past the limit. */
  async readBytes(fileId: string, maxBytes: number): Promise<Uint8Array> {
    checkByteLimit(maxBytes);
    const bytes = this.bytesOf(fileId);
    if (bytes.length > maxBytes) throw new FileTooLargeError(fileId, maxBytes);
    return Uint8Array.from(bytes);
  }

  private bytesOf(fileId: string): Uint8Array {
    if (!this.files.some((f) => f.id === fileId)) throw new Error(`No file ${fileId}`);
    const bytes = this.bytes.get(fileId);
    if (!bytes) throw new Error(`The fake Drive holds no bytes for ${fileId}`);
    return bytes;
  }

  async moveFile(fileId: string, opts: MoveOptions): Promise<DriveFile> {
    const file = this.files.find((f) => f.id === fileId);
    if (!file) throw new Error(`No file ${fileId}`);
    if (this.failMove === fileId) throw new Error("Drive is down");
    if (file.folderId !== opts.from) throw new Error(`File ${fileId} is not in folder ${opts.from}`);
    if (opts.properties) this.applyProperties(file, opts.properties);
    this.moves.push({ fileId, opts });
    file.folderId = opts.to;
    file.parents = [opts.to];
    file.name = opts.name;
    if (opts.appProperties) file.appProperties = { ...file.appProperties, ...opts.appProperties };
    return this.given(file);
  }
}
