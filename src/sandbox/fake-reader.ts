// The sandbox's fake reader (docs/sandbox.md, The run, step 7). In production a person fills each scan's
// `read` in the manifest, or the app's reader does. Here the demo data says what each document reads as:
// an email document by its message and part, anything else by its name in the inbox. Each answer is stored as the
// app's reader stores one (applyReading), so its free text is scrubbed of bank identifiers. A copy is marked
// duplicateOf the scan kept, as a person marks one. Pure: it reads nothing and calls nothing.

import { applyReading } from "../shared/reading/apply";
import type { DemoDocument } from "./demo-data/types";
import type { Manifest, ManifestEntry } from "../tools/receipts-inbox/manifest";

export interface ReadInboxResult {
  /** The manifest with the readings filled; the one given is left unchanged. */
  manifest: Manifest;
  /** Drive names given a reading, in manifest order. */
  read: string[];
  /** Drive names answered unreadable. */
  unreadable: string[];
  /** Drive names of unread entries no demo document matches: left unread. */
  unknown: string[];
}

/** Finds an inbox entry's demo document: an email's by its message and part, any other by its name. */
export function documentFinder(documents: readonly DemoDocument[]): (e: ManifestEntry) => DemoDocument | undefined {
  const byName = new Map(documents.filter((d) => d.source !== "email").map((d) => [d.name, d]));
  const byEmail = new Map(
    documents.flatMap((d) => (d.email ? [[`${d.email.messageId}/${d.email.part}`, d] as const] : [])),
  );
  return (e) => (e.source ? byEmail.get(`${e.source.gmailMessageId}/${e.source.part}`) : byName.get(e.driveName));
}

export function readInbox(manifest: Manifest, documents: readonly DemoDocument[]): ReadInboxResult {
  const documentOf = documentFinder(documents);

  const result: ReadInboxResult = { manifest: structuredClone(manifest), read: [], unreadable: [], unknown: [] };
  for (const entry of manifest.entries) {
    if (entry.read !== null) continue;
    const doc = documentOf(entry);
    if (!doc) {
      result.unknown.push(entry.driveName);
      continue;
    }
    const answer =
      "unreadable" in doc.reading
        ? { readable: false, reason: doc.reading.unreadable }
        : { readable: true, ...doc.reading };
    const stored = applyReading(result.manifest, entry.fileId, answer);
    result.manifest = stored.manifest;
    if (doc.duplicateOf !== undefined)
      result.manifest.entries.find((e) => e.fileId === entry.fileId)!.duplicateOf = doc.duplicateOf;
    (stored.readable ? result.read : result.unreadable).push(entry.driveName);
  }
  return result;
}
