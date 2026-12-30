// A vendor rule's proposal: the needs-attention item for a bank line whose Category or Tag cell holds something else than
// the rule gives. What it stores and its fingerprint are a stored format, so they are literals here. Synthetic data only.

import { describe, expect, it } from "vitest";
import { cell } from "../src/sandbox/fakes/sheets";
import { formatDate, parseDate } from "../src/shared/dates";
import { bankLineSubjects } from "../src/shared/items/bank-lines";
import { parseHolds } from "../src/shared/items/holds";
import { formatKey, type RowSubject } from "../src/shared/items/key";
import { KINDS } from "../src/shared/items/kinds";
import {
  ITEM_COLUMNS,
  type ItemLine,
  type LineToWrite,
  lineTexts,
  newLine,
  readLines,
  rowOf,
} from "../src/shared/items/line";
import { planLines } from "../src/shared/items/plan";
import { proposalSays, RULE_PROPOSAL, type RuleProposal } from "../src/shared/items/rule-proposal";
import { changeId } from "../src/shared/log/format";
import { moneyOf, parseMoneyFormat } from "../src/shared/program-format";
import { fillFromRules, matchingLines, type RuleMatchRow, rulesGive, type VendorRule } from "../src/shared/rules/match";
import {
  type LineNow,
  planProposals,
  proposalFingerprint,
  type ProposalsNow,
  proposalsToClose,
} from "../src/shared/rules/proposal";
import type { AliasTable } from "../src/tools/import-bank-statement/aliases";
import type { BankRow } from "../src/tools/import-bank-statement/bank-format";
import { forAll, type Gen } from "./helpers/property";
import { waitsForRealWork } from "./helpers/real-work";

waitsForRealWork("Thousands of drawn rules and lines in a test, each planned and closed again");

const PROPOSAL = 9;
const TAB = "(10) October 2026";
const STORE = "Example Online Store";
const IBAN = "DE00123456781234567890";
const CHANGE = changeId("20261114-152005-a1b2c3", 3);
const ADDED = "2026-11-14T15:20:05+01:00";
const EURO = { moneyFormat: parseMoneyFormat("€1,234.56")!, dateFormat: "DD.MM.YYYY" } as const;

const RULE: VendorRule = {
  match: "EXAMPLE BOOKS",
  vendor: "Example Books",
  category: "Books",
  tags: [{ tag: "Term 1", months: [10] }, { tag: "Events" }],
};
const TABLE: AliasTable = { vendors: [RULE], credits: [], creditDefault: "Other income", tags: ["Term 1", "Events"] };

function row(o: Partial<RuleMatchRow> = {}): RuleMatchRow {
  return {
    tab: TAB,
    rowIndex: 1,
    date: parseDate("08.10.2026"),
    amountCents: 1000,
    vendor: "Example Books",
    category: "Travel",
    tag: "Trip",
    ...o,
  };
}

/** The bank's own booking of a row: a payment in when the cents are above zero. */
function booking(amountCents: number, counterparty = "EXAMPLE BOOKS CARD 12"): BankRow {
  return {
    line: 2,
    fileIndex: 0,
    bookingDate: parseDate("08.10.2026"),
    amountCents,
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
  };
}

/** Each row's subject, as bankLineSubjects gives it from the tab's cells. */
function subjectsOf(rows: readonly RuleMatchRow[], program: Parameters<typeof moneyOf>[0] = EURO) {
  const money = moneyOf(program);
  const cells = [
    ["Date", "Vendor", "Amount"].map((h) => cell(h)),
    ...rows.map((r) => [
      cell(r.date === null ? "soon" : formatDate(r.date)),
      cell(r.vendor),
      cell(money.format(r.amountCents)),
    ]),
  ];
  return bankLineSubjects(rows[0]?.tab ?? TAB, cells, money).map((l) => l.subject);
}

type Program = Parameters<typeof matchingLines>[6];
/** The rule's proposals for the rows, Category and then Tag, as an offer that sets both raises them. */
function raise(rows: readonly RuleMatchRow[], rule = RULE, table = TABLE, program: Program = EURO) {
  const matches = matchingLines(rule, table, rows, [], STORE, 5, program);
  const subjects = subjectsOf(rows, program);
  const [category, tag] = (["Category", "Tag"] as const).map((column) =>
    planProposals({
      column,
      rule,
      lines: matches[column === "Category" ? "category" : "tag"].proposed,
      rows,
      subjectOf: (at) => subjects[at] ?? null,
      change: CHANGE,
    }),
  );
  return { items: [...category!.items, ...tag!.items], notMade: [...category!.notMade, ...tag!.notMade] };
}

