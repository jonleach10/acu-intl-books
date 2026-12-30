// fillFromRules: every empty Category and Tag cell the vendor rules fill, each with its rule, and rulesGive: what they
// give each line, whatever its cells hold. Held beside rowsToFill, fill-categories and the import. Synthetic vendors only.

import { describe, expect, it } from "vitest";
import { parseDate } from "../src/shared/dates";
import {
  fillFromRules,
  matchingLines,
  type RuleMatchRow,
  rowsToFill,
  rulesGive,
  type VendorRule,
} from "../src/shared/rules/match";
import { parseMoneyFormat } from "../src/shared/program-format";
import { planCategories } from "../src/tools/fill-categories/plan";
import type { AliasTable } from "../src/tools/import-bank-statement/aliases";
import type { BankRow } from "../src/tools/import-bank-statement/bank-format";
import { toSheetEntry } from "../src/tools/import-bank-statement/entries";
import { forAll, type Gen } from "./helpers/property";

const DAY = parseDate("08.10.2026");
const STORE = "Example Online Store";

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

const BOOKS: VendorRule = {
  match: "EXAMPLE BOOKS",
  vendor: "Example Books",
  category: "Books",
  creditCategory: "Refunds",
  tags: [{ tag: "Term 1", months: [10] }, { tag: "Events" }],
};
const CAFE: VendorRule = { match: "EXAMPLE CAFE", vendor: "Example Cafe", category: "Food" };
const TABLE: AliasTable = {
  vendors: [BOOKS, CAFE],
  credits: [{ text: "bonus", category: "Bonus" }],
  creditDefault: "Other income",
  tags: ["Term 1", "Events"],
};
const fill = (rows: RuleMatchRow[], bank: BankRow[] = [], table = TABLE) => fillFromRules(table, rows, bank, STORE, 5);

describe("fillFromRules", () => {
  it("fills each empty Category and Tag cell, with the rule that decides it", () => {
    const [books, cafe, unknown] = [
      row({ tag: " " }),
      row({ vendor: "Example Cafe" }),
      row({ vendor: "Example Unknown" }),
    ];
    expect(fill([books, cafe, unknown])).toEqual({
      categories: [
        { row: books, rule: BOOKS, category: "Books", source: "vendor name", booking: null },
        { row: cafe, rule: CAFE, category: "Food", source: "vendor name", booking: null },
      ],
      tags: [{ row: books, rule: BOOKS, tags: ["Term 1", "Events"], source: "vendor name", booking: null }],
    });
  });

  it("never lists a filled cell, whatever is in it", () => {
    const held = ["Books", "Travel", "books", "Books, Travel", "Books,"];
    expect(fill(held.map((text) => row({ category: text, tag: text })))).toEqual({ categories: [], tags: [] });
  });

  it("goes by the booking's bank text, and gives a payment in the rule's Credit category", () => {
    const own = booking({ amountCents: 1000 });
    const typed = row({ vendor: "Hand typed", booking: own });
    expect(fill([typed], [own]).categories).toEqual([
      { row: typed, rule: BOOKS, category: "Refunds", source: "bank", booking: own },
    ]);
  });

  it("leaves a payment in that only a credit rule or Other credits category decides: no vendor rule fills it", () => {
    const own = booking({ amountCents: 1000, counterparty: "EXAMPLE PAYER", purpose: "a bonus" });
    expect(fill([row({ booking: own })], [own]).categories).toEqual([]);
  });

  it("never copies a vendor's usual Category, as fill-categories does from the sheet's history", () => {
    const usual = Array.from({ length: 5 }, () => row({ vendor: "Example Unknown", category: "Travel" }));
    expect(fill([...usual, row({ vendor: "Example Unknown" })]).categories).toEqual([]);
  });

  it("fills nothing for a rule whose Category is turned off, which the table leaves out", () => {
    const off: AliasTable = { ...TABLE, vendors: [{ match: "EXAMPLE BOOKS", vendor: "Example Books" }] };
    expect(fill([row({ tag: "" })], [], off)).toEqual({ categories: [], tags: [] });
  });

  it("leaves out a rule with a blank Bank text, which would start every line", () => {
    const blank: AliasTable = { ...TABLE, vendors: [{ match: " ", vendor: "", category: "Books" }] };
    expect(fill([row()], [], blank).categories).toEqual([]);
  });
});

