import { join } from "node:path";
import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import type { DriveFile } from "../src/shared/google/drive";
import { pageNames, runSplit, type SplitPorts, splitPdf } from "../src/tools/receipts-inbox/split";
import { recordingKeys } from "./helpers/recording-keys";

async function pdfWithPages(count: number): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  for (let i = 0; i < count; i++) doc.addPage([100 + i, 200]);
  return doc.save();
}

const file = (id: string, name: string, mimeType = "application/pdf"): DriveFile => ({ id, name, webViewLink: "", appProperties: {}, mimeType });

interface Fake {
  ports: SplitPorts;
  uploads: { folderId: string; name: string }[];
  written: Map<string, Uint8Array>;
  downloads: string[];
}

function fake(opts: { parentFiles: DriveFile[]; inboxNames?: string[]; batch?: Uint8Array }): Fake {
  const uploads: Fake["uploads"] = [];
  const written = new Map<string, Uint8Array>();
  const downloads: string[] = [];
  const ports: SplitPorts = {
    drive: {
      driveId: "drive",
      findFolder: async (parent, name) => `${parent}/${name}`,
      createFolder: async () => {
        throw new Error("split must not create folders");
      },
      listFiles: async (folderId) => (folderId === "drive/Demo scans" ? opts.parentFiles : []),
      listFileNames: async () => opts.inboxNames ?? [],
      download: async (_id, localPath) => {
        downloads.push(localPath);
        written.set(localPath, opts.batch ?? new Uint8Array());
      },
      upload: async (o) => {
        uploads.push({ folderId: o.folderId, name: o.name });
        return file(`new-${o.name}`, o.name);
      },
    },
    readFile: async (path) => written.get(path)!,
    writeFile: async (path, bytes) => void written.set(path, bytes),
    makeDir: () => {},
    log: () => {},
  };
  return { ports, uploads, written, downloads };
}

const options = (dryRun: boolean) => ({ name: "Scan 1.pdf", dryRun, inboxPath: ["Demo scans", "Split"], localDir: "dl" });

describe("pageNames", () => {
  it("numbers pages from 1 after the name without .pdf", () => {
    expect(pageNames("Scan 1.pdf", 3)).toEqual(["Scan 1-1.pdf", "Scan 1-2.pdf", "Scan 1-3.pdf"]);
  });
});

describe("splitPdf", () => {
  it("gives one one-page PDF per page, in order", async () => {
    const pages = await splitPdf(await pdfWithPages(3));
    expect(pages).toHaveLength(3);
    for (const [i, bytes] of pages.entries()) {
      const doc = await PDFDocument.load(bytes);
      expect(doc.getPageCount()).toBe(1);
      expect(doc.getPage(0).getWidth()).toBe(100 + i);
    }
  });

  it("stamps each page with the clock it is given, so one batch and one clock give the same bytes", async () => {
    const batch = await pdfWithPages(2);
    const now = () => new Date("2026-11-02T09:00:00.000Z");
    const first = await splitPdf(batch, now);
    await new Promise((resolve) => setTimeout(resolve, 5));
    const second = await splitPdf(batch, now);
    expect(second).toEqual(first);
    const doc = await PDFDocument.load(first[0]!, { updateMetadata: false });
    expect(doc.getCreationDate()).toEqual(now());
    expect(doc.getModificationDate()).toEqual(now());
  });
});

