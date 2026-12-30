// matchingLines: every bank line a vendor rule would decide, in three groups, and what the rules give a line, held
// beside the import's own toSheetEntry. Synthetic vendors and DE00 IBANs only.

import { describe, expect, it } from "vitest";
import { scrubBankIds } from "../src/shared/bank-ids";
import { parseDate } from "../src/shared/dates";
import { parseMoneyFormat } from "../src/shared/program-format";
import {
  categoryGiven,
  matchingLines,
  type MatchingLines,
  onlyLines,
  rowsToFill,
  type RuleMatchRow,
  tagsGiven,
} from "../src/shared/rules/match";
import { planCategories, sheetHistory } from "../src/tools/fill-categories/plan";
import type { AliasTable, VendorAlias } from "../src/tools/import-bank-statement/aliases";
import type { BankRow } from "../src/tools/import-bank-statement/bank-format";
import { toSheetEntry } from "../src/tools/import-bank-statement/entries";

const EURO = { moneyFormat: parseMoneyFormat("€1,234.56")!, dateFormat: "DD.MM.YYYY" } as const;
const DAY = parseDate("08.10.2026");

function row(o: Partial<RuleMatchRow> = {}): RuleMatchRow {
  return {
    tab: "(10) October 2026",
    rowIndex: 1,
    date: DAY,
    amountCents: 1000,
    vendor: "Example Books",
    category: "",
    tag: null,
    ...o,
  };
}

function booking(o: Partial<BankRow> = {}): BankRow {
  const counterparty = o.counterparty ?? "EXAMPLE BOOKS CARD 12";
  return {
    line: 2,
    fileIndex: 0,
    bookingDate: DAY,
    amountCents: -1000,
    kind: "card",
    counterparty,
    bankCategory: null,
    purpose: null,
    sepaReference: null,
    amazonOrderIds: [],
    foreign: null,
    foreignNotRead: false,
    exchange: null,
    cashFeeCents: null,
    identityText: counterparty,
    purchasedAt: null,
    ...o,
  };
}

const EMPTY: AliasTable = { vendors: [], credits: [], creditDefault: "Other income" };
const RULE: VendorAlias = { match: "EXAMPLE BOOKS", vendor: "Example Books", category: "Books" };

const lines = (
  rule: VendorAlias,
  rows: RuleMatchRow[],
  bank: BankRow[] = [],
  table: AliasTable = EMPTY,
  program: Parameters<typeof matchingLines>[6] = EURO,
) => matchingLines(rule, table, rows, bank, "Example Online Store", 5, program);

/** The place of each line in each group. */
const places = (m: MatchingLines["category"]) => ({
  filledNow: m.filledNow.map((l) => l.at),
  proposed: m.proposed.map((l) => l.at),
  alreadyMatch: m.alreadyMatch.map((l) => l.at),
});

