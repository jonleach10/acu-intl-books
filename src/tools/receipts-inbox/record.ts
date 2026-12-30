// Makes a stand-in PDF for a payment that has no vendor document (cash paid, a lost receipt, a webshop order
// with no invoice) and puts it in the receipts inbox for `file`. Page 1 is a cover that says plainly that
// the program prepared the record, by its legal name, and that it
// is not a document issued by the vendor; the spec's attachments (PNG, JPEG, PDF) follow. Nothing here may
// look like the vendor's own receipt.
// The kind "missing-receipt-form" instead fills in the organisation's missing-receipt form (mdr.ts): no cover, no
// attachments, uploaded under the "_MDR" name and marked `mdr` in the manifest for `file`.
// parseSpec, parseRecordSpec, coverLines and buildRecordPdf are pure; runRecord reads and writes through narrow ports.

import { createHash } from "node:crypto";
import { extname, isAbsolute, join } from "node:path";
import { PDFDocument, type PDFFont, StandardFonts, rgb } from "pdf-lib";
import { type CalendarDate, formatDate, tryParseDate } from "../../shared/dates";
import type { SharedDrive } from "../../shared/google/drive";
import { makersLegalName } from "../../shared/legal-name";
import { formatMoney, tryParseMoney } from "../../shared/money";
import { madeByNames, type Program } from "../../shared/program";
import { formatDateFor, formatMoneyFor } from "../../shared/program-format";
import { parseMonthTab } from "../../shared/tabs";
import { type ChangeKeys, NO_KEYS } from "../../shared/write-path/changes";
import { mdrBaseName, receiptBaseName } from "../amazon-receipts/naming";
import { findFolderPath } from "../amazon-receipts/upload";
import { uniqueInboxName } from "./email";
import type { Manifest, ManifestEntry } from "./manifest";
import { buildMdrPdf, MDR_NOTE, type MdrSpec, parseMdrSpec } from "./mdr";

const PDF = "application/pdf";
const A4: [number, number] = [595.28, 841.89];
const MARGIN = 50;

export type RecordKind = "cash-payment" | "lost-receipt" | "order-record";

const TITLES: Record<RecordKind, string> = {
  "cash-payment": "Cash payment record (no receipt issued by the vendor)",
  "lost-receipt": "Lost receipt record (the vendor's receipt is lost)",
  "order-record": "Order record (no receipt issued by the vendor)",
};

/** What a record's cover says. */
export interface CoverSpec {
  kind: RecordKind;
  vendor: string;
  date: CalendarDate;
  amountCents: number;
  paidBy: "cash" | "card" | "transfer";
  target?: { tab: string; row: number };
  /** The payment's month in words, "October 2026", for a cover that names the payment without its row. */
  month?: string;
  lines: string[];
}

export interface RecordSpec extends CoverSpec {
  /** Paths relative to the spec file. */
  attachments: string[];
}

/** The program a record is made for: its names, and how it shows money and dates. */
export type RecordProgram = Pick<Program, "programName" | "legalName" | "moneyFormat" | "dateFormat">;

export type AttachmentType = "png" | "jpeg" | "pdf";

export interface RecordAttachment {
  name: string;
  bytes: Uint8Array;
  /** What the file is, as checkAttachments tells it from its bytes. Left out: told by its name. */
  type?: AttachmentType;
}

export interface CoverLine {
  text: string;
  size?: number;
  bold?: boolean;
  /** Space below the line, in points. */
  gap?: number;
}

/** A spec of any kind: a record, or a Missing Receipt Form. */
export type AnySpec = RecordSpec | MdrSpec;

/** Checks a spec of any kind and throws naming the field: a missing-receipt-form goes to parseMdrSpec. */
export function parseSpec(raw: unknown): AnySpec {
  const kind = typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>).kind : undefined;
  return kind === "missing-receipt-form" ? parseMdrSpec(raw) : parseRecordSpec(raw);
}

