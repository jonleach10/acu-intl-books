// What stands under a rule on the Rules page: what its form asks and sends, when Save waits, and what each answer leaves on
// the screen. Pure, on Node. Made-up data only.

import { describe, expect, it } from "vitest";
import type { RuleRefused, RuleSaved, RulesView, UndoDone, UndoPreview } from "../src/app/api";
import { undoneAs } from "../src/app/web/click-undo";
import { sendingReason } from "../src/app/web/clicks";
import {
  LOOK_AFTER_MS,
  lookedAs,
  newKey,
  noRules,
  readsAfterSave,
  ruleLooks,
  rulePanel,
  type RulesAction,
  type RuleTask,
  ruleSends,
  rulesReducer,
  type RulesState,
  rulesStatus,
  ruleUndoes,
  savedAs,
  saveUnanswered,
} from "../src/app/web/rule-form";
import { rulesPage } from "../src/app/web/rules-view";
import { BOOKS, CAFE, fills, GYM, rulesRead, vendorRule } from "./helpers/rules-page";

const KEY = "Vendors|example cafe";
const NEW = newKey("Vendors");
const RUN = "A run is going.";
const CHANGED = "This rule changed since you opened it. Here is how it is now.";

const after = (state: RulesState, ...actions: RulesAction[]) => actions.reduce(rulesReducer, state);
const show = (view: RulesView, n = 1): RulesAction[] => [
  { type: "read-sent", n },
  { type: "read-shown", n, view },
];
const READ = after(noRules, ...show(rulesRead()));
const opening = (key: string, task: RuleTask): RulesAction => ({ type: "opened", key, task });
const typed = (column: string, text: string, key = KEY): RulesAction => ({ type: "typed", key, column, text });
const pick = (column: string, value: string, key = KEY): RulesAction => ({
  ...{ type: "chosen", key, column },
  act: { do: "pick", value },
});
const typeIn = (column: string, text: string, key = KEY): RulesAction => ({
  ...{ type: "chosen", key, column },
  act: { do: "type", text },
});

const form = (state: RulesState, key = KEY, held: string | null = null) => rulePanel(state, key, held)!.form!;
const panel = (state: RulesState, key = KEY, held: string | null = null) => rulePanel(state, key, held)!;
const field = (state: RulesState, column: string, key = KEY) =>
  form(state, key).fields.find((f) => f.column === column)!;

/** The server answers the question the open form asks. */
function looked(state: RulesState, body: Parameters<typeof lookedAs>[0] = fills(3), key = KEY, n = 5): RulesState {
  const { of } = ruleLooks(state, key)!;
  return after(state, { type: "look-sent", key, n, of }, { type: "look-answered", key, n, answer: lookedAs(body) });
}
/** The state once the form's button was pressed, as click 10. */
function save(state: RulesState, key = KEY): RulesState {
  return after(state, { type: "sent", save: { ...ruleSends(state, key, null)!.save, n: 10 } });
}
const answer = (state: RulesState, status: number, body: RuleSaved | RuleRefused, view: RulesView | null = null) =>
  after(state, { type: "answered", n: 10, answer: savedAs(status, body), view });
const SAVED: RuleSaved = {
  ...{ saved: true, filled: 3, leftAlone: 0, notFilled: 0, notSure: 0 },
  ...{ says: "3 bank lines are filled as this rule says.", change: "c1" },
};
const withCafe = (category: string) =>
  rulesRead({ vendors: [GYM, BOOKS, vendorRule("EXAMPLE CAFE", "Café Example", category)] });

const OPEN = after(READ, opening(KEY, "edit"));
const MEALS = after(OPEN, pick("Category", "Meals"));
const READY = looked(MEALS);

