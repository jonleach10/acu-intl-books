import { describe, expect, it } from "vitest";
import type { CalendarDate } from "../src/shared/dates";
import { DATE_FORMATS, formatDateIn, parseMoneyFormat } from "../src/shared/program-format";
import {
  formFromParse,
  formFromReading,
  READING_FIELDS,
  readingFromForm,
  TYPED_READING_NOTE,
  type FormResult,
  type ReadingField,
  type ReadingForm,
  type ShowFormat,
} from "../src/shared/reading/correct/form";
import type { FreeParse } from "../src/shared/reading/free/parse";
import { readingOf, validateManifest, type Reading } from "../src/tools/receipts-inbox/manifest";

// Synthetic data only.
const TODAY: CalendarDate = { year: 2026, month: 11, day: 19 };
const EURO: ShowFormat = { moneyFormat: parseMoneyFormat("€1,234.56")!, dateFormat: "DD.MM.YYYY" };
const GERMAN_ISO: ShowFormat = { moneyFormat: parseMoneyFormat("1.234,56 €")!, dateFormat: "YYYY-MM-DD" };

const GOOD: ReadingForm = {
  vendor: "Muster Café",
  total: "€25.60",
  date: "07.11.2026",
  paidBy: "card",
  card: "0007",
  kind: "receipt",
};

function errorsOf(result: FormResult): Partial<Record<ReadingField, string>> {
  if (result.ok) throw new Error("expected the form to be refused");
  return result.errors;
}
const refuse = (over: Partial<ReadingForm>, format: ShowFormat = EURO): Partial<Record<ReadingField, string>> =>
  errorsOf(readingFromForm({ ...GOOD, ...over }, format, TODAY));
function accept(over: Partial<ReadingForm> = {}, format: ShowFormat = EURO): Extract<FormResult, { ok: true }> {
  const result = readingFromForm({ ...GOOD, ...over }, format, TODAY);
  if (!result.ok) throw new Error(`refused: ${JSON.stringify(result.errors)}`);
  return result;
}

describe("readingFromForm: a good form", () => {
  it("gives the reading in the manifest's storage form, with the fixed note", () => {
    const { raw, reading } = accept();
    expect(raw).toEqual({
      vendor: "Muster Café",
      amount: "€25.60",
      date: "07.11.2026",
      kind: "receipt",
      paidBy: "card",
      card: "0007",
      note: TYPED_READING_NOTE,
    });
    expect(reading).toEqual({
      vendor: "Muster Café",
      amountCents: 2560,
      date: { year: 2026, month: 11, day: 7 },
      kind: "receipt",
      paidBy: "card",
      note: TYPED_READING_NOTE,
      card: "0007",
    });
  });

  it("trims the vendor", () => {
    expect(accept({ vendor: "  Muster Café " }).raw.vendor).toBe("Muster Café");
  });

  it("leaves card out when the field is empty", () => {
    const { raw, reading } = accept({ card: "" });
    expect("card" in raw).toBe(false);
    expect(reading.card).toBeNull();
  });

  it("its note is the fixed phrase, never the admin's words", () => {
    expect(TYPED_READING_NOTE).toBe("Typed by the admin");
  });

  it("takes today as the date", () => {
    expect(accept({ date: "19.11.2026" }).reading.date).toEqual(TODAY);
  });

  it("stores the same cents whichever Money format the total was typed in", () => {
    expect(accept({ total: "1,234.56" }).raw.amount).toBe("€1,234.56");
    const german = accept({ total: "1.234,56", date: "2026-11-07" }, GERMAN_ISO);
    expect(german.raw.amount).toBe("€1,234.56");
    expect(german.reading.amountCents).toBe(123456);
  });

  it("stores DD.MM.YYYY whichever Date format the date was typed in", () => {
    const day: CalendarDate = { year: 2026, month: 2, day: 3 };
    for (const dateFormat of DATE_FORMATS) {
      const { raw } = accept({ date: formatDateIn(dateFormat, day) }, { ...EURO, dateFormat });
      expect(raw.date, dateFormat).toBe("03.02.2026");
    }
  });

  it("passes validateManifest in a one-entry manifest, and readingOf gives the reading back", () => {
    for (const result of [
      accept(),
      accept({ card: "", paidBy: "transfer", kind: "invoice" }),
      accept({ paidBy: "cash", card: "" }),
    ]) {
      const entry = {
        fileId: "f1",
        driveName: "Scan f1.pdf",
        md5: "m1",
        localPath: "downloads/f1.pdf",
        status: "new",
        read: result.raw,
      };
      const [validated] = validateManifest({ entries: [entry] }).entries;
      expect(validated!.read).toEqual(result.raw);
      expect(readingOf(validated!)).toEqual(result.reading);
    }
  });

  it("never gives a date validateManifest refuses: a year typed below 1000 is refused or stored valid", () => {
    // The admin types 2026 with two digits swapped: "0226".
    const result = readingFromForm({ ...GOOD, total: "€19.30", date: "18.10.0226", card: "" }, EURO, TODAY);
    if (!result.ok) return; // refused: correct
    const entry = {
      fileId: "f1",
      driveName: "Scan f1.pdf",
      md5: "m1",
      localPath: "downloads/f1.pdf",
      status: "new",
      read: result.raw,
    };
    expect(() => validateManifest({ entries: [entry] })).not.toThrow();
  });
});

