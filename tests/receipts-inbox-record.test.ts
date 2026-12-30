import { join } from "node:path";
import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import type { DriveFile } from "../src/shared/google/drive";
import { validateManifest } from "../src/tools/receipts-inbox/manifest";
import { buildRecordPdf, coverLines, parseRecordSpec, type RecordPorts, runRecord } from "../src/tools/receipts-inbox/record";
import { TEST_PROGRAM } from "./helpers/program";
import { recordingKeys } from "./helpers/recording-keys";

const TODAY = { year: 2026, month: 10, day: 27 };
/** Where runRecord writes the record's PDF, joined as this platform joins paths (#78a). */
const RECORD_PDF = join("dl/records", "Casa Muster_€46.50_21.09.2026.pdf");
/** The command line's program: config.json's, which has a legal name and no program name. */
const PROGRAM = { ...TEST_PROGRAM, legalName: "Example Program GmbH" };
const STATEMENT = "Prepared by Example Program GmbH on 27.10.2026. This is not a document issued by the vendor.";

const base = {
  kind: "cash-payment",
  vendor: "Casa Muster",
  date: "21.09.2026",
  amount: "€46.50",
  paidBy: "cash",
  lines: ["Paint and brushes for the poster afternoon", "Paint €39.20 + brushes €7.30"],
};

// A 1x1 white PNG.
const PNG = Uint8Array.from(
  Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64"),
);

async function pdfWithPages(count: number): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  for (let i = 0; i < count; i++) doc.addPage([100, 200]);
  return doc.save();
}

describe("parseRecordSpec", () => {
  it("accepts a full spec", () => {
    const spec = parseRecordSpec({ ...base, target: { tab: "(9) September 2026", row: 31 }, attachments: ["a.png"] });
    expect(spec.amountCents).toBe(4650);
    expect(spec.date).toEqual({ year: 2026, month: 9, day: 21 });
    expect(spec.target).toEqual({ tab: "(9) September 2026", row: 31 });
    expect(spec.attachments).toEqual(["a.png"]);
  });

  it("makes target and attachments optional", () => {
    const spec = parseRecordSpec(base);
    expect(spec.target).toBeUndefined();
    expect(spec.attachments).toEqual([]);
  });

  it.each([
    [{ kind: "receipt" }, /kind/],
    [{ vendor: "" }, /vendor/],
    [{ vendor: "A_B" }, /vendor/],
    [{ date: "2026-09-21" }, /date/],
    [{ date: "31.02.2026" }, /date/],
    [{ amount: "lots" }, /amount/],
    [{ amount: "€0.00" }, /amount/],
    [{ paidBy: "cheque" }, /paidBy/],
    [{ target: { tab: "Cash", row: 3 } }, /target\.tab/],
    [{ target: { tab: "(9) September 2026", row: 0 } }, /target\.row/],
    [{ lines: ["ok", 5] }, /lines\[1\]/],
    [{ lines: "text" }, /lines/],
    [{ attachments: ["notes.txt"] }, /attachments\[0\]/],
    [{ attachments: "a.png" }, /attachments/],
  ])("rejects %j naming the field", (change, field) => {
    expect(() => parseRecordSpec({ ...base, ...change })).toThrow(field);
  });

  it("rejects something that is not an object", () => {
    expect(() => parseRecordSpec([])).toThrow(/spec/);
  });
});

describe("coverLines", () => {
  const titles: [string, string][] = [
    ["cash-payment", "Cash payment record (no receipt issued by the vendor)"],
    ["lost-receipt", "Lost receipt record (the vendor's receipt is lost)"],
    ["order-record", "Order record (no receipt issued by the vendor)"],
  ];

  it.each(titles)("%s has its title first and the statement of who made it last, in bold", (kind, title) => {
    const lines = coverLines(parseRecordSpec({ ...base, kind }), TODAY, PROGRAM);
    expect(lines[0]!.text).toBe(title);
    expect(lines.at(-1)).toMatchObject({ text: STATEMENT, bold: true });
  });

  it("lists vendor, date, amount, paid by, sheet row and the spec's lines", () => {
    const text = coverLines(parseRecordSpec({ ...base, target: { tab: "(9) September 2026", row: 31 } }), TODAY, PROGRAM).map((l) => l.text);
    expect(text).toContain("Vendor: Casa Muster");
    expect(text).toContain("Date: 21.09.2026");
    expect(text).toContain("Amount: €46.50");
    expect(text).toContain("Paid by: cash");
    expect(text).toContain("Sheet row: (9) September 2026, row 31");
    expect(text).toContain("Paint and brushes for the poster afternoon");
  });

  it("leaves out the sheet row without a target", () => {
    const text = coverLines(parseRecordSpec(base), TODAY, PROGRAM).map((l) => l.text);
    expect(text.some((t) => t.startsWith("Sheet row"))).toBe(false);
  });
});