/** The tab's lines, stored and read back. */
const stored = (lines: readonly LineToWrite[]): ItemLine[] =>
  readLines(
    [
      ITEM_COLUMNS.map((c) => cell(c)),
      ...lines.map((l) => rowOf(lineTexts(l, KINDS), ITEM_COLUMNS).map((t) => cell(t))),
    ],
    KINDS,
  );

describe("what a proposal stores", () => {
  it("is this line, for a Category and for a Tag", () => {
    const { items, notMade } = raise([row()]);
    expect(notMade).toEqual([]);
    const texts = items.map((i) => lineTexts(newLine(i, ADDED), KINDS));
    const filled = (t: Record<string, string>) => Object.fromEntries(Object.entries(t).filter(([, v]) => v !== ""));
    const same = {
      Kind: "9",
      Month: "2026-10",
      Added: ADDED,
      What: "Example Books, 08.10.2026, €10.00, October 2026",
      Where: "(10) October 2026",
    };
    expect(texts.map(filled)).toEqual([
      {
        ...same,
        Key: "9/row:(10) October 2026|08.10.2026|1000|1#nsacpig",
        Holds: `{"v":1,"column":"Category","holds":"Travel","gives":"Books","side":"Category","bankText":"EXAMPLE BOOKS","change":"20261114-152005-a1b2c3-3"}`,
      },
      {
        ...same,
        Key: "9/row:(10) October 2026|08.10.2026|1000|1#qvhtqoh",
        Holds: `{"v":1,"column":"Tag","holds":"Trip","gives":"Term 1, Events","side":null,"bankText":"EXAMPLE BOOKS","change":"20261114-152005-a1b2c3-3"}`,
      },
    ]);
  });

  it("says which of the rule's Categories it gives: the Credit category for a payment in", () => {
    const refund = { ...RULE, creditCategory: "Refunds" };
    const [paidIn, paidOut] = [booking(1000), booking(-1000)];
    const rows = [row({ booking: paidIn, tag: null }), row({ booking: paidOut, tag: null }), row({ tag: null })];
    expect(raise(rows, refund).items.map((i) => i.holds)).toMatchObject([
      { gives: "Refunds", side: "Credit category" },
      { gives: "Books", side: "Category" },
      { gives: "Books", side: "Category" },
    ]);
  });

  it("reads back as it was, with the change's ID whole though it starts with eight digits", () => {
    const { items } = raise([row()]);
    const lines = stored(items.map((i) => newLine(i, ADDED)));
    expect(lines.map((l) => l.known && l.holds)).toEqual(items.map((i) => ({ state: "read", data: i.holds })));
  });

  it("names the line in the program's own formats", () => {
    const program = { moneyFormat: parseMoneyFormat("1.234,56 $")!, dateFormat: "MM/DD/YYYY" } as const;
    const { items } = raise([row({ amountCents: 123456 })], RULE, TABLE, program);
    expect(items[0]).toMatchObject({
      what: "Example Books, 10/08/2026, 1.234,56 $, October 2026",
      key: { subject: { cents: 123456 } },
    });
  });

  it("says its sentence, by its column", () => {
    expect(proposalSays({ column: "Category" })).toBe("The Category differs from the vendor rule.");
    expect(proposalSays({ column: "Tag" })).toBe("The Tag differs from the vendor rule.");
  });

  it.each([
    ["another column", { column: "Vendor" }],
    ["a blank value", { gives: " " }],
    ["a value that isn't text", { holds: 7 }],
    ["no bank text", { bankText: undefined }],
    ["no side for a Category", { side: null }],
    ["a side that isn't one", { side: "in" }],
    ["a side for a Tag", { column: "Tag" }],
    ["a change that isn't one of the log's", { change: "12345678" }],
    ["an IBAN as the change", { change: IBAN }],
  ])("is unreadable with %s, as somebody can edit the cell", (_what, edit) => {
    const good = {
      v: 1,
      column: "Category",
      holds: "Travel",
      gives: "Books",
      side: "Category",
      bankText: "EXAMPLE BOOKS",
      change: CHANGE,
    };
    expect(parseHolds(JSON.stringify(good), RULE_PROPOSAL).state).toBe("read");
    const held = parseHolds(JSON.stringify({ ...good, ...edit }), RULE_PROPOSAL);
    expect(held.state).toBe("unreadable");
    expect(JSON.stringify(held)).not.toMatch(/DE00|12345678/);
  });

  it("is a later version's when a later version wrote it", () => {
    expect(parseHolds('{"v":2,"column":"Category"}', RULE_PROPOSAL).state).toBe("later");
  });
});

