// planRuleChange: the cells an admin's change to a vendor, credit or tag rule writes, each with what it shows now, or
// why the change can't be made. Pure, on made-up tabs. Synthetic vendors and DE00 IBANs only.

import { describe, expect, it } from "vitest";
import { cell } from "../src/sandbox/fakes/sheets";
import { parseDate, toSheetsSerial } from "../src/shared/dates";
import {
  planRuleChange,
  ruleAsAsked,
  type RuleChange,
  type RuleFields,
  type RulePlan,
  withCells,
} from "../src/shared/rules/edit";
import type { RuleMatchRow } from "../src/shared/rules/match";
import { readRules, type RuleTab } from "../src/shared/rules/read";
import { ruleLines } from "../src/shared/rules/rows";
import type { BankRow } from "../src/tools/import-bank-statement/bank-format";
import { CATEGORIES, GRID, rulesNow, type Rows } from "./helpers/rule-tabs";

const TODAY = parseDate("23.12.2026");
const IBAN = "DE00123456781234567890";
const REFERENCE = "This text holds a bank reference. Use the name part only.";

const vendor = (match: string, name: string, more: Record<string, string> = {}): Record<string, string> => ({
  "Bank text starts with": match,
  Vendor: name,
  ...more,
});
const BOOKS = vendor("EXAMPLE BOOKS", "Example Books", { Category: "Books" });

type Now = ReturnType<typeof rulesNow>;
const plan = (now: Now, change: RuleChange, lines?: Parameters<typeof planRuleChange>[2]["lines"]) =>
  planRuleChange(now, change, { today: TODAY, lines });
const addVendor = (now: Now, fields: RuleFields<"Vendors">) => plan(now, { do: "add", tab: "Vendors", fields });
const addCredit = (now: Now, fields: RuleFields<"Credits">) => plan(now, { do: "add", tab: "Credits", fields });
const addTag = (now: Now, fields: RuleFields<"Tags">) => plan(now, { do: "add", tab: "Tags", fields });

/** The rule on this 1-based row, as a screen that read the list sends it back. */
function ref(now: Now, tab: RuleTab, row: number) {
  const line = ruleLines(tab, now.tabs[GRID[tab]])!.lines.find((l) => l.row === row)!;
  return { id: line.id!, shows: line.shows };
}
const edit = <T extends RuleTab>(now: Now, tab: T, row: number, fields: RuleFields<T>) =>
  plan(now, { do: "edit", tab, rule: ref(now, tab, row), fields } as RuleChange);
const turn = (now: Now, tab: RuleTab, row: number, to: "off" | "on") =>
  plan(now, { do: to === "off" ? "turn off" : "turn on", tab, rule: ref(now, tab, row) });

/** The cells a plan writes, as `tab row column: what it shows → what it gets`. */
function written(p: RulePlan): string[] {
  if (!p.ok) throw new Error(`refused: ${p.refusals.map((r) => r.sentence).join(" ")}`);
  return p.cells.map(
    (c) => `${c.tab} ${c.row + 1} ${c.column}: "${c.seen}" → "${c.value.kind === "text" ? c.value.text : ""}"`,
  );
}
function refused(p: RulePlan): [string | null, string][] {
  if (p.ok) throw new Error(`not refused: ${written(p).join("; ")}`);
  return p.refusals.map((r) => [r.field, r.sentence]);
}
const after = (now: Now, p: RulePlan) => {
  if (!p.ok) throw new Error("refused");
  const then = withCells(now, p.cells);
  return { now: then, book: readRules(then.tabs, then.categories.categories, then.settings) };
};

describe("adding a rule", () => {
  it("fills empty cells in the first empty row under the last rule, each with what it shows now", () => {
    const now = rulesNow({ Vendors: [BOOKS] });
    const p = addVendor(now, vendor("EXAMPLE CAFE", "Example Cafe", { Category: "Supplies", "Credit category": "" }));
    expect(written(p)).toEqual([
      `Vendors 3 Bank text starts with: "" → "EXAMPLE CAFE"`,
      `Vendors 3 Vendor: "" → "Example Cafe"`,
      `Vendors 3 Category: "" → "Supplies"`,
    ]);
    expect(after(now, p).book.table.vendors).toMatchObject([
      { match: "EXAMPLE BOOKS" },
      { match: "EXAMPLE CAFE", vendor: "Example Cafe", category: "Supplies" },
    ]);
  });

  it("goes under a rule typed below an empty row, and never into the gap", () => {
    const now = rulesNow({ Vendors: [BOOKS, {}, {}, vendor("EXAMPLE CAFE", "Example Cafe")] });
    expect(written(addVendor(now, vendor("NEW", "New")))[0]).toBe(`Vendors 6 Bank text starts with: "" → "NEW"`);
  });

  it("passes over a row that holds only something in another column", () => {
    const now = rulesNow({ Vendors: [BOOKS] });
    const wide = now.tabs.vendors.map((r) => [...r, cell("")]);
    wide.push(wide[0]!.map((_, i) => cell(i === wide[0]!.length - 1 ? "ask support" : "")));
    const p = addVendor({ ...now, tabs: { ...now.tabs, vendors: wide } }, vendor("NEW", "New"));
    expect(written(p)[0]).toBe(`Vendors 4 Bank text starts with: "" → "NEW"`);
  });

  it("finds each column by its header, wherever the tab has it", () => {
    const now = rulesNow({ Credits: [{ "Text contains": "bonus", Category: "Refunds" }] }, { reversed: true });
    const p = addCredit(now, { "Counterparty starts with": "EXAMPLE PAYER", Category: "Refunds" });
    expect(after(now, p).book.table.credits).toEqual([
      { text: "bonus", category: "Refunds" },
      { counterparty: "EXAMPLE PAYER", category: "Refunds" },
    ]);
  });

  it("takes the tab's last row, and refuses when there is none left", () => {
    const now = rulesNow({ Vendors: [BOOKS] });
    const rows = (vendors: number) => ({ ...now, rowCounts: { ...now.rowCounts, vendors } });
    expect(written(addVendor(rows(3), vendor("NEW", "New")))).toHaveLength(2);
    expect(refused(addVendor(rows(2), vendor("NEW", "New")))).toEqual([
      [null, "The Vendors tab has no empty row left under its last rule. Call support."],
    ]);
  });

  it("tidies spaces, and writes a Category, a tag and a vendor rule as their tabs spell them", () => {
    const now = rulesNow({ Vendors: [BOOKS], Tags: [{ Tag: "Term 1" }] });
    expect(written(addVendor(now, vendor("  NEW   SHOP ", " New\nShop ", { Category: "books" })))).toEqual([
      `Vendors 3 Bank text starts with: "" → "NEW SHOP"`,
      `Vendors 3 Vendor: "" → "New Shop"`,
      `Vendors 3 Category: "" → "Books"`,
    ]);
    expect(
      written(addTag(now, { Tag: "term 1", "Vendor rule": "example  books", Months: "10, september,sep" })),
    ).toEqual([
      `Tags 3 Tag: "" → "Term 1"`,
      `Tags 3 Vendor rule: "" → "EXAMPLE BOOKS"`,
      `Tags 3 Months: "" → "Sep, Oct"`,
    ]);
  });

  it("refuses when the tab has no header row", () => {
    const now = rulesNow({});
    const p = addVendor({ ...now, tabs: { ...now.tabs, vendors: [[cell("Bank text")]] } }, vendor("NEW", "New"));
    expect(refused(p)).toEqual([
      [null, expect.stringMatching(/^The Vendors tab has no header row with .* Call support\.$/)],
    ]);
  });
});