describe("matchingLines: the three groups", () => {
  const rows = [
    row({ category: "Books" }),
    row({ category: "" }),
    row({ category: "Supplies" }),
    row({ vendor: "Example Cafe" }),
  ];

  it("puts an empty Category in filled now, another in proposed, and the rule's own in already match", () => {
    const { category } = lines(RULE, rows);
    expect(places(category)).toEqual({ filledNow: [1], proposed: [2], alreadyMatch: [0] });
    expect(category.head).toBe("Matches 3 bank lines: 1 filled now, 1 proposed for you to check.");
  });

  it("gives a line with no booking whose amount shows money in the Credit category, or nothing without one", () => {
    const paidIn = [row({ moneyIn: true }), row({ moneyIn: true, category: "Refunds" })];
    expect(lines(RULE, paidIn).category.head).toBe("Matches 0 bank lines: 0 filled now, 0 proposed for you to check.");
    const { category } = lines({ ...RULE, creditCategory: "Refunds" }, paidIn);
    expect(places(category)).toEqual({ filledNow: [0], proposed: [], alreadyMatch: [1] });
    expect(category.filledNow[0]).toMatchObject({ gives: "Refunds", side: "in" });
  });

  it("can be shown for one of the rule's two Categories alone, with its own count", () => {
    const { category } = lines({ ...RULE, creditCategory: "Refunds" }, [...rows, row({ moneyIn: true })]);
    expect(places(onlyLines(category, (l) => l.side === "out"))).toEqual({
      filledNow: [1],
      proposed: [2],
      alreadyMatch: [0],
    });
    expect(onlyLines(category, (l) => l.side === "out").head).toBe(
      "Matches 3 bank lines: 1 filled now, 1 proposed for you to check.",
    );
    expect(places(onlyLines(category, (l) => l.side === "in"))).toEqual({
      filledNow: [4],
      proposed: [],
      alreadyMatch: [],
    });
    expect(onlyLines(category, (l) => l.side === "in").head).toBe(
      "Matches 1 bank line: 1 filled now, 0 proposed for you to check.",
    );
  });

  it("gives a line nobody can call a payment in or out no Category, and its tags all the same", () => {
    const unknown = [row({ moneyIn: null, tag: "" }), row({ moneyIn: null, category: "Supplies" })];
    const rule: VendorAlias = { ...RULE, creditCategory: "Refunds", tags: [{ tag: "Events" }] };
    const { category, tag } = lines(rule, unknown);
    expect(places(category)).toEqual({ filledNow: [], proposed: [], alreadyMatch: [] });
    expect(places(tag).filledNow).toEqual([0]);
    // A booking says it by its sign.
    expect(places(lines(rule, [row({ moneyIn: null, booking: booking() })]).category).filledNow).toEqual([0]);
  });

  it("shows each line's vendor, date, amount and month in the program's formats, what it holds and what it gets", () => {
    const line = { ...rows[2]!, amountCents: 123456 };
    expect(lines(RULE, [line]).category.proposed).toEqual([
      {
        at: 0,
        vendor: "Example Books",
        date: "08.10.2026",
        amount: "€1,234.56",
        month: "October 2026",
        holds: "Supplies",
        gives: "Books",
        side: "out",
        matchedBy: "vendor name",
        note: "Matched by the Vendor column",
      },
    ]);
    const us = { moneyFormat: parseMoneyFormat("$1,234.56")!, dateFormat: "MM/DD/YYYY" } as const;
    expect(lines(RULE, [line], [], EMPTY, us).category.proposed[0]).toMatchObject({
      date: "10/08/2026",
      amount: "$1,234.56",
    });
  });

  it("counts one line, and none, in words that read right", () => {
    expect(lines(RULE, [row()]).category.head).toBe("Matches 1 bank line: 1 filled now, 0 proposed for you to check.");
    expect(lines(RULE, []).category.head).toBe("Matches 0 bank lines: 0 filled now, 0 proposed for you to check.");
  });

  it("sorts Tag cells the same way, for the line's month, whatever order the cell lists them in", () => {
    const tagged: VendorAlias = { ...RULE, tags: [{ tag: "Term 1", months: [9, 10] }, { tag: "Events" }] };
    const november = { tab: "(11) November 2026", date: parseDate("03.11.2026") };
    const { tag } = lines(tagged, [
      row({ tag: "" }),
      row({ tag: "Events, Term 1" }),
      row({ tag: "Events" }),
      row({ tag: "Events", ...november }),
      row({ tag: null }),
    ]);
    expect(places(tag)).toEqual({ filledNow: [0], proposed: [2], alreadyMatch: [1, 3] });
    expect(tag.head).toBe("Matches 4 bank lines: 1 filled now, 1 proposed for you to check.");
    expect(tag.proposed[0]).toMatchObject({ holds: "Events", gives: "Term 1, Events" });
  });

  it("only matches an undated line's Tag: the rule's tags for some months may be missing, so none is filled or proposed", () => {
    const tagged: VendorAlias = { ...RULE, tags: [{ tag: "Term 1", months: [10] }, { tag: "Events" }] };
    const undated = ["", "Events", "Term 1, Events"].map((tag) => row({ tag, date: null }));
    const { tag } = lines(tagged, undated);
    expect(places(tag)).toEqual({ filledNow: [], proposed: [], alreadyMatch: [1] });
    expect(rowsToFill(tagged, EMPTY, undated, [], "Example Online Store", 5).tags).toEqual([]);
  });

  it("leaves out a line the rule decides but gives nothing: there is nothing to fill or propose", () => {
    const noCategory: VendorAlias = { match: "EXAMPLE BOOKS", vendor: "Example Books" };
    const { category, tag } = lines(noCategory, [row(), row({ category: "Supplies", tag: "Events" })]);
    expect(places(category)).toEqual({ filledNow: [], proposed: [], alreadyMatch: [] });
    expect(places(tag)).toEqual({ filledNow: [], proposed: [], alreadyMatch: [] });
  });
});

