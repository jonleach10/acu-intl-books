// A file a scene gives the page (door 12): made up by the scene's own code from the demo data, and held in memory only.
// It is its bytes, never a path, and nothing a scene imports can read the disk (tests/shots-made-up-file.test.ts).

export interface MadeUpFile {
  /** The name the page sees. No file has to have it. */
  name: string;
  /** Its MIME type, such as "text/csv". */
  type: string;
  bytes: Uint8Array;
}

/** A made-up file that holds this text, in UTF-8. */
export function madeUpText(name: string, type: string, text: string): MadeUpFile {
  return { name, type, bytes: new TextEncoder().encode(text) };
}
