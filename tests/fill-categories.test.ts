import { describe, expect, it } from "vitest";
import type { CalendarDate } from "../src/shared/dates";
import type { BankRow } from "../src/tools/import-bank-statement/bank-format";
import { parseAliasTable } from "../src/tools/import-bank-statement/aliases";
import { planCategories, planTags, sheetHistory, type CategoryRow } from "../src/tools/fill-categories/plan";

const aliases = parseAliasTable({
  vendors: [
    { match: "LIEFERIX", vendor: "Lieferix", category: "Shared meals" },
    { match: "KAUFMUSTER MUSTERSTADT", vendor: "Kaufmuster", category: "Food/Drinks" },
    { match: "FLUGMUS", vendor: "Flugmuster", category: "Trips", creditCategory: "refund" },
    { match: "AMAZON PAYMENTS EUROPE", vendor: "Amazon" },
  ],
  credits: [],
  creditDefault: "PAYMENT",
});

function date(day: number, month = 6, year = 2026): CalendarDate {
  return { year, month, day };
}

function row(o: Partial<CategoryRow> & { day?: number } = {}): CategoryRow {
  return { tab: "(6) June 2026", rowIndex: 1, date: date(o.day ?? 8), amountCents: 1000, vendor: "Lieferix", ...o };
}

function bank(o: Partial<BankRow> & { day?: number } = {}): BankRow {
  return {
    line: 2,
    fileIndex: 0,
    bookingDate: date(o.day ?? 8),
    amountCents: -1000,
    kind: "card",
    counterparty: "LIEFERIX MUSTERSTADT",
    bankCategory: null,
    purpose: null,
    sepaReference: null,
    amazonOrderIds: [],
    foreign: null,
    foreignNotRead: false,
    exchange: null,
    cashFeeCents: null,
    identityText: "LIEFERIX MUSTERSTADT",
    purchasedAt: null,
    ...o,
  };
}

const noHistory = sheetHistory([]);

describe("planCategories", () => {
  it("takes the Category from the paired bank booking's alias", () => {
    const [d] = planCategories([row()], [bank()], aliases, "Amazon", noHistory, 5);
    expect(d).toMatchObject({ status: "fill", category: "Shared meals", source: "bank" });
  });

  it("uses the credit rules when the paired booking is a credit", () => {
    const refund = bank({ amountCents: 58420, counterparty: "FLUGMUSTER MUSTERSTADT" });
    const [d] = planCategories([row({ vendor: "Flugmustr", amountCents: 58420 })], [refund], aliases, "Amazon", noHistory, 5);
    expect(d).toMatchObject({ status: "fill", category: "refund", source: "bank" });
  });

  it("does not pair a booking from another vendor with the same amount", () => {
    const other = bank({ counterparty: "KAUFMUSTER MUSTERSTADT EG" });
    const [d] = planCategories([row({ vendor: "Lieferix" })], [other], aliases, "Amazon", noHistory, 5);
    expect(d).toMatchObject({ status: "fill", category: "Shared meals", source: "vendor name" });
  });

  it("falls back to the alias of the sheet's vendor name", () => {
    const [d] = planCategories([row({ vendor: "Kaufmuster" })], [], aliases, "Amazon", noHistory, 5);
    expect(d).toMatchObject({ status: "fill", category: "Food/Drinks", source: "vendor name" });
  });

  it("falls back to the vendor's usual Category on the sheet", () => {
    const history = sheetHistory([
      { vendor: "Amazon", category: "House Items" },
      { vendor: "Amazon", category: "House Items" },
      { vendor: "amazon", category: "House Items" },
    ]);
    const [d] = planCategories([row({ vendor: "Amazon" })], [], aliases, "Amazon", history, 5);
    expect(d).toMatchObject({ status: "fill", category: "House Items", source: "sheet history" });
  });

  it("needs you when the history is thin or split", () => {
    const thin = sheetHistory([{ vendor: "Imbissmuster", category: "Shared meals" }]);
    expect(planCategories([row({ vendor: "Imbissmuster" })], [], aliases, "Amazon", thin, 5)[0]!.status).toBe("needs-you");
    const split = sheetHistory([
      ...Array.from({ length: 3 }, () => ({ vendor: "Beispielbahn", category: "Trips" })),
      { vendor: "Beispielbahn", category: "Other costs" },
    ]);
    expect(planCategories([row({ vendor: "Beispielbahn" })], [], aliases, "Amazon", split, 5)[0]!.status).toBe("needs-you");
  });

  it("never takes a credit-only Category from the history, so refunds do not spread to purchases", () => {
    // A fresh sheet: the import gave only the vendor's credits a Category.
    const refunds = sheetHistory(Array.from({ length: 7 }, () => ({ vendor: "Amazon", category: "refund" })));
    const purchase = bank({ amountCents: -1000, counterparty: "AMAZON PAYMENTS EUROPE S.C.A." });
    expect(planCategories([row({ vendor: "Amazon" })], [purchase], aliases, "Amazon", refunds, 5)[0]!.status).toBe("needs-you");
    const payments = sheetHistory(Array.from({ length: 3 }, () => ({ vendor: "Imbissmuster", category: "PAYMENT" })));
    expect(planCategories([row({ vendor: "Imbissmuster" })], [], aliases, "Amazon", payments, 5)[0]!.status).toBe("needs-you");
  });

  it("still takes a history Category that a debit alias also uses", () => {
    const history = sheetHistory(Array.from({ length: 3 }, () => ({ vendor: "Imbissmuster", category: "Shared meals" })));
    expect(planCategories([row({ vendor: "Imbissmuster" })], [], aliases, "Amazon", history, 5)[0]).toMatchObject({ status: "fill", category: "Shared meals" });
  });

  it("ignores multi-value Categories in the history", () => {
    const history = sheetHistory(Array.from({ length: 3 }, () => ({ vendor: "Kaufmuster2", category: "Example Workshop, Food/Drinks" })));
    expect(planCategories([row({ vendor: "Kaufmuster2" })], [], aliases, "Amazon", history, 5)[0]!.status).toBe("needs-you");
  });

  it("gives each booking to one row, closest date first", () => {
    const near = bank({ day: 8, counterparty: "LIEFERIX BEISPIELLAND", line: 3 });
    const far = bank({ day: 5, counterparty: "FLUGMUSTER MUSTERSTADT", amountCents: 1000, line: 4 });
    const decisions = planCategories([row({ day: 8 }), row({ rowIndex: 2, day: 8 })], [near, far], aliases, "Amazon", noHistory, 5);
    expect(decisions.map((d) => d.status === "fill" && d.source)).toEqual(["bank", "vendor name"]);
  });
});

