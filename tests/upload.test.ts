import { describe, expect, it } from "vitest";
import type { DriveFile, UploadOptions } from "../src/shared/google/drive";
import {
  amazonDocKey,
  DOC_KEY_PROPERTY,
  type DrivePort,
  listMonthFolders,
  type ReceiptToUpload,
  type UploadOutcome,
  uploadReceipts,
} from "../src/tools/amazon-receipts/upload";

const JULY = ["Demo folder – TEST", "2026 Demo Finances", "(7) July 2026 Receipts - Demo"];
const AUGUST = ["Demo folder – TEST", "2026 Demo Finances", "(8) August 2026 Receipts - Demo"];

interface FakeFolder {
  id: string;
  parentId: string;
  name: string;
}

/** An in-memory shared drive: folders by parent and name, files by folder. */
class FakeDrive implements DrivePort {
  readonly driveId = "drive";
  folders: FakeFolder[] = [];
  files: (DriveFile & { folderId: string })[] = [];
  uploads: UploadOptions[] = [];
  created: string[] = [];
  private next = 1;

  addPath(names: readonly string[]): string {
    let parentId = this.driveId;
    for (const name of names) {
      parentId = this.folders.find((f) => f.parentId === parentId && f.name === name)?.id ?? this.makeFolder(parentId, name);
    }
    return parentId;
  }

  addFile(folderId: string, name: string, appProperties: Record<string, string> = {}): DriveFile {
    const file = { id: `file${this.next++}`, name, webViewLink: "", appProperties, folderId };
    this.files.push(file);
    return file;
  }

  async findFolder(parentId: string, name: string): Promise<string | null> {
    return this.folders.find((f) => f.parentId === parentId && f.name === name)?.id ?? null;
  }

  async findFolders(parentId: string, name: string): Promise<string[]> {
    return this.folders.filter((f) => f.parentId === parentId && f.name === name).map((f) => f.id);
  }

  async createFolder(parentId: string, name: string): Promise<string> {
    this.created.push(name);
    return this.makeFolder(parentId, name);
  }

  async listFileNames(folderId: string): Promise<string[]> {
    return this.files.filter((f) => f.folderId === folderId).map((f) => f.name);
  }

  async listFiles(folderId: string): Promise<DriveFile[]> {
    return this.files.filter((f) => f.folderId === folderId);
  }

  async findByAppProperty(folderId: string, key: string, value: string): Promise<DriveFile[]> {
    return this.files.filter((f) => f.folderId === folderId && f.appProperties[key] === value);
  }

  async upload(opts: UploadOptions): Promise<DriveFile> {
    this.uploads.push(opts);
    return this.addFile(opts.folderId, opts.name, opts.appProperties);
  }

  private makeFolder(parentId: string, name: string): string {
    const id = `folder${this.next++}`;
    this.folders.push({ id, parentId, name });
    return id;
  }
}

const nameOf = (o: UploadOutcome): string | null => ("file" in o ? o.file.name : null);

function receipt(over: Partial<ReceiptToUpload> = {}): ReceiptToUpload {
  return {
    orderId: "302-5550003-0000003",
    documentId: "d1d1d1d1d1d1d1d1",
    baseName: "Amazon_€36.86_28.07.2026.pdf",
    localPath: "/tmp/invoice.pdf",
    folderPath: JULY,
    ...over,
  };
}

describe("amazonDocKey", () => {
  it("joins the order ID and the document id", () => {
    expect(amazonDocKey("302-5550003-0000003", "d1d1d1d1d1d1d1d1")).toBe("302-5550003-0000003/d1d1d1d1d1d1d1d1");
  });
});

