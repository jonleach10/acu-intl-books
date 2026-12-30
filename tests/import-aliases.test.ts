import { describe, expect, it } from "vitest";
import {
  allCategories,
  creditCategory,
  parseAliasTable,
  resolveAlias,
  tagsFor,
  type AliasTable,
  type VendorAlias,
} from "../src/tools/import-bank-statement/aliases";

const TABLE: AliasTable = {
  vendors: [
    { match: "KAUFMUSTER MUSTERSTADT", vendor: "Kaufmuster" },
    { match: "Kaufmuster", vendor: "Kaufmuster Other" },
    { match: "Account management", vendor: "Account Management", category: "Bank Fees" },
    { match: "Stadtwerke Beispiel", vendor: "Stadtwerke", category: "Utilities", creditCategory: "Utilities" },
    { match: "AMAZON PAYMENTS EUROPE", vendor: "Amazon" },
  ],
  credits: [
    { counterparty: "AMAZON", category: "refund" },
    { text: "Erstattung", category: "refund" },
  ],
  creditDefault: "PAYMENT",
};

const credit = (counterparty: string, over: { purpose?: string | null; identityText?: string } = {}) => ({
  counterparty,
  purpose: over.purpose ?? null,
  identityText: over.identityText ?? "",
});

describe("parseAliasTable", () => {
  const valid = {
    vendors: [{ match: "A", vendor: "B", category: "C", creditCategory: "D" }],
    credits: [{ counterparty: "X", category: "refund" }, { text: "Y", category: "refund" }],
    creditDefault: "PAYMENT",
  };

  it("accepts a valid table", () => {
    expect(parseAliasTable(valid)).toEqual(valid);
  });

  it("accepts an empty list of vendors and credits", () => {
    expect(parseAliasTable({ vendors: [], credits: [], creditDefault: "PAYMENT" }).vendors).toEqual([]);
  });

  it.each([
    ["not an object", "x", /object/],
    ["vendors missing", { credits: [], creditDefault: "P" }, /vendors/],
    ["an entry that is not an object", { ...valid, vendors: ["x"] }, /vendors\[0\]/],
    ["an empty match", { ...valid, vendors: [{ match: " ", vendor: "B" }] }, /vendors\[0\].*match/],
    ["a missing vendor", { ...valid, vendors: [{ match: "A" }] }, /vendors\[0\].*vendor/],
    ["an empty category", { ...valid, vendors: [{ match: "A", vendor: "B", category: "" }] }, /vendors\[0\].*category/],
    ["an empty creditCategory", { ...valid, vendors: [{ match: "A", vendor: "B", creditCategory: 3 }] }, /vendors\[0\].*creditCategory/],
    ["an unknown key", { ...valid, vendors: [{ match: "A", vendor: "B", catgory: "C" }] }, /vendors\[0\].*catgory/],
    ["a credit with both counterparty and text", { ...valid, credits: [{ counterparty: "A", text: "B", category: "c" }] }, /credits\[0\]/],
    ["a credit with neither", { ...valid, credits: [{ category: "c" }] }, /credits\[0\]/],
    ["a credit without category", { ...valid, credits: [{ text: "A" }] }, /credits\[0\].*category/],
    ["a missing creditDefault", { vendors: [], credits: [] }, /creditDefault/],
  ])("rejects %s, naming the entry", (_name, json, message) => {
    expect(() => parseAliasTable(json)).toThrow(message);
  });

  it("rejects a duplicate match, however it is spelled, naming both entries", () => {
    const json = { ...valid, vendors: [{ match: "A  B", vendor: "x" }, { match: "c", vendor: "y" }, { match: " a b ", vendor: "z" }] };
    expect(() => parseAliasTable(json)).toThrow(/vendors\[2\].*vendors\[0\]/);
  });
});

describe("resolveAlias", () => {
  it("matches a case-insensitive, whitespace-collapsed prefix", () => {
    expect(resolveAlias(TABLE, "  kaufmuster   musterstadt 1207 ")?.vendor).toBe("Kaufmuster");
    expect(resolveAlias(TABLE, "ACCOUNT MANAGEMENT")?.vendor).toBe("Account Management");
  });

  it("lets the first entry win", () => {
    expect(resolveAlias(TABLE, "Kaufmuster Musterstadt EG")?.vendor).toBe("Kaufmuster");
    expect(resolveAlias(TABLE, "Kaufmuster Beispielstadt")?.vendor).toBe("Kaufmuster Other");
  });

  it("does not match in the middle of a counterparty, and gives null for an unknown one", () => {
    expect(resolveAlias(TABLE, "THE KAUFMUSTER MUSTERSTADT")).toBeNull();
    expect(resolveAlias(TABLE, "Somebody Else")).toBeNull();
  });
});