describe("matchingLines: which rule decides", () => {
  it("goes by the booking's bank text when there is one, else by the Vendor cell, and each line says which", () => {
    const byBank = row({ vendor: "Example hand typed" });
    const byVendor = row({ amountCents: 2000 });
    const { filledNow } = lines(RULE, [byBank, byVendor], [booking()]).category;
    expect(filledNow.map((l) => [l.at, l.matchedBy, l.note])).toEqual([
      [0, "bank", null],
      [1, "vendor name", "Matched by the Vendor column"],
    ]);
  });

  it("goes by the bank text alone when there is a booking, even if the Vendor cell names the rule", () => {
    const { category } = lines(RULE, [row()], [booking({ counterparty: "EXAMPLE CAFE MUSTERSTADT" })]);
    expect(places(category)).toEqual({ filledNow: [], proposed: [], alreadyMatch: [] });
  });

  it("goes by the booking a line brings, whatever its Vendor cell says, and gives that booking to no other line", () => {
    const own = booking();
    const typed = row({ vendor: "Hand typed", category: "Books", booking: own });
    const twin = row();
    const { filledNow, alreadyMatch } = lines(RULE, [twin, typed], [own]).category;
    expect(alreadyMatch.map((l) => [l.at, l.matchedBy])).toEqual([[1, "bank"]]);
    expect(filledNow.map((l) => [l.at, l.matchedBy])).toEqual([[0, "vendor name"]]);
    // Without it, the pairing can't tell that the booking is this line's.
    expect(lines(RULE, [{ ...typed, booking: undefined }], [own]).category.alreadyMatch).toEqual([]);
  });

  it("goes by the Vendor cell of a line that is known to have no booking, though one would fit it", () => {
    const { category } = lines(RULE, [row({ booking: null })], [booking({ counterparty: "EXAMPLE CAFE" })]);
    expect(category.filledNow).toMatchObject([{ at: 0, matchedBy: "vendor name" }]);
  });

  it("takes more lines with a shorter match, and a longer rule that is there keeps its own", () => {
    const table: AliasTable = {
      ...EMPTY,
      vendors: [{ match: "EXAMPLE BOOKS MUSTERSTADT", vendor: "Example Books Musterstadt", category: "Travel" }],
    };
    const rows = [1000, 2000, 3000].map((amountCents) => row({ amountCents }));
    const bank = ["EXAMPLE BOOKS CARD 12", "EXAMPLE BOOKS ONLINE", "EXAMPLE BOOKS MUSTERSTADT NORD"].map(
      (counterparty, i) => booking({ counterparty, amountCents: -1000 * (i + 1), line: i + 2 }),
    );
    expect(places(lines({ ...RULE, match: "EXAMPLE BOOKS CARD" }, rows, bank, table).category).filledNow).toEqual([0]);
    expect(places(lines({ ...RULE, match: "EXAMPLE BOOKS" }, rows, bank, table).category).filledNow).toEqual([0, 1]);
  });

  it("puts the candidate in place of the rule with its bank text, compared as the table compares them", () => {
    const table: AliasTable = {
      ...EMPTY,
      vendors: [{ match: " example  books ", vendor: "Example Books", category: "Supplies" }],
    };
    expect(places(lines(RULE, [row({ category: "Books" })], [booking()], table).category).alreadyMatch).toEqual([0]);
  });

  it("matches nothing while the match is empty, as it is before the admin types one", () => {
    const { category } = lines({ match: " ", vendor: "Example Books", category: "Books" }, [row()], [booking()]);
    expect(category.head).toBe("Matches 0 bank lines: 0 filled now, 0 proposed for you to check.");
  });

  it("matches no line with a blank Vendor cell and no booking, even while the rule's Vendor is blank", () => {
    const { category } = lines({ match: "EXAMPLE BOOKS", vendor: "", category: "Books" }, [row({ vendor: " " })]);
    expect(places(category).filledNow).toEqual([]);
  });

  it("gives a payment in the Credit category, and leaves one alone that a credit rule or the default decides", () => {
    const paidIn = booking({ amountCents: 1000 });
    const withCredit = { ...RULE, creditCategory: "Refunds" };
    expect(lines(withCredit, [row()], [paidIn]).category.filledNow).toMatchObject([{ gives: "Refunds" }]);
    expect(places(lines(RULE, [row()], [paidIn]).category).filledNow).toEqual([]);
  });

  it("with no booking, counts a line that holds the rule's Credit category as already matching", () => {
    const withCredit = { ...RULE, creditCategory: "Refunds" };
    expect(places(lines(withCredit, [row({ category: "Refunds" })]).category).alreadyMatch).toEqual([0]);
    const creditOnly: VendorAlias = { match: "EXAMPLE BOOKS", vendor: "Example Books", creditCategory: "Refunds" };
    expect(places(lines(creditOnly, [row({ category: "Refunds" }), row()]).category)).toEqual({
      filledNow: [],
      proposed: [],
      alreadyMatch: [0],
    });
  });
});

