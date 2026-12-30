// The receipts-inbox `pull-email` run: each email under a Gmail label (or matching a search) becomes
// PDFs in the Drive inbox, listed in the manifest unread, just like a scan after `pull`. A PDF
// attachment is taken as it is; an email without one is printed with its sender and date on top. A photo
// becomes a PDF of its own (PHOTOS_COME_IN in email-pictures.ts switches that).
// Gmail is only read. An email already in the manifest is skipped; a file an earlier pull uploaded
// but did not list (it stopped half way) is listed rather than uploaded again. Given the target's folders,
// a document already anywhere in them (filed in a month folder, in Duplicates, ...) is not uploaded again
// either, and an email all of whose documents are there counts as already in.

import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Config, type DriveTarget, fillTemplate } from "../../shared/config";
import { AuthError } from "../../shared/google-errors";
import type { DriveFile, SharedDrive } from "../../shared/google/drive";
import type { PicturePort } from "../../shared/reading/picture";
import { type ChangeKeys, NO_KEYS } from "../../shared/write-path/changes";
import { findFolderPath } from "../amazon-receipts/upload";
import {
  documentsOf,
  type EmailDocument,
  emailWhy,
  type GmailPart,
  inboxName,
  parseMessage,
  printableHtml,
  senderAndDayInLine,
  uniqueInboxName,
  withTextPieces,
} from "./email";
import { photoHtml, PHOTOS_COME_IN, picturesOf } from "./email-pictures";
import { listInboxes } from "./inboxes";
import type { Manifest, ManifestEntry } from "./manifest";

export interface GmailPort {
  labelId(name: string): Promise<string | null>;
  listMessageIds(opts: { labelId?: string; query?: string }): Promise<string[]>;
  getMessage(id: string): Promise<GmailPart>;
  getAttachment(messageId: string, attachmentId: string): Promise<Buffer>;
}

export interface PullEmailPorts {
  gmail: GmailPort;
  drive: Pick<
    SharedDrive,
    "driveId" | "findFolder" | "createFolder" | "listFiles" | "upload" | "findAnywhereByAppProperty" | "parentOf"
  >;
  /** print.ts printHtml: an HTML page to PDF bytes. */
  print: (html: string) => Promise<Buffer>;
  /** Opens the emails' pictures. Without it none can be opened, so an email with one has something left out. */
  pictures?: PicturePort;
  /** Makes the local folder. Defaults to mkdirSync, recursive; the sandbox passes its in-memory disk. */
  makeDir?: (path: string) => void;
  /** Writes a local copy. Defaults to writeFileSync; the sandbox passes its in-memory disk. */
  writeFile?: (path: string, bytes: Uint8Array) => void;
  log: (line: string) => void;
  /** Tells the log which uploads are one Change; `NO_KEYS` by default. */
  keys?: ChangeKeys;
  /** The run lock's: asked before each email's first upload. An email it began is finished: its documents belong together. */
  shouldStop?: () => boolean;
}

export interface PullEmailOptions {
  dryRun: boolean;
  /** The Gmail label to read; or null with a `query`. */
  label: string | null;
  /** A Gmail search instead of the label. */
  query: string | null;
  /** Each receipts inbox to look in (receiptsInboxPath), newest first. New PDFs go into the first. */
  inboxPaths: readonly (readonly string[])[];
  /** Where the PDFs are kept locally (downloads/receipts-inbox). */
  localDir: string;
  manifest: Manifest;
  /**
   * The target's folders for each of those years, where an earlier upload of an email's document may sit by now.
   * Without them, only the inboxes are looked in.
   */
  targetFolders?: readonly TargetFolders[];
  /**
   * For the app, which finds its scans on Drive: only what isn't there yet goes up, from memory. A document already in
   * an inbox is left as it is, nothing is written to this Mac, and the manifest comes back as it was given.
   */
  uploadOnly?: true;
  /** For the tests alone, which run it both ways; `PHOTOS_COME_IN` when left out. */
  photosComeIn?: boolean;
}

/** A Drive target's folders: every folder under `root`, except those under a path in `notTarget`. */
export interface TargetFolders {
  /** Folder names from the drive's root to the target's own: the year folder, or the test folder in it. */
  root: string[];
  /** Folders under `root` that are another target's: production's year folder holds the test folder. */
  notTarget: string[][];
}

/**
 * The Drive target's folders for a year: the test folder in the year folder for the test copy; for production, the
 * year folder less the test folder in it, which is the test copy's. Pure.
 */
export function targetFoldersFor(
  config: Pick<Config, "yearFolderTemplate" | "testDriveFolder">,
  target: DriveTarget,
  year: number,
): TargetFolders {
  const yearFolder = fillTemplate(config.yearFolderTemplate, year, 1);
  if (target.testFolder !== null) return { root: [yearFolder, target.testFolder], notTarget: [] };
  return { root: [yearFolder], notTarget: config.testDriveFolder ? [[yearFolder, config.testDriveFolder]] : [] };
}

export interface PulledEmail {
  messageId: string;
  part: number;
  driveName: string;
  from: string;
  subject: string;
  dateText: string;
  kind: EmailDocument["kind"];
}

