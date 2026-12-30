// What a labelled record would be, worked out from a bank line, a Cash line or typed cash details. The lines come from
// the real readers on made-up cells, so the planner is tested on what they return. Made-up vendors, dates and amounts.

import { PDFDocument, StandardFonts } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { cell } from "../src/sandbox/fakes/sheets";
import { type CashLine, readCashBook } from "../src/shared/cash-book/read";
import { parseDate } from "../src/shared/dates";
import { parseMoneyFormat } from "../src/shared/program-format";
import type { CellInfo } from "../src/shared/sheet-cells";
import { type AttachmentCheck, checkAttachments } from "../src/tools/receipts-inbox/attachments";
import { buildRecordPdf, coverLines } from "../src/tools/receipts-inbox/record";
import { planRecord, type RecordPlan, type RecordRequest } from "../src/tools/receipts-inbox/record-plan";
import { readInboxRows } from "../src/tools/receipts-inbox/rows";
import { pdfSaying, PNG } from "./helpers/attachment-files";

const TODAY = parseDate("22.12.2026");
const PROGRAM = {
  programName: "Example Program",
  legalName: "Example Program GmbH",
  moneyFormat: parseMoneyFormat("€1,234.56")!,
  dateFormat: "DD.MM.YYYY",
} as const;
const CHIP = cell("Shop receipt", { chipUris: ["https://drive.google.com/file/d/demo-1/view"] });
const NONE: AttachmentCheck = { attachments: [], refused: [], warnings: [] };
const SHOT: AttachmentCheck = { ...NONE, attachments: [{ name: "order.png", bytes: PNG, type: "png" }] };

interface Typed {
  date?: string;
  vendor?: string;
  amount?: string | CellInfo;
  receipt?: CellInfo;
}

/** The last row of a month tab as readInboxRows reads it, with `above` rows between it and the header. */
function bankLine(t: Typed = {}, above = 0) {
  const row = (r: Typed): CellInfo[] => [
    cell(r.date ?? "03.12.2026"),
    cell(r.vendor ?? "Example Shop"),
    typeof r.amount === "object" ? r.amount : cell(r.amount ?? "€25.60"),
    cell(""),
    cell(""),
    r.receipt ?? cell(""),
  ];
  const header = ["Date", "Vendor", "Amount", "Category", "Details", "Receipt"].map((h) => cell(h));
  const cells = [header, ...Array.from({ length: above }, () => row({ amount: "€5.00" })), row(t)];
  return readInboxRows("(12) December 2026", cells, "Amazon", { forTargets: true }).at(-1)!;
}

/** The last line of the Cash tab as readCashBook reads it. */
function cashLine(t: Typed & { category?: string; details?: string } = {}, above = 0): CashLine {
  const row = [
    cell(t.date ?? "03.12.2026"),
    cell(t.vendor ?? "Example Kiosk"),
    cell(typeof t.amount === "string" ? t.amount : "€8.40"),
    cell(t.category ?? ""),
    cell(t.details ?? "CASH PAYMENT"),
    cell(""),
    t.receipt ?? cell(""),
  ];
  const cells = [...Array.from({ length: above }, () => row), row];
  return readCashBook(cells, { cashWithdrawalCategory: "CASH WITHDRAW" }).at(-1)!;
}

const onBank = (line = bankLine(), o: { moneyIn?: boolean; bookingPaidBy?: "card" | "transfer" | null } = {}) =>
  ({ from: "bank-line", line, moneyIn: false, bookingPaidBy: "card", ...o }) as const;
const onCash = (line = cashLine()) => ({ from: "cash-line", line }) as const;
const typed = (o: Partial<{ vendor: string; amountCents: number; date: string }> = {}) =>
  ({
    from: "cash-details",
    vendor: o.vendor ?? "Example Kiosk",
    amountCents: o.amountCents ?? 840,
    date: parseDate(o.date ?? "03.12.2026"),
  }) as const;

/** A request that is planned as it stands: an order record from a bank line, a cash payment record from cash. */
function request(payment: RecordRequest["payment"], o: Partial<RecordRequest> = {}): RecordRequest {
  const bank = payment.from === "bank-line";
  return {
    kind: bank ? "order-record" : "cash-payment",
    payment,
    lines: [],
    attachments: bank ? SHOT : NONE,
    today: TODAY,
    program: PROGRAM,
    ...o,
  };
}

