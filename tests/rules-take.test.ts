// What taking a rule offer changes on the rule tabs, for the tags above all: planned one on top of the other, the tabs then
// hold the very rule that was offered. Pure, on made-up tabs.

import { describe, expect, it } from "vitest";
import { planInTurn } from "../src/app/server/rule-plan";
import { parseDate } from "../src/shared/dates";
import { ruleBook } from "../src/shared/rules/load";
import { planOffer, type RuleOffer } from "../src/shared/rules/offer";
import { changesToTake, isRule } from "../src/shared/rules/take";
import { rulesNow, type Rows } from "./helpers/rule-tabs";

const TODAY = parseDate("08.10.2026");
const BOOKS = { "Bank text starts with": "EXAMPLE BOOKS", Vendor: "Example Books", Category: "Books" };
const own = (Tag: string, more: Record<string, string> = {}) => ({ Tag, "Vendor rule": "EXAMPLE BOOKS", ...more });

/** The offer after these values are set on an October line of the vendor, and the tabs it was worked out from. */
function offerOn(rows: Rows, set: { category?: string; tags?: string[] }, vendor = "Example Books") {
  const now = rulesNow(rows);
  const book = ruleBook(now, now.settings);
  const line = { tab: "(10) October 2026", date: TODAY, amountCents: 1000, vendor, booking: null, moneyIn: false };
  const { offers } = planOffer(line, set, book, now.categories.categories);
  expect(offers).toHaveLength(1);
  return { now, offer: offers[0]! };
}

/** The rule on the tabs once the offer is taken. */
function taken({ now, offer }: { now: ReturnType<typeof rulesNow>; offer: RuleOffer }) {
  const write = planInTurn(now, changesToTake(now, offer), TODAY);
  if ("refusals" in write) throw new Error(JSON.stringify(write.refusals));
  const after = ruleBook(write.then, now.settings);
  expect(after.problems).toEqual([]);
  return { write, rule: after.table.vendors.find((v) => isRule(v, offer.rule)) };
}

describe("the changes that take an offer", () => {
  it.each<[string, Rows, { category?: string; tags?: string[] }, string?]>([
    ["a new rule", { Vendors: [BOOKS] }, { category: "Supplies" }, "Example Cafe"],
    ["a new rule with tags", { Vendors: [BOOKS], Tags: [{ Tag: "Events" }] }, { tags: ["Events"] }, "Example Cafe"],
    ["another Category", { Vendors: [BOOKS] }, { category: "Supplies" }],
    [
      "a Category and a tag",
      { Vendors: [BOOKS], Tags: [{ Tag: "Events" }] },
      { category: "Supplies", tags: ["Events"] },
    ],
    [
      "a tag taken off this month only",
      { Vendors: [BOOKS], Tags: [own("Trip", { Months: "Sep, Oct" }), own("Events")] },
      { tags: ["Events"] },
    ],
    ["a tag taken off for good", { Vendors: [BOOKS], Tags: [own("Trip"), own("Events")] }, { tags: ["Events"] }],
    [
      "a turned-off tag, on again for every month",
      { Vendors: [BOOKS], Tags: [own("Trip", { Months: "Sep", "Turned off on": "01.10.2026" }), { Tag: "Events" }] },
      { tags: ["Trip"] },
    ],
  ])("leave the tabs with the very rule offered: %s", (_what, rows, set, vendor) => {
    const { rule } = taken(offerOn(rows, set, vendor));
    expect(rule).toBeDefined();
  });

  it("name each cell once, with what it shows before any of them", () => {
    const Tags = [own("Trip", { Months: "Sep", "Turned off on": "01.10.2026" }), { Tag: "Events" }];
    const { write } = taken(offerOn({ Vendors: [BOOKS], Tags }, { tags: ["Trip", "Events"] }));
    const at = [...write.cells, ...write.alsoSeen].map((c) => [c.tab, c.row, c.col].join());
    expect(new Set(at).size).toBe(at.length);
    expect(write.cells.map((c) => [c.row + 1, c.column, c.seen, c.value.kind === "text" ? c.value.text : ""])).toEqual([
      [2, "Turned off on", "01.10.2026", ""],
      [2, "Months", "Sep", ""],
      [4, "Tag", "", "Events"],
      [4, "Vendor rule", "", "EXAMPLE BOOKS"],
    ]);
  });
});