describe("planCategories: an exchange and its reversal, of one amount", () => {
  const DESK = "MUSTER SORTENKASSE";
  const both = parseAliasTable({
    vendors: [{ match: "MUSTER SORTEN", vendor: "Muster Sortenkasse", category: "Travel", creditCategory: "Travel refund" }],
    credits: [],
    creditDefault: "Other income",
  });
  const exchange = (day: number, amountCents: number, line: number) =>
    bank({ day, amountCents, line, kind: "currency-exchange", counterparty: DESK, identityText: DESK });
  const plan = (day: number, bookings: BankRow[]) =>
    planCategories([row({ day, vendor: "Muster Sortenkasse", amountCents: 50000 })], bookings, both, "Amazon", noHistory, 5)[0]!;

  it("needs you when the row fits both directions as well, whichever is older", () => {
    expect(plan(8, [exchange(8, 50000, 1), exchange(8, -50000, 2)]).status).toBe("needs-you");
    expect(plan(8, [exchange(8, -50000, 1), exchange(8, 50000, 2)]).status).toBe("needs-you");
    expect(plan(9, [exchange(8, -50000, 1), exchange(10, 50000, 2)]).status).toBe("needs-you");
  });

  it("fills by the closer one when the other is further away, or of another amount", () => {
    expect(plan(8, [exchange(10, 50000, 1), exchange(8, -50000, 2)])).toMatchObject({ category: "Travel" });
    expect(plan(10, [exchange(10, 50000, 1), exchange(8, -50000, 2)])).toMatchObject({ category: "Travel refund" });
    expect(plan(8, [exchange(8, 50001, 1), exchange(8, -50000, 2)])).toMatchObject({ category: "Travel" });
  });

  it("needs no person for two exchanges of one direction", () => {
    expect(plan(8, [exchange(8, -50000, 1), exchange(8, -50000, 2)])).toMatchObject({ category: "Travel" });
  });
});


describe("planTags", () => {
  const tagged = parseAliasTable({
    tags: ["Book club", "Field trips", "Open day/Garden party"],
    vendors: [
      { match: "XYZ", vendor: "XYZ BUS", tags: [{ tag: "Field trips", months: [6] }, { tag: "Book club", months: [6, 7] }] },
      { match: "LIEFERIX", vendor: "Lieferix" },
    ],
    credits: [],
    creditDefault: "PAYMENT",
  });

  it("takes the tags from the alias of the paired booking, for the sheet row's month", () => {
    const [d] = planTags([row({ vendor: "XYZ BUS" })], [bank({ counterparty: "XYZ MUSTERSTADT" })], tagged, 5);
    expect(d).toMatchObject({ tags: ["Field trips", "Book club"], source: "bank" });
  });

  it("falls back to the alias of the sheet's vendor name when nothing pairs", () => {
    const [d] = planTags([row({ vendor: "XYZ BUS" })], [], tagged, 5);
    expect(d).toMatchObject({ tags: ["Field trips", "Book club"], source: "vendor name" });
  });

  it("uses the row's month: no tag outside the rule's months", () => {
    expect(planTags([row({ vendor: "XYZ BUS", date: date(8, 7) })], [], tagged, 5)[0]!.tags).toEqual(["Book club"]);
    expect(planTags([row({ vendor: "XYZ BUS", date: date(8, 9) })], [], tagged, 5)).toEqual([]);
  });

  it("fills nothing for a vendor without tag rules, and nothing at all when tagging is off", () => {
    expect(planTags([row({ vendor: "Lieferix" })], [bank()], tagged, 5)).toEqual([]);
    expect(planTags([row({ vendor: "XYZ BUS" })], [], { ...tagged, tags: [] }, 5)).toEqual([]);
    expect(planTags([row({ vendor: "XYZ BUS" })], [], { ...tagged, tags: undefined }, 5)).toEqual([]);
  });

  it("only returns the rows it fills, each with its row", () => {
    const rows = [row({ vendor: "Lieferix", rowIndex: 1 }), row({ vendor: "XYZ BUS", rowIndex: 2 })];
    const decisions = planTags(rows, [], tagged, 5);
    expect(decisions).toHaveLength(1);
    expect(decisions[0]!.row.rowIndex).toBe(2);
  });
});