describe("the fingerprint", () => {
  const print = (o: Partial<RuleProposal> = {}) =>
    proposalFingerprint({ column: "Category", holds: "Travel", gives: "Books", ...o });

  it("changes with the column and with either value", () => {
    const all = [
      print(),
      print({ column: "Tag" }),
      print({ holds: "Food" }),
      print({ gives: "Food" }),
      print({ holds: "travel" }),
    ];
    expect(new Set(all).size).toBe(all.length);
    expect(print({ holds: "Books", gives: "Travel" })).not.toBe(print());
  });

  it("doesn't change with spaces around a value or a comma, or with the order, repeats and commas of tags", () => {
    expect(print({ holds: " Travel " })).toBe(print());
    for (const holds of ["Books,Travel", "Books,  Travel", "Books , Travel "])
      expect(print({ holds })).toBe(print({ holds: "Books, Travel" }));
    expect(print({ gives: "Meals,Drinks" })).toBe(print({ gives: "Meals, Drinks" }));
    for (const holds of ["Travel, Books", "Books, Travel,", "Books Travel"])
      expect(print({ holds })).not.toBe(print({ holds: "Books, Travel" }));
    const tags = (holds: string) => print({ column: "Tag", holds, gives: "Term 1, Events" });
    for (const holds of ["Events,Trip", "Trip, Events, ", "Trip, Events, Trip"])
      expect(tags(holds)).toBe(tags("Trip, Events"));
    expect(print({ column: "Tag", gives: "Events, Term 1" })).toBe(print({ column: "Tag", gives: "Term 1, Events" }));
  });

  it("for any two proposals, is the same exactly when the column and both values are", () => {
    const TAGS = ["Term 1", "Events", "Trip", "term 1"];
    const value = (g: Gen, column: string): string =>
      column === "Category"
        ? `${g.pick(["Books", "books", "Books, Travel", "Books,Travel", "Books ,Travel", "Travel, Books", "Books,"])}${g.pick(["", " "])}`
        : `${g.array(1, 3, (h) => h.pick(TAGS)).join(g.pick([",", ", "]))}${g.pick(["", ",", " "])}`;
    const draw = (g: Gen) => {
      const column = g.pick(["Category", "Tag"] as const);
      return { column, holds: value(g, column), gives: value(g, column) };
    };
    /** Whether two texts are one value, said apart from the code: a Category's parts in order, a Tag cell's set of tags. */
    const parts = (text: string): string[] => text.split(",").map((t) => t.trim());
    const has = (text: string, tag: string): boolean => parts(text).includes(tag);
    const one = (column: string, a: string, b: string): boolean =>
      column === "Category" ? parts(a).join("|") === parts(b).join("|") : TAGS.every((t) => has(a, t) === has(b, t));
    // Half the pairs differ in what the cell holds at most.
    const pair = (g: Gen) => {
      const a = draw(g);
      return [a, g.bool() ? { ...a, holds: value(g, a.column) } : draw(g)] as const;
    };
    let same = 0;
    forAll({ seed: 4742, runs: 4000 }, pair, ([a, b]) => {
      const equal = a.column === b.column && one(a.column, a.holds, b.holds) && one(a.column, a.gives, b.gives);
      expect(proposalFingerprint(a) === proposalFingerprint(b)).toBe(equal);
      if (equal) same++;
    });
    expect(same).toBeGreaterThan(200);
    expect(same).toBeLessThan(3000);
  });
});