describe("buildRecordPdf", () => {
  it("is one cover page with no attachments, titled with the cover title, vendor and date", async () => {
    const doc = await PDFDocument.load(await buildRecordPdf(parseRecordSpec(base), [], TODAY, PROGRAM));
    expect(doc.getPageCount()).toBe(1);
    expect(doc.getTitle()).toBe("Cash payment record (no receipt issued by the vendor) - Casa Muster - 21.09.2026");
  });

  it("adds one page for a PNG and the pages of a PDF, in order", async () => {
    const attachments = [
      { name: "bill.png", bytes: PNG },
      { name: "history.pdf", bytes: await pdfWithPages(2) },
    ];
    const doc = await PDFDocument.load(await buildRecordPdf(parseRecordSpec(base), attachments, TODAY, PROGRAM));
    expect(doc.getPageCount()).toBe(4);
    expect(doc.getPage(2).getWidth()).toBe(100);
  });

  it("wraps a long line instead of running off the page", async () => {
    const spec = parseRecordSpec({ ...base, lines: ["word ".repeat(80)] });
    const doc = await PDFDocument.load(await buildRecordPdf(spec, [], TODAY, PROGRAM));
    expect(doc.getPageCount()).toBe(1);
  });
});

const file = (id: string, name: string): DriveFile => ({ id, name, webViewLink: "", appProperties: {} });

interface Fake {
  ports: RecordPorts;
  uploads: { folderId: string; name: string; localPath: string }[];
  written: Map<string, Uint8Array>;
}

function fake(opts: { inboxNames?: string[]; files?: Record<string, Uint8Array> } = {}): Fake {
  const uploads: Fake["uploads"] = [];
  const written = new Map<string, Uint8Array>();
  const files = opts.files ?? {};
  const ports: RecordPorts = {
    drive: {
      driveId: "drive",
      findFolder: async (parent, name) => `${parent}/${name}`,
      createFolder: async () => {
        throw new Error("record must not create folders");
      },
      listFileNames: async () => opts.inboxNames ?? [],
      upload: async (o) => {
        uploads.push({ folderId: o.folderId, name: o.name, localPath: o.localPath! });
        return file(`new-${uploads.length}`, o.name);
      },
    },
    readFile: async (path) => files[path] ?? (() => { throw new Error(`no ${path}`); })(),
    fileExists: async (path) => path in files,
    writeFile: async (path, bytes) => void written.set(path, bytes),
    makeDir: () => {},
    log: () => {},
  };
  return { ports, uploads, written };
}

const options = (raw: unknown, dryRun = false, entries: object[] = []) => ({
  spec: parseRecordSpec(raw),
  specDir: "specs",
  dryRun,
  today: TODAY,
  program: PROGRAM,
  inboxPath: ["Demo scans", "Split"],
  localDir: "dl/records",
  manifest: { entries: entries as never },
});

