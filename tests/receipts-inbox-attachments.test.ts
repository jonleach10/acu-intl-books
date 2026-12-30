// The files a person attaches to a labelled record: what goes in, what is refused by name, and what only warns. Every
// file here is made up in tests/helpers/attachment-files.ts.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PDFDocument } from "pdf-lib";
import { checkAttachments, MAX_ATTACHMENT_BYTES, MAX_ATTACHMENTS } from "../src/tools/receipts-inbox/attachments";
import { buildRecordPdf, type RecordAttachment } from "../src/tools/receipts-inbox/record";
import { animatedPng, cut, emptyPdf, jpeg, lockedPdf, pdfSaying, PNG, pngSaying } from "./helpers/attachment-files";
import { TEST_PROGRAM } from "./helpers/program";

// pdf-lib writes a console warning for each damaged part of a PDF it tries to read past.
beforeEach(() => void vi.spyOn(console, "warn").mockImplementation(() => {}));
afterEach(() => void vi.restoreAllMocks());

const file = (name: string, bytes: Uint8Array) => ({ name, bytes });
const refusal = async (name: string, bytes: Uint8Array): Promise<string | undefined> =>
  (await checkAttachments([file(name, bytes)])).refused[0]?.sentence;

const DAMAGED = "It may be damaged or incomplete. Attach it again, or attach a screenshot of it.";

/** The bytes of a file of this size that is a PNG by its first bytes, and nothing after them. */
function pngOfSize(size: number): Uint8Array {
  const bytes = new Uint8Array(size);
  bytes.set(PNG.subarray(0, 8));
  return bytes;
}

describe("checkAttachments: what goes in", () => {
  it("takes a PNG, a JPEG and a PDF, in the order given, each with its type", async () => {
    const files = [file("order.pdf", await pdfSaying(["Order 12"])), file("order.png", PNG), file("order.jpg", jpeg())];
    const check = await checkAttachments(files);

    expect(check.attachments.map((a) => [a.name, a.type])).toEqual([
      ["order.pdf", "pdf"],
      ["order.png", "png"],
      ["order.jpg", "jpeg"],
    ]);
    expect(check.attachments[0]!.bytes).toEqual(files[0]!.bytes);
    expect([check.refused, check.warnings]).toEqual([[], []]);
  });

  it("tells the type by the first bytes, whatever the name says", async () => {
    const check = await checkAttachments([
      file("order.pdf", PNG),
      file("order.png", jpeg()),
      file("order", await pdfSaying(["Order 12"])),
    ]);
    expect(check.attachments.map((a) => a.type)).toEqual(["png", "jpeg", "pdf"]);
  });

  it("takes a JPEG as a phone makes it: a thumbnail inside, and more bytes after its end", async () => {
    const photo = jpeg({ thumbnail: true });
    const withVideo = Uint8Array.from([...photo, 0, 0, 0xff, 0xda, 1, 2, 3]);
    expect((await checkAttachments([file("a.jpg", photo), file("b.jpg", withVideo)])).refused).toEqual([]);
  });

  it("gives an empty check for no files", async () => {
    expect(await checkAttachments([])).toEqual({ attachments: [], refused: [], warnings: [] });
  });

  it("leaves the caller's bytes as they were", async () => {
    const bytes = await pdfSaying(["Order 12"]);
    const before = bytes.slice();
    await checkAttachments([file("order.pdf", bytes)]);
    expect(bytes).toEqual(before);
  });
});