describe("the form of a rule", () => {
  it("shows the rule's own columns, without the flags, and starts in the Category", () => {
    expect(form(OPEN).fields.map((f) => [f.label, f.choice?.text ?? f.text])).toEqual([
      ["Vendor", "Café Example"],
      ["Bank Text Starts With", "EXAMPLE CAFE"],
      ["Category", ""],
      ["Credit Category", ""],
    ]);
    expect(form(OPEN)).toMatchObject({ startsIn: "Category", turnsOff: true, save: { label: "Save", inert: true } });
  });

  it("gives the Categories of its side to choose from, and the vendor rules that are on for a tag", () => {
    const options = (state: RulesState, column: string, key: string) =>
      field(after(state, { type: "chosen", key, column, act: { do: "open" } }), column, key).choice!.options.map(
        (o) => o.label,
      );
    expect(options(OPEN, "Category", KEY)).toEqual(["Books", "Events", "Meals", "Medical"]);
    expect(options(OPEN, "Credit category", KEY)).toEqual(["Refunds", "Other Income"]);
    const books = "Vendors|example books";
    expect(options(after(READ, opening(books, "edit")), "Category", books)).toContain("No Category");
    const tag = newKey("Tags");
    expect(options(after(READ, opening(tag, "add")), "Vendor rule", tag)).toEqual(["EXAMPLE BOOKS", "EXAMPLE CAFE"]);
  });

  it("asks what the change would fill, only with what differs, and at once when a value was picked", () => {
    const asked = ruleLooks(MEALS, KEY)!;
    expect(JSON.parse(asked.of)).toEqual({
      ...{ do: "edit", tab: "Vendors" },
      rule: { id: "example cafe", shows: CAFE.shows },
      fields: { Category: "Meals" },
    });
    expect(asked.afterMs).toBe(0);
    // Back to what the rule says is no change, but its lines may still wait.
    const back = after(MEALS, pick("Category", ""));
    expect(JSON.parse(ruleLooks(back, KEY)!.of)).toMatchObject({ fields: {} });
  });

  it("waits for a pause while the admin types, and not once the field is left", () => {
    const typing = after(OPEN, typed("Vendor", "Cafe"));
    expect(ruleLooks(typing, KEY)!.afterMs).toBe(LOOK_AFTER_MS);
    expect(ruleLooks(after(typing, { type: "left", key: KEY }), KEY)!.afterMs).toBe(0);
  });

  it("asks one question at a time, and the next once that is answered", () => {
    const sent = after(MEALS, { type: "look-sent", key: KEY, n: 5, of: ruleLooks(MEALS, KEY)!.of });
    const other = after(sent, pick("Category", "Books"));
    expect(ruleLooks(other, KEY)).toBeNull();
    const late = after(other, { type: "look-answered", key: KEY, n: 5, answer: lookedAs(fills(3)) });
    // That answer was of Meals, so it says nothing of Books.
    expect(form(late)).toMatchObject({ effect: "Looking at what this fills...", save: { inert: true } });
    expect(JSON.parse(ruleLooks(late, KEY)!.of)).toMatchObject({ fields: { Category: "Books" } });
  });

  it.each([
    [fills(3), "This fills 3 bank lines with no Category."],
    [fills(1), "This fills 1 bank line with no Category."],
    [fills(2, { categories: 0, tags: 2 }), "This fills 2 bank lines with no tag."],
    [fills(2, { categories: 1, tags: 2 }), "This fills 2 bank lines: 1 Category and 2 tags."],
    [fills(0), "This fills no bank lines now. New ones follow the rule, and filled ones stay as they are."],
    [fills(0, { withheld: "No bank lines are filled until then." }), "No bank lines are filled until then."],
  ])("says what saving fills before it is saved: %o", (preview, words) => {
    expect(form(looked(MEALS, preview))).toMatchObject({ effect: words, save: { inert: false, why: null } });
  });

  it("waits with Save, and says why, while that isn't known or is of something else by now", () => {
    const waiting = {
      effect: "Looking at what this fills...",
      save: { inert: true, why: "Save is available once that is known." },
    };
    expect(form(MEALS)).toMatchObject(waiting);
    expect(ruleSends(MEALS, KEY, null)).toBeNull();
    const old = after(READY, typed("Vendor", "Cafe"));
    expect(form(old)).toMatchObject(waiting);
    expect(ruleSends(old, KEY, null)).toBeNull();
  });

  it("says what to do while a typed text is no Category", () => {
    const half = after(OPEN, typeIn("Category", "me"));
    // The open list shows what to do by itself.
    expect([ruleLooks(half, KEY), form(half).save]).toEqual([null, { label: "Save", inert: true, why: null }]);
    const left = after(half, { type: "chosen", key: KEY, column: "Category", act: { do: "leave" } });
    expect(form(left).save.why).toBe("Choose a Category from the list, or empty the field.");
  });

  it("puts each refusal beside its field, and one with none beside the button", () => {
    const refusals = [{ field: "Bank text starts with", sentence: "A rule already has this bank text." }];
    const refused = looked(MEALS, { error: "", refusals });
    expect(field(refused, "Bank text starts with").refusal).toBe("A rule already has this bank text.");
    expect(form(refused).save).toMatchObject({ inert: true, why: "Put right what is said beside each field first." });
    const nothing = "There's nothing to save: the rule already says this.";
    const same = looked(OPEN, { error: nothing, refusals: [{ field: null, sentence: nothing }] });
    expect(form(same).save).toMatchObject({ inert: true, why: nothing });
  });

  it("can ask again after that failed", () => {
    const failed = looked(MEALS, { error: "Couldn't work out what this change would do." });
    expect(form(failed)).toMatchObject({
      tryAgain: true,
      save: { why: "Couldn't work out what this change would do." },
    });
    expect(ruleLooks(failed, KEY)).toBeNull();
    expect(ruleLooks(after(failed, { type: "look-again", key: KEY }), KEY)).not.toBeNull();
    // So it does by itself once nothing holds the page back.
    expect(ruleLooks(after(failed, { type: "looks-over" }), KEY)).not.toBeNull();
  });
});