describe("matchingLines: what the lines may show", () => {
  it("holds no row number in any string, and names a line by its place in the list it was given", () => {
    const rows = [row({ rowIndex: 7654 }), row({ rowIndex: 7655, category: "Supplies", tag: "Events" })];
    const result = lines({ ...RULE, tags: [{ tag: "Term 1" }] }, rows, [booking()]);
    const json = JSON.stringify(result);
    expect(result.category.filledNow).toHaveLength(1);
    expect(result.category.proposed).toHaveLength(1);
    expect(json).not.toMatch(/765[4-6]/);
  });

  it("scrubs every text: a Vendor cell and a Category that hold a bank reference", () => {
    const rule = { ...RULE, vendor: "Example Books DE00123456781234567890" };
    const held = row({ vendor: rule.vendor, category: "Supplies 12345678", tab: "Lines 12345678" });
    const [line] = lines(rule, [held]).category.proposed;
    expect(line).toMatchObject({ vendor: "Example Books …", holds: "Supplies …", month: "Lines …" });
    for (const text of Object.values(line!)) if (typeof text === "string") expect(scrubBankIds(text)).toBe(text);
  });
});

describe("matchingLines and rowsToFill", () => {
  const rule: VendorAlias = {
    ...RULE,
    creditCategory: "Refunds",
    tags: [{ tag: "Term 1", months: [10] }, { tag: "Events" }],
  };
  const table: AliasTable = {
    vendors: [{ match: "EXAMPLE BOOKS MUSTERSTADT", vendor: "Example Books Musterstadt", category: "Travel" }],
    credits: [{ text: "bonus", category: "Bonus" }],
    creditDefault: "Other income",
    tags: ["Term 1"],
  };
  const rows = [
    row({ tag: "" }),
    row({ tag: "", amountCents: 2000 }),
    row({ tag: "Events", amountCents: 3000 }),
    row({ tag: "", amountCents: 4000, category: "Books" }),
    row({ tag: "", amountCents: 5000, vendor: "Example Cafe" }),
    // Twins with one booking between them: the first takes it.
    row({ tag: "Events", amountCents: 6000, category: "Supplies" }),
    row({ tag: "", amountCents: 6000 }),
    // The booking is a day later, in the next month.
    row({ tag: "", amountCents: 7000, date: parseDate("31.10.2026") }),
    // The booking's bank text has no rule; the Vendor cell names the candidate.
    row({ tag: "", amountCents: 8000 }),
    row({ tag: "", amountCents: 9000, date: null }),
  ];
  const bank = [
    booking({ line: 2 }),
    booking({ line: 3, amountCents: 2000 }),
    booking({ line: 4, amountCents: -3000, counterparty: "EXAMPLE BOOKS MUSTERSTADT" }),
    booking({ line: 5, amountCents: -6000 }),
    booking({ line: 6, amountCents: -7000, bookingDate: parseDate("01.11.2026") }),
    booking({ line: 7, amountCents: -8000, counterparty: "EXAMPLE CAFE" }),
  ];

  it.each([
    ["with bookings", bank, [0, 1, 6, 7, 9], [0, 1, 3, 6, 7]],
    ["with none", [], [0, 1, 2, 6, 7, 8, 9], [0, 1, 3, 6, 7, 8]],
  ])("%s, the fills are exactly the filled now group, for Category and for Tag", (_what, given, categories, tags) => {
    const matched = lines(rule, rows, given, table);
    const fills = rowsToFill(rule, table, rows, given, "Example Online Store", 5);
    expect(places(matched.category).filledNow).toEqual(categories);
    expect(places(matched.tag).filledNow).toEqual(tags);
    expect(fills.categories.map((f) => [rows.indexOf(f.row), f.category, f.source])).toEqual(
      matched.category.filledNow.map((l) => [l.at, l.gives, l.matchedBy]),
    );
    expect(fills.tags.map((f) => [rows.indexOf(f.row), f.tags.join(", "), f.source])).toEqual(
      matched.tag.filledNow.map((l) => [l.at, l.gives, l.matchedBy]),
    );
  });
});