describe("creditCategory", () => {
  it("takes the first matching credit rule by counterparty prefix, then by text", () => {
    expect(creditCategory(TABLE, null, credit("Amazon Payments"))).toEqual({ category: "refund", rule: "credit rule: AMAZON" });
    expect(creditCategory(TABLE, null, credit("Somebody", { purpose: "Ihre erstattung 5" }))).toEqual({
      category: "refund",
      rule: "credit rule: Erstattung",
    });
    expect(creditCategory(TABLE, null, credit("Somebody", { identityText: "text ERSTATTUNG text" })).category).toBe("refund");
  });

  it("falls back to creditDefault", () => {
    expect(creditCategory(TABLE, null, credit("Somebody"))).toEqual({ category: "PAYMENT", rule: "default PAYMENT" });
  });

  it("uses the alias's creditCategory first, and never its debit category", () => {
    const stadtwerke = resolveAlias(TABLE, "Stadtwerke Beispiel SE")!;
    expect(creditCategory(TABLE, stadtwerke, credit("Stadtwerke Beispiel SE"))).toEqual({
      category: "Utilities",
      rule: "alias credit category",
    });
    const bank = resolveAlias(TABLE, "Account management")!;
    expect(creditCategory(TABLE, bank, credit("Account management")).category).toBe("PAYMENT");
  });

  it("lets an alias creditCategory beat a credit rule", () => {
    const table: AliasTable = { ...TABLE, vendors: [{ match: "Amazon", vendor: "Amazon", creditCategory: "Other" }] };
    expect(creditCategory(table, resolveAlias(table, "Amazon EU")!, credit("Amazon EU")).category).toBe("Other");
  });
});

describe("allCategories", () => {
  it("lists every category the table can write, once", () => {
    expect(allCategories(TABLE).sort()).toEqual(["Bank Fees", "PAYMENT", "Utilities", "refund"]);
  });
});

describe("tags in the alias file", () => {
  const base = { credits: [], creditDefault: "PAYMENT" };
  const parse = (vendors: unknown[], tags?: unknown) => parseAliasTable({ ...base, vendors, ...(tags === undefined ? {} : { tags }) });

  it("accepts a tag list and vendor tag rules", () => {
    const table = parse([{ match: "A", vendor: "B", tags: [{ tag: "Book club" }, { tag: "Field trips", months: [3, 4] }] }], ["Book club", "Field trips"]);
    expect(table.tags).toEqual(["Book club", "Field trips"]);
    expect(table.vendors[0]!.tags).toEqual([{ tag: "Book club" }, { tag: "Field trips", months: [3, 4] }]);
  });

  it("leaves tags off when the list is missing", () => {
    expect(parse([{ match: "A", vendor: "B" }]).tags).toBeUndefined();
  });

  it("rejects a rule for a tag that is not in the list", () => {
    expect(() => parse([{ match: "A", vendor: "B", tags: [{ tag: "Nope" }] }], ["Book club"])).toThrow(/vendors\[0\]\.tags\[0\].*"Nope"/);
    expect(() => parse([{ match: "A", vendor: "B", tags: [{ tag: "Book club" }] }])).toThrow(/not in "tags"/);
  });

  it("rejects months outside 1-12, non-integers and an empty list", () => {
    const rule = (months: unknown) => [{ match: "A", vendor: "B", tags: [{ tag: "Book club", months }] }];
    expect(() => parse(rule([0]), ["Book club"])).toThrow(/months/);
    expect(() => parse(rule([13]), ["Book club"])).toThrow(/months/);
    expect(() => parse(rule([2.5]), ["Book club"])).toThrow(/months/);
    expect(() => parse(rule([]), ["Book club"])).toThrow(/months/);
  });

  it("rejects an unknown key, a blank tag and a tag with a comma", () => {
    expect(() => parse([{ match: "A", vendor: "B", tags: [{ tag: "Book club", x: 1 }] }], ["Book club"])).toThrow(/unknown key/);
    expect(() => parse([], [""])).toThrow(/tags/);
    expect(() => parse([], ["A, B"])).toThrow(/comma/);
  });
});

describe("tagsFor", () => {
  const alias: VendorAlias = {
    match: "XYZ",
    vendor: "XYZ BUS",
    tags: [{ tag: "Field trips", months: [3, 4] }, { tag: "Open day/Garden party", months: [1, 8] }, { tag: "Book club" }],
  };

  it("returns the tags that apply in the month, in rule order", () => {
    expect(tagsFor(alias, 3)).toEqual(["Field trips", "Book club"]);
    expect(tagsFor(alias, 8)).toEqual(["Open day/Garden party", "Book club"]);
    expect(tagsFor(alias, 6)).toEqual(["Book club"]);
  });

  it("returns nothing without an alias or rules, and each tag once", () => {
    expect(tagsFor(null, 3)).toEqual([]);
    expect(tagsFor({ match: "A", vendor: "B" }, 3)).toEqual([]);
    expect(tagsFor({ match: "A", vendor: "B", tags: [{ tag: "Book club" }, { tag: "Book club", months: [3] }] }, 3)).toEqual(["Book club"]);
  });
});