describe("planProposals", () => {
  it("raises one for each line that holds something else, on that line, and none for an empty or matching one", () => {
    const rows = [
      row({ category: "Books", tag: "Events, Term 1" }),
      row({ category: "", tag: "" }),
      row({ category: "Travel", tag: null }),
      row({ category: "Books, Travel", tag: null }),
    ];
    const { items } = raise(rows);
    expect(items.map((i) => [(i.key.subject as RowSubject).place, i.holds])).toEqual([
      [
        3,
        {
          column: "Category",
          holds: "Travel",
          gives: "Books",
          side: "Category",
          bankText: "EXAMPLE BOOKS",
          change: CHANGE,
        },
      ],
      [
        4,
        {
          column: "Category",
          holds: "Books, Travel",
          gives: "Books",
          side: "Category",
          bankText: "EXAMPLE BOOKS",
          change: CHANGE,
        },
      ],
    ]);
  });

  it("makes none with a bank reference in it, and says why without repeating it", () => {
    const { items, notMade } = raise([row({ category: `Travel ${IBAN}`, tag: "Trip 12345678" })]);
    expect(items).toEqual([]);
    expect(notMade).toEqual([
      { at: 0, sentence: "The Category cell holds a bank reference. Ask support to change it." },
      { at: 0, sentence: "The Tag cell holds a bank reference. Ask support to change it." },
    ]);
  });

  it.each([
    ["bank text", { ...RULE, match: "EXAMPLE BOOKS 12345678", tags: undefined }],
    ["Category", { ...RULE, category: `Books ${IBAN}`, tags: undefined }],
  ])("makes none from a rule with a bank reference in its %s", (_what, rule) => {
    const { items, notMade } = raise([row({ vendor: rule.vendor })], rule);
    expect(items).toEqual([]);
    expect(notMade).toEqual([{ at: 0, sentence: "The vendor rule holds a bank reference. Change it in Rules." }]);
  });

  it("makes none for a line that can't be named, for its date or amount", () => {
    const { items, notMade } = raise([row({ date: null, tag: null })]);
    expect(items).toEqual([]);
    expect(notMade).toEqual([
      { at: 0, sentence: "The date or amount of this bank line can't be read. Ask support to correct it." },
    ]);
  });

  it("isn't raised again once dismissed with the same values, and is when either value changed", () => {
    const [first] = raise([row({ tag: null })]).items;
    const line = (over: Partial<LineToWrite>): ItemLine[] => stored([{ ...newLine(first!, ADDED), ...over }]);
    const over = { resolved: ADDED };
    const dismissed = line({ ...over, dismissedBecause: "It was a trip" });
    const added = (lines: ItemLine[], rows: RuleMatchRow[], rule = RULE) =>
      planLines(lines, PROPOSAL, { items: raise(rows, rule).items, checked: () => false }, KINDS).add.length;
    expect(added(dismissed, [row({ category: "Travel ", tag: null })])).toBe(0);
    expect(added(dismissed, [row({ category: "Food", tag: null })])).toBe(1);
    expect(added(dismissed, [row({ tag: null })], { ...RULE, category: "Food" })).toBe(1);
    expect(added(line({}), [row({ tag: null })])).toBe(0);
    expect(added(line({ ...over, how: "Undone with the rule" }), [row({ tag: null })])).toBe(1);
  });
});

