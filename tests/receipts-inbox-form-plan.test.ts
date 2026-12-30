// A Missing Receipt Form worked out from a bank line, its booking and Settings. The lines come from the real sheet reader
// on made-up cells and the bookings from the real bank format on a made-up export, so the planner is tested on what they
// return. Made-up vendors, dates and amounts; synthetic IBANs start with DE00.

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { cell } from "../src/sandbox/fakes/sheets";
import { parseDate } from "../src/shared/dates";
import { parseMoneyFormat } from "../src/shared/program-format";
import type { CellInfo } from "../src/shared/sheet-cells";
import { mdrBaseName } from "../src/tools/amazon-receipts/naming";
import type { BankRow } from "../src/tools/import-bank-statement/bank-format";
import { COMMERZBANK_HEADER, commerzbank } from "../src/tools/import-bank-statement/formats/commerzbank";
import {
  ASKS_PAYMENT,
  bookingPaidBy,
  findBooking,
  type FormProgram,
  type FormRequest,
  planForm,
  planUntyped,
} from "../src/tools/receipts-inbox/form-plan";
import { buildMdrPdf, lineFitsForm } from "../src/tools/receipts-inbox/mdr";
import { readInboxRows } from "../src/tools/receipts-inbox/rows";
import { PNG } from "./helpers/attachment-files";
import { BLANK_FORM, hasBlankForm } from "./helpers/blank-form";
import { pageTexts } from "./helpers/pdf-marks";
import { forAll } from "./helpers/property";

const TODAY = parseDate("22.12.2026");
const PROGRAM: FormProgram = {
  programName: "Example Program",
  legalName: "Example Program GmbH",
  moneyFormat: parseMoneyFormat("€1,234.56")!,
  dateFormat: "DD.MM.YYYY",
  formLimitCents: 10000,
  signer: "Alex Example",
  attendeeTerms: "Example group",
  blankForm: "demo-blank-form",
  cashWithdrawalCategory: "CASH WITHDRAW",
};

interface Typed {
  date?: string;
  vendor?: string;
  amount?: string | CellInfo;
  category?: string;
  details?: string;
  receipt?: CellInfo;
}

/** A row of a month tab as readInboxRows reads it. */
function bankLine(t: Typed = {}, tab = "(12) December 2026") {
  const cells = [
    ["Date", "Vendor", "Amount", "Category", "Details", "Receipt"].map((h) => cell(h)),
    [
      cell(t.date ?? "14.12.2026"),
      cell(t.vendor ?? "Example Bakery"),
      typeof t.amount === "object" ? t.amount : cell(t.amount ?? "€38.27"),
      cell(t.category ?? ""),
      cell(t.details ?? ""),
      t.receipt ?? cell(""),
    ],
  ];
  return readInboxRows(tab, cells, "Amazon", { forTargets: true })[0]!;
}

interface Booked {
  date?: string;
  type?: string;
  text?: string;
  amount?: string;
  sender?: string;
  recipient?: string;
}

const CARD = "EXAMPLE BAKERY//MUSTERSTADT/DE 2026-12-11T10:26:40 Kartenzahlung";

/** Bookings as the bank's own export gives them. */
function bookings(...rows: Booked[]): BankRow[] {
  const lines = rows.map((r) =>
    [
      r.date ?? "14.12.2026",
      r.date ?? "14.12.2026",
      r.type ?? "Debit",
      r.text ?? CARD,
      r.amount ?? "-38,27",
      "EUR",
      "DE00123412341234123412",
      "",
      r.sender ?? "",
      r.recipient ?? "EXAMPLE BAKERY 03 MUSTERSTADT",
      "",
    ].join(";"),
  );
  const { booked, errors } = commerzbank.parse([COMMERZBANK_HEADER, ...lines].join("\r\n"));
  expect(errors).toEqual([]);
  return booked;
}
const booking = (r: Booked = {}): BankRow => bookings(r)[0]!;

/** A request that is planned as it stands. The import record has the line as a payment out, and the booking is its own. */
const request = (o: Partial<FormRequest> = {}): FormRequest => ({
  line: bankLine(),
  moneyIn: false,
  booking: booking(),
  isIts: true,
  typed: { items: "Bread rolls and cakes", purpose: "Breakfast for the craft morning" },
  today: TODAY,
  program: PROGRAM,
  ...o,
});
const typing = (o: Partial<FormRequest["typed"]>): Partial<FormRequest> => ({ typed: { ...request().typed, ...o } });
const setting = (o: Partial<FormProgram>): Partial<FormRequest> => ({ program: { ...PROGRAM, ...o } });

