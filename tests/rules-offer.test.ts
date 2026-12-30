// planOffer: when to offer a vendor rule after the admin sets a Category or Tag on a bank line, and with which fields.
// The rule book is read from made-up tabs, as the app reads it. Synthetic vendors and DE00 IBANs only.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { cell } from "../src/sandbox/fakes/sheets";
import { scrubBankIds } from "../src/shared/bank-ids";
import { parseDate } from "../src/shared/dates";
import { parseMoneyFormat } from "../src/shared/program-format";
import { type LineBooking, matchingLines, type RuleMatchRow, tagsGiven } from "../src/shared/rules/match";
import { type OfferPlan, planOffer, type SetLine } from "../src/shared/rules/offer";
import { readRules, type RuleBook } from "../src/shared/rules/read";
import { CREDITS_HEADERS, TAGS_HEADERS, VENDORS_HEADERS } from "../src/shared/rules/tabs";
import type { CategoryEntry } from "../src/shared/settings";
import type { CellInfo } from "../src/shared/sheet-cells";
import type { BankRow } from "../src/tools/import-bank-statement/bank-format";

const DAY = parseDate("08.10.2026");
const TURNED_OFF = "A turned-off vendor rule covers this bank text. Turn it on in Rules.";
const REFERENCE = "The bank text holds a reference number, so the rule matches the text before it.";

const category = (name: string, usedFor: CategoryEntry["usedFor"] = "both", off = false): CategoryEntry => ({
  name,
  row: 2,
  usedFor,
  noReceiptBecause: null,
  turnedOffOn: off ? parseDate("01.11.2026") : null,
});
const CATEGORIES = [
  category("Books", "debit"),
  category("Office Supplies", "debit"),
  category("Refunds", "credit"),
  category("Other income", "credit"),
  category("Travel"),
  category("Old", "debit", true),
];

type Cells = Record<string, string>;
const tab = (headers: readonly string[], rows: Cells[]): CellInfo[][] => [
  headers.map((h) => cell(h)),
  ...rows.map((r) => headers.map((h) => cell(r[h] ?? ""))),
];
const rule = (match: string, vendor: string, more: Cells = {}): Cells => ({
  "Bank text starts with": match,
  Vendor: vendor,
  ...more,
});
/** The rule book of these tabs, read as the app reads it. */
function bookOf(vendors: Cells[] = [], tags: Cells[] = [], credits: Cells[] = []): RuleBook {
  const book = readRules(
    { vendors: tab(VENDORS_HEADERS, vendors), credits: tab(CREDITS_HEADERS, credits), tags: tab(TAGS_HEADERS, tags) },
    CATEGORIES,
    { otherCreditsCategory: "Other income" },
  );
  expect(book.problems).toEqual([]);
  return book;
}

const booking = (o: Partial<LineBooking> = {}): LineBooking => ({
  counterparty: "EXAMPLE BOOKS CARD",
  amountCents: -1000,
  bookingDate: DAY,
  kind: "card",
  purpose: null,
  identityText: "",
  ...o,
});
/** The whole bank row a booking came from. */
const bankRow = (b: LineBooking): BankRow => ({
  ...b,
  line: 2,
  fileIndex: 0,
  bankCategory: null,
  sepaReference: null,
  amazonOrderIds: [],
  foreign: null,
  foreignNotRead: false,
  exchange: null,
  cashFeeCents: null,
  purchasedAt: null,
});
const line = (o: Partial<SetLine> = {}): SetLine => ({
  tab: "(10) October 2026",
  date: DAY,
  amountCents: 1000,
  vendor: "Example Books",
  booking: booking(),
  ...o,
});
const setCategory = (name: string, book: RuleBook, o: Partial<SetLine> = {}, categories = CATEGORIES) =>
  planOffer(line(o), { category: name }, book, categories);
const setTags = (tags: string[], book: RuleBook, o: Partial<SetLine> = {}) =>
  planOffer(line(o), { tags }, book, CATEGORIES);

const none = (why: string, sentence: string | null = null) => ({ offered: false, why, sentence });

