// A vendor rule's proposal as an opened item shows it (proposal-view.ts, item-panel.ts), and the save its button sends
// (line-form.ts). Pure, on Node. Made-up data only.

import { describe, expect, it } from "vitest";
import type { ItemView } from "../src/app/api";
import {
  type ItemsAction,
  itemPanel,
  type ItemPlace,
  itemsReducer,
  noItems,
  onPage,
  proposalsBeside,
  tabsNamed,
} from "../src/app/web/item-panel";

import { itemTabs, slipView } from "../src/app/web/item-view";
import { canSet, lineOnPage, lineSets, linesReducer, noLines } from "../src/app/web/line-form";
import { bankLine, detailOf, item, lineDetail, octoberView, onLine } from "./helpers/month-items";

const KIND = "When the vendor rule was saved, this held something else than the rule gives.";
const NO_RECEIPT = "It has no receipt yet.";
const CHANGE = "20261110-084000-abcdef-1";
const KIOSK = bankLine({ vendor: "Example Kiosk", category: "Meals", state: "needs-you" });
const stored = (over: object = {}) => ({
  ...{ column: "Category", holds: "Meals", gives: "Travel", side: "Category", bankText: "EXAMPLE KIOSK" },
  ...{ change: CHANGE, ...over },
});
const other = (id: string) => ({ id, kind: 9, kindName: "Recheck Proposal" });
const proposal = (over: Partial<ItemView> = {}): ItemView =>
  onLine(1, KIOSK, { ...other("one"), says: [KIND], holds: stored(), ...over }, { missingReceipt: false });
const TAG = { column: "Tag", holds: "Events", gives: "Term 1, Events", side: null };

/** The panel once this item was opened and read, on a page whose own read has `onIt`. */
function panel(read: ItemView, onIt = read, step?: ItemsAction) {
  const view = octoberView({ lines: [KIOSK], open: [onIt] });
  const page = onPage(view, read.id!);
  const actions: ItemsAction[] = [
    { type: "asked", id: read.id!, n: 1, beside: page!.stamp },
    { type: "read-shown", id: read.id!, n: 1, detail: detailOf(read, { dismiss: true }) },
    ...(step ? [step] : []),
  ];
  const state = actions.reduce(itemsReducer, noItems);
  const place = { on: "open", id: read.id!, words: { says: onIt.says, facts: [] } } satisfies ItemPlace;
  return { state, view, shown: itemPanel(state, place, { held: null, page }) };
}

describe("a proposal, opened", () => {
  it("says which cell, what it held and what the rule gives, in place of its kind's sentence", () => {
    const { shown } = panel(proposal({ says: [KIND, NO_RECEIPT] }));
    expect(shown.words.says).toEqual([
      "The Category held Meals when the vendor rule for EXAMPLE KIOSK was saved. That rule gives Travel.",
      NO_RECEIPT,
    ]);
    expect(shown.use).toEqual({ label: "Use the Rule's Category", line: KIOSK.key, set: { category: "Travel" } });
    expect(JSON.stringify(shown)).not.toContain(CHANGE);
  });

  it("says so before its own answer is here, where the page has it", () => {
    const view = octoberView({ lines: [KIOSK], open: [proposal()] });
    const place = { on: "open", id: "one", words: { says: [KIND], facts: [] } } satisfies ItemPlace;
    const shown = itemPanel(noItems, place, { held: null, page: onPage(view, "one") });
    expect([shown.words.says[0], shown.use]).toEqual([expect.stringMatching(/^The Category held Meals/), null]);
  });

  it("sets each of the rule's tags", () => {
    const { shown } = panel(proposal({ holds: stored(TAG) }));
    expect(shown.words.says).toEqual([
      "The Tag held Events when the vendor rule for EXAMPLE KIOSK was saved. That rule gives Term 1, Events.",
    ]);
    expect(shown.use).toMatchObject({ label: "Use the Rule's Tags", set: { tags: ["Term 1", "Events"] } });
  });

  it.each([[null], [{}], [stored({ column: "Vendor" })], [stored({ gives: "" })], [stored({ holds: 3 })]])(
    "falls back to the kind's sentence, with nothing to use, when what it stores can't be read: %o",
    (holds) => {
      const { shown } = panel(proposal({ holds, says: [KIND, KIND] }));
      expect([shown.words.says, shown.use]).toEqual([[KIND], null]);
      expect(shown.opens.map((o) => o.do)).toEqual(["dismiss"]);
    },
  );

  it("says what a dismissal keeps, by what the line has now", () => {
    const open: ItemsAction = { type: "step-opened", id: "one", do: "dismiss" };
    const { shown } = panel(proposal(), proposal(), open);
    expect(shown.step).toMatchObject({ do: "dismiss", keeps: "Dismissing it keeps the Category Meals." });
    expect(shown.use).toBeNull();
    const tag = panel(proposal({ holds: stored(TAG) }), proposal(), open).shown;
    expect(tag.step).toMatchObject({ keeps: "Dismissing it keeps the Tag as it is." });
    const sharing = item({ id: "one" });
    expect(panel(sharing, sharing, open).shown.step).toMatchObject({ keeps: null });
  });

  it("has nothing to use once its bank line is gone, and its slip says the same words", () => {
    const loose = item({ ...other("one"), about: "row", says: [KIND, "This bank line is gone."], holds: stored() });
    expect(panel(loose).shown.use).toBeNull();
    const { says } = slipView(loose, { key: "one", open: true, lineName: () => null });
    expect(says).toEqual([expect.stringMatching(/^The Category held Meals/), "This bank line is gone."]);
  });

  it("names Use among what a run holds back", () => {
    const { state, view } = panel(proposal());
    const place = { on: "open", id: "one", words: { says: [], facts: [] } } satisfies ItemPlace;
    const { unavailable } = itemPanel(state, place, { held: "A run is going.", page: onPage(view, "one") });
    expect(unavailable).toBe("Label, Use the Rule's Category and Dismiss are unavailable. A run is going.");
  });
});

