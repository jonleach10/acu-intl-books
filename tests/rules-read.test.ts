// readRules (#66r, plan 66 §4.2): the Vendors, Credits and Tags tabs into today's AliasTable, every row kept, and
// each problem naming its tab and row. Synthetic vendors and DE00 IBANs only.

import { describe, expect, it } from "vitest";
import { cell } from "../src/sandbox/fakes/sheets";
import { toSheetsSerial } from "../src/shared/dates";
import { readRules, type RuleTabs } from "../src/shared/rules/read";
import { CREDITS_HEADERS, TAGS_HEADERS, VENDORS_HEADERS } from "../src/shared/rules/tabs";
import type { CategoryEntry } from "../src/shared/settings";
import type { CellInfo } from "../src/shared/sheet-cells";
import { resolveAlias } from "../src/tools/import-bank-statement/aliases";

/** A tab's cells: the header in the given order, then each row's cells by header name (row 2 onwards). */
function tab(headers: readonly string[], rows: Record<string, string>[]): CellInfo[][] {
  return [headers.map((h) => cell(h)), ...rows.map((r) => headers.map((h) => cell(r[h] ?? "")))];
}

const vendor = (match: string, name: string, more: Record<string, string> = {}): Record<string, string> => ({
  "Bank text starts with": match,
  Vendor: name,
  ...more,
});

function tabs(
  vendors: Record<string, string>[],
  credits: Record<string, string>[] = [],
  tags: Record<string, string>[] = [],
): RuleTabs {
  return {
    vendors: tab(VENDORS_HEADERS, vendors),
    credits: tab(CREDITS_HEADERS, credits),
    tags: tab(TAGS_HEADERS, tags),
  };
}

const category = (name: string, usedFor: CategoryEntry["usedFor"] = "both", off = false): CategoryEntry => ({
  name,
  row: 2,
  usedFor,
  noReceiptBecause: null,
  turnedOffOn: off ? { year: 2026, month: 11, day: 1 } : null,
});

const CATEGORIES = [
  category("Books", "debit"),
  category("Supplies", "debit"),
  category("Refunds", "credit"),
  category("Other income", "credit"),
  category("Travel"),
];
const SETTINGS = { otherCreditsCategory: "Other income" };