function planned(o: Partial<FormRequest> = {}) {
  const p = planForm(request(o));
  if (!p.ok) throw new Error(`Refused: ${p.why}`);
  return p;
}

function refused(o: Partial<FormRequest>): string {
  const p = planForm(request(o));
  if (p.ok) throw new Error("Planned, not refused");
  return p.why;
}

/** What the bank's name for the payee makes of the line. */
const from = (recipient: string, line = bankLine()) => planned({ line, booking: booking({ recipient }) });

describe("planForm: what it plans", () => {
  it("fills the form from the line, the booking and Settings, with what the admin typed", () => {
    expect(planned()).toEqual({
      ok: true,
      form: {
        vendor: "Example Bakery",
        bankText: "EXAMPLE BAKERY 03 MUSTERSTADT",
        date: { year: 2026, month: 12, day: 14 },
        purchaseDate: { year: 2026, month: 12, day: 11 },
        amountCents: 3827,
        paidBy: "card",
        items: "Bread rolls and cakes",
        purpose: "Breakfast for the craft morning",
        attendees: "Example group",
        signer: "Alex Example",
        signedOn: TODAY,
      },
      blankForm: "demo-blank-form",
      filesTo: "Files to: Example Bakery, 14.12.2026, €38.27, December",
      warnings: [],
      replaces: null,
    });
  });

  it("gives a deep-equal plan for the same request, and never a row number", () => {
    expect(planForm(request())).toEqual(planForm(request()));
    expect(JSON.stringify(planned())).not.toMatch(/row/i);
  });

  it("gives values the builder prints and the naming convention takes, on the line they came from", async () => {
    const { form } = planned();
    const blank = await PDFDocument.create();
    blank.addPage([612, 792]);
    const pdf = await buildMdrPdf(form, await blank.save(), PNG, { program: PROGRAM, day: TODAY });
    expect((await pageTexts(pdf)).map((t) => t.text)).toEqual([
      "December 11th, 2026",
      "€38.27",
      "Example Bakery (EXAMPLE BAKERY 03 MUSTERSTADT)",
      "Bread rolls and cakes",
      "Breakfast for the craft morning",
      "Example group",
      "Alex Example",
      "December 22nd, 2026",
      "Filled in by Example Program (Example Program GmbH) on 22.12.2026. Not a document from the vendor.",
    ]);
    expect(mdrBaseName(form.vendor, form.amountCents, form.date)).toBe("Example Bakery_€38.27_14.12.2026_MDR.pdf");
    expect(lineFitsForm(bankLine(), form)).toBe(true);
    expect(lineFitsForm(bankLine({ amount: "€38.28" }), form)).toBe(false);
    expect(lineFitsForm(bankLine({ date: "15.12.2026" }), form)).toBe(false);
    expect(lineFitsForm(bankLine({ date: "sometime" }), form)).toBe(false);
  });
});

describe("planForm: the amount", () => {
  const over = (limit: string) =>
    `This payment is over the ${limit} limit for a Missing Receipt Form, so the vendor's receipt is needed.`;
  const paying = (amount: string) => ({ line: bankLine({ amount }), booking: null, ...typing({ paidBy: "card" }) });

  it("takes from one cent up to the Settings limit, and refuses one cent more", () => {
    expect(planned(paying("€0.01")).form.amountCents).toBe(1);
    expect(planned(paying("€100.00")).form.amountCents).toBe(10000);
    expect(refused(paying("€100.01"))).toBe(over("€100.00"));
    expect(planned({ ...paying("€100.01"), ...setting({ formLimitCents: 10001 }) }).form.amountCents).toBe(10001);
  });

  it("names the limit in the program's money", () => {
    const moneyFormat = parseMoneyFormat("1.234,56 €")!;
    expect(refused({ ...paying("€1000.01"), ...setting({ moneyFormat, formLimitCents: 100000 }) })).toBe(
      over("1.000,00 €"),
    );
  });

  it("refuses every payment while the limit is 0", () => {
    expect(refused({ ...paying("€0.01"), ...setting({ formLimitCents: 0 }) })).toBe(over("€0.00"));
  });

  it("refuses an amount that isn't above 0, or isn't money as the sheet writes it", () => {
    expect(refused(paying("€0.00"))).toBe("The amount must be more than zero.");
    expect(refused(paying("-€5.00"))).toBe("The amount must be more than zero.");
    const unread = "The amount can't be read. Ask support to correct it.";
    expect(refused(paying("five"))).toBe(unread);
    expect(refused(paying("$38.27"))).toBe(unread);
    expect(refused(paying("38,27 €"))).toBe(unread);
  });
});

