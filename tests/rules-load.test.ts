// loadRules: the app's vendor rules and Categories from an opened tool spreadsheet, or why there are none. On the
// in-memory sheet. Synthetic vendors and DE00 IBANs only.

import { describe, expect, it } from "vitest";
import { cell, FakeSheets } from "../src/sandbox/fakes/sheets";
import { loadRules } from "../src/shared/rules/load";
import {
  CREDITS_HEADERS,
  CREDITS_TAB,
  TAGS_HEADERS,
  TAGS_TAB,
  VENDORS_HEADERS,
  VENDORS_TAB,
} from "../src/shared/rules/tabs";
import { CATEGORIES_HEADERS, CATEGORIES_TAB } from "../src/shared/settings";
import { fileEdges } from "./helpers/source-imports";

const HEADERS = {
  [VENDORS_TAB]: VENDORS_HEADERS,
  [CREDITS_TAB]: CREDITS_HEADERS,
  [TAGS_TAB]: TAGS_HEADERS,
  [CATEGORIES_TAB]: CATEGORIES_HEADERS,
} as const;
type Tab = keyof typeof HEADERS;
type Rows = Record<string, string>[];

const VENDORS: Rows = [{ "Bank text starts with": "EXAMPLE BOOKS", Vendor: "Example Books", Category: "Books" }];
const CATEGORIES: Rows = [
  { Category: "Books", "Used for": "Debit" },
  { Category: "Other income", "Used for": "Credit" },
  { Category: "Old", "Turned off on": "01.10.2026" },
];
const SETTINGS = { otherCreditsCategory: "Other income" };
const NOT_SET_UP = {
  ok: false,
  why: "not set up",
  sentences: ["The vendor rules aren't set up yet. Call support."],
};

/** A tool spreadsheet: a rule book that reads, but for the tabs given here. Null leaves the tab out. */
function tool(tabs: Partial<Record<Tab, Rows | null>> = {}): FakeSheets {
  const sheets = new FakeSheets();
  void sheets.addTab("Settings");
  const all = { [VENDORS_TAB]: VENDORS, [CREDITS_TAB]: [], [TAGS_TAB]: [], [CATEGORIES_TAB]: CATEGORIES, ...tabs };
  for (const [title, rows] of Object.entries(all) as [Tab, Rows | null][]) {
    if (rows === null) continue;
    const headers = HEADERS[title];
    const cells = rows.map((r) => headers.map((h) => cell(r[h] ?? "")));
    void sheets.addTab(title, [headers.map((h) => cell(h)), ...cells]);
  }
  return sheets;
}

describe("loadRules", () => {
  it("gives the rule book and the Categories, turned-off ones too", async () => {
    const loaded = await loadRules(tool(), SETTINGS);
    expect(loaded).toMatchObject({
      ok: true,
      book: {
        table: {
          vendors: [{ match: "EXAMPLE BOOKS", vendor: "Example Books", category: "Books" }],
          credits: [],
          creditDefault: "Other income",
        },
        rows: [{ tab: "Vendors", row: 2 }],
        problems: [],
      },
      categories: [{ name: "Books" }, { name: "Other income" }, { name: "Old", turnedOffOn: { day: 1 } }],
    });
  });

  it("lists the tabs once, reads the four in one request and nothing else, and writes nothing", async () => {
    const sheets = tool();
    let listed = 0;
    // Only what it may call: a write would fail here.
    const port = {
      listTabs: () => (listed++, sheets.listTabs()),
      readTabs: (titles: readonly string[]) => sheets.readTabs(titles),
    };
    expect(await loadRules(port, SETTINGS)).toMatchObject({ ok: true });
    expect(listed).toBe(1);
    expect(Object.fromEntries(sheets.reads)).toEqual({ Vendors: 1, Credits: 1, Tags: 1, Categories: 1 });
    expect([sheets.writes, sheets.batches]).toEqual([[], []]);
  });
});

describe("loadRules: the rules aren't set up", () => {
  it.each([VENDORS_TAB, CREDITS_TAB, TAGS_TAB, CATEGORIES_TAB])(
    "refuses with one sentence with no %s tab",
    async (t) => {
      expect(await loadRules(tool({ [t]: null }), SETTINGS)).toEqual(NOT_SET_UP);
    },
  );

  it("refuses with the same sentence while no rule tab has a row, whatever else is wrong", async () => {
    const empty = tool({ [VENDORS_TAB]: [], [CATEGORIES_TAB]: [{ "Used for": "Debit" }] });
    expect(await loadRules(empty, { otherCreditsCategory: "Nowhere" })).toEqual(NOT_SET_UP);
  });

  it("refuses with the same sentence while the rule tabs are blank, headers and all", async () => {
    const sheets = tool({ [VENDORS_TAB]: null, [CREDITS_TAB]: null, [TAGS_TAB]: null });
    for (const title of [VENDORS_TAB, CREDITS_TAB, TAGS_TAB]) await sheets.addTab(title, [[cell(" ")]]);
    expect(await loadRules(sheets, SETTINGS)).toEqual(NOT_SET_UP);
    const oneBlank = tool({ [VENDORS_TAB]: null });
    await oneBlank.addTab(VENDORS_TAB);
    expect(await loadRules(oneBlank, SETTINGS)).toEqual(NOT_SET_UP);
  });

  it.each(["Never send to Claude", "Don't offer again"])(
    "refuses with the same sentence while the only rows just say %s, which is no rule",
    async (flag) => {
      const flagRow = { "Bank text starts with": "EXAMPLE CLINIC", [flag]: "Yes" };
      expect(await loadRules(tool({ [VENDORS_TAB]: [flagRow] }), SETTINGS)).toEqual(NOT_SET_UP);
      expect(await loadRules(tool({ [VENDORS_TAB]: [flagRow, ...VENDORS] }), SETTINGS)).toMatchObject({ ok: true });
      const tag = tool({ [VENDORS_TAB]: [flagRow], [TAGS_TAB]: [{ Tag: "Events" }] });
      expect(await loadRules(tag, SETTINGS)).toMatchObject({ ok: true });
    },
  );

  it.each([
    [CREDITS_TAB, { "Text contains": "bonus", Category: "Other income" }],
    [TAGS_TAB, { Tag: "Events" }],
    [VENDORS_TAB, { "Bank text starts with": "EXAMPLE CAFE", Vendor: "Example Cafe", "Turned off on": "01.10.2026" }],
  ])("takes one row on the %s tab as set up, turned off or not", async (title, row) => {
    const sheets = tool({ [VENDORS_TAB]: [], [title]: [row] });
    expect(await loadRules(sheets, SETTINGS)).toMatchObject({ ok: true });
  });
});

