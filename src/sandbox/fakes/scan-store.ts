// An in-memory ScanStore: it keeps one manifest, as the app's store keeps its scans on Drive. A load copies, so a test
// changes nothing the store holds by changing what it was given.

import type { RowSubject } from "../../shared/items/key";
import type { Manifest, ManifestEntry } from "../../tools/receipts-inbox/manifest";
import type { LoadedScans, ReadBy, ScanNote, ScanStore } from "../../tools/receipts-inbox/scans";

export class FakeScanStore implements ScanStore {
  /** What `propertiesOf` gives for a scan, by file ID, as a test sets it. */
  readonly properties = new Map<string, Record<string, string>>();
  /** What a load gives as the bank lines named for its scans, as a test sets it: it knows no sheet. */
  readonly named = new Map<string, RowSubject>();
  /** The years it says it reads, as a test sets them. */
  years: readonly number[] = [];
  private readonly manifest: Manifest;
  private readonly readBy: ReadBy;

  /** The readings it starts with were handed over from the command line's manifest. */
  constructor(
    manifest: Manifest = { entries: [] },
    readonly notes: readonly ScanNote[] = [],
  ) {
    this.manifest = structuredClone(manifest);
    this.readBy = new Map(manifest.entries.flatMap((e) => (e.read === null ? [] : [[e.fileId, "before"] as const])));
  }

  async load(): Promise<LoadedScans> {
    return {
      ...structuredClone({ manifest: this.manifest, notes: [...this.notes] }),
      beside: new Map(),
      readBy: this.readBy,
      named: new Map(this.named),
      arrived: new Map(),
      settled: new Set(),
      files: new Map(),
      cameIn: new Map(),
      copyOf: new Map(),
      tabs: [],
      propertiesOf: async (fileId) => ({ ...this.properties.get(fileId) }),
      isAsLoaded: async () => true,
    };
  }

  async localFile({ fileId }: Pick<ManifestEntry, "fileId">): Promise<string> {
    return this.manifest.entries.find((e) => e.fileId === fileId)!.localPath;
  }
}
