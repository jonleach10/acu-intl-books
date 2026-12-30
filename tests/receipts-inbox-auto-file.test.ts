// autoFile (#61a): matchReceipts on the open rows, then the bank's purchase date and twins, then undone pairs.
// Synthetic data only.

import { describe, expect, it } from "vitest";
import type { CalendarDate } from "../src/shared/dates";
import { parseAliasTable } from "../src/tools/import-bank-statement/aliases";
import type { LedgerRow } from "../src/tools/import-bank-statement/ledger";
import { autoFile, type AutoFileReceipt, undoneKey } from "../src/tools/receipts-inbox/auto-file";
import { type InboxRow, matchReceipts } from "../src/tools/receipts-inbox/match";
import { type InboxSheetRow, targetRows } from "../src/tools/receipts-inbox/rows";

const JUNE = "(6) June 2026";
const aliases = parseAliasTable({ vendors: [], credits: [], creditDefault: "PAYMENT" });

const june = (day: number): CalendarDate => ({ year: 2026, month: 6, day });
const text = (d: CalendarDate) => `${String(d.day).padStart(2, "0")}.06.2026`;

function row(rowIndex: number, o: Partial<InboxSheetRow> = {}): InboxSheetRow {
  const date = o.date ?? june(8);
  return {
    tab: JUNE,
    rowIndex,
    date,
    dateText: date ? text(date) : "",
    amountCents: 1850,
    amountText: "€18.50",
    vendor: "Muster Café",
    category: "Shared meals",
    hasReceipt: false,
    receiptFileId: null,
    receiptCol: 5,
    ...o,
  };
}

function receipt(id: string, o: Partial<AutoFileReceipt> = {}): AutoFileReceipt {
  return {
    id,
    name: `Scan ${id}.pdf`,
    vendor: "Muster Café",
    amountCents: 1850,
    date: june(6),
    kind: "receipt",
    target: null,
    personal: false,
    paidBy: "card",
    ...o,
  };
}

/** The ledger row a card payment of `r` leaves: booked on its date, bought on `bought`. */
function bought(r: InboxSheetRow, day: CalendarDate | null): LedgerRow {
  return {
    fingerprint: `f${r.rowIndex}`,
    bookingDate: r.date,
    amountCents: -r.amountCents,
    tab: r.tab,
    vendor: r.vendor,
    purchased: day ? { date: day, time: "12:00:00" } : null,
  };
}

const NONE = { ledger: null, undone: new Set<string>() };

describe("autoFile: the bank's purchase date", () => {
  it("files on the one row of the vendor and amount bought on the receipt's date", () => {
    const a = row(1, { date: june(8) });
    const b = row(2, { date: june(9) });
    const ledger = [bought(a, june(6)), bought(b, june(7))];
    const [d] = autoFile([receipt("r1")], [a, b], aliases, { ledger, undone: new Set() });
    expect(d).toMatchObject({ status: "matched", row: a, how: "purchase-date" });
  });

  it("leaves the tie to a person when a candidate row has no purchase date", () => {
    const a = row(1, { date: june(8) });
    const b = row(2, { date: june(9) });
    const [d] = autoFile([receipt("r1")], [a, b], aliases, { ledger: [bought(a, june(6))], undone: new Set() });
    expect(d).toMatchObject({ status: "needs-you", reason: "ambiguous" });
  });

  it("never uses it for an invoice", () => {
    const a = row(1, { date: june(8) });
    const b = row(2, { date: june(9) });
    const ledger = [bought(a, june(6)), bought(b, june(7))];
    const [d] = autoFile([receipt("r1", { kind: "invoice" })], [a, b], aliases, { ledger, undone: new Set() });
    expect(d).toMatchObject({ status: "needs-you", reason: "ambiguous" });
  });

  it("is off with no ledger", () => {
    const a = row(1, { date: june(8) });
    const b = row(2, { date: june(9) });
    expect(autoFile([receipt("r1")], [a, b], aliases, NONE)[0]).toMatchObject({
      status: "needs-you",
      reason: "ambiguous",
    });
  });

  it("leaves two receipts whose purchase date picks the same row to a person", () => {
    const a = row(1, { date: june(8) });
    const b = row(2, { date: june(9) });
    const ledger = [bought(a, june(6)), bought(b, june(7))];
    const decisions = autoFile([receipt("r1"), receipt("r2")], [a, b], aliases, { ledger, undone: new Set() });
    expect(decisions).toMatchObject([
      { status: "needs-you", reason: "ambiguous" },
      { status: "needs-you", reason: "ambiguous" },
    ]);
  });

  it("never picks a row another receipt took", () => {
    const a = row(1, { date: june(8) });
    const b = row(2, { date: june(9) });
    const ledger = [bought(a, june(7)), bought(b, june(6))];
    // Only b is in r2's window, so r2 has it before the purchase date would give it to r1.
    const receipts = [receipt("r1"), receipt("r2", { date: june(9) })];
    expect(autoFile(receipts, [a, b], aliases, { ledger, undone: new Set() })).toMatchObject([
      { status: "needs-you", reason: "ambiguous" },
      { status: "matched", row: b, how: "unique" },
    ]);
  });

  it("never takes a filled row, and never one a person must name", () => {
    const filled = row(1, { date: june(8), hasReceipt: true });
    const amazon = row(2, { date: june(8), targetOnly: "amazon" });
    const open = row(3, { date: june(9) });
    const ledger = [bought(filled, june(6)), bought(amazon, june(6)), bought(open, june(7))];
    const [d] = autoFile([receipt("r1")], [filled, amazon, open], aliases, { ledger, undone: new Set() });
    expect(d).toMatchObject({ status: "matched", row: open, how: "unique" });
  });
});

