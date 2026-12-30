import { describe, expect, it } from "vitest";
import type { AliasTable } from "../src/tools/import-bank-statement/aliases";
import type { BankRow } from "../src/tools/import-bank-statement/bank-format";
import { toSheetEntry } from "../src/tools/import-bank-statement/entries";

const ALIASES: AliasTable = {
  vendors: [
    { match: "KAUFMUSTER MUSTERSTADT", vendor: "Kaufmuster", category: "Groceries" },
    { match: "AMAZON PAYMENTS EUROPE", vendor: "Amazon" },
    { match: "Stadtwerke", vendor: "Stadtwerke", category: "Utilities", creditCategory: "Utilities" },
    { match: "Commerzbank", vendor: "Commerzbank" },
  ],
  credits: [{ counterparty: "AMAZON", category: "refund" }],
  creditDefault: "PAYMENT",
};

function row(over: Partial<BankRow> = {}): BankRow {
  return {
    line: 2,
    fileIndex: 0,
    bookingDate: { year: 2026, month: 10, day: 5 },
    amountCents: -500,
    kind: "card",
    counterparty: "Somebody",
    bankCategory: null,
    purpose: null,
    sepaReference: null,
    amazonOrderIds: [],
    foreign: null,
    foreignNotRead: false,
    exchange: null,
    cashFeeCents: null,
    identityText: "text",
    purchasedAt: null,
    ...over,
  };
}

const entry = (over: Partial<BankRow>) => toSheetEntry(row(over), ALIASES, "Amazon");

describe("toSheetEntry: vendor and category", () => {
  it("gives a debit the alias vendor and category", () => {
    expect(entry({ counterparty: "Kaufmuster Musterstadt 1207" })).toMatchObject({ vendor: "Kaufmuster", category: "Groceries", rule: "alias" });
  });

  it("gives a debit blank Category when the alias has none, and an unknown vendor its raw counterparty", () => {
    expect(entry({ counterparty: "AMAZON PAYMENTS EUROPE S.C.A." })).toMatchObject({ vendor: "Amazon", category: "" });
    expect(entry({ counterparty: "Somebody Else" })).toMatchObject({ vendor: "Somebody Else", category: "", rule: "—" });
    expect(entry({ counterparty: "Somebody Else" }).aliasMatched).toBe(false);
  });

  it("treats a zero amount as a debit", () => {
    expect(entry({ counterparty: "Kaufmuster Musterstadt", amountCents: 0 }).category).toBe("Groceries");
  });

  it("gives a credit a Category from the credit rules, the alias credit category, or the default, never the debit one", () => {
    expect(entry({ counterparty: "Kaufmuster Musterstadt", amountCents: 500 })).toMatchObject({ category: "PAYMENT", rule: "default PAYMENT" });
    expect(entry({ counterparty: "AMAZON PAYMENTS EUROPE S.C.A.", amountCents: 500 })).toMatchObject({
      vendor: "Amazon",
      category: "refund",
      rule: "credit rule: AMAZON",
    });
    expect(entry({ counterparty: "Stadtwerke Beispiel SE", amountCents: 500 })).toMatchObject({
      category: "Utilities",
      rule: "alias credit category",
    });
  });

  it("gives a currency-exchange row no Category when its vendor's rule gives none, even as a credit", () => {
    const e = entry({ kind: "currency-exchange", counterparty: "Commerzbank AG", amountCents: 24385, exchange: { amount: "270.00", currency: "USD" } });
    expect(e).toMatchObject({ vendor: "Commerzbank", category: "", rule: "—", details: "Currency exchange: 270.00 USD" });
  });
});

describe("toSheetEntry: Details", () => {
  it("is the purpose for transfers and direct debits", () => {
    expect(entry({ kind: "transfer", purpose: "ReNr 1" }).details).toBe("ReNr 1");
    expect(entry({ kind: "direct-debit", purpose: "ELV 12" }).details).toBe("ELV 12");
    expect(entry({ kind: "transfer", purpose: null }).details).toBe("");
  });

  it("is empty for an Amazon row with an order ID, so the receipts tool can write its notes", () => {
    expect(entry({ kind: "direct-debit", purpose: "302-0000000-0000001 Amazon.de X", amazonOrderIds: ["302-0000000-0000001"] }).details).toBe("");
  });

  it("shows the original amount, rate and fee on a foreign card row", () => {
    const foreign = { amount: "60.00", currency: "USD", rate: "1.1247", feeCents: 80 };
    expect(entry({ foreign }).details).toBe("60.00 USD @ 1.1247, incl. €0.80 fee");
    expect(entry({ foreign: { ...foreign, feeCents: null } }).details).toBe("60.00 USD @ 1.1247");
  });

  it("is empty for a domestic card row, a fee row and anything else", () => {
    expect(entry({ kind: "card" }).details).toBe("");
    expect(entry({ kind: "fee", purpose: "x" }).details).toBe("");
  });

  it("notes the card fee inside an ATM withdrawal", () => {
    expect(entry({ kind: "cash", cashFeeCents: 885 }).details).toBe("incl. €8.85 card fee");
    expect(entry({ kind: "cash", cashFeeCents: null }).details).toBe("");
  });
});

