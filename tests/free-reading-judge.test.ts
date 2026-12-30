import { describe, expect, it } from "vitest";
import { type CalendarDate, parseDate } from "../src/shared/dates";
import {
  judgeFreeReading,
  type FreeContext,
  type SureReading,
  UNSURE,
  type Unsure,
} from "../src/shared/reading/free/judge";
import type { FreeParse, ParseDoubt } from "../src/shared/reading/free/parse";
import { FREE_READING_NOTES, toRawReading } from "../src/shared/reading/free/reading";
import { parseAliasTable } from "../src/tools/import-bank-statement/aliases";
import type { InboxRow, ReadReceipt } from "../src/tools/receipts-inbox/match";
import { validateManifest } from "../src/tools/receipts-inbox/manifest";

// Synthetic data only. That a sure reading's row is the row `file` files it on is in free-reading-reader.test.ts.
const JUNE = "(6) June 2026";
const rules = parseAliasTable({
  vendors: [
    { match: "KAUFMUSTER", vendor: "Kaufmuster" },
    { match: "MUSTER CAFE", vendor: "Muster Café" },
    { match: "FIKTIV STROM", vendor: "Fiktiv Strom" },
  ],
  credits: [],
  creditDefault: "PAYMENT",
});

const date = (text: string): CalendarDate => parseDate(text);

/** A parse that is sure against `kaufRow` alone. */
const SURE: FreeParse = {
  totals: [2560],
  dates: [date("07.06.2026")],
  vendors: ["Kaufmuster"],
  cards: [],
  personalCard: false,
  paidBy: "card",
  kind: "receipt",
  doubts: [],
};
const READING: SureReading = { vendor: "Kaufmuster", amountCents: 2560, date: date("07.06.2026"), card: null };

function row(rowIndex: number, over: Partial<InboxRow> = {}): InboxRow {
  return {
    tab: JUNE,
    rowIndex,
    date: date("08.06.2026"),
    amountCents: 2560,
    vendor: "Kaufmuster",
    category: "Groceries",
    ...over,
  };
}
const kaufRow = row(1);

/** Another scan's reading, of the same purchase unless it says otherwise. */
const waiting = (over: Partial<ReadReceipt> = {}): ReadReceipt => ({
  id: "other",
  vendor: "Kaufmuster",
  amountCents: 2560,
  date: date("07.06.2026"),
  kind: "receipt",
  target: null,
  personal: false,
  paidBy: "card",
  ...over,
});

const context = (over: Partial<FreeContext> = {}): FreeContext => ({
  rows: [kaufRow],
  closedRows: [],
  pending: [],
  purchased: () => date("07.06.2026"),
  rules,
  ...over,
});
const why = (parse: Partial<FreeParse>, over: Partial<FreeContext> = {}): Unsure | "sure" => {
  const outcome = judgeFreeReading({ ...SURE, ...parse }, context(over));
  return outcome.sure ? "sure" : outcome.why;
};

describe("judgeFreeReading: sure", () => {
  it("a purchase by card whose bank line has its vendor, total and day is sure, on that row", () => {
    expect(judgeFreeReading(SURE, context())).toEqual({ sure: true, reading: READING, row: kaufRow });
  });

  it("two rows of one amount, only one the vendor's, gives sure on the vendor's", () => {
    const cafe = row(1, { vendor: "Muster Café" });
    const kauf = row(2, { vendor: "KAUFMUSTER MUSTERSTADT" });
    expect(judgeFreeReading(SURE, context({ rows: [cafe, kauf] }))).toMatchObject({ sure: true, row: kauf });
  });

  it("is the same whatever the document calls itself, once it was paid by card", () => {
    expect(judgeFreeReading({ ...SURE, kind: "invoice" }, context())).toEqual(judgeFreeReading(SURE, context()));
    // A payment weeks later is outside a receipt's window, so an invoice's number never reaches it.
    expect(why({ kind: "invoice" }, { rows: [row(1, { date: date("21.07.2026") })] })).toBe("no-row");
  });

  it("keeps the card's last four when exactly one was shown", () => {
    expect(judgeFreeReading({ ...SURE, cards: ["1234"] }, context())).toMatchObject({ reading: { card: "1234" } });
    expect(judgeFreeReading({ ...SURE, cards: ["1234", "5678"] }, context())).toMatchObject({
      reading: { card: null },
    });
  });

  it("a pending reading on another row doesn't stop it", () => {
    const cafe = row(2, { vendor: "Muster Café", amountCents: 990 });
    const pending = [waiting({ vendor: "Muster Café", amountCents: 990 })];
    expect(why({}, { rows: [kaufRow, cafe], pending })).toBe("sure");
  });
});