describe("loadRules: problems", () => {
  const sentences = async (sheets: FakeSheets, settings = SETTINGS) => {
    const loaded = await loadRules(sheets, settings);
    return loaded.ok ? "loaded" : { why: loaded.why, sentences: loaded.sentences };
  };

  it("refuses naming each error, on every tab and in Settings, and leaves a warning out", async () => {
    const sheets = tool({
      [VENDORS_TAB]: [
        { "Bank text starts with": "EXAMPLE BOOKS" },
        { "Bank text starts with": "EXAMPLE CAFE", Vendor: "Example Cafe", Category: "Old" },
      ],
      [CREDITS_TAB]: [{ "Text contains": "bonus", Category: "Novels" }],
      [TAGS_TAB]: [{ Tag: "Events", Months: "Spring" }],
    });
    expect(await sentences(sheets, { otherCreditsCategory: "Books" })).toEqual({
      why: "problems",
      sentences: [
        "Vendors row 2, EXAMPLE BOOKS: Fill in its Vendor.",
        `Credits row 2, bonus: Category "Novels" isn't on the Categories tab.`,
        `Tags row 2, Events: Months "Spring" isn't month names or numbers 1 to 12, separated by commas.`,
        `Other credits category "Books" is for payments out only.`,
      ],
    });
  });

  it("refuses for a rule tab whose header row is wrong, though no rule can be read", async () => {
    const sheets = tool({ [VENDORS_TAB]: null });
    await sheets.addTab(VENDORS_TAB, [[cell("Bank text")], [cell("EXAMPLE BOOKS")]]);
    expect(await sentences(sheets)).toMatchObject({
      why: "problems",
      sentences: [expect.stringMatching(/^The Vendors tab has no header row/)],
    });
  });

  it("refuses for an error on the Categories tab, naming the tab, and blames no rule for the row it can't read", async () => {
    const sheets = tool({
      [VENDORS_TAB]: [...VENDORS, { "Bank text starts with": "EXAMPLE CAFE" }],
      [CATEGORIES_TAB]: [{ Category: "Books", "Used for": "Sometimes" }, { Category: "Other income" }],
    });
    expect(await sentences(sheets)).toEqual({
      why: "problems",
      sentences: [
        `Categories tab: Row 2, Books: Used for "Sometimes" isn't Debit, Credit or Both.`,
        "Vendors row 3, EXAMPLE CAFE: Fill in its Vendor.",
      ],
    });
  });

  it("never repeats a bank identifier", async () => {
    const iban = "DE00123456781234567890";
    const sheets = tool({ [CATEGORIES_TAB]: [{ Category: `Books ${iban}`, "Used for": "Sometimes" }] });
    const refused = await sentences(sheets);
    expect(refused).toMatchObject({ why: "problems" });
    expect(JSON.stringify(refused)).not.toMatch(/\d{8}/);
  });

  it("loads with a warning: a rule's turned-off Category, and an empty Categories tab", async () => {
    const off = [{ ...VENDORS[0]!, Category: "Old" }];
    expect(await loadRules(tool({ [VENDORS_TAB]: off }), SETTINGS)).toMatchObject({
      ok: true,
      book: { problems: [{ level: "warning", tab: "Vendors", row: 2 }] },
    });
    expect(await loadRules(tool({ [CATEGORIES_TAB]: [] }), SETTINGS)).toMatchObject({
      ok: true,
      book: { problems: [{ level: "warning", tab: "Categories", row: null }] },
      categories: [],
    });
  });

  it("lets a failed read through: Google being down isn't a problem in the rules", async () => {
    const sheets = tool();
    sheets.onRead = () => {
      throw new Error("Sheets is down");
    };
    await expect(loadRules(sheets, SETTINGS)).rejects.toThrow("Sheets is down");
  });
});

describe("who calls loadRules", () => {
  it("is nothing under src/tools/: the command-line tools stay on the alias file", () => {
    const { edges } = fileEdges();
    expect(edges.some((e) => e.from === "src/shared/rules/load.ts")).toBe(true);
    const callers = edges.filter((e) => e.to === "src/shared/rules/load.ts").map((e) => e.from);
    expect(callers.filter((from) => from.startsWith("src/tools/"))).toEqual([]);
  });
});
