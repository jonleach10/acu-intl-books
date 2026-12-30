// What the Rules page shows of its three lists: their order, the look of their rows, the search, what is to fix, and where a
// form and what became of a save stand. Pure, on Node. Made-up data only.

import { describe, expect, it } from "vitest";
import type { RulesView } from "../src/app/api";
import { noRules, type RulesAction, rulesReducer, type RulesState } from "../src/app/web/rule-form";
import { type RulesPageView, rulesPage } from "../src/app/web/rules-view";
import { BOOKS, creditRule, rulesRead, vendorRule } from "./helpers/rules-page";

const after = (state: RulesState, ...actions: RulesAction[]) => actions.reduce(rulesReducer, state);
const read = (view: RulesView = rulesRead()): RulesState =>
  after(noRules, { type: "read-sent", n: 1 }, { type: "read-shown", n: 1, view });
const page = (state: RulesState): RulesPageView => rulesPage(state, null);
const list = (state: RulesState) => page(state).list!;
const names = (state: RulesState) => list(state).rows.map((r) => r.cells[0]!.text);
const choose = (name: "Vendors" | "Credits" | "Tags"): RulesAction => ({ type: "list-chosen", list: name });
const search = (text: string): RulesAction => ({ type: "searched", text });
const error = { level: "error", text: "Vendors row 3: Fill in its Vendor." } as const;

describe("reading the rules", () => {
  it("says so, then shows the lists with how many each has", () => {
    expect(page(noRules)).toMatchObject({ loading: "Loading rules...", list: null });
    const { loading, lists } = page(read());
    expect([loading, lists.map((l) => [l.list, l.count, l.on])]).toEqual([
      null,
      [
        ["Vendors", 3, true],
        ["Credits", 2, false],
        ["Tags", 2, false],
      ],
    ]);
  });

  it("says why there are none, and keeps what was read when a newer read fails", () => {
    const message = "The vendor rules aren't set up yet. Call support.";
    expect(page(read({ state: "unavailable", message }))).toMatchObject({ problem: message, list: null });
    const failed = after(read(), { type: "read-sent", n: 2 }, { type: "read-failed", n: 2, message: "Not now." });
    expect([page(failed).problem, names(failed).length]).toEqual(["Not now.", 3]);
    // One that comes after a newer question is passed over.
    expect(
      after(read(), { type: "read-sent", n: 2 }, { type: "read-failed", n: 1, message: "Old." }).failure,
    ).toBeNull();
  });
});

describe("the vendor rules", () => {
  it("go from A to Z by vendor whatever its accents, each letter once", () => {
    const more = [vendorRule("Z", "Ärztehaus"), vendorRule("Y", "cinema"), vendorRule("X", "24 Hours")];
    const state = read(rulesRead({ vendors: [...rulesRead().vendors, ...more] }));
    expect(list(state).rows.map((r) => [r.mark, r.cells[0]!.text])).toEqual([
      ["#", "24 Hours"],
      ["A", "Ärztehaus"],
      ["C", "Café Example"],
      [null, "cinema"],
      ["E", "Example Books"],
      ["G", "Gym Example"],
    ]);
  });

  it("show a gap where a rule gives no Category, but not for one with a Credit Category or turned off", () => {
    const refunds = vendorRule("A", "A");
    refunds.shows["Credit category"] = "Refunds";
    const off = vendorRule("B", "B", "", { on: false });
    const rows = list(read(rulesRead({ vendors: [refunds, off, vendorRule("C", "C")] }))).rows;
    expect(rows.map((r) => r.cells[2]!.look)).toEqual(["words", "words", "gap"]);
    expect(rows[2]!.cells[2]).toMatchObject({ label: "Category", text: "No Category" });
  });

  it("offer Edit, and Turn On for one that is off, with the day", () => {
    const rows = list(read()).rows;
    expect(rows.map((r) => [r.opens?.name, r.opens?.task, r.off])).toEqual([
      ["Edit EXAMPLE CAFE", "edit", null],
      ["Edit EXAMPLE BOOKS", "edit", null],
      ["Turn On EXAMPLE GYM", "turn on", "Turned off on 01.10.2026"],
    ]);
  });

  it("offer nothing on a row that is no rule, unless it is off, or that can't be named", () => {
    const flag = vendorRule("EXAMPLE CLINIC", "", "", { says: "This isn't a rule." });
    const flagOff = vendorRule("EXAMPLE DOCTOR", "", "", { says: "This isn't a rule.", on: false });
    const unnamed = vendorRule("", "No Text", "", { id: null, problems: [error] });
    const rows = list(read(rulesRead({ vendors: [flag, flagOff, unnamed] }))).rows;
    expect(rows.map((r) => [r.says, r.opens?.label ?? null, r.cells[2]!.look, r.problems.length])).toEqual([
      ["This isn't a rule.", null, "words", 0],
      ["This isn't a rule.", "Turn On", "words", 0],
      [null, null, "gap", 1],
    ]);
  });

  it("put the form of a rule that is there twice under the first of them only", () => {
    const state = after(read(rulesRead({ vendors: [BOOKS, BOOKS] })), {
      ...{ type: "opened", key: "Vendors|example books", task: "edit" },
    });
    expect(list(state).rows.map((r) => r.panel !== null)).toEqual([true, false]);
  });
});