describe("planForm: which side the line is on", () => {
  const MONEY_IN = "This is money in. A Missing Receipt Form is only for a payment out.";
  const WITHDRAWN = "This is a cash withdrawal. It needs no receipt, and so no form.";
  const said = typing({ paidBy: "card", isPayment: true });
  const refund = booking({ amount: "38,27" });
  const withdrawn = booking({ type: "Cash deposit/withdrawal", text: "Example cash" });

  it("refuses money in, whoever says so and whatever the admin says", () => {
    const booking = null;
    expect(refused({ moneyIn: true, booking, ...said })).toBe(MONEY_IN);
    expect(refused({ moneyIn: null, booking: refund, ...said })).toBe(MONEY_IN);
    expect(refused({ line: bankLine({ amount: "plus €5.00" }), booking, ...said })).toBe(MONEY_IN);
    const plus = bankLine({ amount: cell("+€30.00", { numberValue: 30.0 }) });
    expect(refused({ line: plus, booking, ...said })).toBe(MONEY_IN);
  });

  it("goes by the import record before a booking of the same day and amount, and takes nothing of a refund's", () => {
    const { form } = planned({ moneyIn: false, booking: refund, ...typing({ paidBy: "transfer" }) });
    expect(form).toMatchObject({ bankText: null, purchaseDate: parseDate("14.12.2026"), paidBy: "transfer" });
  });

  it("asks where nothing says it, and plans only once the admin has said that something was paid for", () => {
    const nothing = { moneyIn: null, booking: null };
    expect(refused({ ...nothing, ...typing({ paidBy: "card" }) })).toBe(ASKS_PAYMENT);
    expect(refused({ ...nothing, ...typing({ paidBy: "card", isPayment: false }) })).toBe(ASKS_PAYMENT);
    expect(planned({ ...nothing, ...said }).form.bankText).toBeNull();
    // A booking that may be another payment's says nothing of this line, and its own does.
    expect(refused({ moneyIn: null, isIts: false, ...typing({ paidBy: "card" }) })).toBe(ASKS_PAYMENT);
    expect(planned({ moneyIn: null }).form.paidBy).toBe("card");
  });

  it("refuses a cash withdrawal, by the bank's booking or by its Category, whatever the admin says", () => {
    for (const isIts of [true, false]) expect(refused({ booking: withdrawn, isIts, ...said })).toBe(WITHDRAWN);
    for (const category of ["CASH WITHDRAW", "Cash withdraw"])
      expect(refused({ line: bankLine({ category }), booking: null, ...said })).toBe(WITHDRAWN);
    // Also over the limit, where the other sentence would send the admin for a receipt.
    const over = bankLine({ category: "CASH WITHDRAW", amount: "€222.20" });
    expect(refused({ line: over, booking: null, ...said })).toBe(WITHDRAWN);
  });
});

describe("planForm: a booking that may be another payment's", () => {
  it("puts nothing on the form: not its name, not the day the card was used, not how it was paid", () => {
    const other = booking({ recipient: "EXAMPLE GARAGE 07 BEISPIELDORF" });
    expect(refused({ booking: other, isIts: false })).toBe("Select how it was paid.");
    const { form } = planned({ booking: other, isIts: false, ...typing({ paidBy: "transfer" }) });
    expect(form).toMatchObject({
      vendor: "Example Bakery",
      bankText: null,
      date: parseDate("14.12.2026"),
      purchaseDate: parseDate("14.12.2026"),
      paidBy: "transfer",
    });
  });
});

