// What an alias file gives the import and fill-categories, for one made-up file that uses every kind of entry. The
// command-line tools stay on the alias file while the app's rules come from the tool spreadsheet, so a change made for
// the rule tabs must leave every value here as it is. Synthetic vendors only.

import { describe, expect, it } from "vitest";
import { parseDate } from "../src/shared/dates";
import { type CategoryRow, planCategories, planTags, sheetHistory } from "../src/tools/fill-categories/plan";
import { allCategories, parseAliasTable } from "../src/tools/import-bank-statement/aliases";
import type { BankRow } from "../src/tools/import-bank-statement/bank-format";
import { toSheetEntry } from "../src/tools/import-bank-statement/entries";

const TABLE = parseAliasTable({
  tags: ["Term 1", "Events", "Never used"],
  vendors: [
    { match: "EXAMPLE NAMEONLY", vendor: "Name Only" },
    { match: "EXAMPLE DEBIT", vendor: "Debit Only", category: "Books" },
    { match: "EXAMPLE CREDIT", vendor: "Credit Only", creditCategory: "Vendor refund" },
    { match: "EXAMPLE BOTH", vendor: "Both", category: "Travel", creditCategory: "Travel refund" },
    // A long match before the short one that starts it, and one after it, which never wins.
    { match: "EXAMPLE CHAIN ONLINE", vendor: "Chain Online", category: "Software" },
    { match: "EXAMPLE CHAIN", vendor: "Chain", category: "Groceries", creditCategory: "Chain refund" },
    { match: "EXAMPLE CHAIN CAFE", vendor: "Chain Cafe", category: "Meals" },
    { match: "  example   Spaced ", vendor: "Spaced Out", category: "Books" },
    { match: "EXAMPLE TAGGED", vendor: "Tagged", tags: [{ tag: "Term 1", months: [9] }, { tag: "Events" }] },
    { match: "EXAMPLE NOTAGS", vendor: "No Tags", tags: [] },
  ],
  credits: [
    { counterparty: "example  payer", category: "Dues" },
    { text: "bonus", category: "Bonus" },
    // The rule before it always claims its payments first.
    { text: "bonus two", category: "Never given" },
    { text: "  Yearly   GRANT ", category: "Grant" },
    // Payments out have this Category too.
    { text: "books back", category: "Books" },
  ],
  creditDefault: "Other income",
});

