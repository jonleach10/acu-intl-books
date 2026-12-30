// Reads made-up receipts with the text reader macOS has built in, through the real port and script: on a Mac only, so
// CI's Linux skips it. tests/mac-text.test.ts tests the rest everywhere. The scans are pictures made here: a receipt
// drawn with pdf-lib, turned into a PNG by the Mac's own sips, and laid into PDFs straight, tilted and turned.

import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { degrees, PDFDocument, PDFHexString, StandardFonts } from "pdf-lib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { MacTextResult } from "../src/shared/reading/mac-text";
import { macText } from "../src/shared/reading/mac-text-program";

/** Each line of the receipt: what it says, and its amount at the right edge. */
const RECEIPT: [string, string?][] = [
  ["Bäckerei Süßes Beispiel GmbH"],
  ["Musterstraße 12, 12345 Musterstadt"],
  ["11.11.2026 09:42"],
  ["2x Käsebrötchen", "7,00 €"],
  ["1x Süßer Öko-Tee", "3,50 €"],
  ["1x Large coffee", "4,20 €"],
  ["SUMME", "14,70 €"],
  ["Kartenzahlung Karte **** 0007"],
  ["Thank you for your visit"],
];
const TEXT = RECEIPT.map((line) => line.join(" ")).join("\n");
/** The receipt's size in points, as a till prints it. */
const [WIDTH, HEIGHT] = [227, 220];

async function drawn(scale: number): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const page = pdf.addPage([WIDTH * scale, HEIGHT * scale]);
  const size = 9 * scale;
  RECEIPT.forEach(([words, amount], i) => {
    const y = (HEIGHT - 30 - i * 18) * scale;
    page.drawText(words, { x: 16 * scale, y, size, font });
    if (amount)
      page.drawText(amount, { x: (WIDTH - 16) * scale - font.widthOfTextAtSize(amount, size), y, size, font });
  });
  return pdf.save();
}

/** A PDF with a page for each number: the picture turned by that many degrees, or nothing for null. */
async function scan(png: Uint8Array, turns: (number | null)[]): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  const image = await pdf.embedPng(png);
  for (const turn of turns) {
    const page = pdf.addPage([300, 300]);
    if (turn === null) continue;
    const angle = (turn * Math.PI) / 180;
    const x = 150 - (WIDTH / 2) * Math.cos(angle) + (HEIGHT / 2) * Math.sin(angle);
    const y = 150 - (WIDTH / 2) * Math.sin(angle) - (HEIGHT / 2) * Math.cos(angle);
    page.drawImage(image, { x, y, width: WIDTH, height: HEIGHT, rotate: degrees(turn) });
  }
  return pdf.save();
}

/** A PDF that asks for a password: it says it is encrypted, with a check no empty password meets. */
async function locked(): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  pdf.addPage();
  const check = PDFHexString.of("5a".repeat(32));
  const encrypt = pdf.context.obj({ Filter: "Standard", V: 1, R: 2, P: -4, O: check, U: check });
  pdf.context.trailerInfo.Encrypt = pdf.context.register(encrypt);
  pdf.context.trailerInfo.ID = pdf.context.obj([PDFHexString.of("00".repeat(16)), PDFHexString.of("00".repeat(16))]);
  return pdf.save({ useObjectStreams: false });
}

