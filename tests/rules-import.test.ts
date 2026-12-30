// rulesFromAliasTable (#66r, plan 66 §4.2 and §4.4): the rows the one-time import writes, pinned by a round trip
// through readRules, orderMatters, and rule text with a bank identifier (Q18 (b)). Synthetic vendors only.

import { describe, expect, it } from "vitest";
import { cell } from "../src/sandbox/fakes/sheets";
import { rulesFromAliasTable, type ImportedRules } from "../src/shared/rules/import";
import { readRules } from "../src/shared/rules/read";
import { CREDITS_HEADERS, TAGS_HEADERS, VENDORS_HEADERS } from "../src/shared/rules/tabs";
import type { CategoryEntry } from "../src/shared/settings";
import { ruleTextProblem } from "../src/shared/rules/text-check";
import type { CellInfo } from "../src/shared/sheet-cells";
import {
  allCategories,
  type AliasTable,
  normaliseName,
  parseAliasTable,
  resolveAlias,
  tagsFor,
} from "../src/tools/import-bank-statement/aliases";

const TODAY = { year: 2026, month: 11, day: 20 };
const IBAN = "DE00123456781234567890";

const tab = (headers: readonly string[], rows: string[][]): CellInfo[][] => [
  headers.map((h) => cell(h)),
  ...rows.map((r) => r.map((t) => cell(t))),
];

/** What readRules makes of the imported rows, every Category on the Categories tab and usable both ways. */
function readBack(imported: ImportedRules, table: AliasTable) {
  const categories: CategoryEntry[] = allCategories(table).map((name, i) => ({
    name,
    row: i + 2,
    usedFor: "both",
    noReceiptBecause: null,
    turnedOffOn: null,
  }));
  return readRules(
    {
      vendors: tab(VENDORS_HEADERS, imported.vendors),
      credits: tab(CREDITS_HEADERS, imported.credits),
      tags: tab(TAGS_HEADERS, imported.tags),
    },
    categories,
    { otherCreditsCategory: imported.otherCreditsCategory },
  );
}

/** The table as readRules gives it back: vendors longest match first (stable), the tag list as a sorted set. */
function expected(table: AliasTable): AliasTable {
  const vendors = [...table.vendors].sort((a, b) => normaliseName(b.match).length - normaliseName(a.match).length);
  const out: AliasTable = { ...table, vendors };
  delete out.tags;
  if (table.tags && table.tags.length > 0) out.tags = [...table.tags].sort();
  return out;
}

const sortedTags = (t: AliasTable): AliasTable => (t.tags ? { ...t, tags: [...t.tags].sort() } : t);

const TABLES: [string, AliasTable][] = [
  ["an empty table", { vendors: [], credits: [], creditDefault: "Other income" }],
  [
    "an empty tag list (tagging off, as today's file)",
    { vendors: [], credits: [], creditDefault: "Other income", tags: [] },
  ],
  [
    "vendors with and without Categories, and a credit Category",
    {
      vendors: [
        { match: "EXAMPLE BOOKS", vendor: "Example Books", category: "Books" },
        { match: "EXAMPLE SHOP MUSTERSTADT", vendor: "Example Shop", category: "Supplies", creditCategory: "Refunds" },
        { match: "EXAMPLE CAFE", vendor: "Example Cafe" },
        { match: "EXAMPLE REFUNDER", vendor: "Example Refunder", creditCategory: "Refunds" },
      ],
      credits: [],
      creditDefault: "Other income",
    },
  ],
  [
    "both kinds of credit rule, in row order",
    {
      vendors: [],
      credits: [
        { text: "interest", category: "Other income" },
        { counterparty: "EXAMPLE PAYER", category: "Refunds" },
        { text: "grant", category: "Grants" },
      ],
      creditDefault: "Other income",
    },
  ],
  [
    "tags with and without months, and a tag no vendor uses",
    {
      vendors: [
        {
          match: "EXAMPLE SHOP",
          vendor: "Example Shop",
          category: "Supplies",
          tags: [{ tag: "Term 1", months: [9, 10, 11, 12] }, { tag: "Events" }],
        },
        { match: "EXAMPLE BOOKS", vendor: "Example Books", tags: [{ tag: "Term 2", months: [1] }] },
      ],
      credits: [{ counterparty: "EXAMPLE PAYER", category: "Refunds" }],
      creditDefault: "Other income",
      tags: ["Events", "Term 1", "Term 2", "Unused"],
    },
  ],
];