describe("planOffer: no offer", () => {
  const books = bookOf([rule("EXAMPLE BOOKS", "Example Books", { Category: "Books", "Credit category": "Refunds" })]);

  it("offers nothing for a value the admin cleared or didn't set", () => {
    const cleared = planOffer(line(), { category: " ", tags: [] }, bookOf([], [{ Tag: "Events" }]), CATEGORIES);
    expect(cleared).toEqual({ category: none("cleared"), tag: none("cleared"), offers: [] });
    expect(planOffer(line(), {}, books, CATEGORIES)).toEqual({
      category: none("not set"),
      tag: none("not set"),
      offers: [],
    });
  });

  it("offers nothing for a value the rules give: by a vendor rule, a credit rule or Other credits category", () => {
    const given = none("the rules give it");
    expect(setCategory("Books", books).category).toEqual(given);
    expect(setCategory("Books", books, { booking: null }).category).toEqual(given);
    const paidIn = (more: Partial<LineBooking> = {}) => ({ booking: booking({ amountCents: 1000, ...more }) });
    expect(setCategory("Refunds", books, paidIn()).category).toEqual(given);
    const credits = bookOf([], [], [{ "Text contains": "bonus", Category: "Refunds" }]);
    expect(setCategory("Refunds", credits, paidIn({ purpose: "a bonus" })).category).toEqual(given);
    expect(setCategory("Other income", credits, paidIn()).category).toEqual(given);
  });

  it("offers nothing for tags the rules give, whatever their order", () => {
    const tagged = bookOf(
      [rule("EXAMPLE BOOKS", "Example Books")],
      [
        { Tag: "Term 1", "Vendor rule": "EXAMPLE BOOKS", Months: "Oct" },
        { Tag: "Events", "Vendor rule": "EXAMPLE BOOKS" },
      ],
    );
    expect(setTags(["Events", "Term 1"], tagged)).toMatchObject({ tag: none("the rules give it"), offers: [] });
  });

  it("offers nothing when the deciding rule has Don't offer again", () => {
    const flagged = bookOf([rule("EXAMPLE BOOKS", "Example Books", { Category: "Books", "Don't offer again": "Yes" })]);
    expect(setCategory("Travel", flagged)).toMatchObject({ category: none("don't offer again"), offers: [] });
    expect(setCategory("Travel", flagged, { booking: null }).offers).toEqual([]);
  });

  it("offers nothing under a row that only says Don't offer again, unless a longer rule decides", () => {
    const flag = rule("EXAMPLE BOOKS", "", { "Don't offer again": "Yes" });
    expect(setCategory("Travel", bookOf([flag]))).toMatchObject({ category: none("don't offer again"), offers: [] });
    expect(setCategory("Travel", bookOf([flag]), { booking: null }).offers).toEqual([]);
    const shorter = bookOf([flag, rule("EXAMPLE", "Example", { Category: "Books" })]);
    expect(setCategory("Travel", shorter).offers).toEqual([]);
    const longer = bookOf([flag, rule("EXAMPLE BOOKS CARD", "Example Books", { Category: "Books" })]);
    expect(setCategory("Travel", longer).offers).toMatchObject([{ kind: "change" }]);
  });

  it("still offers under a row that only says Never send to Claude", () => {
    const book = bookOf([rule("EXAMPLE BOOKS", "", { "Never send to Claude": "Yes" })]);
    expect(setCategory("Travel", book).offers).toMatchObject([{ kind: "add" }]);
  });

  it("offers nothing when a turned-off rule covers the bank text, and says so", () => {
    const off = bookOf([rule("EXAMPLE BOOKS", "Example Books", { Category: "Books", "Turned off on": "01.10.2026" })]);
    expect(setCategory("Travel", off)).toMatchObject({ category: none("turned off", TURNED_OFF), offers: [] });
    expect(setCategory("Travel", off, { vendor: "Example Books Musterstadt", booking: null }).category).toEqual(
      none("turned off", TURNED_OFF),
    );
  });

  it("does so only when the turned-off rule would decide the line if it were on", () => {
    const off = { "Turned off on": "01.10.2026" };
    const books = rule("EXAMPLE BOOKS", "Example Books", { Category: "Books" });
    const change = [{ kind: "change", rule: { match: "EXAMPLE BOOKS" } }];
    // A longer rule that is on still decides, so turning the other one on wouldn't help.
    expect(setCategory("Travel", bookOf([books, rule("EXAMPLE", "Example", off)])).offers).toMatchObject(change);
    const longerOff = bookOf([books, rule("EXAMPLE BOOKS CARD", "Example Books", off)]);
    expect(setCategory("Travel", longerOff)).toMatchObject({ category: none("turned off", TURNED_OFF), offers: [] });
    // A turned-off row that only carries a flag is no rule, on or off.
    const flagOff = bookOf([books, rule("EXAMPLE BOOKS CARD", "", { ...off, "Don't offer again": "Yes" })]);
    expect(setCategory("Travel", flagOff).offers).toMatchObject(change);
  });

  it("judges a turned-off rule for the tags the same way", () => {
    const off = { "Turned off on": "01.10.2026" };
    const books = rule("EXAMPLE BOOKS", "Example Books");
    const events = [{ Tag: "Events" }];
    expect(setTags(["Events"], bookOf([books, rule("EXAMPLE", "Example", off)], events)).offers).toMatchObject([
      { kind: "change", rule: { match: "EXAMPLE BOOKS" } },
    ]);
    expect(setTags(["Events"], bookOf([books, rule("EXAMPLE BOOKS CARD", "Example Books", off)], events)).tag).toEqual(
      none("turned off", TURNED_OFF),
    );
  });

  it("with no booking, judges a turned-off rule by the line's Vendor, as the rules that are on", () => {
    const off = { "Turned off on": "01.10.2026" };
    const byVendor = { booking: null };
    const named = bookOf([rule("EXBOOKS GMBH", "Example Books", off)]);
    expect(setCategory("Travel", named, byVendor).category).toEqual(none("turned off", TURNED_OFF));
    expect(setCategory("Travel", named).offers).toMatchObject([{ kind: "add" }]);
    // The rule that names the Vendor and gives a Category goes before one whose bank text starts it.
    const books = rule("EXBOOKS GMBH", "Example Books", { Category: "Books" });
    const starts = rule("EXAMPLE BOOKS", "Example", { Category: "Books", ...off });
    expect(setCategory("Travel", bookOf([books, starts]), byVendor).offers).toMatchObject([{ kind: "change" }]);
    // Of two that name the Vendor, the one with tags decides the tags, though the other's bank text is longer.
    const tagged = bookOf(
      [rule("EXBOOKS GMBH", "Example Books"), rule("EXBOOKS", "Example Books", off)],
      [{ Tag: "Events" }, { Tag: "Term 1", "Vendor rule": "EXBOOKS" }],
    );
    expect(setTags(["Events"], tagged, byVendor).tag).toEqual(none("turned off", TURNED_OFF));
  });

  it("offers nothing for an every-month tag the rule already gives, on a line with no readable date", () => {
    const undated = { date: null, booking: null };
    const book = bookOf(
      [rule("EXAMPLE BOOKS", "Example Books")],
      [
        { Tag: "Events", "Vendor rule": "EXAMPLE BOOKS" },
        { Tag: "Term 1", "Vendor rule": "EXAMPLE BOOKS", Months: "Oct" },
      ],
    );
    expect(setTags(["Events"], book, undated)).toMatchObject({ tag: none("the rules give it"), offers: [] });
    expect(setTags(["Term 1"], book, undated).offers).toMatchObject([
      { kind: "change", sentences: ["The vendor rule for EXAMPLE BOOKS gives Events."] },
    ]);
  });

  it("makes no Tag offer while the rule book has no tags", () => {
    expect(setTags(["Events"], books)).toMatchObject({ tag: none("no tags"), offers: [] });
  });

  it("offers no rule the rules reader would refuse: a Category for the other side, turned off or unknown", () => {
    for (const name of ["Refunds", "Old", "Unknown"])
      expect(setCategory(name, bookOf())).toMatchObject({ category: none("not a Category for rules"), offers: [] });
    expect(setCategory("Unknown", bookOf(), {}, []).offers).toMatchObject([{ kind: "add" }]);
  });

  it("offers no rule with a bank reference in the Category or a tag, in the reader's own words", () => {
    const why = none("it holds a bank reference", "It holds a bank reference. Use the name part only.");
    expect(setCategory("Books 12345678", bookOf(), {}, []).category).toEqual(why);
    expect(setTags(["Events 12345678"], bookOf([], [{ Tag: "Events" }])).tag).toEqual(why);
  });
});

