// Made-up receipts as GET /api/scans and GET /api/scans/:id give them, for the tests of the Receipts screen.

import type { FilingOffer, PossibleReceiptLine, ScanDetail, WaitingReceipt } from "../../src/app/api";

export const OFFER: FilingOffer = {
  mark: "mark-1",
  filesTo: { folder: "(10) October 2026 Receipts", name: "Example Bakery_€13.40_05.10.2026.pdf" },
  reads: { vendor: "Example Bakery", total: "€13.40", date: "05.10.2026", paidBy: "card", kind: "receipt" },
  note: null,
  differs: null,
  needs: null,
};

export function bankLine(vendor: string, over: Partial<PossibleReceiptLine> = {}): PossibleReceiptLine {
  return {
    year: 2026,
    key: `key ${vendor}`,
    name: `${vendor}, 05.10.2026, €13.40`,
    vendor,
    date: "05.10.2026",
    amount: "€13.40",
    month: "October 2026",
    taken: null,
    takenBy: null,
    on: ["amount", "date", "vendor"],
    foundBy: "The amount, the date and the vendor are on the receipt.",
    receiptSays: null,
    suggested: true,
    file: OFFER,
    ...over,
  };
}

/** The bank took more than the receipt says. */
export const withTip = (vendor: string): PossibleReceiptLine =>
  bankLine(vendor, {
    receiptSays: "€12.00",
    file: {
      ...OFFER,
      differs: { tipOffered: true },
      needs: { field: "reason", why: "Choose why the amounts differ: Tip or Other." },
    },
  });

/** A receipt with one suggested bank line. Its file ID is the vendor's name. */
export function scan(vendor: string, over: Partial<ScanDetail> = {}): ScanDetail {
  return {
    id: vendor,
    pages: 1,
    files: [vendor],
    state: "open",
    where: "Receipts inbox",
    what: null,
    fields: null,
    readBy: null,
    reason: null,
    check: null,
    on: null,
    finish: null,
    aside: null,
    bank: { says: null, lines: [bankLine(vendor)] },
    ...over,
  };
}

/** A receipt that is on its line, with the rest of filing it to do. */
export function halfFiled(vendor: string, over: Partial<FilingOffer> = {}): ScanDetail {
  const { year, key, name, date, amount, month } = bankLine(vendor);
  const taken = "It has a receipt already.";
  return scan(vendor, {
    state: "filed",
    on: { year, key, name, vendor, date, amount, month, taken, takenBy: vendor },
    finish: { ...OFFER, mark: "mark-rest", ...over },
    bank: null,
  });
}

export const waits = (vendor: string, over: Partial<WaitingReceipt> = {}): WaitingReceipt => ({
  scan: vendor,
  item: `item ${vendor}`,
  what: `${vendor}, 05.10.2026, €13.40`,
  group: "suggested",
  isOlder: false,
  ...over,
});