describe("toSheetEntry: Reference", () => {
  it("is the single order ID, else the SEPA reference, else empty", () => {
    expect(entry({ amazonOrderIds: ["302-0000000-0000001"], sepaReference: "SEPA1" }).reference).toBe("302-0000000-0000001");
    expect(entry({ sepaReference: "SEPA1" }).reference).toBe("SEPA1");
    expect(entry({}).reference).toBe("");
  });

  it("is empty and flagged when there are several different order IDs", () => {
    const e = entry({ amazonOrderIds: ["302-0000000-0000001", "302-0000000-0000002"], sepaReference: "SEPA1" });
    expect(e.reference).toBe("");
    expect(e.flags).toContain("several-order-ids");
  });
});

describe("toSheetEntry: flags", () => {
  it("flags an Amazon row without an order ID", () => {
    expect(entry({ counterparty: "AMAZON PAYMENTS EUROPE S.C.A." }).flags).toEqual(["amazon-no-order-id"]);
    expect(entry({ counterparty: "AMAZON PAYMENTS EUROPE S.C.A.", amazonOrderIds: ["302-0000000-0000001"] }).flags).toEqual([]);
    expect(entry({ counterparty: "Somebody" }).flags).toEqual([]);
  });

  it("flags unread foreign-currency details", () => {
    expect(entry({ foreignNotRead: true }).flags).toEqual(["foreign-not-read"]);
  });
});

describe("toSheetEntry: a currency exchange", () => {
  const exchange = (amountCents: number, given: Partial<AliasTable>, purpose: string | null = null) => {
    const table: AliasTable = { vendors: [], credits: [], creditDefault: "Other income", ...given };
    const b = row({ kind: "currency-exchange", counterparty: "EXAMPLE EXCHANGE DESK", amountCents, purpose });
    const { category, rule } = toSheetEntry(b, table, "Amazon");
    return { category, rule };
  };
  const desk = { match: "EXAMPLE EXCHANGE", vendor: "Example Exchange" };
  const blank = { category: "", rule: "—" };

  it("takes the vendor rule's Category when money goes out, and its Credit category when money comes in", () => {
    const both = { vendors: [{ ...desk, category: "Travel", creditCategory: "Travel refund" }] };
    expect(exchange(-1000, both)).toEqual({ category: "Travel", rule: "alias" });
    expect(exchange(0, both)).toEqual({ category: "Travel", rule: "alias" });
    expect(exchange(1000, both)).toEqual({ category: "Travel refund", rule: "alias credit category" });
  });

  it("stays blank with no rule, or when the rule gives nothing for its direction", () => {
    expect([exchange(-1000, {}), exchange(1000, {})]).toEqual([blank, blank]);
    expect([exchange(-1000, { vendors: [desk] }), exchange(1000, { vendors: [desk] })]).toEqual([blank, blank]);
    expect(exchange(-1000, { vendors: [{ ...desk, creditCategory: "Travel refund" }] })).toEqual(blank);
    expect(exchange(1000, { vendors: [{ ...desk, category: "Travel" }] })).toEqual(blank);
  });

  it("is never filled by a credit rule or Other credits category", () => {
    const credits = [
      { counterparty: "EXAMPLE EXCHANGE", category: "Bonus" },
      { text: "a bonus", category: "Bonus" },
    ];
    expect(exchange(1000, { credits }, "a bonus")).toEqual(blank);
    expect(exchange(1000, { credits, vendors: [{ ...desk, category: "Travel" }] }, "a bonus")).toEqual(blank);
  });

  it("stays blank when its rule's Credit category is turned off, and says so", () => {
    const off = { vendors: [{ ...desk, category: "Travel", creditCategory: null }] };
    expect(exchange(1000, off)).toEqual({ category: "", rule: "alias credit category, turned off" });
  });
});
