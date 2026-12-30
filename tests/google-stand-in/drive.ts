// Drive v3's REST face over FakeInboxDrive, as a shared drive or as an account's My Drive (DriveSpace, #337): about,
// drives.list, files.list (with the query read by drive-query.ts),
// files.get (metadata, and bytes with alt=media), files.create (a folder, a spreadsheet, or a multipart upload, with a
// given ID), files.update (a move, or properties merged), files.copy (a spreadsheet), files.generateIds and
// permissions.list, with paging. Every write goes through the fake's own methods, so its records and its checks (Drive's
// property limits, a move from the wrong folder) hold here as they do for the port fakes. Synthetic data only.

import type { FakeInboxDrive } from "../../src/sandbox/fakes/drive";
import { FakeSheets } from "../../src/sandbox/fakes/sheets";
import type { DriveFile, PermissionInfo } from "../../src/shared/google/drive";
import { filterByQuery } from "./drive-query";
import {
  type Answer,
  type Call,
  GoogleError,
  intParam,
  jsonBody,
  multipartParts,
  notFound,
  onlyParams,
  page,
  Unsupported,
} from "./http";

const FOLDER_MIME = "application/vnd.google-apps.folder";
const SPREADSHEET_MIME = "application/vnd.google-apps.spreadsheet";

/**
 * What the fake's root is. `shared-drive`: a shared drive, which drives.list finds by name and `corpora: "drive"` lists.
 * `my-drive`: the signed-in account's My Drive root, as for an account outside the org (#337): it sees no shared drive,
 * `corpora: "user"` lists, and the query alias 'root' is the fake's root.
 */
export type DriveSpace = "shared-drive" | "my-drive";

export interface DriveModel {
  drive: FakeInboxDrive;
  space: DriveSpace;
  /** The shared drive's name, which drives.list finds it by. Unused in a My Drive. */
  driveName: string;
  account: { displayName: string; emailAddress: string };
  pageLimit: number;
  /** What files.get says a file's size is, by ID, where it isn't the size of the bytes held; null for no size. */
  sizes: Map<string, string | null>;
}

/** The metadata a create or an update may send. */
interface FileBody {
  id?: string;
  name?: string;
  mimeType?: string;
  parents?: string[];
  appProperties?: Record<string, string>;
  properties?: Record<string, string>;
}

/** Answers a Drive call, or null when the path isn't Drive's. */
export function driveCall(model: DriveModel, call: Call): Promise<Answer> | null {
  const { method, path } = call;
  const route = (pattern: RegExp): string[] | null => pattern.exec(path)?.slice(1) ?? null;
  if (method === "GET" && path === "/drive/v3/about") return about(model, call);
  if (method === "GET" && path === "/drive/v3/drives") return drivesList(model, call);
  if (method === "GET" && path === "/drive/v3/files") return filesList(model, call);
  if (method === "POST" && path === "/drive/v3/files") return filesCreate(model, call);
  if (method === "POST" && path === "/upload/drive/v3/files") return upload(model, call);
  if (method === "GET" && path === "/drive/v3/files/generateIds") return generateIds(model, call);
  let m: string[] | null;
  if ((m = route(/^\/drive\/v3\/files\/([^/]+)\/copy$/)) && method === "POST") return copy(model, call, m[0]!);
  if ((m = route(/^\/drive\/v3\/files\/([^/]+)\/permissions$/)) && method === "GET")
    return permissions(model, call, m[0]!);
  if ((m = route(/^\/drive\/v3\/files\/([^/]+)$/))) {
    if (method === "GET") return filesGet(model, call, m[0]!);
    if (method === "PATCH") return filesUpdate(model, call, m[0]!);
  }
  return null;
}

async function about(model: DriveModel, call: Call): Promise<Answer> {
  onlyParams(call, []);
  return { json: { kind: "drive#about", user: { kind: "drive#user", ...model.account } } };
}