// The first read after a macOS update can take two minutes (mac-text-program.ts).
describe.runIf(process.platform === "darwin")("the Mac's own text reader", { timeout: 150_000 }, () => {
  let dir: string;
  let made: string[];
  const port = macText({ codeRoot: join(import.meta.dirname, "..") });
  const read = (name: string): Promise<MacTextResult> => port.read(join(dir, name));

  beforeAll(async () => {
    dir = realpathSync(mkdtempSync(join(tmpdir(), "mac-text-real-")));
    const write = (name: string, bytes: Uint8Array | string): void => writeFileSync(join(dir, name), bytes);
    write("large.pdf", await drawn(4));
    // sips leaves the paper transparent, which a reader that takes the picture as it is sees as black on black.
    const png = join(dir, "Süßes € & mehr.png");
    execFileSync("/usr/bin/sips", ["-s", "format", "png", join(dir, "large.pdf"), "--out", png], { stdio: "ignore" });
    const picture = readFileSync(png);
    write("tilted.pdf", await scan(picture, [4]));
    write("turned.pdf", await scan(picture, [0, 180, 90, -90, null]));
    write("empty.pdf", await scan(picture, [null]));
    write("locked.pdf", await locked());
    write("broken.pdf", "%PDF-1.7\nnothing more");
    write("broken.png", picture.subarray(0, 30));
    write("text.txt", "Tee 3,50 €");
    made = readdirSync(dir).sort();
  }, 30_000);
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it("reads a picture, with its umlauts, ß and €, under a name that has them too", async () => {
    expect(await read("Süßes € & mehr.png")).toEqual({ ok: true, pages: [TEXT] });
  });

  it("reads a tilted scan line by line", async () => {
    expect(await read("tilted.pdf")).toEqual({ ok: true, pages: [TEXT] });
  });

  it("reads pages that lie upright, on their head and on either side, and keeps an empty one's place", async () => {
    expect(await read("turned.pdf")).toEqual({ ok: true, pages: [TEXT, TEXT, TEXT, TEXT, ""] });
  });

  // Clean pages read right either way up, so only the places show that a turned page was read again.
  it("gives each line's place on the page as it reads upright", () => {
    const script = join(import.meta.dirname, "..", "launcher", "read-text.js");
    const printed = execFileSync("/usr/bin/osascript", ["-l", "JavaScript", script, join(dir, "turned.pdf")]);
    const { pages } = JSON.parse(String(printed)) as { pages: { lines: { corners: [number, number][] }[] }[] };
    for (const [topLeft, topRight, bottomLeft] of pages.flatMap((page) => page.lines.map((line) => line.corners))) {
      expect(topRight![0] - topLeft![0]).toBeGreaterThan(Math.abs(topRight![1] - topLeft![1]));
      expect(topLeft![1]).toBeGreaterThan(bottomLeft![1]);
    }
  });

  it("draws a page as a picture that reads upright, however it lies in the file", async () => {
    /** The page's pixels, as sips writes them out. */
    const pixels = async (page: number): Promise<Buffer> => {
      const [png, bmp] = [join(dir, "drawn.png"), join(dir, "drawn.bmp")];
      writeFileSync(png, (await port.draw(join(dir, "turned.pdf"), page))!);
      execFileSync("/usr/bin/sips", ["-s", "format", "bmp", png, "--out", bmp], { stdio: "ignore" });
      const read = readFileSync(bmp);
      for (const path of [png, bmp]) rmSync(path);
      return read;
    };
    /** How much of two pictures is black in one and white in the other. */
    const apart = (a: Buffer, b: Buffer): number =>
      a.reduce((sum, byte, i) => sum + (Math.abs(byte - (b[i] ?? 0)) > 128 ? 1 : 0), 0) / a.length;
    const upright = await pixels(1);
    const empty = await pixels(5);
    const text = apart(upright, empty);
    expect(text).toBeGreaterThan(0.01);
    // The same words in the same places: a page left on its head or its side would be further off than an empty one.
    for (const page of [2, 3, 4]) expect(apart(upright, await pixels(page))).toBeLessThan(text / 4);
  });

  it("draws a long till receipt wide enough to read, and no page with more pixels than an A4 one", async () => {
    const pdf = await PDFDocument.create();
    pdf.addPage([595, 842]);
    // 80 mm wide, and 60 cm and 2 m long.
    for (const length of [1700, 5670]) pdf.addPage([WIDTH, length]);
    const long = join(dir, "long.pdf");
    writeFileSync(long, await pdf.save());
    const sizes: [number, number][] = [];
    for (const page of [1, 2, 3]) {
      const png = Buffer.from((await port.draw(long, page))!);
      sizes.push([png.readUInt32BE(16), png.readUInt32BE(20)]);
    }
    rmSync(long);
    for (const [width, height] of sizes) {
      expect(width).toBeGreaterThan(390);
      expect(width * height).toBeLessThan(4_100_000);
    }
  });

  it.each([
    ["turned.pdf", 6],
    ["locked.pdf", 1],
    ["broken.pdf", 1],
    ["not-there.pdf", 1],
  ])("draws nothing for %s, page %i", async (name, page) => {
    expect(await port.draw(join(dir, name), page)).toBeNull();
  });

  it.each([
    ["empty.pdf", "no-text"],
    ["locked.pdf", "locked"],
    ["broken.pdf", "broken"],
    ["broken.png", "broken"],
    ["text.txt", "broken"],
    ["not-there.pdf", "broken"],
  ])("says why %s is unread: %s", async (name, why) => {
    expect(await read(name)).toEqual({ ok: false, why });
  });

  it("leaves nothing beside the receipts", () => {
    expect(readdirSync(dir).sort()).toEqual(made);
  });
});
