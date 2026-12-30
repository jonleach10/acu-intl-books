// The labelled record made for a program: its own names, money and dates on the cover, and attachments told by their
// type. tests/receipts-inbox-record.test.ts has the record as the command line makes it.

import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { parseMoneyFormat } from "../src/shared/program-format";
import { buildRecordPdf, coverLines, type CoverSpec } from "../src/tools/receipts-inbox/record";
import { jpeg, PNG } from "./helpers/attachment-files";

const TODAY = { year: 2026, month: 12, day: 22 };
const PROGRAM = {
  programName: "Example Program",
  legalName: "Example Program GmbH",
  moneyFormat: parseMoneyFormat("€1,234.56")!,
  dateFormat: "DD.MM.YYYY",
} as const;
const SPEC: CoverSpec = {
  kind: "order-record",
  vendor: "Example Shop",
  date: { year: 2026, month: 12, day: 3 },
  amountCents: 123450,
  paidBy: "card",
  month: "December 2026",
  lines: [],
};

const text = (...args: Parameters<typeof coverLines>): string[] => coverLines(...args).map((l) => l.text);

describe("coverLines for a program", () => {
  it("ends with the program's name and legal name", () => {
    expect(coverLines(SPEC, TODAY, PROGRAM).at(-1)).toEqual({
      text: "Prepared by Example Program (Example Program GmbH) on 22.12.2026. This is not a document issued by the vendor.",
      bold: true,
    });
  });

  it("gives the legal name alone when the program has no name set", () => {
    expect(text(SPEC, TODAY, { ...PROGRAM, programName: null }).at(-1)).toBe(
      "Prepared by Example Program GmbH on 22.12.2026. This is not a document issued by the vendor.",
    );
  });

  it("names the payment's month when the spec has one", () => {
    expect(text(SPEC, TODAY, PROGRAM)).toContain("Month: December 2026");
    expect(text({ ...SPEC, month: undefined }, TODAY, PROGRAM).join()).not.toContain("Month");
  });

  it("shows money and dates as the program does", () => {
    const dollars = { ...PROGRAM, moneyFormat: parseMoneyFormat("$1,234.56")!, dateFormat: "MM/DD/YYYY" } as const;
    const lines = text(SPEC, TODAY, dollars);
    expect(lines).toEqual(expect.arrayContaining(["Date: 12/03/2026", "Amount: $1,234.50"]));
    expect(lines.at(-1)).toContain("on 12/22/2026.");
  });
});

describe("buildRecordPdf for a program", () => {
  it("names the program's legal name as the PDF's author", async () => {
    const doc = await PDFDocument.load(await buildRecordPdf(SPEC, [], TODAY, PROGRAM));
    expect(doc.getAuthor()).toBe("Example Program GmbH");
  });

  it("opens an attachment by its type when it has one, whatever its name says", async () => {
    const attachments = [
      { name: "order.jpg", bytes: PNG, type: "png" },
      { name: "order", bytes: jpeg(), type: "jpeg" },
    ] as const;
    const doc = await PDFDocument.load(await buildRecordPdf(SPEC, attachments, TODAY, PROGRAM));
    expect(doc.getPageCount()).toBe(3);
  });

  // Node hands out small files as windows on one shared buffer, and pdf-lib reads a JPEG from that buffer's start.
  it("opens a JPEG whose bytes are a window on a larger buffer", async () => {
    const bytes = jpeg();
    const shared = new Uint8Array(bytes.length + 7);
    shared.set(bytes, 7);
    const window = { name: "order.jpg", bytes: shared.subarray(7) };
    const doc = await PDFDocument.load(await buildRecordPdf(SPEC, [window], TODAY, PROGRAM));
    expect(doc.getPageCount()).toBe(2);
  });

  it("refuses a picture with no width or height", async () => {
    const flat = { name: "order.jpg", bytes: jpeg({ height: 0 }) };
    await expect(buildRecordPdf(SPEC, [flat], TODAY, PROGRAM)).rejects.toThrow("order.jpg has no width or height");
  });
});