/** Checks the spec and throws naming the field. */
export function parseRecordSpec(raw: unknown): RecordSpec {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) throw new Error("spec: expected an object");
  const o = raw as Record<string, unknown>;
  const fail = (field: string, why: string): never => {
    throw new Error(`spec: ${field} ${why}`);
  };

  const kind = o.kind;
  if (kind !== "cash-payment" && kind !== "lost-receipt" && kind !== "order-record") {
    fail("kind", 'must be "cash-payment", "lost-receipt", "order-record" or "missing-receipt-form"');
  }
  const vendor = o.vendor;
  if (typeof vendor !== "string" || vendor.trim() === "" || vendor.includes("/") || vendor.includes("_")) {
    fail("vendor", 'must be a non-empty name without "/" or "_"');
  }
  const dateText = o.date;
  const date = typeof dateText === "string" ? tryParseDate(dateText) : null;
  if (date === null) fail("date", `${JSON.stringify(dateText)} must be a real date like 21.09.2026`);
  const cents = typeof o.amount === "string" ? tryParseMoney(o.amount) : null;
  if (cents === null || cents <= 0) fail("amount", `${JSON.stringify(o.amount)} must be a positive amount like €46.50`);
  if (o.paidBy !== "cash" && o.paidBy !== "card" && o.paidBy !== "transfer")
    fail("paidBy", 'must be "cash", "card" or "transfer"');

  const spec: RecordSpec = {
    kind: kind as RecordKind,
    vendor: vendor as string,
    date: date!,
    amountCents: cents!,
    paidBy: o.paidBy as RecordSpec["paidBy"],
    lines: [],
    attachments: [],
  };

  if (o.target !== undefined) {
    const t = o.target;
    if (typeof t !== "object" || t === null || Array.isArray(t)) fail("target", "must be an object with tab and row");
    const { tab, row } = t as Record<string, unknown>;
    if (typeof tab !== "string" || parseMonthTab(tab) === null)
      fail("target.tab", `${JSON.stringify(tab)} is not a month tab like "(9) September 2026"`);
    if (typeof row !== "number" || !Number.isInteger(row) || row < 1)
      fail("target.row", "must be a row number as the sheet shows it");
    spec.target = { tab: tab as string, row: row as number };
  }
  if (o.lines !== undefined) {
    if (!Array.isArray(o.lines)) fail("lines", "must be a list of strings");
    for (const [i, line] of (o.lines as unknown[]).entries()) {
      if (typeof line !== "string") fail(`lines[${i}]`, "must be a string");
      spec.lines.push(line as string);
    }
  }
  if (o.attachments !== undefined) {
    if (!Array.isArray(o.attachments)) fail("attachments", "must be a list of file paths");
    for (const [i, path] of (o.attachments as unknown[]).entries()) {
      if (typeof path !== "string" || ![".png", ".jpg", ".jpeg", ".pdf"].includes(extname(path).toLowerCase())) {
        fail(`attachments[${i}]`, `${JSON.stringify(path)} must be a .png, .jpg, .jpeg or .pdf file`);
      }
      spec.attachments.push(path as string);
    }
  }
  return spec;
}

/**
 * The cover page text, top to bottom. The last line is always the statement of who made it, so it throws while the
 * program has no legal name.
 */
export function coverLines(spec: CoverSpec, today: CalendarDate, program: RecordProgram): CoverLine[] {
  makersLegalName(program);
  const paidBy = { cash: "cash", card: "card", transfer: "bank transfer" }[spec.paidBy];
  const dateText = (date: CalendarDate): string => formatDateFor(program, date);
  const amount = formatMoneyFor(program, spec.amountCents);
  const lines: CoverLine[] = [
    { text: TITLES[spec.kind], size: 16, bold: true, gap: 30 },
    { text: `Vendor: ${spec.vendor}` },
    { text: `Date: ${dateText(spec.date)}` },
    { text: `Amount: ${amount}` },
    { text: `Paid by: ${paidBy}` },
  ];
  if (spec.month) lines.push({ text: `Month: ${spec.month}` });
  if (spec.target) lines.push({ text: `Sheet row: ${spec.target.tab}, row ${spec.target.row}` });
  if (spec.lines.length > 0) {
    lines.push({ text: "", gap: 8 });
    for (const text of spec.lines) lines.push({ text, size: 10, gap: 14 });
  }
  lines.push({ text: "", gap: 16 });
  lines.push({
    text: `Prepared by ${madeByNames(program)} on ${dateText(today)}. This is not a document issued by the vendor.`,
    bold: true,
  });
  return lines;
}