describe("readRules: the table", () => {
  it("reads every tab by header, whatever the column order, into today's AliasTable", () => {
    const book = readRules(
      {
        vendors: tab([...VENDORS_HEADERS].reverse(), [
          vendor("EXAMPLE BOOKS", "Example Books", { Category: "Books", "Credit category": "Refunds" }),
        ]),
        credits: tab([...CREDITS_HEADERS].reverse(), [
          { "Counterparty starts with": "EXAMPLE PAYER", Category: "Refunds" },
          { "Text contains": "interest", Category: "Other income" },
        ]),
        tags: tab([...TAGS_HEADERS].reverse(), [
          { Tag: "Term 1", "Vendor rule": "example books", Months: "Sep, Oct, 11, December" },
          { Tag: "Events" },
        ]),
      },
      CATEGORIES,
      SETTINGS,
    );
    expect(book.problems).toEqual([]);
    expect(book.table).toEqual({
      vendors: [
        {
          match: "EXAMPLE BOOKS",
          vendor: "Example Books",
          category: "Books",
          creditCategory: "Refunds",
          tags: [{ tag: "Term 1", months: [9, 10, 11, 12] }],
        },
      ],
      credits: [
        { counterparty: "EXAMPLE PAYER", category: "Refunds" },
        { text: "interest", category: "Other income" },
      ],
      creditDefault: "Other income",
      tags: ["Term 1", "Events"],
    });
  });

  it("orders vendor rules longest first, so the longer match wins whatever the row order", () => {
    for (const order of [
      [vendor("EXAMPLE SHOP", "Example Shop"), vendor("EXAMPLE SHOP MUSTERSTADT", "Example Shop Musterstadt")],
      [vendor("EXAMPLE SHOP MUSTERSTADT", "Example Shop Musterstadt"), vendor("EXAMPLE SHOP", "Example Shop")],
    ]) {
      const { table } = readRules(tabs(order), CATEGORIES, SETTINGS);
      expect(table.vendors.map((v) => v.match)).toEqual(["EXAMPLE SHOP MUSTERSTADT", "EXAMPLE SHOP"]);
      expect(resolveAlias(table, "EXAMPLE SHOP MUSTERSTADT MITTE")?.vendor).toBe("Example Shop Musterstadt");
      expect(resolveAlias(table, "EXAMPLE SHOP BEISPIELDORF")?.vendor).toBe("Example Shop");
    }
  });

  it("keeps vendor rules of one length in row order, and credit rules in row order", () => {
    const { table } = readRules(
      tabs(
        [vendor("SHOP B", "B"), vendor("SHOP A", "A")],
        [
          { "Text contains": "zeta", Category: "Refunds" },
          { "Text contains": "alpha", Category: "Refunds" },
        ],
      ),
      CATEGORIES,
      SETTINGS,
    );
    expect(table.vendors.map((v) => v.match)).toEqual(["SHOP B", "SHOP A"]);
    expect(table.credits.map((c) => c.text)).toEqual(["zeta", "alpha"]);
  });

  it("leaves a turned-off rule out of the table and keeps it in rows, with its sheet row and key", () => {
    const book = readRules(
      tabs(
        [
          vendor("EXAMPLE BOOKS", "Example Books"),
          vendor("EXAMPLE SHOP", "Example Shop", { "Turned off on": "01.10.2026" }),
        ],
        [{ "Text contains": "Interest", Category: "Refunds", "Turned off on": "02.10.2026" }],
        [{ Tag: "Events", "Turned off on": "03.10.2026" }],
      ),
      CATEGORIES,
      SETTINGS,
    );
    expect(book.problems).toEqual([]);
    expect(book.table.vendors.map((v) => v.match)).toEqual(["EXAMPLE BOOKS"]);
    expect(book.table.credits).toEqual([]);
    expect(book.rows.map((r) => [r.tab, r.row, r.key, r.turnedOffOn])).toEqual([
      ["Vendors", 2, "example books", null],
      ["Vendors", 3, "example shop", { year: 2026, month: 10, day: 1 }],
      ["Credits", 2, "text contains: interest", { year: 2026, month: 10, day: 2 }],
      ["Tags", 2, "events|", { year: 2026, month: 10, day: 3 }],
    ]);
  });

  it("reads a Turned off on entered as a date", () => {
    const date = { year: 2026, month: 9, day: 30 };
    const cells = tab(VENDORS_HEADERS, [vendor("EXAMPLE SHOP", "Example Shop")]);
    cells[1]![VENDORS_HEADERS.indexOf("Turned off on")] = cell("9/30/2026", toSheetsSerial(date));
    const book = readRules({ ...tabs([]), vendors: cells }, CATEGORIES, SETTINGS);
    expect(book.problems).toEqual([]);
    expect(book.rows[0]!.turnedOffOn).toEqual(date);
  });

  it("refuses a plain number in Turned off on, such as the year alone, naming the row", () => {
    const cells = tab(VENDORS_HEADERS, [vendor("EXAMPLE SHOP", "Example Shop")]);
    cells[1]![VENDORS_HEADERS.indexOf("Turned off on")] = cell("2026", 2026);
    const book = readRules({ ...tabs([]), vendors: cells }, CATEGORIES, SETTINGS);
    expect(book.problems).toEqual([
      {
        level: "error",
        tab: "Vendors",
        row: 2,
        message: `Vendors row 2, EXAMPLE SHOP: Turned off on "2026" isn't a date written DD.MM.YYYY.`,
      },
    ]);
    expect(book.table.vendors).toEqual([]);
  });

  it("reads the two flag columns as Yes or blank", () => {
    const book = readRules(
      tabs([vendor("EXAMPLE SHOP", "Example Shop", { "Never send to Claude": "yes", "Don't offer again": "" })]),
      CATEGORIES,
      SETTINGS,
    );
    expect(book.rows[0]).toMatchObject({ neverSendToClaude: true, dontOfferAgain: false });
  });

  it("turns tagging off when no Tags row is on, as an alias file without tags does", () => {
    const { table } = readRules(tabs([vendor("EXAMPLE SHOP", "Example Shop")], [], []), CATEGORIES, SETTINGS);
    expect(table).not.toHaveProperty("tags");
  });

  it("gives a vendor no tag from a turned-off Tags row, and keeps a blank Months for every month", () => {
    const { table } = readRules(
      tabs(
        [vendor("EXAMPLE SHOP", "Example Shop")],
        [],
        [
          { Tag: "Events", "Vendor rule": "EXAMPLE SHOP" },
          { Tag: "Term 1", "Vendor rule": "EXAMPLE SHOP", "Turned off on": "01.09.2026" },
        ],
      ),
      CATEGORIES,
      SETTINGS,
    );
    expect(table.vendors[0]!.tags).toEqual([{ tag: "Events" }]);
    expect(table.tags).toEqual(["Events"]);
  });

  it("skips empty rows", () => {
    const book = readRules(tabs([{}, vendor("EXAMPLE SHOP", "Example Shop"), {}]), CATEGORIES, SETTINGS);
    expect(book.problems).toEqual([]);
    expect(book.rows.map((r) => r.row)).toEqual([3]);
  });
});

