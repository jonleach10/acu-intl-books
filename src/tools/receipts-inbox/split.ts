// Splits one batch scan (a stack of receipts in one PDF, in the Drive folder above the receipts inbox) into
// one PDF per page, uploaded to the inbox as "<name>-<page>.pdf" for `pull` to pick up. The batch file stays
// where it is. Stops before any upload if a page name is already in the inbox. With `marks`, a split that stopped
// carries on where it left off, and the batch is marked once its last page is there. splitPdf and pageNames are
// pure; runSplit reads and writes through narrow ports.

import { createHash } from "node:crypto";
import { join } from "node:path";
import { PDFDocument } from "pdf-lib";
import type { DriveFile, SharedDrive } from "../../shared/google/drive";
import { type ChangeKeys, NO_KEYS } from "../../shared/write-path/changes";
import { findFolderPath } from "../amazon-receipts/upload";

const PDF = "application/pdf";
const FOLDER = "application/vnd.google-apps.folder";

/**
 * One single-page PDF per page of `bytes`, in page order. Each page says it was made at `now` (the clock
 * unless given), so the sandbox, which pins the clock, gets the same bytes every run.
 */
export async function splitPdf(bytes: Uint8Array, now?: () => Date): Promise<Uint8Array[]> {
  const doc = await PDFDocument.load(bytes, { ignoreEncryption: true });
  const pages: Uint8Array[] = [];
  for (const index of doc.getPageIndices()) {
    const one = await PDFDocument.create();
    if (now) {
      one.setCreationDate(now());
      one.setModificationDate(now());
    }
    const [page] = await one.copyPages(doc, [index]);
    one.addPage(page!);
    pages.push(await one.save());
  }
  return pages;
}

/** "<name without .pdf>-<page>.pdf" for pages 1..count. */
export function pageNames(name: string, count: number): string[] {
  const base = name.replace(/\.pdf$/i, "");
  return Array.from({ length: count }, (_, i) => `${base}-${i + 1}.pdf`);
}

export interface SplitPorts {
  drive: Pick<
    SharedDrive,
    "driveId" | "findFolder" | "createFolder" | "listFiles" | "listFileNames" | "download" | "upload"
  > &
    /** Needed for a split with marks. */
    Partial<Pick<SharedDrive, "setProperties">>;
  readFile: (path: string) => Promise<Uint8Array>;
  writeFile: (path: string, bytes: Uint8Array) => Promise<void>;
  makeDir: (path: string) => void;
  /** The clock each page's PDF dates are taken from. Defaults to the system clock; the sandbox pins it. */
  now?: () => Date;
  log: (line: string) => void;
  /** Tells the log which uploads are one Change; `NO_KEYS` by default. */
  keys?: ChangeKeys;
  /**
   * The command line's run lock, for a split with no marks: asked before the first page. A batch it began goes up whole,
   * since the next split refuses one whose first pages are in the inbox.
   */
  shouldStop?: () => boolean;
}

export interface SplitOptions {
  /** File name in the inbox's parent folder, e.g. "Scan 27.10.pdf". */
  name: string;
  /** The one file to take when a scanner has reused the name. */
  fileId?: string;
  /** Names the pages after this instead of `name`, so a reused name can't clash in the inbox. */
  pagesAs?: string;
  dryRun: boolean;
  /** Folder names from the drive root to the receipts inbox. */
  inboxPath: readonly string[];
  /** Local folder for the downloaded batch; the pages go in its `split` subfolder. */
  localDir: string;
  /** Lets a split that stopped carry on: see `SplitMarks`. Without it, a second go is refused by the page names. */
  marks?: SplitMarks;
}

/** What a page's mark says: which page it is, of which batch, and the checksum of the content it was split from. */
export interface PageMark {
  batchId: string;
  md5: string;
  page: number;
}

/** What a batch's own mark says: the checksum of the content that was split, and into how many pages. */
export interface BatchMark {
  md5: string;
  pages: number;
}

/**
 * What a split puts on Drive so that the next one can carry on where it stopped, and how it reads that back. The keys
 * and their form are the caller's. A file keeps its ID and its properties when somebody replaces its content, so both
 * marks hold the content's checksum. The two that read see nothing but the properties: they give the checksum that was
 * written there, and the split and `newBatches` compare it with the file's.
 */
export interface SplitMarks {
  /** Goes on a page with its upload, so no page is ever there without it. */
  ofPage: (mark: PageMark) => Record<string, string>;
  /** What `ofPage` wrote, from a file's properties; null for a file that isn't a page of any batch. */
  pageOf: (properties: Readonly<Record<string, string>>) => PageMark | null;
  /** Goes on the batch, once its last page is there. */
  ofBatch: (mark: BatchMark) => Record<string, string>;
  /**
   * The checksum the batch was split at, as `ofBatch` wrote it; null for one that has no mark. Undo removes no
   * property: it leaves the word `none` in the ones it takes back. That is no file's checksum, so give it as it is, and
   * the batch counts as not split.
   */
  splitAt: (properties: Readonly<Record<string, string>>) => string | null;
  /**
   * Where a page may have gone since: the month folders, Duplicates and the like, as folder names from the drive root.
   * A page there isn't uploaded again, and a name used there isn't used twice. A folder that isn't made yet is empty.
   * Each is read again before every page.
   */
  otherFolders: readonly (readonly string[])[];
}