function wrap(text: string, font: PDFFont, size: number, width: number): string[] {
  const out: string[] = [];
  let current = "";
  for (const word of text.split(" ")) {
    const tryLine = current === "" ? word : `${current} ${word}`;
    if (current !== "" && font.widthOfTextAtSize(tryLine, size) > width) {
      out.push(current);
      current = word;
    } else {
      current = tryLine;
    }
  }
  out.push(current);
  return out;
}

/** The record: cover page, then each attachment. */
export async function buildRecordPdf(
  spec: CoverSpec,
  attachments: readonly RecordAttachment[],
  today: CalendarDate,
  program: RecordProgram,
): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  pdf.setTitle(`${TITLES[spec.kind]} - ${spec.vendor} - ${formatDateFor(program, spec.date)}`);
  pdf.setAuthor(makersLegalName(program));
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);

  let page = pdf.addPage(A4);
  let y = A4[1] - MARGIN - 20;
  for (const line of coverLines(spec, today, program)) {
    const size = line.size ?? 11;
    const f = line.bold ? bold : font;
    for (const part of wrap(line.text, f, size, A4[0] - 2 * MARGIN)) {
      if (y < MARGIN) {
        page = pdf.addPage(A4);
        y = A4[1] - MARGIN;
      }
      page.drawText(part, { x: MARGIN, y, size, font: f, color: rgb(0.1, 0.1, 0.1) });
      y -= size + 6;
    }
    y -= Math.max(0, (line.gap ?? 18) - size - 6);
  }

  for (const a of attachments) await addAttachment(pdf, a);
  return pdf.save();
}

/** Adds an attachment to a PDF: an image on a page of its own, a PDF's pages copied in. Throws when it can't be opened. */
export async function addAttachment(pdf: PDFDocument, a: RecordAttachment): Promise<void> {
  const type = a.type ?? typeByName(a.name);
  if (type === "pdf") {
    const src = await PDFDocument.load(a.bytes, { ignoreEncryption: true });
    for (const copied of await pdf.copyPages(src, src.getPageIndices())) pdf.addPage(copied);
    return;
  }
  // embedJpg reads from the start of the buffer under the bytes, so a window on a larger buffer goes in as a copy.
  const image = type === "png" ? await pdf.embedPng(a.bytes) : await pdf.embedJpg(new Uint8Array(a.bytes));
  if (image.width === 0 || image.height === 0) throw new Error(`${a.name} has no width or height`);
  const scale = Math.min((A4[0] - 2 * MARGIN) / image.width, (A4[1] - 2 * MARGIN) / image.height);
  const h = image.height * scale;
  pdf.addPage(A4).drawImage(image, { x: MARGIN, y: A4[1] - MARGIN - h, width: image.width * scale, height: h });
}

function typeByName(name: string): AttachmentType {
  const ext = extname(name).toLowerCase();
  return ext === ".pdf" ? "pdf" : ext === ".png" ? "png" : "jpeg";
}

export interface RecordPorts {
  drive: Pick<SharedDrive, "driveId" | "findFolder" | "createFolder" | "listFileNames" | "upload">;
  readFile: (path: string) => Promise<Uint8Array>;
  fileExists: (path: string) => Promise<boolean>;
  writeFile: (path: string, bytes: Uint8Array) => Promise<void>;
  makeDir: (path: string) => void;
  log: (line: string) => void;
  /** Tells the log which uploads are one Change; `NO_KEYS` by default. */
  keys?: ChangeKeys;
}

export interface RecordOptions {
  spec: AnySpec;
  /** The folder holding the spec file; attachment paths are relative to it. */
  specDir: string;
  dryRun: boolean;
  today: CalendarDate;
  /** Whose records they are. A Missing Receipt Form takes its legal name alone. */
  program: RecordProgram;
  /** Folder names from the drive root to the receipts inbox. */
  inboxPath: readonly string[];
  /** Local folder for the finished PDF. */
  localDir: string;
  manifest: Manifest;
}

export interface RecordResult {
  name: string;
  localPath: string;
  uploaded: boolean;
  /** The manifest with the new entry added; unchanged in a dry run. */
  manifest: Manifest;
}