describe("uploadReceipts", () => {
  it("uploads a new receipt under its base name, tagged with its document key", async () => {
    const drive = new FakeDrive();
    const july = drive.addPath(JULY);

    const [outcome] = await uploadReceipts(drive, [receipt()], { dryRun: false });

    expect(outcome).toEqual({ status: "uploaded", file: { id: expect.any(String), name: "Amazon_€36.86_28.07.2026.pdf" } });
    expect(drive.uploads).toEqual([
      {
        folderId: july,
        name: "Amazon_€36.86_28.07.2026.pdf",
        localPath: "/tmp/invoice.pdf",
        mimeType: "application/pdf",
        appProperties: { [DOC_KEY_PROPERTY]: "302-5550003-0000003/d1d1d1d1d1d1d1d1" },
      },
    ]);
  });

  it("reuses a file already uploaded for the same document, whatever it is called now", async () => {
    const drive = new FakeDrive();
    const july = drive.addPath(JULY);
    const existing = drive.addFile(july, "Amazon_€36.86_28.07.2026(1).pdf", {
      [DOC_KEY_PROPERTY]: "302-5550003-0000003/d1d1d1d1d1d1d1d1",
    });

    const [outcome] = await uploadReceipts(drive, [receipt()], { dryRun: false });

    expect(outcome).toEqual({ status: "reused", file: { id: existing.id, name: existing.name } });
    expect(drive.uploads).toEqual([]);
  });

  it("adds a (n) suffix when the name is taken by another file", async () => {
    const drive = new FakeDrive();
    const july = drive.addPath(JULY);
    drive.addFile(july, "Amazon_€36.86_28.07.2026.pdf");

    const [outcome] = await uploadReceipts(drive, [receipt()], { dryRun: false });

    expect(nameOf(outcome!)).toBe("Amazon_€36.86_28.07.2026(2).pdf");
  });

  describe("a month with two folders (#683)", () => {
    async function twoFolders() {
      const drive = new FakeDrive();
      const older = drive.addPath(JULY);
      const { parentId, name } = drive.folders.find((f) => f.id === older)!;
      const newer = await drive.createFolder(parentId, name);
      drive.created = [];
      return { drive, older, newer };
    }

    it("puts a new receipt in the older one, under a name that is free in both", async () => {
      const { drive, older, newer } = await twoFolders();
      drive.addFile(newer, "Amazon_€36.86_28.07.2026.pdf");
      const [outcome] = await uploadReceipts(drive, [receipt()], { dryRun: false });
      expect(outcome).toMatchObject({ status: "uploaded", file: { name: "Amazon_€36.86_28.07.2026(2).pdf" } });
      expect([drive.uploads.map((u) => u.folderId), drive.created]).toEqual([[older], []]);
    });

    it("finds what was uploaded or put by hand in the newer one", async () => {
      const { drive, newer } = await twoFolders();
      const existing = drive.addFile(newer, "Any.pdf", { [DOC_KEY_PROPERTY]: amazonDocKey("302-5550003-0000003", "d1d1d1d1d1d1d1d1") });
      const byHand = drive.addFile(newer, "Amazon_€5.00_28.07.2026.pdf");
      const receipts = [receipt(), receipt({ documentId: "d2", baseName: "Amazon_€5.00_28.07.2026.pdf" })];
      const outcomes = await uploadReceipts(drive, receipts, { dryRun: false, reuseByName: true });
      expect(outcomes.map((o) => "file" in o && [o.status, o.file.id])).toEqual([["reused", existing.id], ["reused", byHand.id]]);
      expect(drive.uploads).toEqual([]);
    });

    it("gives the lists of a year both, the older one first", async () => {
      const { drive, older, newer } = await twoFolders();
      const [one, two] = [drive.addFile(older, "One.pdf"), drive.addFile(newer, "Two.pdf")];
      const listed = await listMonthFolders(drive, (month) => (month === 7 ? JULY : month === 8 ? AUGUST : ["none", String(month)]));
      expect(listed.map((f) => [f.month, f.path, f.folderId, f.files.map((file) => file.id)])).toEqual([
        [7, JULY.join(" / "), older, [one.id]],
        [7, JULY.join(" / "), newer, [two.id]],
      ]);
    });
  });

  describe("reuseByName (--real-folders)", () => {
    it("reuses an unkeyed file with the base name instead of uploading a copy", async () => {
      const drive = new FakeDrive();
      const july = drive.addPath(JULY);
      const byHand = drive.addFile(july, "Amazon_€36.86_28.07.2026.pdf");

      const [outcome] = await uploadReceipts(drive, [receipt()], { dryRun: false, reuseByName: true });

      expect(outcome).toEqual({ status: "reused", file: { id: byHand.id, name: byHand.name } });
      expect(drive.uploads).toEqual([]);
    });

    it("never reuses a file that carries another document's key", async () => {
      const drive = new FakeDrive();
      const july = drive.addPath(JULY);
      drive.addFile(july, "Amazon_€36.86_28.07.2026.pdf", { [DOC_KEY_PROPERTY]: "999-other/abc" });

      const [outcome] = await uploadReceipts(drive, [receipt()], { dryRun: false, reuseByName: true });

      expect(outcome).toMatchObject({ status: "uploaded", file: { name: "Amazon_€36.86_28.07.2026(2).pdf" } });
    });

    it("sends a name two documents or two files could fit to a person, and uploads nothing for it", async () => {
      const drive = new FakeDrive();
      const july = drive.addPath(JULY);
      drive.addFile(july, "Amazon_€36.86_28.07.2026.pdf");
      drive.addFile(july, "Amazon_€36.86_28.07.2026 (2).pdf");
      const one = await uploadReceipts(drive, [receipt()], { dryRun: false, reuseByName: true });
      expect(one[0]).toEqual({ status: "ambiguous-name", candidates: ["Amazon_€36.86_28.07.2026.pdf", "Amazon_€36.86_28.07.2026 (2).pdf"] });

      const two = await uploadReceipts(drive, [receipt(), receipt({ orderId: "302-0000000-0000000" })], { dryRun: false, reuseByName: true });
      expect(two.map((o) => o.status)).toEqual(["ambiguous-name", "ambiguous-name"]);
      expect(drive.uploads).toEqual([]);
    });

    it("pairs one order's same-name documents with as many unkeyed files of that name, one each", async () => {
      // Same name: the same amount and date; one order: interchangeable.
      const drive = new FakeDrive();
      const july = drive.addPath(JULY);
      const second = drive.addFile(july, "Amazon_€36.86_28.07.2026(2).pdf");
      const first = drive.addFile(july, "Amazon_€36.86_28.07.2026(1).pdf");
      const outcomes = await uploadReceipts(drive, [receipt({ documentId: "bbb" }), receipt({ documentId: "aaa" })], { dryRun: false, reuseByName: true });
      expect(outcomes).toEqual([
        { status: "reused", file: { id: second.id, name: second.name } },
        { status: "reused", file: { id: first.id, name: first.name } },
      ]);
      expect(drive.uploads).toEqual([]);
    });

    it("leaves one order's same-name documents to a person when the file count differs", async () => {
      const drive = new FakeDrive();
      const july = drive.addPath(JULY);
      for (const n of [1, 2, 3]) drive.addFile(july, `Amazon_€36.86_28.07.2026(${n}).pdf`);
      const outcomes = await uploadReceipts(drive, [receipt({ documentId: "aaa" }), receipt({ documentId: "bbb" })], { dryRun: false, reuseByName: true });
      expect(outcomes.map((o) => o.status)).toEqual(["ambiguous-name", "ambiguous-name"]);
    });

    it("still uploads when no file has the name", async () => {
      const drive = new FakeDrive();
      drive.addPath(JULY);
      const [outcome] = await uploadReceipts(drive, [receipt()], { dryRun: true, reuseByName: true });
      expect(outcome).toMatchObject({ status: "would-upload", file: { name: "Amazon_€36.86_28.07.2026.pdf" } });
    });
  });

  it("numbers several new receipts with the same name (1), (2)", async () => {
    const drive = new FakeDrive();
    drive.addPath(JULY);

    const outcomes = await uploadReceipts(
      drive,
      [receipt({ documentId: "aaaa000000000001" }), receipt({ documentId: "aaaa000000000002" })],
      { dryRun: false },
    );

    expect(outcomes.map(nameOf)).toEqual(["Amazon_€36.86_28.07.2026(1).pdf", "Amazon_€36.86_28.07.2026(2).pdf"]);
  });

  it("uploads a document shared by several rows once and gives every row that file", async () => {
    const drive = new FakeDrive();
    drive.addPath(JULY);

    const outcomes = await uploadReceipts(drive, [receipt(), receipt()], { dryRun: false });

    expect(drive.uploads).toHaveLength(1);
    expect(outcomes[0]).toEqual(outcomes[1]);
    expect(nameOf(outcomes[0]!)).toBe("Amazon_€36.86_28.07.2026.pdf");
  });

  it("rejects the same document given two different names or folders", async () => {
    const drive = new FakeDrive();
    await expect(
      uploadReceipts(drive, [receipt(), receipt({ baseName: "Amazon_€36.86_29.07.2026.pdf" })], { dryRun: false }),
    ).rejects.toThrow(/same document/);
    await expect(uploadReceipts(drive, [receipt(), receipt({ folderPath: AUGUST })], { dryRun: false })).rejects.toThrow(
      /same document/,
    );
  });

  it("creates missing folders on a live run", async () => {
    const drive = new FakeDrive();

    await uploadReceipts(drive, [receipt()], { dryRun: false });

    expect(drive.created).toEqual(JULY);
    expect(drive.uploads).toHaveLength(1);
  });

  it("works per month folder and returns outcomes in input order", async () => {
    const drive = new FakeDrive();
    const august = drive.addPath(AUGUST);
    drive.addFile(august, "Amazon_€36.86_28.07.2026.pdf");

    const outcomes = await uploadReceipts(
      drive,
      [receipt({ documentId: "aaaa000000000001", folderPath: AUGUST }), receipt({ documentId: "aaaa000000000002" })],
      { dryRun: false },
    );

    expect(outcomes.map(nameOf)).toEqual(["Amazon_€36.86_28.07.2026(2).pdf", "Amazon_€36.86_28.07.2026.pdf"]);
  });

  describe("dry run", () => {
    it("names what it would upload and writes nothing", async () => {
      const drive = new FakeDrive();
      const july = drive.addPath(JULY);
      drive.addFile(july, "Amazon_€36.86_28.07.2026.pdf");

      const [outcome] = await uploadReceipts(drive, [receipt()], { dryRun: true });

      expect(outcome).toEqual({ status: "would-upload", file: { id: "", name: "Amazon_€36.86_28.07.2026(2).pdf" } });
      expect(drive.uploads).toEqual([]);
    });

    it("still finds a file to reuse", async () => {
      const drive = new FakeDrive();
      const july = drive.addPath(JULY);
      drive.addFile(july, "Amazon_€36.86_28.07.2026.pdf", { [DOC_KEY_PROPERTY]: "302-5550003-0000003/d1d1d1d1d1d1d1d1" });

      const [outcome] = await uploadReceipts(drive, [receipt()], { dryRun: true });

      expect(outcome!.status).toBe("reused");
    });

    it("treats a missing folder as empty and creates nothing", async () => {
      const drive = new FakeDrive();

      const [outcome] = await uploadReceipts(drive, [receipt()], { dryRun: true });

      expect(outcome).toEqual({ status: "would-upload", file: { id: "", name: "Amazon_€36.86_28.07.2026.pdf" } });
      expect(drive.created).toEqual([]);
    });
  });
});
