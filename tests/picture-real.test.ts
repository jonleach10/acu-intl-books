// What the Mac's own sips and the real printer make of a photo: upright, on one page, at a size the reader can take. On a
// Mac only, so CI's Linux skips it, and the pages only where Playwright's Chromium is installed. The pictures are made
// here, by sips itself, and a photo is taken sideways as a camera does it: its pixels lie on their side, with a tag that
// says so. receipts-inbox-email-photos.test.ts has the rest, on fakes.

import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { chromium } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { macText } from "../src/shared/reading/mac-text-program";
import { macPictures } from "../src/shared/reading/picture-program";
import { PHOTO_LONG_SIDE, photoHtml } from "../src/tools/receipts-inbox/email-pictures";
import { printHtml } from "../src/tools/receipts-inbox/print";

const isMac = process.platform === "darwin";
const canPrint = isMac && existsSync(chromium.executablePath());

/** A scene of three colours on white: red at the top left, blue at the top right, green at the bottom right. */
const SCENE = `P3 6 4 255
255 0 0  255 0 0  255 255 255  255 255 255  0 0 255  0 0 255
255 0 0  255 0 0  255 255 255  255 255 255  0 0 255  0 0 255
255 255 255  255 255 255  255 255 255  255 255 255  0 255 0  0 255 0
255 255 255  255 255 255  255 255 255  255 255 255  0 255 0  0 255 0
`;
const UPRIGHT = { red: "top left", blue: "top right", green: "bottom right" };

/** How a camera that was turned stores the scene: the tag's value, and the turn of the pixels, clockwise. */
const TURNS = [
  [6, 270],
  [3, 180],
  [8, 90],
] as const;

/** A JPEG with the camera's tag of how it was held, in front of any that is there. */
function tagged(jpeg: Buffer, orientation: number): Buffer {
  const tiff = `4d4d002a0000000800010112000300000001000${orientation}000000000000`;
  return Buffer.concat([jpeg.subarray(0, 2), Buffer.from(`ffe10022457869660000${tiff}`, "hex"), jpeg.subarray(2)]);
}