describe("what the rules give a line with a booking, beside the import's toSheetEntry", () => {
  const vendors: VendorAlias[] = [
    {
      match: "EXAMPLE BOOKS MUSTERSTADT",
      vendor: "Example Books Musterstadt",
      category: "Travel",
      tags: [{ tag: "Events" }],
    },
    {
      match: "EXAMPLE BOOKS",
      vendor: "Example Books",
      category: "Books",
      creditCategory: "Refunds",
      tags: [{ tag: "Term 1", months: [9, 10] }, { tag: "Events" }],
    },
    { match: "EXAMPLE CAFE", vendor: "Example Cafe" },
  ];
  const credits = [
    { counterparty: "EXAMPLE PAYER", category: "Fees paid" },
    { text: "bonus", category: "Bonus" },
  ];
  const TABLES: [string, AliasTable][] = [
    ["tags on", { vendors, credits, creditDefault: "Other income", tags: ["Term 1", "Events"] }],
    ["tags off", { vendors, credits, creditDefault: "Other income" }],
    ["no rules", EMPTY],
    [
      "Categories for payments in turned off",
      {
        vendors: vendors.map((v) => (v.creditCategory ? { ...v, creditCategory: null } : v)),
        credits: [{ counterparty: "EXAMPLE PAYER", category: null }, credits[1]!],
        creditDefault: null,
      },
    ],
  ];
  const bookings = [
    "EXAMPLE BOOKS CARD 12",
    "example books  musterstadt nord",
    "EXAMPLE CAFE",
    "EXAMPLE PAYER",
    "EXAMPLE UNKNOWN",
  ].flatMap((counterparty) =>
    [-1000, 1000, 0].flatMap((amountCents) =>
      (["card", "transfer", "currency-exchange"] as const).flatMap((kind) =>
        [null, "a bonus for October"].flatMap((purpose) =>
          ["08.10.2026", "01.12.2026"].map((date) =>
            booking({ counterparty, amountCents, kind, purpose, bookingDate: parseDate(date) }),
          ),
        ),
      ),
    ),
  );

  it.each(TABLES)("gives the same Category and tags, payments in and out: %s", (_what, table) => {
    expect(bookings).toHaveLength(180);
    for (const b of bookings) {
      const entry = toSheetEntry(b, table, "Example Online Store");
      const line = { date: DAY, vendor: "Example Books", booking: b };
      const side = b.amountCents > 0 ? "in" : "out";
      expect([categoryGiven(table, line, side).category, tagsGiven(table, line).tags]).toEqual([
        entry.category,
        entry.tags,
      ]);
    }
  });

  // The usual Category and the Vendor cell's own rule would each fill the row if the booking didn't have the last word.
  it.each(TABLES)("fill-categories gives a currency exchange the same Category too, or none: %s", (_what, table) => {
    const history = sheetHistory(Array.from({ length: 3 }, () => ({ vendor: "Example Books", category: "Travel" })));
    const exchanges = bookings.filter((b) => b.kind === "currency-exchange");
    expect(exchanges).toHaveLength(60);
    for (const b of exchanges) {
      const { category } = toSheetEntry(b, table, "Example Online Store");
      const target = row({ date: b.bookingDate, amountCents: Math.abs(b.amountCents) });
      const [d] = planCategories([target], [b], table, "Example Online Store", history, 5);
      // Every counterparty here starts with the Vendor's first word, so each row pairs with its booking.
      expect(d!.booking).toBe(b);
      expect(d).toMatchObject(category === "" ? { status: "needs-you" } : { status: "fill", category, source: "bank" });
    }
  });

  it("takes the side from the booking's sign, whichever side is asked for", () => {
    const table = TABLES[0]![1];
    const paidIn = { date: DAY, vendor: "", booking: booking({ amountCents: 1000 }) };
    expect(categoryGiven(table, paidIn, "out").category).toBe("Refunds");
  });
});

