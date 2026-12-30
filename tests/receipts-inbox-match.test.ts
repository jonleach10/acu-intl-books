import { describe, expect, it } from "vitest";
import type { CalendarDate } from "../src/shared/dates";
import { parseAliasTable } from "../src/tools/import-bank-statement/aliases";
import { matchReceipts, type InboxRow, type ReadReceipt } from "../src/tools/receipts-inbox/match";

const aliases = parseAliasTable({
  vendors: [{ match: "LIEFERIX", vendor: "Lieferix", category: "Shared meals" }],
  credits: [],
  creditDefault: "PAYMENT",
});

function date(day: number, month = 6, year = 2026): CalendarDate {
  return { year, month, day };
}

function row(o: Partial<InboxRow> & { day?: number } = {}): InboxRow {
  return { tab: "(6) June 2026", rowIndex: 10, date: date(o.day ?? 8), amountCents: 2560, vendor: "Kaufmuster", category: "Food/Drinks", ...o };
}

function receipt(o: Partial<ReadReceipt> & { day?: number } = {}): ReadReceipt {
  return { id: "f1", vendor: "Kaufmuster", amountCents: 2560, date: date(o.day ?? 7), kind: "receipt", target: null, personal: false, paidBy: "card", ...o };
}

describe("matchReceipts", () => {
  it("matches a receipt to the one row with the same amount a few days later", () => {
    const r = row();
    const [d] = matchReceipts([receipt()], [r], aliases);
    expect(d).toMatchObject({ status: "matched", row: r, how: "unique" });
  });

  it("picks the row whose vendor agrees among several rows with the same amount", () => {
    const frischmuster = row({ rowIndex: 10, vendor: "Frischmuster" });
    const kaufmuster = row({ rowIndex: 11, vendor: "KAUFMUSTER Musterstadt" });
    const [d] = matchReceipts([receipt()], [frischmuster, kaufmuster], aliases);
    expect(d).toMatchObject({ status: "matched", row: kaufmuster, how: "vendor" });
  });

  it("counts two names as the same vendor when they resolve to one alias", () => {
    const other = row({ rowIndex: 10, vendor: "Frischmuster" });
    const lieferix = row({ rowIndex: 11, vendor: "LIEFERIX*ORDER 123" });
    const [d] = matchReceipts([receipt({ vendor: "Lieferix Beispielland" })], [other, lieferix], aliases);
    expect(d).toMatchObject({ status: "matched", row: lieferix, how: "vendor" });
  });

  it("sends a receipt to Needs you with its candidates when no single row agrees on vendor", () => {
    const a = row({ rowIndex: 10, vendor: "Frischmuster" });
    const b = row({ rowIndex: 11, vendor: "Discounto" });
    const [d] = matchReceipts([receipt()], [a, b], aliases);
    expect(d).toMatchObject({ status: "needs-you", reason: "ambiguous", candidates: [a, b] });
  });

  it("sends a receipt to Needs you when two candidates both agree on vendor", () => {
    const a = row({ rowIndex: 10 });
    const b = row({ rowIndex: 11, day: 9 });
    const [d] = matchReceipts([receipt()], [a, b], aliases);
    expect(d).toMatchObject({ status: "needs-you", reason: "ambiguous", candidates: [a, b] });
  });

  it("leaves a receipt waiting for the bank when no row has its amount in the window", () => {
    const wrongAmount = row({ amountCents: 5000 });
    const tooEarly = row({ rowIndex: 11, day: 6 });
    const tooLate = row({ rowIndex: 12, day: 13 });
    const [d] = matchReceipts([receipt()], [wrongAmount, tooEarly, tooLate], aliases);
    expect(d).toMatchObject({ status: "waiting" });
  });

  it("matches an invoice to a transfer from 7 days before to 60 days after the invoice date", () => {
    // Invoice dated 01.06.2026: the window is 25.05.2026 to 31.07.2026.
    const inv = receipt({ kind: "invoice", vendor: "Acme", amountCents: 50000, date: date(1) });
    const acme = (when: CalendarDate) => row({ date: when, amountCents: 50000, vendor: "Acme GmbH" });
    const first = acme(date(25, 5));
    const last = acme(date(31, 7));
    expect(matchReceipts([inv], [first], aliases)[0]).toMatchObject({ status: "matched", row: first });
    expect(matchReceipts([inv], [last], aliases)[0]).toMatchObject({ status: "matched", row: last });
    expect(matchReceipts([inv], [acme(date(24, 5))], aliases)[0]).toMatchObject({ status: "waiting" });
    expect(matchReceipts([inv], [acme(date(1, 8))], aliases)[0]).toMatchObject({ status: "waiting" });
  });

  it("never matches an invoice on amount alone: the vendor must agree", () => {
    const inv = receipt({ kind: "invoice", vendor: "Acme", amountCents: 50000 });
    const stranger = row({ amountCents: 50000, vendor: "Discounto" });
    const [d] = matchReceipts([inv], [stranger], aliases);
    expect(d).toMatchObject({ status: "needs-you", reason: "vendor-disagrees", candidates: [stranger] });
  });

  it("matches an invoice to the one row whose vendor agrees among several with its amount", () => {
    const inv = receipt({ kind: "invoice", vendor: "Acme", amountCents: 50000 });
    const stranger = row({ rowIndex: 10, amountCents: 50000, vendor: "Discounto" });
    const acme = row({ rowIndex: 11, amountCents: 50000, vendor: "ACME GmbH" });
    const [d] = matchReceipts([inv], [stranger, acme], aliases);
    expect(d).toMatchObject({ status: "matched", row: acme, how: "vendor" });
  });

  it("sends both receipts to Needs you when they pick the same row", () => {
    const only = row();
    const third = receipt({ id: "f3", vendor: "Frischmuster", amountCents: 999 });
    const decisions = matchReceipts([receipt({ id: "f1" }), receipt({ id: "f2" }), third], [only], aliases);
    expect(decisions[0]).toMatchObject({ status: "needs-you", reason: "clash", candidates: [only] });
    expect(decisions[1]).toMatchObject({ status: "needs-you", reason: "clash", candidates: [only] });
    expect(decisions[2]).toMatchObject({ status: "waiting" });
  });

  it("flags a possible tip when the same vendor charged up to 25% more, and never matches it", () => {
    const r = receipt({ amountCents: 7900 });
    const charged = row({ amountCents: 8900 });
    const edge = row({ amountCents: 9875 });
    const over = row({ amountCents: 9876 });
    expect(matchReceipts([r], [charged], aliases)[0]).toMatchObject({ status: "needs-you", reason: "tip?", candidates: [charged] });
    expect(matchReceipts([r], [edge], aliases)[0]).toMatchObject({ status: "needs-you", reason: "tip?" });
    expect(matchReceipts([r], [over], aliases)[0]).toMatchObject({ status: "waiting" });
  });

  it("does not suspect a tip for another vendor, a lower charge or a row outside the window", () => {
    const r = receipt({ amountCents: 7900 });
    const stranger = row({ amountCents: 8900, vendor: "Discounto" });
    const lower = row({ rowIndex: 11, amountCents: 7000 });
    const late = row({ rowIndex: 12, amountCents: 8900, day: 13 });
    expect(matchReceipts([r], [stranger, lower, late], aliases)[0]).toMatchObject({ status: "waiting" });
  });

  it("attaches a receipt to the row a person named, whatever its amount, date or vendor", () => {
    const named = row({ rowIndex: 10, amountCents: 8900, vendor: "Discounto", day: 20 });
    const r = receipt({ amountCents: 7900, target: { tab: "(6) June 2026", row: 11 } });
    const [d] = matchReceipts([r], [row({ rowIndex: 3 }), named], aliases);
    expect(d).toMatchObject({ status: "matched", row: named, how: "target" });
  });

  it("sends a named row to Needs you when it is not an open row of that tab", () => {
    const open = row({ rowIndex: 10 });
    const wrongTab = receipt({ target: { tab: "(7) July 2026", row: 11 } });
    const wrongRow = receipt({ id: "f2", target: { tab: "(6) June 2026", row: 12 } });
    const decisions = matchReceipts([wrongTab, wrongRow], [open], aliases);
    expect(decisions[0]).toMatchObject({ status: "needs-you", reason: "target-invalid", candidates: [] });
    expect(decisions[1]).toMatchObject({ status: "needs-you", reason: "target-invalid", candidates: [] });
  });

  it("sends two receipts named for one row to Needs you", () => {
    const named = row({ rowIndex: 10 });
    const target = { tab: "(6) June 2026", row: 11 };
    const decisions = matchReceipts([receipt({ id: "f1", target }), receipt({ id: "f2", target })], [named], aliases);
    expect(decisions.map((d) => d.status === "needs-you" && d.reason)).toEqual(["clash", "clash"]);
  });

  it("gives a named row to its named receipt; a receipt that only matched it by amount waits for the bank", () => {
    const named = row({ rowIndex: 10 });
    const pinned = receipt({ id: "f1", target: { tab: "(6) June 2026", row: 11 } });
    const guessed = receipt({ id: "f2" });
    const decisions = matchReceipts([guessed, pinned], [named], aliases);
    expect(decisions[0]).toMatchObject({ status: "waiting" });
    expect(decisions[1]).toMatchObject({ status: "matched", row: named, how: "target" });
  });

  it("files a named Amazon or money-in row, but never matches one by amount", () => {
    const amazon = row({ rowIndex: 18, vendor: "Amazon", amountCents: 5290, targetOnly: "amazon" });
    const otherAmazon = row({ rowIndex: 20, vendor: "Amazon", amountCents: 4000, targetOnly: "amazon" });
    const refund = row({ rowIndex: 36, amountCents: 3000, targetOnly: "money-in" });
    const pinned = receipt({ id: "f1", amountCents: 14835, target: { tab: "(6) June 2026", row: 19 } });
    const guessedAmazon = receipt({ id: "f2", vendor: "Amazon", amountCents: 4000 });
    const guessedRefund = receipt({ id: "f3", amountCents: 3000 });
    const decisions = matchReceipts([pinned, guessedAmazon, guessedRefund], [amazon, otherAmazon, refund], aliases);
    expect(decisions[0]).toMatchObject({ status: "matched", row: amazon, how: "target" });
    expect(decisions[1]).toMatchObject({ status: "waiting" });
    expect(decisions[2]).toMatchObject({ status: "waiting" });
  });

  it("matches a row on the last day of the receipt window, five days after the receipt", () => {
    const r = row({ day: 12 });
    const [d] = matchReceipts([receipt()], [r], aliases);
    expect(d).toMatchObject({ status: "matched", row: r });
  });
});

