// What an opened item shows of what can be done with it, what a press sends, and what each answer leaves on the screen.
// And the month's closed items under it. Pure, on Node. Made-up data only.

import { describe, expect, it } from "vitest";
import type { ClosedItemView, ItemDetail, ItemRefused, ItemView, UndoPreview } from "../src/app/api";
import { sendingReason } from "../src/app/web/clicks";
import { type ClosedRead, closedOpened, closedView, notRead } from "../src/app/web/closed-view";
import {
  answerOf,
  asRead,
  differs,
  heldReason,
  itemsApart,
  itemPanel,
  itemSends,
  type ItemsAction,
  itemsReducer,
  type ItemsState,
  itemsStatus,
  itemTakesLong,
  justReopened,
  noItems,
  onPage,
  type Pressed,
  readsAfter,
  unanswered,
} from "../src/app/web/item-panel";
import { closedBy, monthScreen } from "../src/app/web/month-press";
import { monthPage, openedOn, pageAtFirst, pageReducer, type PageState, showOn } from "../src/app/web/month-view";
import { bankLine, closedItem, detailOf, item, octoberView, onLine } from "./helpers/month-items";

const [ASK, WAITING] = ["Ask Someone", "Waiting for the Vendor"];
const PROPOSAL = item({
  id: "one",
  kind: 9,
  kindName: "Recheck Proposal",
  about: "row",
  what: "Example Books",
  where: "Tab",
});
const DISMISSED = closedItem({ id: "one", what: "Example Books" });
const CLOSED = closedItem({ id: "one", state: "closed", how: "Filed in a run", because: "", closedBy: "A run" });
const PREVIEW: UndoPreview = {
  entry: null,
  undo: [{ what: "Filed the receipt for Example Books", effect: "Clears Receipt" }],
  kept: [{ what: "Marked Example Kiosk", because: "Changed by hand" }],
  confirm: "Undo Change",
  nothing: null,
  digest: "digest-1",
};
const WORDS = { says: ["As the page has it."], facts: [{ term: "Label", texts: ["None"] }] };

const after = (state: ItemsState, ...actions: ItemsAction[]): ItemsState => actions.reduce(itemsReducer, state);
/** The state once the item was opened and its answer came. */
const opened = (detail: ItemDetail, from = noItems, n = 1): ItemsState =>
  after(from, { type: "asked", id: "one", n, beside: "" }, { type: "read-shown", id: "one", n, detail });
const shown = (state: ItemsState, held: string | null = null, on: "open" | "closed" = "open") =>
  itemPanel(state, { on, id: "one", words: WORDS }, { held, page: null });
/** The state once the press was sent, as click 10. */
function press(state: ItemsState, pressed: Pressed): ItemsState {
  const send = itemSends(state, "one", pressed, FREE);
  if (send === null) throw new Error("Nothing to send");
  return after(state, { type: "sent", click: { ...send.click, n: 10 } });
}
const answer = (state: ItemsState, status: number, body: Parameters<typeof answerOf>[1]) =>
  after(state, { type: "answered", n: 10, answer: answerOf(status, body) });
const CONFIRM: Pressed = { do: "confirm" };
const FREE = { held: null, page: null };

const OPEN = opened(detailOf(PROPOSAL, { dismiss: true }));
const reasoned = after(
  OPEN,
  { type: "step-opened", id: "one", do: "dismiss" },
  { type: "typed", id: "one", because: "It's right" },
);
const asked = (detail: ItemDetail) => after(opened(detail), { type: "step-opened", id: "one", do: "reopen" });
const looked = answer(press(asked(detailOf(CLOSED)), { do: "look" }), 409, { error: "Here is what.", undo: PREVIEW });

