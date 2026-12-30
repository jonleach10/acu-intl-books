// A payment in whose rule, or whose Other credits category, names a turned-off Category gets no Category: from the
// rule tabs through to what the import, fill-categories and the rule offer give it. An alias file can't say it, so it
// never happens to one. Synthetic vendors only.

import { describe, expect, it } from "vitest";
import { cell } from "../src/sandbox/fakes/sheets";
import { parseDate } from "../src/shared/dates";
import { rowsToFill } from "../src/shared/rules/match";
import { planOffer } from "../src/shared/rules/offer";
import { readRules } from "../src/shared/rules/read";
import { CREDITS_HEADERS, TAGS_HEADERS, VENDORS_HEADERS } from "../src/shared/rules/tabs";
import type { CategoryEntry } from "../src/shared/settings";
import type { CellInfo } from "../src/shared/sheet-cells";
import { planCategories, sheetHistory } from "../src/tools/fill-categories/plan";
import { allCategories, parseAliasTable } from "../src/tools/import-bank-statement/aliases";
import type { BankRow } from "../src/tools/import-bank-statement/bank-format";
import { toSheetEntry } from "../src/tools/import-bank-statement/entries";

const DAY = parseDate("08.10.2026");
const STORE = "Example Online Store";

const category = (name: string, usedFor: CategoryEntry["usedFor"], off = false): CategoryEntry => ({
  name,
  row: 2,
  usedFor,
  noReceiptBecause: null,
  turnedOffOn: off ? parseDate("01.10.2026") : null,
});
const CATEGORIES = [
  category("Books", "debit"),
  category("Old refunds", "credit", true),
  category("Refunds", "credit"),
  category("Other income", "credit"),
  category("Old income", "credit", true),
];

type Cells = Record<string, string>;
const tab = (headers: readonly string[], rows: Cells[]): CellInfo[][] => [
  headers.map((h) => cell(h)),
  ...rows.map((r) => headers.map((h) => cell(r[h] ?? ""))),
];

/** Rules whose Category for a payment in is turned off, beside ones that would claim the payment next. */
const book = (otherCreditsCategory: string) =>
  readRules(
    {
      vendors: tab(VENDORS_HEADERS, [
        {
          "Bank text starts with": "EXAMPLE BOOKS",
          Vendor: "Example Books",
          Category: "Books",
          "Credit category": "Old refunds",
        },
        { "Bank text starts with": "EXAMPLE CAFE", Vendor: "Example Cafe", Category: "Books" },
      ]),
      credits: tab(CREDITS_HEADERS, [
        { "Counterparty starts with": "EXAMPLE PAYER", Category: "Old refunds" },
        { "Text contains": "bonus", Category: "Refunds" },
      ]),
      tags: tab(TAGS_HEADERS, []),
    },
    CATEGORIES,
    { otherCreditsCategory },
  );
const ON = book("Other income").table;
const OFF = book("Old income").table;

const booking = (o: Partial<BankRow> = {}): BankRow => ({
  line: 2,
  fileIndex: 0,
  bookingDate: DAY,
  amountCents: 1000,
  kind: "transfer",
  counterparty: "EXAMPLE BOOKS CARD 12",
  bankCategory: null,
  purpose: null,
  sepaReference: null,
  amazonOrderIds: [],
  foreign: null,
  foreignNotRead: false,
  exchange: null,
  cashFeeCents: null,
  identityText: "",
  purchasedAt: null,
  ...o,
});
const imported = (table: typeof ON, o: Partial<BankRow> = {}) => {
  const { category, rule } = toSheetEntry(booking(o), table, STORE);
  return { category, rule };
};

describe("a payment in whose rule names a turned-off Category", () => {
  it("gets none from its vendor rule, not a credit rule's or Other credits category", () => {
    expect(imported(ON, { purpose: "a bonus" })).toEqual({
      category: "",
      rule: "alias credit category, turned off",
    });
  });

  it("gets none from its credit rule, not a later rule's or Other credits category", () => {
    expect(imported(ON, { counterparty: "EXAMPLE PAYER", purpose: "a bonus" })).toEqual({
      category: "",
      rule: "credit rule: EXAMPLE PAYER, turned off",
    });
  });

  it("leaves the rule's payments out, and payments in that other rules decide, as they are", () => {
    expect(imported(ON, { amountCents: -1000 }).category).toBe("Books");
    expect(imported(ON, { counterparty: "EXAMPLE CAFE", purpose: "a bonus" }).category).toBe("Refunds");
    expect(imported(ON, { counterparty: "EXAMPLE CAFE" }).category).toBe("Other income");
  });
});