describe("adding a rule: refusals", () => {
  const now = rulesNow({
    Vendors: [
      BOOKS,
      vendor("EXAMPLE CAFE", "Example Cafe", { "Turned off on": "01.10.2026" }),
      vendor("EXAMPLE CLINIC", "", { "Don't offer again": "Yes" }),
      vendor("EXAMPLE GYM", "", { "Don't offer again": "Yes", "Turned off on": "01.10.2026" }),
    ],
    Credits: [
      { "Text contains": "bonus", Category: "Refunds" },
      { "Counterparty starts with": "EXAMPLE PAYER", Category: "Refunds", "Turned off on": "01.10.2026" },
    ],
    Tags: [
      { Tag: "Events", "Vendor rule": "EXAMPLE BOOKS" },
      { Tag: "Term 1", "Turned off on": "01.10.2026" },
    ],
  });
  const OFF = "A turned-off rule already has this bank text. Turn it on instead.";
  const ON = "A rule already has this bank text. Change that rule instead.";

  it("refuses a bank text a rule has, whatever its spaces and capitals", () => {
    expect(refused(addVendor(now, vendor(" example  books", "New")))).toEqual([["Bank text starts with", ON]]);
    expect(refused(addCredit(now, { "Text contains": "BONUS", Category: "Refunds" }))).toEqual([["Text contains", ON]]);
  });

  it("refuses a bank text that is there turned off, a turned-off flag row's too", () => {
    expect(refused(addVendor(now, vendor("example cafe", "New")))).toEqual([["Bank text starts with", OFF]]);
    expect(refused(addVendor(now, vendor("EXAMPLE GYM", "New")))).toEqual([
      ["Bank text starts with", "A turned-off line already has this bank text. Turn it on instead."],
    ]);
    expect(refused(addCredit(now, { "Counterparty starts with": "example payer", Category: "Refunds" }))).toEqual([
      ["Counterparty starts with", OFF],
    ]);
  });

  it("doesn't call a row turned off when its Turned off on holds no date", () => {
    const wrong = rulesNow({
      Vendors: [
        { ...BOOKS, "Turned off on": "last week" },
        vendor("EXAMPLE CLINIC", "", { "Don't offer again": "Yes", "Turned off on": "last week" }),
      ],
      Tags: [{ Tag: "Events", "Turned off on": "last week" }],
    });
    expect(refused(addVendor(wrong, vendor("EXAMPLE BOOKS", "New")))).toEqual([["Bank text starts with", ON]]);
    expect(refused(addVendor(wrong, vendor("EXAMPLE CLINIC", "New")))).toEqual([
      [
        "Bank text starts with",
        "This bank text has a line of its own on the Vendors tab, and its Turned off on isn't a date. Turn that line on first.",
      ],
    ]);
    expect(refused(addTag(wrong, { Tag: "Events" }))).toEqual([
      ["Tag", "A tag rule already has this tag and vendor rule. Change that rule instead."],
    ]);
  });

  it("takes one text as a counterparty and as a text: they are two rules", () => {
    expect(addCredit(now, { "Counterparty starts with": "bonus", Category: "Refunds" }).ok).toBe(true);
  });

  it("refuses a tag that is there for the same vendor rule, on or off", () => {
    expect(refused(addTag(now, { Tag: "events", "Vendor rule": "example books" }))).toEqual([
      ["Tag", "A tag rule already has this tag and vendor rule. Change that rule instead."],
    ]);
    expect(refused(addTag(now, { Tag: "Term 1" }))).toEqual([
      ["Tag", "A turned-off tag rule already has this tag and vendor rule. Turn it on instead."],
    ]);
    expect(addTag(now, { Tag: "Events" }).ok).toBe(true);
  });

  it("refuses a Category that is unknown, for the other side or turned off", () => {
    const tryCategory = (fields: RuleFields<"Vendors">) => refused(addVendor(now, vendor("NEW", "New", fields)));
    expect(tryCategory({ Category: "Novels" })).toEqual([
      ["Category", `"Novels" isn't on the Categories tab. Choose a Category that is.`],
    ]);
    expect(tryCategory({ Category: "Refunds", "Credit category": "Books" })).toEqual([
      ["Category", `"Refunds" is for payments in only. Choose a Category for payments out.`],
      ["Credit category", `"Books" is for payments out only. Choose a Category for payments in.`],
    ]);
    expect(tryCategory({ Category: "Old" })).toEqual([["Category", `"Old" is turned off. Choose another Category.`]]);
    expect(refused(addCredit(now, { "Text contains": "x", Category: "Books" }))).toEqual([
      ["Category", `"Books" is for payments out only. Choose a Category for payments in.`],
    ]);
  });

  it("refuses a tag with a comma, a tag naming no rule or only a flag row, and a bad month", () => {
    expect(refused(addTag(now, { Tag: "Term 1, Term 2" }))).toEqual([
      ["Tag", "A tag can't hold a comma, because a bank line's tags are joined with commas. Add each tag on its own."],
    ]);
    const noRule = (text: string) => [
      ["Vendor rule", `No vendor rule has the bank text "${text}". Choose one that is on Vendors, or add it first.`],
    ];
    expect(refused(addTag(now, { Tag: "X", "Vendor rule": "NOBODY" }))).toEqual(noRule("NOBODY"));
    expect(refused(addTag(now, { Tag: "X", "Vendor rule": "EXAMPLE CLINIC" }))).toEqual(noRule("EXAMPLE CLINIC"));
    for (const months of ["Spring", "13", "0", "Sep, 13", "Sep Oct", "Sep,", "Se"])
      expect(refused(addTag(now, { Tag: "X", Months: months }))).toEqual([
        ["Months", "Months takes month names or numbers from 1 to 12, separated by commas, such as Sep, Oct."],
      ]);
  });

  it("refuses what is left blank", () => {
    expect(refused(addVendor(now, { Category: "Books" }))).toEqual([
      ["Bank text starts with", "Fill in Bank text starts with."],
      ["Vendor", "Fill in Vendor."],
    ]);
    const one = "Fill in Counterparty starts with or Text contains, not both.";
    expect(refused(addCredit(now, {}))).toEqual([
      ["Counterparty starts with", one],
      ["Category", "Fill in Category."],
    ]);
    expect(
      refused(addCredit(now, { "Counterparty starts with": "A", "Text contains": "B", Category: "Refunds" })),
    ).toEqual([["Counterparty starts with", one]]);
    expect(refused(addTag(now, { Months: "Sep" }))).toEqual([["Tag", "Fill in Tag."]]);
  });

  it("refuses text with a bank reference in every field, and repeats none of it", () => {
    const everyField: [RulePlan, string[]][] = [
      [
        addVendor(now, {
          "Bank text starts with": `NEW ${IBAN}`,
          Vendor: `New ${IBAN}`,
          Category: `Books ${IBAN}`,
          "Credit category": "Refunds 12345678",
          "Never send to Claude": IBAN,
          "Don't offer again": IBAN,
        }),
        ["Bank text starts with", "Vendor", "Category", "Credit category", "Never send to Claude", "Don't offer again"],
      ],
      [
        addCredit(now, { "Counterparty starts with": `A ${IBAN}`, "Text contains": IBAN, Category: IBAN }),
        ["Counterparty starts with", "Text contains", "Category"],
      ],
      [addTag(now, { Tag: IBAN, "Vendor rule": `B ${IBAN}`, Months: IBAN }), ["Tag", "Vendor rule", "Months"]],
    ];
    for (const [p, fields] of everyField) {
      expect(refused(p)).toEqual(fields.map((f) => [f, REFERENCE]));
      expect(JSON.stringify(p)).not.toMatch(/\d{8}/);
    }
  });

  it("refuses what may be a bank reference in any grouping, as the rule import does, and still takes many months", () => {
    const MAYBE = "This text may hold a bank reference. Use the name part only.";
    for (const text of ["CAFE 12.34/56-78", "CAFE 1 2 3 4 5 6 7 8"])
      expect(refused(addVendor(now, vendor(text, "New")))).toEqual([["Bank text starts with", MAYBE]]);
    expect(refused(addTag(now, { Tag: "1234 56 78" }))).toEqual([["Tag", MAYBE]]);
    expect(addVendor(now, vendor("MUSTER 24 NORD 2026", "Muster 24")).ok).toBe(true);
    expect(addTag(now, { Tag: "Most", Months: "1, 2, 3, 4, 5, 6, 7, 8, 9" }).ok).toBe(true);
  });

  it("finds a bank reference split by odd spaces", () => {
    const spaced = IBAN.replace(/.{4}/g, "$&  ");
    expect(refused(addVendor(now, vendor(`NEW ${spaced}`, "New")))).toEqual([["Bank text starts with", REFERENCE]]);
  });

  it("checks no Category while the Categories tab is empty, as the reader does", () => {
    const none = rulesNow({ Vendors: [BOOKS] }, { categories: [] });
    expect(addVendor(none, vendor("NEW", "New", { Category: "Anything" })).ok).toBe(true);
  });

  it("refuses a Category it can't find while a row of the Categories tab can't be read", () => {
    const wrong = rulesNow(
      { Vendors: [BOOKS] },
      { categories: [...CATEGORIES, { Category: "Gifts", "Used for": "?" }] },
    );
    expect(refused(addVendor(wrong, vendor("NEW", "New", { Category: "Gifts" })))).toEqual([
      ["Category", `"Gifts" can't be checked, because the Categories tab has a problem. Call support.`],
    ]);
    expect(addVendor(wrong, vendor("NEW", "New", { Category: "Books" })).ok).toBe(true);
  });
});

