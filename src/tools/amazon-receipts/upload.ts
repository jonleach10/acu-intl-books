// Puts receipt PDFs into their month folders in the shared drive. Each file carries the document it
// came from in appProperties (order ID + document id), so a later run finds it again instead of
// uploading a second copy: e.g. a second charge for the same order arriving in a later week.
// New files get their base name, with a (n) suffix when the folder already has it (naming.ts).

import type { DriveFile, SharedDrive } from "../../shared/google/drive";
import { comparableName, resolveNames } from "./naming";

export const DOC_KEY_PROPERTY = "amazonDocKey";

export type DrivePort = Pick<
  SharedDrive,
  | "driveId"
  | "findFolder"
  | "findFolders"
  | "createFolder"
  | "listFileNames"
  | "listFiles"
  | "findByAppProperty"
  | "upload"
>;

export interface ReceiptToUpload {
  orderId: string;
  /** orders.ts documentId: a hash of the PDF, or `order-summary`. */
  documentId: string;
  /** From naming.ts, without a (n) suffix. */
  baseName: string;
  localPath: string;
  /** Folder names from the drive root to the month folder (config.ts monthFolderPath). */
  folderPath: readonly string[];
}

export interface ReceiptFile {
  id: string;
  name: string; // uploaded or reused Drive file
}

export type UploadOutcome =
  | { status: "uploaded" | "reused"; file: ReceiptFile }
  /** Dry run: the name it would get; nothing is uploaded, so there is no id. */
  | { status: "would-upload"; file: ReceiptFile }
  /** reuseByName: unkeyed files that could be this document, but not certainly; nothing uploaded. */
  | { status: "ambiguous-name"; candidates: string[] }
  /** The run was told to stop before this document's upload. */
  | { status: "not-reached" };

export function amazonDocKey(orderId: string, documentId: string): string {
  return `${orderId}/${documentId}`;
}

/**
 * One outcome per receipt, in input order. Receipts with the same document (a shared invoice)
 * get the same file. A dry run reads the drive but creates and uploads nothing.
 *
 * `reuseByName` (a run with `realFolders`): a document with no keyed file reuses the one unkeyed
 * file in its folder whose name is its base name (a "(n)" suffix aside), as hand-uploaded invoices are.
 * Several documents of one order wanting one name share as many files of that name, one each. Otherwise,
 * when two documents want that name, or two files have it, none is reused or uploaded: `ambiguous-name`.
 *
 * `under` wraps each upload, by its document's key: on the write path the upload joins that key's Change.
 * A folder made isn't wrapped, so it is a Change of its own.
 *
 * `shouldStop`, the run lock's, is asked before each upload: once true, the documents left come back `not-reached`.
 */