describe("proposalsToClose", () => {
  const rows = [row(), row({ vendor: "Example Cafe", amountCents: 2000 })];
  const lines = stored(raise(rows).items.map((i) => newLine(i, ADDED)));

  /** What is there now: the rows as they are, and what the rules give them. */
  function now(rowsNow: readonly RuleMatchRow[], table = TABLE, undone: string[] = []): ProposalsNow {
    const given = rulesGive(table, rowsNow, [], STORE, 5);
    const subjects = subjectsOf(rowsNow);
    return {
      lineOf: (subject): LineNow | null => {
        const at = subjects.findIndex((s) => s && keyOf(s) === keyOf(subject));
        if (at === -1) return null;
        const { category, tag } = rowsNow[at]!;
        return {
          Category: {
            holds: category,
            rule: { out: given.category.out.get(at) ?? null, in: given.category.in.get(at) ?? null },
          },
          Tag: { holds: tag ?? "", rule: given.tag.get(at) ?? null },
        };
      },
      isUndone: (change) => undone.includes(change),
    };
  }
  const keyOf = (s: RowSubject): string => formatKey({ kind: 7, subject: s, fingerprint: null });
  const hows = (n: ProposalsNow, from = lines) => proposalsToClose(from, n).map((c) => c.how);
  const withRules = (...vendors: VendorRule[]): AliasTable => ({ ...TABLE, vendors });
  const NO_LONGER = [
    "The vendor rule no longer gives this bank line a Category",
    "The vendor rule no longer gives this bank line a Tag",
  ];

  it("closes none while the cells hold something else and the rule still gives its value", () => {
    expect(lines).toHaveLength(2);
    expect(hows(now(rows))).toEqual([]);
    // A third value differs from the rule too, and an emptied cell is one the rules fill next.
    expect(hows(now([row({ category: "Food", tag: "Gone" }), rows[1]!]))).toEqual([]);
    const emptied = [row({ category: "", tag: "" }), rows[1]!];
    expect(hows(now(emptied))).toEqual([]);
    expect(fillFromRules(TABLE, emptied, [], STORE, 5).categories).toHaveLength(1);
  });

  it("closes it when the cell holds the rule's value, however it got there", () => {
    expect(hows(now([row({ category: "Books ", tag: "Events, Term 1," }), rows[1]!]))).toEqual([
      "The Category matches the vendor rule",
      "The Tag matches the vendor rule",
    ]);
  });

  it("closes it when the rule no longer decides the line: turned off, or another rule does", () => {
    expect(hows(now(rows, withRules()))).toEqual(NO_LONGER);
    const longer = { ...RULE, match: "EXAMPLE BOOKS MUSTERSTADT" };
    expect(hows(now(rows, withRules(longer, { match: "EXAMPLE BOOKS", vendor: "Example Books" })))).toEqual(NO_LONGER);
    expect(hows(now(rows, withRules({ ...RULE, match: "example  books" })))).toEqual([]);
  });

  it("says the same of a rule that still covers the line, but has no Category or tag left to give", () => {
    expect(hows(now(rows, withRules({ match: "EXAMPLE BOOKS", vendor: "Example Books" })))).toEqual(NO_LONGER);
  });

  it("goes by what the rule gives now, not by what it gave, when it says that the cell matches", () => {
    const food = withRules({ ...RULE, category: "Food" });
    const holding = (category: string, table: AliasTable) => hows(now([row({ category }), rows[1]!], table))[0];
    expect(holding("Food", food)).toBe("The Category matches the vendor rule");
    expect(holding("Books", food)).toBe("The vendor rule gives another Category now");
    expect(holding("Books", withRules())).toBe("The vendor rule no longer gives this bank line a Category");
  });

  it("keeps a proposal whose rule only spaces its list another way: it would be raised under the same key", () => {
    const meals = (category: string) => ({ ...RULE, category, tags: undefined });
    const open = stored(raise([row()], meals("Meals, Drinks")).items.map((i) => newLine(i, ADDED)));
    expect(hows(now([row()], withRules(meals("Meals,Drinks"))), open)).toEqual([]);
    expect(raise([row()], meals("Meals,Drinks")).items.map((i) => formatKey(i.key))).toEqual(
      open.map((l) => l.known && formatKey(l.key)),
    );
  });

  describe("with a Credit category", () => {
    const refunds = withRules({ ...RULE, creditCategory: "Refunds", tags: undefined });
    const raisedFor = (own: BankRow | null) =>
      stored(raise([row({ booking: own })], refunds.vendors[0]).items.map((i) => newLine(i, ADDED)));
    const nowHolding = (category: string, own: BankRow | null) => now([row({ category, booking: own })], refunds);

    it("goes by the side it was made for when the line's booking isn't there any more", () => {
      const paidIn = raisedFor(booking(1000));
      expect(hows(nowHolding("Travel", null), paidIn)).toEqual([]);
      expect(hows(nowHolding("Refunds", null), paidIn)).toEqual(["The Category matches the vendor rule"]);
      expect(hows(nowHolding("Books", null), paidIn)).toEqual([]);
    });

    it("takes either value for a match on a line that never had one, as the rule offer does", () => {
      for (const category of ["Books", "Refunds"])
        expect(hows(nowHolding(category, null), raisedFor(null))).toEqual(["The Category matches the vendor rule"]);
    });

    it("goes by the booking once there is one, whatever side it was made for", () => {
      const unknown = raisedFor(null);
      expect(hows(nowHolding("Travel", booking(-1000)), unknown)).toEqual([]);
      expect(hows(nowHolding("Refunds", booking(-1000)), unknown)).toEqual([]);
      expect(hows(nowHolding("Travel", booking(1000)), unknown)).toEqual([
        "The vendor rule gives another Category now",
      ]);
    });
  });

  it("closes it when the rule gives something else now: its value would be out of date", () => {
    const changed = withRules({ ...RULE, category: "Food", tags: [{ tag: "Events" }] });
    expect(hows(now(rows, changed))).toEqual([
      "The vendor rule gives another Category now",
      "The vendor rule gives another Tag now",
    ]);
  });

  it("closes it when the rule was undone, first of all, and whether or not its month was read", () => {
    expect(hows(now([row({ category: "Books" }), rows[1]!], TABLE, [CHANGE]))).toEqual([
      "Undone with the rule",
      "Undone with the rule",
    ]);
    const unread: ProposalsNow = { lineOf: () => undefined, isUndone: (c) => c === CHANGE };
    expect(hows(unread)).toHaveLength(2);
  });

  it("closes it when its bank line is gone, and leaves it when the line's month wasn't read", () => {
    const gone = "The bank line is gone, or its date or amount changed";
    expect(hows(now([rows[1]!]))).toEqual([gone, gone]);
    expect(hows({ lineOf: () => undefined, isUndone: () => false })).toEqual([]);
  });

  it("closes every open line of a proposal, and no closed or dismissed one", () => {
    const [item] = raise([row({ tag: null })]).items;
    const open = newLine(item!, ADDED);
    const over = { ...open, resolved: ADDED };
    const dismissed = { ...over, dismissedBecause: "It was a trip" };
    const undone = now(rows, TABLE, [CHANGE]);
    const closes = (...of: LineToWrite[]) => proposalsToClose(stored(of), undone).map((c) => c.line.row);
    expect(closes(open, open)).toEqual([2, 3]);
    expect(closes(over)).toEqual([]);
    expect(closes(dismissed)).toEqual([]);
    expect(closes(over, open)).toEqual([3]);
    // The newest line decides: an older one left open is over with it.
    expect(closes(open, dismissed)).toEqual([]);
  });

  it("leaves other kinds alone, and a proposal whose Holds it can't read", () => {
    const [item] = raise([row({ tag: null })]).items;
    const other = { ...newLine(item!, ADDED), key: { ...item!.key, kind: 8 }, holds: null };
    expect(proposalsToClose(stored([other]), now(rows, TABLE, [CHANGE]))).toEqual([]);
    for (const text of ['{"v":2}', "by hand", ""]) {
      const texts = { ...lineTexts(newLine(item!, ADDED), KINDS), Holds: text };
      const read = readLines(
        [ITEM_COLUMNS, rowOf(texts, ITEM_COLUMNS)].map((r) => r.map((t) => cell(t))),
        KINDS,
      );
      expect(proposalsToClose(read, now(rows, TABLE, [CHANGE]))).toEqual([]);
    }
  });

  it("closes with a sentence that is true, whatever the rules, the cells and the booking become", () => {
    const CARDS = "EXAMPLE BOOKS CARD";
    const fields = (g: Gen) => ({
      category: g.pick(["Books", "Books", "Food", undefined]),
      creditCategory: g.pick(["Refunds", "Books", "Food", undefined]),
      tags: g.pick([RULE.tags, RULE.tags, [{ tag: "Events" }], undefined]),
    });
    const draw = (g: Gen) => {
      const first = g.pick([1000, -1000, null]);
      return {
        creditCategory: g.pick(["Refunds", undefined]),
        first,
        later: g.pick(first === null ? [1000, -1000, null] : [first, null]),
        holds: {
          category: g.pick(["Books ", "Food", "Refunds", "Travel", ""]),
          tag: g.pick(["Trip", "Events", "Events,Term 1", ""]),
        },
        rule: g.bool(0.85) ? { match: "EXAMPLE BOOKS", vendor: "Example Books", ...fields(g) } : null,
        // It decides a line by the bank's text only: its Vendor is another.
        longer: g.bool(0.25) ? { match: CARDS, vendor: "Example Cards", ...fields(g) } : null,
      };
    };
    const bookingOf = (cents: number | null) => (cents === null ? null : booking(cents, `${CARDS} 12`));
    const set = (text: string) => [...new Set(text.split(",").map((t) => t.trim()))].filter(Boolean).sort().join("|");
    const said = new Map<string, number>();

    forAll({ seed: 4744, runs: 3000 }, draw, ({ creditCategory, first, later, holds, rule, longer }) => {
      const was = { ...RULE, creditCategory };
      const open = stored(raise([row({ booking: bookingOf(first) })], was).items.map((i) => newLine(i, ADDED)));
      const table = withRules(...[longer, rule].filter((r) => r !== null));
      const closed = proposalsToClose(open, now([row({ ...holds, booking: bookingOf(later) })], table));
      for (const line of open) {
        const { column, gives } = (line as { holds: { data: RuleProposal } }).holds.data;
        const how = closed.find((c) => c.line.row === line.row)?.how ?? "open";

        // What is so now, worked out apart from the code. The longer bank text wins, where there is a bank text.
        const decides = later !== null && longer !== null ? longer : rule;
        const paid = later ?? first;
        const byPaid = (r: typeof decides) => (paid !== null && paid > 0 ? r?.creditCategory : r?.category);
        const tags = (r: typeof decides) => r?.tags?.map((t) => t.tag).join(", ");
        const valueNow = column === "Tag" ? tags(decides) : byPaid(decides);
        // With no booking, then or now, nobody knows which way the money went. One known to be paid out and checked
        // without its booking is stored like that one, so either value is a match for it too.
        const either = column === "Category" && later === null && (first === null || first < 0);
        const matches = [valueNow, either ? decides?.creditCategory : undefined].some(
          (v) => v !== undefined && (column === "Tag" ? set(v) === set(holds.tag) : v === holds.category.trim()),
        );
        const givesNone = decides !== rule || valueNow === undefined;
        const givesAnother = !givesNone && set(valueNow!) !== set(gives);
        const so: Record<string, boolean> = {
          [`The ${column} matches the vendor rule`]: matches,
          [`The vendor rule no longer gives this bank line a ${column}`]: givesNone,
          [`The vendor rule gives another ${column} now`]: givesAnother,
          open: !matches && !givesNone && !givesAnother,
        };
        expect({ how, so: so[how] }).toEqual({ how, so: true });
        said.set(how, (said.get(how) ?? 0) + 1);
      }
    });
    expect(said.size).toBe(7);
    expect(Math.min(...said.values())).toBeGreaterThan(100);
  });

  it("never closes what the same rows would raise, and closes what they wouldn't, whatever the cells hold", () => {
    const values = ["", "Books", "Books ", "Travel", "Books, Travel", "books"];
    const tags = ["", "Trip", "Events, Term 1", "Term 1,Events,", "Events"];
    const rules = [RULE, { ...RULE, category: "Travel" }, { ...RULE, tags: [{ tag: "Trip" }] }];
    let closed = 0;
    forAll(
      { seed: 4743, runs: 1500 },
      (g) => ({ before: [g.pick(values), g.pick(tags)], after: [g.pick(values), g.pick(tags)], rule: g.pick(rules) }),
      ({ before, after, rule }) => {
        const was = [row({ category: before[0]!, tag: before[1]! })];
        const is = [row({ category: after[0]!, tag: after[1]! })];
        const open = stored(raise(was).items.map((i) => newLine(i, ADDED)));
        const kept = (n: ProposalsNow) => open.length - proposalsToClose(open, n).length;
        expect(kept(now(was))).toBe(open.length);
        for (const { line } of proposalsToClose(open, now(is, withRules(rule)))) {
          const { column, gives } = (line.holds as { data: RuleProposal }).data;
          const again = raise(is, rule, withRules(rule)).items.map((i) => i.holds as RuleProposal);
          expect(again.filter((p) => p.column === column && p.gives === gives)).toEqual([]);
          closed++;
        }
      },
    );
    expect(closed).toBeGreaterThan(300);
  });
});