export interface PullEmailResult {
  dryRun: boolean;
  /** With the new entries; unchanged in a dry run and with `uploadOnly`. */
  manifest: Manifest;
  /** The documents that came in, or would. With `uploadOnly`, also those of an email that then failed. */
  pulled: PulledEmail[];
  /** Emails found that the manifest already holds, or whose documents were all in the target's folders. */
  alreadyIn: number;
  problems: string[];
  /**
   * The message IDs of the emails it didn't get to the end of, since one failed or it was told to stop: documents of
   * theirs may not be in Drive. Empty in a dry run.
   */
  unfinished: string[];
  /** The numbers of the documents of each email it got to the end of, by message ID. */
  parts: ReadonlyMap<string, readonly number[]>;
  /**
   * The message IDs of those emails that have an attachment which didn't come in and could be a receipt. None of them is
   * done, whatever becomes of its documents.
   */
  leftOut: string[];
  /** The sender and day of each of those, in the same order. */
  leftOutFrom: string[];
  /** How many pictures of those emails were left out for being small. */
  smallPictures: number;
  /** The sender and day of each email that had nothing but small pictures attached. */
  onlySmallPictures: string[];
  /** The sender and day of each email that had one attached as a file beside a PDF or a photo, and isn't in `leftOut`. */
  besideSmallPictures: string[];
}

const PDF = "application/pdf";

