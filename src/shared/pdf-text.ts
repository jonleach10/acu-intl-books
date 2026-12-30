// A PDF's own text layer, read locally: the first place the check before reading looks for a scan's text
// (the text layer, then OCR). Nothing leaves the Mac.

import { extractText } from "unpdf";

/**
 * The PDF's text layer, one string per page (empty strings for a scan with none), or null when the bytes
 * can't be read as a PDF.
 */
export async function pdfTextPages(pdf: Uint8Array): Promise<string[] | null> {
  try {
    // pdf.js may detach the buffer it is given, so pass a copy and leave the caller's intact.
    const { text } = await extractText(new Uint8Array(pdf), { mergePages: false });
    return text;
  } catch {
    return null;
  }
}
