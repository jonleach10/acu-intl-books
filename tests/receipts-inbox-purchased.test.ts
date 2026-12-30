import { describe, expect, it } from "vitest";
import type { LedgerRow } from "../src/tools/import-bank-statement/ledger";
import { purchaseClashes, purchaseDates, rowKey } from "../src/tools/receipts-inbox/purchased";
import type { InboxSheetRow } from "../src/tools/receipts-inbox/rows";

const JUNE = "(6) June 2026";

let nextRow = 1;
function row(o: Partial<InboxSheetRow> = {}): InboxSheetRow {
  return {
    tab: JUNE,
    rowIndex: nextRow++,
    date: { year: 2026, month: 6, day: 8 },
    dateText: "08.06.2026",
    amountCents: 2560,
    amountText: "€25.60",
    vendor: "Lieferix",
    category: "Shared meals",
    hasReceipt: false,
    receiptFileId: null,
    receiptCol: 5,
    ...o,
  };
}

/** A ledger row for a debit booked on 08.06.2026; the ledger keeps the sign, the month tab doesn't. */
function ledger(o: Partial<LedgerRow> = {}): LedgerRow {
  return {
    fingerprint: "f",
    bookingDate: { year: 2026, month: 6, day: 8 },
    amountCents: -2560,
    tab: JUNE,
    vendor: "Lieferix",
    purchased: { date: { year: 2026, month: 6, day: 6 }, time: "13:15:00" },
    ...o,
  };
}

describe("purchaseDates", () => {
  it("gives a row the Purchased of the one ledger row with its tab, booking date, amount and vendor", () => {
    const r = row();
    expect(purchaseDates([ledger()], [r]).get(rowKey(r))).toEqual({
      date: { year: 2026, month: 6, day: 6 },
      time: "13:15:00",
    });
  });

  it("gives nothing when the tab, booking date, amount or vendor differ", () => {
    const r = row();
    const others = [
      ledger({ tab: "(7) July 2026" }),
      ledger({ bookingDate: { year: 2026, month: 6, day: 9 } }),
      ledger({ amountCents: -2561 }),
      ledger({ vendor: "Kaufmuster" }),
    ];
    expect(purchaseDates(others, [r]).size).toBe(0);
  });

  it("fills every row of a key whose ledger rows all agree on Purchased", () => {
    const a = row();
    const b = row();
    const dates = purchaseDates([ledger(), ledger()], [a, b]);
    expect(dates.get(rowKey(a))).toMatchObject({ time: "13:15:00" });
    expect(dates.get(rowKey(b))).toMatchObject({ time: "13:15:00" });
  });

  it("gives nothing when two ledger rows of one key clash on Purchased", () => {
    const r = row();
    const clash = [ledger(), ledger({ purchased: { date: { year: 2026, month: 6, day: 7 }, time: "09:00:00" } })];
    expect(purchaseDates(clash, [r]).size).toBe(0);
  });

  it("gives nothing when a ledger row of the key has no Purchased", () => {
    const r = row();
    expect(purchaseDates([ledger({ purchased: null })], [r]).size).toBe(0);
    expect(purchaseDates([ledger(), ledger({ purchased: null })], [r]).size).toBe(0);
  });

  it("gives nothing when the ledger row lacks a booking date, an amount or a vendor", () => {
    const r = row();
    const broken = [ledger({ bookingDate: null }), ledger({ amountCents: null }), ledger({ vendor: "" })];
    expect(purchaseDates(broken, [r]).size).toBe(0);
  });

  it("matches the vendor whatever its case and outer spaces, and skips a row with no date", () => {
    const r = row({ vendor: "LIEFERIX " });
    expect(purchaseDates([ledger()], [r]).get(rowKey(r))).toBeDefined();
    expect(purchaseDates([ledger()], [row({ date: null })]).size).toBe(0);
  });
});

describe("purchaseClashes", () => {
  const sunday = { date: { year: 2026, month: 6, day: 7 }, time: "09:00:00" };

  it("names a row whose ledger rows carry different Purchased values", () => {
    const r = row();
    expect(purchaseClashes([ledger(), ledger({ purchased: sunday })], [r]).has(rowKey(r))).toBe(true);
  });

  it("names a row whose ledger rows have one Purchased filled and one blank", () => {
    const r = row();
    expect(purchaseClashes([ledger(), ledger({ purchased: null })], [r]).has(rowKey(r))).toBe(true);
  });

  it("names no row whose ledger rows agree, are all blank, or are missing", () => {
    const r = row();
    expect(purchaseClashes([ledger(), ledger()], [r]).size).toBe(0);
    expect(purchaseClashes([ledger({ purchased: null }), ledger({ purchased: null })], [r]).size).toBe(0);
    expect(purchaseClashes([], [r]).size).toBe(0);
    expect(
      purchaseClashes([ledger({ vendor: "Kaufmuster" }), ledger({ vendor: "Kaufmuster", purchased: sunday })], [r])
        .size,
    ).toBe(0);
  });
});