describe("autoFile: twins", () => {
  it("files two receipts on two rows of one vendor, amount and day, one to one, by Drive name", () => {
    const a = row(1, { date: june(8) });
    const b = row(2, { date: june(8) });
    const ledger = [bought(a, june(6)), bought(b, june(6))];
    const decisions = autoFile([receipt("r2"), receipt("r1")], [a, b], aliases, { ledger, undone: new Set() });
    expect(decisions).toMatchObject([
      { status: "matched", row: b, how: "twin" },
      { status: "matched", row: a, how: "twin" },
    ]);
  });

  it("leaves an uneven count to a person", () => {
    const a = row(1, { date: june(8) });
    const b = row(2, { date: june(8) });
    const ledger = [bought(a, june(6)), bought(b, june(6))];
    const [d] = autoFile([receipt("r1")], [a, b], aliases, { ledger, undone: new Set() });
    expect(d).toMatchObject({ status: "needs-you", reason: "ambiguous" });
  });

  it("leaves them to a person while another receipt waits on one of their rows", () => {
    const a = row(1, { date: june(8) });
    const b = row(2, { date: june(8) });
    const ledger = [bought(a, june(6)), bought(b, june(6))];
    const other = receipt("r3", { vendor: "Kaufmuster", date: june(7) });
    const decisions = autoFile([receipt("r1"), receipt("r2"), other], [a, b], aliases, { ledger, undone: new Set() });
    expect(decisions.map((d) => d.status === "needs-you" && d.reason)).toEqual(["ambiguous", "ambiguous", "ambiguous"]);
  });

  it("is off with no ledger", () => {
    const a = row(1, { date: june(8) });
    const b = row(2, { date: june(8) });
    const decisions = autoFile([receipt("r1"), receipt("r2")], [a, b], aliases, NONE);
    expect(decisions.map((d) => d.status === "needs-you" && d.reason)).toEqual(["ambiguous", "ambiguous"]);
  });
});

