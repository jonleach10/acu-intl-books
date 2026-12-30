// The gaps S1-3 and S1-5 found in the shared fakes, filled for sandbox:run (docs/sandbox.md, S1-6): a local
// disk in memory, a Drive fake that keeps each file's bytes and downloads them, a print port, and a Gmail
// fake that keeps the Inbox and unread state label-email reads and changes. Synthetic data only.

import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { MemoryDisk } from "../src/sandbox/fakes/disk";
import { FakeInboxDrive } from "../src/sandbox/fakes/drive";
import { generateDemoData } from "../src/sandbox/demo-data/generate";
import { loadGmail } from "../src/sandbox/demo-data/load";
import { FakeGmail } from "../src/sandbox/fakes/gmail";
import { FakeMerge } from "../src/sandbox/fakes/merge";
import { FakePrint } from "../src/sandbox/fakes/print";
import { printableHtml } from "../src/tools/receipts-inbox/email";
import { runLabelEmail } from "../src/tools/receipts-inbox/label-email";
import type { ManifestEntry } from "../src/tools/receipts-inbox/manifest";
import { extractText } from "unpdf";

const md5 = (bytes: Uint8Array): string => createHash("md5").update(bytes).digest("hex");
const bytesOf = (text: string): Uint8Array => new TextEncoder().encode(text);

describe("MemoryDisk", () => {
  it("gives back a copy of what was written, and refuses a path it doesn't hold as a missing file", async () => {
    const disk = new MemoryDisk();
    const written = bytesOf("page one");
    await disk.writeFile("/local/a.pdf", written);
    written[0] = 0;
    expect(new TextDecoder().decode(await disk.readFile("/local/a.pdf"))).toBe("page one");
    await expect(disk.readFile("/local/b.pdf")).rejects.toMatchObject({ code: "ENOENT" });
  });
});

describe("FakeInboxDrive with a disk", () => {
  it("uploads the local file's bytes, lists their md5, and downloads them again", async () => {
    const disk = new MemoryDisk();
    const drive = new FakeInboxDrive(disk);
    const inbox = drive.addPath(["Year", "Receipts inbox"]);
    await disk.writeFile("/local/scan.pdf", bytesOf("%PDF-scan"));

    const file = await drive.upload({
      folderId: inbox,
      name: "Scan 1.pdf",
      localPath: "/local/scan.pdf",
      mimeType: "application/pdf",
    });
    expect(file.md5Checksum).toBe(md5(bytesOf("%PDF-scan")));

    await drive.download(file.id, "/elsewhere/copy.pdf");
    expect(new TextDecoder().decode(await disk.readFile("/elsewhere/copy.pdf"))).toBe("%PDF-scan");
  });

  it("refuses an upload whose local file isn't there, as Drive's client would", async () => {
    const drive = new FakeInboxDrive(new MemoryDisk());
    const inbox = drive.addPath(["Year", "Receipts inbox"]);
    await expect(
      drive.upload({ folderId: inbox, name: "x.pdf", localPath: "/nowhere.pdf", mimeType: "application/pdf" }),
    ).rejects.toThrow(/nowhere\.pdf/);
    expect(drive.files).toEqual([]);
  });

  it("puts a file with its bytes in a folder, as a scanner does, and downloads it", async () => {
    const disk = new MemoryDisk();
    const drive = new FakeInboxDrive(disk);
    const inbox = drive.addPath(["Year", "Receipts inbox"]);
    const file = drive.putFile(inbox, "Scan 0001.pdf", bytesOf("%PDF-1"));
    expect(file).toMatchObject({
      name: "Scan 0001.pdf",
      md5Checksum: md5(bytesOf("%PDF-1")),
      mimeType: "application/pdf",
    });
    expect((await drive.listFiles(inbox)).map((f) => f.name)).toEqual(["Scan 0001.pdf"]);
    await drive.download(file.id, "/local/1.pdf");
    expect(await disk.readFile("/local/1.pdf")).toEqual(bytesOf("%PDF-1"));
  });

  it("refuses to download a file it holds no bytes for", async () => {
    const drive = new FakeInboxDrive(new MemoryDisk());
    const inbox = drive.addPath(["Year", "Receipts inbox"]);
    drive.addScan(inbox, "s1", "Scan.pdf", "abc");
    await expect(drive.download("s1", "/local/s1.pdf")).rejects.toThrow(/no bytes/);
    await expect(drive.download("missing", "/local/m.pdf")).rejects.toThrow(/No file missing/);
  });
});