describe("a new rule", () => {
  const ADD = after(READ, opening(NEW, "add"));
  const shop = [typed("Vendor", "Example Shop", NEW), typed("Bank text starts with", "EXAMPLE SHOP", NEW)];

  it("says what it still needs before the server is asked", () => {
    expect(form(ADD, NEW)).toMatchObject({
      ...{ title: "New Vendor Rule", startsIn: "Vendor", turnsOff: false },
      save: { label: "Add Rule", why: "Fill in Vendor and Bank Text Starts With to see what this rule does." },
    });
    expect(ruleLooks(ADD, NEW)).toBeNull();
    const credits = newKey("Credits");
    expect(form(after(READ, opening(credits, "add")), credits).save.why).toBe(
      "Fill in Counterparty Starts With or Text Contains and Category to see what this rule does.",
    );
  });

  it("is sent whole, with the digest of what was shown, and stands on the list once it is in", () => {
    const ready = looked(after(ADD, ...shop, pick("Category", "Meals", NEW)), fills(2), NEW);
    expect(ruleSends(ready, NEW, null)!.body).toEqual({
      ...{ do: "add", tab: "Vendors", digest: "digest-2" },
      fields: {
        ...{ Vendor: "Example Shop", "Bank text starts with": "EXAMPLE SHOP" },
        ...{ Category: "Meals", "Credit category": "" },
      },
    });
    const view = rulesRead({ vendors: [...rulesRead().vendors, vendorRule("Example  Shop", "Example Shop", "Meals")] });
    view.vendors.at(-1)!.id = "example shop";
    const done = answer(save(ready, NEW), 200, SAVED, view);
    expect(rulePanel(done, NEW, null)).toBeNull();
    expect(panel(done, "Vendors|example shop").result).toBe("Added. 3 bank lines are filled as this rule says.");
    // The form is empty again for the next one.
    expect(form(after(done, opening(NEW, "add")), NEW).fields.every((f) => f.text === "")).toBe(true);
  });
});

