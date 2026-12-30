// Demo PDFs made with pdf-lib, as buildRecordPdf makes a record: till receipts, invoices and credit
// notes. Every page or its PDF says it is made-up demo data. pdf-lib stamps the clock into a new document's
// metadata, so these fix the dates instead: the same input always gives the same bytes.

import { PDFDocument, StandardFonts, rgb } from "pdf-lib";

/** The date every demo PDF says it was made. */
const MADE = new Date("2026-11-02T09:00:00.000Z");
const PRODUCER = "acu-intl-books sandbox demo data";
export const DEMO_MARK = "Demo data, made up for the ACU Int'l Books sandbox. Not a real document.";

export const TILL: [number, number] = [227, 420];
export const A4: [number, number] = [595.28, 841.89];

export interface PdfLine {
  text: string;
  size?: number;
  bold?: boolean;
}

export interface PdfPage {
  size: [number, number];
  lines: PdfLine[];
  /** Printed so pale a reader can't make it out: pale bars in place of words, so the page has no text, as a real faint scan has none. */
  faint?: boolean;
}

export async function demoPdf(title: string, pages: readonly PdfPage[]): Promise<Uint8Array> {
  const pdf = await PDFDocument.create({ updateMetadata: false });
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  for (const spec of pages) {
    const [width, height] = spec.size;
    const page = pdf.addPage(spec.size);
    const margin = width < 300 ? 16 : 50;
    const ink = rgb(0.1, 0.1, 0.1);
    const pale = rgb(0.93, 0.93, 0.93);
    let y = height - margin - 10;
    for (const line of spec.lines) {
      const size = line.size ?? (width < 300 ? 8 : 11);
      const face = line.bold ? bold : font;
      if (spec.faint) {
        const bar = face.widthOfTextAtSize(line.text, size);
        if (bar > 0) page.drawRectangle({ x: margin, y, width: bar, height: size * 0.6, color: pale });
      } else page.drawText(line.text, { x: margin, y, size, font: face, color: ink });
      y -= size + 6;
    }
    // A faint page says it in the PDF's own subject instead: any words on it would be its text.
    if (spec.faint) {
      pdf.setSubject(DEMO_MARK);
      continue;
    }
    page.drawText(DEMO_MARK, {
      x: margin,
      y: margin / 2,
      size: width < 300 ? 4.5 : 8,
      font,
      color: rgb(0.45, 0.45, 0.45),
    });
  }
  stamp(pdf, title);
  return pdf.save();
}

/** A PDF made elsewhere (buildRecordPdf) with the clock's dates replaced by the fixed ones. */
export async function withFixedDates(bytes: Uint8Array): Promise<Uint8Array> {
  const pdf = await PDFDocument.load(bytes, { updateMetadata: false });
  pdf.setCreationDate(MADE);
  pdf.setModificationDate(MADE);
  return pdf.save();
}

function stamp(pdf: PDFDocument, title: string): void {
  pdf.setTitle(title);
  pdf.setProducer(PRODUCER);
  pdf.setCreator(PRODUCER);
  pdf.setCreationDate(MADE);
  pdf.setModificationDate(MADE);
}