describe("an opened item", () => {
  it("is what the page says until its answer comes, and then has what the server offers and nothing else", () => {
    const asking = after(noItems, { type: "asked", id: "one", n: 1, beside: "" });
    expect(shown(asking)).toMatchObject({
      words: WORDS,
      reading: expect.stringContaining("..."),
      labels: null,
      opens: [],
    });

    expect(shown(OPEN)).toMatchObject({
      reading: null,
      inert: false,
      unavailable: null,
      // The labels say which one it has.
      words: { says: WORDS.says, facts: [] },
      labels: [
        { label: ASK, on: false },
        { label: WAITING, on: false },
        { label: "No Label", value: "", on: true },
      ],
      opens: [{ do: "dismiss", label: "Dismiss..." }],
    });
    expect(shown(opened(detailOf(PROPOSAL))).opens).toEqual([]);
    expect(shown(opened(detailOf(PROPOSAL, { label: false })))).toMatchObject({ labels: null, words: WORDS });
    expect(shown(opened(detailOf(DISMISSED)), null, "closed")).toMatchObject({
      labels: null,
      opens: [{ do: "reopen", label: "Reopen..." }],
    });
  });

  it("keeps a label that Settings no longer have among the choices", () => {
    const { labels } = shown(opened(detailOf({ ...PROPOSAL, label: "An old one" })));
    expect(labels!.map((l) => [l.value, l.on])).toEqual([
      ["An old one", true],
      [ASK, false],
      [WAITING, false],
      ["", false],
    ]);
  });

  it("says why it couldn't be read, and passes a late answer over", () => {
    const failed = after(
      noItems,
      { type: "asked", id: "one", n: 1, beside: "" },
      { type: "asked", id: "one", n: 2, beside: "" },
      { type: "read-shown", id: "one", n: 1, detail: detailOf(PROPOSAL) },
      { type: "read-failed", id: "one", n: 2, message: "Couldn't read it." },
    );
    expect(shown(failed)).toMatchObject({ problem: "Couldn't read it.", reading: null, labels: null });
    expect(shown(opened(detailOf(PROPOSAL), failed, 3)).problem).toBeNull();
  });

  it("says in its own words how it ended, where the page still has it among the open ones", () => {
    const { words, opens } = shown(opened(detailOf(DISMISSED)));
    expect(words.facts.map((f) => [f.term, ...f.texts])).toEqual([
      ["What It Was", "Recheck Proposal"],
      ["Dismissed On", "15.11.2026 at 08:40"],
      ["By", "The admin"],
      ["Why", "The vendor is right"],
    ]);
    expect(opens.map((o) => o.do)).toEqual(["reopen"]);
  });
});

describe("while nothing can be done", () => {
  it.each([
    [{ disabled: false, reason: null }, false, null],
    [{ disabled: true, reason: "A run is going: Filing." }, false, "A run is going: Filing."],
    [{ disabled: true, reason: null }, false, "A run is going."],
    [{ disabled: false, reason: null }, true, "The app is still undoing a change."],
  ])("is told from the lock and an undo: %o", (start, undoing, reason) => {
    expect(heldReason({ label: "Start", ...start }, undoing, null)).toBe(reason);
  });

  it("is short for a run that the banner tells of already", () => {
    const banner = "A run is going on another Mac: Filing, started by Support.";
    expect(heldReason({ label: "Start", disabled: true, reason: banner }, false, banner)).toBe("A run is going.");
    const settings = "Signer: Fill in its Value.";
    expect(heldReason({ label: "Start", disabled: true, reason: settings }, false, null)).toBe(settings);
  });

  it("names each button and says why, and sends nothing", () => {
    const held = "Settings need fixing.";
    expect(shown(OPEN, held)).toMatchObject({
      inert: true,
      unavailable: "Label and Dismiss are unavailable. Settings need fixing.",
    });
    expect(shown(opened(detailOf(DISMISSED)), held).unavailable).toBe("Reopen is unavailable. Settings need fixing.");
    // With no tool spreadsheet to keep a label in, the server offers none.
    expect(shown(opened(detailOf(PROPOSAL, { label: false })), held).unavailable).toMatch(/^Label is unavailable\./);
    expect(itemSends(OPEN, "one", { do: "label", label: ASK }, { held, page: null })).toBeNull();
    expect(itemSends(reasoned, "one", CONFIRM, { held, page: null })).toBeNull();
  });

  it("is said of every other item while a click is on its way, and of an undo", () => {
    const two = after(
      press(OPEN, { do: "label", label: ASK }),
      { type: "asked", id: "two", n: 11, beside: "" },
      { type: "read-shown", id: "two", n: 11, detail: detailOf({ ...PROPOSAL, id: "two" }) },
    );
    const other = itemPanel(two, { on: "open", id: "two", words: WORDS }, { held: null, page: null });
    expect(other).toMatchObject({
      inert: true,
      unavailable: expect.stringMatching(/^Label is unavailable\. The app is/),
    });
    expect(itemSends(two, "two", { do: "label", label: ASK }, FREE)).toBeNull();
    expect([sendingReason(two), sendingReason(OPEN)]).toEqual([expect.stringContaining("still busy"), null]);
  });
});

describe("a label", () => {
  it("is sent with what the screen showed, once, and never the one it has", () => {
    const send = itemSends(OPEN, "one", { do: "label", label: ASK }, FREE);
    expect(send).toMatchObject({ path: "/api/items/one/label", body: { label: ASK, seen: "seen-1" } });
    expect(itemSends(OPEN, "one", { do: "label", label: "" }, FREE)).toBeNull();
    const going = press(OPEN, { do: "label", label: ASK });
    expect(itemSends(going, "one", { do: "label", label: WAITING }, FREE)).toBeNull();
    expect(shown(going)).toMatchObject({ progress: "Saving the label...", inert: true, unavailable: null });
    expect(itemsStatus(going)).toBe("Saving the label...");
    // What holds back everything else then is this same click.
    expect(shown(going, sendingReason(going)).unavailable).toBeNull();
  });

  it("says what it is once it is saved, and that it is off", () => {
    const saved = answer(press(OPEN, { do: "label", label: ASK }), 200, { saved: true });
    expect(shown(saved)).toMatchObject({ result: `Saved. Its label is ${ASK} now.`, progress: null, alert: null });
    expect(itemsStatus(saved)).toBe(`Example Books: Saved. Its label is ${ASK} now.`);
    const labelled = opened(detailOf({ ...PROPOSAL, label: ASK }));
    const off = press(labelled, { do: "label", label: "" });
    expect(shown(off).progress).toBe("Taking the label off...");
    expect(shown(answer(off, 200, { saved: true })).result).toBe("Saved. It has no label now.");
  });
});