describe("runSplit", () => {
  it("uploads every page to the inbox and leaves the batch alone", async () => {
    const f = fake({ parentFiles: [file("b", "Scan 1.pdf")], batch: await pdfWithPages(3) });
    const result = await runSplit(f.ports, options(false));
    expect(f.uploads).toEqual([
      { folderId: "drive/Demo scans/Split", name: "Scan 1-1.pdf" },
      { folderId: "drive/Demo scans/Split", name: "Scan 1-2.pdf" },
      { folderId: "drive/Demo scans/Split", name: "Scan 1-3.pdf" },
    ]);
    expect(result.pages.map((p) => p.name)).toEqual(["Scan 1-1.pdf", "Scan 1-2.pdf", "Scan 1-3.pdf"]);
    expect(f.written.has(join("dl", "split", "Scan 1-3.pdf"))).toBe(true);
  });

  it("uploads nothing in a dry run", async () => {
    const f = fake({ parentFiles: [file("b", "Scan 1.pdf")], batch: await pdfWithPages(2) });
    const result = await runSplit(f.ports, options(true));
    expect(f.uploads).toEqual([]);
    expect(result.pages).toHaveLength(2);
  });

  it("stops with no upload when a page name is already in the inbox", async () => {
    const f = fake({ parentFiles: [file("b", "Scan 1.pdf")], inboxNames: ["Scan 1-2.pdf"], batch: await pdfWithPages(3) });
    await expect(runSplit(f.ports, options(false))).rejects.toThrow(/Already in the inbox: Scan 1-2\.pdf/);
    expect(f.uploads).toEqual([]);
  });

  it("stops when no file has that name", async () => {
    const f = fake({ parentFiles: [file("x", "Other.pdf")] });
    await expect(runSplit(f.ports, options(false))).rejects.toThrow(/Scan 1\.pdf: 0 files/);
    expect(f.downloads).toEqual([]);
  });

  it("stops when two files have that name", async () => {
    const f = fake({ parentFiles: [file("a", "Scan 1.pdf"), file("b", "Scan 1.pdf")] });
    await expect(runSplit(f.ports, options(false))).rejects.toThrow(/Scan 1\.pdf: 2 files/);
    expect(f.downloads).toEqual([]);
  });

  it("takes one file by id when a scanner has reused the name, and names its pages apart", async () => {
    const f = fake({ parentFiles: [file("old", "Scan 1.pdf"), file("fresh", "Scan 1.pdf")], inboxNames: ["Scan 1-1.pdf"], batch: await pdfWithPages(2) });
    await runSplit(f.ports, { ...options(false), fileId: "fresh", pagesAs: "Scan 1 fresh" });
    expect(f.uploads.map((u) => u.name)).toEqual(["Scan 1 fresh-1.pdf", "Scan 1 fresh-2.pdf"]);
  });

  it("stops when the file with that id is gone", async () => {
    const f = fake({ parentFiles: [file("old", "Scan 1.pdf")], batch: await pdfWithPages(2) });
    await expect(runSplit(f.ports, { ...options(false), fileId: "fresh" })).rejects.toThrow(/Scan 1\.pdf: 0 files/);
  });

  it("stops when the inbox folder is missing", async () => {
    const f = fake({ parentFiles: [] });
    f.ports.drive.findFolder = async () => null;
    await expect(runSplit(f.ports, options(false))).rejects.toThrow(/No inbox folder/);
  });
});

// #52b §2.10: each page the split uploads is its own Change, so undo can take back one page.
describe("runSplit: what it tells the log", () => {
  it("uploads each page under its own key, with the page and the batch as its Why", async () => {
    const f = fake({ parentFiles: [file("b", "Scan 1.pdf")], batch: await pdfWithPages(2) });
    const { events, keys } = recordingKeys();
    const upload = f.ports.drive.upload;
    f.ports.drive.upload = async (o) => (events.push(`upload ${o.name}`), upload(o));
    await runSplit({ ...f.ports, keys }, options(false));
    expect(events).toEqual([
      `under Scan 1.pdf#1 "Page 1 of Scan 1.pdf"`,
      "upload Scan 1-1.pdf",
      "end Scan 1.pdf#1",
      `under Scan 1.pdf#2 "Page 2 of Scan 1.pdf"`,
      "upload Scan 1-2.pdf",
      "end Scan 1.pdf#2",
    ]);
  });

  it("a dry run opens no key", async () => {
    const f = fake({ parentFiles: [file("b", "Scan 1.pdf")], batch: await pdfWithPages(2) });
    const { events, keys } = recordingKeys();
    await runSplit({ ...f.ports, keys }, options(true));
    expect(events).toEqual([]);
  });
});
