// Door 3. A change here needs support's go and a Merge Danger line.
//
// Pins the Import ledger's format: the fingerprint of one synthetic row, the tab's name and header, and the
// cells of a ledger line and of a new ledger's first rows. Overlapping imports find the rows already in by
// fingerprint, so a fingerprint that changed would import every row of the next export a second time.

import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { scrubBankIds } from "../src/shared/bank-ids";
import type { BankRow } from "../src/tools/import-bank-statement/bank-format";
import {
  fingerprint,
  LEDGER_HEADER,
  LEDGER_TAB,
  ledgerCreationRows,
  ledgerRowCells,
} from "../src/tools/import-bank-statement/ledger";

/** Synthetic: DE00 is no real check digit pair. */
const ACCOUNT = "DE00123456780000000000";

const ROW: BankRow = {
  line: 2,
  fileIndex: 0,
  bookingDate: { year: 2026, month: 10, day: 5 },
  amountCents: -2450,
  kind: "card",
  counterparty: "Example Shop",
  bankCategory: null,
  purpose: null,
  sepaReference: null,
  amazonOrderIds: [],
  foreign: null,
  foreignNotRead: false,
  exchange: null,
  cashFeeCents: null,
  identityText: "Example Shop card payment 05.10.2026",
  purchasedAt: { date: { year: 2026, month: 10, day: 3 }, time: "12:34:56" },
};

/** sha256 of the pipe-joined string below, pasted. It holds no run of eight digits, so no scrub touches it. */
const PINNED = "450f5083f9cd3e206e622c34940c3a81b320e7e9622c98ad97e4da4019019b79";

/** format | account | DD.MM.YYYY | amount in cents | booking text without whitespace. */
const DOCUMENTED = "commerzbank|DE00123456780000000000|05.10.2026|-2450|ExampleShopcardpayment05.10.2026";

describe("the Import ledger's fingerprint", () => {
  it("is the pinned value for a fixed synthetic row", () => {
    expect(fingerprint("commerzbank", ACCOUNT, ROW)).toBe(PINNED);
  });

  it("is the SHA-256 of the documented pipe-joined string, rebuilt here", () => {
    expect(createHash("sha256").update(DOCUMENTED).digest("hex")).toBe(PINNED);
  });

  it("ignores whitespace in the booking text and nothing else of the row", () => {
    const spaced = { ...ROW, identityText: " Example  Shop\tcard payment\n05.10.2026 " };
    const otherFields: BankRow = {
      ...ROW,
      line: 9,
      fileIndex: 7,
      kind: "transfer",
      counterparty: "Example Books",
      bankCategory: "Shopping",
      purpose: "Order 1",
      purchasedAt: null,
    };
    expect(fingerprint("commerzbank", ACCOUNT, spaced)).toBe(PINNED);
    expect(fingerprint("commerzbank", ACCOUNT, otherFields)).toBe(PINNED);
  });

  it("holds no run of eight or more digits, so the scrub leaves the pasted value whole", () => {
    expect(PINNED).not.toMatch(/\d{8}/);
    expect(scrubBankIds(PINNED)).toBe(PINNED);
  });
});

describe("the Import ledger tab", () => {
  it("is named Import ledger, with its eight columns in order", () => {
    expect(LEDGER_TAB).toBe("Import ledger");
    expect([...LEDGER_HEADER]).toEqual([
      "Fingerprint",
      "Booking date",
      "Amount",
      "Vendor",
      "Tab",
      "Imported at",
      "Source",
      "Purchased",
    ]);
  });

  it("writes a line's cells with their value types: text as strings, the amount as euros with the bank's sign", () => {
    const cells = ledgerRowCells({
      fingerprint: PINNED,
      row: ROW,
      vendor: "Example Shop",
      tab: "(10) October 2026",
      importedAt: new Date("2026-10-06T09:15:00.000Z"),
      source: "DE…0000_EUR_06-10-2026_0915.csv",
    });
    expect(cells).toEqual([
      { userEnteredValue: { stringValue: PINNED } },
      { userEnteredValue: { stringValue: "05.10.2026" } },
      { userEnteredValue: { numberValue: -24.5 } },
      { userEnteredValue: { stringValue: "Example Shop" } },
      { userEnteredValue: { stringValue: "(10) October 2026" } },
      { userEnteredValue: { stringValue: "2026-10-06T09:15:00.000Z" } },
      { userEnteredValue: { stringValue: "DE…0000_EUR_06-10-2026_0915.csv" } },
      { userEnteredValue: { stringValue: "03.10.2026 12:34:56" } },
    ]);
  });

  it("leaves an empty text cell with no value at all", () => {
    const cells = ledgerRowCells({
      fingerprint: PINNED,
      row: { ...ROW, purchasedAt: null },
      vendor: "",
      tab: "(10) October 2026",
      importedAt: new Date("2026-10-06T09:15:00.000Z"),
      source: "DE…0000_EUR_06-10-2026_0915.csv",
    });
    expect(cells[3]).toEqual({});
    expect(cells[7]).toEqual({});
  });

  it("starts a new ledger with the start date, the masked account, a blank row and the header, all as strings", () => {
    const text = (s: string) => ({ userEnteredValue: { stringValue: s } });
    expect(ledgerCreationRows({ year: 2026, month: 10, day: 1 }, ACCOUNT)).toEqual([
      { values: [text("Imports start"), text("01.10.2026")] },
      { values: [text("Account"), text("…0000")] },
      { values: [] },
      { values: LEDGER_HEADER.map(text) },
    ]);
  });
});
