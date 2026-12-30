// What stands under a bank line's form once its save may be worth a vendor rule (offer-view.ts), on Node: the question and
// its words, when the lines are counted again and when nothing can be taken, what each press sends, and what each answer
// makes of it. How it reaches the page is web-rule-offer.test.tsx's. Made-up data only.

import { describe, expect, it } from "vitest";
import type { OfferTaken, RuleOfferAnswer } from "../src/app/api";
import { sendingReason } from "../src/app/web/clicks";
import { linesReducer, noLines, offerStands } from "../src/app/web/line-form";
import {
  COUNT_AFTER_MS,
  MATCH_FOLD,
  noOffer,
  type OfferAction,
  type OfferedOn,
  offerAsks,
  offerLooks,
  type OfferNow,
  offerReducer,
  offersApart,
  offerSends,
  type OfferState,
  offerStatus,
  offerUndoes,
  offerView,
  pressUnanswered,
  readsAfterPress,
  readsAgain,
  takenAs,
} from "../src/app/web/offer-view";
import { bankLine, lineDetail } from "./helpers/month-items";
import { changedRule, covered, coveredLines, noOfferBecause, offeredRule, offerOf } from "./helpers/rule-offer";

const KEY = "row:Example Kiosk";
const WHAT = "Example Kiosk, 03.10.2026, €24.90";
const ON = { key: KEY, what: WHAT, month: "2026-10", set: { category: "Travel" } };
/** Another line, which the admin goes on to. */
const CAFE = { ...ON, key: "row:Example Cafe", what: "Example Cafe, 04.10.2026, €3.00" };
const NOW: OfferNow = { held: null, stands: true };

const after = (state: OfferState, ...actions: OfferAction[]): OfferState => actions.reduce(offerReducer, state);
const looking = (state = noOffer, on = ON, n = 0) => after(state, { type: "asked", on, n, isAgain: false });
const found = (answer: RuleOfferAnswer, { key } = ON, n = 0, isTyping = false): OfferAction => ({
  ...{ type: "found", key, n, answer, isTyping },
});
/** The state once a line's save is in and its offer is here. */
const opened = (answer: RuleOfferAnswer = offerOf(), on = ON, state = noOffer, n = 0) =>
  after(looking(state, on, n), found(answer, on, n));
const view = (state: OfferState, now: Partial<OfferNow> = {}) => offerView(state, KEY, { ...NOW, ...now });
const question = (state: OfferState, now: Partial<OfferNow> = {}) => view(state, now).question!;
const type = (text: string, field: "bankText" | "vendor" = "bankText"): OfferAction => ({
  ...{ type: "typed", key: KEY, field, text },
});
const status = (state: OfferState, bankLines = noLines) => offerStatus(state, bankLines);
const looks = (state: OfferState) => offerLooks(state, KEY, true);
/** The state once what the fields hold was asked, as question `n`. */
const asked = (state: OfferState, n: number) => after(state, { type: "look-sent", key: KEY, n, of: looks(state)!.of });
const shown = (n: number, answer: RuleOfferAnswer): OfferAction => ({ type: "look-shown", key: KEY, n, answer });
const counted = (state: OfferState, n: number, answer: RuleOfferAnswer) => after(asked(state, n), shown(n, answer));
const sends = (state: OfferState, press: "take" | "stop" = "take", now: Partial<OfferNow> = {}) =>
  offerSends(state, KEY, press, { ...NOW, ...now });
/** The state once a press was sent, as click 10, and answered. */
function pressed(state: OfferState, press: "take" | "stop", ...answered: [number, object] | []): OfferState {
  const send = sends(state, press);
  if (send === null) throw new Error("Nothing to send");
  const going = after(state, { type: "sent", press: { ...send, n: 10 } });
  if (answered.length === 0) return going;
  return after(going, { type: "answered", n: 10, answer: takenAs(send, answered[0], answered[1] as OfferTaken) });
}
const TAKEN: OfferTaken = {
  ...{ saved: true, filled: 2, leftAlone: 0, notFilled: 0, notSure: 0, proposed: 0 },
  says: "2 bank lines are filled as this rule says.",
  change: "c2",
};
const SHORT = offerOf([offeredRule({ bankText: "EXAMPLE", lines: { category: coveredLines(), tag: null } })]);