describe("planOffer: an offer to add a rule", () => {
  it("fills it from the booking's bank text, the Vendor cell and the Category", () => {
    const plan = setCategory("Books", bookOf(), { vendor: "Example Books Shop" });
    expect(plan).toEqual({
      category: { offered: true },
      tag: none("not set"),
      offers: [
        {
          kind: "add",
          rule: { match: "EXAMPLE BOOKS CARD", vendor: "Example Books Shop", category: "Books" },
          sets: ["category"],
          mustChooseSide: false,
          toType: [],
          sentences: [],
        },
      ],
    });
  });

  it("fills the match from the Vendor cell when the line has no booking", () => {
    expect(setCategory("Books", bookOf(), { booking: null }).offers[0]!.rule).toEqual({
      match: "Example Books",
      vendor: "Example Books",
      category: "Books",
    });
  });

  it("takes the side from the booking's sign", () => {
    const paidIn = { booking: booking({ amountCents: 1000 }) };
    expect(setCategory("Travel", bookOf(), paidIn).offers[0]).toMatchObject({
      rule: { creditCategory: "Travel" },
      sets: ["creditCategory"],
      mustChooseSide: false,
    });
    expect(setCategory("Travel", bookOf(), paidIn).offers[0]!.rule).not.toHaveProperty("category");
    expect(setCategory("Travel", bookOf()).offers[0]).toMatchObject({ sets: ["category"], mustChooseSide: false });
  });

  it("takes the side from Used for with no booking, and asks when it allows both, payments out first", () => {
    const sides = (name: string) => {
      const [offer] = setCategory(name, bookOf(), { booking: null }).offers;
      return [offer!.sets, offer!.mustChooseSide];
    };
    expect(sides("Books")).toEqual([["category"], false]);
    expect(sides("Refunds")).toEqual([["creditCategory"], false]);
    expect(sides("Travel")).toEqual([["category"], true]);
  });

  it("takes the side of a line with no booking from what else says it, and asks only when nothing does", () => {
    const plan = (name: string, moneyIn: boolean | null, book = bookOf()) =>
      setCategory(name, book, { booking: null, moneyIn });
    expect(plan("Travel", true).offers).toMatchObject([{ sets: ["creditCategory"], mustChooseSide: false }]);
    expect(plan("Travel", false).offers).toMatchObject([{ sets: ["category"], mustChooseSide: false }]);
    expect(plan("Travel", null).offers).toMatchObject([{ sets: ["category"], mustChooseSide: true }]);
    // As with a booking: a rule can't give a payment in a Category for payments out.
    expect(plan("Books", true)).toMatchObject({ category: none("not a Category for rules"), offers: [] });
    const both = bookOf([rule("EXAMPLE BOOKS", "Example Books", { "Credit category": "Travel" })]);
    expect(plan("Travel", true, both).category).toEqual(none("the rules give it"));
    expect(plan("Travel", false, both).offers).toMatchObject([{ kind: "change", sets: ["category"] }]);
    // A booking says it first.
    expect(setCategory("Travel", bookOf(), { moneyIn: true }).offers).toMatchObject([{ sets: ["category"] }]);
  });

  it("adds one tag row for each tag set, for every month, in one offer with the Category", () => {
    const book = bookOf([], [{ Tag: "Events" }, { Tag: "Term 1" }]);
    const plan = planOffer(line(), { category: "Books", tags: ["Term 1", " Events ", "Term 1"] }, book, CATEGORIES);
    expect(plan.category).toEqual({ offered: true });
    expect(plan.tag).toEqual({ offered: true });
    expect(plan.offers).toHaveLength(1);
    expect(plan.offers[0]).toMatchObject({
      rule: { category: "Books", tags: [{ tag: "Term 1" }, { tag: "Events" }] },
      sets: ["category", "tags"],
    });
    expect(plan.offers[0]!.rule.tags).toEqual([{ tag: "Term 1" }, { tag: "Events" }]);
  });
});