describe("readRules: a Vendors row that only carries a flag", () => {
  it.each([
    ["Don't offer again", { neverSendToClaude: false, dontOfferAgain: true }],
    ["Never send to Claude", { neverSendToClaude: true, dontOfferAgain: false }],
  ])("reads bank text with only %s, in rows and never in the table", (flag, flags) => {
    const book = readRules(tabs([vendor("EXAMPLE SHOP", "", { [flag]: "Yes" })]), CATEGORIES, SETTINGS);
    expect(book.problems).toEqual([]);
    expect(book.rows).toEqual([
      {
        tab: "Vendors",
        row: 2,
        key: "example shop",
        turnedOffOn: null,
        match: "EXAMPLE SHOP",
        vendor: "",
        category: null,
        creditCategory: null,
        ...flags,
      },
    ]);
    expect(book.table.vendors).toEqual([]);
  });

  it("still refuses a flagged row with a Category or a Credit category and no Vendor", () => {
    const book = readRules(
      tabs([
        vendor("EXAMPLE SHOP", "", { "Don't offer again": "Yes", Category: "Supplies" }),
        vendor("EXAMPLE BOOKS", "", { "Don't offer again": "Yes", "Credit category": "Refunds" }),
      ]),
      CATEGORIES,
      SETTINGS,
    );
    expect(book.problems.map((p) => [p.level, p.row, p.message])).toEqual([
      ["error", 2, "Vendors row 2, EXAMPLE SHOP: Fill in its Vendor."],
      ["error", 3, "Vendors row 3, EXAMPLE BOOKS: Fill in its Vendor."],
    ]);
    expect(book.table.vendors).toEqual([]);
  });

  it("still refuses a row with no Vendor and nothing else, or with a flag that isn't Yes", () => {
    const book = readRules(
      tabs([vendor("EXAMPLE SHOP", ""), vendor("EXAMPLE BOOKS", "", { "Don't offer again": "maybe" })]),
      CATEGORIES,
      SETTINGS,
    );
    expect(book.problems.map((p) => [p.row, p.message])).toEqual([
      [2, "Vendors row 2, EXAMPLE SHOP: Fill in its Vendor."],
      [3, "Vendors row 3, EXAMPLE BOOKS: Fill in its Vendor."],
      [3, `Vendors row 3, EXAMPLE BOOKS: Don't offer again "maybe" isn't Yes or blank.`],
    ]);
  });

  it("still refuses a repeat of its bank text, so a rule can't be added beside it unseen", () => {
    const book = readRules(
      tabs([vendor("EXAMPLE SHOP", "", { "Don't offer again": "Yes" }), vendor("example shop", "Example Shop")]),
      CATEGORIES,
      SETTINGS,
    );
    expect(book.problems.map((p) => p.message)).toEqual([
      "Vendors rows 2 and 3 both start with EXAMPLE SHOP: Keep one.",
    ]);
  });
});