const DAY = parseDate("08.10.2026");
const booking = (o: Partial<BankRow>): BankRow => ({
  line: 2,
  fileIndex: 0,
  bookingDate: DAY,
  amountCents: 1000,
  kind: "transfer",
  counterparty: "",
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
const rowFor = (b: BankRow, vendor: string): CategoryRow => ({
  tab: "(10) October 2026",
  rowIndex: 1,
  date: b.bookingDate,
  amountCents: Math.abs(b.amountCents),
  vendor,
});
const NO_HISTORY = sheetHistory([]);

/** Counterparty, purpose, then what it gives: the Vendor, the Category out ("" for none), and in, with its rule. */
const GIVEN: [counterparty: string, purpose: string | null, vendor: string, out: string, in_: string, rule: string][] =
  [
    ["EXAMPLE NAMEONLY 1", null, "Name Only", "", "Other income", "default Other income"],
    ["EXAMPLE NAMEONLY 1", "a BONUS  two", "Name Only", "", "Bonus", "credit rule: bonus"],
    ["EXAMPLE DEBIT 1", null, "Debit Only", "Books", "Other income", "default Other income"],
    ["EXAMPLE DEBIT 1", "yearly grant 2026", "Debit Only", "Books", "Grant", "credit rule:   Yearly   GRANT "],
    ["EXAMPLE CREDIT 1", "bonus", "Credit Only", "", "Vendor refund", "alias credit category"],
    ["EXAMPLE BOTH 1", "bonus", "Both", "Travel", "Travel refund", "alias credit category"],
    ["EXAMPLE CHAIN ONLINE 1", null, "Chain Online", "Software", "Other income", "default Other income"],
    ["EXAMPLE CHAIN 1", null, "Chain", "Groceries", "Chain refund", "alias credit category"],
    ["EXAMPLE CHAIN CAFE 1", null, "Chain", "Groceries", "Chain refund", "alias credit category"],
    ["Example Spaced 1", "books back", "Spaced Out", "Books", "Books", "credit rule: books back"],
    ["EXAMPLE TAGGED 1", null, "Tagged", "", "Other income", "default Other income"],
    ["Example Payer e.V.", "bonus", "Example Payer e.V.", "", "Dues", "credit rule: example  payer"],
    ["UNKNOWN SHOP", null, "UNKNOWN SHOP", "", "Other income", "default Other income"],
  ];

describe("what an alias file gives", () => {
  it.each(GIVEN)("the import, for %s with the text %s", (counterparty, purpose, vendor, out, in_, rule) => {
    const given = (o: Partial<BankRow>) => {
      const entry = toSheetEntry(booking({ counterparty, purpose, ...o }), TABLE, "Example Online Store");
      return [entry.vendor, entry.category, entry.rule];
    };
    expect(given({ amountCents: -1000 })).toEqual([vendor, out, out === "" ? "—" : "alias"]);
    expect(given({})).toEqual([vendor, in_, rule]);
    // A currency exchange takes the vendor's own Categories only, never a credit rule's or the default.
    expect(given({ kind: "currency-exchange", amountCents: -1000 })).toEqual([vendor, out, out === "" ? "—" : "alias"]);
    const own = rule === "alias credit category";
    expect(given({ kind: "currency-exchange" })).toEqual([vendor, own ? in_ : "", own ? rule : "—"]);
  });

  it.each(GIVEN)("fill-categories, for %s with the text %s", (counterparty, purpose, vendor, out, in_, rule) => {
    const filled = (o: Partial<BankRow>, paired = true) => {
      const b = booking({ counterparty, purpose, ...o });
      const [d] = planCategories([rowFor(b, vendor)], paired ? [b] : [], TABLE, "Example Online Store", NO_HISTORY, 5);
      return d!.status === "fill" ? `${d!.source}: ${d!.category}` : d!.status;
    };
    const byName = out === "" ? "needs-you" : `vendor name: ${out}`;
    expect(filled({ amountCents: -1000 })).toBe(out === "" ? "needs-you" : `bank: ${out}`);
    expect(filled({})).toBe(`bank: ${in_}`);
    // What the import gives a currency exchange, else a person: never the vendor's Category for the other direction.
    const exchange = (amountCents: number) => filled({ kind: "currency-exchange", amountCents });
    expect(exchange(-1000)).toBe(out === "" ? "needs-you" : `bank: ${out}`);
    expect(exchange(1000)).toBe(rule === "alias credit category" ? `bank: ${in_}` : "needs-you");
    expect(filled({}, false)).toBe(byName);
  });

  it.each([
    ["Other income", false],
    ["Dues", false],
    ["Vendor refund", false],
    ["Books", true],
    ["Typed by hand", true],
  ])("fill-categories, for a vendor whose usual Category is %s: filled is %s", (category, fills) => {
    const history = sheetHistory(Array.from({ length: 3 }, () => ({ vendor: "UNKNOWN SHOP", category })));
    const out = booking({ counterparty: "UNKNOWN SHOP", amountCents: -1000 });
    for (const bank of [[], [out]]) {
      const [d] = planCategories([rowFor(out, "UNKNOWN SHOP")], bank, TABLE, "Example Online Store", history, 5);
      expect(d).toMatchObject(fills ? { status: "fill", source: "sheet history", category } : { status: "needs-you" });
    }
  });

  it("the Tags, by month, and the Categories the import looks for in the dropdown", () => {
    const tags = (vendor: string, date: string) =>
      planTags([{ ...rowFor(booking({}), vendor), date: parseDate(date) }], [], TABLE, 5).map((d) => d.tags);
    expect(tags("Tagged", "08.09.2026")).toEqual([["Term 1", "Events"]]);
    expect(tags("Tagged", "08.10.2026")).toEqual([["Events"]]);
    expect(tags("No Tags", "08.10.2026")).toEqual([]);
    expect(allCategories(TABLE)).toEqual([
      "Books",
      "Vendor refund",
      "Travel",
      "Travel refund",
      "Software",
      "Groceries",
      "Chain refund",
      "Meals",
      "Dues",
      "Bonus",
      "Never given",
      "Grant",
      "Other income",
    ]);
  });
});