describe("planOffer: a bank text or a Vendor with a bank reference", () => {
  it.each([
    ["a DE00 IBAN", "EXAMPLE BOOKS DE00123456781234567890 CARD", "EXAMPLE BOOKS"],
    ["a DE00 IBAN in groups", "EXAMPLE BOOKS DE00 1234 5678 1234 5678 90", "EXAMPLE BOOKS"],
    ["an eight-digit reference", "EXAMPLE BOOKS 12345678 MUSTERSTADT", "EXAMPLE BOOKS"],
    [
      "the value after a mandate label",
      "EXAMPLE BOOKS Mandatsreferenz: DE00ZZZ00000012345",
      "EXAMPLE BOOKS Mandatsreferenz:",
    ],
    ["two references", "EXAMPLE BOOKS 12345678 DE00123456781234567890", "EXAMPLE BOOKS"],
  ])("cuts the match before %s, and says why", (_what, counterparty, match) => {
    const [offer] = setCategory("Books", bookOf(), { booking: booking({ counterparty }) }).offers;
    expect(offer).toMatchObject({ rule: { match, vendor: "Example Books" }, toType: [], sentences: [REFERENCE] });
  });

  it("leaves the match empty when the bank text is all reference, and says the admin must type one", () => {
    for (const counterparty of ["DE00123456781234567890", "12345678"]) {
      const [offer] = setCategory("Books", bookOf(), { booking: booking({ counterparty }) }).offers;
      expect(offer).toMatchObject({
        rule: { match: "", vendor: "Example Books" },
        toType: ["match"],
        sentences: [REFERENCE, "To add the rule, type the start of the bank text."],
      });
    }
  });

  it("cuts the Vendor the same way, and asks for one when nothing is left or the cell is blank", () => {
    const vendorSentence = "The Vendor holds a reference number, so the rule uses the text before it.";
    const offer = (vendor: string) => setCategory("Books", bookOf(), { vendor }).offers[0];
    expect(offer("Example Books 12345678")).toMatchObject({
      rule: { match: "EXAMPLE BOOKS CARD", vendor: "Example Books" },
      toType: [],
      sentences: [vendorSentence],
    });
    expect(offer("12345678")).toMatchObject({
      rule: { vendor: "" },
      toType: ["vendor"],
      sentences: [vendorSentence, "To add the rule, type its Vendor."],
    });
    expect(offer(" ")).toMatchObject({ toType: ["vendor"], sentences: ["To add the rule, type its Vendor."] });
  });
});