async function drivesList(model: DriveModel, call: Call): Promise<Answer> {
  onlyParams(call, ["q", "pageSize", "pageToken"]);
  const q = call.params.get("q") ?? "";
  const named = /^name = '((?:[^'\\]|\\.)*)'$/.exec(q.trim());
  if (q !== "" && named === null) throw new Unsupported(`the shared drives query "${q}"`);
  const name = named?.[1]?.replace(/\\(.)/g, "$1");
  const visible =
    model.space === "shared-drive" ? [{ kind: "drive#drive", id: model.drive.driveId, name: model.driveName }] : [];
  const drives = visible.filter((d) => name === undefined || d.name === name);
  const { items, nextPageToken } = page(drives, call, {
    sizeParam: "pageSize",
    defaultSize: 10,
    limit: model.pageLimit,
  });
  return { json: { kind: "drive#driveList", drives: items, ...(nextPageToken ? { nextPageToken } : {}) } };
}

async function filesList(model: DriveModel, call: Call): Promise<Answer> {
  onlyParams(call, [
    "q",
    "corpora",
    "driveId",
    "includeItemsFromAllDrives",
    "supportsAllDrives",
    "pageSize",
    "pageToken",
  ]);
  const corpora = call.params.get("corpora");
  const allDrives = () => {
    if (call.params.get("includeItemsFromAllDrives") !== "true" || call.params.get("supportsAllDrives") !== "true") {
      throw new GoogleError(400, "A shared drive list needs includeItemsFromAllDrives and supportsAllDrives");
    }
  };
  if (corpora === "drive") {
    if (model.space !== "shared-drive" || call.params.get("driveId") !== model.drive.driveId) {
      throw notFound(`Shared drive not found: ${call.params.get("driveId")}`);
    }
    allDrives();
  } else if (corpora === "allDrives") {
    if (call.params.has("driveId")) throw new GoogleError(400, "driveId can't be given with corpora allDrives");
    allDrives();
  } else if (corpora === "user" && model.space === "my-drive") {
    if (call.params.has("driveId")) throw new GoogleError(400, "driveId can't be given with corpora user");
  } else {
    throw new Unsupported(`files.list with corpora ${corpora ?? "(none)"} on a ${model.space}`);
  }
  const root = model.space === "my-drive" ? { root: model.drive.driveId } : {};
  const matches = filterByQuery(model.drive.entries(), call.params.get("q") ?? "", root);
  const { items, nextPageToken } = page(matches, call, {
    sizeParam: "pageSize",
    defaultSize: 100,
    limit: model.pageLimit,
  });
  return {
    json: { kind: "drive#fileList", files: items.map(asGoogleFile), ...(nextPageToken ? { nextPageToken } : {}) },
  };
}

async function filesGet(model: DriveModel, call: Call, id: string): Promise<Answer> {
  onlyParams(call, ["supportsAllDrives", "alt"]);
  const file = await held(model, id);
  const alt = call.params.get("alt");
  if (alt === "media") {
    const bytes = model.drive.bytes.get(id);
    if (bytes === undefined) throw new GoogleError(400, `The fake Drive holds no bytes for ${id}`);
    return { bytes, type: file.mimeType ?? "application/octet-stream" };
  }
  if (alt !== null && alt !== "json") throw new Unsupported(`files.get with alt=${alt}`);
  // Google gives the shared drive an item is on, and nothing for one in a My Drive.
  const drive = model.space === "shared-drive" ? { driveId: model.drive.driveId } : {};
  // Drive gives a size, as text, for a file with bytes of its own.
  const size = model.sizes.has(id) ? model.sizes.get(id) : model.drive.bytes.get(id)?.length.toString();
  return { json: { ...asGoogleFile(file), ...drive, ...(size == null ? {} : { size }) } };
}