describe("two rules with one Vendor and Bank texts of one length", () => {
  const first: VendorRule = { match: "EXBOOKS ONE", vendor: "Example Books", category: "Books" };
  const second: VendorRule = { match: "EXBOOKS TWO", vendor: "Example Books", category: "Supplies" };
  const table: AliasTable = { ...TABLE, vendors: [first, second] };
  const filledBy = (rule: VendorRule, given = table) =>
    rowsToFill(rule, given, [row()], [], STORE, 5).categories.map((f) => f.category);

  it("a line with no booking goes to the first of them, for each rule by itself and for all at once", () => {
    expect(fill([row()], [], table).categories.map((f) => f.category)).toEqual(["Books"]);
    expect(filledBy(first)).toEqual(["Books"]);
    expect(filledBy(second)).toEqual([]);
  });

  it("a changed rule keeps its place, and one the table doesn't have goes after those of its length", () => {
    expect(filledBy({ ...first, category: "Travel" })).toEqual(["Travel"]);
    expect(filledBy({ ...first, match: "EXBOOKS NEW", category: "Travel" })).toEqual([]);
  });
});

describe("rulesGive", () => {
  const give = (rows: RuleMatchRow[], bank: BankRow[] = []) => rulesGive(TABLE, rows, bank, STORE, 5);

  it("says what the rules give each line and by which rule, whatever its cells hold", () => {
    const rows = [
      row({ category: "Travel", tag: "Events" }),
      row({ vendor: "Example Unknown", tag: "" }),
      row({ category: "Books" }),
      row({ vendor: "Example Cafe" }),
    ];
    const { category, tag } = give(rows);
    expect([...category.out]).toEqual([
      [0, { rule: BOOKS, gives: "Books" }],
      [2, { rule: BOOKS, gives: "Books" }],
      [3, { rule: CAFE, gives: "Food" }],
    ]);
    expect([...tag]).toEqual([[0, { rule: BOOKS, gives: "Term 1, Events" }]]);
  });

  it("gives a line with no booking its value for each side, and one with a booking the booking's on both", () => {
    const own = booking({ amountCents: 1000 });
    const { category } = give([row(), row({ booking: own }), row({ vendor: "Example Cafe" })], [own]);
    expect([...category.out].map(([at, g]) => [at, g.gives])).toEqual([
      [0, "Books"],
      [1, "Refunds"],
      [2, "Food"],
    ]);
    expect([...category.in].map(([at, g]) => [at, g.gives])).toEqual([
      [0, "Refunds"],
      [1, "Refunds"],
    ]);
  });

  it("gives nothing to a line that fits an exchange and its reversal equally well, whatever it holds", () => {
    const exchange = booking({ kind: "currency-exchange" });
    const reversal = booking({ line: 3, kind: "currency-exchange", amountCents: 1000 });
    expect([...give([row({ category: "Books" })], [exchange]).category.out]).toHaveLength(1);
    for (const category of ["", "Books", "Refunds"])
      expect([...give([row({ category })], [exchange, reversal]).category.out]).toEqual([]);
  });
});

const CATEGORIES = ["Books", "Food", "Travel"];
const MATCHES = [
  "EXAMPLE",
  "EXAMPLE BOOKS",
  "EXAMPLE BOOTS",
  "EXAMPLE CAFES",
  "EXAMPLE BOOKS CARD",
  "SAMPLE",
  "SAMPLES",
];
const VENDORS = ["Example Books", "Example Cafes", "example  books", "Sample", "Hand typed", ""];