describe("readRules: Categories", () => {
  it("warns about a rule whose Category is turned off, and the rule fills nothing for it (Q9 (a))", () => {
    const book = readRules(
      tabs([vendor("EXAMPLE BOOKS", "Example Books", { Category: "Books", "Credit category": "Refunds" })]),
      [category("Books", "debit", true), category("Refunds", "credit"), category("Other income", "credit")],
      SETTINGS,
    );
    expect(book.problems).toEqual([
      {
        level: "warning",
        tab: "Vendors",
        row: 2,
        message: 'Vendors row 2, EXAMPLE BOOKS: Category "Books" is turned off, so the rule fills nothing for it.',
      },
    ]);
    expect(book.table.vendors).toEqual([
      { match: "EXAMPLE BOOKS", vendor: "Example Books", creditCategory: "Refunds" },
    ]);
  });

  it("skips the Category check with one warning while the Categories tab is empty (Q15 (b))", () => {
    const book = readRules(
      tabs(
        [vendor("EXAMPLE BOOKS", "Example Books", { Category: "Anything" })],
        [{ "Text contains": "x", Category: "Else" }],
      ),
      [],
      { otherCreditsCategory: "Whatever" },
    );
    expect(book.problems).toEqual([
      {
        level: "warning",
        tab: "Categories",
        row: null,
        message: "The Categories tab is empty, so rule Categories are checked against the Template dropdown only.",
      },
    ]);
    expect(book.table.vendors[0]!.category).toBe("Anything");
  });

  it("refuses an unknown Category and one of the wrong Used for, including Other credits category", () => {
    const book = readRules(
      tabs(
        [
          vendor("EXAMPLE BOOKS", "Example Books", { Category: "Novels" }),
          vendor("EXAMPLE SHOP", "Example Shop", { Category: "Refunds", "Credit category": "Supplies" }),
        ],
        [{ "Counterparty starts with": "EXAMPLE PAYER", Category: "Books" }],
      ),
      CATEGORIES,
      { otherCreditsCategory: "Supplies" },
    );
    expect(book.problems.map((p) => [p.level, p.tab, p.row, p.message])).toEqual([
      ["error", "Vendors", 2, `Vendors row 2, EXAMPLE BOOKS: Category "Novels" isn't on the Categories tab.`],
      ["error", "Vendors", 3, `Vendors row 3, EXAMPLE SHOP: Category "Refunds" is for payments in only.`],
      ["error", "Vendors", 3, `Vendors row 3, EXAMPLE SHOP: Credit category "Supplies" is for payments out only.`],
      ["error", "Credits", 2, `Credits row 2, EXAMPLE PAYER: Category "Books" is for payments out only.`],
      ["error", "Settings", null, `Other credits category "Supplies" is for payments out only.`],
    ]);
  });
});

