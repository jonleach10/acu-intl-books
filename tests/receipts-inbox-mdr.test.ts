import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { mdrBaseName, resolveNames } from "../src/tools/amazon-receipts/naming";
import { parseReceiptName } from "../src/tools/duplicate-scan/names";
import type { DriveFile } from "../src/shared/google/drive";
import { validateManifest } from "../src/tools/receipts-inbox/manifest";
import { buildMdrPdf, layoutText, ordinalDate, parseMdrSpec } from "../src/tools/receipts-inbox/mdr";
import { type AnySpec, parseSpec, type RecordPorts, runRecord } from "../src/tools/receipts-inbox/record";
import { BLANK_FORM, hasBlankForm } from "./helpers/blank-form";
import { pageTexts } from "./helpers/pdf-marks";
import { TEST_PROGRAM } from "./helpers/program";

/** Who makes a form from a spec: the legal name alone. */
const MAKER = { legalName: "Example Program GmbH" };

// A 1x1 white PNG: a stand-in signature, never the real one.
const PNG = Uint8Array.from(
  Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64"),
);

// Synthetic data only.
const mdr = {
  kind: "missing-receipt-form",
  vendor: "Kaufmuster",
  bankText: "KAUFMUSTER MUSTERSTADT - SHOP 3",
  date: "17.03.2026",
  purchaseDate: "13.03.2026",
  amount: "€38.27",
  paidBy: "card",
  target: { tab: "(3) March 2026", row: 58 },
  items: "Paper plates and cups",
  purpose: "Paper plates and cups for the poster afternoon, for everyone who comes",
  attendees: "Example group",
  signer: "Alex Example",
  signedOn: "18.11.2026",
  template: "form.pdf",
  signature: "sig.png",
};

describe("ordinalDate", () => {
  it.each([
    [1, "1st"],
    [2, "2nd"],
    [3, "3rd"],
    [4, "4th"],
    [11, "11th"],
    [12, "12th"],
    [13, "13th"],
    [21, "21st"],
    [22, "22nd"],
    [23, "23rd"],
    [24, "24th"],
    [30, "30th"],
    [31, "31st"],
  ])("day %i is the %s", (day, ordinal) => {
    expect(ordinalDate({ year: 2026, month: 1, day })).toBe(`January ${ordinal}, 2026`);
  });

  it("names the month in full", () => {
    expect(ordinalDate({ year: 2026, month: 11, day: 6 })).toBe("November 6th, 2026");
  });
});

describe("mdrBaseName", () => {
  it("is the standard receipt name with _MDR before .pdf", () => {
    expect(mdrBaseName("Kaufmuster", 3827, { year: 2026, month: 3, day: 17 })).toBe("Kaufmuster_€38.27_17.03.2026_MDR.pdf");
  });

  it("takes a (n) suffix after _MDR in a month folder", () => {
    expect(resolveNames(["Kaufmuster_€38.27_17.03.2026_MDR.pdf"], ["Kaufmuster_€38.27_17.03.2026_MDR.pdf"])).toEqual(["Kaufmuster_€38.27_17.03.2026_MDR(2).pdf"]);
  });

  it("is still read as a receipt name, suffixed or not", () => {
    const parsed = { vendor: "Kaufmuster", amountCents: 3827, date: { year: 2026, month: 3, day: 17 } };
    expect(parseReceiptName("Kaufmuster_€38.27_17.03.2026_MDR.pdf")).toEqual(parsed);
    expect(parseReceiptName("Kaufmuster_€38.27_17.03.2026_MDR (2).pdf")).toEqual(parsed);
    expect(parseReceiptName("Kaufmuster_€38.27_17.03.2026_MDR(2).pdf")).toEqual(parsed);
  });
});