describe("runRecord", () => {
  it("uploads under the standard receipt name and adds a new manifest entry", async () => {
    const f = fake({ files: { [join("specs", "bill.png")]: PNG } });
    const result = await runRecord(f.ports, options({ ...base, target: { tab: "(9) September 2026", row: 31 }, attachments: ["bill.png"] }));
    expect(f.uploads.map((u) => [u.folderId, u.name])).toEqual([["drive/Demo scans/Split", "Casa Muster_€46.50_21.09.2026.pdf"]]);
    expect(f.uploads[0]!.localPath).toBe(RECORD_PDF);
    expect(f.written.has(RECORD_PDF)).toBe(true);
    const entry = result.manifest.entries.at(-1)!;
    expect(entry).toMatchObject({
      fileId: "new-1",
      driveName: "Casa Muster_€46.50_21.09.2026.pdf",
      status: "new",
      localPath: RECORD_PDF,
      target: { tab: "(9) September 2026", row: 31 },
      read: { vendor: "Casa Muster", amount: "€46.50", date: "21.09.2026", kind: "receipt", paidBy: "cash" },
    });
    expect((entry.read as { note: string }).note).toBe(
      "Record made by Example Program GmbH, not a vendor document: Cash payment record (no receipt issued by the vendor)",
    );
    expect(entry.md5).toMatch(/^[0-9a-f]{32}$/);
    expect(() => validateManifest(result.manifest)).not.toThrow();
  });

  it("leaves target off the entry when the spec has none", async () => {
    const f = fake();
    const result = await runRecord(f.ports, options(base));
    expect(result.manifest.entries[0]).not.toHaveProperty("target");
  });

  it("adds (2) when the name is in the inbox or the manifest", async () => {
    const f = fake({ inboxNames: ["Casa Muster_€46.50_21.09.2026.pdf"] });
    const first = await runRecord(f.ports, options(base));
    expect(first.name).toBe("Casa Muster_€46.50_21.09.2026 (2).pdf");

    const g = fake();
    const taken = { fileId: "x", driveName: "Casa Muster_€46.50_21.09.2026.pdf", md5: "m", localPath: "p", status: "new", read: null };
    const second = await runRecord(g.ports, options(base, false, [taken]));
    expect(second.name).toBe("Casa Muster_€46.50_21.09.2026 (2).pdf");
    expect(second.manifest.entries).toHaveLength(2);
  });

  it("writes the PDF but uploads nothing and changes no manifest in a dry run", async () => {
    const f = fake();
    const result = await runRecord(f.ports, options(base, true));
    expect(f.uploads).toEqual([]);
    expect(f.written.has(RECORD_PDF)).toBe(true);
    expect(result.manifest.entries).toEqual([]);
    expect(result.uploaded).toBe(false);
  });

  it("names the attachment that does not exist", async () => {
    const f = fake();
    await expect(runRecord(f.ports, options({ ...base, attachments: ["gone.png"] }))).rejects.toThrow(/attachments\[0\].*gone\.png/);
    expect(f.uploads).toEqual([]);
  });

  it("makes no file and uploads nothing while the program has no legal name", async () => {
    const f = fake();
    const unnamed = { ...options(base), program: { ...PROGRAM, legalName: "" } };
    await expect(runRecord(f.ports, unnamed)).rejects.toThrow("The program has no legal name yet");
    expect([f.uploads, f.written.size]).toEqual([[], 0]);
  });

  it("stops when the inbox folder is missing", async () => {
    const f = fake();
    f.ports.drive.findFolder = async () => null;
    await expect(runRecord(f.ports, options(base))).rejects.toThrow(/No inbox folder/);
  });
});

// #52b §2.10: a record's upload is its own Change, with the kind of record as its Why.
describe("runRecord: what it tells the log", () => {
  it("uploads the record under its inbox name's key, with the kind of record as its Why", async () => {
    const f = fake();
    const { events, keys } = recordingKeys();
    const upload = f.ports.drive.upload;
    f.ports.drive.upload = async (o) => (events.push(`upload ${o.name}`), upload(o));
    await runRecord({ ...f.ports, keys }, options(base));
    const name = "Casa Muster_€46.50_21.09.2026.pdf";
    expect(events).toEqual([
      `under ${name} "A labelled record: Cash payment record (no receipt issued by the vendor)"`,
      `upload ${name}`,
      `end ${name}`,
    ]);
  });

  it("a dry run opens no key", async () => {
    const f = fake();
    const { events, keys } = recordingKeys();
    await runRecord({ ...f.ports, keys }, options(base, true));
    expect(events).toEqual([]);
  });
});