describe("judgeFreeReading: each reason alone", () => {
  it.each<[string, Partial<FreeParse>, Partial<FreeContext>, Unsure]>([
    ["no total", { totals: [] }, {}, "no-total"],
    ["two totals", { totals: [2560, 2600] }, {}, "several-totals"],
    ["no date", { dates: [] }, {}, "no-date"],
    ["two dates", { dates: [date("07.06.2026"), date("06.06.2026")] }, {}, "several-dates"],
    ["no vendor rule named", { vendors: [] }, {}, "no-vendor"],
    ["two vendor rules named", { vendors: ["Kaufmuster", "Muster Café"] }, {}, "several-vendors"],
    ["a vendor with a slash, which a reading can't store", { vendors: ["Kauf/Muster"] }, {}, "no-vendor"],
    ["a vendor with an underscore, which a reading can't store", { vendors: ["Kauf_Muster"] }, {}, "no-vendor"],
    ["paid in cash", { paidBy: "cash" }, {}, "cash"],
    ["a personal card", { personalCard: true, cards: ["0007"] }, {}, "personal-card"],
    ["paid by transfer", { paidBy: "transfer" }, {}, "not-by-card"],
    ["an invoice that names no way to pay", { kind: "invoice", paidBy: null }, {}, "not-by-card"],
    ["a receipt that names no way to pay, or two", { paidBy: null }, {}, "not-by-card"],
    ["no open row", {}, { rows: [] }, "no-row"],
    [
      "two rows of the amount, neither the vendor's",
      {},
      { rows: [row(1, { vendor: "Muster Café" }), row(2, { vendor: "Fiktiv Strom" })] },
      "several-rows",
    ],
    ["two rows of the amount, both the vendor's", {}, { rows: [row(1), row(2)] }, "several-rows"],
    ["one row of the amount, another vendor's", {}, { rows: [row(1, { vendor: "Muster Café" })] }, "vendor-not-row's"],
    // "T&E" is "te" once stripped, which "Muster Café" holds.
    [
      "a row whose vendor only shares letters with the receipt's",
      { vendors: ["Muster Café"] },
      { rows: [row(1, { vendor: "T&E" })] },
      "vendor-not-row's",
    ],
    ["the bank says another day", {}, { purchased: () => date("06.06.2026") }, "date-unconfirmed"],
    ["the bank doesn't say the day", {}, { purchased: () => null }, "date-unconfirmed"],
  ])("%s", (_, parse, over, expected) => {
    expect(why(parse, over)).toBe(expected);
  });

  it.each<ParseDoubt>(["refund", "other-currency", "total-unclear", "date-unclear", "vendor-unclear"])(
    "%s: the parse's doubt is the reason, with no reading, whether or not a bank line fits",
    (doubt) => {
      expect(UNSURE).toContain(doubt);
      for (const rows of [[kaufRow], []])
        expect(judgeFreeReading({ ...SURE, doubts: [doubt] }, context({ rows }))).toEqual({ sure: false, why: doubt });
    },
  );
});

describe("judgeFreeReading: the first condition that fails is the reason", () => {
  it.each<[Partial<FreeParse>, Unsure]>([
    [{ totals: [], doubts: ["refund", "other-currency"] }, "refund"],
    [{ totals: [], doubts: ["other-currency"] }, "other-currency"],
    [{ totals: [], dates: [], vendors: [], paidBy: "cash", personalCard: true }, "no-total"],
    [{ dates: [], vendors: [], paidBy: "cash", personalCard: true }, "no-date"],
    [{ vendors: [], paidBy: "cash", personalCard: true }, "no-vendor"],
    [{ paidBy: "cash", personalCard: true }, "cash"],
    [{ paidBy: "transfer", personalCard: true }, "personal-card"],
    // Said of an invoice only once its three values were each found, and before any finer doubt.
    [{ paidBy: "transfer", doubts: ["total-unclear", "vendor-unclear"] }, "not-by-card"],
  ])("%j gives %s", (parse, expected) => {
    expect(why(parse, { rows: [] })).toBe(expected);
  });
});

