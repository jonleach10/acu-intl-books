// The sandbox's fake reader (docs/sandbox.md, The run, step 7): in place of a person's reading, it
// answers each unread manifest entry from the demo data's documents. Synthetic data only.

import { describe, expect, it } from "vitest";
import { readInbox } from "../src/sandbox/fake-reader";
import type { DemoDocument } from "../src/sandbox/demo-data/generate";
import { type ManifestEntry, validateManifest } from "../src/tools/receipts-inbox/manifest";

const reading = (vendor: string, amount: string) => ({
  vendor,
  amount,
  date: "05.10.2026",
  kind: "receipt" as const,
  paidBy: "card" as const,
});

const DOCUMENTS: DemoDocument[] = [
  { name: "Scan 0001.pdf", source: "scan", reading: reading("Muster Markt", "€12.30") },
  { name: "Scan 0002.pdf", source: "scan", reading: { unreadable: "The print is too faint to read" } },
  { name: "Scan 0003.pdf", source: "scan", reading: reading("Muster Markt", "€12.30"), duplicateOf: "Scan 0001.pdf" },
  { name: "Batch-1.pdf", source: "batch-page", reading: reading("Beispiel Bäckerei", "€4.20") },
  {
    name: "Email 2026-10-13 Beispielbahn - Ihre Fahrkarte.pdf",
    source: "email",
    reading: reading("Beispielbahn", "€38.90"),
    email: { messageId: "demo-msg-0002", part: 1 },
  },
];

const entry = (fileId: string, driveName: string, extra: Partial<ManifestEntry> = {}): ManifestEntry => ({
  fileId,
  driveName,
  md5: `md5-${fileId}`,
  localPath: `/local/${fileId}.pdf`,
  status: "new",
  read: null,
  ...extra,
});

describe("readInbox", () => {
  it("fills each unread entry with its document's reading, by name, and leaves the manifest it was given alone", () => {
    const manifest = { entries: [entry("f1", "Scan 0001.pdf"), entry("f4", "Batch-1.pdf")] };
    const result = readInbox(manifest, DOCUMENTS);
    expect(result.manifest.entries.map((e) => e.read)).toEqual([
      reading("Muster Markt", "€12.30"),
      reading("Beispiel Bäckerei", "€4.20"),
    ]);
    expect(result.read).toEqual(["Scan 0001.pdf", "Batch-1.pdf"]);
    expect(manifest.entries.every((e) => e.read === null)).toBe(true);
    expect(() => validateManifest(result.manifest)).not.toThrow();
  });

  it("answers unreadable for a scan the demo data says can't be read", () => {
    const result = readInbox({ entries: [entry("f2", "Scan 0002.pdf")] }, DOCUMENTS);
    expect(result.manifest.entries[0]!.read).toEqual({ unreadable: "The print is too faint to read" });
    expect(result.unreadable).toEqual(["Scan 0002.pdf"]);
  });

  it("marks a copy duplicateOf the scan kept, as a person would", () => {
    const result = readInbox({ entries: [entry("f1", "Scan 0001.pdf"), entry("f3", "Scan 0003.pdf")] }, DOCUMENTS);
    expect(result.manifest.entries[1]).toMatchObject({
      read: reading("Muster Markt", "€12.30"),
      duplicateOf: "Scan 0001.pdf",
    });
    expect(() => validateManifest(result.manifest)).not.toThrow();
  });

  it("finds an email's document by its message and part, whatever name the inbox gave it", () => {
    const pulled = entry("u1", "Email 2026-10-13 Beispielbahn - Ihre Fahrkarte (2).pdf", {
      source: { gmailMessageId: "demo-msg-0002", part: 1 },
    });
    const result = readInbox({ entries: [pulled] }, DOCUMENTS);
    expect(result.manifest.entries[0]!.read).toEqual(reading("Beispielbahn", "€38.90"));
  });

  it("leaves an entry it has no document for unread and names it, and never rereads an entry already read", () => {
    const already = entry("f9", "Scan 0001.pdf", { read: reading("Someone else", "€1.00") });
    const result = readInbox({ entries: [entry("x", "Stray.pdf"), already] }, DOCUMENTS);
    expect(result.manifest.entries[0]!.read).toBeNull();
    expect(result.unknown).toEqual(["Stray.pdf"]);
    expect(result.manifest.entries[1]!.read).toEqual(reading("Someone else", "€1.00"));
    expect(result.read).toEqual([]);
  });
});