describe.runIf(isMac)("a photo, by the Mac's own sips", { timeout: 120_000 }, () => {
  let dir: string;
  let temp: string;
  let png: string;
  const at = (name: string): string => join(dir, name);
  const sips = (...args: string[]): void => void execFileSync("/usr/bin/sips", args, { stdio: "ignore" });
  /** The picture at this path as another file, made by sips. */
  const made = (from: string, name: string, ...args: string[]): string => {
    sips(...args, from, "--out", at(name));
    return at(name);
  };
  const pictures = () => macPictures({ tempDir: temp });

  /** The photo at this path as a camera stores it that was turned. */
  function sideways(from: string, kind: "jpeg" | "heic", [orientation, turn]: readonly [number, number]): Buffer {
    const lying = made(from, "lying.jpg", "-r", String(turn), "-s", "format", "jpeg");
    const jpeg = tagged(readFileSync(lying), orientation);
    if (kind === "jpeg") return jpeg;
    writeFileSync(at("tagged.jpg"), jpeg);
    return readFileSync(made(at("tagged.jpg"), "tagged.heic", "-s", "format", "heic"));
  }

  beforeAll(() => {
    dir = realpathSync(mkdtempSync(join(tmpdir(), "picture-real-")));
    temp = at("temp");
    mkdirSync(temp);
    writeFileSync(at("scene.ppm"), SCENE);
    png = made(at("scene.ppm"), "scene.png", "-z", "800", "1200", "-s", "format", "png");
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it("is measured as JPEG, PNG and HEIC, whatever it is called", async () => {
    const kinds = ["jpeg", "heic"].map((kind) => made(png, `scene.${kind}`, "-s", "format", kind));
    for (const path of [png, ...kinds])
      expect(await pictures().size(readFileSync(path))).toEqual({ width: 1200, height: 800 });
  });

  it("is a JPEG of at most the size asked for, and never larger than it was", async () => {
    const sized = async (from: Uint8Array) => pictures().size((await pictures().jpeg(from, PHOTO_LONG_SIDE))!);
    expect(await sized(readFileSync(png))).toEqual({ width: 1200, height: 800 });

    const large = readFileSync(made(png, "large.heic", "-z", "6000", "8000", "-s", "format", "heic"));
    expect(await pictures().size(large)).toEqual({ width: 8000, height: 6000 });
    expect(await sized(large)).toEqual({ width: 3000, height: 2250 });
    const jpeg = Buffer.from((await pictures().jpeg(large, PHOTO_LONG_SIDE))!);
    expect(jpeg.subarray(0, 2).toString("hex")).toBe("ffd8");
  });

  it("is nothing when it can't be opened, when there is nothing in it, or on another computer", async () => {
    const whole = readFileSync(png);
    for (const broken of [Buffer.from("words"), Buffer.alloc(0), whole.subarray(0, 20)]) {
      expect(await pictures().size(broken)).toBeNull();
      expect(await pictures().jpeg(broken, PHOTO_LONG_SIDE)).toBeNull();
    }
    const elsewhere = macPictures({ platform: "linux", tempDir: temp });
    expect([await elsewhere.size(whole), await elsewhere.jpeg(whole, PHOTO_LONG_SIDE)]).toEqual([null, null]);
  });

  it("leaves no picture on the Mac", async () => {
    await pictures().jpeg(readFileSync(png), PHOTO_LONG_SIDE);
    await pictures().size(Buffer.from("words"));
    expect(readdirSync(temp)).toEqual([]);
  });

  describe.runIf(canPrint)("on the page the printer makes", () => {
    async function pageOf(photo: Uint8Array): Promise<{ pdf: Buffer; jpeg: Uint8Array }> {
      const jpeg = (await pictures().jpeg(photo, PHOTO_LONG_SIDE))!;
      return { pdf: await printHtml(photoHtml(jpeg)), jpeg };
    }

    /** Where each colour lies on the first page, from the middle of the three. */
    function colours(pdf: Buffer): Record<string, string> {
      writeFileSync(at("page.pdf"), pdf);
      const bmp = readFileSync(made(at("page.pdf"), "page.bmp", "-s", "format", "bmp"));
      const [start, width, height, bits] = [
        bmp.readUInt32LE(10),
        bmp.readInt32LE(18),
        bmp.readInt32LE(22),
        bmp.readUInt16LE(28),
      ];
      const row = Math.ceil((width * bits) / 32) * 4;
      const sums = { red: [0, 0, 0], blue: [0, 0, 0], green: [0, 0, 0] };
      for (let y = 0; y < Math.abs(height); y++)
        for (let x = 0; x < width; x++) {
          const pixel = start + y * row + (x * bits) / 8;
          const [b, g, r] = [bmp[pixel]! > 128, bmp[pixel + 1]! > 128, bmp[pixel + 2]! > 128];
          const sum = r && !g && !b ? sums.red : b && !g && !r ? sums.blue : g && !r && !b ? sums.green : null;
          if (sum === null) continue;
          sum[0]!++;
          sum[1]! += x;
          // A BMP is stored from the bottom up, unless its height is negative.
          sum[2]! += height > 0 ? height - 1 - y : y;
        }
      const middles = Object.entries(sums).map(([name, [n, x, y]]) => {
        expect(n).toBeGreaterThan(100);
        return { name, x: x! / n!, y: y! / n! };
      });
      const half = (of: "x" | "y"): number =>
        (Math.min(...middles.map((m) => m[of])) + Math.max(...middles.map((m) => m[of]))) / 2;
      const [midX, midY] = [half("x"), half("y")];
      return Object.fromEntries(
        middles.map(({ name, x, y }) => [name, `${y < midY ? "top" : "bottom"} ${x < midX ? "left" : "right"}`]),
      );
    }

    it("stands as it was taken when the camera was held straight", async () => {
      expect(colours((await pageOf(readFileSync(png))).pdf)).toEqual(UPRIGHT);
    });

    it.each(["jpeg", "heic"] as const)(
      "stands upright when it was taken sideways or on its head, as %s",
      async (kind) => {
        for (const turn of TURNS) {
          const photo = sideways(png, kind, turn);
          // Its pixels do lie on their side, or this would prove nothing.
          const lies = turn[1] === 180 ? { width: 1200, height: 800 } : { width: 800, height: 1200 };
          expect(await pictures().size(photo)).toEqual(lies);
          expect(colours((await pageOf(photo)).pdf)).toEqual(UPRIGHT);
        }
        // And it is the tag that sets it upright.
        const lying = readFileSync(made(png, "untagged.jpg", "-r", "270", "-s", "format", "jpeg"));
        expect(colours((await pageOf(lying)).pdf)).not.toEqual(UPRIGHT);
      },
    );

    it("is alone on one page, whatever its shape, in a file about as large as the picture", async () => {
      for (const [height, width] of [
        [3000, 700],
        [700, 3000],
        [500, 500],
        [2828, 2000],
      ]) {
        const shape = made(png, "shape.png", "-z", String(height), String(width), "-s", "format", "png");
        const { pdf, jpeg } = await pageOf(readFileSync(shape));
        expect((await PDFDocument.load(pdf)).getPageCount()).toBe(1);
        expect(pdf.length).toBeLessThan(jpeg.length + 50_000);
      }
    });

    it("can be read off the page, when 48 megapixels were taken sideways as HEIC", async () => {
      const drawn = await PDFDocument.create();
      const font = await drawn.embedFont(StandardFonts.Helvetica);
      const paper = drawn.addPage([6000, 8000]);
      ["Example Bakery", "11.11.2026 09:42", "SUMME 14,70 EUR"].forEach((words, i) =>
        paper.drawText(words, { x: 400, y: 7000 - i * 700, size: 400, font }),
      );
      writeFileSync(at("receipt.pdf"), await drawn.save());
      const receipt = made(at("receipt.pdf"), "receipt.png", "-s", "format", "png");
      const photo = sideways(receipt, "heic", TURNS[0]);
      expect(await pictures().size(photo)).toEqual({ width: 8000, height: 6000 });
      const { pdf } = await pageOf(photo);
      expect(pdf.length).toBeLessThan(10_000_000);
      writeFileSync(at("receipt-page.pdf"), pdf);
      const read = await macText({ codeRoot: join(import.meta.dirname, "..") }).read(at("receipt-page.pdf"));
      expect(read).toEqual({ ok: true, pages: ["Example Bakery\n11.11.2026 09:42\nSUMME 14,70 EUR"] });
    });
  });
});