describe("rulesFromAliasTable: the round trip", () => {
  it.each(TABLES)("reads back %s as the same table, vendors longest first", (_name, table) => {
    const imported = rulesFromAliasTable(table, TODAY);
    const book = readBack(imported, table);
    expect(book.problems).toEqual([]);
    expect(sortedTags(book.table)).toEqual(expected(table));
    expect(imported.cut).toEqual([]);
    expect(imported.leftOut).toEqual([]);
  });

  it("writes rows in file order, each in its tab's header order, every rule on", () => {
    const imported = rulesFromAliasTable(TABLES[4]![1], TODAY);
    expect(imported.vendors).toEqual([
      ["EXAMPLE SHOP", "Example Shop", "Supplies", "", "", "", ""],
      ["EXAMPLE BOOKS", "Example Books", "", "", "", "", ""],
    ]);
    expect(imported.credits).toEqual([["EXAMPLE PAYER", "", "Refunds", ""]]);
    expect(imported.tags).toEqual([
      ["Term 1", "EXAMPLE SHOP", "Sep, Oct, Nov, Dec", ""],
      ["Events", "EXAMPLE SHOP", "", ""],
      ["Term 2", "EXAMPLE BOOKS", "Jan", ""],
      ["Unused", "", "", ""],
    ]);
    expect(imported.otherCreditsCategory).toBe("Other income");
  });
});

describe("rulesFromAliasTable: orderMatters", () => {
  const table = (...matches: string[]): AliasTable => ({
    vendors: matches.map((match) => ({ match, vendor: match })),
    credits: [],
    creditDefault: "Other income",
  });

  it("finds a shorter match listed before a longer one it starts, by their rows on the Vendors tab", () => {
    expect(
      rulesFromAliasTable(table("EXAMPLE SHOP", "EXAMPLE BOOKS", "Example  Shop Musterstadt"), TODAY).orderMatters,
    ).toEqual([{ shorterRow: 2, longerRow: 4 }]);
  });

  it("finds nothing else: a longer match listed first, or matches that don't start one another", () => {
    expect(rulesFromAliasTable(table("EXAMPLE SHOP MUSTERSTADT", "EXAMPLE SHOP"), TODAY).orderMatters).toEqual([]);
    expect(rulesFromAliasTable(table("EXAMPLE SHOP", "EXAMPLE BOOKS", "SHOP EXAMPLE"), TODAY).orderMatters).toEqual([]);
  });
});

describe("rulesFromAliasTable: a bank identifier in rule text (Q18 (b))", () => {
  it("cuts a match before its first identifier and imports the rule turned off today, listing its row", () => {
    const imported = rulesFromAliasTable(
      {
        vendors: [
          { match: "EXAMPLE BOOKS", vendor: "Example Books" },
          { match: `EXAMPLE SHOP ${IBAN}`, vendor: "Example Shop", category: "Supplies" },
        ],
        credits: [{ counterparty: "EXAMPLE PAYER 12345678", category: "Refunds" }],
        creditDefault: "Other income",
      },
      TODAY,
    );
    expect(imported.vendors).toEqual([
      ["EXAMPLE BOOKS", "Example Books", "", "", "", "", ""],
      ["EXAMPLE SHOP", "Example Shop", "Supplies", "", "", "", "20.11.2026"],
    ]);
    expect(imported.credits).toEqual([["EXAMPLE PAYER", "", "Refunds", "20.11.2026"]]);
    expect(imported.cut).toEqual([
      { tab: "Vendors", row: 3 },
      { tab: "Credits", row: 2 },
    ]);
    expect(imported.leftOut).toEqual([]);
    expect(JSON.stringify(imported)).not.toMatch(/\d{8}/);
  });

  it("leaves out a rule whose cut leaves nothing, and one whose cut repeats a key, listing each", () => {
    const imported = rulesFromAliasTable(
      {
        vendors: [
          { match: IBAN, vendor: "Example Bank" },
          { match: `Example Shop ${IBAN}`, vendor: "Example Shop 2" },
          { match: "EXAMPLE SHOP", vendor: "Example Shop" },
        ],
        credits: [{ text: "12345678", category: "Refunds" }],
        creditDefault: "Other income",
      },
      TODAY,
    );
    expect(imported.vendors).toEqual([["EXAMPLE SHOP", "Example Shop", "", "", "", "", ""]]);
    expect(imported.credits).toEqual([]);
    expect(imported.leftOut).toEqual([
      { tab: "Vendors", entry: 0, why: "nothing left after the cut" },
      // The whole rule it repeats decides its lines.
      { tab: "Vendors", entry: 1, why: "repeats a rule after the cut", takenBy: 2 },
      { tab: "Credits", entry: 0, why: "nothing left after the cut" },
    ]);
    expect(imported.cut).toEqual([]);
  });

  it("leaves out a rule with an identifier outside its match, and the vendor's tag rows with it", () => {
    const imported = rulesFromAliasTable(
      {
        vendors: [{ match: "EXAMPLE SHOP", vendor: `Example Shop ${IBAN}`, tags: [{ tag: "Events" }] }],
        credits: [],
        creditDefault: "Other income",
        tags: ["Events"],
      },
      TODAY,
    );
    expect(imported.vendors).toEqual([]);
    expect(imported.tags).toEqual([["Events", "", "", ""]]);
    expect(imported.leftOut).toEqual([{ tab: "Vendors", entry: 0, why: "a bank identifier outside its match" }]);
  });

  it("reads back a cut rule turned off, with no problem", () => {
    const table: AliasTable = {
      vendors: [{ match: `EXAMPLE SHOP ${IBAN}`, vendor: "Example Shop" }],
      credits: [],
      creditDefault: "Other income",
    };
    const book = readBack(rulesFromAliasTable(table, TODAY), table);
    expect(book.problems).toEqual([]);
    expect(book.table.vendors).toEqual([]);
    expect(book.rows).toMatchObject([{ tab: "Vendors", match: "EXAMPLE SHOP", turnedOffOn: TODAY }]);
  });
});

