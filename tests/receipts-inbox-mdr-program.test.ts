// The Missing Receipt Form made for a program: the line of small print, the PDF's author, and money as the program
// writes it. And the form for a legal name alone, as the command line makes it, byte for byte. Synthetic data only.

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { PDFDocument } from "pdf-lib";
import { afterEach, describe, expect, it, vi } from "vitest";
import { parseDate } from "../src/shared/dates";
import { parseMoneyFormat } from "../src/shared/program-format";
import { buildMdrPdf, type FormMaker, type FormValues, parseMdrSpec } from "../src/tools/receipts-inbox/mdr";
import { PNG } from "./helpers/attachment-files";
import { BLANK_FORM, hasBlankForm } from "./helpers/blank-form";
import { pageLines, pageTexts } from "./helpers/pdf-marks";
import { generator } from "./helpers/property";

const blankForm = (): Uint8Array => Uint8Array.from(readFileSync(BLANK_FORM));

/** A blank one-page US Letter PDF: passes the template check without the real form. */
async function letterPdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.addPage([612, 792]);
  return doc.save();
}

const SPEC = parseMdrSpec({
  kind: "missing-receipt-form",
  vendor: "Example Bakery",
  bankText: "EXAMPLE BÄCKEREI GMBH - FILIALE 3",
  date: "14.12.2026",
  purchaseDate: "11.12.2026",
  amount: "€17.45",
  paidBy: "card",
  target: { tab: "(12) December 2026", row: 28 },
  items: "Bread rolls and cakes\nCoffee",
  purpose: "Breakfast for the craft morning, with a text that is long enough to need a second line of the three",
  attendees: "Example group",
  signer: "Alex Example",
  signedOn: "22.12.2026",
  template: "form.pdf",
  signature: "sig.png",
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/** Who makes the command line's form: the legal name alone. */
const NAME_ALONE = { legalName: "Example Program GmbH" };

describe("buildMdrPdf for a legal name alone", () => {
  // pdf-lib writes the time into a file and names each font at random, so both stand still here.
  const sha256 = async (template: () => Uint8Array | Promise<Uint8Array>): Promise<string> => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-22T12:00:00Z") });
    vi.spyOn(Math, "random").mockImplementation(generator(486).next);
    const bytes = await buildMdrPdf(SPEC, await template(), PNG, NAME_ALONE);
    return createHash("sha256").update(bytes).digest("hex");
  };

  // The legal name is the file's author, so another name gives other bytes: change it, and both are to be taken again.
  it("makes the same bytes as before, on a blank page", async () => {
    expect(await sha256(letterPdf)).toBe("c84083d76d056a57b4637df63eab08db8db7cd9bf03dcbf90ef0854f3a38dcdc");
  });

  it.skipIf(!hasBlankForm)("makes the same bytes as before, on the organisation's form", async () => {
    expect(await sha256(blankForm)).toBe("4e285fb34787d0c8ee5429a6be4fc7f2bd2c6229ed5af08a97173f54aa807839");
  });
});

const PROGRAM = {
  programName: "Example Program",
  legalName: "Example Program GmbH",
  moneyFormat: parseMoneyFormat("€1,234.56")!,
  dateFormat: "DD.MM.YYYY",
} as const;
const MAKER: FormMaker = { program: PROGRAM, day: parseDate("22.12.2026") };
const FILLED_IN = "Filled in by Example Program (Example Program GmbH) on 22.12.2026. Not a document from the vendor.";

const made = async (maker: FormMaker | typeof NAME_ALONE, form: FormValues = SPEC): Promise<Uint8Array> =>
  buildMdrPdf(form, await letterPdf(), PNG, maker);
const texts = async (pdf: Uint8Array): Promise<string[]> => (await pageTexts(pdf)).map((t) => t.text);

describe("buildMdrPdf for a program", () => {
  it("prints who filled it in, and only then", async () => {
    expect(await texts(await made(MAKER))).toContain(FILLED_IN);
    expect((await texts(await made(NAME_ALONE))).join()).not.toContain("Filled in");
  });

  it("prints the legal name alone when the program has no name set", async () => {
    const maker = { ...MAKER, program: { ...PROGRAM, programName: null } };
    expect(await texts(await made(maker))).toContain(
      "Filled in by Example Program GmbH on 22.12.2026. Not a document from the vendor.",
    );
  });

  it("names the legal name as the author, and makes no form without one", async () => {
    for (const maker of [MAKER, NAME_ALONE])
      expect((await PDFDocument.load(await made(maker))).getAuthor()).toBe("Example Program GmbH");
    for (const maker of [{ ...MAKER, program: { ...PROGRAM, legalName: "" } }, { legalName: " " }])
      await expect(made(maker)).rejects.toThrow("The program has no legal name yet");
  });

  it("writes money and the line's day as the program does", async () => {
    const program = { ...PROGRAM, moneyFormat: parseMoneyFormat("1.234,56 €")!, dateFormat: "MM/DD/YYYY" } as const;
    const printed = await texts(await made({ ...MAKER, program }));
    expect(printed).toContain("17,45 €");
    expect(printed.join()).toContain("on 12/22/2026.");
  });

  it("holds a row number only when the form names a row, as the command line's does", async () => {
    const subject = async (form: FormValues) => (await PDFDocument.load(await made(MAKER, form))).getSubject();
    expect(await subject(SPEC)).toBe("(12) December 2026, row 28");
    expect(await subject({ ...SPEC, target: undefined })).toBeUndefined();
  });

  it("prints the vendor alone when there is no bank text", async () => {
    const printed = await texts(await made(MAKER, { ...SPEC, bankText: null }));
    expect(printed).toContain("Example Bakery");
  });

  it("wraps long names over more lines, and refuses names that need more than three", async () => {
    const named = (legalName: string) => ({ ...MAKER, program: { ...PROGRAM, legalName } });
    const printed = await pageTexts(await made(named("Example Program for Little Things ".repeat(11).trim())));
    const start = printed.findIndex((t) => t.text.startsWith("Filled in"));
    expect(printed.slice(start).map((t) => t.text)).toHaveLength(3);
    await expect(made(named("Example Program ".repeat(60)))).rejects.toThrow(/statement does not fit/);
  });
});

describe.skipIf(!hasBlankForm)("the line of small print on the organisation's form", () => {
  const LONG = { ...PROGRAM, legalName: "Example Program for Little Things ".repeat(11).trim() };

  it.each([
    ["one line", PROGRAM, 1],
    ["three lines", LONG, 3],
  ])("is clear of every rule, label and other text, over %s", async (_, program, lines) => {
    const pdf = await buildMdrPdf(SPEC, blankForm(), PNG, { ...MAKER, program });
    const all = await pageTexts(pdf);
    const start = all.findIndex((t) => t.text.startsWith("Filled in"));
    const small = all.slice(start);
    expect(small).toHaveLength(lines);

    const others = [...all.slice(0, start), ...(await pageLines(pdf))];
    // The form's own marks are read: the label next above the line, the one next below it, each where mdr.ts says it
    // stands, and the signature's rule.
    const labels = others.filter((o) => o.text.trim() !== "");
    const top = Math.max(...small.map((s) => s.top));
    const bottom = Math.min(...small.map((s) => s.bottom));
    const above = labels.filter((o) => o.bottom >= top).map((o) => o.bottom);
    const below = labels.filter((o) => o.top <= bottom).map((o) => o.top);
    expect(Math.abs(Math.min(...above) - 261)).toBeLessThan(1);
    expect(Math.abs(Math.max(...below) - 158)).toBeLessThan(1);
    expect(others.filter((o) => o.text === "" && Math.abs(o.bottom - 283.12) < 0.1)).toHaveLength(2);

    const CLEAR = 6;
    const near = others.filter((o) =>
      small.some(
        (s) =>
          o.bottom < s.top + CLEAR && o.top > s.bottom - CLEAR && o.left < s.right + CLEAR && o.right > s.left - CLEAR,
      ),
    );
    expect(near).toEqual([]);
    for (const s of small) {
      expect(s.left).toBeGreaterThan(9);
      expect(s.right).toBeLessThan(577);
    }
  });
});