/** A folder or a spreadsheet, from metadata alone. */
async function filesCreate(model: DriveModel, call: Call): Promise<Answer> {
  onlyParams(call, ["supportsAllDrives"]);
  const body = jsonBody<FileBody>(call);
  const parent = oneParent(body);
  const name = body.name ?? "Untitled";
  let id: string;
  if (body.mimeType === FOLDER_MIME) {
    if (body.id !== undefined && model.drive.folders.some((f) => f.id === body.id)) {
      throw new GoogleError(409, "A file already exists with the provided ID.");
    }
    id = await model.drive.createFolder(parent, name, body.id);
  } else if (body.mimeType === SPREADSHEET_MIME) {
    if (body.id !== undefined) throw new Unsupported("a spreadsheet made with a given ID");
    id = await model.drive.createSpreadsheet(parent, name);
  } else {
    throw new Unsupported(`files.create with no media for the type ${body.mimeType ?? "(none)"}`);
  }
  return { json: asGoogleFile(await model.drive.getFile(id)) };
}

/** A media upload: googleapis sends the metadata and the bytes as one multipart body. */
async function upload(model: DriveModel, call: Call): Promise<Answer> {
  onlyParams(call, ["supportsAllDrives", "uploadType"]);
  if (call.params.get("uploadType") !== "multipart") {
    throw new Unsupported(`an upload of type ${call.params.get("uploadType") ?? "(none)"}`);
  }
  const [meta, media, ...more] = multipartParts(call);
  if (!meta || !media || more.length > 0)
    throw new GoogleError(400, "A multipart upload has a metadata part and a media part");
  const body = JSON.parse(meta.bytes.toString("utf8")) as FileBody;
  if (body.id !== undefined && model.drive.files.some((f) => f.id === body.id)) {
    throw new GoogleError(409, "A file already exists with the provided ID.");
  }
  const file = await model.drive.upload({
    ...(body.id === undefined ? {} : { id: body.id }),
    folderId: oneParent(body),
    name: body.name ?? "Untitled",
    bytes: media.bytes,
    mimeType: media.headers["content-type"] ?? body.mimeType ?? "application/octet-stream",
    ...(body.appProperties === undefined ? {} : { appProperties: body.appProperties }),
    ...(body.properties === undefined ? {} : { properties: body.properties }),
  });
  return { json: asGoogleFile(file) };
}

/** A move (addParents and removeParents, with the new name), or public properties merged. */
async function filesUpdate(model: DriveModel, call: Call, id: string): Promise<Answer> {
  onlyParams(call, ["supportsAllDrives", "addParents", "removeParents"]);
  const file = await held(model, id);
  const body = jsonBody<FileBody>(call);
  const to = call.params.get("addParents");
  const from = call.params.get("removeParents");
  if (to !== null || from !== null) {
    if (to === null || from === null)
      throw new Unsupported("files.update with only one of addParents and removeParents");
    const moved = await model.drive.moveFile(id, {
      from,
      to,
      name: body.name ?? file.name,
      ...(body.appProperties === undefined ? {} : { appProperties: body.appProperties }),
      ...(body.properties === undefined ? {} : { properties: body.properties }),
    });
    return { json: asGoogleFile(moved) };
  }
  const keys = Object.keys(body);
  if (keys.length !== 1 || keys[0] !== "properties") {
    throw new Unsupported(`files.update of ${keys.join(", ") || "nothing"} without a move`);
  }
  return { json: asGoogleFile(await model.drive.setProperties(id, body.properties!)) };
}

/** A copy of a spreadsheet beside it, under a new name: a new file whose ID opens a copy of the sheet. */
async function copy(model: DriveModel, call: Call, id: string): Promise<Answer> {
  onlyParams(call, ["supportsAllDrives"]);
  const file = await held(model, id);
  const spreadsheets = model.drive.spreadsheets;
  if (file.mimeType !== SPREADSHEET_MIME || !spreadsheets.has(id))
    throw new Unsupported("a copy of anything but a spreadsheet");
  const body = jsonBody<FileBody>(call);
  let n = 1;
  while (spreadsheets.has(`copy${n}`)) n++;
  const copyId = `copy${n}`;
  const sheet = new FakeSheets();
  sheet.tabs = structuredClone(spreadsheets.sheet(id).tabs);
  spreadsheets.add(copyId, sheet);
  model.drive.placeSpreadsheet(file.parents?.[0] ?? model.drive.driveId, copyId, body.name ?? `Copy of ${file.name}`);
  return { json: asGoogleFile(await model.drive.getFile(copyId)) };
}