describe("a bank line with a Category and a Tag proposal", () => {
  const first = proposal({ also: [other("two")], says: [KIND, KIND] });
  const second = proposal({ ...other("two"), also: [other("one")], says: [KIND, KIND], holds: stored(TAG) });

  it("says each one's own, and never one sentence twice", () => {
    expect(panel(first).shown.words.says).toHaveLength(1);
    expect(panel(second, first).shown.words.says).toEqual([expect.stringMatching(/^The Tag held Events/)]);
  });

  it("asks for the other once, and then names both by the cell and the value", () => {
    const { state, view } = panel(first);
    expect(proposalsBeside(state, view, "one")).toEqual(["two"]);
    expect(tabsNamed(state, view, itemTabs(first, "one")).map((t) => t.name)).toEqual([
      "The Rule's Category: Travel",
      "Recheck Proposal 2",
    ]);
    const both = [
      { type: "asked", id: "two", n: 2, beside: "" } as const,
      { type: "read-shown", id: "two", n: 2, detail: detailOf(second) } as const,
    ].reduce(itemsReducer, state);
    expect(proposalsBeside(both, view, "one")).toEqual([]);
    expect(tabsNamed(both, view, itemTabs(first, "one"))).toEqual([
      { id: "one", name: "The Rule's Category: Travel", on: true },
      { id: "two", name: "The Rule's Tag: Term 1, Events", on: false },
    ]);
  });

  it("asks for nothing beside one that is alone", () => {
    const alone = proposal({ also: [{ id: "three", kind: 1, kindName: "Missing Receipt" }] });
    const { state, view } = panel(alone);
    expect(proposalsBeside(state, view, "one")).toEqual([]);
  });
});

describe("the save that Use sends", () => {
  const KEY = KIOSK.key!;
  const view = octoberView({ lines: [KIOSK] });
  const now = { held: null, page: lineOnPage(view, KEY) };
  const read = linesReducer(linesReducer(noLines, { type: "asked", key: KEY, n: 1, beside: "Meals" }), {
    ...{ type: "read-shown", key: KEY, n: 1, detail: lineDetail(KIOSK) },
  });

  it("is the line's own, of that value alone, and asks for no rule", () => {
    const send = lineSets(read, KEY, now, { category: "Travel" })!;
    expect(send).toEqual({
      path: `/api/lines/${encodeURIComponent(KEY)}/category`,
      body: { category: "Travel", seen: "seen-Meals-" },
      save: {
        ...{ do: "save", id: KEY, what: "Example Kiosk, 03.10.2026, €24.90", month: "2026-10" },
        ...{ set: { category: "Travel" }, again: false },
      },
    });
    // The button goes with the item, so the focus goes to Save.
    const sent = linesReducer(read, { type: "sent", save: { ...send.save, n: 2 }, beside: true });
    expect(sent.focus).toMatchObject({ key: KEY, at: "save" });
    expect(canSet(sent, KEY, null, { category: "Travel" }).inert).toBe(true);
  });

  it("waits while a run is going, before the line is read, and while something else is picked", () => {
    expect(lineSets(read, KEY, { ...now, held: "A run is going." }, { category: "Travel" })).toBeNull();
    expect(lineSets(noLines, KEY, now, { category: "Travel" })).toBeNull();
    const picked = linesReducer(read, { type: "tag", key: KEY, tag: "Events" });
    expect(canSet(picked, KEY, null, { category: "Travel" })).toEqual({
      inert: true,
      why: "Save or cancel what you picked for this bank line first.",
    });
    expect(lineSets(picked, KEY, now, { category: "Travel" })).toBeNull();
  });

  it("isn't sent for what the line has already, which would close nothing, and says what to do", () => {
    const why = "This bank line has that already. Dismiss the item to close it.";
    expect(canSet(read, KEY, null, { category: "Meals" })).toEqual({ inert: true, why });
    expect(canSet(read, KEY, null, { tags: [] }).why).toBe(why);
    expect(canSet(read, KEY, null, { tags: ["Events"] })).toEqual({ inert: false, why: null });
  });

  it("waits for the undo of the line that is open, and says why the line can't be set", () => {
    const saved = [
      { type: "sent", save: { ...lineSets(read, KEY, now, { category: "Travel" })!.save, n: 2 } } as const,
      { type: "answered", n: 2, answer: { end: { is: "done", change: "c1" } } } as const,
      { type: "asked", key: KEY, n: 3, beside: "Travel" } as const,
      { type: "read-shown", key: KEY, n: 3, detail: lineDetail({ ...KIOSK, category: "Travel" }) } as const,
      { type: "undo-sent", key: KEY, n: 4, confirms: false } as const,
      { type: "undo-answered", n: 4, answer: { end: { is: "asks", changed: null } } } as const,
    ].reduce(linesReducer, read);
    expect(canSet(saved, KEY, null, { category: "Meals" })).toEqual({
      ...{ inert: true, why: "Finish or cancel the undo of this bank line first." },
    });
    const unread = linesReducer(read, {
      ...{ type: "read-shown", key: KEY, n: 1 },
      detail: lineDetail(KIOSK, { choices: null, missing: ["The Categories tab is empty."] }),
    });
    expect(canSet(unread, KEY, null, { category: "Travel" }).why).toBe("The Categories tab is empty.");
  });
});