describe("a Vendors row that only carries a flag", () => {
  const now = rulesNow({ Vendors: [vendor("EXAMPLE CLINIC", "", { "Don't offer again": "Yes" }), BOOKS] });

  it("is filled in by adding a rule with its bank text, only its empty cells", () => {
    const p = addVendor(
      now,
      vendor("example clinic", "Example Clinic", { Category: "Books", "Don't offer again": "" }),
    );
    expect(written(p)).toEqual([`Vendors 2 Vendor: "" → "Example Clinic"`, `Vendors 2 Category: "" → "Books"`]);
    expect(after(now, p).book.table.vendors).toMatchObject([{ match: "EXAMPLE CLINIC" }, { match: "EXAMPLE BOOKS" }]);
  });

  it("gets a flag the admin gives though its cell holds something else, and keeps a Yes that is there", () => {
    const wrong = rulesNow({
      Vendors: [vendor("EXAMPLE CLINIC", "", { "Don't offer again": "yes", "Never send to Claude": "ja" })],
    });
    const p = addVendor(
      wrong,
      vendor("EXAMPLE CLINIC", "Clinic", { "Don't offer again": "Yes", "Never send to Claude": "Yes" }),
    );
    expect(written(p)).toEqual([`Vendors 2 Vendor: "" → "Clinic"`, `Vendors 2 Never send to Claude: "ja" → "Yes"`]);
    expect(after(wrong, p).book.problems).toEqual([]);
  });

  it("says how to remove its flag when the admin clears it, beside that flag", () => {
    const REMOVE = "To remove this flag, turn the line off.";
    expect(refused(edit(now, "Vendors", 2, { "Don't offer again": "" }))).toEqual([["Don't offer again", REMOVE]]);
    const both = rulesNow({
      Vendors: [vendor("EXAMPLE CLINIC", "", { "Don't offer again": "Yes", "Never send to Claude": "Yes" })],
    });
    expect(refused(edit(both, "Vendors", 2, { "Don't offer again": "", "Never send to Claude": "" }))).toEqual([
      ["Never send to Claude", REMOVE],
      ["Don't offer again", REMOVE],
    ]);
    // One of two may go, and a line made into a rule needs a Vendor.
    expect(written(edit(both, "Vendors", 2, { "Don't offer again": "" }))).toHaveLength(1);
    expect(refused(edit(now, "Vendors", 2, { "Don't offer again": "", Category: "Books" }))).toEqual([
      ["Vendor", "Fill in Vendor."],
    ]);
  });

  it("doesn't hide a rule with its bank text, whichever row comes first", () => {
    const flag = vendor("EXAMPLE BOOKS", "", { "Don't offer again": "Yes" });
    for (const rows of [
      [flag, BOOKS],
      [BOOKS, flag],
    ])
      expect(refused(addVendor(rulesNow({ Vendors: rows }), vendor("EXAMPLE BOOKS", "New")))).toEqual([
        ["Bank text starts with", "A rule already has this bank text. Change that rule instead."],
      ]);
  });

  it("takes only Yes or blank as a flag", () => {
    expect(refused(edit(now, "Vendors", 3, { "Don't offer again": "maybe" }))).toEqual([
      ["Don't offer again", "Don't offer again can only be Yes or blank."],
    ]);
  });

  it("can be added, with no Vendor", () => {
    const p = addVendor(now, { "Bank text starts with": "NEW", "Don't offer again": "yes" });
    expect(written(p)).toEqual([
      `Vendors 4 Bank text starts with: "" → "NEW"`,
      `Vendors 4 Don't offer again: "" → "Yes"`,
    ]);
  });

  it("isn't the bank text another rule can take", () => {
    expect(refused(edit(now, "Vendors", 3, { "Bank text starts with": "EXAMPLE CLINIC" }))).toEqual([
      [
        "Bank text starts with",
        "This bank text has a line of its own on the Vendors tab. Add a rule for that bank text, then turn this rule off.",
      ],
    ]);
  });
});