function drawTable(g: Gen): AliasTable {
  const matches = MATCHES.filter(() => g.bool(0.6));
  // Both readers refuse a rule with a tag the table doesn't have.
  const tagsOn = g.bool(0.8);
  // In any order: an alias file's rules aren't sorted.
  const vendors = matches
    .map((match) => ({ match, at: g.next() }))
    .sort((a, b) => a.at - b.at)
    .map(({ match }): VendorRule => ({
      match,
      vendor: g.pick(VENDORS.filter((v) => v !== "")),
      ...(g.bool(0.7) && { category: g.pick(CATEGORIES) }),
      ...(g.bool(0.3) && { creditCategory: g.pick(["Refunds", null]) }),
      ...(tagsOn &&
        g.bool(0.5) && {
          tags: g.array(1, 2, (h) => ({ tag: h.pick(["Term 1", "Events"]), ...(h.bool() && { months: [10] }) })),
        }),
    }));
  return {
    vendors,
    credits: g.bool() ? [{ text: "bonus", category: "Bonus" }] : [],
    creditDefault: g.pick(["Other income", null]),
    ...(tagsOn && { tags: ["Term 1", "Events"] }),
  };
}

const drawBooking = (g: Gen, line: number): BankRow =>
  booking({
    line,
    counterparty: g.pick(["EXAMPLE BOOKS CARD 12", "EXAMPLE BOOTS", "Example Cafes", "SAMPLES 3", "UNKNOWN"]),
    amountCents: g.pick([1000, 2000]) * g.pick([-1, -1, 1]),
    kind: g.pick(["card", "card", "currency-exchange"] as const),
    purpose: g.pick([null, "a bonus"]),
    bookingDate: parseDate(g.pick(["08.10.2026", "31.10.2026", "01.11.2026"])),
  });

function drawLines(g: Gen): { rows: RuleMatchRow[]; bank: BankRow[] } {
  const bank = Array.from({ length: g.int(0, 5) }, (_, i) => drawBooking(g, i + 2));
  const free = [...bank];
  const rows = g.array(0, 8, (h) => {
    const own = h.bool(0.3) && free.length > 0 ? free.splice(h.int(0, free.length - 1), 1)[0]! : undefined;
    return row({
      vendor: h.pick(VENDORS),
      amountCents: h.pick([1000, 2000]),
      date: h.pick([DAY, parseDate("01.11.2026"), null]),
      category: h.pick(["", "", " ", "Books", "books", "Refunds", "Books, Food"]),
      tag: h.pick([null, "", "", "Events", "Events, Term 1,"]),
      ...(own ? { booking: own } : h.bool(0.2) && { booking: null }),
    });
  });
  return { rows, bank };
}