describe("FakePrint", () => {
  it("prints an email's HTML to a PDF with its text, the same bytes every time, and records the call", async () => {
    const printer = new FakePrint();
    const html =
      "<!doctype html><p>From: Beispielbahn &lt;tickets@beispielbahn.example&gt;</p><h1>Ihre Fahrkarte</h1><p>Preis 38,90 EUR → bezahlt</p>";
    const a = await printer.print(html);
    const b = await printer.print(html);
    expect(a.subarray(0, 5).toString("latin1")).toBe("%PDF-");
    expect(Buffer.compare(a, b)).toBe(0);
    expect(printer.calls).toEqual([html, html]);
    const { text } = await extractText(new Uint8Array(a), { mergePages: true });
    expect(text).toContain("From: Beispielbahn <tickets@beispielbahn.example>");
    expect(text).toContain("Ihre Fahrkarte");
    expect(text).toContain("Preis 38,90 EUR");
  });

  const printed = async (html: string): Promise<string> => {
    const pdf = await new FakePrint().print(html);
    const { text } = await extractText(new Uint8Array(pdf), { mergePages: true });
    return text;
  };

  it("keeps the euro sign, which Helvetica's WinAnsi encoding has, and prints only what it can't encode as ?", async () => {
    const text = await printed("<p>Gesamtbetrag 38,90 € → bezahlt</p>");
    expect(text).toContain("Gesamtbetrag 38,90 € ? bezahlt");
  });

  it("decodes the named and numeric entities German HTML emails use", async () => {
    const text = await printed(
      "<p>Vielen Dank f&uuml;r Ihre Bestellung. Gesamt 12,50&nbsp;&euro;</p>" +
        "<p>&Auml;&Ouml;&Uuml; &auml;&ouml; Stra&szlig;e &quot;A&quot; &amp; &#39;B&#39; &lt;c&gt;</p>" +
        "<p>&#228;&#x20AC;&#X41; &unknown;</p>",
    );
    expect(text).toContain("Vielen Dank für Ihre Bestellung. Gesamt 12,50 €");
    expect(text).toContain(`ÄÖÜ äö Straße "A" & 'B' <c>`);
    expect(text).toContain("ä€A &unknown;");
  });

  it("keeps the header block's label apart from its value", async () => {
    const html = printableHtml({
      id: "demo-msg-9",
      from: "Beispielbahn <tickets@beispielbahn.example>",
      to: "finance@example.org",
      subject: "Ihre Fahrkarte",
      date: null,
      dateText: "Mon, 12 Oct 2026 08:00:00 +0200",
      html: "<p>Preis 38,90 EUR</p>",
      text: null,
      textPieces: [],
      pdfs: [],
      pictures: [],
      hasOtherAttachment: false,
    });
    const text = await printed(html);
    expect(text).toMatch(/From\s+Beispielbahn <tickets@beispielbahn\.example>/);
    expect(text).toMatch(/Subject\s+Ihre Fahrkarte/);
  });

  it("prints no style sheet, script or head as body text", async () => {
    const text = await printed(
      "<html><head><title>Mail</title><style>p { color: #333333; }</style></head>" +
        "<body><script>var x = 1;</script><p>Hallo</p><STYLE type='text/css'>.a { margin: 0 }</STYLE></body></html>",
    );
    expect(text).not.toContain("color");
    expect(text).not.toContain("margin");
    expect(text).not.toContain("var x");
    expect(text).not.toContain("Mail");
    expect(text).toContain("Hallo");
  });
});