describe("changing a rule", () => {
  const TABS: Rows = {
    Vendors: [
      vendor("EXAMPLE BOOKS", "Example Books", { Category: "Books", "Don't offer again": "Yes" }),
      vendor("EXAMPLE CAFE", "Example Cafe"),
    ],
    Credits: [{ "Counterparty starts with": "EXAMPLE PAYER", Category: "Refunds" }],
    Tags: [
      { Tag: "Events", "Vendor rule": "example books", Months: "9, 10" },
      { Tag: "Term 1", "Vendor rule": "EXAMPLE BOOKS", "Turned off on": "01.10.2026" },
      { Tag: "Events", "Vendor rule": "EXAMPLE CAFE" },
    ],
  };
  const now = rulesNow(TABS);

  it("writes only the cells that change, and leaves alone a field that isn't given", () => {
    expect(
      written(edit(now, "Vendors", 2, { Vendor: "Books Ltd", Category: "Books", "Credit category": "Refunds" })),
    ).toEqual([`Vendors 2 Vendor: "Example Books" → "Books Ltd"`, `Vendors 2 Credit category: "" → "Refunds"`]);
    expect(written(edit(now, "Vendors", 2, { Category: "" }))).toEqual([`Vendors 2 Category: "Books" → ""`]);
  });

  it("gives every other cell of the row and the header cells too, for the write to hold the tab against", () => {
    const wide = now.tabs.vendors.map((r, i) => [...r, cell(i === 0 ? "Notes" : "")]);
    const p = turn({ ...now, tabs: { ...now.tabs, vendors: wide } }, "Vendors", 3, "off");
    // The rule's own columns are logged beside the change. Somebody's own column and the headers are only compared.
    const own = ["EXAMPLE CAFE", "Example Cafe", "", "", "", ""].map((seen, col) => ({
      row: 2,
      col,
      seen,
      stays: "logged",
    }));
    const headers = now.tabs.vendors[0]!.map((c, col) => ({ row: 0, col, seen: c.text, stays: "compared" }));
    expect(p.ok && p.alsoSeen).toEqual(
      [...own, { row: 2, col: 7, seen: "", stays: "compared" }, ...headers].map((c) => ({ tab: "Vendors", ...c })),
    );
  });

  it("never writes over a formula, in the rule or in a tag that names it, and leaves one it doesn't change", () => {
    const withFormula = (tab: "vendors" | "tags", row: number, col: number) => ({
      ...now,
      tabs: {
        ...now.tabs,
        [tab]: now.tabs[tab].map((r, i) =>
          r.map((c, at) => (i === row && at === col ? { ...c, formula: true as const } : c)),
        ),
      },
    });
    const says = (column: string, tab: string) =>
      `The ${column} cell on the ${tab} tab holds a formula. Change it in the tool spreadsheet.`;
    const rule = withFormula("vendors", 1, 1);
    expect(refused(edit(rule, "Vendors", 2, { Vendor: "Books Ltd" }))).toEqual([["Vendor", says("Vendor", "Vendors")]]);
    expect(written(edit(rule, "Vendors", 2, { Category: "Supplies" }))).toHaveLength(1);
    const tag = withFormula("tags", 1, 1);
    expect(refused(edit(tag, "Vendors", 2, { "Bank text starts with": "EXAMPLE BOOKSHOP" }))).toEqual([
      [null, says("Vendor rule", "Tags")],
    ]);
  });

  it("moves a credit rule from a counterparty to a text", () => {
    expect(written(edit(now, "Credits", 2, { "Counterparty starts with": "", "Text contains": "bonus" }))).toEqual([
      `Credits 2 Counterparty starts with: "EXAMPLE PAYER" → ""`,
      `Credits 2 Text contains: "" → "bonus"`,
    ]);
  });

  it("takes a rule's tags with it when its bank text changes, turned-off ones too", () => {
    const p = edit(now, "Vendors", 2, { "Bank text starts with": "EXAMPLE BOOKSHOP" });
    expect(written(p)).toEqual([
      `Vendors 2 Bank text starts with: "EXAMPLE BOOKS" → "EXAMPLE BOOKSHOP"`,
      `Tags 2 Vendor rule: "example books" → "EXAMPLE BOOKSHOP"`,
      `Tags 3 Vendor rule: "EXAMPLE BOOKS" → "EXAMPLE BOOKSHOP"`,
    ]);
    const { book } = after(now, p);
    expect(book.problems).toEqual([]);
    expect(book.table.vendors[0]).toMatchObject({
      match: "EXAMPLE BOOKSHOP",
      tags: [{ tag: "Events", months: [9, 10] }],
    });
  });

  it("refuses a new bank text that a tag rule already names for one of the rule's tags", () => {
    const left = rulesNow({ ...TABS, Tags: [...TABS.Tags!, { Tag: "events", "Vendor rule": "EXAMPLE NEW" }] });
    expect(refused(edit(left, "Vendors", 2, { "Bank text starts with": "example new" }))).toEqual([
      ["Bank text starts with", `A tag rule for "Events" already names this bank text. Change that tag rule first.`],
    ]);
    expect(edit(left, "Vendors", 2, { "Bank text starts with": "EXAMPLE NEWER" }).ok).toBe(true);
  });

  it("refuses a new bank text while the Tags tab can't be read, since its tags would be left behind", () => {
    const wrong = { ...now, tabs: { ...now.tabs, tags: [[cell("Tagg")], ...now.tabs.tags.slice(1)] } };
    expect(refused(edit(wrong, "Vendors", 2, { "Bank text starts with": "EXAMPLE BOOKSHOP" }))).toEqual([
      ["Bank text starts with", expect.stringMatching(/^The Tags tab has no header row with .* Call support\.$/)],
    ]);
    expect(edit(wrong, "Vendors", 2, { "Bank text starts with": "Example Books", Vendor: "Shop" }).ok).toBe(true);
  });

  it("takes the tags with the rule when only a flag row has its old bank text too", () => {
    const flag = vendor("EXAMPLE BOOKS", "", { "Don't offer again": "Yes" });
    const twice = rulesNow({ Vendors: [flag, BOOKS], Tags: [{ Tag: "Events", "Vendor rule": "EXAMPLE BOOKS" }] });
    const p = edit(twice, "Vendors", 3, { "Bank text starts with": "EXAMPLE BOOKSHOP" });
    expect(written(p)).toEqual([
      `Vendors 3 Bank text starts with: "EXAMPLE BOOKS" → "EXAMPLE BOOKSHOP"`,
      `Tags 2 Vendor rule: "EXAMPLE BOOKS" → "EXAMPLE BOOKSHOP"`,
    ]);
    expect(after(twice, p).book.table.vendors).toMatchObject([
      { match: "EXAMPLE BOOKSHOP", tags: [{ tag: "Events" }] },
    ]);
  });

  it("leaves the tags with another rule that has the old bank text too", () => {
    const twice = rulesNow({ Vendors: [BOOKS, { ...BOOKS, Vendor: "Again" }], Tags: TABS.Tags });
    expect(written(edit(twice, "Vendors", 3, { "Bank text starts with": "EXAMPLE BOOKSHOP" }))).toHaveLength(1);
  });

  it("spells a tag as the tag's other lines do, and lets its only line be spelled anew", () => {
    const two = rulesNow({ ...TABS, Tags: [TABS.Tags![0]!, { Tag: "Other", "Vendor rule": "EXAMPLE CAFE" }] });
    expect(written(edit(two, "Tags", 3, { Tag: "events" }))).toEqual([`Tags 3 Tag: "Other" → "Events"`]);
    expect(written(edit(two, "Tags", 3, { Tag: "other" }))).toEqual([`Tags 3 Tag: "Other" → "other"`]);
  });

  it("refuses, in the reader's words, a change that leaves its row with more problems than it had", () => {
    // Its bank reference is the only problem the reader names until that one is gone.
    const wrong = rulesNow({
      Vendors: [vendor("EXAMPLE SHOP", `Shop ${IBAN}`, { Category: "Novels", "Never send to Claude": "maybe" })],
    });
    expect(refused(edit(wrong, "Vendors", 2, { Vendor: "Shop" }))).toEqual([
      [null, `Vendors row 2, EXAMPLE SHOP: Never send to Claude "maybe" isn't Yes or blank.`],
      [null, `Vendors row 2, EXAMPLE SHOP: Category "Novels" isn't on the Categories tab.`],
    ]);
    const both = { Vendor: "Shop", Category: "Books", "Never send to Claude": "" };
    expect(edit(wrong, "Vendors", 2, both).ok).toBe(true);
  });

  it("leaves the tags alone when only the bank text's capitals change", () => {
    expect(written(edit(now, "Vendors", 2, { "Bank text starts with": "Example Books" }))).toHaveLength(1);
  });

  it("doesn't rewrite months that say the same another way", () => {
    expect(refused(edit(now, "Tags", 2, { Months: "Sep, October" }))).toEqual([
      [null, "There's nothing to save: the rule already says this."],
    ]);
    expect(written(edit(now, "Tags", 2, { Months: "Nov, 9" }))).toEqual([`Tags 2 Months: "9, 10" → "Sep, Nov"`]);
    expect(written(edit(now, "Tags", 2, { Months: "" }))).toEqual([`Tags 2 Months: "9, 10" → ""`]);
  });

  it("refuses what adding refuses", () => {
    expect(refused(edit(now, "Vendors", 2, { "Bank text starts with": "example cafe" }))).toEqual([
      ["Bank text starts with", "A rule already has this bank text. Change that rule instead."],
    ]);
    expect(refused(edit(now, "Vendors", 2, { Vendor: `Books ${IBAN}`, Category: "Refunds" }))).toEqual([
      ["Vendor", REFERENCE],
      ["Category", `"Refunds" is for payments in only. Choose a Category for payments out.`],
    ]);
    expect(refused(edit(now, "Tags", 4, { "Vendor rule": "example books" }))).toEqual([
      ["Tag", "A tag rule already has this tag and vendor rule. Change that rule instead."],
    ]);
  });

  it("never turns a rule into a flag row by clearing its Vendor", () => {
    expect(refused(edit(now, "Vendors", 2, { Vendor: "", Category: "" }))).toEqual([
      ["Vendor", "Fill in Vendor. To stop using the rule, turn it off."],
    ]);
  });

  it("finds the rule by its text when its line moved since it was read", () => {
    const sorted = rulesNow({ ...TABS, Vendors: [vendor("AAA", "Aaa"), ...TABS.Vendors!] });
    const p = plan(sorted, { do: "turn off", tab: "Vendors", rule: ref(now, "Vendors", 2) });
    expect(written(p)).toEqual([`Vendors 3 Turned off on: "" → "23.12.2026"`]);
  });

  it("refuses, with the rule as it is now, when someone changed it since", () => {
    const changed = rulesNow({ ...TABS, Vendors: [{ ...TABS.Vendors![0]!, Category: "Supplies" }, TABS.Vendors![1]!] });
    const p = plan(changed, { do: "edit", tab: "Vendors", rule: ref(now, "Vendors", 2), fields: { Vendor: "X" } });
    expect(refused(p)).toEqual([[null, "This rule changed since you opened it. Reload the page."]]);
    expect(p).toMatchObject({ now: { "Bank text starts with": "EXAMPLE BOOKS", Category: "Supplies" } });
  });

  it("refuses when the rule is gone, or has another bank text", () => {
    const gone = rulesNow({ ...TABS, Vendors: [TABS.Vendors![1]!] });
    const p = plan(gone, { do: "turn off", tab: "Vendors", rule: ref(now, "Vendors", 2) });
    expect(refused(p)).toEqual([
      [null, "This rule isn't on the Vendors tab any more, or its text changed. Reload the page."],
    ]);
  });

  it("refuses to choose between two rows that show the same", () => {
    const twice = rulesNow({ Vendors: [BOOKS, BOOKS] });
    expect(refused(turn(twice, "Vendors", 2, "off"))).toEqual([
      [null, "Vendors rows 2 and 3 show the same rule. Clear one of them in the tool spreadsheet."],
    ]);
  });

  it("never writes the shortened form of a text with a bank reference back over it", () => {
    const held = rulesNow({ Vendors: [vendor(`EXAMPLE SHOP ${IBAN}`, "Example Shop")] });
    const shows = ref(held, "Vendors", 2).shows;
    expect(JSON.stringify(ref(held, "Vendors", 2))).not.toMatch(/\d{8}/);
    // The form sends every field back, the bank text as it was shown.
    expect(written(edit(held, "Vendors", 2, { ...shows, Vendor: "Shop" }))).toEqual([
      `Vendors 2 Vendor: "Example Shop" → "Shop"`,
    ]);
    expect(refused(edit(held, "Vendors", 2, { "Bank text starts with": "EXAMPLE SHOP … X" }))).toEqual([
      ["Bank text starts with", REFERENCE],
    ]);
    expect(edit(held, "Vendors", 2, { "Bank text starts with": "EXAMPLE SHOP" }).ok).toBe(true);
  });

  it("mends a rule with a problem, though another problem stays", () => {
    const wrong = rulesNow({
      Vendors: [vendor("EXAMPLE SHOP", "Example Shop", { Category: "Novels", "Never send to Claude": "maybe" })],
    });
    expect(written(edit(wrong, "Vendors", 2, { Category: "Books" }))).toEqual([
      `Vendors 2 Category: "Novels" → "Books"`,
    ]);
  });

  it("ignores a field that isn't the admin's to give, such as Turned off on", () => {
    const fields = { "Turned off on": "01.01.2020", Vendor: "X" } as RuleFields<"Vendors">;
    expect(written(edit(now, "Vendors", 2, fields))).toEqual([`Vendors 2 Vendor: "Example Books" → "X"`]);
  });
});