const plan = (...args: Parameters<typeof request>): RecordPlan => planRecord(request(...args));

function planned(...args: Parameters<typeof request>) {
  const p = plan(...args);
  if (!p.ok) throw new Error(`Refused: ${p.why}`);
  return p;
}

function refused(...args: Parameters<typeof request>): string {
  const p = plan(...args);
  if (p.ok) throw new Error("Planned, not refused");
  return p.why;
}

const cover = (p: ReturnType<typeof planned>): string[] => coverLines(p.spec, TODAY, PROGRAM).map((l) => l.text);

describe("planRecord: what it plans", () => {
  it("an order record from a bank line, with where it belongs and its files", () => {
    expect(planned(onBank())).toEqual({
      ok: true,
      spec: {
        kind: "order-record",
        vendor: "Example Shop",
        date: { year: 2026, month: 12, day: 3 },
        amountCents: 2560,
        paidBy: "card",
        month: "December 2026",
        lines: [],
      },
      belongsTo: { on: "bank-line", tab: "(12) December 2026", rowIndex: 1 },
      attachments: SHOT.attachments,
      warnings: [],
    });
  });

  it("a cash payment record from a Cash line, with no attachment needed", () => {
    expect(planned(onCash())).toEqual({
      ok: true,
      spec: {
        kind: "cash-payment",
        vendor: "Example Kiosk",
        date: { year: 2026, month: 12, day: 3 },
        amountCents: 840,
        paidBy: "cash",
        month: "December 2026",
        lines: [],
      },
      belongsTo: { on: "cash-line", row: 1 },
      attachments: [],
      warnings: [],
    });
  });

  it("the same record from typed cash details, on no line yet", () => {
    const fromLine = planned(onCash());
    expect(planned(typed())).toEqual({ ...fromLine, belongsTo: { on: "no-line" } });
  });

  it("keeps the files given for a cash payment record too", () => {
    expect(planned(onCash(), { attachments: SHOT }).attachments).toEqual(SHOT.attachments);
  });

  it("any amount above 0, over the missing receipt form's limit too", () => {
    expect(planned(onBank(bankLine({ amount: "€0.01" }))).spec.amountCents).toBe(1);
    expect(planned(onBank(bankLine({ amount: "€12,345.67" }))).spec.amountCents).toBe(1234567);
    expect(planned(typed({ amountCents: 1234567 })).spec.amountCents).toBe(1234567);
  });

  it("the month of the bank line's tab, and of a cash payment's date", () => {
    expect(planned(onBank(bankLine({ date: "30.11.2026" }))).spec.month).toBe("December 2026");
    expect(planned(typed({ date: "30.11.2026" })).spec.month).toBe("November 2026");
  });

  it("gives a deep-equal plan for the same request", () => {
    expect(plan(onBank(), { lines: ["Tickets"] })).toEqual(plan(onBank(), { lines: ["Tickets"] }));
  });
});

describe("planRecord: the wrong kind of record", () => {
  it.each([
    ["a bank line", onBank(), "cash-payment", "A bank line takes an order record, not a cash payment record."],
    ["a Cash line", onCash(), "order-record", "A cash payment takes a cash payment record, not an order record."],
    ["typed cash details", typed(), "order-record", "A cash payment takes a cash payment record, not an order record."],
  ] as const)("%s", (_, payment, kind, why) => {
    expect(refused(payment, { kind, attachments: SHOT })).toBe(why);
  });
});