describe("readingFromForm: each refusal, on its own field", () => {
  it.each<[string, Partial<ReadingForm>, ReadingField, string]>([
    ["an empty vendor", { vendor: "  " }, "vendor", "Type the vendor's name."],
    ["a vendor with a slash", { vendor: "Kauf/Muster" }, "vendor", "A vendor name can't contain / or _."],
    ["a vendor with an underscore", { vendor: "Kauf_Muster" }, "vendor", "A vendor name can't contain / or _."],
    ["an empty total", { total: "" }, "total", "Type the total as the receipt shows it, for example €1,234.56."],
    [
      "a total that isn't an amount",
      { total: "twelve" },
      "total",
      "Type the total as the receipt shows it, for example €1,234.56.",
    ],
    [
      "a total in another format",
      { total: "25,60 €" },
      "total",
      "Type the total as the receipt shows it, for example €1,234.56.",
    ],
    ["a zero total", { total: "€0.00" }, "total", "The total must be more than zero."],
    ["a negative total", { total: "-€25.60" }, "total", "The total must be more than zero."],
    ["an empty date", { date: "" }, "date", "Type the date as DD.MM.YYYY, for example 19.11.2026."],
    [
      "a date in another format",
      { date: "2026-11-07" },
      "date",
      "Type the date as DD.MM.YYYY, for example 19.11.2026.",
    ],
    [
      "a date the calendar doesn't have",
      { date: "31.02.2026" },
      "date",
      "Type the date as DD.MM.YYYY, for example 19.11.2026.",
    ],
    [
      "a year with a leading zero",
      { date: "18.10.0226" },
      "date",
      "Type the date as DD.MM.YYYY, for example 19.11.2026.",
    ],
    ["a date after today", { date: "20.11.2026" }, "date", "The date can't be after today."],
    ["no way it was paid", { paidBy: "" }, "paidBy", "Select how it was paid."],
    ["a way to pay that isn't one", { paidBy: "cheque" }, "paidBy", "Select how it was paid."],
    ["a card's last four of three digits", { card: "007" }, "card", "Type the card's last four digits."],
    ["a card's last four with a letter", { card: "00O7" }, "card", "Type the card's last four digits."],
    [
      "a card's last four paid in cash",
      { paidBy: "cash" },
      "card",
      "Only a card payment has a card's last four. Clear it, or select Card.",
    ],
    [
      "a card's last four paid by transfer",
      { paidBy: "transfer" },
      "card",
      "Only a card payment has a card's last four. Clear it, or select Card.",
    ],
    ["no document kind", { kind: "" }, "kind", "Select Receipt or Invoice."],
    ["a document kind that isn't one", { kind: "statement" }, "kind", "Select Receipt or Invoice."],
  ])("%s", (_, over, field, message) => {
    expect(refuse(over)).toEqual({ [field]: message });
  });

  it("names the example total and date in the program's own format", () => {
    expect(refuse({ total: "€25.60", date: "07.11.2026" }, GERMAN_ISO)).toEqual({
      total: "Type the total as the receipt shows it, for example 1.234,56 €.",
      date: "Type the date as YYYY-MM-DD, for example 2026-11-19.",
    });
  });

  it("gives every bad field its message at once", () => {
    expect(Object.keys(refuse({ vendor: "", total: "x", date: "x", paidBy: "", card: "1", kind: "" })).sort()).toEqual(
      [...READING_FIELDS].sort(),
    );
  });

  it("says nothing of the card when how it was paid is itself missing", () => {
    expect(refuse({ paidBy: "" })).toEqual({ paidBy: "Select how it was paid." });
  });
});