describe("a dismissal", () => {
  it("asks for a reason first, and sends it", () => {
    const step = after(OPEN, { type: "step-opened", id: "one", do: "dismiss" });
    expect(shown(step)).toMatchObject({
      opens: [],
      step: { do: "dismiss", confirm: { needs: "Say why before you dismiss it." } },
      focus: { at: "step" },
    });
    expect(itemSends(step, "one", CONFIRM, FREE)).toBeNull();
    expect(itemSends(reasoned, "one", CONFIRM, FREE)).toMatchObject({
      path: "/api/items/one/dismiss",
      body: { because: "It's right", seen: "seen-1" },
    });
  });

  it("whose item something else closed meanwhile says so, with the reason that was typed", () => {
    const read = (state: ItemsState, open: ItemView[], items = {}) =>
      after(state, { type: "months-read", free: true, view: octoberView({ open, items }) });
    const lost = read(reasoned, []);
    const words = "This item is no longer open, so the reason you typed wasn't used: \"It's right\"";
    expect(shown(lost)).toMatchObject({ alert: words, step: null });
    expect(itemsApart(lost, { month: "2026-10", opened: [] })).toEqual([{ id: "one", what: "Example Books" }]);
    // Once: the next read has nothing to add.
    expect(read(after(lost, { type: "put-away", id: "one" }), []).click).toBeNull();
    // Not while it is open, may be, or is being dismissed, nor for a step with nothing typed.
    const step = after(OPEN, { type: "step-opened", id: "one", do: "dismiss" });
    const nothingLost: [ItemsState, ItemsState][] = [
      [reasoned, read(reasoned, [PROPOSAL])],
      [reasoned, read(reasoned, [], { unread: true })],
      [press(reasoned, CONFIRM), read(press(reasoned, CONFIRM), [])],
      [step, read(step, [])],
    ];
    for (const [before, now] of nothingLost) expect(now).toEqual(before);
  });

  it("can be cancelled until it is sent, and the focus goes back to its button", () => {
    const cancel = { type: "step-cancelled", id: "one" } as const;
    expect(shown(after(reasoned, cancel))).toMatchObject({ step: null, focus: { at: "dismiss" } });
    expect(shown(after(press(reasoned, CONFIRM), cancel)).step).not.toBeNull();
  });

  it("says where the item is once it is done", () => {
    const done = answer(press(reasoned, CONFIRM), 200, { saved: true });
    expect(shown(done)).toMatchObject({ step: null, result: "Dismissed. It's under Closed Items." });
    const noMonth = opened(detailOf({ ...PROPOSAL, month: null }, { dismiss: true }));
    const typed = after(
      noMonth,
      { type: "step-opened", id: "one", do: "dismiss" },
      { type: "typed", id: "one", because: "It's right" },
    );
    expect(shown(answer(press(typed, CONFIRM), 200, { saved: true })).result).toBe("Dismissed.");
  });

  it("that failed says so in the server's words, with the reason still there to send again", () => {
    const failed = answer(press(reasoned, CONFIRM), 502, { error: "Google can't be reached." });
    expect(shown(failed)).toMatchObject({
      alert: "Google can't be reached.",
      step: { because: "It's right", confirm: { needs: null } },
      inert: false,
    });
    expect(itemSends(failed, "one", CONFIRM, FREE)).not.toBeNull();
  });
});