describe("a save", () => {
  it("sends the change with the digest on screen, once, and locks its form meanwhile", () => {
    expect(ruleSends(READY, KEY, null)).toMatchObject({
      body: { do: "edit", fields: { Category: "Meals" }, digest: "digest-3" },
      save: { id: KEY, what: "EXAMPLE CAFE" },
    });
    const going = save(READY);
    expect(form(going)).toMatchObject({ locked: true, save: { inert: true, why: "Saving..." } });
    expect([ruleSends(going, KEY, null), rulesStatus(going)]).toEqual([null, "Saving..."]);
    expect(after(going, pick("Category", "Books"))).toEqual(going);
    expect(after(going, { type: "cancelled", key: KEY })).toEqual(going);
    expect(sendingReason(going)).toMatch(/busy/);
  });

  it("closes the form once it is in, and says what it filled under the rule as it is now", () => {
    const done = answer(save(READY), 200, SAVED, withCafe("Meals"));
    expect(panel(done)).toMatchObject({
      ...{ form: null, result: "Saved. 3 bank lines are filled as this rule says.", alert: null },
      ...{ undo: { inert: false }, closes: true, ended: 10 },
    });
    const row = rulesPage(done, null).list!.rows[0]!;
    expect([row.cells[2]!.text, row.notSaved, row.opens?.label]).toEqual(["Meals", false, "Edit"]);
    expect(rulesStatus(done)).toBe("EXAMPLE CAFE: Saved. 3 bank lines are filled as this rule says.");
    expect(rulePanel(after(done, { type: "put-away", key: KEY }), KEY, null)).toBeNull();
    // Without a sentence of the server's, the change alone is said.
    expect(panel(answer(save(READY), 200, { ...SAVED, says: null }, withCafe("Meals"))).result).toBe("Saved.");
  });

  it("stays with a rule that has another name since", () => {
    const renamed = looked(after(OPEN, typed("Bank text starts with", "EXAMPLE CAFES")));
    const view = rulesRead({ vendors: [BOOKS, vendorRule("EXAMPLE CAFES", "Café Example")] });
    const done = answer(save(renamed), 200, SAVED, view);
    expect(rulePanel(done, KEY, null)).toBeNull();
    expect(panel(done, "Vendors|example cafes").result).toMatch(/^Saved\./);
  });

  it("refused because the rule changed shows it as it is now, beside what was typed", () => {
    const both = looked(after(MEALS, typed("Vendor", "Example Cafe")));
    const now = vendorRule("EXAMPLE CAFE", "Café Example", "Books");
    const refused = answer(save(both), 409, { error: CHANGED, rule: now });
    expect(form(refused).changed).toBe(CHANGED);
    // Said once, over the fields.
    expect(panel(refused).alert).toBeNull();
    expect(field(refused, "Category")).toMatchObject({ choice: { text: "Meals" }, now: "The rule says Books now." });
    expect(field(refused, "Vendor").text).toBe("Example Cafe");
    expect(rulesPage(refused, null).list!.rows[0]!.cells[2]!.text).toBe("Books");
    expect(JSON.parse(ruleLooks(refused, KEY)!.of)).toMatchObject({ rule: { shows: { Category: "Books" } } });
  });

  it("whose rule is gone keeps all of it, to be added as a new rule", () => {
    const view = rulesRead({ vendors: [BOOKS] });
    const gone = answer(save(READY), 409, { error: "This rule isn't on its tab any more.", rule: null }, view);
    expect(form(gone)).toMatchObject({
      title: "This Rule Is Gone",
      save: { label: "Add as New Rule" },
      turnsOff: false,
    });
    expect(JSON.parse(ruleLooks(gone, KEY)!.of)).toMatchObject({
      do: "add",
      fields: { "Bank text starts with": "EXAMPLE CAFE", Vendor: "Café Example", Category: "Meals" },
    });
    expect(rulesPage(gone, null).list!.loose.map((l) => l.name)).toEqual(["EXAMPLE CAFE"]);
    const back = answer(save(looked(gone, fills(1), KEY, 6)), 200, SAVED, withCafe("Meals"));
    expect([panel(back).result, rulesPage(back, null).list!.loose]).toEqual([
      "Added. 3 bank lines are filled as this rule says.",
      [],
    ]);
  });

  it("that would fill other lines shows what it fills now, and sends that digest next", () => {
    const error = "This would fill other bank lines than you saw. Here is what it fills now.";
    const other = answer(save(READY), 409, { error, preview: fills(4) });
    expect(panel(other)).toMatchObject({ alert: error, form: { effect: "This fills 4 bank lines with no Category." } });
    expect(ruleSends(other, KEY, null)!.body.digest).toBe("digest-4");
    expect(readsAfterSave(savedAs(409, { error, preview: fills(4) })).rules).toBe(false);
  });

  it("half done says so, and Try Again sends the very same request", () => {
    const says =
      "2 bank lines are filled as this rule says. 1 bank line couldn't be filled. Try again to finish the rest.";
    const sent = ruleSends(READY, KEY, null)!.body;
    const half = answer(save(READY), 200, { ...SAVED, filled: 2, notFilled: 1, says }, withCafe("Meals"));
    expect(panel(half)).toMatchObject({
      form: null,
      alert: `Saved. ${says}`,
      finish: { inert: false },
      undo: { inert: false },
    });
    // The rule can't be opened over it.
    expect(rulesPage(half, null).list!.rows[0]!.opens).toBeNull();
    expect(ruleSends(half, KEY, null)!.body).toEqual(sent);
    const done = answer(save(half), 200, SAVED, withCafe("Meals"));
    expect(panel(done)).toMatchObject({ finish: null, result: "Saved. 3 bank lines are filled as this rule says." });
  });

  it("with no answer keeps the form, and sends the same again, until something else is typed", () => {
    const sent = ruleSends(READY, KEY, null)!.body;
    const lost = after(save(READY), { type: "answered", n: 10, answer: saveUnanswered, view: withCafe("Meals") });
    expect(panel(lost)).toMatchObject({
      alert: expect.stringMatching(/it isn't known whether this was saved/),
      form: { effect: null, save: { label: "Save Again", inert: false } },
    });
    expect([ruleSends(lost, KEY, null)!.body, ruleLooks(lost, KEY)]).toEqual([sent, null]);
    const other = after(lost, pick("Category", "Books"));
    expect(form(other).save.label).toBe("Save");
    expect(ruleSends(other, KEY, null)).toBeNull();
    // Another rule's form doesn't lose it.
    const away = after(lost, opening("Vendors|example books", "edit"));
    expect(panel(away)).toMatchObject({ form: null, finish: { inert: false } });
    expect(ruleSends(away, KEY, null)!.body).toEqual(sent);
  });

  it("that failed for good says why, keeps the form, and can be sent again", () => {
    const failed = answer(save(READY), 409, { error: RUN });
    expect(panel(failed)).toMatchObject({ alert: RUN, form: { save: { label: "Save", inert: false } } });
    // Its words go once nothing holds the page back, or something else is typed.
    expect(panel(after(failed, { type: "looks-over" })).alert).toBeNull();
    expect(panel(after(failed, pick("Category", "Books"))).alert).toBeNull();
  });

  it.each<[string, number, RuleSaved | RuleRefused, string[]]>([
    ["in", 200, SAVED, ["rules", "months"]],
    ["refused for a change", 409, { error: "", rule: CAFE }, ["rules", "lock"]],
    ["a run in the way", 409, { error: "" }, ["lock"]],
    ["part of it may be saved", 502, { error: "" }, ["rules", "months", "lock"]],
  ])("has read again what may have changed: %s", (_what, status, body, again) => {
    const reads = Object.entries(readsAfterSave(savedAs(status, body)));
    expect(reads.flatMap(([what, is]) => (is ? [what] : []))).toEqual(again);
  });
});

describe("a look that finds the rule changed", () => {
  it("shows the newer one with what was typed, says so, and asks again by itself", () => {
    const now = vendorRule("EXAMPLE CAFE", "Café Example", "Books");
    const seen = looked(MEALS, { error: CHANGED, rule: now });
    expect(form(seen)).toMatchObject({ changed: CHANGED, effect: "Looking at what this fills..." });
    expect(field(seen, "Category")).toMatchObject({ choice: { text: "Meals" }, now: "The rule says Books now." });
    expect(form(looked(seen, fills(2), KEY, 6))).toMatchObject({ changed: CHANGED, save: { inert: false } });
  });
});

describe("turning a rule off and on", () => {
  it("asks first from the rule's form, says what it does, and goes back there on Cancel", () => {
    const asks = looked(after(MEALS, opening(KEY, "turn off")), fills(0));
    expect(form(asks)).toMatchObject({
      ...{ title: "Turn Off This Rule", fields: [], effect: null },
      says: "New bank lines no longer use this rule. Lines already filled stay as they are. What you typed in its form isn't saved.",
      save: { label: "Turn Off", inert: false },
    });
    expect(ruleSends(asks, KEY, null)!.body).toMatchObject({ do: "turn off", rule: { id: "example cafe" } });
    const back = after(asks, { type: "cancelled", key: KEY });
    expect([form(back).task, field(back, "Category").choice!.text]).toEqual(["edit", "Meals"]);
    expect(form(after(OPEN, opening(KEY, "turn off"))).says).toBe(
      "New bank lines no longer use this rule. Lines already filled stay as they are.",
    );
  });

  it("says that it is off, and that turning on may fill lines", () => {
    const off = rulesRead({ vendors: [vendorRule("EXAMPLE CAFE", "Café Example", "", GYM)] });
    off.vendors[0]!.id = "example cafe";
    const done = answer(
      save(looked(after(OPEN, opening(KEY, "turn off")), fills(0))),
      200,
      { ...SAVED, says: null },
      off,
    );
    expect([panel(done).result, rulesPage(done, null).list!.rows[0]!.opens?.label]).toEqual(["Turned off.", "Turn On"]);
    const on = after(done, opening(KEY, "turn on"));
    expect(form(looked(on))).toMatchObject({
      effect: "This fills 3 bank lines with no Category.",
      save: { label: "Turn On" },
    });
  });
});

describe("a rule that somebody else turned off or took away meanwhile", () => {
  it("isn't offered to be turned off again", () => {
    const off = rulesRead({ vendors: [{ ...CAFE, on: false, turnedOffOn: "02.11.2026" }] });
    expect([form(OPEN).turnsOff, form(after(OPEN, ...show(off, 2))).turnsOff]).toEqual([true, false]);
  });

  it("can be added as a new rule from its Turn Off too", () => {
    const gone = after(OPEN, opening(KEY, "turn off"), ...show(rulesRead({ vendors: [BOOKS] }), 2));
    expect(form(gone)).toMatchObject({ title: "This Rule Is Gone", save: { label: "Add as New Rule" } });
    expect(form(gone).fields).toHaveLength(4);
    expect(JSON.parse(ruleLooks(gone, KEY)!.of)).toMatchObject({ do: "add" });
  });

  it("has nothing left to save once it says what was typed", () => {
    const row = (state: RulesState) =>
      rulesPage(after(state, opening("Vendors|example books", "edit")), null).list!.rows[0]!.notSaved;
    expect([row(MEALS), row(after(MEALS, ...show(withCafe("Meals"), 2)))]).toEqual([true, false]);
  });
});

describe("while nothing can be saved", () => {
  it("says why beside the button, and what is typed can go on", () => {
    expect(form(READY, KEY, RUN)).toMatchObject({
      locked: false,
      save: { inert: true, why: `Save is unavailable. ${RUN}` },
    });
    expect(ruleSends(READY, KEY, RUN)).toBeNull();
    const half = answer(save(READY), 200, { ...SAVED, notSure: 1, says: "Not known." }, withCafe("Meals"));
    expect(panel(half, KEY, RUN)).toMatchObject({
      finish: { inert: true },
      why: `Try Again and Undo are unavailable. ${RUN}`,
    });
    expect([ruleSends(half, KEY, RUN), ruleUndoes(half, KEY, RUN)]).toEqual([null, null]);
  });

  it("another rule waits for a save on its way", () => {
    const books = "Vendors|example books";
    const other = looked(after(save(READY), opening(books, "edit"), pick("Category", "Meals", books)), fills(1), books);
    expect(form(other, books).save).toMatchObject({
      inert: true,
      why: expect.stringMatching(/busy with your last click/),
    });
    expect(ruleSends(other, books, null)).toBeNull();
  });
});

describe("what is typed", () => {
  const books = "Vendors|example books";
  it("stays while another rule, list or page is open, and the row says so", () => {
    const away = after(
      MEALS,
      opening(books, "edit"),
      { type: "list-chosen", list: "Tags" },
      { type: "page-shown", page: null },
    );
    const back = after(away, { type: "list-chosen", list: "Vendors" }, ...show(rulesRead(), 2));
    expect(rulesPage(back, null).list!.rows.map((r) => r.notSaved)).toEqual([true, false, false]);
    expect(field(after(back, opening(KEY, "edit")), "Category").choice!.text).toBe("Meals");
  });

  it("goes with Cancel, which gives the focus back to the rule's button", () => {
    const cancelled = after(MEALS, { type: "cancelled", key: KEY });
    expect([rulePanel(cancelled, KEY, null), cancelled.focus]).toMatchObject([null, { key: KEY, at: "opener" }]);
    expect(field(after(cancelled, opening(KEY, "edit")), "Category").choice!.text).toBe("");
  });

  it("stays when the list is read again without its rule", () => {
    const gone = after(MEALS, ...show(rulesRead({ vendors: [BOOKS] }), 2));
    expect(form(gone).title).toBe("This Rule Is Gone");
    expect(field(gone, "Category").choice!.text).toBe("Meals");
    expect(form(after(gone, ...show(rulesRead(), 3))).title).toBe("Edit This Vendor Rule");
  });
});

describe("the undo of a save", () => {
  const PREVIEW: UndoPreview = {
    ...{ entry: null, kept: [], confirm: "Undo 4 Changes", nothing: null, digest: "undo-1" },
    undo: [{ what: "Changed Category in Vendors", effect: "Clears Category" }],
  };
  const DONE: UndoDone = { summary: "Undid 4 changes", undone: [], kept: [], missed: [] };
  const saved = answer(save(READY), 200, SAVED, withCafe("Meals"));
  const press = (state: RulesState): RulesState =>
    after(state, { type: "undo-sent", key: KEY, n: 20, confirms: ruleUndoes(state, KEY, null)!.confirms });
  const told = (
    state: RulesState,
    status: number,
    said: Parameters<typeof undoneAs>[1],
    view: RulesView | null = null,
  ) => after(state, { type: "undo-answered", n: 20, answer: undoneAs(status, said), view });
  const asks = told(press(saved), 200, PREVIEW);

  it("looks first, shows what goes back, then sends the digest on screen", () => {
    expect(ruleUndoes(saved, KEY, null)).toEqual({
      send: { path: "/api/undo/changes/c1", body: null },
      confirms: false,
    });
    expect(panel(asks)).toMatchObject({
      ...{ undo: null, closes: false, result: null },
      step: { lists: [{ lines: [{ note: "Clears Category" }] }], confirm: "Undo 4 Changes", inert: false },
    });
    expect(ruleUndoes(asks, KEY, null)).toMatchObject({ send: { body: { digest: "undo-1" } }, confirms: true });
    expect(rulesPage(asks, null).list!.rows[0]!.opens).toBeNull();
    expect(panel(asks, KEY, RUN).step).toMatchObject({ inert: true, why: `Undo is unavailable. ${RUN}` });
  });

  it("goes back to what the save said on Cancel", () => {
    const back = after(asks, { type: "undo-cancelled", key: KEY });
    expect([panel(back).result, back.focus?.at]).toEqual([panel(saved).result, "undo"]);
  });

  it("once done says so under the rule as it was, and the rule can be opened again", () => {
    const done = told(press(asks), 200, DONE, rulesRead());
    expect(panel(done)).toMatchObject({ result: "Undid 4 changes.", step: null, undo: null });
    expect(rulesPage(done, null).list!.rows[0]!).toMatchObject({
      cells: [{}, {}, { look: "gap" }, {}],
      opens: { label: "Edit" },
    });
    expect(rulePanel(after(done, opening(KEY, "edit")), KEY, null)!.result).toBeNull();
  });

  it("of an added rule stands by itself, since the rule is off the list", () => {
    const shop = [typed("Vendor", "Shop", NEW), typed("Bank text starts with", "EXAMPLE SHOP", NEW)];
    const ready = looked(after(READ, opening(NEW, "add"), ...shop), fills(0), NEW);
    const added = rulesRead({ vendors: [BOOKS, vendorRule("EXAMPLE SHOP", "Shop")] });
    const key = "Vendors|example shop";
    let state = answer(save(ready, NEW), 200, SAVED, added);
    state = after(state, { type: "undo-sent", key, n: 20, confirms: false });
    state = told(state, 200, PREVIEW);
    state = after(state, { type: "undo-sent", key, n: 20, confirms: true });
    const done = told(state, 200, DONE, rulesRead({ vendors: [BOOKS] }));
    expect(rulesPage(done, null).list!.loose).toMatchObject([
      { name: "EXAMPLE SHOP", panel: { result: "Undid 4 changes.", closes: true } },
    ]);
  });
});