describe("autoFile: undone pairs (#55)", () => {
  it("never puts a receipt back on a row an undo took it off", () => {
    const a = row(1);
    const undone = new Set([undoneKey("r1", a)]);
    const [d] = autoFile([receipt("r1")], [a], aliases, { ledger: null, undone });
    expect(d).toEqual({ status: "needs-you", receipt: receipt("r1"), reason: "undone", candidates: [a] });
  });

  it("still files the receipt on another row that fits", () => {
    const a = row(1);
    const b = row(2, { date: june(9) });
    const undone = new Set([undoneKey("r1", a)]);
    const [d] = autoFile([receipt("r1")], [a, b], aliases, { ledger: null, undone });
    expect(d).toMatchObject({ status: "matched", row: b, how: "unique" });
  });

  it("lets another receipt take the row", () => {
    const a = row(1);
    const undone = new Set([undoneKey("r1", a)]);
    const decisions = autoFile([receipt("r1"), receipt("r2", { date: june(7) })], [a], aliases, {
      ledger: null,
      undone,
    });
    expect(decisions).toMatchObject([
      { status: "needs-you", reason: "undone", candidates: [a] },
      { status: "matched", row: a, how: "unique" },
    ]);
  });

  it("keeps a row a person named, undone or not", () => {
    const a = row(1);
    const undone = new Set([undoneKey("r1", a)]);
    const [d] = autoFile([receipt("r1", { target: { tab: JUNE, row: 2 } })], [a], aliases, { ledger: null, undone });
    expect(d).toMatchObject({ status: "matched", row: a, how: "target" });
  });

  it("isn't the purchase date's choice either", () => {
    const a = row(1, { date: june(8) });
    const b = row(2, { date: june(9) });
    const ledger = [bought(a, june(6)), bought(b, june(7))];
    const undone = new Set([undoneKey("r1", a)]);
    const [d] = autoFile([receipt("r1")], [a, b], aliases, { ledger, undone });
    expect(d).toMatchObject({ status: "matched", row: b, how: "unique" });
  });

  // The review's probe (61a): R1 was taken off its café row; in the second pass it clashes with R2 on R2's row.
  it("reports a clash only when another receipt still wants the row", () => {
    const cafe = row(1, { vendor: "Muster Café", date: june(8) });
    const shop = row(2, { vendor: "Kaufmuster", date: june(9) });
    const r1 = receipt("r1", { vendor: "Muster Café", date: june(6) });
    const r2 = receipt("r2", { vendor: "Kaufmuster", date: june(7) });
    const undone = new Set([undoneKey("r1", cafe)]);
    const [d1, d2] = autoFile([r1, r2], [cafe, shop], aliases, { ledger: null, undone });
    expect(d1).toMatchObject({ status: "needs-you", reason: "undone", candidates: [cafe] });
    const othersWant = [d1!].flatMap((d) =>
      d.status === "matched" ? [d.row] : d.status === "needs-you" ? d.candidates : [],
    );
    if (d2!.status === "needs-you" && d2!.reason === "clash") expect(othersWant).toContain(shop);
    else expect(d2).toMatchObject({ status: "matched", row: shop });
    expect(d2).toMatchObject({ status: "matched", row: shop, how: "vendor" });
  });

  it("names the pair by file ID, tab and 0-based row", () => {
    expect(undoneKey("r1", { tab: JUNE, rowIndex: 4 })).toBe(undoneKey("r1", row(4)));
    expect(undoneKey("r1", { tab: JUNE, rowIndex: 4 })).not.toBe(undoneKey("r2", row(4)));
    expect(undoneKey("r1", { tab: JUNE, rowIndex: 4 })).not.toBe(undoneKey("r1", row(5)));
  });
});

