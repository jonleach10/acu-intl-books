// In-memory print port for receipts-inbox pull-email, in place of print.ts's headless Chromium: the
// email's HTML as plain text on A4 pages, made with pdf-lib. The same HTML always gives the same bytes:
// no clock goes into the PDF.

import { PDFDocument, StandardFonts } from "pdf-lib";

const A4: [number, number] = [595.28, 841.89];
const MARGIN = 50;
const SIZE = 10;
const LEADING = 14;
const WIDTH = 90;
/** The date every printed PDF says it was made. */
const MADE = new Date("2026-01-01T00:00:00.000Z");

export class FakePrint {
  /** Every HTML page printed, in order. */
  calls: string[] = [];

  print = async (html: string): Promise<Buffer> => {
    this.calls.push(html);
    return Buffer.from(await textPdf(htmlText(html)));
  };
}

/** The named entities HTML emails use most, German ones among them. Others stay as written. */
const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  euro: "€",
  auml: "ä",
  ouml: "ö",
  uuml: "ü",
  Auml: "Ä",
  Ouml: "Ö",
  Uuml: "Ü",
  szlig: "ß",
  eacute: "é",
  egrave: "è",
  agrave: "à",
  ndash: "–",
  mdash: "—",
  bull: "•",
  hellip: "…",
  copy: "©",
  reg: "®",
  trade: "™",
  sect: "§",
  deg: "°",
  middot: "·",
  laquo: "«",
  raquo: "»",
  bdquo: "„",
  ldquo: "“",
  rdquo: "”",
  lsquo: "‘",
  rsquo: "’",
  sbquo: "‚",
};

/**
 * The HTML's text, a line per block, as a browser would show it: no head, style sheet, script or
 * comment, a space between table cells, and entities decoded.
 */
function htmlText(html: string): string[] {
  const text = html
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<(head|style|script)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, "")
    .replace(/<\/(td|th)\s*>/gi, " ")
    .replace(/<(br|\/p|\/h\d|\/div|\/tr|\/li|hr)\b[^>]*>/gi, "\n")
    .replace(/<[^>]*>/g, "");
  return decodeEntities(text)
    .split("\n")
    .map((line) => line.replace(/\s+/g, " ").trim())
    .filter((line) => line !== "")
    .flatMap(wrap);
}

/** Decodes named and numeric entities in one pass, so "&amp;lt;" gives "&lt;". Unknown ones stay. */
function decodeEntities(text: string): string {
  return text.replace(/&(#[0-9]+|#[xX][0-9a-fA-F]+|[A-Za-z][A-Za-z0-9]*);/g, (whole, name: string) => {
    if (!name.startsWith("#")) return ENTITIES[name] ?? whole;
    const code = /^#[xX]/.test(name) ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  });
}

function wrap(line: string): string[] {
  const out: string[] = [];
  let rest = line;
  while (rest.length > WIDTH) {
    const cut = rest.lastIndexOf(" ", WIDTH);
    const at = cut > 0 ? cut : WIDTH;
    out.push(rest.slice(0, at));
    rest = rest.slice(at).trimStart();
  }
  return [...out, rest];
}

/** The line with every character the font's encoding (WinAnsi for Helvetica, "€" included) lacks as "?". */
function printable(line: string, encodes: ReadonlySet<number>): string {
  return [...line].map((ch) => (encodes.has(ch.codePointAt(0)!) ? ch : "?")).join("");
}

async function textPdf(lines: readonly string[]): Promise<Uint8Array> {
  const pdf = await PDFDocument.create({ updateMetadata: false });
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const encodes = new Set(font.getCharacterSet().filter((code) => code >= 0x20));
  const perPage = Math.floor((A4[1] - 2 * MARGIN) / LEADING);
  for (let start = 0; start === 0 || start < lines.length; start += perPage) {
    const page = pdf.addPage(A4);
    lines.slice(start, start + perPage).forEach((line, i) => {
      page.drawText(printable(line, encodes), { x: MARGIN, y: A4[1] - MARGIN - i * LEADING, size: SIZE, font });
    });
  }
  pdf.setTitle("Printed email");
  pdf.setCreationDate(MADE);
  pdf.setModificationDate(MADE);
  return pdf.save();
}