describe("matchReceipts, a receipt paid with a personal card", () => {
  it("is left out even on the one row with its amount whose vendor agrees: a personal card is never filed", () => {
    const [d] = matchReceipts([receipt({ personal: true })], [row({ rowIndex: 3, vendor: "Frischmuster" }), row({ vendor: "KAUFMUSTER Musterstadt" })], aliases);
    expect(d).toMatchObject({ status: "personal" });
  });

  it("is left out when the only row with its amount is another vendor", () => {
    const [d] = matchReceipts([receipt({ personal: true })], [row({ vendor: "Frischmuster" })], aliases);
    expect(d).toMatchObject({ status: "personal" });
  });

  it("is left out, not sent to a person as a tip, when the vendor's row is a little higher", () => {
    const [d] = matchReceipts([receipt({ personal: true })], [row({ amountCents: 2700 })], aliases);
    expect(d).toMatchObject({ status: "personal" });
  });

  it("is left out when two rows match amount and vendor, and when nothing matches", () => {
    const decisions = matchReceipts(
      [receipt({ id: "f1", personal: true }), receipt({ id: "f2", personal: true, amountCents: 9900 })],
      [row({ rowIndex: 10 }), row({ rowIndex: 11, day: 9 })],
      aliases,
    );
    expect(decisions.map((d) => d.status)).toEqual(["personal", "personal"]);
  });

  it("still goes to the row a person named", () => {
    const named = row({ rowIndex: 10, vendor: "Discounto" });
    const [d] = matchReceipts([receipt({ personal: true, target: { tab: "(6) June 2026", row: 11 } })], [named], aliases);
    expect(d).toMatchObject({ status: "matched", row: named, how: "target" });
  });
});

