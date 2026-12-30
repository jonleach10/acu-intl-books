// What the Receipts screen decides about a receipt that belongs on no bank line, on Node: the three reasons, the pick of a
// copy, what a click sends and when it does nothing, and every word. Made-up data only.

import { describe, expect, it } from "vitest";
import type { ReceiptFields, ScanDetail, WaitingReceipts } from "../src/app/api";
import type { AsideAction } from "../src/app/web/aside-choice";
import { inLine } from "../src/app/web/click-line";
import {
  type FileAnswer,
  type Held,
  linesToAsk,
  noReceipts,
  quitQuestion,
  type ReceiptsAction,
  receiptSaving,
  receiptsReducer,
  type ReceiptsState,
  receiptsStatus,
  receiptsToRead,
  receiptsView,
  receiptToFile,
  receiptToSetAside,
  type ToSave,
} from "../src/app/web/receipts-view";
import { bankLine, scan, waits } from "./helpers/receipts-pile";

const FREE: Held = { runIsGoing: false, noUndo: false };
const RUN: Held = { runIsGoing: true, noUndo: true };
const [A, B, C] = ["Example Bakery", "Example Cinema", "Example Florist"] as const;
const ASIDE = { mark: "mark-a", rest: null };
const FIELDS: ReceiptFields = { vendor: A, date: "05.10.2026", total: "€13.40", paidBy: "", card: "", kind: "" };

/** One that nothing suggests a line for. */
const lineless = (name: string, over: Partial<ScanDetail> = {}): ScanDetail =>
  scan(name, { aside: ASIDE, fields: FIELDS, bank: { says: "No bank line fits yet.", lines: [] }, ...over });
/** One that is set aside, with its item still open. */
const half = (name: string): ScanDetail =>
  lineless(name, {
    state: "set-aside",
    where: "Not business",
    bank: null,
    aside: { mark: "mark-h", rest: "not-ours" },
  });

const after = (state: ReceiptsState, ...actions: ReceiptsAction[]) => actions.reduce(receiptsReducer, state);
const stood = (state: ReceiptsState) =>
  state.queue[0] === undefined ? state : after(state, { type: "stands", scan: state.queue[0] });

let n = 100;
function read(state: ReceiptsState, details: Record<string, ScanDetail>, is: "shown" | "failed" = "shown") {
  const all = receiptsToRead(state).reduce((to, id) => {
    const asked = ++n;
    return after(
      to,
      { type: "asked", scan: id, n: asked },
      { type: "read", scan: id, n: asked, detail: details[id] ?? lineless(id) },
      { type: "picture", scan: id, is },
    );
  }, state);
  return stood(all);
}
function pile(
  receipts: ReturnType<typeof waits>[] = [A, B, C].map((name) => waits(name)),
  details: Record<string, ScanDetail> = {},
  is?: "failed",
): ReceiptsState {
  const asked = after(noReceipts, { type: "pile-asked", n: 1 });
  return read(after(asked, { type: "pile-read", n: 1, pile: { receipts, waiting: 0, missing: null } }), details, is);
}
const front = (state: ReceiptsState, held = FREE) => receiptsView(state, held).front!;
const does = (state: ReceiptsState, ...actions: AsideAction[]) =>
  after(state, ...actions.map((action) => ({ type: "aside" as const, scan: state.queue[0]!, action })));
const click = (state: ReceiptsState, as: Parameters<typeof receiptToSetAside>[2]) =>
  receiptToSetAside(state, state.queue[0]!, as);
const join = (state: ReceiptsState, saves: ToSave, n = 1) =>
  after(state, { type: "joined", n, saves, runIsGoing: false, undoing: false });
function press(state: ReceiptsState): ReceiptsState {
  return join(state, click(state, { reason: "not-a-receipt" })!);
}
const answered = (state: ReceiptsState, answer: FileAnswer) => stood(after(state, { type: "answered", n: 1, answer }));