// The review's probe (61a): a short row vendor such as "T&E" (letters "te") is inside "Café Muster" (letters
// "cafémuster"), so matchReceipts' vendor test takes them for one vendor. The rules #61a adds never file on that.
describe("autoFile: a short row vendor inside the receipt's vendor", () => {
  const SEPT = "(9) September 2026";
  const sep = (day: number): CalendarDate => ({ year: 2026, month: 9, day });

  function sepRow(rowIndex: number, vendor: string, day: number): InboxSheetRow & InboxRow {
    return {
      tab: SEPT,
      rowIndex,
      date: sep(day),
      dateText: `${String(day).padStart(2, "0")}.09.2026`,
      amountCents: 1850,
      amountText: "€18.50",
      vendor,
      category: "Shared meals",
      hasReceipt: false,
      receiptFileId: null,
      receiptCol: 5,
    };
  }

  function sepBought(r: InboxSheetRow, day: number): LedgerRow {
    return {
      fingerprint: `f${r.rowIndex}`,
      bookingDate: r.date,
      amountCents: -r.amountCents,
      tab: r.tab,
      vendor: r.vendor,
      purchased: { date: sep(day), time: "13:20:00" },
    };
  }

  const cafeReceipt = (o: Partial<AutoFileReceipt> = {}): AutoFileReceipt => ({
    id: "scan-cafe",
    name: "Scan 0007.pdf",
    vendor: "Café Muster",
    amountCents: 1850,
    date: sep(13),
    kind: "receipt",
    target: null,
    personal: false,
    paidBy: "card",
    ...o,
  });

  it("never files a café receipt on a T&E row by the bank's purchase date", () => {
    const tne = sepRow(4, "T&E", 14);
    const cafe = sepRow(5, "Café Muster", 16);
    const ledger = [sepBought(tne, 13), sepBought(cafe, 15)];
    // matchReceipts alone (the rule before #61a) leaves it between the two rows, for a person.
    expect(matchReceipts([cafeReceipt()], [tne, cafe], aliases)[0]).toMatchObject({
      status: "needs-you",
      reason: "ambiguous",
    });
    const [d] = autoFile([cafeReceipt()], [tne, cafe], aliases, { ledger, undone: new Set() });
    expect(d).not.toMatchObject({ status: "matched", row: tne });
    expect(d).toMatchObject({ status: "needs-you", reason: "ambiguous" });
  });

  it("never files a transfer on another vendor's row (the vendor must agree)", () => {
    const tne = sepRow(4, "T&E", 14);
    const [d] = autoFile([cafeReceipt({ paidBy: "transfer" })], [tne], aliases, { ledger: null, undone: new Set() });
    expect(d).toMatchObject({ status: "needs-you", reason: "vendor-disagrees" });
  });

  it("leaves an invoice's vendor test as it was before #61", () => {
    const tne = sepRow(4, "T&E", 14);
    const invoice = cafeReceipt({ kind: "invoice", paidBy: "transfer" });
    expect(matchReceipts([invoice], [tne], aliases)[0]).toMatchObject({ status: "matched", row: tne, how: "unique" });
  });

  it("never files café receipts on T&E rows as twins", () => {
    const a = sepRow(4, "T&E", 14);
    const b = sepRow(5, "T&E", 15);
    const ledger = [sepBought(a, 13), sepBought(b, 13)];
    const decisions = autoFile(
      [cafeReceipt(), cafeReceipt({ id: "scan-cafe-2", name: "Scan 0008.pdf" })],
      [a, b],
      aliases,
      { ledger, undone: new Set() },
    );
    expect(decisions.map((d) => d.status === "needs-you" && d.reason)).toEqual(["ambiguous", "ambiguous"]);
  });

  it("still files on a row whose vendor is the receipt's in other words: a whole word, or the same letters", () => {
    const short = sepRow(4, "Muster", 14);
    const other = sepRow(5, "Café Muster", 16);
    const ledger = [sepBought(short, 13), sepBought(other, 15)];
    const [d] = autoFile([cafeReceipt()], [short, other], aliases, { ledger, undone: new Set() });
    expect(d).toMatchObject({ status: "matched", row: short, how: "purchase-date" });
    const joined = sepRow(6, "CaféMuster", 14);
    expect(
      autoFile([cafeReceipt({ paidBy: "transfer" })], [joined], aliases, { ledger: null, undone: new Set() })[0],
    ).toMatchObject({ status: "matched", row: joined });
  });
});

describe("autoFile with no ledger and no undone pair", () => {
  it("decides as matchReceipts on the open rows", () => {
    const rows = [
      row(1, { date: june(8) }),
      row(2, { date: june(9) }),
      row(3, { vendor: "Kaufmuster", amountCents: 990, date: june(7) }),
      row(4, { vendor: "Discounto", amountCents: 4000, hasReceipt: true }),
    ];
    const receipts = [
      receipt("r1"),
      receipt("r2", { vendor: "Kaufmuster", amountCents: 990 }),
      receipt("r3", { amountCents: 5000 }),
      receipt("r4", { paidBy: "cash" }),
      receipt("r5", { personal: true }),
      receipt("r6", { paidBy: "transfer", vendor: "Fiktiv", amountCents: 990 }),
    ];
    expect(autoFile(receipts, rows, aliases, NONE)).toEqual(matchReceipts(receipts, targetRows(rows), aliases));
  });
});
