// The signature's picture as support installed it on this Mac. It is read each time it is asked for, goes into a filled-in
// form alone, and is never kept, logged or uploaded by itself.

import { readFile } from "node:fs/promises";

/** The picture at this path; null when there is none. The path is the entry point's to give. */
export function signatureAt(path: string): () => Promise<Uint8Array | null> {
  return async () => {
    try {
      return new Uint8Array(await readFile(path));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw err;
    }
  };
}