describe("a payment in that nothing claims, when Other credits category is turned off", () => {
  it("gets no Category", () => {
    expect(imported(OFF, { counterparty: "EXAMPLE UNKNOWN" })).toEqual({ category: "", rule: "default, turned off" });
    expect(imported(OFF, { counterparty: "EXAMPLE CAFE" }).category).toBe("");
  });

  it("still gets a credit rule's when one claims it", () => {
    expect(imported(OFF, { counterparty: "EXAMPLE CAFE", purpose: "a bonus" }).category).toBe("Refunds");
  });
});

describe("the Categories the rules can write", () => {
  it("leave out a turned-off one, so the import doesn't look for it in the dropdown", () => {
    expect(allCategories(ON).sort()).toEqual(["Books", "Other income", "Refunds"]);
    expect(allCategories(OFF).sort()).toEqual(["Books", "Refunds"]);
  });
});

describe("filling an empty Category", () => {
  const row = (vendor: string) => ({ tab: "(10) October 2026", rowIndex: 1, date: DAY, amountCents: 1000, vendor });
  const plan = (vendor: string, bank: BankRow[], history: { vendor: string; category: string }[] = []) =>
    planCategories([row(vendor)], bank, OFF, STORE, sheetHistory(history), 5)[0]!;

  it("leaves a payment in empty, and never takes its vendor's Category for payments out or its usual one", () => {
    const usual = Array.from({ length: 3 }, () => ({ vendor: "Example Books", category: "Books" }));
    expect(plan("Example Books", [booking()], usual)).toMatchObject({ status: "needs-you" });
    expect(plan("Example Cafe", [booking({ counterparty: "EXAMPLE CAFE" })])).toMatchObject({ status: "needs-you" });
  });

  it("never takes a turned-off Other credits category from the sheet's history, as when it was on", () => {
    const usual = Array.from({ length: 3 }, () => ({ vendor: "Example Marketplace", category: "Old income" }));
    expect(plan("Example Marketplace", [], usual)).toMatchObject({ status: "needs-you" });
    const out = booking({ counterparty: "EXAMPLE MARKETPLACE", amountCents: -1000 });
    expect(plan("Example Marketplace", [out], usual)).toMatchObject({ status: "needs-you" });
  });

  it("still fills a payment out, a currency exchange out, and a row with no booking by the vendor's name", () => {
    const filled = { status: "fill", category: "Books" };
    expect(plan("Example Books", [booking({ amountCents: -1000 })])).toMatchObject({ ...filled, source: "bank" });
    const exchange = { kind: "currency-exchange" } as const;
    expect(plan("Example Books", [booking({ ...exchange, amountCents: -1000 })])).toMatchObject({
      ...filled,
      source: "bank",
    });
    expect(plan("Example Books", [booking(exchange)])).toMatchObject({ status: "needs-you" });
    expect(plan("Example Books", [])).toMatchObject({ ...filled, source: "vendor name" });
  });
});

describe("the matcher and the rule offer", () => {
  // tests/rules-match-lines.test.ts holds the matcher beside the import for these rules too.
  it("fill nothing with a rule for the payment in it gives no Category", () => {
    const row = { tab: "(10) October 2026", rowIndex: 1, date: DAY, amountCents: 1000, vendor: "", category: "" };
    const lines = [{ ...row, tag: null, booking: booking() }];
    expect(rowsToFill(ON.vendors[0]!, ON, lines, [], STORE, 5).categories).toEqual([]);
  });

  it("offer to change the rule when the admin gives the payment in another Category", () => {
    const line = {
      tab: "(10) October 2026",
      date: DAY,
      amountCents: 1000,
      vendor: "Example Books",
      booking: booking(),
    };
    expect(planOffer(line, { category: "Refunds" }, book("Other income"), CATEGORIES).offers).toMatchObject([
      {
        kind: "change",
        rule: { match: "EXAMPLE BOOKS", category: "Books", creditCategory: "Refunds" },
        sets: ["creditCategory"],
        sentences: ["The vendor rule for EXAMPLE BOOKS gives no Credit Category."],
      },
    ]);
  });
});

describe("an alias file", () => {
  const file = { vendors: [{ match: "A", vendor: "B" }], credits: [], creditDefault: "Other income" };

  it("can't hold a rule or a default without its Category, so none of this happens to one", () => {
    for (const none of [null, "", " "]) {
      expect(() => parseAliasTable({ ...file, creditDefault: none })).toThrow(/creditDefault/);
      expect(() => parseAliasTable({ ...file, credits: [{ text: "x", category: none }] })).toThrow(/credits\[0\]/);
      const vendors = [{ match: "A", vendor: "B", creditCategory: none }];
      expect(() => parseAliasTable({ ...file, vendors })).toThrow(/vendors\[0\]\.creditCategory/);
    }
  });
});