describe("matchReceipts, a receipt paid by transfer (#61): the vendor must agree, as for an invoice", () => {
  it("is vendor-disagrees when its only row of the amount is another vendor's, and matched with its own vendor", () => {
    const stranger = row({ vendor: "Discounto" });
    const own = row({ vendor: "KAUFMUSTER Musterstadt" });
    expect(matchReceipts([receipt({ paidBy: "transfer" })], [stranger], aliases)[0]).toMatchObject({
      status: "needs-you",
      reason: "vendor-disagrees",
      candidates: [stranger],
    });
    expect(matchReceipts([receipt({ paidBy: "transfer" })], [own], aliases)[0]).toMatchObject({
      status: "matched",
      row: own,
      how: "unique",
    });
  });

  it("is vendor-disagrees, not ambiguous, between two rows of other vendors", () => {
    const a = row({ rowIndex: 10, vendor: "Frischmuster" });
    const b = row({ rowIndex: 11, vendor: "Discounto" });
    const [d] = matchReceipts([receipt({ paidBy: "transfer" })], [a, b], aliases);
    expect(d).toMatchObject({ status: "needs-you", reason: "vendor-disagrees", candidates: [a, b] });
  });

  it("keeps a receipt's window, not an invoice's", () => {
    const late = row({ vendor: "Kaufmuster", day: 20 });
    expect(matchReceipts([receipt({ paidBy: "transfer" })], [late], aliases)[0]).toMatchObject({ status: "waiting" });
  });

  it("leaves a card receipt filing on a unique amount without the vendor, as before", () => {
    const stranger = row({ vendor: "Discounto" });
    expect(matchReceipts([receipt({ paidBy: "card" })], [stranger], aliases)[0]).toMatchObject({
      status: "matched",
      row: stranger,
      how: "unique",
    });
  });

  it("takes an unknown way of paying (null, a file read from its name) as a card receipt", () => {
    const stranger = row({ vendor: "Discounto" });
    const a = row({ rowIndex: 10, vendor: "Frischmuster" });
    const b = row({ rowIndex: 11, vendor: "Discounto" });
    expect(matchReceipts([receipt({ paidBy: null })], [stranger], aliases)[0]).toMatchObject({
      status: "matched",
      how: "unique",
    });
    expect(matchReceipts([receipt({ paidBy: null })], [a, b], aliases)[0]).toMatchObject({
      status: "needs-you",
      reason: "ambiguous",
    });
  });
});