describe("the question", () => {
  it("is to add a rule, with its two fields, what it gives, and the lines it covers in their groups", () => {
    expect(question(opened())).toMatchObject({
      title: "Add a Rule for This Vendor",
      fields: [
        { label: "Bank Text Starts With", text: "EXAMPLE KIOSK 12", refusal: null },
        { label: "Vendor", text: "Example Kiosk", refusal: null },
      ],
      sides: [],
      gives: "The rule gives payments out the Category Travel.",
      count: "Matches 4 bank lines: 2 filled now, 1 proposed for you to check.",
      groups: [
        {
          heading: "Filled now",
          lines: [
            { what: "Example Kiosk, 05.09.2026, €7.50", note: null },
            { what: "Example Kiosk, 12.09.2026, €7.50", note: null },
          ],
        },
        {
          heading: "Proposed for you to check",
          lines: [{ what: "Example Kiosk, 19.09.2026, €7.50", note: "It holds Meals. The rule gives Travel." }],
        },
      ],
      match: { label: "Already Match, 1", open: false, list: null },
      take: { label: "Add Rule", inert: false },
      again: null,
      why: null,
    });
    expect(question(opened()).says[0]).toMatch(/^This bank line is saved\./);
  });

  it("is to change the one there is, whose bank text and vendor stay", () => {
    expect(question(opened(offerOf([changedRule()])))).toMatchObject({
      title: "Change This Vendor's Rule",
      fields: [],
      gives: "Once changed, the rule gives payments out the Category Travel.",
      take: { label: "Change Rule", inert: false },
    });
    expect(question(opened(offerOf([changedRule()]))).says).toContain("The vendor rule for EXAMPLE KIOSK gives Meals.");
  });

  it("says all the rule gives: each side's Category, and the tags with their months", () => {
    const tags = [
      { tag: "Events", months: "" },
      { tag: "Term 1", months: "Sep, Oct" },
    ];
    const gives = (over: Parameters<typeof offeredRule>[0]) => question(opened(offerOf([offeredRule(over)]))).gives;
    expect(gives({ category: "", tags: tags.slice(0, 1) })).toBe("The rule gives every bank line the tag Events.");
    expect(gives({ creditCategory: "Refunds", tags })).toBe(
      "The rule gives payments out the Category Travel, payments in the Credit Category Refunds and every bank line the tags Events and Term 1 (Sep, Oct).",
    );
  });

  it("shows the first three of a long group, and all of them on a press, each group by itself", () => {
    const five = [1, 2, 3, 4, 5].map((n) => covered("Example Kiosk", { amount: `€${n}.00` }));
    const lines = { category: coveredLines({ filledNow: five, proposed: five, alreadyMatch: five }), tag: null };
    const state = opened(offerOf([offeredRule({ lines })]));
    const long = (s: OfferState) => question(s).groups.map((g) => [g.lines.length, g.all?.label]);
    const closed = [3, "Show All 5"];
    expect(long(state)).toEqual([closed, closed]);
    const all = after(state, { type: "fold", key: KEY, fold: "Filled now" });
    expect(long(all)).toEqual([[5, "Show Fewer"], closed]);
    expect(question(all).groups[0]!.lines.at(-1)!.what).toMatch(/€5\.00$/);
    expect(question(all).match!.open).toBe(false);
    expect(long(after(all, { type: "fold", key: KEY, fold: "Filled now" }))).toEqual([closed, closed]);
  });

  it("shows every line that matches already once they are unfolded", () => {
    const five = [1, 2, 3, 4, 5].map((n) => covered("Example Kiosk", { amount: `€${n}.00` }));
    const lines = { category: coveredLines({ alreadyMatch: five }), tag: null };
    const state = opened(offerOf([offeredRule({ lines })]));
    const { label, open, list } = question(after(state, { type: "fold", key: KEY, fold: MATCH_FOLD })).match!;
    expect([label, open, list!.lines.length]).toEqual(["Already Match, 5", true, 5]);
  });

  it("counts the Category and the Tag each by itself when the rule sets both", () => {
    const lines = {
      category: coveredLines({ filledNow: [covered("Example Kiosk")] }),
      tag: coveredLines({ filledNow: [covered("Example Kiosk", { gives: "Events" })] }),
    };
    const both = question(opened(offerOf([offeredRule({ lines, sets: ["category", "tags"] })])));
    expect(both.count).toBe(
      "Category: Matches 1 bank line: 1 filled now, 0 proposed for you to check. Tag: Matches 1 bank line: 1 filled now, 0 proposed for you to check.",
    );
    expect(both.groups.map((g) => [g.heading, g.lines[0]!.note])).toEqual([
      ["Filled now, by Category", null],
      ["Filled now, by Tag", "It gets Events."],
    ]);
  });

  it("says once that the lines went by their Vendor when all did, and else beside each that did", () => {
    const note = "Matched by the Vendor column";
    const of = (second: string | null) => {
      const filledNow = [covered("Example Kiosk", { note }), covered("Example Kiosk", { note: second })];
      return question(opened(offerOf([offeredRule({ lines: { category: coveredLines({ filledNow }), tag: null } })])));
    };
    expect([of(note).count, of(note).groups[0]!.lines[0]!.note]).toEqual([
      "Matches 2 bank lines: 2 filled now, 0 proposed for you to check. Matched by the Vendor column.",
      null,
    ]);
    expect(of(null).groups[0]!.lines.map((l) => l.note)).toEqual(["Matched by the Vendor column.", null]);
  });

  it("asks which payments the rule is for only when the offer has a side, and counts again at once", () => {
    const says = ["Choose which of them the vendor rule is for."];
    const state = opened(offerOf([offeredRule()], { side: "out", says }));
    expect(question(state).sides.map((s) => [s.label, s.on])).toEqual([
      ["Payments Out", true],
      ["Payments In", false],
    ]);
    expect(question(state).says).toContain(says[0]);
    const other = after(state, { type: "side", key: KEY, side: "in" });
    expect(looks(other)).toEqual({ path: "/api/offers/offer-1/preview", of: '{"side":"in"}', afterMs: 0 });
    expect(question(other).sides.map((s) => s.on)).toEqual([false, true]);
    // The rules may give that side the value already.
    const given = counted(other, 1, { ...offerOf([], { side: "in" }) });
    expect(question(given)).toMatchObject({
      count: "The vendor rules give this already, so there's nothing to add.",
      groups: [],
      // It would be of the payments out.
      gives: null,
      take: { inert: true },
      stop: { inert: true },
    });
  });

  it("isn't there while the line's save is undone, or once the line holds something else", () => {
    expect(view(opened(), { stands: false })).toMatchObject({ question: null, leads: false });
    expect(offerLooks(after(opened(), type("X")), KEY, false)).toBeNull();
    expect(offerView(opened(), "row:Example Cafe", NOW)).toMatchObject({ question: null, quiet: null });
  });

  it("is a quiet line, or nothing, when there is no rule to offer", () => {
    const because = "A turned-off vendor rule covers this bank text. Turn it on in Rules.";
    const quiet = (says: string[]) => ({ question: null, quiet: { says, shows: false }, leads: false, alert: null });
    expect(view(opened(noOfferBecause(because)))).toMatchObject(quiet([because]));
    // It keeps its place under the form, so that nothing below moves.
    expect(view(opened(noOfferBecause()))).toMatchObject(quiet([]));
    expect(status(opened(noOfferBecause(because)))).toBeNull();
    expect(view(after(opened(noOfferBecause(because)), { type: "line-closed", key: KEY })).quiet).toBeNull();
  });
});