describe("a currency exchange", () => {
  const rule: VendorAlias = { ...RULE, creditCategory: "Refunds" };
  const table: AliasTable = { ...EMPTY, credits: [{ text: "EXAMPLE", category: "Bonus" }] };
  const exchange = (amountCents: number) => booking({ kind: "currency-exchange", amountCents });

  it.each([
    ["out", -1000, "Books"],
    ["in", 1000, "Refunds"],
  ])(
    "money %s: the line the admin just set is in already match, beside one filled and one proposed",
    (_way, cents, gives) => {
      const [set, empty, other] = [exchange(cents), exchange(cents), exchange(cents)];
      const rows = [
        row({ vendor: "Hand typed", category: gives, booking: set }),
        row({ booking: empty }),
        row({ category: "Supplies", booking: other }),
      ];
      const { category } = lines(rule, rows, [set, empty, other], table);
      expect(places(category)).toEqual({ filledNow: [1], proposed: [2], alreadyMatch: [0] });
      expect(category.filledNow[0]).toMatchObject({ gives, matchedBy: "bank" });
    },
  );

  it("isn't filled or proposed when its line fits its reversal as well, whichever is older, as in fill-categories", () => {
    const older = { line: 9 };
    const pairs = [
      [exchange(-1000), booking({ kind: "currency-exchange", amountCents: 1000, ...older })],
      [exchange(1000), booking({ kind: "currency-exchange", amountCents: -1000, ...older })],
    ];
    for (const bank of pairs) {
      const rows = [row(), row({ category: "Supplies" })];
      expect(rowsToFill(rule, table, rows, bank, "Example Online Store", 5).categories).toEqual([]);
      expect(places(lines(rule, rows, bank, table).category)).toEqual({
        filledNow: [],
        proposed: [],
        alreadyMatch: [],
      });
      const [d] = planCategories([row()], bank, { ...table, vendors: [rule] }, "Example Online Store", new Map(), 5);
      expect(d!.status).toBe("needs-you");
    }
  });

  it("is filled when its line brings its booking, or its reversal is another line's", () => {
    const [out, back] = [exchange(-1000), exchange(1000)];
    const both = [row({ booking: out }), row({ booking: back })];
    expect(lines(rule, both, [out, back], table).category.filledNow.map((l) => l.gives)).toEqual(["Books", "Refunds"]);
    const one = [row(), row({ booking: back })];
    expect(lines(rule, one, [out, back], table).category.filledNow.map((l) => l.gives)).toEqual(["Books", "Refunds"]);
  });

  it("gets nothing from a rule that gives nothing for its direction, and nothing from a credit rule or the default", () => {
    const outOnly = lines(RULE, [row({ booking: exchange(1000) })], [], table).category;
    expect(places(outOnly)).toEqual({ filledNow: [], proposed: [], alreadyMatch: [] });
    const line = { date: DAY, vendor: "", booking: exchange(1000) };
    expect(categoryGiven({ ...table, vendors: [RULE] }, line, "in")).toEqual({
      rule: RULE,
      category: "",
      byRule: false,
    });
  });
});