export async function uploadReceipts(
  drive: DrivePort,
  receipts: readonly ReceiptToUpload[],
  opts: {
    dryRun: boolean;
    reuseByName?: boolean;
    under?: <T>(key: string, body: () => Promise<T>) => Promise<T>;
    shouldStop?: (() => boolean) | undefined;
  },
): Promise<UploadOutcome[]> {
  const under = opts.under ?? (<T>(_key: string, body: () => Promise<T>) => body());
  const documents = new Map<string, ReceiptToUpload>();
  for (const r of receipts) {
    const key = amazonDocKey(r.orderId, r.documentId);
    const seen = documents.get(key);
    if (seen && (seen.baseName !== r.baseName || seen.folderPath.join("/") !== r.folderPath.join("/"))) {
      throw new Error(`The same document ${key} was given two names or folders: ${seen.baseName}, ${r.baseName}`);
    }
    documents.set(key, r);
  }

  const byFolder = new Map<string, [string, ReceiptToUpload][]>();
  for (const [key, r] of documents) {
    const folder = r.folderPath.join("/");
    byFolder.set(folder, [...(byFolder.get(folder) ?? []), [key, r]]);
  }

  const outcomes = new Map<string, UploadOutcome>();
  for (const docs of byFolder.values()) {
    const folderIds = await findMonthFolders(drive, docs[0]![1].folderPath, !opts.dryRun);
    const [folderId] = folderIds;

    let fresh: [string, ReceiptToUpload][] = [];
    for (const [key, r] of docs) {
      const existing = await findByDocKey(drive, folderIds, key);
      const file = [...existing].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))[0];
      if (file) outcomes.set(key, { status: "reused", file: { id: file.id, name: file.name } });
      else fresh.push([key, r]);
    }
    if (opts.reuseByName && folderIds.length > 0 && fresh.length > 0) {
      const unkeyed = (await filesIn(drive, folderIds)).filter((f) => !f.appProperties?.[DOC_KEY_PROPERTY]);
      const wanting = new Map<string, [string, ReceiptToUpload][]>();
      for (const doc of fresh) wanting.set(doc[1].baseName, [...(wanting.get(doc[1].baseName) ?? []), doc]);
      fresh = [];
      for (const [baseName, group] of wanting) {
        const named = unkeyed.filter((f) => comparableName(f.name) === baseName);
        if (named.length === 0) {
          fresh.push(...group);
          continue;
        }
        // One name means one amount and date; within one order such documents are interchangeable, so
        // as many documents as files get one file each: documents by id, files by name.
        const oneOrder = group.every(([, r]) => r.orderId === group[0]![1].orderId);
        if (named.length === group.length && (group.length === 1 || oneOrder)) {
          const docs = [...group].sort(([, a], [, b]) => (a.documentId < b.documentId ? -1 : a.documentId > b.documentId ? 1 : 0));
          const files = [...named].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
          docs.forEach(([key], i) => outcomes.set(key, { status: "reused", file: { id: files[i]!.id, name: files[i]!.name } }));
        } else {
          for (const [key] of group) outcomes.set(key, { status: "ambiguous-name", candidates: named.map((f) => f.name) });
        }
      }
    }
    if (fresh.length === 0) continue;

    const names = resolveNames(
      fresh.map(([, r]) => r.baseName),
      (await Promise.all(folderIds.map((id) => drive.listFileNames(id)))).flat(),
    );
    for (const [i, [key, r]] of fresh.entries()) {
      if (opts.dryRun || !folderId) {
        outcomes.set(key, { status: "would-upload", file: { id: "", name: names[i]! } });
        continue;
      }
      if (opts.shouldStop?.()) {
        outcomes.set(key, { status: "not-reached" });
        continue;
      }
      const file = await under(key, () =>
        drive.upload({
          folderId,
          name: names[i]!,
          localPath: r.localPath,
          mimeType: "application/pdf",
          appProperties: { [DOC_KEY_PROPERTY]: key },
        }),
      );
      outcomes.set(key, { status: "uploaded", file: { id: file.id, name: file.name } });
    }
  }

  return receipts.map((r) => outcomes.get(amazonDocKey(r.orderId, r.documentId))!);
}

/** The files with this document's key, in any of a month's folders. */
export async function findByDocKey(
  drive: Pick<SharedDrive, "findByAppProperty">,
  folderIds: readonly string[],
  key: string,
): Promise<DriveFile[]> {
  return (await Promise.all(folderIds.map((id) => drive.findByAppProperty(id, DOC_KEY_PROPERTY, key)))).flat();
}

/** The folder's id, creating missing folders when `create`; null when it is missing and not created. */
export async function findFolderPath(drive: Pick<DrivePort, "driveId" | "findFolder" | "createFolder">, names: readonly string[], create: boolean): Promise<string | null> {
  let parentId = drive.driveId;
  for (const name of names) {
    const found = await drive.findFolder(parentId, name);
    if (found) parentId = found;
    else if (create) parentId = await drive.createFolder(parentId, name);
    else return null;
  }
  return parentId;
}

type MonthFolderPort = Pick<SharedDrive, "driveId" | "findFolder" | "findFolders" | "createFolder">;

/**
 * A month's folders, the oldest first: two Macs can each make one. A receipt goes in the first, and may lie in any
 * of them. None when there is none, unless `create`, which makes it. `path` is monthFolderPath's, or the path of a folder for
 * receipts that are set aside, of which there can be two in the same way: any other folder that is there twice is an error,
 * so it is `findFolderPath`'s to find.
 */
export async function findMonthFolders(drive: MonthFolderPort, path: readonly string[], create: boolean): Promise<string[]> {
  const above = await findFolderPath(drive, path.slice(0, -1), create);
  if (above === null) return [];
  const name = path.at(-1)!;
  const found = await drive.findFolders(above, name);
  return found.length > 0 || !create ? found : [await drive.createFolder(above, name)];
}

/** The files in these folders, as `findMonthFolders` gives them. */
export async function filesIn(drive: Pick<SharedDrive, "listFiles">, folderIds: readonly string[]): Promise<DriveFile[]> {
  return (await Promise.all(folderIds.map((id) => drive.listFiles(id)))).flat();
}

/** Every folder of a year's months with its files, a month's older folder first. `path` is as a report shows it. */
export async function listMonthFolders(
  drive: MonthFolderPort & Pick<SharedDrive, "listFiles">,
  monthPath: (month: number) => readonly string[],
): Promise<{ path: string; month: number; folderId: string; files: DriveFile[] }[]> {
  const folders = [];
  for (let month = 1; month <= 12; month++) {
    const path = monthPath(month);
    for (const folderId of await findMonthFolders(drive, path, false))
      folders.push({ path: path.join(" / "), month, folderId, files: await drive.listFiles(folderId) });
  }
  return folders;
}