describe("FakeGmail and label-email", () => {
  const entry = (messageId: string, extra: Partial<ManifestEntry>): ManifestEntry => ({
    fileId: `f-${messageId}`,
    driveName: `${messageId}.pdf`,
    md5: "m",
    localPath: `/local/${messageId}.pdf`,
    status: "new",
    read: null,
    source: { gmailMessageId: messageId, part: 1 },
    ...extra,
  });

  it("moves a filed email to Processed/Filed and out of the Inbox, and a personal-card one to its label, marked read", async () => {
    const gmail = new FakeGmail();
    gmail.labels.set("To process", ["m1", "m2", "m3"]);
    for (const id of ["m1", "m2", "m3"]) {
      gmail.inbox.add(id);
      gmail.unread.add(id);
    }
    const manifest = {
      entries: [
        entry("m1", { status: "filed", filed: { tab: "(10) October 2026", row: 4, name: "a.pdf" } }),
        entry("m2", { personalCard: "0007" }),
        entry("m3", {}),
      ],
    };
    const result = await runLabelEmail({ gmail, log: () => {} }, { dryRun: false, manifest });

    expect(result.problems).toEqual([]);
    expect(gmail.labels.get("To process")).toEqual(["m3"]);
    expect(gmail.labels.get("Processed/Filed")).toEqual(["m1"]);
    expect(gmail.labels.get("Processed/Personal card")).toEqual(["m2"]);
    expect([...gmail.inbox]).toEqual(["m3"]);
    expect([...gmail.unread].sort()).toEqual(["m1", "m3"]);
    expect(await gmail.getLabelIds("m1")).toEqual(["label:Processed/Filed", "UNREAD"]);
  });

  it("gets the demo emails unread in the Inbox, as they arrive", async () => {
    const data = await generateDemoData({ seed: 1 });
    const gmail = new FakeGmail();
    loadGmail(gmail, data.gmail);
    const ids = data.gmail.messages.map((m) => m.id);
    expect([...gmail.inbox]).toEqual(ids);
    expect([...gmail.unread]).toEqual(ids);
  });

  it("returns a copy, as Gmail does: a list already returned doesn't grow when a label is added, and a caller's change to it doesn't reach the fake", async () => {
    const gmail = new FakeGmail();
    gmail.labels.set("Processed/Filed", ["m1"]);
    gmail.queries.set("from:someone", ["q1"]);
    const listed = await gmail.listMessageIds({ labelId: "label:Processed/Filed" });
    const searched = await gmail.listMessageIds({ query: "from:someone" });
    listed.push("caller-added");
    searched.push("caller-added");
    await gmail.modifyLabels("m2", { add: ["label:Processed/Filed"], remove: [] });
    expect(listed).toEqual(["m1", "caller-added"]);
    expect(gmail.labels.get("Processed/Filed")).toEqual(["m1", "m2"]);
    expect(gmail.queries.get("from:someone")).toEqual(["q1"]);
  });

  it("refuses a search inside a label it doesn't model, rather than ignore it", async () => {
    const gmail = new FakeGmail();
    gmail.labels.set("To process", ["m1"]);
    await expect(gmail.listMessageIds({ labelId: "label:To process", query: "from:someone" })).rejects.toThrow(
      /from:someone/,
    );
  });
});

describe("FakeMerge with a disk", () => {
  it("writes a stand-in for the combined file to the disk, with its md5, so the upload after it finds it", async () => {
    const disk = new MemoryDisk();
    await disk.writeFile("/r/a.pdf", bytesOf("AA"));
    await disk.writeFile("/r/b.pdf", bytesOf("BB"));
    const merge = new FakeMerge(disk);
    const out = await merge.merge(["/r/a.pdf", "/r/b.pdf"], "/merged/x.pdf");
    expect(await disk.readFile("/merged/x.pdf")).toEqual(bytesOf("AABB"));
    expect(out).toEqual({ pages: 2, md5: md5(bytesOf("AABB")) });
    expect(merge.calls).toEqual([{ paths: ["/r/a.pdf", "/r/b.pdf"], outPath: "/merged/x.pdf" }]);
  });
});

