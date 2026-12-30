// The folder of the scans' PDFs and their text, on the in-memory disk.

import type { ScanDisk } from "../../tools/receipts-inbox/scan-disk";
import type { MemoryDisk } from "./disk";

let parts = 0;

export const memoryScanDisk = (disk: MemoryDisk): ScanDisk => ({
  read: async (path) => (disk.files.has(path) ? disk.readFile(path) : null),
  make: async (path) => {
    const part = `${path}.${parts++}.part`;
    await disk.writeFile(part, new Uint8Array());
    return part;
  },
  write: disk.writeFile,
  rename: async (from, to) => {
    await disk.writeFile(to, await disk.readFile(from));
    disk.files.delete(from);
  },
  remove: async (path) => void disk.files.delete(path),
});