describe("planRecord: a payment that takes no record", () => {
  const MONEY_IN = "This is money in. A record is only for a payment out.";

  it("money in on a bank line, told by the bank's sign or by the sheet", () => {
    expect(refused(onBank(bankLine(), { moneyIn: true }))).toBe(MONEY_IN);
    expect(refused(onBank(bankLine({ amount: cell("+€30.00", { numberValue: 30.00 }) })))).toBe(MONEY_IN);
    expect(refused(onBank(bankLine({ amount: "plus €5.00" })))).toBe(MONEY_IN);
  });

  it("an amount that isn't above 0, or can't be read", () => {
    const why = "The amount must be more than zero.";
    expect(refused(typed({ amountCents: 0 }))).toBe(why);
    expect(refused(typed({ amountCents: -840 }))).toBe(why);
    expect(refused(typed({ amountCents: Number.NaN }))).toBe(why);
    expect(refused(onBank(bankLine({ amount: "€0.00" })))).toBe(why);
    expect(refused(onBank(bankLine({ amount: "-€5.00" })))).toBe(why);
    expect(refused(onBank(bankLine({ amount: "five" })))).toBe(
      "The amount can't be read. Correct it in the sheet first.",
    );
  });

  it("a Cash line that isn't a payment, whatever its kind", () => {
    const why = "This Cash line isn't a payment, so it takes no record.";
    expect(refused(onCash(cashLine({ category: "CASH WITHDRAW" })))).toBe(why);
    expect(refused(onCash(cashLine({ details: "counted the box" })))).toBe(why);
    // The card fee's own line, by its Details as they are read today and by a kind of its own once it has one.
    expect(refused(onCash(cashLine({ details: "CARD FEE" })))).toBe(why);
    expect(refused(onCash({ ...cashLine(), kind: "fee" as CashLine["kind"] }))).toBe(why);
  });

  it("a line that has a receipt already", () => {
    const why = "This payment has a receipt already.";
    expect(refused(onBank(bankLine({ receipt: CHIP })))).toBe(why);
    expect(refused(onCash(cashLine({ receipt: CHIP })))).toBe(why);
  });

  it("a line marked N/A, or with other words in Receipt, without saying it has a receipt", () => {
    const why =
      "The Receipt cell isn't empty, but it holds no receipt file, such as when the line is marked N/A. If this payment needs a record, clear the cell in the sheet first.";
    expect(refused(onBank(bankLine({ receipt: cell("N/A") })))).toBe(why);
    expect(refused(onCash(cashLine({ receipt: cell("N/A") })))).toBe(why);
    expect(refused(onBank(bankLine({ receipt: cell("ask the shop") })))).toBe(why);
  });

  it("a date that can't be read, or is after today", () => {
    const unread = "The date can't be read. Correct it in the sheet first.";
    expect(refused(onBank(bankLine({ date: "sometime" })))).toBe(unread);
    expect(refused(onCash(cashLine({ date: "" })))).toBe(unread);
    expect(refused(typed({ date: "23.12.2026" }))).toBe("The date can't be after today.");
    expect(planned(typed({ date: "22.12.2026" })).ok).toBe(true);
  });

  it("a vendor that is blank, or can't be in a receipt's name", () => {
    expect(refused(typed({ vendor: "  " }))).toBe("Type the vendor's name.");
    expect(refused(typed({ vendor: "Shop/Bar" }))).toBe("A vendor name can't contain / or _.");
    expect(refused(onBank(bankLine({ vendor: "Shop_Bar" })))).toBe("A vendor name can't contain / or _.");
  });
});

describe("planRecord: paid by", () => {
  it("is cash for a cash payment, whatever is picked", () => {
    expect(planned(onCash(), { pickedPaidBy: "card" }).spec.paidBy).toBe("cash");
    expect(planned(typed(), { pickedPaidBy: "transfer" }).spec.paidBy).toBe("cash");
  });

  it("is the booking's on a bank line, over the admin's pick", () => {
    expect(planned(onBank(undefined, { bookingPaidBy: "transfer" }), { pickedPaidBy: "card" }).spec.paidBy).toBe(
      "transfer",
    );
  });

  it("is the admin's pick when there's no booking, and is asked for when there's neither", () => {
    const noBooking = onBank(undefined, { bookingPaidBy: null });
    expect(planned(noBooking, { pickedPaidBy: "transfer" }).spec.paidBy).toBe("transfer");
    expect(refused(noBooking)).toBe("Select how it was paid.");
  });
});

describe("planRecord: the attachments", () => {
  it("refuses an order record with none", () => {
    expect(refused(onBank(), { attachments: NONE })).toBe(
      "An order record needs at least one screenshot of the order.",
    );
  });

  it("refuses while any file is refused, with every reason, and never makes the record without it", async () => {
    const attachments = await checkAttachments([
      { name: "a.png", bytes: PNG },
      { name: "b.png", bytes: new Uint8Array() },
      { name: "c.txt", bytes: new TextEncoder().encode("text") },
    ]);
    const why = "b.png is empty. Attach it again. c.txt isn't a PNG, JPEG or PDF. Attach a screenshot of it instead.";
    expect(refused(onBank(), { attachments })).toBe(why);
    expect(refused(onCash(), { attachments })).toBe(why);
  });

  it("passes on a warning about bank details in a PDF, and still plans", async () => {
    const bytes = await pdfSaying(["IBAN DE00 1234 1234 1234 1234 12"]);
    const attachments = await checkAttachments([{ name: "order.pdf", bytes }]);
    expect(planned(onBank(), { attachments }).warnings).toEqual(attachments.warnings.map((w) => w.sentence));
  });
});