describe("planForm: the line", () => {
  it("refuses one that has a receipt, or other words in Receipt", () => {
    const chip = cell("Shop receipt", { chipUris: ["https://drive.google.com/file/d/demo-1/view"] });
    expect(refused({ line: bankLine({ receipt: chip }) })).toBe("This payment has a receipt already.");
    // Also over the limit: the receipt is there, so it is not needed.
    expect(refused({ line: bankLine({ receipt: chip, amount: "€100.00" }) })).toBe(
      "This payment has a receipt already.",
    );
    expect(refused({ line: bankLine({ receipt: cell("N/A") }) })).toBe(
      "The Receipt cell isn't empty, but it holds no receipt file, such as when the line is marked N/A. If this payment needs a form, ask support to clear the cell.",
    );
  });

  it("takes one with a run's N/A for a Category it no longer has, and says that the form replaces it", () => {
    const marked = { receipt: cell("N/A"), details: "No receipt needed: bank fee" };
    expect(planned({ line: bankLine({ ...marked, category: "Meals" }) })).toMatchObject({
      warnings: [],
      replaces:
        "This bank line has an N/A under Receipt, from an earlier Category that needed no receipt. The form replaces the N/A and its note in Details.",
    });
    expect(planned().replaces).toBeNull();
    expect(refused({ line: bankLine({ ...marked, category: "Bank Fees" }) })).toMatch(/^The Receipt cell isn't empty/);
  });

  it("refuses a date that can't be read, or is after today", () => {
    expect(refused({ line: bankLine({ date: "sometime" }) })).toBe(
      "The date can't be read. Ask support to correct it.",
    );
    expect(refused({ line: bankLine({ date: "23.12.2026" }) })).toBe("The date can't be after today.");
    expect(planned({ line: bankLine({ date: "22.12.2026" }) }).ok).toBe(true);
  });

  // The scrub leaves "…", which would be the vendor on the form, in "Files to" and in the file's name.
  it.each(["DE00123412341234123412", "DE00 1234 1234 1234 1234 12", "DE00123412341234123412."])(
    "refuses a vendor that is only a bank identifier: %s",
    (vendor) => {
      expect(refused({ line: bankLine({ vendor }) })).toBe(
        "The vendor's name reads as bank details, such as an account or card number. Ask support to write the name without them.",
      );
    },
  );

  it.each(["", " ", "???"])("refuses a line with no vendor's name: %j", (vendor) => {
    // The reader leaves out a line with no vendor, so a blank one is put in here.
    expect(refused({ line: { ...bankLine(), vendor } })).toBe("The vendor's name is missing. Ask support to add it.");
  });

  it("refuses a vendor that can't be in the form's file name", () => {
    expect(refused({ line: bankLine({ vendor: "Shop/Bar" }) })).toBe(
      "A vendor name can't contain / or _. Ask support to change it.",
    );
  });
});

describe("planForm: Date of Transaction", () => {
  it("is the day the card was used, and the line's date when the bank doesn't say or there is no booking", () => {
    expect(planned().form.purchaseDate).toEqual(parseDate("11.12.2026"));
    const transfer = booking({ type: "Transfer", text: "Example transfer" });
    expect(planned({ booking: transfer }).form.purchaseDate).toEqual(parseDate("14.12.2026"));
    expect(planned({ booking: null, ...typing({ paidBy: "card" }) }).form.purchaseDate).toEqual(
      parseDate("14.12.2026"),
    );
  });

  it("keeps each date's own year over the new year", () => {
    const line = bankLine({ date: "04.01.2027" }, "(1) January 2027");
    const text = CARD.replace("2026-12-11", "2026-12-31");
    const p = planned({ line, booking: booking({ date: "04.01.2027", text }), today: parseDate("05.01.2027") });
    expect(p.form.purchaseDate).toEqual({ year: 2026, month: 12, day: 31 });
    expect(p.form.date).toEqual({ year: 2027, month: 1, day: 4 });
    expect(p.filesTo).toBe("Files to: Example Bakery, 04.01.2027, €38.27, January");
  });

  it("takes a line on 31 December, signed in the new year", () => {
    const p = planned({
      line: bankLine({ date: "31.12.2026" }),
      booking: null,
      ...typing({ paidBy: "cash" }),
      today: parseDate("02.01.2027"),
    });
    expect([p.form.date, p.form.purchaseDate, p.form.signedOn].map((d) => d.year)).toEqual([2026, 2026, 2027]);
  });
});

describe("planForm: Purchased From", () => {
  it("is the vendor alone with no booking, or when the bank's text says the same", () => {
    expect(planned({ booking: null, ...typing({ paidBy: "card" }) }).form.bankText).toBeNull();
    expect(from("EXAMPLE  bakery").form.bankText).toBeNull();
  });

  it("leaves bank identifiers out of the bank's text and the vendor's name, and says so", () => {
    const LEFT_OUT = "Bank details were left out of the form's text.";
    const inBankText = from("EXAMPLE BAKERY DE00123412341234123412 MUSTERSTADT");
    expect(inBankText.form.bankText).toBe("EXAMPLE BAKERY … MUSTERSTADT");
    expect(inBankText.warnings).toEqual([LEFT_OUT]);
    expect(JSON.stringify(inBankText)).not.toContain("1234");

    const inVendor = planned({ line: bankLine({ vendor: "Example Bakery DE00123412341234123412" }) });
    expect(inVendor.form.vendor).toBe("Example Bakery …");
    expect(inVendor.filesTo).toBe("Files to: Example Bakery …, 14.12.2026, €38.27, December");
    expect(inVendor.warnings).toEqual([LEFT_OUT]);
    expect(JSON.stringify(inVendor)).not.toContain("1234");
  });

  it("is the vendor alone when the bank's text was nothing but an identifier", () => {
    const p = from("DE00123412341234123412");
    expect(p.form.bankText).toBeNull();
    expect(p.warnings).toEqual(["Bank details were left out of the form's text."]);
  });

  it("goes without a bank text that doesn't fit or can't be printed, since nobody can change it, and says so", () => {
    const long = from("EXAMPLE BAKERY AND COFFEE HOUSE FOR THE WHOLE CITY OF MUSTERSTADT GMBH AND CO KG FILIALE 12345");
    expect(long.form.bankText).toBeNull();
    expect(long.warnings).toEqual(["The bank's text doesn't fit on the form, so it was left out."]);
    const letters = from("KAWIARNIA ŁÓDŹ");
    expect(letters.form.bankText).toBeNull();
    expect(letters.warnings).toEqual(["The bank's text has letters the form can't print, so it was left out."]);
  });

  it("refuses a vendor longer than its line, or with a letter the form can't print", () => {
    expect(refused({ line: bankLine({ vendor: "Example Bakery and Coffee House ".repeat(5) }) })).toBe(
      "The vendor's name doesn't fit on the form's Purchased From line. Ask support to shorten it.",
    );
    expect(refused({ line: bankLine({ vendor: "Kawiarnia Łódź" }) })).toBe(
      "The form can't print \"Ł\", which is in the vendor's name. Ask support to write the name another way.",
    );
  });
});

describe("planForm: paid by", () => {
  it.each([
    ["a card payment", { text: CARD }, "card"],
    ["a transfer", { type: "Transfer", text: "Example transfer" }, "transfer"],
    ["a direct debit", { text: "Example SEPA-CORE-DIRECT DEBIT" }, "transfer"],
  ] as const)("comes from the booking, over the admin's pick: %s", (_, booked, paidBy) => {
    const other = paidBy === "card" ? "cash" : "card";
    expect(bookingPaidBy(booking(booked))).toBe(paidBy);
    expect(planned({ booking: booking(booked), ...typing({ paidBy: other }) }).form.paidBy).toBe(paidBy);
  });

  it.each([
    ["no booking", null],
    ["a bank charge", booking({ type: "Interest/charges", text: "Example charge" })],
    ["a currency exchange", booking({ type: "Foreign currencies & precious metals", text: "Example exchange" })],
    ["a kind the bank doesn't name", booking({ type: "Other", text: "Example" })],
  ])("is the admin's to pick with %s", (_, booked) => {
    expect(bookingPaidBy(booked)).toBeNull();
    expect(refused({ booking: booked })).toBe("Select how it was paid.");
    expect(planned({ booking: booked, ...typing({ paidBy: "cash" }) }).form.paidBy).toBe("cash");
  });
});

describe("planForm: what the admin types", () => {
  it("needs items and purpose", () => {
    const items = "Type what was bought in Items.";
    const purpose = "Type what it was for in Purpose.";
    expect(refused(typing({ items: "" }))).toBe(items);
    expect(refused(typing({ items: " \n " }))).toBe(items);
    expect(refused(typing({ purpose: "" }))).toBe(purpose);
    expect(refused(typing({ purpose: "DE00123412341234123412" }))).toBe(purpose);
    expect(refused(typing({ items: "DE00123412341234123412." }))).toBe(items);
  });

  it("starts attendees with Settings' attendee terms, and keeps them empty when the admin empties them", () => {
    expect(planned().form.attendees).toBe("Example group");
    expect(planned(setting({ attendeeTerms: null })).form.attendees).toBe("");
    expect(planned(typing({ attendees: "" })).form.attendees).toBe("");
    expect(planned(typing({ attendees: "Six people" })).form.attendees).toBe("Six people");
  });

  it("keeps up to three lines each, blank ones left out, and refuses a fourth by the field's name", () => {
    const three = "Bread rolls\n\n  Cakes \r\nCoffee\n";
    expect(planned(typing({ items: three })).form.items).toBe("Bread rolls\nCakes\nCoffee");
    const why = (field: string) =>
      `The text in ${field} doesn't fit on the form's 3 lines. Shorten it, or use fewer line breaks.`;
    expect(refused(typing({ items: `${three}Tea` }))).toBe(why("Items"));
    expect(refused(typing({ purpose: "Breakfast for the craft morning ".repeat(20) }))).toBe(why("Purpose"));
    expect(refused(typing({ attendees: "Ann\nBen\nCara\nDan" }))).toBe(why("Attendees"));
  });

  it("refuses emoji and letters outside the font by the field's name", () => {
    const why = (letter: string, field: string) =>
      `The form can't print "${letter}", which is in ${field}. Write it another way.`;
    expect(refused(typing({ items: "Coffee ☕" }))).toBe(why("☕", "Items"));
    expect(refused(typing({ purpose: "Baking 👩‍🍳" }))).toBe(why("👩", "Purpose"));
    expect(refused(typing({ attendees: "Łucja" }))).toBe(why("Ł", "Attendees"));
    expect(planned(typing({ items: "Brötchen, crêpes – “hot”, €3" })).form.items).toBe("Brötchen, crêpes – “hot”, €3");
  });

  it("takes a decomposed umlaut and a tab", () => {
    expect(planned(typing({ items: "Ba\u0308ckerei\tcakes" })).form.items).toBe("B\u00E4ckerei cakes");
  });

  it("leaves bank identifiers out, and refuses one that runs over a line break by the field's name", () => {
    const p = planned(typing({ items: "Rolls, paid to DE00 1234 1234 1234 1234 12" }));
    expect(p.form.items).toBe("Rolls, paid to …");
    expect(p.warnings).toEqual(["Bank details were left out of the form's text."]);
    expect(refused(typing({ purpose: "Breakfast\ncard 1234 1234\n1234 1234" }))).toBe(
      "Lines 2 and 3 of Purpose together read as bank details, such as an account or card number. Take those out. If they are other numbers, put a word between them.",
    );
  });
});

describe("which field to change", () => {
  const field = (o: Partial<FormRequest>) => {
    const p = planForm(request(o));
    return p.ok ? "planned" : p.field;
  };

  it("is named when it was typed or picked, and not when it is the line, the bank or a setting", () => {
    expect(field(typing({ items: "" }))).toBe("items");
    expect(field(typing({ items: "Coffee ☕" }))).toBe("items");
    expect(field(typing({ purpose: "Breakfast\ncard 1234 1234\n1234 1234" }))).toBe("purpose");
    expect(field(typing({ attendees: "Ann\nBen\nCara\nDan" }))).toBe("attendees");
    expect(field({ booking: null })).toBe("paidBy");
    expect(field({ booking: null, moneyIn: null })).toBe("isPayment");
    for (const o of [{ line: bankLine({ amount: "€100.01" }), booking: null }, setting({ signer: "Łucja" })])
      expect([planForm(request(o)).ok, field(o)]).toEqual([false, undefined]);
  });
});

describe("planUntyped", () => {
  const untyped = (o: Partial<FormRequest> = {}) => planUntyped(request(o));

  it("gives what the form says whatever is typed, as planForm then has it", () => {
    expect(untyped()).toEqual({
      ok: true,
      purchasedFrom: "Example Bakery (EXAMPLE BAKERY 03 MUSTERSTADT)",
      purchaseDate: { year: 2026, month: 12, day: 11 },
      amountCents: 3827,
      signer: "Alex Example",
      signedOn: TODAY,
      asksPayment: null,
      paidBy: "card",
      attendees: "Example group",
      filesTo: "Files to: Example Bakery, 14.12.2026, €38.27, December",
      warnings: [],
      replaces: null,
    });
    const { purchaseDate, amountCents, signer, signedOn } = planned().form;
    expect(untyped()).toMatchObject({ purchaseDate, amountCents, signer, signedOn, filesTo: planned().filesTo });
  });

  it("leaves how it was paid to the admin when the bank doesn't say", () => {
    expect(untyped({ booking: null })).toMatchObject({ paidBy: null, purchasedFrom: "Example Bakery" });
  });

  it("asks where nothing says that it is a payment out, and takes nothing from a booking that may be another's", () => {
    expect(untyped({ moneyIn: null, isIts: false })).toMatchObject({
      asksPayment: ASKS_PAYMENT,
      paidBy: null,
      purchasedFrom: "Example Bakery",
      purchaseDate: parseDate("14.12.2026"),
    });
    expect(untyped({ moneyIn: false, isIts: false })).toMatchObject({ asksPayment: null, paidBy: null });
  });

  it("refuses what no typing could mend, and not attendee terms that don't fit, which the admin can shorten", () => {
    expect(untyped({ line: bankLine({ amount: "€100.01" }), booking: null })).toEqual({
      ok: false,
      why: "This payment is over the €100.00 limit for a Missing Receipt Form, so the vendor's receipt is needed.",
    });
    expect(untyped(setting({ attendeeTerms: "Ann\nBen\nCara\nDan" }))).toMatchObject({
      ok: true,
      attendees: "Ann\nBen\nCara\nDan",
    });
  });
});

describe("planForm: Settings", () => {
  it.each([
    [{ legalName: "" }, "The Legal name setting is empty. Ask support to fill it in."],
    [{ formLimitCents: null }, "The Missing Receipt Form limit setting is empty. Ask support to fill it in."],
    [{ signer: null }, "The Signer setting is empty. Ask support to fill it in."],
    [{ blankForm: null }, "The Blank form setting is empty. Ask support to fill it in."],
    [
      { signer: "Łucja Example" },
      'The form can\'t print "Ł", which is in the Signer setting. Ask support to write it another way there.',
    ],
    [
      { signer: "Alexandra Example ".repeat(4) },
      "The Signer setting doesn't fit on the form's signature line. Ask support to shorten it there.",
    ],
    [
      { programName: "Program 東京" },
      'The form can\'t print "東", which is in the Program name setting. Ask support to write it another way there.',
    ],
    [
      { legalName: "Program 東京 GmbH" },
      'The form can\'t print "東", which is in the Legal name setting. Ask support to write it another way there.',
    ],
    [
      { legalName: "Example Program ".repeat(60) },
      "The Program name and Legal name settings together don't fit on the form. Ask support to shorten one of them there.",
    ],
    [
      { moneyFormat: parseMoneyFormat("1.234,56 zł")! },
      'The form can\'t print "ł", which is in the Money format setting. Ask support to write the format another way there, such as €1,234.56 or PLN 1,234.56.',
    ],
    [
      { moneyFormat: parseMoneyFormat("1234,56\u202F€")! },
      "The form can't print a special space, which is in the Money format setting. Ask support to write the format another way there, such as €1,234.56 or PLN 1,234.56.",
    ],
    [
      { moneyFormat: parseMoneyFormat("Example program money 1,234.56")! },
      "An amount in the Money format setting doesn't fit on the form. Ask support to write the format a shorter way there, such as €1,234.56.",
    ],
  ])("refuses %j, naming the setting", (o, why) => {
    expect(refused(setting(o))).toBe(why);
  });

  it("takes the legal name alone while the program has no name", () => {
    expect(planned(setting({ programName: null })).ok).toBe(true);
  });
});

describe("findBooking", () => {
  const line = bankLine();

  it("gives the one booking of the line's date and amount", () => {
    const rows = bookings({}, { amount: "-38,28" }, { date: "15.12.2026" });
    expect(findBooking(rows, line)).toBe(rows[0]);
  });

  it("gives none when there are none, or several: twins, or a payment and its refund", () => {
    expect(findBooking([], line)).toBeNull();
    expect(findBooking(bookings({ amount: "-38,28" }), line)).toBeNull();
    expect(findBooking(bookings({}, {}), line)).toBeNull();
    expect(findBooking(bookings({}, { amount: "38,27" }), line)).toBeNull();
  });

  it("goes by the date it was booked, not the day the card was used", () => {
    expect(findBooking(bookings({}), bankLine({ date: "11.12.2026" }))).toBeNull();
  });

  it("gives a refund's own booking for a line that shows money in, and never a payment out", () => {
    const moneyIn = bankLine({ amount: cell("+€38.27", { numberValue: 38.27 }) });
    const rows = bookings({}, { amount: "38,27" });
    expect(findBooking(rows, moneyIn)).toBe(rows[1]);
    expect(findBooking(rows.slice(0, 1), moneyIn)).toBeNull();
  });

  it("gives none for a line whose date or amount can't be read", () => {
    const zero = bookings({ amount: "0,00" });
    expect(findBooking(zero, bankLine({ amount: "five" }))).toBeNull();
    expect(findBooking(bookings({}), bankLine({ date: "sometime" }))).toBeNull();
  });
});

describe("planForm and the builder agree", () => {
  // Whatever is typed or set, a planned form is printed, and one the builder can't print is refused before a PDF is made.
  const PLAIN = ["Bread", "rolls", "Bäckerei", "€3", "…", "12 x", "Donaudampfschifffahrtsgesellschaft"];
  const ODD = ["☕", "Łódź", "Donaudampfschifffahrt".repeat(4)];

  it("never plans a form that can't be printed", async () => {
    const plans: ReturnType<typeof planForm>[] = [];
    forAll(
      { seed: 486, runs: 400 },
      (g) => {
        const word = () => (g.bool(0.01) ? g.pick(ODD) : g.pick(PLAIN));
        const text = (max: number, breaks = 0.05) =>
          g.array(0, max, () => word() + (g.bool(breaks) ? "\n" : " ")).join("");
        return {
          vendor: `Example ${g.bool(0.3) ? text(10, 0) : ""}`,
          recipient: `EXAMPLE ${text(10, 0)}`,
          items: `Rolls ${text(35)}`,
          purpose: `Breakfast ${text(35)}`,
          attendees: text(8),
          signer: `Alex ${g.bool(0.2) ? text(4, 0) : ""}`.trim(),
        };
      },
      ({ vendor, recipient, items, purpose, attendees, signer }) => {
        const o = { line: bankLine({ vendor }), booking: booking({ recipient }), ...setting({ signer }) };
        plans.push(planForm(request({ ...o, typed: { items, purpose, attendees } })));
      },
    );
    const ok = plans.filter((p) => p.ok);
    expect(ok.length).toBeGreaterThan(40);
    expect(plans.length - ok.length).toBeGreaterThan(40);
    const blank = await PDFDocument.create();
    blank.addPage([612, 792]);
    const bytes = await blank.save();
    for (const p of ok) {
      await expect(buildMdrPdf(p.form, bytes, PNG, { program: PROGRAM, day: TODAY })).resolves.toBeDefined();
    }
  });

  it("refuses exactly the characters the font hasn't got", async () => {
    const font = await (await PDFDocument.create()).embedFont(StandardFonts.Helvetica);
    const inFont = new Set(font.getCharacterSet());
    const wrong: number[] = [];
    for (let code = 0x21; code < 0x2800; code += 3) {
      const c = String.fromCodePoint(code);
      // Every kind of space is made plain, what shows nothing goes, and a few code points stand for another character.
      if (/[\s\p{Cc}\p{Default_Ignorable_Code_Point}]/u.test(c) || c.normalize("NFC") !== c) continue;
      if (planForm(request(typing({ items: `x${c}x` }))).ok !== inFont.has(code)) wrong.push(code);
    }
    expect(wrong).toEqual([]);
  });
});

describe.skipIf(!hasBlankForm)("a planned form on the organisation's form", () => {
  it("prints every value, and is written to FORM_PDF_DIR to look at when that is set", async () => {
    const { form } = planned(typing({ items: "Bread rolls and cakes\nCoffee and tea\nPaper cups" }));
    const pdf = await buildMdrPdf(form, Uint8Array.from(readFileSync(BLANK_FORM)), PNG, {
      program: PROGRAM,
      day: TODAY,
    });
    const texts = (await pageTexts(pdf)).map((t) => t.text);
    expect(texts).toEqual(
      expect.arrayContaining(["December 11th, 2026", "€38.27", "Paper cups", "Example group", "Alex Example"]),
    );
    const dir = process.env.FORM_PDF_DIR;
    if (!dir) return;
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "made-up-form.pdf"), pdf);
  });
});