describe("a reopening", () => {
  it("of a dismissed item asks first and sends no digest", () => {
    const step = asked(detailOf(DISMISSED));
    expect(itemSends(opened(detailOf(DISMISSED)), "one", { do: "look" }, FREE)).toBeNull();
    expect(shown(step).step).toMatchObject({
      says: expect.stringContaining("all its choices"),
      confirm: { label: "Reopen" },
    });
    expect(itemSends(step, "one", CONFIRM, FREE)).toMatchObject({
      path: "/api/items/one/reopen",
      body: { seen: "seen-1" },
    });
    const done = answer(press(step, CONFIRM), 200, { saved: true });
    expect([shown(done).result, justReopened(done)]).toEqual([
      "Reopened. It has all its choices again.",
      { n: 10, id: "one" },
    ]);
  });

  it("of an item that a change closed looks first at what that undoes, and then sends the digest on screen", () => {
    const looking = press(asked(detailOf(CLOSED)), { do: "look" });
    expect(itemSends(asked(detailOf(CLOSED)), "one", { do: "look" }, FREE)!.body).toEqual({ seen: "seen-1" });
    expect(shown(looking)).toMatchObject({ progress: expect.stringMatching(/^Looking/), step: { confirm: null } });

    expect(shown(looked)).toMatchObject({
      alert: null,
      result: null,
      ended: null,
      step: {
        says: "Here is what.",
        lists: [
          { lines: [{ what: PREVIEW.undo[0]!.what, note: "Clears Receipt" }] },
          { heading: "Kept", lines: [{ note: "Changed by hand" }] },
        ],
        confirm: { label: "Reopen" },
      },
    });
    expect(itemsStatus(looked)).toBe("The preview is ready.");
    expect(itemSends(looked, "one", CONFIRM, FREE)!.body).toEqual({ seen: "seen-1", digest: "digest-1" });
    const going = press(looked, CONFIRM);
    expect(shown(going).progress).toBe("Undoing the change and reopening the item... This can take a minute.");
    // After 20 seconds it says that it still goes on, here and to a screen reader.
    const { n, afterMs } = itemTakesLong(going)!;
    expect(afterMs).toBe(20_000);
    const long = itemsReducer(going, { type: "takes-long", n });
    const says =
      "Still undoing the change and reopening the item. Google lets the app do only so much a minute, so this can take another minute.";
    expect([shown(long).progress, itemsStatus(long)]).toEqual([says, says]);
    // Looking writes nothing, and says what it does.
    expect([itemTakesLong(looking), itemTakesLong(looked)]).toEqual([null, null]);
  });

  it("shows the undo as it is now when that changed, says so, and sends the new digest next", () => {
    const undo = { ...PREVIEW, kept: [], digest: "digest-2" };
    const changed = answer(press(looked, CONFIRM), 409, { error: "Something changed.", undo });
    expect(shown(changed)).toMatchObject({ alert: "Something changed.", step: { says: "Here is what.", lists: [{}] } });
    expect(itemSends(changed, "one", CONFIRM, FREE)!.body).toMatchObject({ digest: "digest-2" });
  });

  it("lists what didn't go back", () => {
    const done = answer(press(looked, CONFIRM), 200, { saved: true, missed: ["Receipt, for Example Books"] });
    // The item is still closed as far as anybody knows.
    expect(shown(done)).toMatchObject({
      result: "Part of the change wasn't put back.",
      missed: [{ heading: "Not put back", lines: [{ what: "Receipt, for Example Books" }] }],
    });
    expect(shown(opened(detailOf(CLOSED), done, 11)).result).toBe("Part of the change wasn't put back.");
    expect(shown(opened(detailOf(PROPOSAL), done, 11)).result).toBe(
      "Reopened, but part of the change wasn't put back.",
    );
  });

  it("that can't be looked at says why, and can be tried again", () => {
    const failed = answer(press(asked(detailOf(CLOSED)), { do: "look" }), 409, { error: "It can't be reopened." });
    expect(shown(failed)).toMatchObject({ alert: "It can't be reopened.", step: { confirm: { label: "Try Again" } } });
    expect(itemSends(failed, "one", CONFIRM, FREE)).toMatchObject({ click: { do: "look" } });
  });
});

