// The files a person attaches to a labelled record: which can go in, which can't and why, and which may show bank
// details. A file can be mislabelled, huge, damaged or locked, so its size is checked before its contents, and it is
// then opened with the record builder's own code: a file that passes here can be added there. Nothing here throws for a
// file, reads a disk or writes. The words name each file, less any bank identifier in its name.

import { crc32 } from "node:zlib";
import { PDFDocument } from "pdf-lib";
import { scrubBankIds } from "../../shared/bank-ids";
import { bankDetailTriggers } from "../../shared/blackout";
import { pdfTextPages } from "../../shared/pdf-text";
import { addAttachment, type AttachmentType, type RecordAttachment } from "./record";

export const MAX_ATTACHMENTS = 10;
const MB = 1024 * 1024;
export const MAX_ATTACHMENT_BYTES = 10 * MB;

/**
 * The most pixels a PNG may have. It is decoded whole, at several bytes a pixel, so a small file can fill the memory. A
 * 48-megapixel photo fits. A JPEG goes in as it is, never decoded.
 */
const MAX_PNG_PIXELS = 50_000_000;

/** An attachment that can go into a record. */
export type CheckedAttachment = RecordAttachment & { type: AttachmentType };

/** What is wrong with one file, or what to look at in it. */
export interface AttachmentNote {
  /** The file's place in the list given, from 0: two files can have one name. */
  index: number;
  sentence: string;
}

export interface AttachmentCheck {
  /** The files that can go in, in the order given. */
  attachments: CheckedAttachment[];
  refused: AttachmentNote[];
  /** Files that can go in, but may show bank details. */
  warnings: AttachmentNote[];
}

export async function checkAttachments(
  files: readonly { name: string; bytes: Uint8Array }[],
): Promise<AttachmentCheck> {
  const check: AttachmentCheck = { attachments: [], refused: [], warnings: [] };
  if (files.length > MAX_ATTACHMENTS) {
    const first = scrubBankIds(files[MAX_ATTACHMENTS]!.name);
    const over = files.length - MAX_ATTACHMENTS;
    const sentence = `A record takes at most ${MAX_ATTACHMENTS} files, and this one has ${files.length}. ${first} is the first one too many. Remove ${over} ${over === 1 ? "file" : "files"}, or combine some into one PDF.`;
    check.refused.push({ index: MAX_ATTACHMENTS, sentence });
    return check;
  }
  for (const [index, { name, bytes }] of files.entries()) {
    const shown = scrubBankIds(name);
    const opened = await open(name, bytes);
    if ("why" in opened) {
      check.refused.push({ index, sentence: `${shown} ${opened.why}` });
      continue;
    }
    check.attachments.push({ name, bytes, type: opened.type });
    if (bankDetailTriggers(opened.text).length > 0) {
      const sentence = `${shown} may show bank details, such as an IBAN. Check it, and attach a screenshot without them if it does.`;
      check.warnings.push({ index, sentence });
    }
  }
  return check;
}

const CANT_OPEN = "can't be opened. It may be damaged or incomplete. Attach it again, or attach a screenshot of it.";

/** The file's type and its text (a PDF's text layer, else none), or why it can't go in: the words after its name. */
async function open(
  name: string,
  bytes: Uint8Array,
): Promise<{ type: AttachmentType; text: string } | { why: string }> {
  if (bytes.length === 0) return { why: "is empty. Attach it again." };
  if (bytes.length > MAX_ATTACHMENT_BYTES) {
    return { why: `is larger than ${MAX_ATTACHMENT_BYTES / MB} MB. Attach a smaller file, such as a screenshot.` };
  }
  const type = typeByBytes(bytes);
  if (type === null) return { why: "isn't a PNG, JPEG or PDF. Attach a screenshot of it instead." };
  try {
    if (!isWhole(type, asBuffer(bytes))) return { why: CANT_OPEN };
    if (type === "png" && pngPixels(asBuffer(bytes)) > MAX_PNG_PIXELS) {
      return { why: "is too large a picture to open. Attach a smaller screenshot, or a JPEG of it." };
    }
    // pdf-lib decodes every frame at the picture's full size before it refuses one, so a small file can fill the memory.
    if (type === "png" && isAnimatedPng(asBuffer(bytes))) {
      return { why: "is an animated picture, which a record can't show. Attach a screenshot of it instead." };
    }
    // The builder copies a locked PDF's pages still locked, which nobody can read.
    if (type === "pdf" && (await PDFDocument.load(bytes, { ignoreEncryption: true })).isEncrypted) {
      return { why: "is protected, such as with a password. Open it, take a screenshot and attach that." };
    }
    const pdf = await PDFDocument.create();
    await addAttachment(pdf, { name, bytes, type });
    if (pdf.getPageCount() === 0) return { why: CANT_OPEN };
    await pdf.save();
    if (type !== "pdf") return { type, text: "" };
    const pages = await pdfTextPages(bytes);
    return pages === null ? { why: CANT_OPEN } : { type, text: pages.join("\n") };
  } catch {
    return { why: CANT_OPEN };
  }
}