describe("a receipt with no bank line", () => {
  it("shows what it reads as, the three reasons and the search, and one click on a reason sends it", () => {
    const state = pile();
    const { facts, aside, choose, file } = front(state);
    expect(facts).toEqual([{ term: "Reads As", texts: ["Example Bakery, 05.10.2026, €13.40"] }]);
    expect(aside).toMatchObject({ opener: null, copy: null, inert: false, waits: null });
    expect(aside!.reasons.map((r) => r.label)).toEqual(["Not a Receipt", "The Program Didn't Pay", "A Copy"]);
    expect([choose !== null, file]).toEqual([true, null]);
    expect(click(state, { reason: "not-ours" })).toEqual({
      scan: A,
      name: "The program didn't pay",
      body: { reason: "not-ours", mark: "mark-a" },
      finishes: false,
    });
  });

  it("is as it was before there was such a click, when the server offers none", () => {
    const { facts, aside } = front(pile(undefined, { [A]: lineless(A, { aside: null }) }));
    expect([facts, aside]).toEqual([[], null]);
  });

  it("shows nothing it reads as when nothing was read", () => {
    const empty = { ...FIELDS, vendor: "", date: "", total: "" };
    expect(front(pile(undefined, { [A]: lineless(A, { fields: empty }) })).facts).toEqual([]);
  });

  it("can be set aside also when it can't be shown here", () => {
    const state = pile(undefined, {}, "failed");
    expect(front(state).problem).toMatch(/can't be shown here/);
    expect(click(state, { reason: "not-a-receipt" })).not.toBeNull();
  });
});

it("with a suggested line keeps its screen, with a quiet way to the reasons", () => {
  const state = pile(undefined, { [A]: scan(A, { aside: ASIDE }) });
  const { says, file, aside } = front(state);
  expect([says, file!.label]).toEqual(["This looks like its bank line.", "Yes, File It"]);
  expect(aside).toMatchObject({ opener: { isOpen: false }, reasons: [] });
  expect(front(does(state, { type: "open" })).aside!.reasons).toHaveLength(3);
});

describe("a click", () => {
  const AFTER = "A run is going. This is saved once it ends.";

  it("does nothing in the first moment, or when it was meant for the receipt before", () => {
    const state = pile();
    expect(click(after(state, { type: "later", scan: A }), { reason: "not-a-receipt" })).toBeNull();
    expect(receiptToSetAside(state, B, { reason: "not-a-receipt" })).toBeNull();
  });

  it("while another one saves goes in the line behind it, and while a run is going is saved after that", () => {
    const next = read(press(pile()), {});
    expect(front(next).aside).toMatchObject({ inert: false, waits: null });
    const two = join(next, click(next, { reason: "not-ours" })!, 2);
    expect(inLine(two.line).map((c) => [c.scan, c.behind])).toEqual([
      [A, false],
      [B, true],
    ]);
    expect(front(pile(), RUN).aside).toMatchObject({ inert: false, waits: AFTER });
  });

  it("says that once, where Yes, File It says it already", () => {
    const state = does(pile(undefined, { [A]: scan(A, { aside: ASIDE }) }), { type: "open" });
    const { file, aside } = front(state, RUN);
    expect([file!.waits, aside!.inert, aside!.waits]).toEqual([AFTER, false, null]);
  });
});

describe("in the line", () => {
  /** The first is filed, and the second is set aside behind it. */
  const mixed = (as: Parameters<typeof receiptToSetAside>[2]) => {
    const start = pile(undefined, { [A]: scan(A) });
    const one = read(join(start, receiptToFile(start, A)!), {});
    return read(join(one, click(one, as)!, 2), {});
  };
  const FILED: FileAnswer = { is: "filed", change: "c1" };
  const nameOf = (vendor: string) => `${vendor}, 05.10.2026, €13.40`;

  it("is named by its reason and by which receipt it is, counted with the filings, and can be taken back", () => {
    const state = after(mixed({ reason: "not-ours" }), { type: "line-pressed" });
    expect(receiptsView(state, FREE).saving).toEqual({
      says: "2 receipts are still being saved",
      list: [
        { n: 1, name: nameOf(A), isSent: true },
        { n: 2, name: `The program didn't pay: ${nameOf(B)}`, isSent: false },
      ],
    });
    const back = after(state, { type: "take-back", n: 2 });
    expect([back.queue, inLine(back.line).map((c) => c.scan)]).toEqual([[B, C], [A]]);
    expect(click(back, { reason: "not-ours" })).toBeNull();
    expect(click(read(back, {}), { reason: "not-ours" })).not.toBeNull();
  });

  it("holds no bank line back from the others", () => {
    const state = pile(undefined, { [A]: scan(A, { aside: ASIDE }), [B]: scan(B, { bank: scan(A).bank }) });
    const next = read(press(state), {});
    expect(receiptToFile(next, B)?.body).toMatchObject({ line: { key: `key ${A}` } });
  });

  it("goes on when one of them is refused, and both kinds are told at the end", () => {
    const refused = answered(mixed({ reason: "not-ours" }), { is: "refused", says: "It changed." });
    expect([refused.queue, refused.line.going?.scan]).toEqual([[A, C], B]);
    const first = after(mixed({ reason: "not-ours" }), { type: "answered", n: 1, answer: FILED });
    const both = after(first, { type: "answered", n: 2, answer: FILED }, { type: "later", scan: C });
    expect(receiptsView(both, FREE).end?.says).toBe("1 receipt filed, 1 set aside, 1 left for later.");
  });

  it("is named by which receipt it is when the app quits after it", () => {
    const quitting = after(press(pile()), { type: "quit-asked" }, { type: "quit-without" });
    expect(quitQuestion(quitting)?.says).toBe(`Not a receipt: ${nameOf(A)}.`);
  });

  describe("a copy of one that is still being saved", () => {
    const start = () => {
      const first = pile(undefined, { [A]: scan(A) });
      return does(read(join(first, receiptToFile(first, A)!), {}), { type: "copy" });
    };

    it("is offered it, by the bank line it goes on, and stands behind it", () => {
      const state = start();
      const { copy } = front(state).aside!;
      expect(copy).toMatchObject({ saving: [{ id: A, name: nameOf(A) }], receipts: [{ id: C }] });
      const { copyOf } = copy!.saving[0]!;
      expect(copyOf).toEqual({ year: 2026, key: `key ${A}` });
      const two = join(state, click(state, { reason: "copy", copyOf })!, 2);
      expect([two.line.going?.scan, two.line.waiting.map((c) => c.scan)]).toEqual([A, [B]]);
      // It is sent only once the original is answered.
      expect(after(two, { type: "answered", n: 1, answer: FILED }).line.going?.body).toMatchObject({ copyOf });
    });

    describe("comes back with it, since another receipt can be on that bank line by its turn", () => {
      /** A is on its way, B waits as a copy of it, and C waits for something else. */
      const three = () => {
        const state = start();
        const { copyOf } = front(state).aside!.copy!.saving[0]!;
        const two = read(join(state, click(state, { reason: "copy", copyOf })!, 2), {});
        return join(two, click(two, { reason: "not-ours" })!, 3);
      };

      it("when it is refused, and that is said", () => {
        const back = after(three(), { type: "answered", n: 1, answer: { is: "refused", says: "It changed." } });
        expect([back.queue, back.line.going?.scan, back.line.waiting]).toEqual([[A, B], C, []]);
        expect(front(back).back).toMatchObject({
          says: "This wasn't filed: It changed.",
          rest: ["The other receipt isn't saved, and is back in the pile."],
        });
      });

      it("when it is taken back", () => {
        // A run is in the way, so all of them wait.
        const held = after(three(), { type: "answered", n: 1, answer: { is: "run" } });
        const back = after(held, { type: "take-back", n: 1 });
        expect([back.queue, inLine(back.line).map((c) => c.scan)]).toEqual([[A, B], [C]]);
        expect(front(back).back).toMatchObject({ says: "The copy of this one is back in the pile too.", rest: [] });
        // Not any more once the admin has gone on to the others.
        const left = after(back, { type: "later", scan: A }, { type: "later", scan: B }, { type: "take-up-later" });
        expect([left.queue[0], front(left).back]).toEqual([A, null]);
      });
    });

    it("isn't offered one that is set aside itself", () => {
      const state = does(read(press(pile()), {}), { type: "copy" });
      expect(front(state).aside!.copy!.saving).toEqual([]);
    });

    it("finds it by what is typed too", () => {
      expect(front(does(start(), { type: "typed", text: "bakery" })).aside!.copy!.saving).toHaveLength(1);
      expect(front(does(start(), { type: "typed", text: "nobody" })).aside!.copy!.saving).toEqual([]);
    });
  });
});

describe("A Copy", () => {
  const taken = (vendor: string) =>
    bankLine(vendor, { suggested: false, taken: "It has a receipt already.", takenBy: "f" });
  const start = () => {
    const lines = [taken("Example Trams"), bankLine("Example Zoo", { suggested: false })];
    const receipts = [waits(A), waits(B), waits(C, { isOlder: true })];
    return does(pile(receipts, { [A]: lineless(A, { bank: { says: null, lines } }) }), { type: "copy" });
  };

  it("sends nothing by itself, and lists the lines with a receipt and the receipts that wait, of both piles", () => {
    const state = start();
    const { aside, choose } = front(state);
    expect(aside!.copy!.lines.map((l) => l.line.vendor)).toEqual(["Example Trams"]);
    expect(aside!.copy!.receipts.map((r) => [r.id, r.address])).toEqual([
      [B, "/api/scans/Example%20Cinema/pdf"],
      [C, "/api/scans/Example%20Florist/pdf"],
    ]);
    expect(aside!.reasons.at(-1)).toMatchObject({ label: "A Copy", isOpen: true });
    // One search at a time.
    expect(choose).toBeNull();
    const { copyOf } = aside!.copy!.lines[0]!;
    expect(click(state, { reason: "copy", copyOf })!.body).toEqual({
      reason: "copy",
      mark: "mark-a",
      copyOf: { year: 2026, key: "key Example Trams" },
    });
  });

  it("has those that were left for later first", () => {
    const state = after(start(), { type: "later", scan: A });
    const later = does(state, { type: "copy" });
    expect(front(later).aside!.copy!.receipts.map((r) => r.id)).toEqual([A, C]);
  });

  it("searches the bank lines that have a receipt, and narrows the receipts by the same words", () => {
    const typed = does(start(), { type: "typed", text: "florist" });
    expect(front(typed).aside!.copy).toMatchObject({ lines: [], says: "Searching...", receipts: [{ id: C }] });
    expect(linesToAsk(typed)).toMatchObject({ scan: A, forCopy: true, search: { q: "florist" } });
    const found = does(
      typed,
      { type: "searching", n: 9, q: "florist" },
      { type: "found", n: 9, found: { lines: [taken("Example Florist")], says: null } },
    );
    expect(front(found).aside!.copy).toMatchObject({
      lines: [{ name: expect.stringMatching(/^Example Florist/) }],
      says: null,
    });
    const none = does(
      start(),
      { type: "typed", text: "nobody" },
      { type: "searching", n: 9, q: "nobody" },
      { type: "found", n: 9, found: { lines: [], says: "No bank line fits." } },
    );
    expect(front(none).aside!.copy).toMatchObject({ lines: [], receipts: [], says: "No receipt fits." });
  });

  /** The pile is read again, with these, and the receipt in front too. */
  const readAgain = (state: ReceiptsState, over: Partial<WaitingReceipts> = {}) => {
    const receipts = Object.values(state.receipts);
    const pile = { receipts, waiting: 0, missing: null, ...over };
    return read(after(state, { type: "pile-asked", n: 50 }, { type: "pile-read", n: 50, pile }), {});
  };

  it("has those that only wait for the bank too, last", () => {
    const forBank = [{ scan: "file-w", what: "Example Trams, 01.12.2026" }];
    const state = readAgain(start(), { waiting: 1, forBank });
    expect(front(state).aside!.copy!.receipts.map((r) => r.id)).toEqual([B, C, "file-w"]);
  });

  it("searches again once the lines may be otherwise, such as after a run", () => {
    const found = does(
      start(),
      { type: "typed", text: "books" },
      { type: "searching", n: 9, q: "books" },
      { type: "found", n: 9, found: { lines: [], says: "No bank line fits." } },
    );
    expect(linesToAsk(found)!.search).toBeNull();
    expect(linesToAsk(readAgain(found))!.search).toEqual({ q: "books", afterMs: 0 });
  });

  it("says when there are more than it lists", () => {
    const many = Array.from({ length: 32 }, (_, i) => waits(`Example ${i}`));
    const { copy } = front(does(pile(many), { type: "copy" })).aside!;
    expect([copy!.receipts.length, copy!.says]).toEqual([30, "The first 30 of 31 receipts. Type more to find yours."]);
  });
});

describe("what came of it", () => {
  const ready = () => read(press(pile()), {});

  it("is told under the next receipt, with its Undo, and counted at the end", () => {
    const saving = ready();
    expect(front(saving).scan).toBe(B);
    expect([receiptsStatus(saving), receiptSaving(saving)]).toEqual([
      "Setting the receipt aside...",
      "1 receipt is still being saved. Try again once it is.",
    ]);
    const done = answered(saving, { is: "filed", change: "c1" });
    expect(receiptsView(done, FREE).last).toMatchObject({
      is: "Set aside",
      name: "Not a receipt",
      undo: { name: "Undo: Not a receipt" },
    });
    expect(receiptsStatus(done)).toBe("Set aside: Not a receipt");
    const alone = answered(press(pile([waits(A)])), { is: "filed", change: "c1" });
    expect(receiptsView(alone, FREE).end).toMatchObject({ title: "All done", says: "1 receipt set aside." });
  });

  it("is in front again when it was refused, and waits for a run that was going", () => {
    const refused = answered(ready(), { is: "refused", says: "Something changed." });
    expect(front(refused)).toMatchObject({ scan: A, back: { says: "This wasn't set aside: Something changed." } });
    const run = answered(ready(), { is: "run" });
    expect([front(run).scan, receiptsView(run, FREE).saving?.says]).toEqual([B, "1 receipt waits for the run to end"]);
  });

  it("is to be finished when it stopped half way, also after the app is opened again, and can't be undone from here", () => {
    const stopped = answered(ready(), { is: "half", says: "It stopped half way.", rest: ["Its item is still open."] });
    const again = read(stopped, { [A]: half(A) });
    for (const [state, notes] of [
      [again, []],
      [pile(undefined, { [A]: half(A) }), ["It's in the folder \"Not business\", and the rest isn't done."]],
    ] as const) {
      expect(front(state)).toMatchObject({
        says: "This one is set aside in part.",
        notes,
        aside: null,
        file: { label: "Finish", inert: false },
      });
      expect(receiptToFile(state, A)).toMatchObject({
        body: { reason: "not-ours", mark: "mark-h" },
        finishes: true,
      });
    }
    const finished = join(again, receiptToFile(again, A)!);
    expect(receiptsView(answered(finished, { is: "filed", change: "c2" }), FREE).last).toMatchObject({
      is: "Set aside",
      undo: null,
      note: "To undo it, open the Runs page.",
    });
  });

  /** The screen is opened again after an undo on the Runs page: the pile is read, and then the receipts as `details` say. */
  const openedAgain = (state: ReceiptsState, details: Record<string, ScanDetail> = {}) => {
    const receipts = [A, B, C].map((name) => waits(name));
    const asked = after(state, { type: "opened" }, { type: "pile-asked", n: 50 });
    return read(after(asked, { type: "pile-read", n: 50, pile: { receipts, waiting: 0, missing: null } }), details);
  };

  it("that stopped half way is one like any other once it was undone on the Runs page", () => {
    const stopped = answered(ready(), { is: "half", says: "It stopped half way.", rest: ["Its item is still open."] });
    const again = read(stopped, { [A]: half(A) });
    expect(front(openedAgain(again, { [A]: half(A) })).back).toMatchObject({ says: "It stopped half way." });
    const undone = openedAgain(again);
    expect(front(undone)).toMatchObject({ scan: A, back: null, says: "No bank line fits yet." });
    expect([receiptsStatus(undone), click(undone, { reason: "not-a-receipt" })]).toMatchObject([null, { scan: A }]);
    // One that stopped before its file moved was open all along, and what is said of it stays.
    expect(front(openedAgain(read(stopped, {}))).back).toMatchObject({ says: "It stopped half way." });
  });

  it("isn't said to be set aside any more once it was undone on the Runs page", () => {
    const done = answered(ready(), { is: "filed", change: "c1" });
    expect(receiptsView(done, FREE).last).not.toBeNull();
    const undone = openedAgain(done);
    expect([receiptsView(undone, FREE).last, receiptsStatus(undone)]).toEqual([null, null]);
  });

  it("is read again when no answer came: done when it is set aside, else in front with what is so", () => {
    const unheard = answered(ready(), { is: "unheard" });
    expect(front(unheard).back!.says).toMatch(/whether this was set aside/);
    const done = read(unheard, { [A]: { ...half(A), aside: null } });
    expect([front(done).scan, receiptsView(done, FREE).last]).toMatchObject([B, { is: "Set aside", undo: null }]);
    expect(front(read(unheard, {})).back!.says).toMatch(/It was read again, and it isn't set aside\.$/);
    expect(front(read(unheard, { [A]: half(A) })).back!.says).toMatch(/and it's set aside in part\.$/);
  });
});