describe("parseMdrSpec", () => {
  it("accepts a full spec", () => {
    const spec = parseMdrSpec(mdr);
    expect(spec).toMatchObject({
      kind: "missing-receipt-form",
      vendor: "Kaufmuster",
      bankText: "KAUFMUSTER MUSTERSTADT - SHOP 3",
      date: { year: 2026, month: 3, day: 17 },
      purchaseDate: { year: 2026, month: 3, day: 13 },
      amountCents: 3827,
      paidBy: "card",
      target: { tab: "(3) March 2026", row: 58 },
      attendees: "Example group",
      signer: "Alex Example",
      signedOn: { year: 2026, month: 11, day: 18 },
      template: "form.pdf",
      signature: "sig.png",
    });
  });

  it("is what parseSpec gives for the kind, while the other kinds still parse as records", () => {
    expect(parseSpec(mdr).kind).toBe("missing-receipt-form");
    expect(parseSpec({ kind: "cash-payment", vendor: "Casa Muster", date: "21.09.2026", amount: "€46.50", paidBy: "cash" }).kind).toBe("cash-payment");
  });

  it("allows empty or missing attendees", () => {
    expect(parseMdrSpec({ ...mdr, attendees: "" }).attendees).toBe("");
    const noAttendees: Record<string, unknown> = { ...mdr };
    delete noAttendees.attendees;
    expect(parseMdrSpec(noAttendees).attendees).toBe("");
  });

  it("allows €100.00 but not more", () => {
    expect(parseMdrSpec({ ...mdr, amount: "€100.00" }).amountCents).toBe(10000);
    expect(() => parseMdrSpec({ ...mdr, amount: "€100.01" })).toThrow(/amount/);
  });

  it.each([
    [{ vendor: "" }, /vendor/],
    [{ vendor: "A_B" }, /vendor/],
    [{ vendor: "A/B" }, /vendor/],
    [{ bankText: "" }, /bankText/],
    [{ date: "2026-03-17" }, /spec: date/],
    [{ purchaseDate: "31.02.2026" }, /purchaseDate/],
    [{ amount: "lots" }, /amount/],
    [{ amount: "€0.00" }, /amount/],
    [{ paidBy: "cheque" }, /paidBy/],
    [{ target: undefined }, /target/],
    [{ target: { tab: "Cash", row: 3 } }, /target\.tab/],
    [{ target: { tab: "(3) March 2026", row: 0 } }, /target\.row/],
    [{ items: "" }, /items/],
    [{ purpose: " " }, /purpose/],
    [{ attendees: 3 }, /attendees/],
    [{ signer: "" }, /signer/],
    [{ signedOn: "tomorrow" }, /signedOn/],
    [{ template: "form.docx" }, /template/],
    [{ signature: "sig.gif" }, /signature/],
    [{ signature: undefined }, /signature/],
  ])("rejects %j naming the field", (change, field) => {
    expect(() => parseMdrSpec({ ...mdr, ...change })).toThrow(field);
  });

  it("rejects something that is not an object, and another kind", () => {
    expect(() => parseMdrSpec([])).toThrow(/spec/);
    expect(() => parseMdrSpec({ ...mdr, kind: "cash-payment" })).toThrow(/kind/);
  });
});

describe("layoutText", () => {
  // Every character is 1 unit wide at size 1, so a line of n characters is n * size wide.
  const measure = (text: string, size: number) => text.length * size;

  it("keeps a short text on one line at the largest size", () => {
    expect(layoutText("Groceries and snacks", { measure, width: 300, lines: 3, sizes: [11, 10, 9] })).toEqual({ size: 11, lines: ["Groceries and snacks"] });
  });

  it("wraps at spaces and keeps each line within the width", () => {
    const out = layoutText("aaaa bbbb cccc dddd", { measure, width: 100, lines: 3, sizes: [10] });
    expect(out).toEqual({ size: 10, lines: ["aaaa bbbb", "cccc dddd"] });
  });

  it("starts a new line at each newline and drops blank ones", () => {
    expect(layoutText("Anna, Ben\n\nCara", { measure, width: 300, lines: 3, sizes: [10] })?.lines).toEqual(["Anna, Ben", "Cara"]);
  });

  it("shrinks a step when the text does not fit at the larger size", () => {
    // 4 words of 9 characters: at 10 two words take 190 > 150, so 4 lines; at 8 two words take 152 > 150, still 4; at 7, 133.
    const out = layoutText("aaaaaaaaa bbbbbbbbb ccccccccc ddddddddd", { measure, width: 150, lines: 3, sizes: [10, 8, 7] });
    expect(out).toEqual({ size: 7, lines: ["aaaaaaaaa bbbbbbbbb", "ccccccccc ddddddddd"] });
  });

  it("gives no lines for an empty text", () => {
    expect(layoutText("", { measure, width: 100, lines: 3, sizes: [10] })).toEqual({ size: 10, lines: [] });
  });

  it("returns null when the text does not fit even at the smallest size", () => {
    expect(layoutText("a ".repeat(100), { measure, width: 10, lines: 3, sizes: [10, 9] })).toBeNull();
    expect(layoutText("averyveryverylongword", { measure, width: 30, lines: 3, sizes: [2] })).toBeNull();
  });
});