export async function pullEmail(ports: PullEmailPorts, opts: PullEmailOptions): Promise<PullEmailResult> {
  const { gmail, drive, log } = ports;
  const uploadOnly = opts.uploadOnly === true;
  const keys = ports.keys ?? NO_KEYS;
  const makeDir = ports.makeDir ?? ((path: string) => void mkdirSync(path, { recursive: true }));
  const writeFile = ports.writeFile ?? writeFileSync;
  const manifest: Manifest = structuredClone(opts.manifest);

  let ids: string[];
  if (opts.label !== null) {
    const labelId = await gmail.labelId(opts.label);
    if (labelId === null)
      throw new Error(`No Gmail label "${opts.label}". Create it in Gmail and put it on the receipt emails.`);
    ids = await gmail.listMessageIds({ labelId });
  } else if (opts.query !== null) {
    ids = await gmail.listMessageIds({ query: opts.query });
  } else {
    throw new Error("pull-email needs a label or a query");
  }

  const known = new Set(manifest.entries.flatMap((e) => (e.source ? [e.source.gmailMessageId] : [])));
  const fresh = ids.filter((id) => !known.has(id));
  log(`Gmail: ${ids.length} emails; ${ids.length - fresh.length} already in the manifest`);

  const inboxes = await listInboxes(drive, opts.inboxPaths);
  const uploadTo = inboxes[0]!.id;
  const inboxIds = new Set(inboxes.map((inbox) => inbox.id));
  const inInbox = inboxes.flatMap((inbox) => inbox.files);
  const inTarget = opts.targetFolders ? await targetFolderCheck(drive, opts.targetFolders) : null;
  if (!opts.dryRun && !uploadOnly) makeDir(opts.localDir);
  // Names in use: in the manifest, in an inbox folder, or given earlier in this run (dry run too).
  const taken = new Set([...manifest.entries.map((e) => e.driveName), ...inInbox.map((f) => f.name)]);

  const pulled: PulledEmail[] = [];
  const problems: string[] = [];
  const unfinished = new Set(fresh);
  const parts = new Map<string, number[]>();
  const leftOut: string[] = [];
  const leftOutFrom: string[] = [];
  let smallPictures = 0;
  const onlySmallPictures: string[] = [];
  const besideSmallPictures: string[] = [];
  let foundElsewhere = 0;
  emails: for (const id of fresh) {
    let begun = false;
    try {
      // One drive-wide query per new email: its documents in the target's folders other than the inboxes.
      const elsewhere: DriveFile[] = [];
      if (inTarget) {
        for (const file of await drive.findAnywhereByAppProperty("gmailMessageId", id)) {
          const parent = file.parents?.[0];
          if (parent !== undefined && !inboxIds.has(parent) && (await inTarget(parent))) elsewhere.push(file);
        }
      }
      const parsed = parseMessage(id, await gmail.getMessage(id));
      const pieces: Buffer[] = [];
      for (const { attachmentId } of parsed.textPieces) pieces.push(await gmail.getAttachment(id, attachmentId));
      const message = withTextPieces(parsed, pieces);
      /** The file an earlier pull uploaded for this document, still in an inbox. */
      const earlierOf = (part: number): DriveFile | undefined =>
        inInbox.find((f) => f.appProperties.gmailMessageId === id && f.appProperties.part === String(part));
      // A document already in one of the target's folders (filed, or set aside) isn't pulled again.
      const isThere = (part: number): boolean =>
        elsewhere.some((f) => f.appProperties.part === String(part)) || (uploadOnly && earlierOf(part) !== undefined);
      const { photos, jpegs, small, isSmallAttached, isSomethingLeftOut } = await picturesOf(
        message,
        {
          pictures: ports.pictures,
          fetch: async ({ attachmentId, data }) =>
            attachmentId === null ? Buffer.from(data ?? "", "base64url") : gmail.getAttachment(id, attachmentId),
          isThere,
        },
        opts.photosComeIn ?? PHOTOS_COME_IN,
      );
      const docs = documentsOf(message, photos);
      const entries: ManifestEntry[] = [];
      const done: PulledEmail[] = [];
      const takenHere = new Set(taken);
      for (const doc of docs) {
        if (isThere(doc.part)) continue;
        // It keeps its Drive name.
        const earlier = earlierOf(doc.part);
        const driveName = earlier?.name ?? uniqueInboxName(inboxName(message, doc), takenHere);
        takenHere.add(driveName);
        done.push({
          messageId: id,
          part: doc.part,
          driveName,
          from: message.from,
          subject: message.subject,
          dateText: message.dateText,
          kind: doc.kind,
        });
        if (opts.dryRun) continue;

        const bytes =
          doc.kind === "attachment"
            ? await gmail.getAttachment(id, doc.attachmentId)
            : await ports.print(doc.kind === "photo" ? photoHtml(jpegs.get(doc.part)!) : printableHtml(message));
        // An empty file in the inbox would be taken for the receipt, and the email never looked at again.
        if (uploadOnly && bytes.length === 0) throw new Error(`Document ${doc.part} came back empty`);
        const localPath = join(opts.localDir, `email-${id}-${doc.part}.pdf`);
        if (!uploadOnly) writeFile(localPath, bytes);
        const md5 = createHash("md5").update(bytes).digest("hex");
        if (!earlier && !begun) {
          if (ports.shouldStop?.()) break emails;
          begun = true;
        }
        // An email's documents are one Change.
        const file =
          earlier ??
          (await keys.under(`email:${id}`, emailWhy(message), () =>
            drive.upload({
              folderId: uploadTo,
              name: driveName,
              ...(uploadOnly ? { bytes } : { localPath }),
              mimeType: PDF,
              appProperties: { gmailMessageId: id, part: String(doc.part) },
            }),
          ));
        if (uploadOnly) {
          // It is in the inbox, whatever becomes of the email's others.
          pulled.push(done.at(-1)!);
          taken.add(driveName);
          continue;
        }
        entries.push({
          fileId: file.id,
          driveName: file.name,
          md5,
          localPath,
          status: "new",
          read: null,
          source: { gmailMessageId: id, part: doc.part },
        });
      }
      // An email's documents join the manifest together, so a second pull never sees half of one.
      manifest.entries.push(...entries);
      if (opts.dryRun || !uploadOnly) pulled.push(...done);
      for (const name of takenHere) taken.add(name);
      if (docs.length > 0 && done.length === 0) foundElsewhere++;
      unfinished.delete(id);
      parts.set(
        id,
        docs.map((doc) => doc.part),
      );
      smallPictures += small;
      if (isSomethingLeftOut) {
        leftOut.push(id);
        leftOutFrom.push(senderAndDayInLine(message));
      } else if (small > 0 && message.pdfs.length + photos.length === 0) onlySmallPictures.push(senderAndDayInLine(message));
      else if (isSmallAttached) besideSmallPictures.push(senderAndDayInLine(message));
    } catch (err) {
      if (err instanceof AuthError) throw err;
      problems.push(`${id}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  if (foundElsewhere > 0) log(`Drive: ${foundElsewhere} more emails already in the target's folders`);

  const alreadyIn = ids.length - fresh.length + foundElsewhere;
  return {
    dryRun: opts.dryRun,
    manifest: opts.dryRun || uploadOnly ? opts.manifest : manifest,
    pulled,
    alreadyIn,
    problems,
    unfinished: opts.dryRun ? [] : [...unfinished],
    parts,
    leftOut,
    leftOutFrom,
    smallPictures,
    onlySmallPictures,
    besideSmallPictures,
  };
}

/**
 * Whether a folder is one of the target's: walks up from it through `parentOf` until it meets a root of the target
 * (yes), a folder of another target or the drive's root (no). Each folder walked is remembered for the run.
 */
async function targetFolderCheck(
  drive: Pick<SharedDrive, "driveId" | "findFolder" | "createFolder" | "parentOf">,
  years: readonly TargetFolders[],
): Promise<(folderId: string) => Promise<boolean>> {
  const known = new Map<string, boolean>();
  for (const folders of years) {
    const rootId = await findFolderPath(drive, folders.root, false);
    for (const path of folders.notTarget) {
      const id = await findFolderPath(drive, path, false);
      if (id !== null) known.set(id, false);
    }
    if (rootId !== null) known.set(rootId, true);
  }
  known.set(drive.driveId, false);
  return async (folderId) => {
    const walked: string[] = [];
    let id = folderId;
    let verdict = known.get(id);
    while (verdict === undefined) {
      walked.push(id);
      id = await drive.parentOf(id);
      verdict = known.get(id);
    }
    for (const w of walked) known.set(w, verdict);
    return verdict;
  };
}