describe("planRecord: bank identifiers", () => {
  const LEFT_OUT = "Bank details were left out of the record's text.";

  it("leaves them out of the vendor and the free lines, and says so", () => {
    const p = planned(typed({ vendor: "Example Kiosk DE00123412341234123412" }), {
      lines: ["Paid to DE00 1234 1234 1234 1234 12", "ref 123412341"],
    });
    expect(p.spec.vendor).toBe("Example Kiosk …");
    expect(p.spec.lines).toEqual(["Paid to …", "ref …"]);
    expect(p.warnings).toEqual([LEFT_OUT]);
    expect(JSON.stringify([p, cover(p)])).not.toContain("1234");
  });

  it("says so when only the vendor, or only a line, held one", () => {
    expect(planned(typed({ vendor: "Kiosk 123412341" })).warnings).toEqual([LEFT_OUT]);
    expect(planned(typed(), { lines: ["Two coffees", "ref 123412341"] }).warnings).toEqual([LEFT_OUT]);
  });

  // The scrub knows an IBAN in groups of four; the check before reading knows one in any grouping.
  it("leaves out a whole line that still shows an IBAN in odd groups", () => {
    const inFives = "DE00123412341234123412".replace(/.{5}/g, "$& ");
    const p = planned(typed(), { lines: [`to ${inFives}`, "Two coffees"] });
    expect(p.spec.lines).toEqual(["…", "Two coffees"]);
    expect(p.warnings).toEqual([LEFT_OUT]);
  });

  it("refuses one that runs over a line break, and says where to take it out", () => {
    const readAs = "together read as bank details, such as an account or card number.";
    expect(refused(typed(), { lines: ["Two coffees", "card 1234 1234", "1234 1234"] })).toBe(
      `Lines 2 and 3 ${readAs} Take those out. If they are other numbers, put a word between them.`,
    );
    const vendor = "Kiosk 1234 1234\n1234 1234";
    const name = `The lines of the vendor's name ${readAs} Write the name without them`;
    expect(refused(typed({ vendor }))).toBe(`${name}.`);
    expect(refused(onBank(bankLine({ vendor })))).toBe(`${name} in the sheet first.`);
    expect(refused(onCash(cashLine({ vendor })))).toBe(`${name} in the sheet first.`);
  });

  it("says nothing when none was there", () => {
    expect(planned(typed(), { lines: ["Two coffees, order 302-1234567-1234567"] }).warnings).toEqual([]);
  });
});

