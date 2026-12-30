// Combines the scans of one payment into one PDF, pages in the order given. The run reaches this
// through a port, so its tests use a fake; this is the real one.

import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { PDFDocument } from "pdf-lib";

export interface MergedPdf {
  pages: number;
  /** MD5 of the written file, as Drive reports it. */
  md5: string;
}

export async function mergePdfs(paths: readonly string[], outPath: string): Promise<MergedPdf> {
  const merged = await PDFDocument.create();
  let expected = 0;
  for (const p of paths) {
    const src = await PDFDocument.load(await readFile(p));
    for (const page of await merged.copyPages(src, src.getPageIndices())) merged.addPage(page);
    expected += src.getPageCount();
  }
  if (merged.getPageCount() !== expected) throw new Error(`Merged ${merged.getPageCount()} pages, expected ${expected}`);
  const bytes = await merged.save();
  await mkdir(dirname(outPath), { recursive: true });
  await writeFile(outPath, bytes);
  return { pages: expected, md5: createHash("md5").update(bytes).digest("hex") };
}