describe.skipIf(!hasBlankForm)("buildMdrPdf on the blank form", () => {
  const template = () => Uint8Array.from(readFileSync(BLANK_FORM));

  it("is the form's one page at its size, titled, with the legal name as its author", async () => {
    const blank = await PDFDocument.load(template());
    const doc = await PDFDocument.load(await buildMdrPdf(parseMdrSpec(mdr), template(), PNG, MAKER));
    expect(doc.getPageCount()).toBe(1);
    expect(doc.getPage(0).getSize()).toEqual(blank.getPage(0).getSize());
    expect(doc.getTitle()).toBe("Missing Receipt Form - Kaufmuster - 17.03.2026");
    expect(doc.getAuthor()).toBe("Example Program GmbH");
  });

  it("prints German and Danish names and the euro sign, and three lines of attendees", async () => {
    const spec = parseMdrSpec({ ...mdr, vendor: "Fjørd Muster", bankText: "Crêpe Bäckerei Größe", attendees: "Anna\nBen\nCara" });
    const doc = await PDFDocument.load(await buildMdrPdf(spec, template(), PNG, MAKER));
    expect(doc.getPageCount()).toBe(1);
  });

  it("names the field and the character the form's font cannot print", async () => {
    const spec = parseMdrSpec({ ...mdr, bankText: "Łódź café" });
    await expect(buildMdrPdf(spec, template(), PNG, MAKER)).rejects.toThrow(/bankText.*"Ł"/);
  });

  it("names the field that does not fit on its lines", async () => {
    const spec = parseMdrSpec({ ...mdr, purpose: "far too long ".repeat(80) });
    await expect(buildMdrPdf(spec, template(), PNG, MAKER)).rejects.toThrow(/purpose/);
  });

  it("refuses a template that is not the one-page form", async () => {
    const other = await PDFDocument.create();
    other.addPage([595.28, 841.89]);
    await expect(buildMdrPdf(parseMdrSpec(mdr), await other.save(), PNG, MAKER)).rejects.toThrow(/template/);
  });

  it("refuses a signature that is not a PNG or JPEG", async () => {
    await expect(buildMdrPdf(parseMdrSpec(mdr), template(), Uint8Array.from([1, 2, 3]), MAKER)).rejects.toThrow(/signature/);
  });
});

/** A blank one-page US Letter PDF: passes the template check without the real form. */
async function letterPdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.addPage([612, 792]);
  return doc.save();
}

const driveFile = (id: string, name: string): DriveFile => ({ id, name, webViewLink: "", appProperties: {} });