export interface SplitPage {
  page: number;
  name: string;
  localPath: string;
  uploaded: boolean;
}

export interface SplitResult {
  /** The pages this split uploaded, or would in a dry run. */
  pages: SplitPage[];
  /** With `marks`: how many pages were there before it. Left out for a batch that was split already: nobody counted. */
  alreadyThere?: number;
}

export async function runSplit(ports: SplitPorts, opts: SplitOptions): Promise<SplitResult> {
  const { drive, log } = ports;
  if (opts.marks && !drive.setProperties) throw new Error("A split with marks needs a drive that can set them");
  const keys = ports.keys ?? NO_KEYS;
  const inboxId = await findFolderPath(drive, opts.inboxPath, false);
  if (inboxId === null) throw new Error(`No inbox folder at ${opts.inboxPath.join(" / ")}`);
  const parentId = await findFolderPath(drive, opts.inboxPath.slice(0, -1), false);
  if (parentId === null) throw new Error(`No folder at ${opts.inboxPath.slice(0, -1).join(" / ")}`);

  const batch = (await drive.listFiles(parentId)).filter(
    (f) => f.name === opts.name && f.mimeType !== FOLDER && (opts.fileId === undefined || f.id === opts.fileId),
  );
  if (batch.length !== 1)
    throw new Error(`${opts.name}: ${batch.length} files in ${opts.inboxPath.slice(0, -1).join(" / ")}`);

  const splitDir = join(opts.localDir, "split");
  ports.makeDir(splitDir);
  if (opts.marks) return splitWithMarks(ports, opts, opts.marks, { batch: batch[0]!, inboxId, parentId, splitDir });
  const source = join(opts.localDir, opts.name);
  await drive.download(batch[0]!.id, source);
  const parts = await splitPdf(await ports.readFile(source), ports.now);

  const names = pageNames(opts.pagesAs ?? opts.name, parts.length);
  const taken = new Set(await drive.listFileNames(inboxId));
  const clash = names.filter((n) => taken.has(n));
  if (clash.length > 0) throw new Error(`Already in the inbox: ${clash.join(", ")}`);

  const pages: SplitPage[] = [];
  for (const [i, bytes] of parts.entries()) {
    const name = names[i]!;
    const localPath = join(splitDir, name);
    await ports.writeFile(localPath, bytes);
    if (!opts.dryRun) {
      if (i === 0 && ports.shouldStop?.()) break;
      // Each page is its own Change.
      await keys.under(`${opts.name}#${i + 1}`, `Page ${i + 1} of ${opts.name}`, () =>
        drive.upload({ folderId: inboxId, name, localPath, mimeType: PDF }),
      );
    }
    pages.push({ page: i + 1, name, localPath, uploaded: !opts.dryRun });
    log(`page ${i + 1} → ${opts.inboxPath.join(" / ")} / ${name}`);
  }
  log(`\n${opts.dryRun ? "Would upload" : "Uploaded"} ${pages.length} pages of ${opts.name}`);
  return { pages };
}

/**
 * Throws unless the marks of a batch of `pages` pages read back as they were written, each as its own kind: a page or a
 * batch they lose would be split again later, and one taken for the other never would.
 */
function checkMarks(marks: SplitMarks, batchId: string, md5: string, pages: number): void {
  const ofBatch = marks.ofBatch({ md5, pages });
  const readsBack = Array.from({ length: pages }, (_, i) => i + 1).every((page) => {
    const ofPage = marks.ofPage({ batchId, md5, page });
    const read = marks.pageOf(ofPage);
    return read?.batchId === batchId && read.md5 === md5 && read.page === page && marks.splitAt(ofPage) === null;
  });
  if (!readsBack || marks.splitAt(ofBatch) !== md5 || marks.pageOf(ofBatch) !== null)
    throw new Error("The split's marks don't read back as they were written");
}

/**
 * A split that leaves its marks, and so can be stopped anywhere and started again. It looks at Drive again before each
 * page: a Mac that slept through its own run may wake up after the other one has carried on in its place. That leaves
 * the moment between a look and the upload after it: a page that another run puts up just then is there twice. A run
 * that has stopped or finished costs one page at most; two that are awake together can do it at page after page.
 */