/** The PDF, its base name and its manifest note, for a record or a Missing Receipt Form. */
interface Made {
  bytes: Uint8Array;
  baseName: string;
  note: string;
  /** What was made, for the log. */
  what: string;
  /** The kind of record, for the log's Why. */
  title: string;
}

async function makeRecord(ports: RecordPorts, spec: RecordSpec, opts: RecordOptions): Promise<Made> {
  const attachments: RecordAttachment[] = [];
  for (const [i, path] of spec.attachments.entries()) {
    const full = join(opts.specDir, path);
    if (!(await ports.fileExists(full)))
      throw new Error(`spec: attachments[${i}] ${JSON.stringify(path)} not found at ${full}`);
    attachments.push({ name: path, bytes: await ports.readFile(full) });
  }
  return {
    bytes: await buildRecordPdf(spec, attachments, opts.today, opts.program),
    baseName: receiptBaseName(spec.vendor, spec.amountCents, spec.date),
    note: `Record made by ${opts.program.legalName}, not a vendor document: ${TITLES[spec.kind]}`,
    what: `${TITLES[spec.kind]}: cover + ${attachments.length} attachments`,
    title: TITLES[spec.kind],
  };
}

async function makeMdr(ports: RecordPorts, spec: MdrSpec, opts: RecordOptions): Promise<Made> {
  const read = async (field: "template" | "signature"): Promise<Uint8Array> => {
    const path = spec[field];
    const full = isAbsolute(path) ? path : join(opts.specDir, path);
    if (!(await ports.fileExists(full))) throw new Error(`spec: ${field} ${JSON.stringify(path)} not found at ${full}`);
    return ports.readFile(full);
  };
  const template = await read("template");
  const signature = await read("signature");
  const { legalName } = opts.program;
  return {
    // The name alone, not the program: a form made for a program has a line of small print more.
    bytes: await buildMdrPdf(spec, template, signature, { legalName }),
    baseName: mdrBaseName(spec.vendor, spec.amountCents, spec.date),
    note: `${MDR_NOTE} made by ${legalName}`,
    what: `${MDR_NOTE} for ${spec.target.tab} row ${spec.target.row}`,
    title: MDR_NOTE,
  };
}

export async function runRecord(ports: RecordPorts, opts: RecordOptions): Promise<RecordResult> {
  const { drive, log } = ports;
  const { spec } = opts;
  const inboxId = await findFolderPath(drive, opts.inboxPath, false);
  if (inboxId === null) throw new Error(`No inbox folder at ${opts.inboxPath.join(" / ")}`);

  const made =
    spec.kind === "missing-receipt-form" ? await makeMdr(ports, spec, opts) : await makeRecord(ports, spec, opts);
  const { bytes } = made;

  const taken = new Set([...(await drive.listFileNames(inboxId)), ...opts.manifest.entries.map((e) => e.driveName)]);
  const name = uniqueInboxName(made.baseName, taken);
  ports.makeDir(opts.localDir);
  const localPath = join(opts.localDir, name);
  await ports.writeFile(localPath, bytes);
  log(`${made.what} → ${localPath}`);

  if (opts.dryRun) {
    log(`\nWould upload ${opts.inboxPath.join(" / ")} / ${name}`);
    return { name, localPath, uploaded: false, manifest: opts.manifest };
  }
  // The record's upload is its own Change.
  const uploaded = await (ports.keys ?? NO_KEYS).under(name, `A labelled record: ${made.title}`, () =>
    drive.upload({ folderId: inboxId, name, localPath, mimeType: PDF }),
  );
  const entry: ManifestEntry = {
    fileId: uploaded.id,
    driveName: name,
    md5: uploaded.md5Checksum ?? createHash("md5").update(bytes).digest("hex"),
    localPath,
    status: "new",
    read: {
      vendor: spec.vendor,
      amount: formatMoney(spec.amountCents),
      date: formatDate(spec.date),
      kind: "receipt",
      paidBy: spec.paidBy,
      note: made.note,
    },
    ...(spec.target ? { target: spec.target } : {}),
    ...(spec.kind === "missing-receipt-form" ? { mdr: true as const } : {}),
  };
  log(`\nUploaded ${opts.inboxPath.join(" / ")} / ${name}`);
  return { name, localPath, uploaded: true, manifest: { entries: [...opts.manifest.entries, entry] } };
}