describe("an offer that is looked for", () => {
  it("is asked for by what the save set, and not when it only cleared cells", () => {
    const of = (set: OfferedOn["set"]) => offerAsks({ ...ON, set });
    const path = `/api/lines/${encodeURIComponent(KEY)}/offer`;
    expect(of({ category: "Travel" })).toEqual({ path, body: { set: ["category"] } });
    expect(of({ category: "Travel", tags: ["Events"] })!.body).toEqual({ set: ["category", "tag"] });
    expect(of({ category: "", tags: ["Events"] })!.body).toEqual({ set: ["tag"] });
    expect([of({ category: "" }), of({ tags: [] })]).toEqual([null, null]);
  });

  it("says so quietly under the form, holds nothing back, and takes no focus when it comes", () => {
    const wanted = looking();
    expect(view(wanted)).toMatchObject({
      quiet: { says: ["Looking for a vendor rule..."], shows: false },
      ...{ question: null, leads: false, progress: null },
    });
    expect([sendingReason(wanted), status(wanted)]).toEqual([null, null]);
    const here = after(wanted, found(offerOf()));
    expect(view(here)).toMatchObject({ quiet: null, question: {}, focus: null });
    expect(status(here)).toBe(`${WHAT}: A vendor rule is offered.`);
  });

  it("that couldn't be worked out says why, and that the line is saved is said by its save", () => {
    const failed = after(looking(), {
      ...{ type: "not-found", key: KEY, n: 0, message: "Couldn't work it out.", problemId: "p1" },
    });
    expect(view(failed)).toMatchObject({
      quiet: { says: ["Couldn't work it out."], problemId: "p1" },
      question: null,
      alert: null,
    });
    expect(view(failed).alertReport).toBeUndefined();
    // The next save's offer is another question.
    expect(view(looking(failed, ON, 1)).quiet!.problemId).toBeUndefined();
  });

  it("waits on its own line while the admin is on others, each with its own", () => {
    const both = after(
      looking(looking(), CAFE, 1),
      { type: "line-closed", key: KEY },
      found(offerOf([changedRule()]), CAFE, 1),
      found(offerOf()),
    );
    expect(question(both).title).toBe("Add a Rule for This Vendor");
    expect(offerView(both, CAFE.key, NOW).question!.title).toBe("Change This Vendor's Rule");
    // The one that came last is said, on whichever page the admin is, and then what a press did.
    expect(status(both)).toBe(`${WHAT}: A vendor rule is offered.`);
    // Taking the one leaves the other.
    const taken = pressed(both, "take", 200, TAKEN);
    expect(status(taken)).toMatch(/: Added\./);
    expect(status(after(looking(taken, CAFE, 2), found(offerOf(), CAFE, 2)))).toMatch(/^Example Cafe.* offered\.$/);
    expect([view(taken).question, offerView(taken, CAFE.key, NOW).question?.take?.inert]).toEqual([null, false]);
  });

  it("of an earlier save on the line is passed over", () => {
    const twice = looking(looking(), { ...ON, set: { category: "Meals" } }, 1);
    expect(after(twice, found(offerOf()))).toBe(twice);
    expect(after(twice, { type: "not-found", key: KEY, n: 0, message: "Late." })).toBe(twice);
  });

  it("is said beside how a press on another line went, when it came meanwhile", () => {
    const going = pressed(looking(opened(), CAFE, 1), "take");
    const came = after(going, found(offerOf(), CAFE, 1));
    expect(status(came)).toBe("Adding the rule...");
    const done = after(came, { type: "answered", n: 10, answer: takenAs(sends(opened())!, 200, TAKEN) });
    expect(status(done)).toBe(
      `${WHAT}: Added. 2 bank lines are filled as this rule says. ${CAFE.what}: A vendor rule is offered.`,
    );
  });

  it("isn't said once its line holds something else", () => {
    const detail = lineDetail({ ...bankLine({ vendor: "Example Kiosk", category: "" }) });
    const cleared = linesReducer(linesReducer(noLines, { type: "asked", key: KEY, n: 1, beside: "" }), {
      ...{ type: "read-shown", key: KEY, n: 1, detail },
    });
    expect(status(opened(), cleared)).toBeNull();
  });

  it("stays closed while the admin types beside the line, and Show Rule opens it", () => {
    const held = after(looking(), found(offerOf(), ON, 0, true));
    expect(view(held)).toMatchObject({
      ...{ question: null, quiet: { says: ["A vendor rule is offered."], shows: true }, leads: false },
    });
    expect(sends(held)).toBeNull();
    const shows = after(held, { type: "shown", key: KEY });
    expect(view(shows)).toMatchObject({ quiet: null, question: {}, focus: { at: "title" } });
    // Opening the line again is a press too.
    expect(view(after(held, { type: "line-opened", key: KEY })).question).not.toBeNull();
  });
});