describe("planOffer: an offer to change the rule that decides", () => {
  const OFFICE = rule("EXAMPLE BOOKS", "Example Books", { Category: "Office Supplies" });

  it("keeps the rule's bank text and Vendor, sets the value, and says what the rule gives now", () => {
    const plan = setCategory("Books", bookOf([OFFICE]), { vendor: "Hand typed" });
    expect(plan.category).toEqual({ offered: true });
    expect(plan.offers).toEqual([
      {
        kind: "change",
        rule: { match: "EXAMPLE BOOKS", vendor: "Example Books", category: "Books" },
        sets: ["category"],
        mustChooseSide: false,
        toType: [],
        sentences: ["The vendor rule for EXAMPLE BOOKS gives Office Supplies."],
      },
    ]);
  });

  it("offers it for a rule that gives nothing, by the bank text or by the Vendor the rule gave the line", () => {
    const book = bookOf([rule("EXBOOKS GMBH", "Example Books")]);
    const change = {
      kind: "change",
      rule: { match: "EXBOOKS GMBH", category: "Books" },
      sentences: ["The vendor rule for EXBOOKS GMBH gives no Category."],
    };
    expect(setCategory("Books", book, { booking: null }).offers).toMatchObject([change]);
    expect(
      setCategory("Books", book, { booking: booking({ counterparty: "EXBOOKS GMBH MUSTERSTADT" }) }).offers,
    ).toMatchObject([change]);
  });

  it("changes the Credit category of a payment in, whatever a credit rule gives it, and keeps the Category", () => {
    const plan = setCategory("Refunds", bookOf([OFFICE]), { booking: booking({ amountCents: 1000 }) });
    expect(plan.offers).toMatchObject([
      {
        kind: "change",
        rule: { category: "Office Supplies", creditCategory: "Refunds" },
        sets: ["creditCategory"],
        sentences: ["The vendor rule for EXAMPLE BOOKS gives no Credit Category."],
      },
    ]);
  });

  it("with no booking and a Category for both sides, offers nothing when the rule gives it on either side", () => {
    const book = bookOf([{ ...OFFICE, "Credit category": "Travel" }]);
    expect(setCategory("Travel", book, { booking: null }).category).toEqual(none("the rules give it"));
    expect(setCategory("Travel", bookOf([OFFICE]), { booking: null }).offers).toMatchObject([
      { kind: "change", mustChooseSide: true, sets: ["category"] },
    ]);
  });

  it("sets the tags for the line's month, and keeps the months of the ones that stay and the other months' tags", () => {
    const book = bookOf(
      [OFFICE],
      [
        { Tag: "Term 1", "Vendor rule": "EXAMPLE BOOKS", Months: "Sep, Oct" },
        { Tag: "Trip", "Vendor rule": "EXAMPLE BOOKS", Months: "Oct" },
        { Tag: "Term 2", "Vendor rule": "EXAMPLE BOOKS", Months: "Jan, Feb" },
        { Tag: "Events" },
      ],
    );
    expect(setTags(["Term 1", "Events"], book).offers).toMatchObject([
      {
        kind: "change",
        rule: {
          category: "Office Supplies",
          tags: [{ tag: "Term 1", months: [9, 10] }, { tag: "Events" }, { tag: "Term 2", months: [1, 2] }],
        },
        sets: ["tags"],
        sentences: ["The vendor rule for EXAMPLE BOOKS gives Term 1, Trip."],
      },
    ]);
    expect(book.table.vendors[0]!.tags).toHaveLength(3);
  });

  it("takes a tag off for the line's month only, and off every month when the rule names none", () => {
    const book = bookOf(
      [OFFICE],
      [
        { Tag: "Term 1", "Vendor rule": "EXAMPLE BOOKS", Months: "Oct" },
        { Tag: "Trip", "Vendor rule": "EXAMPLE BOOKS", Months: "Oct, May" },
        { Tag: "Events", "Vendor rule": "EXAMPLE BOOKS" },
      ],
    );
    const [offer] = setTags(["Term 1"], book).offers;
    expect(offer!.rule.tags).toEqual([
      { tag: "Term 1", months: [10] },
      { tag: "Trip", months: [5] },
    ]);
    const taken = { ...book.table, vendors: [offer!.rule] };
    const tagsOn = (date: string) => tagsGiven(taken, line({ date: parseDate(date), booking: null })).tags;
    expect(tagsOn("08.10.2026")).toEqual(["Term 1"]);
    expect(tagsOn("08.05.2026")).toEqual(["Trip"]);
  });

  it("makes one offer for a Category and tags of one rule, with a sentence for each", () => {
    const book = bookOf([OFFICE], [{ Tag: "Events" }]);
    const plan = planOffer(line(), { category: "Books", tags: ["Events"] }, book, CATEGORIES);
    expect(plan.offers).toMatchObject([
      {
        sets: ["category", "tags"],
        sentences: [
          "The vendor rule for EXAMPLE BOOKS gives Office Supplies.",
          "The vendor rule for EXAMPLE BOOKS gives no Tag.",
        ],
      },
    ]);
  });

  it("judges Category and Tag each by itself: one can be offered when the other isn't", () => {
    const book = bookOf([OFFICE], [{ Tag: "Events" }]);
    const plan = planOffer(line(), { category: "Office Supplies", tags: ["Events"] }, book, CATEGORIES);
    expect(plan.category).toEqual(none("the rules give it"));
    expect(plan.offers).toMatchObject([{ kind: "change", sets: ["tags"] }]);
  });
});

