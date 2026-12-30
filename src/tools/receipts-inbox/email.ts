// Pure: a Gmail message as the receipts inbox needs it. Its headers, its body, its PDF attachments and
// its pictures, the documents it gives (one per PDF and one per photo, or the printed body when there is
// no PDF), their Drive names in the inbox, and the HTML that prints a body with the sender and date on top.

import { scrubBankIds } from "../../shared/bank-ids";
import { type CalendarDate, formatDate } from "../../shared/dates";
import type { GmailPart } from "../../shared/gmail-part";
import { printedAmounts } from "../../shared/reading/free/amounts";

// GmailPart lives in shared/gmail-part.ts, so the Gmail wrapper doesn't import from a tool.
export type { GmailPart };

export interface EmailMessage {
  id: string;
  from: string;
  to: string;
  subject: string;
  /** The day in the Date header, as the sender wrote it; null when it cannot be read. */
  date: CalendarDate | null;
  dateText: string;
  html: string | null;
  text: string | null;
  /** The pieces of its text that Gmail gives as attachments, in the email's order. `withTextPieces` puts them in. */
  textPieces: { attachmentId: string; isHtml: boolean }[];
  pdfs: { filename: string; attachmentId: string }[];
  /** Every picture, whether it is attached or shown in the text, in the email's order. */
  pictures: EmailPicture[];
  /** Whether it has an attachment that is neither a PDF nor a picture, and could be a receipt. */
  hasOtherAttachment: boolean;
}

export interface EmailPicture {
  /**
   * Its place among the email's JPEG, PNG and HEIC pictures, from 1, small ones counted too, so that no later rule on what
   * a photo is changes its number. Null for a GIF: it never comes in, but a small one is a logo like any other.
   */
  place: number | null;
  filename: string;
  /** What the email's text would show it by, without the angle brackets. An attached file can have one too. */
  contentId: string | null;
  attachmentId: string | null;
  /** Its content, base64url, when Gmail gives it in the message itself. */
  data: string | null;
  size: number | null;
}

export type EmailDocument =
  | { part: number; kind: "attachment"; attachmentId: string; filename: string }
  | { part: number; kind: "photo"; filename: string }
  | { part: number; kind: "body" };

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const MAX_NAME = 120;

// By the name too, since some programs send a HEIC as "application/octet-stream".
const PHOTO_TYPE = /^image\/(?:jpe?g|pjpeg|png|x-png|heic|heif)$/;
const PHOTO_NAME = /\.(?:jpe?g|png|heic|heif)$/i;
const GIF_NAME = /\.gif$/i;
/** A calendar entry, a contact card and an email signature: no receipt. */
const NO_RECEIPT_TYPE =
  /^(?:text\/calendar|application\/ics|text\/(?:x-)?vcard|application\/(?:x-)?pkcs7-signature|application\/pgp-signature)$/;
const NO_RECEIPT_NAME = /\.(?:ics|vcf|p7s|asc)$/i;
/** The name Exchange gives a piece of the text that stands after a photo or another attachment. */
const TEXT_PIECE_NAME = /^ATT\d+\.(?:html?|txt)$/i;

export function parseMessage(id: string, payload: GmailPart): EmailMessage {
  const header = (name: string) => headerOf(payload, name);
  const message: EmailMessage = {
    id,
    from: header("From"),
    to: header("To"),
    subject: header("Subject"),
    date: dateOf(header("Date")),
    dateText: header("Date"),
    html: null,
    text: null,
    textPieces: [],
    pdfs: [],
    pictures: [],
    hasOtherAttachment: false,
  };
  walk(payload, message);
  return message;
}

function headerOf(part: GmailPart, name: string): string {
  return part.headers?.find((h) => h.name?.toLowerCase() === name.toLowerCase())?.value?.trim() ?? "";
}

function walk(part: GmailPart, into: EmailMessage): void {
  const type = part.mimeType?.toLowerCase() ?? "";
  const filename = part.filename ?? "";
  const attachmentId = part.body?.attachmentId || null;
  const data = part.body?.data ?? null;
  const isAttached = filename !== "" && attachmentId !== null;
  const isPhotoKind = PHOTO_TYPE.test(type) || PHOTO_NAME.test(filename);
  if (isAttached && (type === "application/pdf" || /\.pdf$/i.test(filename))) {
    into.pdfs.push({ filename, attachmentId });
  } else if (isPhotoKind || type === "image/gif" || GIF_NAME.test(filename)) {
    const place = isPhotoKind ? into.pictures.filter((p) => p.place !== null).length + 1 : null;
    const contentId = headerOf(part, "Content-ID").replace(/^<|>$/g, "") || null;
    into.pictures.push({ place, filename, contentId, attachmentId, data, size: part.body?.size ?? null });
  } else if (type === "text/html" && !isAttached && data) {
    into.html = joined(into.html, decode(data));
  } else if (type === "text/plain" && !isAttached && data) {
    into.text = joined(into.text, decode(data));
  } else if (isAttached && /^text\/(?:html|plain)$/.test(type) && TEXT_PIECE_NAME.test(filename)) {
    into.textPieces.push({ attachmentId, isHtml: type === "text/html" });
  } else if (isOtherAttachment(type, filename, attachmentId)) {
    into.hasOtherAttachment = true;
  }
  for (const child of part.parts ?? []) walk(child, into);
}