describe("turning a rule off and on", () => {
  const now = rulesNow({
    Vendors: [BOOKS, vendor("EXAMPLE CAFE", "Example Cafe", { "Turned off on": "01.10.2026" })],
    Credits: [{ "Text contains": "bonus", Category: "Refunds" }],
    Tags: [{ Tag: "Events" }],
  });

  it("writes today's date, and clears it, on every tab", () => {
    for (const tab of ["Vendors", "Credits", "Tags"] as const)
      expect(written(turn(now, tab, 2, "off"))).toEqual([`${tab} 2 Turned off on: "" → "23.12.2026"`]);
    expect(written(turn(now, "Vendors", 3, "on"))).toEqual([`Vendors 3 Turned off on: "01.10.2026" → ""`]);
  });

  it("refuses what is so already, and so keeps the day it was turned off", () => {
    expect(refused(turn(now, "Vendors", 3, "off"))).toEqual([[null, "This rule is already turned off."]]);
    expect(refused(turn(now, "Vendors", 2, "on"))).toEqual([[null, "This rule is already on."]]);
  });

  it("reads a date entered as a date, and gives what the cell shows", () => {
    const now = rulesNow({ Vendors: [BOOKS] });
    const col = now.tabs.vendors[0]!.findIndex((c) => c.text === "Turned off on");
    const date = cell("10/1/2026", toSheetsSerial(parseDate("01.10.2026")));
    const vendors = now.tabs.vendors.map((r, i) => (i === 1 ? r.map((c, at) => (at === col ? date : c)) : r));
    const serial = { ...now, tabs: { ...now.tabs, vendors } };
    expect(ref(serial, "Vendors", 2).shows["Turned off on"]).toBe("01.10.2026");
    expect(written(turn(serial, "Vendors", 2, "on"))).toEqual([`Vendors 2 Turned off on: "10/1/2026" → ""`]);
  });

  it("mends a date nobody can read, either way", () => {
    const wrong = rulesNow({ Vendors: [{ ...BOOKS, "Turned off on": "last week" }] });
    expect(written(turn(wrong, "Vendors", 2, "off"))).toEqual([`Vendors 2 Turned off on: "last week" → "23.12.2026"`]);
    expect(written(turn(wrong, "Vendors", 2, "on"))).toEqual([`Vendors 2 Turned off on: "last week" → ""`]);
  });
});