describe("typing", () => {
  it("counts again 300 ms after it stops, and nothing can be taken until that count is here", () => {
    const typed = after(opened(), type("EXAMPLE"));
    expect(COUNT_AFTER_MS).toBe(300);
    expect(looks(typed)).toEqual({
      path: "/api/offers/offer-1/preview",
      of: '{"bankText":"EXAMPLE"}',
      afterMs: COUNT_AFTER_MS,
    });
    for (const waiting of [typed, asked(typed, 1)]) {
      expect(question(waiting)).toMatchObject({
        count: "Counting the bank lines...",
        isOld: true,
        take: { inert: true },
        stop: { inert: true },
        // The count says it, so that no line comes and goes between the buttons and the bank lines.
        why: null,
      });
      expect([sends(waiting), sends(waiting, "stop")]).toEqual([null, null]);
    }
    expect(looks(asked(typed, 1))).toBeNull();
    const done = counted(typed, 1, SHORT);
    expect(question(done)).toMatchObject({
      count: "Matches 0 bank lines: 0 filled now, 0 proposed for you to check.",
      isOld: false,
      take: { inert: false },
    });
    expect(sends(done)!.send).toEqual({ path: "/api/offers/offer-1/take", body: { bankText: "EXAMPLE", rule: 0 } });
  });

  it("never shows an older answer over a newer one, nor one for other fields as theirs", () => {
    const first = asked(after(opened(), type("EXAMPLE")), 1);
    const second = asked(after(first, type("EXAMPLE K")), 2);
    expect(after(second, shown(1, SHORT))).toBe(second);
    const newest = after(second, shown(2, offerOf()), shown(1, SHORT));
    expect(question(newest).count).toMatch(/^Matches 4 /);
    // The answer came after another letter.
    const late = after(first, type("EXAMPLE KI"), shown(1, SHORT));
    expect([question(late).take!.inert, looks(late)!.of]).toEqual([true, '{"bankText":"EXAMPLE KI"}']);
  });

  it("asks nothing for spaces around the text, nor once it is as it was", () => {
    expect(looks(after(opened(), type("EXAMPLE KIOSK 12 ")))).toBeNull();
    expect(looks(after(opened(), type("EXAMPLE"), type("EXAMPLE KIOSK 12")))).toBeNull();
    expect(looks(after(opened(), type("Kiosk", "vendor")))!.of).toBe('{"vendor":"Kiosk"}');
  });

  it("says why a field can't be saved beside it, and the rest by the button", () => {
    const refused = (field: string | null) => {
      const refusals = [{ field, sentence: "A rule already has this bank text." }];
      const lines = { category: null, tag: null };
      return question(counted(after(opened(), type("OTHER")), 1, offerOf([offeredRule({ refusals, lines })])));
    };
    expect(refused("Bank text starts with")).toMatchObject({
      fields: [{ refusal: "A rule already has this bank text." }, { refusal: null }],
      count: "",
      take: { inert: true },
      stop: { inert: false },
      why: "Put right what is said beside the field first.",
    });
    expect(refused("Category")).toMatchObject({
      fields: [{ refusal: null }, { refusal: null }],
      why: "A rule already has this bank text.",
    });
  });

  it("that couldn't be counted says why, and Try Again asks once more", () => {
    const failed = after(asked(after(opened(), type("X")), 1), {
      ...{ type: "look-failed", key: KEY, n: 1, message: "Not running.", ended: false },
    });
    expect(question(failed)).toMatchObject({ failure: "Not running.", count: "", take: { inert: true }, why: null });
    expect(looks(failed)).toBeNull();
    const again = after(failed, { type: "look-again", key: KEY });
    // Its button goes meanwhile.
    expect([looks(again)!.of, view(again).focus!.at]).toEqual(['{"bankText":"X"}', "title"]);
  });

  it("in an offer that has ended says so, with Read Again in place of the choices, and keeps what was typed", () => {
    const message = "The offer has ended. Read Again to see the bank lines as they are now.";
    const over = after(asked(after(opened(), type("X")), 1), {
      ...{ type: "look-failed", key: KEY, n: 1, message, ended: true },
    });
    expect(view(over)).toMatchObject({ alert: message, ended: 1, leads: true });
    expect(question(over)).toMatchObject({
      fields: [{ text: "X" }, {}],
      locked: true,
      count: "",
      groups: [],
      match: null,
      take: null,
      stop: null,
      again: { inert: false, leads: true },
      skip: { inert: false },
    });
    expect([looks(over), sends(over)]).toEqual([null, null]);
    // It only reads, so a run doesn't hold it back.
    expect(question(over, { held: "A run is going." })).toMatchObject({ again: { inert: false }, why: null });
  });
});