describe("an item that isn't as the screen showed it", () => {
  const CHANGED = "This item has changed. Here is how it is now.";
  const now = (item: ItemView | ClosedItemView, offers = {}): ItemDetail => ({
    ...detailOf(item, offers),
    seen: "seen-2",
  });

  it("is shown as it is now and says so, and a reason that was typed stays while it can still be sent", () => {
    const body: ItemRefused = {
      error: "Read it again.",
      item: now({ ...PROPOSAL, label: WAITING }, { dismiss: true }),
    };
    const changed = answer(press(reasoned, CONFIRM), 409, body);
    expect(shown(changed)).toMatchObject({ alert: CHANGED, step: { because: "It's right" } });
    expect(shown(changed).labels!.find((l) => l.on)!.label).toBe(WAITING);
    expect(itemSends(changed, "one", CONFIRM, FREE)!.body).toMatchObject({ seen: "seen-2" });

    const over = answer(press(reasoned, CONFIRM), 409, { error: "Read it again.", item: now(DISMISSED) });
    expect(shown(over)).toMatchObject({ alert: CHANGED, step: null, opens: [{ do: "reopen" }] });
  });

  it("stays as that answer has it when an answer to an older question comes after it", () => {
    // The months came while the click was on its way, so it was asked for beside them. Then the click was refused, with the
    // item as it is now.
    const again = after(press(reasoned, CONFIRM), { type: "asked", id: "one", n: 11, beside: "" });
    const old = { type: "read-shown", id: "one", n: 11, detail: detailOf(PROPOSAL, { dismiss: true }) } as const;
    const failed = { type: "read-failed", id: "one", n: 11, message: "No." } as const;
    const error = "Read it again.";
    for (const item of [now({ ...PROPOSAL, label: WAITING }, { dismiss: true }), now(DISMISSED), null]) {
      const state = answer(again, 409, { error, item });
      for (const late of [old, failed]) expect(shown(after(state, late))).toEqual(shown(state));
    }
  });

  it("is said to be gone, with nothing left to press", () => {
    for (const [status, body] of [
      [409, { error: "Read it again.", item: null }],
      [404, { error: "This item is no longer open." }],
    ] as const) {
      const gone = answer(press(reasoned, CONFIRM), status, body);
      expect(shown(gone)).toMatchObject({ alert: "This item is no longer open.", labels: null, opens: [], step: null });
    }
  });

  it("that couldn't be read again says so in the server's words", () => {
    const body = { error: "This changed since you opened it. Read it again." };
    expect(shown(answer(press(reasoned, CONFIRM), 409, body)).alert).toBe(body.error);
  });

  it("is found when it is opened, too", () => {
    const click = { n: 1, id: "one", what: "Example Books", month: "2026-10" };
    const gone = after(noItems, { type: "found-over", click, gone: "It's gone." });
    expect(itemsApart(gone, { month: "2026-10", opened: [] })).toEqual([{ id: "one", what: "Example Books" }]);
    expect(shown(gone).alert).toBe("It's gone.");
    expect(shown(after(noItems, { type: "found-over", click, gone: null })).alert).toBe(CHANGED);
    // A click that is on its way isn't lost for it.
    const going = press(OPEN, { do: "label", label: ASK });
    expect(after(going, { type: "found-over", click, gone: null })).toBe(going);
  });
});

describe("what is read again after an answer", () => {
  const reads = (status: number | null, body: Parameters<typeof answerOf>[1]) =>
    readsAfter(answerOf(status ?? 0, body), status);

  it.each<[string, number | null, Parameters<typeof answerOf>[1], string[]]>([
    ["saved", 200, { saved: true }, ["item", "months"]],
    ["changed", 409, { error: "", item: detailOf(PROPOSAL) }, ["months"]],
    ["gone", 404, { error: "" }, ["months"]],
    ["a preview", 409, { error: "", undo: PREVIEW }, []],
    ["a run in the way", 409, { error: "", runGoing: true }, ["item", "months", "lock"]],
    ["it can't be reopened", 409, { error: "" }, ["item", "lock"]],
    ["Settings, or a reason that is too long", 422, { error: "" }, ["lock"]],
    ["part of it may be saved", 502, { error: "" }, ["item", "months", "lock"]],
    ["no answer", null, { error: "" }, ["item", "months", "lock"]],
  ])("%s", (_what, status, body, again) => {
    const read = Object.entries(reads(status, body)).flatMap(([what, is]) => (is ? [what] : []));
    expect(read).toEqual(again);
  });
});