/** Apple Mail cuts an email's text in pieces around each picture in it. */
const joined = (before: string | null, piece: string): string => (before === null ? piece : `${before}\n${piece}`);

/** The email with its `textPieces` in its text. `contents` has what each of them holds, in their order. */
export function withTextPieces(message: EmailMessage, contents: readonly Uint8Array[]): EmailMessage {
  let { html, text } = message;
  message.textPieces.forEach(({ isHtml }, i) => {
    const piece = lettersOf(contents[i]!);
    if (isHtml) html = joined(html ?? (text === null ? null : preformatted(text)), piece);
    else if (html !== null) html = joined(html, preformatted(piece));
    else text = joined(text, piece);
  });
  return { ...message, html, text };
}

/** Gmail gives an attachment as it was sent, which may be in the letters of an older Windows. */
function lettersOf(bytes: Uint8Array): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder("windows-1252").decode(bytes);
  }
}

function isOtherAttachment(type: string, filename: string, attachmentId: string | null): boolean {
  if (type.startsWith("multipart/") || NO_RECEIPT_TYPE.test(type) || NO_RECEIPT_NAME.test(filename)) return false;
  // An email attached to this one may have no name. Its own attachments are looked at too, but its text may not come in.
  return filename !== "" || attachmentId !== null || type === "message/rfc822";
}

/**
 * Whether the email's text shows this picture: its HTML names the picture's Content-ID. How the picture says it is attached
 * doesn't tell, since Apple Mail calls an attached photo "inline", and Gmail gives an attached file a Content-ID too.
 */