describe("planOffer: a currency exchange", () => {
  const PROGRAM = { moneyFormat: parseMoneyFormat("€1,234.56")!, dateFormat: "DD.MM.YYYY" } as const;

  it.each([
    ["out", -1000, "category", "Category"],
    ["in", 1000, "creditCategory", "Credit category"],
  ])(
    "money %s: offers a rule whose preview holds the line, and none once the rule is there",
    (_way, cents, field, column) => {
      const exchange = { booking: booking({ kind: "currency-exchange", amountCents: cents }) };
      const [offer] = setCategory("Travel", bookOf(), exchange).offers;
      expect(offer).toMatchObject({ kind: "add", sets: [field], rule: { [field]: "Travel" } });

      const own = bankRow(exchange.booking);
      const set = { ...line({ booking: own }), booking: own, rowIndex: 1, category: "Travel", tag: null };
      const { category } = matchingLines(offer!.rule, bookOf().table, [set], [own], "Example Online Store", 5, PROGRAM);
      expect(category.alreadyMatch).toMatchObject([{ at: 0, gives: "Travel" }]);

      const added = bookOf([rule("EXAMPLE BOOKS", "Example Books", { [column]: "Travel" })]);
      expect(setCategory("Travel", added, exchange).category).toEqual(none("the rules give it"));
    },
  );

  it("offers a rule for Other credits category too: it never gives an exchange its Category", () => {
    const paidIn = { booking: booking({ kind: "currency-exchange", amountCents: 1000 }) };
    expect(setCategory("Other income", bookOf(), paidIn).offers).toMatchObject([{ kind: "add" }]);
  });
});