describe("the page and an item's own answer", () => {
  const books = bankLine({ vendor: "Example Books", state: "needs-you", receipt: { kind: "none" } });
  const mine = onLine(1, books, { id: "one" });
  const view = octoberView({ lines: [books], open: [mine] });
  const page = onPage(view, "one")!;
  const answered = (over: ItemView | ClosedItemView, beside = page.stamp) =>
    after(
      noItems,
      { type: "asked", id: "one", n: 1, beside },
      { type: "read-shown", id: "one", n: 1, detail: detailOf(over) },
    );

  it("show the newer of the two: a click sends back what is on screen", () => {
    const labelled = { ...mine, label: ASK };
    const tag = (state: ItemsState) => {
      const shown = monthPage(asRead(view, state), "2026-10", pageAtFirst);
      return "noTab" in shown ? null : shown.gaps[0]!.tag;
    };
    expect(tag(answered(labelled))).toBe(ASK);
    // The months were read again after it, and have it another way.
    expect(tag(answered(labelled, "an older read"))).toBeNull();
    expect(tag(answered({ ...DISMISSED, id: "one" }))).toBeNull();
  });

  it("show the page's own while an older answer is asked for again, and when that fails", () => {
    const labelled = { ...mine, label: ASK };
    const newer = octoberView({ lines: [books], open: [labelled] });
    const page = onPage(newer, "one")!;
    const asking = after(answered(mine), { type: "asked", id: "one", n: 2, beside: page.stamp });
    const failed = after(asking, { type: "read-failed", id: "one", n: 2, message: "Couldn't read it." });
    for (const state of [asking, failed]) {
      expect(asRead(newer, state).items.open[0]!.label).toBe(ASK);
      const { labels } = itemPanel(state, { on: "open", id: "one", words: WORDS }, { held: null, page });
      expect(labels!.find((l) => l.on)!.label).toBe(ASK);
    }
    // The label the page shows can be taken off, though the old answer had none.
    expect(itemSends(failed, "one", { do: "label", label: "" }, { held: null, page })).not.toBeNull();
  });

  describe("when the line has a second item", () => {
    const both = onLine(1, books, {
      ...{ id: "one", kind: 9, kindName: "Recheck Proposal", holds: { v: 1 } },
      ...{ also: [{ id: "two", kind: 1, kindName: "Missing Receipt" }], says: ["It proposes.", "It has no receipt."] },
    });
    const view = octoberView({ lines: [books], open: [both] });
    /** As the server gives the line when the second is asked for: it comes first, with its own sentence. */
    const second = (over: Partial<ItemView> = {}): ItemView => ({
      ...both,
      ...{ id: "two", kind: 1, kindName: "Missing Receipt", holds: null },
      ...{ also: [{ id: "one", kind: 9, kindName: "Recheck Proposal" }], says: ["It has no receipt.", "It proposes."] },
      ...over,
    });
    const page = onPage(view, "two")!;
    const read = (item: ItemView) =>
      after(
        noItems,
        { type: "asked", id: "two", n: 1, beside: page.stamp },
        { type: "read-shown", id: "two", n: 1, detail: detailOf(item) },
      );

    it("doesn't take the same line, told from the other item, for another", () => {
      expect(differs(detailOf(second()), page)).toBe(false);
      expect(differs(detailOf(second({ label: ASK })), page)).toBe(true);
      expect(asRead(view, read(second()))).toEqual(view);
    });

    it("shows on the line what the newer answer about the second one says", () => {
      const [shown] = asRead(view, read(second({ label: ASK }))).items.open;
      expect(shown).toMatchObject({ id: "one", kindName: "Recheck Proposal", label: ASK, holds: { v: 1 } });
    });
  });

  it("say whether the page is to be read again, or the item", () => {
    expect([differs(detailOf(mine), page), differs(detailOf({ ...mine, label: ASK }), page)]).toEqual([false, true]);
    expect([differs(detailOf(DISMISSED), page), differs(detailOf(DISMISSED), null)]).toEqual([true, false]);
    const askAgain = (state: ItemsState) =>
      itemPanel(state, { on: "open", id: "one", words: WORDS }, { held: null, page }).askAgain;
    expect(askAgain(answered({ ...mine, label: ASK }, "an older read"))).toBe(true);
    expect(askAgain(answered(mine, "an older read"))).toBe(false);
    expect(askAgain(answered({ ...mine, label: ASK }))).toBe(false);
  });
});

describe("the newest click's item", () => {
  const done = answer(press(reasoned, CONFIRM), 200, { saved: true });
  const at = (state: ItemsState, month: string | null, opened: string[] = []) => itemsApart(state, { month, opened });

  it("stands apart on its month's page while it isn't open there, until it is put away", () => {
    expect(at(done, "2026-10")).toEqual([{ id: "one", what: "Example Books" }]);
    expect([at(done, "2026-10", ["one"]), at(done, "2026-09"), at(done, null)]).toEqual([[], [], []]);
    expect(at(press(reasoned, CONFIRM), "2026-10")).toHaveLength(1);
    expect(at(looked, "2026-10")).toEqual([]);
    const away = after(done, { type: "put-away", id: "one" });
    expect([at(away, "2026-10"), itemsStatus(away)]).toEqual([[], null]);
    const going = press(reasoned, CONFIRM);
    expect(after(going, { type: "put-away", id: "one" })).toEqual(going);
  });

  it("says all of itself there", () => {
    const now = opened(detailOf(DISMISSED), done, 11);
    const apart = itemPanel(now, { on: "apart", id: "one", what: "Example Books" }, { held: null, page: null });
    expect(apart.words.facts.map((f) => f.term)).toEqual(["What It Was", "Dismissed On", "By", "Why"]);
    expect(apart).toMatchObject({ result: expect.stringMatching(/^Dismissed/), opens: [{ do: "reopen" }] });
  });

  it("has Close only there, once its click has ended and while no step is open", () => {
    const closes = (state: ItemsState) =>
      itemPanel(state, { on: "apart", id: "one", what: "Example Books" }, FREE).closes;
    expect([closes(done), closes(press(reasoned, CONFIRM)), shown(done).closes]).toEqual([true, false, false]);
    expect(closes(answer(press(reasoned, CONFIRM), 502, { error: "No." }))).toBe(false);
  });
});