describe("a change the tab shows already (ruleAsAsked)", () => {
  const before = rulesNow({
    Vendors: [BOOKS, vendor("EXAMPLE CLINIC", "", { "Don't offer again": "Yes" })],
    Tags: [{ Tag: "Events", "Vendor rule": "EXAMPLE BOOKS" }],
  });
  const books = ref(before, "Vendors", 2);
  const CHANGES: [string, RuleChange][] = [
    ["a new rule", { do: "add", tab: "Vendors", fields: vendor(" new  shop", "New", { Category: "books" }) }],
    ["a flag row filled in", { do: "add", tab: "Vendors", fields: vendor("example clinic", "Clinic") }],
    ["an edit", { do: "edit", tab: "Vendors", rule: books, fields: { "Bank text starts with": "SHOP", Category: "" } }],
    ["a rule turned off", { do: "turn off", tab: "Vendors", rule: books }],
    ["a new tag", { do: "add", tab: "Tags", fields: { Tag: "Term 1", Months: "10, september" } }],
  ];

  it.each(CHANGES)("%s: is told once it is in, and not before", (_what, change) => {
    expect(ruleAsAsked(before, change, {})).toBeNull();
    const { now } = after(before, plan(before, change));
    expect(plan(now, change).ok).toBe(false);
    expect(ruleAsAsked(now, change, {})).toEqual({ ok: true, cells: [], alsoSeen: [], fills: null });
  });

  it("isn't told when two rows show it: nobody can say which is the rule", () => {
    const [, add] = CHANGES[0]!;
    const row = vendor("NEW SHOP", "New", { Category: "Books" });
    expect(ruleAsAsked(rulesNow({ Vendors: [row] }), add, {})).not.toBeNull();
    expect(ruleAsAsked(rulesNow({ Vendors: [row, row] }), add, {})).toBeNull();
  });

  it("isn't told of a rule with the same bank text that says something else, asked for or not", () => {
    const [, add] = CHANGES[0]!;
    const others: [string, string][] = [
      ["Vendor", "Other"],
      ["Credit category", "Refunds"],
      ["Turned off on", "01.10.2026"],
    ];
    for (const [column, text] of others) {
      const now = rulesNow({ Vendors: [vendor("NEW SHOP", "New", { Category: "Books", [column]: text })] });
      expect(ruleAsAsked(now, add, {})).toBeNull();
    }
    const [, edit] = CHANGES[2]!;
    const changed = rulesNow({ Vendors: [vendor("SHOP", "Changed since")] });
    expect(ruleAsAsked(changed, edit, {})).toBeNull();
  });
});