describe("readingFromForm: a vendor with bank details is refused", () => {
  const BANK = "A vendor name can't hold bank details.";

  it.each([
    ["a DE00 IBAN in one piece", "Muster Café DE00123456781234567890"],
    ["a DE00 IBAN in groups of four", "Muster Café DE00 1234 5678 1234 5678 90"],
    ["eight digits in a row", "Muster Café 12345678"],
    ["a creditor ID", "DE00ZZZ00000012345"],
  ])("%s", (_, vendor) => {
    const errors = refuse({ vendor });
    expect(errors).toEqual({ vendor: BANK });
    expect(errors.vendor).not.toMatch(/\d/);
  });

  it("keeps a vendor with a short number", () => {
    expect(accept({ vendor: "Kaufmuster 24" }).raw.vendor).toBe("Kaufmuster 24");
  });
});

describe("formFromReading", () => {
  const reading: Reading = {
    vendor: "Example Office Supplies",
    amountCents: 123456,
    date: { year: 2026, month: 10, day: 8 },
    kind: "invoice",
    paidBy: "transfer",
    note: "Read from its own text",
    card: null,
  };

  it("shows the total and date in the program's format", () => {
    expect(formFromReading(reading, GERMAN_ISO)).toEqual({
      vendor: "Example Office Supplies",
      total: "1.234,56 €",
      date: "2026-10-08",
      paidBy: "transfer",
      card: "",
      kind: "invoice",
    });
  });

  it("round-trips through readingFromForm, in a non-default format", () => {
    const withCard: Reading = { ...reading, kind: "receipt", paidBy: "card", card: "0007" };
    for (const r of [reading, withCard]) {
      const result = readingFromForm(formFromReading(r, GERMAN_ISO), GERMAN_ISO, TODAY);
      expect(result).toMatchObject({ ok: true, reading: { ...r, note: TYPED_READING_NOTE } });
    }
  });

  it("saves a stored reading paid by transfer with a card's last four unchanged, without the card", () => {
    // An invoice whose text names a card and a transfer. The admin opens the panel and saves without changing anything.
    const stored: Reading = { ...reading, card: "0042" };
    const result = readingFromForm(formFromReading(stored, EURO), EURO, TODAY);
    expect(result.ok ? {} : result.errors).toEqual({});
    expect(result).toMatchObject({ ok: true, reading: { ...stored, card: null, note: TYPED_READING_NOTE } });
  });
});

describe("formFromParse", () => {
  const PARSE: FreeParse = {
    totals: [2560],
    dates: [{ year: 2026, month: 11, day: 7 }],
    vendors: ["Kaufmuster"],
    cards: ["0007"],
    personalCard: false,
    paidBy: "card",
    kind: "receipt",
    doubts: [],
  };

  it("fills the values the parse found once each, in the program's format", () => {
    expect(formFromParse(PARSE, GERMAN_ISO)).toEqual({
      vendor: "Kaufmuster",
      total: "25,60 €",
      date: "2026-11-07",
      paidBy: "card",
      card: "0007",
      kind: "receipt",
    });
  });

  it("leaves a field empty where the parse found none or several", () => {
    const several: FreeParse = {
      ...PARSE,
      totals: [2560, 2600],
      dates: [],
      vendors: ["Kaufmuster", "Muster Café"],
      cards: ["0007", "0008"],
      paidBy: null,
      kind: "invoice",
    };
    expect(formFromParse(several, EURO)).toEqual({
      vendor: "",
      total: "",
      date: "",
      paidBy: "",
      card: "",
      kind: "invoice",
    });
  });

  it("fills the card only when it was paid by card", () => {
    expect(formFromParse({ ...PARSE, paidBy: "cash" }, EURO).card).toBe("");
    expect(formFromParse({ ...PARSE, paidBy: null }, EURO).card).toBe("");
    expect(formFromParse(PARSE, EURO).card).toBe("0007");
  });
});