describe("FakeInboxDrive without a disk", () => {
  it("keeps the old behaviour: an upload's md5 is the receiptMd5 it is tagged with", async () => {
    const drive = new FakeInboxDrive();
    const folder = drive.addPath(["Year", "June"]);
    const file = await drive.upload({
      folderId: folder,
      name: "a.pdf",
      localPath: "/x.pdf",
      mimeType: "application/pdf",
      appProperties: { receiptMd5: "m1" },
    });
    expect(file.md5Checksum).toBe("m1");
  });
});

describe("FakeDrive's generated IDs (#52b §3)", () => {
  it("generateIds gives unique IDs in order, across calls", async () => {
    const drive = new FakeInboxDrive();
    expect(await drive.generateIds(2)).toEqual(["gen1", "gen2"]);
    expect(await drive.generateIds(1)).toEqual(["gen3"]);
  });

  it("generateIds can be told to fail, before anything is made", async () => {
    const drive = new FakeInboxDrive();
    drive.failGenerateIds = new Error("Drive is down");
    await expect(drive.generateIds(1)).rejects.toThrow("Drive is down");
  });

  it("an upload keeps the ID it is given", async () => {
    const drive = new FakeInboxDrive();
    const folder = drive.addPath(["Year", "June"]);
    const [id] = await drive.generateIds(1);
    const file = await drive.upload({
      id: id!,
      folderId: folder,
      name: "a.pdf",
      localPath: "/x.pdf",
      mimeType: "application/pdf",
      appProperties: { receiptMd5: "m1" },
    });
    expect(file.id).toBe("gen1");
    expect((await drive.getFile("gen1")).name).toBe("a.pdf");
  });

  it("an upload without an ID keeps its own upload<n> ID", async () => {
    const drive = new FakeInboxDrive();
    const folder = drive.addPath(["Year"]);
    const file = await drive.upload({
      folderId: folder,
      name: "a.pdf",
      localPath: "/x.pdf",
      mimeType: "application/pdf",
    });
    expect(file.id).toBe("upload1");
  });

  it("a folder made keeps the ID it is given, and getFile names a folder too", async () => {
    const drive = new FakeInboxDrive();
    const year = drive.addPath(["Year"]);
    const id = await drive.createFolder(year, "June", "gen7");
    expect(id).toBe("gen7");
    expect(await drive.findFolder(year, "June")).toBe("gen7");
    expect(await drive.getFile("gen7")).toMatchObject({ id: "gen7", name: "June" });
  });

  it("getFile on an unknown ID throws, as Drive's 404 does", async () => {
    await expect(new FakeInboxDrive().getFile("nope")).rejects.toThrow("File not found: nope");
  });

  it("placeSpreadsheet records a Drive file for a spreadsheet the fake sheets already hold", async () => {
    const drive = new FakeInboxDrive();
    const folder = drive.addPath(["Year", "Tool"]);
    drive.spreadsheets.add("tool-sheet");
    drive.placeSpreadsheet(folder, "tool-sheet", "Demo tool");
    expect(await drive.findSpreadsheet(folder, "Demo tool")).toBe("tool-sheet");
    expect(await drive.parentOf("tool-sheet")).toBe(folder);
  });
});

