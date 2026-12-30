import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { mergePdfs } from "../src/tools/receipts-inbox/merge";

async function pdfWithPages(path: string, pages: number, width: number): Promise<void> {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pages; i++) doc.addPage([width, 400]);
  writeFileSync(path, await doc.save());
}

describe("mergePdfs", () => {
  it("writes every page of every scan in order and returns the page count and the file's MD5", async () => {
    const dir = mkdtempSync(join(tmpdir(), "merge-"));
    await pdfWithPages(join(dir, "a.pdf"), 1, 100);
    await pdfWithPages(join(dir, "b.pdf"), 2, 200);
    const out = join(dir, "out", "merged.pdf");

    const result = await mergePdfs([join(dir, "a.pdf"), join(dir, "b.pdf")], out);

    const merged = await PDFDocument.load(readFileSync(out));
    expect(merged.getPages().map((p) => p.getWidth())).toEqual([100, 200, 200]);
    expect(result.pages).toBe(3);
    expect(result.md5).toMatch(/^[0-9a-f]{32}$/);
  });
});
