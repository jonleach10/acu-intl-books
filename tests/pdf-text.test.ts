import { PDFDocument, StandardFonts } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { pdfTextPages } from "../src/shared/pdf-text";

/** A born-digital PDF with a text layer: one page per list of lines. Synthetic values only. */
async function textPdf(pages: string[][]): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  for (const lines of pages) {
    const page = pdf.addPage([595, 842]);
    lines.forEach((line, i) => page.drawText(line, { x: 50, y: 780 - i * 20, size: 12, font }));
  }
  return pdf.save();
}

describe("pdfTextPages", () => {
  it("returns the text layer, one string per page", async () => {
    const bytes = await textPdf([
      ["Muster Dienste GmbH", "Rechnungsnummer 2026-0042"],
      ["IBAN DE00 1234 5678 9012 3456 78"],
    ]);
    const pages = await pdfTextPages(bytes);
    expect(pages).toHaveLength(2);
    expect(pages![0]).toContain("Rechnungsnummer 2026-0042");
    expect(pages![1]).toContain("DE00 1234 5678 9012 3456 78");
  });

  it("returns empty pages for a PDF with no text layer", async () => {
    const pdf = await PDFDocument.create();
    pdf.addPage([595, 842]);
    expect(await pdfTextPages(await pdf.save())).toEqual([""]);
  });

  it("returns null for bytes that aren't a PDF, so the caller asks Drive's OCR instead", async () => {
    expect(await pdfTextPages(new TextEncoder().encode("not a pdf"))).toBeNull();
  });

  it("leaves the caller's bytes intact", async () => {
    const bytes = await textPdf([["Muster Dienste GmbH"]]);
    const before = bytes.length;
    await pdfTextPages(bytes);
    expect(bytes.length).toBe(before);
  });
});