describe("the search", () => {
  it.each([
    ["books", ["Example Books"], "1 of 3 rules"],
    ["CAFE", ["Café Example"], "1 of 3 rules"],
    [" cafe ex", ["Café Example"], "1 of 3 rules"],
    ["events", ["Gym Example"], "1 of 3 rules"],
    ["", ["Café Example", "Example Books", "Gym Example"], "3 rules"],
  ])("finds a rule by its bank text, vendor or Category, and says how many: %s", (text, shown, count) => {
    const state = after(read(), search(text));
    expect([names(state), list(state).count, list(state).showsAll]).toEqual([shown, count, text === ""]);
  });

  it("says when nothing fits, and leaves a rule with an open form where it is", () => {
    expect(list(after(read(), search("xyz")))).toMatchObject({ empty: 'No rule has "xyz".', count: "0 of 3 rules" });
    const open = after(read(), { type: "opened", key: "Vendors|example books", task: "edit" }, search("cafe"));
    expect(names(open)).toEqual(["Café Example", "Example Books"]);
  });

  it("is the vendors' alone, and stays while another list is looked at", () => {
    const away = after(read(), search("books"), choose("Tags"));
    expect([list(away).search, names(away)]).toEqual([null, ["Events", "Term 1"]]);
    expect(names(after(away, choose("Vendors")))).toEqual(["Example Books"]);
  });
});

describe("the credit rules", () => {
  it("keep their own order, numbered, and end with what any other payment in gets", () => {
    const view = list(after(read(), choose("Credits")));
    expect(view.says).toContain("The order counts");
    expect(view.rows.map((r) => [r.mark, r.cells.map((c) => c.text)])).toEqual([
      ["1", ["", "bonus", "Refunds"]],
      ["2", ["EXAMPLE PAYER", "", "Other Income"]],
    ]);
    expect(view.last).toEqual({ mark: "3", says: "Any other payment in", gives: "Other Income" });
    expect(list(after(read(rulesRead({ otherCreditsCategory: null })), choose("Credits"))).last).toBeNull();
  });
});

describe("the tags", () => {
  it("go from A to Z, with words where the tab has a blank", () => {
    const rows = list(after(read(), choose("Tags"))).rows;
    expect(rows.map((r) => r.cells.map((c) => [c.text, c.look]))).toEqual([
      [
        ["Events", "words"],
        ["EXAMPLE CAFE", "words"],
        ["Sep, Oct", "words"],
      ],
      [
        ["Term 1", "words"],
        ["Put on by hand", "quiet"],
        ["Every month", "quiet"],
      ],
    ]);
  });

  it("say what a tag is while there is none, and can be added", () => {
    const view = list(after(read(rulesRead({ tags: [] })), choose("Tags")));
    expect(view).toMatchObject({
      says: "No tags yet. A tag marks bank lines you want to find together.",
      empty: null,
      ...{ rows: [], count: null, add: { notSaved: false } },
    });
  });
});

describe("what is to fix", () => {
  const wrong = vendorRule("EXAMPLE SHOP", "Shop", "Novels", { problems: [error] });
  const warned = vendorRule("EXAMPLE SPA", "Spa", "Old", {
    problems: [{ level: "warning", text: "It fills nothing." }],
  });
  const state = read(rulesRead({ vendors: [BOOKS, wrong, warned], credits: [creditRule({ Category: "x" })] }));

  it("stands beside its rule and on its list's tab, and only errors count", () => {
    expect(page(state).lists.map((l) => l.toFix)).toEqual(["1 to fix", null, null]);
    expect(list(state).rows.map((r) => r.problems.map((p) => p.level))).toEqual([[], ["error"], ["warning"]]);
    expect(list(state).toFix).toMatchObject({
      says: expect.stringMatching(/^1 rule here needs fixing\./),
      button: "Show It",
    });
  });

  it("can be shown alone, until everything is asked for again", () => {
    const only = after(state, { type: "to-fix", only: true });
    expect([names(only), list(only).toFix, list(only).showsAll]).toEqual([["Shop"], null, false]);
    expect(names(after(only, search("")))).toHaveLength(3);
  });

  it("of the tabs and Settings stands over the lists", () => {
    const problems = [{ level: "error" as const, text: "Other credits category isn't filled in yet. Call support." }];
    expect(page(read(rulesRead({ problems }))).problems).toEqual(problems);
  });
});
