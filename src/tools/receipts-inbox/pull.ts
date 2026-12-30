// `pull`: downloads the new PDFs in each Drive inbox it is given and adds them to the manifest as new and unread, for
// Claude to read. A file that is not a PDF is listed to be scanned again. runPull reads
// and writes through narrow ports; the caller saves the manifest after a live run.

import { join } from "node:path";
import type { DriveFile, SharedDrive } from "../../shared/google/drive";
import { listInboxes } from "./inboxes";
import { type Manifest, mergePull, type PulledFile } from "./manifest";

const PDF = "application/pdf";

export interface PullPorts {
  drive: Pick<SharedDrive, "driveId" | "findFolder" | "createFolder" | "listFiles" | "download">;
  makeDir: (path: string) => void;
  log: (line: string) => void;
  /** The command line's run lock: asked before each download. Once true, the PDFs left are neither downloaded nor listed. */
  shouldStop?: () => boolean;
}

export interface PullOptions {
  dryRun: boolean;
  /** Each receipts inbox to read, as folder names from the drive root. */
  inboxPaths: readonly (readonly string[])[];
  /** Local folder each PDF is downloaded to, as "<fileId>.pdf". */
  localDir: string;
  manifest: Manifest;
}

export interface PullResult {
  /** The manifest with the new PDFs added; unchanged in a dry run. */
  manifest: Manifest;
  /** The new PDFs, downloaded unless it was a dry run. */
  pulled: PulledFile[];
  /** How many entries the manifest held before. */
  known: number;
  /** Files in the inbox that are not PDFs. */
  notPdf: DriveFile[];
}

export async function runPull(ports: PullPorts, opts: PullOptions): Promise<PullResult> {
  const { drive } = ports;
  const files = (await listInboxes(drive, opts.inboxPaths)).flatMap((inbox) => inbox.files);

  const known = new Set(opts.manifest.entries.map((e) => e.fileId));
  const pdfs = files.filter((f) => f.mimeType === PDF && !known.has(f.id));
  const notPdf = files.filter((f) => f.mimeType !== PDF);
  for (const f of notPdf) ports.log(`Not a PDF, scan it again: ${f.name} (${f.mimeType ?? "unknown type"})`);

  const pulled: PulledFile[] = [];
  ports.makeDir(opts.localDir);
  for (const f of pdfs) {
    if (ports.shouldStop?.()) break;
    const localPath = join(opts.localDir, `${f.id}.pdf`);
    if (!opts.dryRun) await drive.download(f.id, localPath);
    pulled.push({ fileId: f.id, driveName: f.name, md5: f.md5Checksum ?? "", localPath });
  }
  return {
    manifest: opts.dryRun ? opts.manifest : mergePull(opts.manifest, pulled),
    pulled,
    known: known.size,
    notPdf,
  };
}