describe("readRules: errors name their tab and row", () => {
  const problemsOf = (t: RuleTabs) =>
    readRules(t, CATEGORIES, SETTINGS).problems.map((p) => [p.level, p.tab, p.row, p.message]);

  it("refuses a repeated key on each tab, turned-off rows included, case and spaces ignored", () => {
    expect(
      problemsOf(
        tabs(
          [
            vendor("EXAMPLE SHOP", "Example Shop"),
            vendor(" example  shop ", "Example Shop", { "Turned off on": "01.10.2026" }),
          ],
          [
            { "Text contains": "Interest", Category: "Refunds" },
            { "Text contains": "interest", Category: "Other income" },
          ],
          [{ Tag: "Events" }, { Tag: "events" }],
        ),
      ),
    ).toEqual([
      ["error", "Vendors", 3, "Vendors rows 2 and 3 both start with EXAMPLE SHOP: Keep one."],
      ["error", "Credits", 3, "Credits rows 2 and 3 are the same rule: Keep one."],
      ["error", "Tags", 3, "Tags rows 2 and 3 are the same tag and vendor rule: Keep one."],
    ]);
  });

  it("refuses a blank Vendor beside a Bank text, and a Vendor with no Bank text", () => {
    expect(problemsOf(tabs([vendor("EXAMPLE SHOP", ""), vendor("", "Example Shop")]))).toEqual([
      ["error", "Vendors", 2, "Vendors row 2, EXAMPLE SHOP: Fill in its Vendor."],
      ["error", "Vendors", 3, "Vendors row 3 has no Bank text starts with: Fill it in or clear the row."],
    ]);
  });

  it("refuses a Credits row with both matches or neither, and one with no Category", () => {
    expect(
      problemsOf(
        tabs(
          [],
          [
            { "Counterparty starts with": "EXAMPLE PAYER", "Text contains": "interest", Category: "Refunds" },
            { Category: "Refunds" },
            { "Text contains": "interest" },
          ],
        ),
      ),
    ).toEqual([
      ["error", "Credits", 2, "Credits row 2: Fill in Counterparty starts with or Text contains, not both."],
      ["error", "Credits", 3, "Credits row 3: Fill in Counterparty starts with or Text contains, not both."],
      ["error", "Credits", 4, "Credits row 4, interest: Fill in its Category."],
    ]);
  });

  it("refuses a tag with a comma, and a Tags row naming no Vendors rule", () => {
    expect(
      problemsOf(
        tabs(
          [vendor("EXAMPLE SHOP", "Example Shop")],
          [],
          [{ Tag: "Term 1, Term 2" }, { Tag: "Events", "Vendor rule": "EXAMPLE BOOKS" }],
        ),
      ),
    ).toEqual([
      ["error", "Tags", 2, "Tags row 2: A tag can't hold a comma, because a row's tags are joined with commas."],
      [
        "error",
        "Tags",
        3,
        "Tags row 3, Events: Vendor rule EXAMPLE BOOKS isn't a Bank text starts with on the Vendors tab.",
      ],
    ]);
  });

  it("refuses unreadable Months and an unreadable Turned off on", () => {
    expect(
      problemsOf(
        tabs(
          [vendor("EXAMPLE SHOP", "Example Shop", { "Turned off on": "2026-10-01" })],
          [],
          [
            { Tag: "Events", Months: "Sep, 13" },
            { Tag: "Term 1", Months: "Spring" },
          ],
        ),
      ),
    ).toEqual([
      [
        "error",
        "Vendors",
        2,
        `Vendors row 2, EXAMPLE SHOP: Turned off on "2026-10-01" isn't a date written DD.MM.YYYY.`,
      ],
      [
        "error",
        "Tags",
        2,
        `Tags row 2, Events: Months "Sep, 13" isn't month names or numbers 1 to 12, separated by commas.`,
      ],
      [
        "error",
        "Tags",
        3,
        `Tags row 3, Term 1: Months "Spring" isn't month names or numbers 1 to 12, separated by commas.`,
      ],
    ]);
  });

  it("refuses a flag that isn't Yes or blank", () => {
    expect(problemsOf(tabs([vendor("EXAMPLE SHOP", "Example Shop", { "Don't offer again": "maybe" })]))).toEqual([
      ["error", "Vendors", 2, `Vendors row 2, EXAMPLE SHOP: Don't offer again "maybe" isn't Yes or blank.`],
    ]);
  });

  it("refuses a bank identifier in any rule field, never repeating it (§13)", () => {
    const iban = "DE00123456781234567890";
    const book = readRules(
      tabs(
        [
          vendor(`EXAMPLE SHOP ${iban}`, "Example Shop"),
          vendor("EXAMPLE BOOKS", `Example Books ${iban}`),
          vendor("EXAMPLE CAFE", "Example Cafe", { Category: `Books ${iban}` }),
        ],
        [{ "Text contains": `ref 12345678`, Category: "Refunds" }],
        [{ Tag: `Events ${iban}` }],
      ),
      CATEGORIES,
      SETTINGS,
    );
    expect(book.problems.map((p) => [p.level, p.tab, p.row, p.message])).toEqual([
      [
        "error",
        "Vendors",
        2,
        "Vendors row 2, Bank text starts with: It holds a bank reference. Use the name part only.",
      ],
      ["error", "Vendors", 3, "Vendors row 3, Vendor: It holds a bank reference. Use the name part only."],
      ["error", "Vendors", 4, "Vendors row 4, Category: It holds a bank reference. Use the name part only."],
      ["error", "Credits", 2, "Credits row 2, Text contains: It holds a bank reference. Use the name part only."],
      ["error", "Tags", 2, "Tags row 2, Tag: It holds a bank reference. Use the name part only."],
    ]);
    expect(JSON.stringify(book.problems)).not.toMatch(/\d{8}/);
    expect(book.table.vendors).toEqual([]);
    expect(book.table.credits).toEqual([]);
  });

  it("refuses a tab without its header row", () => {
    const book = readRules({ ...tabs([]), credits: [[cell("Counterparty"), cell("Category")]] }, CATEGORIES, SETTINGS);
    expect(book.problems).toEqual([
      {
        level: "error",
        tab: "Credits",
        row: null,
        message:
          "The Credits tab has no header row with Counterparty starts with, Text contains, Category and Turned off on in its first 10 rows.",
      },
    ]);
  });

  it("leaves a row with an error out of the table, so nothing half-read decides a Category", () => {
    const book = readRules(
      tabs([vendor("EXAMPLE SHOP", ""), vendor("EXAMPLE BOOKS", "Example Books")]),
      CATEGORIES,
      SETTINGS,
    );
    expect(book.table.vendors.map((v) => v.match)).toEqual(["EXAMPLE BOOKS"]);
  });
});