describe("rulesFromAliasTable never writes a tag that holds a bank identifier (§13)", () => {
  /** Every cell the import would write that the rule-text check refuses. */
  const refused = (rows: string[][]): string[] => rows.flat().filter((text) => ruleTextProblem(text) !== null);

  it("leaves out an allowed tag no vendor uses, listing its place in the tag list", () => {
    const table = parseAliasTable({
      vendors: [{ match: "EXAMPLE SHOP", vendor: "Example Shop", tags: [{ tag: "Events" }] }],
      credits: [],
      creditDefault: "Other income",
      tags: ["Events", "Project 20260001"],
    });
    const imported = rulesFromAliasTable(table, TODAY);
    expect(refused(imported.tags)).toEqual([]);
    expect(imported.tags).toEqual([["Events", "EXAMPLE SHOP", "", ""]]);
    expect(imported.leftOut).toEqual([{ tab: "Tags", entry: 1, why: "a bank identifier in its tag" }]);
  });

  it("leaves out the tag of a vendor left out for that tag's identifier, listing both", () => {
    const table = parseAliasTable({
      vendors: [{ match: "EXAMPLE SHOP", vendor: "Example Shop", tags: [{ tag: "Project 20260001" }] }],
      credits: [],
      creditDefault: "Other income",
      tags: ["Project 20260001"],
    });
    const imported = rulesFromAliasTable(table, TODAY);
    expect(refused(imported.tags)).toEqual([]);
    expect(imported.leftOut).toEqual([
      { tab: "Vendors", entry: 0, why: "a bank identifier outside its match" },
      { tab: "Tags", entry: 0, why: "a bank identifier in its tag" },
    ]);
    expect(JSON.stringify(imported)).not.toMatch(/\d{8}/);
  });
});

describe("rulesFromAliasTable: rows readRules would refuse as repeated keys", () => {
  it("writes a tag a vendor lists twice as one row with both rules' months, so each month keeps its tag", () => {
    const table = parseAliasTable({
      vendors: [
        {
          match: "EXAMPLE SHOP",
          vendor: "Example Shop",
          category: "Supplies",
          tags: [
            { tag: "Term 1", months: [9, 10, 11, 12] },
            { tag: "Term 1", months: [1, 2] },
          ],
        },
      ],
      credits: [],
      creditDefault: "Other income",
      tags: ["Term 1"],
    });
    expect(tagsFor(resolveAlias(table, "EXAMPLE SHOP MUSTERSTADT"), 10)).toEqual(["Term 1"]);

    const imported = rulesFromAliasTable(table, TODAY);
    expect(imported.tags).toEqual([["Term 1", "EXAMPLE SHOP", "Jan, Feb, Sep, Oct, Nov, Dec", ""]]);
    expect(imported.leftOut).toEqual([]);
    const book = readBack(imported, table);
    expect(book.problems).toEqual([]);
    for (const month of [1, 2, 3, 9, 10, 12])
      expect(tagsFor(resolveAlias(book.table, "EXAMPLE SHOP MUSTERSTADT"), month)).toEqual(
        tagsFor(resolveAlias(table, "EXAMPLE SHOP MUSTERSTADT"), month),
      );
  });

  it("writes a tag a vendor lists twice, once for every month, as one row for every month", () => {
    const table = parseAliasTable({
      vendors: [
        { match: "EXAMPLE SHOP", vendor: "Example Shop", tags: [{ tag: "Events", months: [3] }, { tag: "Events" }] },
      ],
      credits: [],
      creditDefault: "Other income",
      tags: ["Events"],
    });
    const imported = rulesFromAliasTable(table, TODAY);
    expect(imported.tags).toEqual([["Events", "EXAMPLE SHOP", "", ""]]);
    expect(readBack(imported, table).problems).toEqual([]);
  });

  it("leaves out a credit rule that repeats an earlier one, which the file's first match never reaches", () => {
    const table = parseAliasTable({
      vendors: [],
      credits: [
        { text: "Refund", category: "Refunds" },
        { counterparty: "EXAMPLE PAYER", category: "Grants" },
        { text: "refund", category: "Other income" },
      ],
      creditDefault: "Other income",
    });
    const imported = rulesFromAliasTable(table, TODAY);
    expect(imported.credits).toEqual([
      ["", "Refund", "Refunds", ""],
      ["EXAMPLE PAYER", "", "Grants", ""],
    ]);
    expect(imported.leftOut).toEqual([{ tab: "Credits", entry: 2, why: "repeats a rule" }]);
    const book = readBack(imported, table);
    expect(book.problems).toEqual([]);
    expect(book.table.credits).toEqual(table.credits.slice(0, 2));
  });
});
