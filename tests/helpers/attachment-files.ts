// Small made-up files for the tests of a record's attachments: whole ones, and ones spoiled as a person's can be.

import { crc32, deflateSync } from "node:zlib";
import { PDFDocument, PDFHexString, StandardFonts } from "pdf-lib";

/** A whole 1x1 PNG. */
export const PNG = Uint8Array.from(
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
    "base64",
  ),
);

/** The same PNG, its header saying another size in pixels, with the header's checksum to match. */
export function pngSaying(width: number, height: number): Uint8Array {
  const bytes = Buffer.from(PNG);
  bytes.writeUInt32BE(width, 16);
  bytes.writeUInt32BE(height, 20);
  bytes.writeUInt32BE(crc32(bytes.subarray(12, 29)), 29);
  return new Uint8Array(bytes);
}

/** A PNG chunk: its length, type and data, and its right checksum. */
function chunk(type: string, data: Buffer): Buffer {
  const bytes = Buffer.alloc(12 + data.length);
  bytes.writeUInt32BE(data.length, 0);
  bytes.write(type, 4, "latin1");
  data.copy(bytes, 8);
  bytes.writeUInt32BE(crc32(bytes.subarray(4, 8 + data.length)), 8 + data.length);
  return bytes;
}

const u32 = (...numbers: number[]): Buffer => {
  const bytes = Buffer.alloc(numbers.length * 4);
  numbers.forEach((n, i) => bytes.writeUInt32BE(n, i * 4));
  return bytes;
};

/** A whole animated PNG: a grey square of `side` pixels, then `frames - 1` frames that each change one pixel. */
export function animatedPng(side: number, frames: number): Uint8Array {
  const delay = Buffer.from([0, 1, 0, 10, 0, 0]);
  const parts = [
    Buffer.from(PNG.subarray(0, 8)),
    chunk("IHDR", Buffer.concat([u32(side, side), Buffer.from([8, 0, 0, 0, 0])])),
    chunk("acTL", u32(frames, 0)),
    chunk("fcTL", Buffer.concat([u32(0, side, side, 0, 0), delay])),
    chunk("IDAT", deflateSync(Buffer.alloc((side + 1) * side))),
  ];
  for (let i = 1; i < frames; i++) {
    parts.push(chunk("fcTL", Buffer.concat([u32(2 * i - 1, 1, 1, 0, 0), delay])));
    parts.push(chunk("fdAT", Buffer.concat([u32(2 * i), deflateSync(Buffer.alloc(2))])));
  }
  return new Uint8Array(Buffer.concat([...parts, chunk("IEND", Buffer.alloc(0))]));
}

const u16 = (n: number): number[] => [n >> 8, n & 0xff];
const segment = (marker: number, body: readonly number[]): number[] => [0xff, marker, ...u16(body.length + 2), ...body];

/** A grey JPEG's parts in order: its start, an optional thumbnail as phones add one, its frame, its scan and its end. */
export function jpeg(o: { width?: number; height?: number; thumbnail?: boolean; end?: boolean } = {}): Uint8Array {
  const frame = segment(0xc0, [8, ...u16(o.height ?? 20), ...u16(o.width ?? 30), 1, 1, 0x11, 0]);
  const scan = [...segment(0xda, [1, 1, 0, 0, 63, 0]), 0x12, 0x34, 0xff, 0x00, 0x56];
  const thumbnail = [0xff, 0xd8, ...frame, ...scan, 0xff, 0xd9];
  return Uint8Array.from([
    0xff,
    0xd8,
    ...(o.thumbnail ? segment(0xe1, thumbnail) : []),
    ...frame,
    ...scan,
    ...(o.end === false ? [] : [0xff, 0xd9]),
  ]);
}

/** A PDF with a text layer, one page per list of lines. */
export async function pdfSaying(...pages: string[][]): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  for (const lines of pages) {
    const page = pdf.addPage([300, 400]);
    lines.forEach((line, i) => page.drawText(line, { x: 20, y: 360 - i * 20, size: 10, font }));
  }
  return pdf.save();
}

/** A PDF that says it is locked with a password nobody gave, as a bank's or a shop's can be. */
export async function lockedPdf(): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  pdf.addPage([300, 400]);
  const { context } = pdf;
  const key = PDFHexString.of("5a".repeat(32));
  const id = PDFHexString.of("00".repeat(16));
  context.trailerInfo.ID = context.obj([id, id]);
  context.trailerInfo.Encrypt = context.register(
    context.obj({ Filter: "Standard", V: 1, R: 2, O: key, U: key, P: -4 }),
  );
  return pdf.save({ useObjectStreams: false });
}

/** A PDF with no pages. */
export async function emptyPdf(): Promise<Uint8Array> {
  return (await PDFDocument.create()).save({ addDefaultPage: false });
}

/** The first part of a file, as a download that stopped leaves it. */
export function cut(bytes: Uint8Array, keep: number): Uint8Array {
  return bytes.slice(0, Math.floor(bytes.length * keep));
}