describe("a click that went wrong", () => {
  const october = { month: "2026-10" };
  const ERROR = "Google can't be reached.";
  const labelled = press(OPEN, { do: "label", label: ASK });
  const failed = answer(labelled, 502, { error: ERROR });
  const two = after(
    failed,
    { type: "asked", id: "two", n: 11, beside: "" },
    { type: "read-shown", id: "two", n: 11, detail: detailOf({ ...PROPOSAL, id: "two", what: "Example Kiosk" }) },
  );
  const onTwo = (state: ItemsState): ItemsState => {
    const send = itemSends(state, "two", { do: "label", label: ASK }, FREE)!;
    return after(
      state,
      { type: "sent", click: { ...send.click, n: 12 } },
      { type: "answered", n: 12, answer: answerOf(200, { saved: true }) },
    );
  };

  it("is said for a screen reader on every page but its own, where its alert says it", () => {
    expect(itemsStatus(failed)).toBe(`Example Books: ${ERROR}`);
    const onPage = (page: { month: string | null }) =>
      itemsStatus(answer(after(labelled, { type: "page-shown", page }), 502, { error: ERROR }));
    expect([onPage(october), onPage({ month: "2026-09" }), onPage({ month: null })]).toEqual([
      null,
      `Example Books: ${ERROR}`,
      `Example Books: ${ERROR}`,
    ]);
    // Leaving the page later says nothing of it again.
    const seen = answer(after(labelled, { type: "page-shown", page: october }), 502, { error: ERROR });
    expect(itemsStatus(after(seen, { type: "page-shown", page: null }))).toBeNull();
  });

  it("stays with its item after a click on another, until it is closed or clicked again", () => {
    const later = onTwo(two);
    expect(shown(later)).toMatchObject({ alert: ERROR, inert: false, unavailable: null });
    expect(itemsApart(later, { ...october, opened: [] }).map((i) => i.id)).toEqual(["two", "one"]);
    expect(itemsApart(after(later, { type: "put-away", id: "one" }), { ...october, opened: [] })).toHaveLength(1);
    expect(shown(press(later, { do: "label", label: WAITING })).alert).toBeNull();
    // One that went well is only the newest click's.
    const saved = answer(labelled, 200, { saved: true });
    expect(itemsApart(onTwo({ ...two, click: saved.click }), { ...october, opened: [] })).toHaveLength(1);
  });

  it("isn't lost when an item turns out gone while a click is on its way", () => {
    const click = { n: 20, id: "three", what: "A faint scan", month: "2026-10" };
    const found = after(labelled, { type: "found-over", click, gone: "It's gone." });
    expect(itemsApart(found, { ...october, opened: [] }).map((i) => i.id)).toEqual(["one", "three"]);
    expect(shown(found).progress).toBe("Saving the label...");
  });

  it("for a run that was in the way goes once the months are read again and nothing is going", () => {
    const refused = answer(labelled, 409, { error: "A run is going on another Mac.", runGoing: true });
    const read = (state: ItemsState, free: boolean) => after(state, { type: "months-read", free, view: null });
    expect(shown(read(refused, false)).alert).toBe("A run is going on another Mac.");
    expect(shown(read(refused, true)).alert).toBeNull();
    expect(shown(read(failed, true)).alert).toBe(ERROR);
  });

  it("with no answer doesn't say whether it was saved, and a look has nothing to save", () => {
    const words = (kind: "label" | "look") => {
      const { end } = unanswered(kind);
      return end.is === "failed" ? end.message : "";
    };
    expect(words("label")).toMatch(/^The app didn't answer, so it isn't known whether this was saved\./);
    expect(words("look")).toMatch(/isn't running/);
    expect(readsAfter(unanswered("label"), null)).toMatchObject({ item: true, months: true });
  });
});

describe("a bank line with more than one item", () => {
  const kiosk = bankLine({ vendor: "Example Kiosk", state: "needs-you" });
  const KEY = kiosk.key!;
  const proposal = { kind: 9, kindName: "Recheck Proposal" };
  const missing = { id: "three", kind: 1, kindName: "Missing Receipt" };
  const line = onLine(1, kiosk, { id: "one", ...proposal, also: [{ id: "two", ...proposal }, missing] });
  const scan = item({ id: "scan" });
  const reads = { view: octoberView({ lines: [kiosk], open: [line, scan] }), asked: "2026-10", closed: notRead };
  const row = (state: Partial<PageState>) => {
    const { page } = monthScreen(reads, { ...pageAtFirst, ...state });
    return "noTab" in page ? null : page.gaps[0]!;
  };

  it("has each to choose from, two of a kind by number, and shows the first until another is chosen", () => {
    const open = pageReducer(pageAtFirst, { type: "line", key: KEY, in: null });
    expect(row(open)).toMatchObject({
      id: "one",
      items: [
        { id: "one", name: "Recheck Proposal 1", on: true },
        { id: "two", name: "Recheck Proposal 2", on: false },
        { id: "three", name: "Missing Receipt", on: false },
      ],
    });
    const chosen = pageReducer(open, { type: "on-line", id: "three" });
    expect([row(chosen)!.id, row({ ...chosen, onLine: "gone" })!.id]).toEqual(["three", "one"]);
    expect(pageReducer(chosen, { type: "line", key: KEY, in: null }).onLine).toBeNull();
    expect(row(open)!.opened!.facts.map((f) => f.term)).toEqual(["Label"]);
  });

  it("closes the one that showed when another is chosen, or the line is closed, and no item of another place", () => {
    const open = { ...pageAtFirst, line: KEY, onLine: "two", picked: "scan" };
    expect(monthScreen(reads, open)).toMatchObject({ opened: ["two", "scan"], lines: [KEY] });
    // Its Category's form stays open while another of its items is chosen.
    expect(closedBy(reads, open, { type: "on-line", id: "three" })).toEqual({ opened: ["two"], lines: [] });
    expect(closedBy(reads, open, { type: "line", key: KEY, in: null })).toEqual({ opened: ["two"], lines: [KEY] });
    expect(closedBy(reads, open, { type: "closed" })).toEqual({ opened: [], lines: [] });
  });

  it("opens on a reopened one that isn't its first", () => {
    const { page } = monthScreen(reads, pageAtFirst);
    if ("noTab" in page) throw new Error(page.noTab);
    expect(monthScreen(reads, pageReducer(pageAtFirst, showOn(page, "two")!)).opened).toEqual(["two"]);
  });
});

describe("a reopened item", () => {
  const books = bankLine({ vendor: "Example Books", state: "waiting" });
  const kiosk = bankLine({ vendor: "Example Kiosk" });
  const receipt = item({ id: "scan", names: { as: "copy", lines: [{ key: kiosk.key!, what: "Kiosk" }] } });
  const gone = item({ id: "gone", about: "row" });
  const view = octoberView({
    lines: [books, kiosk],
    open: [onLine(1, books, { id: "one", state: "waiting" }), receipt, gone],
  });
  const page = (state = pageAtFirst) => {
    const shown = monthPage(view, "2026-10", state);
    if ("noTab" in shown) throw new Error(shown.noTab);
    return shown;
  };

  it.each(["one", "scan", "gone"])("is opened where it is now: %s", (id) => {
    expect(openedOn(page())).toEqual([]);
    expect(openedOn(page(pageReducer(pageAtFirst, showOn(page(), id)!)))).toEqual([id]);
  });

  it("isn't until the page has it", () => {
    expect(showOn(page(), "another")).toBeNull();
  });

  it("isn't open on the page once its fold is closed", () => {
    const shown = pageReducer(pageAtFirst, showOn(page(), "one")!);
    expect(openedOn(page(pageReducer(shown, { type: "fold", fold: "waiting" })))).toEqual([]);
  });
});

describe("the month's closed items", () => {
  const read: ClosedRead = {
    list: {
      month: "October 2026",
      closed: [DISMISSED, { ...CLOSED, id: "two" }, closedItem({ id: null, closedAt: "", closedBy: "" })],
    },
    failure: null,
  };
  const open = { open: true, item: null };

  it("are only shown once their fold is open", () => {
    expect(closedView(read, pageAtFirst.closed, []).rows).toEqual([]);
    expect(closedView(notRead, open, []).loading).toBe("Loading closed items...");
  });

  it("say when, by whom and how, in the server's order", () => {
    const { rows } = closedView(read, open, []);
    expect(rows.map((r) => [r.tag, r.when, r.by, r.how])).toEqual([
      ["Dismissed", "15.11.2026 at 08:40", "The admin", "The vendor is right"],
      ["Closed", "15.11.2026 at 08:40", "A run", "Filed in a run"],
      ["Dismissed", "Not known", "Not known", "The vendor is right"],
    ]);
  });

  it("open one at a time, and close", () => {
    const pressed = pageReducer({ ...pageAtFirst, closed: open }, { type: "closed-item", key: "two" });
    expect(closedOpened(closedView(read, pressed.closed, []))).toEqual(["two"]);
    const again = pageReducer(pressed, { type: "closed-item", key: "two" });
    expect(closedOpened(closedView(read, again.closed, []))).toEqual([]);
    const folded = pageReducer(pressed, { type: "closed" });
    expect(closedOpened(closedView(read, folded.closed, []))).toEqual([]);
  });

  it("don't have one that is open again", () => {
    expect(closedView(read, open, [PROPOSAL]).rows.map((r) => r.id)).toEqual(["two", null]);
  });

  it("say when there are none, and why they couldn't be read, with the list from before", () => {
    const none = { list: { month: "October 2026", closed: [] }, failure: null };
    expect(closedView(none, open, []).empty).toBe("No item of October 2026 is closed or dismissed.");
    const failed = closedView({ ...read, failure: "Couldn't read them." }, open, []);
    expect([failed.problem, failed.rows.length, failed.loading]).toEqual(["Couldn't read them.", 3, null]);
  });
});