describe("planRecord: the cover", () => {
  it("names the payment by vendor, date, amount and month, and says who made the record", () => {
    expect(cover(planned(onBank(), { lines: ["Tickets for the puppet show"] }))).toEqual([
      "Order record (no receipt issued by the vendor)",
      "Vendor: Example Shop",
      "Date: 03.12.2026",
      "Amount: €25.60",
      "Paid by: card",
      "Month: December 2026",
      "",
      "Tickets for the puppet show",
      "",
      "Prepared by Example Program (Example Program GmbH) on 22.12.2026. This is not a document issued by the vendor.",
    ]);
  });

  it("never holds a row number", () => {
    // Row 78 of its tab, and 77 counted from 0: no date or amount here holds either.
    const plans = [planned(onBank(bankLine({}, 76))), planned(onCash(cashLine({}, 77)))];
    expect(plans.map((p) => p.belongsTo)).toMatchObject([{ rowIndex: 77 }, { row: 78 }]);
    for (const p of plans) {
      expect(cover(p).join("\n")).not.toMatch(/7[78]|\brow\b/i);
      expect(p.spec).not.toHaveProperty("target");
    }
  });

  it("puts each typed line on its own, with blank ones left out", () => {
    const lines = [" Two coffees\n\nand\ta cake ", "", "for the table\r\nby the window"];
    expect(planned(typed(), { lines }).spec.lines).toEqual([
      "Two coffees",
      "and a cake",
      "for the table",
      "by the window",
    ]);
  });

  it("refuses while the program has no legal name to name as the maker", () => {
    for (const payment of [onBank(), onCash(), typed()])
      expect(refused(payment, { program: { ...PROGRAM, legalName: "" } })).toBe(
        "The Legal name setting is empty. Ask support to fill it in.",
      );
  });

  it("refuses a character the record's font can't print, saying where it is and where to change it", () => {
    expect(refused(typed(), { lines: ["coffee ☕"] })).toBe(
      'The record can\'t print "☕", which is in the lines you typed. Write it another way.',
    );
    const vendor = "The record can't print \"Ł\", which is in the vendor's name. Write the name another way";
    expect(refused(typed({ vendor: "Kawiarnia Łódź" }))).toBe(`${vendor}.`);
    expect(refused(onBank(bankLine({ vendor: "Kawiarnia Łódź" })))).toBe(`${vendor} in the sheet first.`);
    expect(refused(onCash(cashLine({ vendor: "Kawiarnia Łódź" })))).toBe(`${vendor} in the sheet first.`);
    expect(refused(typed(), { program: { ...PROGRAM, programName: "Program 東京" } })).toBe(
      'The record can\'t print "東", which is in the Program name setting. Ask support to write it another way there.',
    );
    expect(refused(typed(), { program: { ...PROGRAM, legalName: "Program 東京 GmbH" } })).toBe(
      'The record can\'t print "東", which is in the Legal name setting. Ask support to write it another way there.',
    );
  });

  it.each([
    ["1.234,56 zł", '"ł"'],
    ["₹1,234.56", '"₹"'],
    ["1\u202F234,56 €", "a special space"],
  ])("refuses a Money format the font can't print, %s, by the setting's name", (example, shown) => {
    const program = { ...PROGRAM, moneyFormat: parseMoneyFormat(example)! };
    expect(refused(typed({ amountCents: 123456 }), { program })).toBe(
      `The record can't print ${shown}, which is in the Money format setting. Ask support to write the format another way there, such as €1,234.56 or PLN 1,234.56.`,
    );
  });

  it.each(["€1,234.56", "£1,234.56", "$1,234.56", "PLN 1,234.56", "1'234.56 CHF"])(
    "prints a Money format of %s",
    (example) => {
      const program = { ...PROGRAM, moneyFormat: parseMoneyFormat(example)! };
      const p = planned(typed({ amountCents: 123456 }), { program });
      expect(coverLines(p.spec, TODAY, program).map((l) => l.text)).toContain(`Amount: ${example}`);
    },
  );

  it("takes a decomposed umlaut", () => {
    expect(planned(typed({ vendor: "Ba\u0308ckerei" })).spec.vendor).toBe("B\u00E4ckerei");
  });

  // Every code point from "!" to U+2FFF, a quarter of them to a test: each is a whole plan, 12,000 in all.
  it.each([
    [0x21, 0xc00],
    [0xc00, 0x1800],
    [0x1800, 0x2400],
    [0x2400, 0x3000],
  ])("knows exactly the characters the font has, from %i to before %i", async (from, before) => {
    const font = await (await PDFDocument.create()).embedFont(StandardFonts.Helvetica);
    const inFont = new Set(font.getCharacterSet());
    const wrong: number[] = [];
    for (let code = from; code < before; code++) {
      const c = String.fromCodePoint(code);
      // Every kind of space is made plain, what shows nothing goes, and a few code points stand for another character.
      if (/[\s\p{Cc}\p{Default_Ignorable_Code_Point}]/u.test(c) || c.normalize("NFC") !== c) continue;
      if (plan(typed(), { lines: [`.${c}.`] }).ok !== inFont.has(code)) wrong.push(code);
    }
    expect(wrong).toEqual([]);
  });

  it("builds: a planned record becomes a PDF with its cover and its files", async () => {
    const bytes = await pdfSaying(["Page 1"], ["Page 2"]);
    const attachments = await checkAttachments([
      { name: "named wrong.pdf", bytes: PNG },
      { name: "order.png", bytes },
    ]);
    const p = planned(onBank(), { attachments, lines: ["Tickets …"] });
    const doc = await PDFDocument.load(await buildRecordPdf(p.spec, p.attachments, TODAY, PROGRAM));
    expect(doc.getPageCount()).toBe(4);
    expect(doc.getAuthor()).toBe("Example Program GmbH");
  });
});