describe("FakeDrive's public properties (#59 P0)", () => {
  const PDF = { localPath: "/x.pdf", mimeType: "application/pdf" };

  it("an upload with properties carries them, and propertyWrites records the write", async () => {
    const drive = new FakeInboxDrive();
    const folder = drive.addPath(["Year", "Inbox"]);
    const file = await drive.upload({ ...PDF, folderId: folder, name: "a.pdf", properties: { "scan.v": "1" } });
    expect((await drive.getFile(file.id)).properties).toEqual({ "scan.v": "1" });
    expect(drive.propertyWrites).toEqual([{ fileId: file.id, properties: { "scan.v": "1" } }]);
  });

  it("setProperties merges into what the file holds and returns the file", async () => {
    const drive = new FakeInboxDrive();
    const folder = drive.addPath(["Year", "Inbox"]);
    drive.addScan(folder, "scan-1", "Scan 0001.pdf", "m1");
    await drive.setProperties("scan-1", { "scan.v": "1", "scan.target": "test" });

    const file = await drive.setProperties("scan-1", { "scan.target": "none" });

    expect(file.properties).toEqual({ "scan.v": "1", "scan.target": "none" });
    expect(drive.propertyWrites.map((w) => w.properties)).toEqual([
      { "scan.v": "1", "scan.target": "test" },
      { "scan.target": "none" },
    ]);
  });

  it("setProperties refuses null, so no key is ever removed (Q6)", async () => {
    const drive = new FakeInboxDrive();
    const folder = drive.addPath(["Year", "Inbox"]);
    drive.addScan(folder, "scan-1", "Scan 0001.pdf", "m1");
    await drive.setProperties("scan-1", { "scan.v": "1" });

    const removal = { "scan.v": null } as unknown as Record<string, string>;
    await expect(drive.setProperties("scan-1", removal)).rejects.toThrow("removes the property scan.v");

    expect((await drive.getFile("scan-1")).properties).toEqual({ "scan.v": "1" });
    expect(drive.propertyWrites).toHaveLength(1);
  });

  it("refuses a key and value over 124 bytes in UTF-8, as Drive does, and writes nothing", async () => {
    const drive = new FakeInboxDrive();
    const folder = drive.addPath(["Year", "Inbox"]);
    drive.addScan(folder, "scan-1", "Scan 0001.pdf", "m1");
    const key = "scan.discarded"; // 14 bytes
    const fits = "a".repeat(110);
    const tooLong = "€".repeat(37); // 111 bytes

    await drive.setProperties("scan-1", { [key]: fits });
    await expect(drive.setProperties("scan-1", { [key]: tooLong })).rejects.toThrow("124 bytes");

    expect((await drive.getFile("scan-1")).properties).toEqual({ [key]: fits });
  });

  it("refuses a 31st public property on a file, as Drive does", async () => {
    const drive = new FakeInboxDrive();
    const folder = drive.addPath(["Year", "Inbox"]);
    drive.addScan(folder, "scan-1", "Scan 0001.pdf", "m1");
    const thirty = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`k${i}`, "v"]));
    await drive.setProperties("scan-1", thirty);

    await expect(drive.setProperties("scan-1", { k30: "v" })).rejects.toThrow("30 public properties");
    await drive.setProperties("scan-1", { k0: "w" });

    expect(Object.keys((await drive.getFile("scan-1")).properties ?? {})).toHaveLength(30);
  });

  it("setProperties on an unknown file throws, as Drive's 404 does", async () => {
    await expect(new FakeInboxDrive().setProperties("nope", { "scan.v": "1" })).rejects.toThrow("File not found: nope");
  });

  it("a move with properties merges them into the file's and keeps its other properties", async () => {
    const drive = new FakeInboxDrive();
    const inbox = drive.addPath(["Year", "Inbox"]);
    const dupes = drive.addPath(["Year", "Duplicates"]);
    drive.addScan(inbox, "scan-1", "Scan 0001.pdf", "m1");
    await drive.setProperties("scan-1", { "scan.v": "1" });

    await drive.moveFile("scan-1", { from: inbox, to: dupes, name: "Scan 0001.pdf", properties: { "scan.dup": "x" } });

    expect((await drive.getFile("scan-1")).properties).toEqual({ "scan.v": "1", "scan.dup": "x" });
    expect(drive.propertyWrites.at(-1)).toEqual({ fileId: "scan-1", properties: { "scan.dup": "x" } });
  });

  it("findAnywhereByAppProperty finds a file in any folder of the drive", async () => {
    const drive = new FakeInboxDrive();
    const inbox = drive.addPath(["Year", "Inbox"]);
    const june = drive.addPath(["Year", "June"]);
    drive.addFile(inbox, "a.pdf", { gmailMessageId: "m-1" });
    drive.addFile(june, "b.pdf", { gmailMessageId: "m-1" });
    drive.addFile(june, "c.pdf", { gmailMessageId: "m-2" });

    const found = await drive.findAnywhereByAppProperty("gmailMessageId", "m-1");

    expect(found.map((f) => f.name).sort()).toEqual(["a.pdf", "b.pdf"]);
  });
});