export function isShownInText({ html }: EmailMessage, { contentId }: EmailPicture): boolean {
  if (html === null || contentId === null) return false;
  const shown = [...html.matchAll(/\bcid:([^"'\s<>)&]+)/gi)].map((m) => m[1]!);
  return shown.includes(contentId) || shown.includes(contentId.replace("@", "%40"));
}

/** The number of a photo's document: after the PDFs', or after the 1 of the email's text. Null for one that can't come in. */
export function photoPart(message: EmailMessage, picture: EmailPicture): number | null {
  return picture.place === null ? null : Math.max(message.pdfs.length, 1) + picture.place;
}

/** `photos` are those of its pictures that come in. Beside them, a text with no amount in it is no receipt. */
export function documentsOf(message: EmailMessage, photos: readonly EmailPicture[] = []): EmailDocument[] {
  const isTextIn = message.pdfs.length === 0 && (photos.length === 0 || hasAmount(message));
  return [
    ...(isTextIn ? [{ part: 1, kind: "body" } as const] : []),
    ...message.pdfs.map(({ attachmentId, filename }, i) => ({
      part: i + 1,
      kind: "attachment" as const,
      attachmentId,
      filename,
    })),
    ...photos.map((photo) => ({
      part: photoPart(message, photo)!,
      kind: "photo" as const,
      filename: photo.filename,
    })),
  ];
}

/** Whether the email's text has an amount in it. It may take a day such as "07.06." for one. */
function hasAmount({ html, text }: EmailMessage): boolean {
  return isAmountIn(wordsOf(html ?? "")) || isAmountIn(text ?? "");
}

function isAmountIn(words: string): boolean {
  return printedAmounts(words).some(({ how }) => how !== "slip");
}

/** What a page says, without its tags. The space and the euro sign are written out, since "250&nbsp;&euro;" is an amount. */
function wordsOf(html: string): string {
  return html
    .replace(/<!--[^]*?(?:-->|$)|<(style|script)\b[^]*?(?:<\/\1\s*>|$)|<[^<>]*>/gi, " ")
    .replace(/&(?:nbsp|#160|#xa0);/gi, " ")
    .replace(/&(?:euro|#8364|#x20ac);/gi, "€");
}

/** `Email <YYYY-MM-DD> <sender> - <file or subject>.pdf`, safe for Drive and at most 120 characters. */
export function inboxName(message: EmailMessage, doc: EmailDocument): string {
  const d = message.date;
  const day = d ? `${d.year}-${pad(d.month)}-${pad(d.day)}` : "undated";
  const file = doc.kind === "body" ? "" : doc.filename.replace(doc.kind === "photo" ? PHOTO_NAME : /\.pdf$/i, "");
  const what = file || message.subject || "no subject";
  const head = `Email ${day} ${clean(senderName(message.from))} - `;
  return `${head}${clean(what).slice(0, Math.max(10, MAX_NAME - head.length - 4))}.pdf`;
}

/** `name` if no one has it; otherwise `name (2)`, `name (3)`, ... (before `.pdf`), the first not in `taken`. */
export function uniqueInboxName(name: string, taken: ReadonlySet<string>): string {
  if (!taken.has(name)) return name;
  const stem = name.replace(/\.pdf$/i, "");
  const ext = name.slice(stem.length);
  let n = 2;
  while (taken.has(`${stem} (${n})${ext}`)) n++;
  return `${stem} (${n})${ext}`;
}

/**
 * The email with a From/To/Date/Subject block on top; a text body goes in a <pre>. Beside an HTML body the text says the
 * same again, unless it alone has an amount: a mailing list can put its own HTML under a plain text.
 */
export function printableHtml(message: EmailMessage): string {
  const rows = [
    ["From", message.from],
    ["To", message.to],
    ["Date", message.dateText],
    ["Subject", message.subject],
  ]
    .map(([k, v]) => `<tr><th align="left">${k}</th><td>${escape(v!)}</td></tr>`)
    .join("");
  const { html, text } = message;
  const plain = preformatted(text ?? "");
  const isTextAlone = isAmountIn(text ?? "") && !isAmountIn(wordsOf(html ?? ""));
  const body = html === null ? plain : isTextAlone ? `${plain}${html}` : html;
  return `<!doctype html><meta charset="utf-8"><table style="font:12px sans-serif;margin-bottom:12px;border-bottom:1px solid #999">${rows}</table>${body}`;
}

function dateOf(text: string): CalendarDate | null {
  const m = /(\d{1,2})\s+([A-Z][a-z]{2})\s+(\d{4})/.exec(text);
  const month = m ? MONTHS.indexOf(m[2]!) + 1 : 0;
  return m && month > 0 ? { year: Number(m[3]), month, day: Number(m[1]) } : null;
}

/** The log's Why for an email's documents: its sender and its day. */
export function emailWhy(message: Pick<EmailMessage, "from" | "date" | "dateText">): string {
  return `From email: ${senderAndDay(message)}`;
}

/** The sender's name and the day, `DD.MM.YYYY` when readable. */
export function senderAndDay(message: Pick<EmailMessage, "from" | "date" | "dateText">): string {
  const day = message.date ? formatDate(message.date) : message.dateText || "no date";
  return `${senderName(message.from)}, ${day}`;
}

/** So much of a sender's name a line of a run shows. */
const NAME_IN_LINE = 60;

/**
 * The sender and day for a line of a run, which the admin looks for in Gmail. The day is that of this Mac's clock, as
 * Gmail shows it, not of the sender's. A sender can write anything as their name, so it is kept to one short part of the
 * line, which parts its names with ";". Scrubbed before it is cut, since a cut number would be left standing. The log's
 * Why is `senderAndDay`.
 */
export function senderAndDayInLine({ from, date, dateText }: Pick<EmailMessage, "from" | "date" | "dateText">): string {
  const sent = new Date(dateText);
  const here =
    date && !Number.isNaN(sent.getTime()) ? { year: sent.getFullYear(), month: sent.getMonth() + 1, day: sent.getDate() } : date;
  const name = [...scrubBankIds(oneLine(senderName(from)) || "unknown sender")];
  const short = name.length > NAME_IN_LINE ? `${name.slice(0, NAME_IN_LINE - 3).join("").trimEnd()}...` : name.join("");
  return `${short}, ${here ? formatDate(here) : oneLine(dateText) || "no date"}`;
}

/** Without line breaks, control characters and the marks that turn the writing around, and with "," for ";". */
function oneLine(text: string): string {
  return text
    .replace(/\p{Bidi_Control}/gu, "")
    .replace(/[\p{Cc}\s]+/gu, " ")
    .replaceAll(";", ",")
    .trim();
}

function senderName(from: string): string {
  const named = /^\s*"?([^"<]*?)"?\s*<[^>]+>\s*$/.exec(from);
  return named && named[1]!.trim() !== "" ? named[1]!.trim() : from.replace(/[<>]/g, "").trim() || "unknown sender";
}

function clean(s: string): string {
  return s.replace(/[/\\:*?"<>|]+/g, " - ").replace(/\s+/g, " ").replace(/( - )+/g, " - ").trim();
}

function decode(data: string): string {
  return Buffer.from(data, "base64url").toString("utf8");
}

const preformatted = (text: string): string => `<pre>${escape(text)}</pre>`;

function escape(s: string): string {
  return s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

function pad(n: number): string {
  return String(n).padStart(2, "0");
}