function fakeRecordPorts(files: Record<string, Uint8Array>, inboxNames: string[] = []) {
  const uploads: { folderId: string; name: string; localPath: string }[] = [];
  const written = new Map<string, Uint8Array>();
  const ports: RecordPorts = {
    drive: {
      driveId: "drive",
      findFolder: async (parent, name) => `${parent}/${name}`,
      createFolder: async () => {
        throw new Error("record must not create folders");
      },
      listFileNames: async () => inboxNames,
      upload: async (o) => {
        uploads.push({ folderId: o.folderId, name: o.name, localPath: o.localPath! });
        return driveFile(`new-${uploads.length}`, o.name);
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

// Where runRecord looks for a spec's files and writes its PDF, joined as this platform joins paths (#78a).
const FORM = join("specs", "form.pdf");
const SIG = join("specs", "sig.png");
const MDR_PDF = join("dl/records", "Kaufmuster_€38.27_17.03.2026_MDR.pdf");

const recordOptions = (spec: AnySpec, over: { dryRun?: boolean; entries?: object[] } = {}) => ({
  spec,
  specDir: "specs",
  dryRun: over.dryRun ?? false,
  today: { year: 2026, month: 11, day: 6 },
  // Its program name must not get onto the form: only the legal name is handed on.
  program: { ...TEST_PROGRAM, ...MAKER, programName: "Example Program" },
  inboxPath: ["Demo scans", "Receipts inbox"],
  localDir: "dl/records",
  manifest: { entries: (over.entries ?? []) as never },
});

describe("runRecord: a Missing Receipt Form", () => {
  const files = async () => ({ [FORM]: await letterPdf(), [SIG]: PNG });

  it("uploads the form under the _MDR name and adds a new entry marked mdr, with its row", async () => {
    const f = fakeRecordPorts(await files());
    const result = await runRecord(f.ports, recordOptions(parseSpec(mdr)));
    expect(f.uploads.map((u) => u.name)).toEqual(["Kaufmuster_€38.27_17.03.2026_MDR.pdf"]);
    expect(f.written.has(MDR_PDF)).toBe(true);
    const entry = result.manifest.entries.at(-1)!;
    // The note names the maker the form itself names as its author, and the form has no line of small print about it.
    const author = (await PDFDocument.load(f.written.get(MDR_PDF)!)).getAuthor();
    expect(author).toBe(MAKER.legalName);
    expect((await pageTexts(f.written.get(MDR_PDF)!)).map((t) => t.text).join()).not.toContain("Example Program");
    expect(entry).toMatchObject({
      fileId: "new-1",
      driveName: "Kaufmuster_€38.27_17.03.2026_MDR.pdf",
      status: "new",
      mdr: true,
      target: { tab: "(3) March 2026", row: 58 },
      read: { vendor: "Kaufmuster", amount: "€38.27", date: "17.03.2026", kind: "receipt", paidBy: "card", note: `Missing Receipt Form made by ${author}` },
    });
    expect(validateManifest(JSON.parse(JSON.stringify(result.manifest))).entries[0]!.mdr).toBe(true);
  });

  it("is one page: no cover and no attachments", async () => {
    const f = fakeRecordPorts(await files());
    await runRecord(f.ports, recordOptions(parseSpec(mdr)));
    const doc = await PDFDocument.load(f.written.get(MDR_PDF)!);
    expect(doc.getPageCount()).toBe(1);
  });

  it("reads absolute template and signature paths as they are", async () => {
    const f = fakeRecordPorts({ "/forms/form.pdf": await letterPdf(), "/sigs/sig.png": PNG });
    const result = await runRecord(f.ports, recordOptions(parseSpec({ ...mdr, template: "/forms/form.pdf", signature: "/sigs/sig.png" })));
    expect(result.uploaded).toBe(true);
  });

  it("puts a (2) after _MDR when the name is taken in the inbox", async () => {
    const f = fakeRecordPorts(await files(), ["Kaufmuster_€38.27_17.03.2026_MDR.pdf"]);
    const result = await runRecord(f.ports, recordOptions(parseSpec(mdr)));
    expect(result.name).toBe("Kaufmuster_€38.27_17.03.2026_MDR (2).pdf");
  });

  it("names the template or signature that does not exist, and uploads nothing", async () => {
    const f = fakeRecordPorts({ [SIG]: PNG });
    await expect(runRecord(f.ports, recordOptions(parseSpec(mdr)))).rejects.toThrow(/template "form\.pdf" not found at specs[\\/]form\.pdf/);
    const g = fakeRecordPorts({ [FORM]: await letterPdf() });
    await expect(runRecord(g.ports, recordOptions(parseSpec(mdr)))).rejects.toThrow(/signature "sig\.png" not found/);
    expect([...f.uploads, ...g.uploads]).toEqual([]);
  });

  it("writes the form but uploads nothing in a dry run", async () => {
    const f = fakeRecordPorts(await files());
    const result = await runRecord(f.ports, recordOptions(parseSpec(mdr), { dryRun: true }));
    expect(f.uploads).toEqual([]);
    expect(result.manifest.entries).toEqual([]);
    expect(f.written.size).toBe(1);
  });
});