describe("the presses", () => {
  it("wait while something holds the app back, and Skip doesn't", () => {
    const held = { held: "A run is going." };
    expect(question(opened(), held)).toMatchObject({
      take: { inert: true },
      stop: { inert: true },
      skip: { inert: false },
      why: "Add Rule is unavailable. A run is going.",
    });
    expect(sends(opened(), "take", held)).toBeNull();
  });

  it("Skip sends nothing, and the focus goes back to Save", () => {
    const skipped = after(opened(), { type: "skipped", key: KEY });
    expect(view(skipped)).toMatchObject({ question: null, leads: false, focus: { at: "save" } });
    expect(status(skipped)).toBeNull();
  });

  it("a rule that is taken says what the server says, and can be undone; the question is gone", () => {
    const going = pressed(opened(), "take");
    expect(view(going)).toMatchObject({ progress: "Adding the rule...", question: { locked: true, why: null } });
    expect(status(going)).toBe("Adding the rule...");
    const done = pressed(opened(), "take", 200, TAKEN);
    expect(view(done)).toMatchObject({
      question: null,
      result: "Added. 2 bank lines are filled as this rule says.",
      undo: { inert: false },
      finish: null,
      ended: 10,
    });
    expect(status(done)).toBe(`${WHAT}: Added. 2 bank lines are filled as this rule says.`);
    expect(offerUndoes(done, KEY, null)).toEqual({
      send: { path: "/api/undo/changes/c2", body: null },
      confirms: false,
    });
    expect(offerUndoes(done, KEY, "A run is going.")).toBeNull();
    const change = pressed(opened(offerOf([changedRule()])), "take", 200, { ...TAKEN, says: null });
    expect(view(change).result).toBe("Changed. New bank lines follow the rule.");
  });

  it.each([
    ["a proposal", { missed: "The proposals couldn't be added. Try again to finish." }],
    [
      "a line that wasn't filled",
      { notFilled: 1, says: "1 bank line couldn't be filled. Try again to finish the rest." },
    ],
    ["a line nobody knows of", { notSure: 1, says: "It isn't known. Try again to finish the rest." }],
  ])("a rule that is in without %s offers Try Again, which sends the same request, and its undo", (_what, over) => {
    const missed = pressed(counted(after(opened(), type("EXAMPLE")), 1, SHORT), "take", 200, { ...TAKEN, ...over });
    expect(view(missed)).toMatchObject({
      question: null,
      result: null,
      finish: { inert: false },
      undo: {},
      leads: true,
    });
    expect(view(missed).alert).toMatch(/^Added\. .*Try again to finish/);
    const again = sends(missed)!;
    expect(again.send).toEqual({ path: "/api/offers/offer-1/take", body: { bankText: "EXAMPLE", rule: 0 } });
    expect(view(missed, { held: "A run is going." }).why).toBe(
      "Try Again and Undo Rule are unavailable. A run is going.",
    );
    // While it goes, its button stays, and the question for a rule that is in doesn't come back.
    expect(view(after(missed, { type: "sent", press: { ...again, n: 11 } }))).toMatchObject({
      ...{ progress: "Adding the rule...", question: null, finish: { inert: true }, undo: { inert: true } },
    });
    // Refused for a run, it still is what is left to do, and closing the line doesn't lose it.
    const refused = after(
      missed,
      { type: "sent", press: { ...again, n: 11 } },
      { type: "answered", n: 11, answer: takenAs(again, 409, { error: "A run is going.", runGoing: true }) },
      { type: "months-read", free: true },
      { type: "line-closed", key: KEY },
    );
    expect(view(refused)).toMatchObject({ alert: "A run is going.", finish: { inert: false }, question: null });
    expect(offerUndoes(refused, KEY, null)!.send.path).toBe("/api/undo/changes/c2");
    const finished = after(
      refused,
      { type: "sent", press: { ...sends(refused)!, n: 12 } },
      { type: "answered", n: 12, answer: takenAs(again, 200, TAKEN) },
    );
    expect(view(finished)).toMatchObject({ alert: null, finish: null, question: null, undo: {} });
  });

  it("that failed, or stopped half way, name the problem to report, and a refusal none", () => {
    const failed = pressed(opened(), "take", 502, { error: "Google can't be reached.", problemId: "p1" });
    expect(view(failed)).toMatchObject({ alert: "Google can't be reached.", alertReport: "p1" });
    const stopped = pressed(opened(), "stop", 502, { error: "Google can't be reached.", problemId: "p2" });
    expect(view(stopped).alertReport).toBe("p2");
    const missed = pressed(opened(), "take", 200, { ...TAKEN, missed: "Try again to finish.", problemId: "p3" });
    expect(view(missed).alertReport).toBe("p3");
    // At the top of the page too, once the line is closed.
    const apart = offersApart(after(missed, { type: "page-shown", page: null }), { month: "2026-10", opened: [] });
    expect(apart).toMatchObject([{ alertReport: "p3" }]);
    const refused = pressed(opened(), "take", 409, { error: "The rules changed." });
    expect(view(refused).alertReport).toBeUndefined();
    expect(view(after(missed, { type: "sent", press: { ...sends(missed)!, n: 11 } })).alertReport).toBeUndefined();
  });

  describe("a rule that is in without all that goes with it", () => {
    const CANT = /^The rule is saved, but some of its bank lines .* undo the rule\.$/;
    const missed = pressed(opened(), "take", 200, { ...TAKEN, missed: "Try again to finish." });
    const retried = (state: OfferState, status: number) => {
      const again = sends(state)!;
      const answer = takenAs(again, status, { error: "Read Again." });
      return after(state, { type: "sent", press: { ...again, n: 11 } }, { type: "answered", n: 11, answer });
    };

    it.each([410, 409])(
      "says so once Try Again is answered %i, keeps its undo, and offers nothing that can't help",
      (s) => {
        const over = retried(missed, s);
        expect(view(over)).toMatchObject({
          ...{ alert: expect.stringMatching(CANT), finish: null, question: null, undo: { inert: false }, ended: 11 },
        });
        expect([sends(over), offerUndoes(over, KEY, null)!.send.path]).toEqual([null, "/api/undo/changes/c2"]);
        // Nothing is left to finish, so it goes with its line.
        expect(view(after(over, { type: "line-closed", key: KEY })).alert).toBeNull();
      },
    );

    it("can be finished after another line got its offer: the server keeps one for each", () => {
      const other = opened(offerOf(), CAFE, missed, 12);
      expect(view(other)).toMatchObject({ finish: { inert: false }, undo: { inert: false } });
      expect(sends(other)!.send).toEqual(sends(missed)!.send);
    });

    it("can't be once the line's next save got one, which it says beside that", () => {
      const wanted = looking(missed, ON, 12);
      expect(view(wanted)).toMatchObject({ finish: { inert: false }, quiet: null });
      expect(view(after(wanted, found(offerOf(), ON, 12)))).toMatchObject({
        ...{ alert: expect.stringMatching(CANT), finish: null, undo: { inert: false } },
        question: { take: { inert: false } },
      });
    });

    describe("and is sent again while the line's next save gets one", () => {
      const again = sends(missed)!;
      const going = after(looking(missed, ON, 12), { type: "sent", press: { ...again, n: 13 } });
      const newer = found(offerOf([changedRule()], { id: "offer-2" }), ON, 12);
      const ends = (status: number, body: object): OfferAction => ({
        ...{ type: "answered", n: 13, answer: takenAs(again, status, body as OfferTaken) },
      });
      const NEWER = { question: { title: "Change This Vendor's Rule", take: { inert: false } } };

      it("still holds the other clicks back until it is answered", () => {
        const came = after(going, newer);
        expect(sendingReason(came)).not.toBeNull();
        expect(view(came)).toMatchObject({ progress: "Adding the rule...", question: null });
      });

      it("is finished, and the newer offer stays as it is, also when it has a second rule", () => {
        expect(view(after(going, newer, ends(200, TAKEN)))).toMatchObject({
          ...NEWER,
          ...{ result: expect.stringMatching(/^Added\./), undo: { inert: false } },
        });
        const two = found(offerOf([changedRule(), changedRule()], { id: "offer-2" }), ON, 12);
        expect(question(after(going, two, ends(200, TAKEN))).take).not.toBeNull();
      });

      it.each([
        ["half done", 200, { ...TAKEN, missed: "Try again to finish." }],
        ["refused for a run", 409, { error: "A run is going.", runGoing: true }],
        ["refused since it has ended", 410, { error: "Ended." }],
      ])("%s can't be finished any more, and the newer offer is there", (_what, status, body) => {
        const over = after(going, newer, ends(status, body));
        expect(view(over)).toMatchObject({ ...NEWER, alert: expect.stringMatching(CANT), finish: null, undo: {} });
        expect(offerUndoes(over, KEY, null)!.send.path).toBe("/api/undo/changes/c2");
      });

      it("refused before the newer one is here leaves that on its way", () => {
        const refused = after(going, ends(410, { error: "Ended." }));
        expect(view(refused)).toMatchObject({ quiet: { says: ["Looking for a vendor rule..."] }, finish: null });
        expect(view(after(refused, newer))).toMatchObject(NEWER);
      });

      it("the newer one stays too when the rule is being undone meanwhile", () => {
        const done: OfferAction = {
          ...{ type: "undo-answered", n: 13 },
          answer: { end: { is: "undone", done: { summary: "Undid 1 change", undone: [], kept: [], missed: [] } } },
        };
        const undoing = after(looking(missed, ON, 12), { type: "undo-sent", key: KEY, n: 13, confirms: true });
        for (const undone of [after(undoing, newer, done), after(undoing, done, newer)]) {
          expect(view(undone)).toMatchObject({ ...NEWER, result: "Undid 1 change.", undo: null });
        }
      });
    });
  });

  it("stopping offers says for which bank text", () => {
    const stopped = pressed(opened(), "stop", 200, { saved: true, change: "c3" });
    expect(view(stopped)).toMatchObject({
      question: null,
      result: "Saved. No rule is offered again for bank text that starts with EXAMPLE KIOSK 12.",
      undo: {},
    });
    expect(view(pressed(opened(), "stop", 200, { saved: true })).undo).toBeNull();
  });

  it("two rules come one after the other", () => {
    const two = opened(offerOf([changedRule(), changedRule({ says: ["The second rule."], sets: ["tags"] })]));
    expect(question(two).says).not.toContain("The second rule.");
    const second = after(two, { type: "skipped", key: KEY });
    expect(question(second).says).toContain("The second rule.");
    expect(view(second).focus!.at).toBe("title");
    expect(sends(second)!.send.body).toEqual({ rule: 1 });
    // Taking the second leaves none, and taking the first ends the offer, so the second is read again.
    expect(view(pressed(second, "take", 200, TAKEN)).question).toBeNull();
    const first = pressed(two, "take", 200, TAKEN);
    expect(view(first)).toMatchObject({ result: expect.stringMatching(/^Changed\./), undo: {}, alert: null });
    expect(question(first)).toMatchObject({ take: null, stop: null, count: "", again: { leads: true } });
    expect(question(first).says.at(-1)).toMatch(/one more rule .* Read Again/);
    expect(view(after(first, { type: "skipped", key: KEY }))).toMatchObject({
      ...{ question: null, result: expect.stringMatching(/^Changed\./), undo: {} },
    });
  });

  it.each([
    [409, { error: "The rules changed." }, { alert: "The rules changed.", again: { leads: false }, take: {} }],
    [410, { error: "The offer has ended." }, { alert: "The offer has ended.", again: { leads: true }, take: null }],
    [409, { error: "A run is going.", runGoing: true }, { alert: "A run is going.", again: null, take: {} }],
    [422, { error: "Settings need fixing." }, { alert: "Settings need fixing.", again: null, take: {} }],
    [502, { error: "Part of it may be saved." }, { alert: "Part of it may be saved.", again: null, take: {} }],
  ])("a refusal of %i says what the server says: %o", (status, body, { alert, again, take }) => {
    const refused = pressed(opened(), "take", status, body);
    expect(view(refused)).toMatchObject({ alert, ended: 10, question: { again, take } });
    expect(sends(refused) === null).toBe(status === 410);
  });

  it("a refusal beside its field is said there alone, until something else is typed", () => {
    const refusals = [{ field: "Vendor", sentence: "Fill in Vendor." }];
    const refused = pressed(opened(), "take", 422, { error: "Fill in Vendor.", refusals });
    expect(view(refused)).toMatchObject({ alert: null, question: { fields: [{}, { refusal: "Fill in Vendor." }] } });
    expect(question(after(refused, type("Kiosk", "vendor"))).fields[1]!.refusal).toBeNull();
  });

  it("with no answer may have been carried out, so the same request finds out", () => {
    const unknown = after(pressed(opened(), "take"), { type: "answered", n: 10, answer: pressUnanswered });
    expect(view(unknown).alert).toMatch(/it isn't known whether this was saved/);
    expect(sends(unknown)!.send).toEqual(sends(opened())!.send);
  });

  it("the undo takes the question's place while it is open, and ends the offer once it is done", () => {
    const done = pressed(opened(offerOf([changedRule(), changedRule()])), "take", 200, TAKEN);
    const preview = { entry: null, undo: [], kept: [], confirm: "Undo Change", nothing: null, digest: "d" };
    const asks = after(
      done,
      { type: "undo-sent", key: KEY, n: 11, confirms: false },
      { type: "undo-answered", n: 11, answer: { end: { is: "asks", changed: null }, preview } },
    );
    expect(view(asks)).toMatchObject({ question: null, step: { confirm: "Undo Change" }, leads: true });
    expect(view(after(asks, { type: "undo-cancelled", key: KEY }))).toMatchObject({
      result: expect.stringMatching(/^Changed\./),
      question: {},
      focus: { at: "undo" },
    });
    expect(offerUndoes(asks, KEY, null)!.send.body).toEqual({ digest: "d" });
    const undone = after(
      asks,
      { type: "undo-sent", key: KEY, n: 12, confirms: true },
      {
        ...{ type: "undo-answered", n: 12 },
        answer: { end: { is: "undone", done: { summary: "Undid 1 change", undone: [], kept: [], missed: [] } } },
      },
    );
    expect(view(undone)).toMatchObject({ result: "Undid 1 change.", question: null, undo: null, leads: false });
  });

  it("what became of one is told at the top of the page once its line is closed, but not the question", () => {
    const at = { month: "2026-10", opened: [] };
    expect(offersApart(opened(), at)).toEqual([]);
    const done = pressed(opened(), "take", 200, TAKEN);
    expect(offersApart(done, at)).toMatchObject([{ id: KEY, what: WHAT, result: expect.stringMatching(/^Added\./) }]);
    expect(offersApart(done, { ...at, opened: [KEY] })).toEqual([]);
    expect(offersApart(after(done, { type: "line-closed", key: KEY }), at)).toEqual([]);
  });
});

describe("Read Again", () => {
  const over = pressed(opened(), "take", 410, { error: "Ended." });
  /** The state once Read Again was pressed, as question 11. */
  const asks = (state: OfferState) =>
    after(state, { type: "asked", on: readsAgain(state, KEY, NOW)!, n: 11, isAgain: true });
  const again = (state: OfferState, answer: RuleOfferAnswer) => after(asks(state), found(answer, ON, 11));

  it("asks for the line's offer anew, and keeps what was typed in the old one", () => {
    expect([readsAgain(over, KEY, NOW), readsAgain(opened(), KEY, NOW)]).toEqual([ON, null]);
    const typed = after(asked(after(opened(), type("EXAMPLE")), 1), {
      ...{ type: "look-failed", key: KEY, n: 1, message: "Ended.", ended: true },
    });
    // The question stays meanwhile, and nothing in it can be pressed.
    expect(view(asks(typed))).toMatchObject({
      ...{ progress: "Looking for a vendor rule...", alert: null },
      question: { again: { inert: true }, skip: { inert: true }, locked: true },
    });
    const fresh = again(typed, offerOf());
    // Only when the button that had it is gone: the admin may be typing elsewhere by now.
    expect(view(fresh)).toMatchObject({ alert: null, result: null, focus: { at: "title", ifLost: true } });
    expect(question(fresh)).toMatchObject({ fields: [{ text: "EXAMPLE" }, {}], take: { inert: true } });
    expect(looks(fresh)!.of).toBe('{"bankText":"EXAMPLE"}');
  });

  it("says so when there is no rule to offer any more", () => {
    expect(view(again(over, noOfferBecause()))).toMatchObject({
      ...{ question: null, alert: null, focus: { at: "save", ifLost: true } },
      quiet: { says: ["There's no rule to offer now."] },
    });
    expect(view(again(over, noOfferBecause("The rules need fixing."))).quiet!.says).toEqual(["The rules need fixing."]);
  });

  it("tells a screen reader that it looks, and what came of it", () => {
    const says = (words: string) => `${WHAT}: ${words}`;
    expect(status(asks(over))).toBe(says("Looking for a vendor rule..."));
    expect(status(again(over, offerOf()))).toBe(says("A vendor rule is offered."));
    expect(status(again(over, noOfferBecause()))).toBe(says("There's no rule to offer now."));
    // An alert says why it failed.
    expect(status(after(asks(over), { type: "not-found", key: KEY, n: 11, message: "Off." }))).toBeNull();
    // The next save's offer is looked for without a word.
    expect(status(looking(again(over, noOfferBecause()), ON, 12))).toBeNull();
  });

  it("for the second of two rules keeps what the first did, with its undo, however it is answered", () => {
    const DONE = { result: expect.stringMatching(/^Changed\./), undo: { inert: false } };
    const first = pressed(opened(offerOf([changedRule(), changedRule()])), "take", 200, TAKEN);
    const second = again(first, offerOf([changedRule()]));
    expect(view(asks(first))).toMatchObject(DONE);
    expect(view(second)).toMatchObject({ ...DONE, question: { take: { inert: false } } });
    expect(view(again(first, noOfferBecause()))).toMatchObject({ ...DONE, question: null });
    // An offer that ends beside it says so too.
    const ended = after(
      second,
      { type: "look-sent", key: KEY, n: 12, of: "{}" },
      { type: "look-failed", key: KEY, n: 12, message: "Ended.", ended: true },
    );
    expect(view(ended)).toMatchObject({ ...DONE, alert: "Ended.", ended: 12 });
  });

  it("that brings nothing says why, and is still there", () => {
    const failed = after(asks(over), {
      ...{ type: "not-found", key: KEY, n: 11, message: "Couldn't work it out.", problemId: "p1" },
    });
    expect(view(failed)).toMatchObject({
      alert: "Couldn't work it out.",
      alertReport: "p1",
      question: { again: { inert: false, leads: true } },
    });
  });

  it("that brought nothing is no longer told once a rule is taken, which has a problem of its own", () => {
    const changed = pressed(opened(), "take", 409, { error: "The rules changed." });
    const failed = after(asks(changed), {
      ...{ type: "not-found", key: KEY, n: 11, message: "Couldn't work it out.", problemId: "p1" },
    });
    expect(view(failed)).toMatchObject({ alert: "Couldn't work it out.", alertReport: "p1" });
    const press = sends(failed)!;
    const going = after(failed, { type: "sent", press: { ...press, n: 12 } });
    expect(view(going)).toMatchObject({ alert: null, progress: "Adding the rule..." });
    const answer = takenAs(press, 502, { error: "Part of it may be saved.", problemId: "p2" });
    const over = after(going, { type: "answered", n: 12, answer });
    expect(view(over)).toMatchObject({ alert: "Part of it may be saved.", alertReport: "p2" });
  });

  it("puts right a rule or a line that changed since, and says no more that it did", () => {
    const changed = pressed(opened(), "take", 409, { error: "The rules changed." });
    expect(view(again(changed, offerOf()))).toMatchObject({ alert: null, question: { again: null, take: {} } });
  });
});

describe("the line an offer is of", () => {
  const LINE = bankLine({ vendor: "Example Kiosk", category: "Travel" });
  const read = (category: string, tags: string[] = []) =>
    linesReducer(linesReducer(noLines, { type: "asked", key: KEY, n: 1, beside: "" }), {
      ...{ type: "read-shown", key: KEY, n: 1 },
      detail: lineDetail({ ...LINE, category }, { tags }),
    });

  it("keeps it while it holds what was set", () => {
    const set = { category: "Travel", tags: ["Events"] };
    expect(offerStands(noLines, KEY, set)).toBe(true);
    expect(offerStands(read("Travel", ["Events"]), KEY, set)).toBe(true);
    expect(offerStands(read("Meals", ["Events"]), KEY, set)).toBe(false);
    expect(offerStands(read("Travel"), KEY, set)).toBe(false);
  });
});

describe("what is read again after an answer", () => {
  const press = sends(opened())!;
  const stop = sends(opened(), "stop")!;
  it.each([
    ["taken", readsAfterPress(press, takenAs(press, 200, TAKEN)), ["line", "months"]],
    ["half taken", readsAfterPress(press, takenAs(press, 200, { ...TAKEN, missed: "Half." })), ["line", "months"]],
    ["stopped", readsAfterPress(stop, takenAs(stop, 200, { saved: true })), []],
    ["changed since", readsAfterPress(press, takenAs(press, 409, { error: "" })), ["line", "months", "lock"]],
    ["ended", readsAfterPress(press, takenAs(press, 410, { error: "" })), ["lock"]],
    ["can't be saved", readsAfterPress(press, takenAs(press, 422, { error: "" })), ["lock"]],
    ["may be saved", readsAfterPress(press, takenAs(press, 502, { error: "" })), ["line", "months", "lock"]],
  ])("%s", (_what, reads, want) => {
    expect(Object.entries(reads).flatMap(([what, isRead]) => (isRead ? [what] : []))).toEqual(want);
  });
});