describe("checkAttachments: sizes, before any file is opened", () => {
  it("allows 10 files of 10 MB", () => {
    expect([MAX_ATTACHMENTS, MAX_ATTACHMENT_BYTES]).toEqual([10, 10 * 1024 * 1024]);
  });

  it("takes 10 files and refuses 11, naming the first one too many", async () => {
    const files = Array.from({ length: 11 }, (_, i) => file(`shot-${i + 1}.png`, PNG));

    expect((await checkAttachments(files.slice(0, 10))).attachments).toHaveLength(10);
    expect(await checkAttachments(files)).toEqual({
      attachments: [],
      refused: [
        {
          index: 10,
          sentence:
            "A record takes at most 10 files, and this one has 11. shot-11.png is the first one too many. Remove 1 file, or combine some into one PDF.",
        },
      ],
      warnings: [],
    });
    const more = await checkAttachments([...files, ...files.slice(0, 2)]);
    expect(more.refused[0]!.sentence).toMatch(/ Remove 3 files, or combine some into one PDF\.$/);
  });

  it("opens nothing when there are too many files", async () => {
    const load = vi.spyOn(PDFDocument, "load");
    await checkAttachments(Array.from({ length: 11 }, () => file("a.pdf", new Uint8Array(3))));
    expect(load).not.toHaveBeenCalled();
  });

  it("refuses a file over 10 MB by its size alone, and opens one of exactly 10 MB", async () => {
    expect(await refusal("big.png", pngOfSize(MAX_ATTACHMENT_BYTES + 1))).toBe(
      "big.png is larger than 10 MB. Attach a smaller file, such as a screenshot.",
    );
    // Its contents are what is wrong with this one, so it was opened.
    expect(await refusal("big.png", pngOfSize(MAX_ATTACHMENT_BYTES))).toBe(`big.png can't be opened. ${DAMAGED}`);
  });

  it("refuses a PNG of too many pixels before decoding it", async () => {
    const embed = vi.spyOn(PDFDocument.prototype, "embedPng");
    expect(await refusal("poster.png", pngSaying(60_000, 60_000))).toBe(
      "poster.png is too large a picture to open. Attach a smaller screenshot, or a JPEG of it.",
    );
    expect(embed).not.toHaveBeenCalled();
  });

  // Each frame is decoded at the picture's full size: a 20 KB file of 1 megapixel and 300 frames took 1.2 GB.
  it("refuses an animated PNG before decoding it, and says what it is", async () => {
    const embed = vi.spyOn(PDFDocument.prototype, "embedPng");
    expect(await refusal("recording.png", animatedPng(1000, 300))).toBe(
      "recording.png is an animated picture, which a record can't show. Attach a screenshot of it instead.",
    );
    expect(embed).not.toHaveBeenCalled();
  });

  it("opens nothing of an animated PNG cut short at any byte, and refuses it", async () => {
    const embed = vi.spyOn(PDFDocument.prototype, "embedPng");
    const bytes = animatedPng(4, 3);
    const passed: number[] = [];
    for (let end = 8; end < bytes.length; end++) {
      if ((await refusal("a.png", bytes.slice(0, end))) !== `a.png can't be opened. ${DAMAGED}`) passed.push(end);
    }
    expect(passed).toEqual([]);
    expect(embed).not.toHaveBeenCalled();
  });
});

describe("checkAttachments: a file that can't go in is refused by name", () => {
  it.each([
    ["a text file named as a screenshot", "order.png", new TextEncoder().encode("not a picture")],
    ["a phone's HEIC photo", "IMG_1.heic", Uint8Array.from([0, 0, 0, 24, ...Buffer.from("ftypheic")])],
    ["the first bytes of a type, cut before they end", "order.pdf", new TextEncoder().encode("%PD")],
  ])("%s", async (_, name, bytes) => {
    expect(await refusal(name, bytes)).toBe(`${name} isn't a PNG, JPEG or PDF. Attach a screenshot of it instead.`);
  });

  it("an empty file", async () => {
    expect(await refusal("order.png", new Uint8Array())).toBe("order.png is empty. Attach it again.");
  });

  it("a PDF with a password", async () => {
    expect(await refusal("order.pdf", await lockedPdf())).toBe(
      "order.pdf is protected, such as with a password. Open it, take a screenshot and attach that.",
    );
  });

  it("damaged files, and files cut short", async () => {
    const pdf = await pdfSaying(["Order 12"], ["Page 2"]);
    const spoiled: [string, Uint8Array][] = [
      ["header only.pdf", new TextEncoder().encode("%PDF-1.7\n%%EOF")],
      ["noise.pdf", new TextEncoder().encode(`%PDF-1.7\n${"1 0 obj << /Type ".repeat(50)}\n%%EOF`)],
      ["no pages.pdf", await emptyPdf()],
      ["cut.pdf", cut(pdf, 0.6)],
      ["cut.png", cut(PNG, 0.7)],
      ["header only.png", PNG.slice(0, 8)],
      ["cut.jpg", jpeg({ end: false })],
      ["cut with a thumbnail.jpg", jpeg({ thumbnail: true, end: false })],
      ["header only.jpg", Uint8Array.from([0xff, 0xd8, 0xff])],
      ["flat.jpg", jpeg({ height: 0 })],
    ];
    const check = await checkAttachments(spoiled.map(([name, bytes]) => file(name, bytes)));

    expect(check.refused.map((r) => r.sentence)).toEqual(
      spoiled.map(([name]) => `${name} can't be opened. ${DAMAGED}`),
    );
    expect(check.attachments).toEqual([]);
  });

  // The library recovers what it can of a PDF, so a cut one whose first pages survive would go in without the rest.
  it("a PDF that opens but has lost its end", async () => {
    const pdf = await PDFDocument.create();
    for (let i = 0; i < 3; i++) pdf.addPage([300, 400]);
    const text = Buffer.from(await pdf.save({ useObjectStreams: false })).toString("latin1");
    const withoutEnd = Buffer.from(text.slice(0, text.lastIndexOf("xref\n")), "latin1");

    expect((await PDFDocument.load(withoutEnd)).getPageCount()).toBe(3);
    expect(await refusal("order.pdf", withoutEnd)).toBe(`order.pdf can't be opened. ${DAMAGED}`);
  });

  it("each bad file by its own place in the list, with the good ones kept", async () => {
    const check = await checkAttachments([file("a.png", PNG), file("a.png", new Uint8Array()), file("c.jpg", jpeg())]);
    expect(check.attachments.map((a) => a.name)).toEqual(["a.png", "c.jpg"]);
    expect(check.refused.map((r) => r.index)).toEqual([1]);
  });

  it("without a bank identifier in the words when the file's name holds one", async () => {
    const sentence = await refusal("Statement DE00123412341234123412.pdf", new Uint8Array());
    expect(sentence).toBe("Statement ….pdf is empty. Attach it again.");
  });
});