describe("fillFromRules, whatever the rules and the lines", () => {
  const draw = (g: Gen) => ({ table: drawTable(g), ...drawLines(g) });

  it("fills for each rule exactly what rowsToFill gives for that rule, and nothing for any other", () => {
    let categories = 0;
    let tags = 0;
    forAll({ seed: 474, runs: 800 }, draw, ({ table, rows, bank }) => {
      const all = fillFromRules(table, rows, bank, STORE, 5);
      for (const rule of table.vendors) {
        const own = rowsToFill(rule, table, rows, bank, STORE, 5);
        expect(all.categories.filter((f) => f.rule === rule)).toEqual(own.categories.map((f) => ({ ...f, rule })));
        expect(all.tags.filter((f) => f.rule === rule)).toEqual(own.tags.map((f) => ({ ...f, rule })));
      }
      for (const f of [...all.categories, ...all.tags]) expect(table.vendors).toContain(f.rule);
      categories += all.categories.length;
      tags += all.tags.length;
    });
    expect(Math.min(categories, tags)).toBeGreaterThan(200);
  });

  it("with no bookings, fills what fill-categories fills with no history", () => {
    let filled = 0;
    forAll({ seed: 475, runs: 800 }, draw, ({ table: drawn, rows }) => {
      // fill-categories takes the rules in the order given, and the app has them longest first.
      const table = { ...drawn, vendors: [...drawn.vendors].sort((a, b) => b.match.length - a.match.length) };
      const empty = rows
        .filter((r) => r.category.trim() === "" && r.vendor !== "")
        .map((r) => ({ ...r, booking: null }));
      const theirs = planCategories(empty, [], table, STORE, new Map(), 5).flatMap((d, i) =>
        d.status === "fill" ? [[i, d.category]] : [],
      );
      const ours = fillFromRules(table, empty, [], STORE, 5).categories.map((f) => [empty.indexOf(f.row), f.category]);
      expect(ours).toEqual(theirs);
      filled += ours.length;
    });
    expect(filled).toBeGreaterThan(200);
  });

  it("with a line's own booking, fills what the import gives that booking when a vendor rule gives it", () => {
    let filled = 0;
    forAll(
      { seed: 476, runs: 800 },
      (g) => ({ table: drawTable(g), own: drawBooking(g, 2) }),
      ({ table: drawn, own }) => {
        const table = { ...drawn, vendors: [...drawn.vendors].sort((a, b) => b.match.length - a.match.length) };
        const [f] = fillFromRules(table, [row({ booking: own, tag: "" })], [own], STORE, 5).categories;
        const entry = toSheetEntry(own, table, STORE);
        const byVendorRule =
          own.amountCents < 0 || entry.rule === "alias credit category" || entry.category === "Refunds";
        expect(f?.category ?? "").toBe(byVendorRule ? entry.category : "");
        if (f) filled++;
      },
    );
    expect(filled).toBeGreaterThan(200);
  });

  it("gives with rulesGive what matchingLines says the rule gives, for each rule", () => {
    const program = { moneyFormat: parseMoneyFormat("1.234,56 €")!, dateFormat: "YYYY-MM-DD" } as const;
    let compared = 0;
    forAll({ seed: 477, runs: 500 }, draw, ({ table, rows, bank }) => {
      const given = rulesGive(table, rows, bank, STORE, 5);
      for (const rule of table.vendors) {
        const groups = matchingLines(rule, table, rows, bank, STORE, 5, program);
        for (const cell of ["category", "tag"] as const) {
          const { filledNow, proposed, alreadyMatch } = groups[cell];
          for (const l of [...filledNow, ...proposed, ...alreadyMatch]) {
            const ours = (cell === "tag" ? given.tag : given.category[l.side!]).get(l.at);
            // A line the rules leave to a person is a match when it holds the value anyway.
            if (ours === undefined) expect(alreadyMatch).toContain(l);
            else expect(ours).toEqual({ rule, gives: l.gives });
            compared++;
          }
        }
      }
    });
    expect(compared).toBeGreaterThan(500);
  });

  it("gives with rulesGive the same whatever the cells hold: what fillFromRules fills while they are empty", () => {
    forAll({ seed: 478, runs: 500 }, draw, ({ table, rows, bank }) => {
      const given = rulesGive(table, rows, bank, STORE, 5);
      const empty = rows.map((r) => ({ ...r, category: "", tag: r.tag && "" }));
      expect(given).toEqual(rulesGive(table, empty, bank, STORE, 5));
      const fills = fillFromRules(table, empty, bank, STORE, 5);
      expect([...given.category.out].map(([at, g]) => [empty[at], g.rule, g.gives])).toEqual(
        fills.categories.map((f) => [f.row, f.rule, f.category]),
      );
      expect([...given.tag].map(([at, g]) => [empty[at], g.rule, g.gives])).toEqual(
        fills.tags.map((f) => [f.row, f.rule, f.tags.join(", ")]),
      );
    });
  });
});
