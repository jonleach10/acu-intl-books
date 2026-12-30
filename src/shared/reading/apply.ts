// Which scans the shared reader reads, and how an answer is stored. Pure. The reader, not Claude,
// writes the manifest: an answer that fails the manifest's own checks becomes an unreadable scan for a
// person, never a guess, and the free text in it is scrubbed of bank identifiers before it's stored.

import { scrubBankIds } from "../bank-ids";
import { type Manifest, type ManifestEntry, validateManifest } from "../../tools/receipts-inbox/manifest";

/** New scans still to read. A scan with a decision on it is left alone. */
export function unreadScans(manifest: Manifest): ManifestEntry[] {
  return manifest.entries.filter(
    (e) =>
      e.status === "new" &&
      e.read === null &&
      e.discarded === undefined &&
      e.duplicateOf === undefined &&
      e.onSheet === undefined &&
      e.personalCard === undefined,
  );
}

/**
 * A copy of the manifest with this scan's answer stored; `readable` is false when it went in as unreadable.
 * The free text (vendor, note, the reason it can't be read) is scrubbed of bank identifiers before it is stored.
 */
export function applyReading(
  manifest: Manifest,
  fileId: string,
  answer: unknown,
): { manifest: Manifest; readable: boolean } {
  const withRead = (read: ManifestEntry["read"]): Manifest => ({
    entries: manifest.entries.map((e) => (e.fileId === fileId ? { ...structuredClone(e), read } : structuredClone(e))),
  });
  const unreadable = (why: string): { manifest: Manifest; readable: boolean } => ({
    manifest: withRead({ unreadable: scrubBankIds(why) }),
    readable: false,
  });
  const scrubbed = (value: unknown): unknown => (typeof value === "string" ? scrubBankIds(value) : value);

  if (typeof answer !== "object" || answer === null) return unreadable("The reading failed the check: no answer");
  const a = answer as Record<string, unknown>;
  if (a.readable !== true) {
    return unreadable(typeof a.reason === "string" && a.reason.trim() !== "" ? a.reason : "Claude could not read it");
  }

  const { amount, date, kind, paidBy, card } = a;
  const [vendor, note] = [scrubbed(a.vendor), scrubbed(a.note)];
  const read = { vendor, amount, date, kind, paidBy, ...(note ? { note } : {}), ...(card ? { card } : {}) };
  try {
    // validateManifest checks every field's shape, so the cast is checked before anything is returned.
    return { manifest: validateManifest(withRead(read as ManifestEntry["read"])), readable: true };
  } catch (err) {
    return unreadable(`The reading failed the check: ${err instanceof Error ? err.message : String(err)}`);
  }
}