describe("checkAttachments: bank details in a PDF's text", () => {
  it.each([
    ["an IBAN", "DE00 1234 1234 1234 1234 12"],
    ["a word that labels bank details", "Bankverbindung"],
    ["a word only an invoice has", "Rechnungsnummer 12"],
  ])("warns for %s, and still takes the file", async (_, line) => {
    const pdf = await pdfSaying(["Order 12"], [line]);
    const check = await checkAttachments([file("shot.png", PNG), file("order.pdf", pdf)]);

    expect(check.attachments).toHaveLength(2);
    expect(check.refused).toEqual([]);
    expect(check.warnings).toEqual([
      {
        index: 1,
        sentence:
          "order.pdf may show bank details, such as an IBAN. Check it, and attach a screenshot without them if it does.",
      },
    ]);
  });

  it("doesn't warn for a PDF with other text, or with none", async () => {
    const check = await checkAttachments([
      file("order.pdf", await pdfSaying(["Order 12", "Thank you"])),
      file("scan.pdf", await pdfSaying([])),
    ]);
    expect(check.warnings).toEqual([]);
  });
});

describe("checkAttachments and buildRecordPdf", () => {
  // A whole file cut or changed at many places: what the check passes, the builder must be able to add.
  it.each([
    ["PNG", () => PNG],
    ["JPEG", () => jpeg({ thumbnail: true })],
    ["PDF", () => pdfSaying(["Order 12"], ["Page 2"])],
    ["locked PDF", lockedPdf],
  ])("never throws on a spoiled %s, and the builder can add whatever it passes", async (type, make) => {
    const bytes = await make();
    const spoiled = Array.from({ length: 40 }, (_, i) => {
      const at = Math.floor((bytes.length * i) / 40);
      const changed = bytes.slice();
      changed.fill(0x39, at, at + 4);
      return [bytes.slice(0, at), changed];
    }).flat();
    const passed: RecordAttachment[] = [];
    for (const bytes of spoiled) passed.push(...(await checkAttachments([file("a", bytes)])).attachments);

    // Half of them are cut short, and never pass. A PNG's checksums and a lock catch the rest; a JPEG and a PDF have none.
    expect(passed.length).toBeLessThanOrEqual(["PNG", "locked PDF"].includes(type) ? 0 : 40);
    const spec = {
      kind: "order-record",
      vendor: "Example Shop",
      date: { year: 2026, month: 12, day: 3 },
      amountCents: 100,
      paidBy: "card",
      lines: [],
    } as const;
    const program = { ...TEST_PROGRAM, legalName: "Example Program GmbH" };
    for (const a of passed) {
      const made = await buildRecordPdf({ ...spec, lines: [] }, [a], { year: 2026, month: 12, day: 22 }, program);
      expect((await PDFDocument.load(made)).getPageCount()).toBeGreaterThan(1);
    }
  });
});