describe("matchReceipts, skip: a row left out for one receipt only", () => {
  it("leaves the row out for that receipt, and another receipt still takes it", () => {
    const a = row({ rowIndex: 10 });
    const other = receipt({ id: "f2", amountCents: 999 });
    const otherRow = row({ rowIndex: 11, amountCents: 999 });
    const skip = (r: ReadReceipt, x: InboxRow) => r.id === "f1" && x === a;
    const decisions = matchReceipts([receipt({ id: "f1" }), other], [a, otherRow], aliases, skip);
    expect(decisions[0]).toMatchObject({ status: "waiting" });
    expect(matchReceipts([receipt({ id: "f2" })], [a], aliases, skip)[0]).toMatchObject({ status: "matched", row: a });
  });

  it("never leaves out a row a person named", () => {
    const a = row({ rowIndex: 10 });
    const named = receipt({ target: { tab: "(6) June 2026", row: 11 } });
    expect(matchReceipts([named], [a], aliases, () => true)[0]).toMatchObject({ status: "matched", how: "target" });
  });
});

describe("matchReceipts, a receipt paid in cash (#61): never filed by itself", () => {
  it("is cash on the one row of its amount and vendor", () => {
    const [d] = matchReceipts([receipt({ paidBy: "cash" })], [row()], aliases);
    expect(d).toEqual({ status: "cash", receipt: receipt({ paidBy: "cash" }) });
  });

  it("is cash with no row at all, and when a row's vendor charged a little more", () => {
    expect(matchReceipts([receipt({ paidBy: "cash" })], [], aliases)[0]).toMatchObject({ status: "cash" });
    expect(matchReceipts([receipt({ paidBy: "cash" })], [row({ amountCents: 2700 })], aliases)[0]).toMatchObject({
      status: "cash",
    });
  });

  it("still goes to the row a person named", () => {
    const named = row({ rowIndex: 10, vendor: "Discounto" });
    const [d] = matchReceipts([receipt({ paidBy: "cash", target: { tab: "(6) June 2026", row: 11 } })], [named], aliases);
    expect(d).toMatchObject({ status: "matched", row: named, how: "target" });
  });

  it("is personal, not cash, when a personal card is named on it too", () => {
    expect(matchReceipts([receipt({ paidBy: "cash", personal: true })], [row()], aliases)[0]).toMatchObject({
      status: "personal",
    });
  });

  it("doesn't take a row from another receipt", () => {
    const only = row();
    const decisions = matchReceipts([receipt({ id: "f1", paidBy: "cash" }), receipt({ id: "f2" })], [only], aliases);
    expect(decisions.map((d) => d.status)).toEqual(["cash", "matched"]);
  });
});