describe("an offer's rule, taken", () => {
  const PROGRAM = { moneyFormat: parseMoneyFormat("€1,234.56")!, dateFormat: "DD.MM.YYYY" } as const;
  const books: [string, RuleBook][] = [
    ["no rule", bookOf([], [{ Tag: "Events" }])],
    [
      "a rule that gives something else",
      bookOf([rule("EXAMPLE BOOKS", "Example Books", { Category: "Office Supplies" })], [{ Tag: "Events" }]),
    ],
    [
      "two rules with the line's Vendor",
      bookOf(
        [
          rule("EXBOOKS MUSTERSTADT", "Example Books", { Category: "Office Supplies" }),
          rule("EXBOOKS", "Example Books", { "Credit category": "Other income" }),
        ],
        [{ Tag: "Events" }],
      ),
    ],
  ];
  const lines: [string, number | null, Partial<SetLine>][] = [
    ["with a payment out", -1000, {}],
    ["with a payment in", 1000, {}],
    ["with no booking", null, {}],
    ["with a Vendor typed by hand", -1000, { vendor: "Hand typed" }],
    ["with no readable date and a booking", -1000, { date: null }],
    ["with no readable date and no booking", null, { date: null }],
  ];

  it.each(books.flatMap(([b, book]) => lines.map(([l, cents, more]) => [b, l, book, cents, more] as const)))(
    "puts the line the admin just set in already match: %s, %s",
    (_book, _line, book, cents, more) => {
      const paired = cents === null ? null : bankRow(booking({ amountCents: cents }));
      const set = line({ ...more, booking: paired });
      for (const name of cents === null ? ["Books", "Refunds", "Travel"] : ["Travel"]) {
        const plan = planOffer(set, { category: name, tags: ["Events"] }, book, CATEGORIES);
        const held: RuleMatchRow = { ...set, booking: paired, rowIndex: 4, category: name, tag: "Events" };
        const bank = paired === null ? [] : [paired];
        // The groups of each field an offer sets, over that one line.
        const previewed = plan.offers.flatMap((o) => {
          const groups = matchingLines(o.rule, book.table, [held], bank, "Example Online Store", 5, PROGRAM);
          return o.sets.map((field) => {
            const { filledNow, proposed, alreadyMatch } = field === "tags" ? groups.tag : groups.category;
            return [field === "tags" ? "tag" : "category", filledNow.length, proposed.length, alreadyMatch.length];
          });
        });
        expect(previewed.sort()).toEqual([
          ["category", 0, 0, 1],
          ["tag", 0, 0, 1],
        ]);
      }
    },
  );
});

describe("what planOffer returns, and what it is built on", () => {
  it("passes every text through the scrub", () => {
    const texts = (value: unknown): string[] =>
      typeof value === "string"
        ? [value]
        : value !== null && typeof value === "object"
          ? Object.values(value).flatMap(texts)
          : [];
    const iban = "DE00123456781234567890";
    const plans: OfferPlan[] = [
      setCategory("Books", bookOf(), { vendor: `Example ${iban}`, booking: null }),
      setCategory("Books", bookOf(), { vendor: iban, booking: booking({ counterparty: `X ${iban}` }) }),
      setCategory(`Books ${iban}`, bookOf(), {}, []),
      setCategory("Travel", bookOf([rule("EXAMPLE BOOKS", "Example Books", { "Turned off on": "01.10.2026" })])),
      setCategory("Travel", bookOf([rule("EXAMPLE BOOKS", "Example Books", { Category: "Books" })])),
    ];
    const all = plans.flatMap(texts);
    expect(all.length).toBeGreaterThan(15);
    for (const text of all) expect(scrubBankIds(text)).toBe(text);
  });

  it("imports nothing from a tool, the app or Google", () => {
    const source = readFileSync(join(import.meta.dirname, "../src/shared/rules/offer.ts"), "utf8");
    const from = [...source.matchAll(/from "([^"]+)"/g)].map((m) => m[1]!);
    expect(from.length).toBeGreaterThan(0);
    expect(from.filter((f) => /tools|app\/|google/.test(f))).toEqual([]);
  });
});