async function generateIds(model: DriveModel, call: Call): Promise<Answer> {
  onlyParams(call, ["count", "space", "type"]);
  if ((call.params.get("space") ?? "drive") !== "drive" || (call.params.get("type") ?? "files") !== "files") {
    throw new Unsupported(`generateIds for space ${call.params.get("space")} and type ${call.params.get("type")}`);
  }
  const ids = await model.drive.generateIds(intParam(call, "count", 10));
  return { json: { kind: "drive#generatedIds", space: "drive", ids } };
}

async function permissions(model: DriveModel, call: Call, id: string): Promise<Answer> {
  onlyParams(call, ["supportsAllDrives", "pageSize", "pageToken"]);
  let all: PermissionInfo[];
  try {
    all = await model.drive.listPermissions(id);
  } catch {
    throw notFound(`File not found: ${id}.`);
  }
  const { items, nextPageToken } = page(all, call, { sizeParam: "pageSize", defaultSize: 100, limit: model.pageLimit });
  return {
    json: {
      kind: "drive#permissionList",
      permissions: items.map((p) => ({
        kind: "drive#permission",
        id: p.id,
        type: p.type,
        role: p.role,
        deleted: p.deleted,
        ...(p.emailAddress ? { emailAddress: p.emailAddress } : {}),
        ...(p.domain ? { domain: p.domain } : {}),
        ...(p.displayName ? { displayName: p.displayName } : {}),
        ...(p.expirationTime ? { expirationTime: p.expirationTime } : {}),
        permissionDetails: [{ permissionType: "file", role: p.role, inherited: p.inherited }],
      })),
      ...(nextPageToken ? { nextPageToken } : {}),
    },
  };
}

/** A file or folder the fake holds; Drive's 404 when it holds none. */
async function held(model: DriveModel, id: string): Promise<DriveFile> {
  try {
    return await model.drive.getFile(id);
  } catch {
    throw notFound(`File not found: ${id}.`);
  }
}

function oneParent(body: FileBody): string {
  if (body.parents?.length !== 1) throw new GoogleError(400, "A file on a shared drive has exactly one parent");
  return body.parents[0]!;
}

/**
 * A file as Drive's JSON gives it. Drive always gives a link: where the fake holds none, the stand-in makes Drive's
 * shape of one. The fake's own bookkeeping (folderId) stays out.
 */
function asGoogleFile(file: DriveFile): Record<string, unknown> {
  const parents = file.parents ?? ("folderId" in file ? [String(file.folderId)] : undefined);
  const link =
    file.webViewLink ||
    (file.mimeType === SPREADSHEET_MIME
      ? `https://docs.google.com/spreadsheets/d/${file.id}/edit?usp=drivesdk`
      : `https://drive.google.com/file/d/${file.id}/view?usp=drivesdk`);
  return {
    kind: "drive#file",
    id: file.id,
    name: file.name,
    // A file a test made with no type has none here either, as the port fakes give it.
    ...(file.mimeType ? { mimeType: file.mimeType } : {}),
    webViewLink: link,
    appProperties: { ...file.appProperties },
    properties: { ...(file.properties ?? {}) },
    ...(parents ? { parents } : {}),
    ...(file.md5Checksum ? { md5Checksum: file.md5Checksum } : {}),
    ...(file.createdTime ? { createdTime: file.createdTime } : {}),
    ...(file.modifiedTime ? { modifiedTime: file.modifiedTime } : {}),
    trashed: file.trashed === true,
  };
}
