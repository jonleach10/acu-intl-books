// rowsToFill (#66r, plan 66 §4.5 and Q6 (a)): the empty Category and Tag cells adding or changing one vendor rule
// fills, as fill-categories would from that rule, sheet history left out. Synthetic vendors only.

import { describe, expect, it } from "vitest";
import { rowsToFill, type RuleMatchRow } from "../src/shared/rules/match";
import type { AliasTable, VendorAlias } from "../src/tools/import-bank-statement/aliases";
import type { BankRow } from "../src/tools/import-bank-statement/bank-format";

const DAY = { year: 2026, month: 10, day: 8 };

function row(o: Partial<RuleMatchRow> = {}): RuleMatchRow {
  return {
    tab: "(10) October 2026",
    rowIndex: 1,
    date: DAY,
    amountCents: 1000,
    vendor: "Example Shop",
    category: "",
    tag: null,
    ...o,
  };
}

function booking(o: Partial<BankRow> = {}): BankRow {
  return {
    line: 2,
    fileIndex: 0,
    bookingDate: DAY,
    amountCents: -1000,
    kind: "card",
    counterparty: "EXAMPLE SHOP MUSTERSTADT",
    bankCategory: null,
    purpose: null,
    sepaReference: null,
    amazonOrderIds: [],
    foreign: null,
    foreignNotRead: false,
    exchange: null,
    cashFeeCents: null,
    identityText: "EXAMPLE SHOP MUSTERSTADT",
    purchasedAt: null,
    ...o,
  };
}

const OTHERS: AliasTable = {
  vendors: [{ match: "EXAMPLE BOOKS", vendor: "Example Books", category: "Books" }],
  credits: [{ text: "refund", category: "Credit rule category" }],
  creditDefault: "Other income",
};
const RULE: VendorAlias = {
  match: "EXAMPLE SHOP",
  vendor: "Example Shop",
  category: "Supplies",
  creditCategory: "Refunds",
};

const fill = (rule: VendorAlias, rows: RuleMatchRow[], bank: BankRow[], table: AliasTable = OTHERS) =>
  rowsToFill(rule, table, rows, bank, "Example Online Store", 5);

describe("rowsToFill: Categories", () => {
  it("fills a row paired with a booking the rule matches, by the bank", () => {
    const r = row({ vendor: "Shop Example Hand Typed" });
    const b = booking();
    expect(fill(RULE, [r], [b]).categories).toEqual([{ row: r, category: "Supplies", source: "bank", booking: b }]);
  });

  it("fills a row by its vendor name when no booking pairs", () => {
    const r = row();
    expect(fill(RULE, [r], []).categories).toEqual([
      { row: r, category: "Supplies", source: "vendor name", booking: null },
    ]);
  });

  it("gives a credit the rule's Credit category", () => {
    const r = row({ amountCents: 2500 });
    const b = booking({ amountCents: 2500 });
    expect(fill(RULE, [r], [b]).categories).toMatchObject([{ category: "Refunds", source: "bank" }]);
  });

  it("fills no credit the rule has no Credit category for: the credit rules or Other credits category decide it", () => {
    const r = row({ amountCents: 2500 });
    const b = booking({ amountCents: 2500 });
    expect(fill({ match: "EXAMPLE SHOP", vendor: "Example Shop", category: "Supplies" }, [r], [b]).categories).toEqual(
      [],
    );
  });

  it("never lists a filled row", () => {
    expect(fill(RULE, [row({ category: "Travel" })], [booking()]).categories).toEqual([]);
  });

  it("lists no row another rule decides: a longer match, or another vendor", () => {
    const longer: AliasTable = {
      ...OTHERS,
      vendors: [...OTHERS.vendors, { match: "EXAMPLE SHOP MUSTERSTADT", vendor: "Example Shop Musterstadt", category: "Travel" }],
    };
    const shopMusterstadt = row({ vendor: "Example Shop Musterstadt" });
    const books = row({ vendor: "Example Books", rowIndex: 2 });
    expect(fill(RULE, [shopMusterstadt, books], [booking()], longer).categories).toEqual([]);
  });

  it("takes an edited rule in place of the one with its Bank text", () => {
    const table: AliasTable = {
      ...OTHERS,
      vendors: [...OTHERS.vendors, { match: "example shop", vendor: "Old name" }],
    };
    const r = row();
    expect(fill(RULE, [r], [], table).categories).toEqual([
      { row: r, category: "Supplies", source: "vendor name", booking: null },
    ]);
  });

  it("goes by the booking's bank text alone when there is one, as the import does, whatever the Vendor cell says", () => {
    const unknown = booking({ counterparty: "EXAMPLE UNKNOWN" });
    expect(fill(RULE, [row()], [unknown]).categories).toEqual([]);
    expect(fill(RULE, [row()], []).categories).toHaveLength(1);
  });

  it("gives a booking to the filled row it fits first, so its empty twin goes by the vendor name", () => {
    const [filled, empty] = [row({ category: "Travel" }), row({ rowIndex: 2 })];
    expect(fill(RULE, [filled, empty], [booking()]).categories).toEqual([
      { row: empty, category: "Supplies", source: "vendor name", booking: null },
    ]);
  });

  it("fills nothing for a rule with a blank Bank text", () => {
    expect(fill({ ...RULE, match: " " }, [row({ tag: "" })], [booking()])).toEqual({ categories: [], tags: [] });
  });

  it("leaves sheet history out: a vendor the rule doesn't name gets nothing", () => {
    expect(fill(RULE, [row({ vendor: "Another Vendor" })], []).categories).toEqual([]);
  });
});

describe("rowsToFill: Tags", () => {
  const tagged: VendorAlias = { ...RULE, tags: [{ tag: "Term 1", months: [9, 10] }, { tag: "Events" }] };

  it("fills an empty Tag with the rule's tags for the row's month", () => {
    const r = row({ tag: "" });
    expect(fill(tagged, [r], []).tags).toEqual([
      { row: r, tags: ["Term 1", "Events"], source: "vendor name", booking: null },
    ]);
    const november = row({ tag: "", date: { year: 2026, month: 11, day: 3 } });
    expect(fill(tagged, [november], []).tags).toMatchObject([{ tags: ["Events"] }]);
  });

  it("goes by the booking's month when there is one, as the import does", () => {
    const lastOfOctober = row({ tag: "", date: { year: 2026, month: 10, day: 31 } });
    const inNovember = booking({ bookingDate: { year: 2026, month: 11, day: 1 } });
    expect(fill(tagged, [lastOfOctober], [inNovember]).tags).toMatchObject([{ tags: ["Events"], source: "bank" }]);
  });

  it("never lists a filled Tag, a tab with no Tag column, or a rule with no tags", () => {
    expect(fill(tagged, [row({ tag: "Other" }), row({ tag: null, rowIndex: 2 })], []).tags).toEqual([]);
    expect(fill(RULE, [row({ tag: "" })], []).tags).toEqual([]);
  });
});