describe("the bank lines a vendor rule would fill", () => {
  const DAY = parseDate("08.10.2026");
  const row = (o: Partial<RuleMatchRow>): RuleMatchRow => ({
    tab: "(10) October 2026",
    rowIndex: 1,
    date: DAY,
    amountCents: 1000,
    vendor: "Example Shop",
    category: "",
    tag: "",
    ...o,
  });
  const lines = (...rows: RuleMatchRow[]) => ({ rows, bank: [] as BankRow[], vendorName: "Amazon", maxDays: 5 });
  const SHOP = vendor("EXAMPLE SHOP", "Example Shop", { Category: "Supplies" });
  const fills = (p: RulePlan) => {
    if (!p.ok) throw new Error(refused(p).join());
    return (
      p.fills && {
        categories: p.fills.categories.map((f) => [f.row.rowIndex, f.category]),
        tags: p.fills.tags.map((f) => [f.row.rowIndex, f.tags]),
        withheld: p.fills.withheld,
      }
    );
  };

  it("are its empty Category and Tag cells, when it is added, changed or turned on", () => {
    const all = lines(row({}), row({ rowIndex: 2, category: "Travel" }), row({ rowIndex: 3, vendor: "Other" }));
    const filled = { categories: [[1, "Supplies"]], tags: [], withheld: null };
    const add: RuleChange = { do: "add", tab: "Vendors", fields: SHOP };
    expect(fills(plan(rulesNow({ Vendors: [BOOKS] }), add, all))).toEqual(filled);

    const now = rulesNow({
      Vendors: [{ ...SHOP, Category: "" }],
      Tags: [{ Tag: "Events", "Vendor rule": "EXAMPLE SHOP" }],
    });
    const change = {
      do: "edit",
      tab: "Vendors",
      rule: ref(now, "Vendors", 2),
      fields: { Category: "Supplies" },
    } as const;
    const tags = [
      [1, ["Events"]],
      [2, ["Events"]],
    ];
    expect(fills(plan(now, change, all))).toEqual({ ...filled, tags });

    const off = rulesNow({ Vendors: [{ ...SHOP, "Turned off on": "01.10.2026" }] });
    expect(fills(plan(off, { do: "turn on", tab: "Vendors", rule: ref(off, "Vendors", 2) }, all))).toEqual(filled);
  });

  it("are none for a rule that is off, being turned off, or only a flag", () => {
    const none = { categories: [], tags: [], withheld: null };
    const off = rulesNow({ Vendors: [{ ...SHOP, "Turned off on": "01.10.2026" }] });
    const change = { do: "edit", tab: "Vendors", rule: ref(off, "Vendors", 2), fields: { Category: "Books" } } as const;
    expect(fills(plan(off, change, lines(row({}))))).toEqual(none);
    const on = rulesNow({ Vendors: [SHOP] });
    expect(fills(plan(on, { do: "turn off", tab: "Vendors", rule: ref(on, "Vendors", 2) }, lines(row({}))))).toEqual(
      none,
    );
    const flag = { "Bank text starts with": "NEW", "Don't offer again": "Yes" };
    expect(fills(plan(on, { do: "add", tab: "Vendors", fields: flag }, lines(row({}))))).toEqual(none);
  });

  it("aren't worked out for a credit or tag rule", () => {
    const now = rulesNow({ Vendors: [SHOP] });
    const tag: RuleChange = { do: "add", tab: "Tags", fields: { Tag: "Events", "Vendor rule": "EXAMPLE SHOP" } };
    expect(fills(plan(now, tag, lines(row({}))))).toBeNull();
  });

  it("are held back while another rule has a problem, since that rule may decide some of them", () => {
    const now = rulesNow({ Vendors: [vendor("EXAMPLE SHOP MUSTERSTADT", "Example Shop", { Category: "Novels" })] });
    expect(fills(plan(now, { do: "add", tab: "Vendors", fields: SHOP }, lines(row({}))))).toEqual({
      categories: [],
      tags: [],
      withheld: "No bank lines are filled until the problems in the rules are fixed.",
    });
  });

  it("are held back, and said to be, when the changed rule itself still has a problem", () => {
    const now = rulesNow({ Vendors: [{ ...SHOP, "Never send to Claude": "maybe" }] });
    const change = { do: "edit", tab: "Vendors", rule: ref(now, "Vendors", 2), fields: { Category: "Books" } } as const;
    const withheld = {
      categories: [],
      tags: [],
      withheld: "No bank lines are filled until the problems in the rules are fixed.",
    };
    expect(fills(plan(now, change, lines(row({}))))).toEqual(withheld);
    const noDate = rulesNow({ Vendors: [{ ...SHOP, "Turned off on": "last week" }] });
    expect(fills(plan(noDate, { ...change, rule: ref(noDate, "Vendors", 2) }, lines(row({}))))).toEqual(withheld);
  });

  it("take in a tag added in the same go, as a taken offer needs", () => {
    const now = rulesNow({ Vendors: [BOOKS] });
    const rule = plan(now, { do: "add", tab: "Vendors", fields: SHOP });
    const then = after(now, rule).now;
    const tag = plan(then, { do: "add", tab: "Tags", fields: { Tag: "Events", "Vendor rule": "EXAMPLE SHOP" } });
    const { book } = after(then, tag);
    expect(book.problems).toEqual([]);
    expect(book.table.vendors.find((v) => v.match === "EXAMPLE SHOP")?.tags).toEqual([{ tag: "Events" }]);
  });
});

describe("withCells", () => {
  it("leaves the tabs it was given as they were", () => {
    const now = rulesNow({ Vendors: [BOOKS] });
    const before = structuredClone(now.tabs.vendors);
    after(now, addVendor(now, vendor("NEW", "New")));
    expect(now.tabs.vendors).toEqual(before);
  });
});