async function splitWithMarks(
  ports: SplitPorts,
  opts: SplitOptions,
  marks: SplitMarks,
  at: { batch: DriveFile; inboxId: string; parentId: string; splitDir: string },
): Promise<SplitResult> {
  const { drive, log } = ports;
  const { batch, inboxId, parentId } = at;
  const keys = ports.keys ?? NO_KEYS;
  const splitAlready = (): SplitResult => {
    log(`${opts.name} is split already`);
    return { pages: [] };
  };
  const md5 = batch.md5Checksum;
  if (!md5) throw new Error(`Drive gives no checksum for ${opts.name}, so it can't be split safely`);
  if (marks.splitAt(batch.properties ?? {}) === md5) return splitAlready();

  // Local files and Changes go by the file's ID: two batches can have one name, and a name can hold a slash.
  const source = join(opts.localDir, `${batch.id}.pdf`);
  await drive.download(batch.id, source);
  const bytes = await ports.readFile(source);
  // A PDF cut short can still open, with fewer pages.
  if (createHash("md5").update(bytes).digest("hex") !== md5) throw new Error(`${opts.name} didn't arrive whole`);
  const parts = await splitPdf(bytes, ports.now);
  const count = parts.length;
  if (count === 0) throw new Error(`${opts.name} has no pages`);
  checkMarks(marks, batch.id, md5, count);
  const counted = `${count} ${count === 1 ? "page" : "pages"}`;
  const names = pageNames(opts.pagesAs ?? opts.name, count);

  const found = new Map<readonly string[], string>();
  /** The files in another folder. One that isn't there is looked for again each time: another run may make it. */
  const filesAt = async (path: readonly string[]): Promise<DriveFile[]> => {
    const folderId = found.get(path) ?? (await findFolderPath(drive, path, false));
    if (folderId === null) return [];
    found.set(path, folderId);
    return drive.listFiles(folderId);
  };
  const there = new Set<number>();
  /** Adds the pages that are there now to `there`, and says whether this content is marked as split by now. */
  const look = async (): Promise<boolean> => {
    // A page leaves the inbox for another folder, so the inbox comes first: filed in between, a page is seen twice, not
    // missed. The batch comes last: a run that finished meanwhile has marked it, wherever its pages have gone since.
    const inbox = await drive.listFiles(inboxId);
    const elsewhere = (await Promise.all(marks.otherFolders.map(filesAt))).flat();
    const now = (await drive.listFiles(parentId)).find((f) => f.id === batch.id);
    if (now === undefined || now.md5Checksum !== md5)
      throw new Error(`${opts.name} was replaced or moved while it was being split`);
    if (marks.splitAt(now.properties ?? {}) === md5) return true;

    const old = new Set<string>();
    for (const file of [...inbox, ...elsewhere]) {
      const mark = marks.pageOf(file.properties ?? {});
      if (mark?.batchId !== batch.id) continue;
      if (mark.md5 === md5) there.add(mark.page);
      // An old page that was filed under a name of its own is done with.
      else if (inbox.includes(file) || names.includes(file.name)) old.add(file.name);
    }
    if (old.size > 0)
      throw new Error(
        `${opts.name} was replaced by new content, and pages of the old content are still in the inbox or have the names of the new pages: ${[...old].join(", ")}. Move them to a folder of their own, then run again.`,
      );
    const taken = new Set([...inbox, ...elsewhere].map((f) => f.name));
    const clash = names.filter((name, i) => !there.has(i + 1) && taken.has(name));
    if (clash.length > 0) throw new Error(`Another file has the name already: ${clash.join(", ")}`);
    return false;
  };

  const pages: SplitPage[] = [];
  let split = await look();
  if (split) return splitAlready();
  const alreadyThere = there.size;
  for (const [i, bytes] of parts.entries()) {
    const page = i + 1;
    if (split) break;
    if (there.has(page)) continue;
    const name = names[i]!;
    const localPath = join(at.splitDir, `${batch.id}-${page}.pdf`);
    await ports.writeFile(localPath, bytes);
    if (!opts.dryRun) {
      const properties = marks.ofPage({ batchId: batch.id, md5, page });
      await keys.under(`${batch.id}#${page}`, `Page ${page} of ${opts.name}`, () =>
        drive.upload({ folderId: inboxId, name, localPath, mimeType: PDF, properties }),
      );
      there.add(page);
    }
    pages.push({ page, name, localPath, uploaded: !opts.dryRun });
    log(`page ${page} → ${opts.inboxPath.join(" / ")} / ${name}`);
    if (!opts.dryRun) split = await look();
  }
  if (!split && !opts.dryRun) {
    // The checksum of what was split, not of what the file holds by now.
    await keys.under(`${batch.id}#split`, `${opts.name} split into ${counted}`, () =>
      drive.setProperties!(batch.id, marks.ofBatch({ md5, pages: count })),
    );
  }
  const byOthers = count - alreadyThere - pages.length;
  log(
    `\n${opts.dryRun ? "Would upload" : "Uploaded"} ${pages.length} pages of ${opts.name}${alreadyThere > 0 ? `, ${alreadyThere} there already` : ""}${byOthers > 0 ? `, ${byOthers} by another run meanwhile` : ""}`,
  );
  return { pages, alreadyThere };
}
