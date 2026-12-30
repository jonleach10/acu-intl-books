// In-memory PDF merge port.

import { createHash } from "node:crypto";
import type { MergedPdf } from "../../tools/receipts-inbox/merge";
import type { MemoryDisk } from "./disk";

/**
 * The merge port: records its calls instead of writing a PDF. With a disk, it writes a stand-in for the
 * combined file there, the parts' bytes one after another (not a PDF), so an upload of it finds it, and
 * gives its md5; a page per part. Without one, it writes nothing and the md5 is zeros.
 */
export class FakeMerge {
  calls: { paths: string[]; outPath: string }[] = [];
  failWith: Error | null = null;

  constructor(readonly disk: MemoryDisk | null = null) {}

  merge = async (paths: readonly string[], outPath: string): Promise<MergedPdf> => {
    this.calls.push({ paths: [...paths], outPath });
    if (this.failWith) throw this.failWith;
    if (!this.disk) return { pages: paths.length, md5: "0".repeat(32) };
    const parts = await Promise.all(paths.map((p) => this.disk!.readFile(p)));
    const bytes = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let at = 0;
    for (const p of parts) {
      bytes.set(p, at);
      at += p.length;
    }
    await this.disk.writeFile(outPath, bytes);
    return { pages: paths.length, md5: createHash("md5").update(bytes).digest("hex") };
  };
}