const PNG_START = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const JPEG_START = [0xff, 0xd8, 0xff];
const PDF_START = [...Buffer.from("%PDF-")];

function typeByBytes(bytes: Uint8Array): AttachmentType | null {
  const starts = (start: readonly number[]): boolean => start.every((byte, i) => bytes[i] === byte);
  return starts(PNG_START) ? "png" : starts(JPEG_START) ? "jpeg" : starts(PDF_START) ? "pdf" : null;
}

/** The same bytes, for reading numbers and finding text in them. */
function asBuffer(bytes: Uint8Array): Buffer {
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.length);
}

/** Width times height as the PNG's header says. */
function pngPixels(b: Buffer): number {
  return b.readUInt32BE(16) * b.readUInt32BE(20);
}

/** How near a PDF's end its end mark is: the usual rule of PDF viewers, since a few bytes may follow it. */
const PDF_END_WITHIN = 1024;

/**
 * Whether the file reaches its own end, and for a PNG, whether every part matches its checksum. A download that stopped
 * part way often still opens, and would go into the record with a page or half a picture missing and no word about it.
 */
function isWhole(type: AttachmentType, b: Buffer): boolean {
  if (type === "pdf") return b.subarray(-PDF_END_WITHIN).includes("%%EOF");
  return type === "png" ? isWholePng(b) : hasJpegEnd(b);
}

/** A PNG's chunks (length, type, data, checksum) in order, as far as the file holds them whole. */
function* pngChunks(b: Buffer): Generator<{ type: string; checksumAt: number; from: number }> {
  let at = PNG_START.length;
  while (at + 12 <= b.length) {
    const checksumAt = at + 8 + b.readUInt32BE(at);
    if (checksumAt + 4 > b.length) return;
    yield { type: b.toString("latin1", at + 4, at + 8), from: at + 4, checksumAt };
    at = checksumAt + 4;
  }
}

/**
 * Whether a PNG has every chunk up to its end one, each matching its checksum. pdf-lib checks neither: it fills in a
 * damaged picture, and a damaged length keeps it busy for seconds.
 */
function isWholePng(b: Buffer): boolean {
  for (const { type, from, checksumAt } of pngChunks(b)) {
    if (crc32(b.subarray(from, checksumAt)) !== b.readUInt32BE(checksumAt)) return false;
    if (type === "IEND") return true;
  }
  return false;
}

/** Whether a PNG has the chunk that makes it an animation. It belongs before the picture, but pdf-lib takes it anywhere. */
function isAnimatedPng(b: Buffer): boolean {
  for (const { type } of pngChunks(b)) if (type === "acTL") return true;
  return false;
}

/**
 * A JPEG's segments, each with its length, up to the picture itself: only an end mark after that is this picture's, not
 * that of a thumbnail inside a segment. Whatever a phone adds after the end mark is left alone.
 */
function hasJpegEnd(b: Buffer): boolean {
  let at = 2;
  while (at + 4 <= b.length && b[at] === 0xff) {
    const marker = b[at + 1];
    if (marker === 0xda) return b.includes(Buffer.from([0xff, 0xd9]), at);
    at += marker === 0xff ? 1 : 2 + b.readUInt16BE(at + 2);
  }
  return false;
}