describe("judgeFreeReading: the filing rule decides the row", () => {
  it("a pending reading on the same row makes it unsure", () => {
    expect(why({}, { pending: [waiting()] })).toBe("several-rows");
  });

  it("a row a pending reading named isn't free for it", () => {
    expect(why({}, { pending: [waiting({ target: { tab: JUNE, row: 2 } })] })).toBe("no-row");
  });

  it("a targetOnly row is never chosen", () => {
    expect(why({}, { rows: [row(1, { targetOnly: "amazon" })] })).toBe("no-row");
    expect(why({}, { rows: [row(1, { targetOnly: "money-in" })] })).toBe("no-row");
  });

  it("a receipt 6 days before its row has no row", () => {
    expect(why({}, { rows: [row(1, { date: date("13.06.2026") })] })).toBe("no-row");
  });

  it("a receipt for less than the vendor's row (a tip?) has no row", () => {
    expect(why({}, { rows: [row(1, { amountCents: 2700 })] })).toBe("no-row");
  });

  it("no row yet: a payment by card comes with its reading, and an invoice doesn't, since no bank line can confirm it", () => {
    expect(judgeFreeReading(SURE, context({ rows: [] }))).toEqual({ sure: false, why: "no-row", reading: READING });
    expect(judgeFreeReading({ ...SURE, paidBy: "transfer" }, context({ rows: [] }))).toEqual({
      sure: false,
      why: "not-by-card",
    });
  });
});

describe("judgeFreeReading: another payment it could be", () => {
  const cases: [string, Partial<InboxRow>, Unsure | "sure"][] = [
    ["the same amount in the same days", {}, "several-rows"],
    ["the same amount months away", { date: date("08.01.2026") }, "several-rows"],
    ["one digit apart in the same days", { amountCents: 2960 }, "several-rows"],
    ["a leading digit more", { amountCents: 12560 }, "several-rows"],
    ["a quarter more in the same days, for a tip the bill doesn't show", { amountCents: 3200 }, "several-rows"],
    ["over a quarter more", { amountCents: 3201 }, "sure"],
    ["a quarter more, months away", { amountCents: 3200, date: date("08.01.2026") }, "sure"],
    ["two digits apart, each misread another way", { amountCents: 7960 }, "sure"],
    ["one digit apart, months away", { amountCents: 2960, date: date("08.01.2026") }, "sure"],
    ["several digits apart", { amountCents: 1375 }, "sure"],
    ["the same amount, another vendor's", { vendor: "Muster Café", date: date("08.01.2026") }, "sure"],
  ];

  it.each(cases)("still open: %s", (_, over, expected) => {
    expect(why({}, { rows: [kaufRow, row(2, over)] })).toBe(expected);
  });

  it.each(cases)("with its receipt already: %s", (_, over, expected) => {
    expect(why({}, { closedRows: [row(2, over)] })).toBe(expected);
  });

  // A quarter more than 25,50 is 31,875: 31,87 is under it and 31,88 over it, however a sum is rounded.
  it.each([
    [3187, "several-rows"],
    [3188, "sure"],
  ])("a quarter of a bill that isn't whole cents is never rounded up: %i is %s", (amountCents, expected) => {
    const rows = [row(1, { amountCents: 2550 }), row(2, { amountCents })];
    expect(why({ totals: [2550] }, { rows })).toBe(expected);
  });

  it("each copy of one digit misread the same way: 33,50 for 88,50", () => {
    const rows = [row(1, { amountCents: 3350 }), row(2, { amountCents: 8850 })];
    expect(why({ totals: [3350] }, { rows })).toBe("several-rows");
  });

  it("money back from the vendor:the scan may be the refund's slip", () => {
    expect(why({}, { closedRows: [row(2, { targetOnly: "money-in" })] })).toBe("several-rows");
  });

  it("one with its receipt already counts with no open row too, so no reading is kept waiting for a second one", () => {
    expect(judgeFreeReading(SURE, context({ rows: [], closedRows: [kaufRow] }))).toEqual({
      sure: false,
      why: "several-rows",
    });
  });
});

describe("toRawReading", () => {
  it("stores the reading in today's shape, with the fixed phrase for its text layer", () => {
    const read = toRawReading({ ...READING, card: "1234" }, "text-layer");
    expect(read).toEqual({
      vendor: "Kaufmuster",
      amount: "€25.60",
      date: "07.06.2026",
      kind: "receipt",
      paidBy: "card",
      card: "1234",
      note: "Read from its own text",
    });
    const entry = { fileId: "f1", driveName: "Scan f1.pdf", md5: "m1", localPath: "downloads/f1.pdf", status: "new" };
    expect(validateManifest({ entries: [{ ...entry, read }] }).entries[0]!.read).toEqual(read);
  });

  it("names Drive's OCR text when the text came from there, and leaves card out when there's none", () => {
    const raw = toRawReading(READING, "ocr");
    expect(raw.note).toBe("Read from Drive's OCR text");
    expect("card" in raw).toBe(false);
  });

  it("its note is one of the two fixed phrases", () => {
    expect(Object.values(FREE_READING_NOTES).sort()).toEqual(["Read from Drive's OCR text", "Read from its own text"]);
  });
});
