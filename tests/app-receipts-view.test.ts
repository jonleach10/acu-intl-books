// What the Receipts screen decides, on Node: which receipt is in front, what a click sends and when it does nothing, what
// becomes of a receipt that wasn't filed, and every word. Made-up data only.

import { describe, expect, it } from "vitest";
import type { FileReceiptBody, FilingOffer, ScanDetail } from "../src/app/api";
import {
  answerOf,
  type FileAnswer,
  type Held,
  linesToAsk,
  noReceipts,
  type ReceiptsAction,
  receiptSaving,
  receiptsCount,
  receiptsReducer,
  type ReceiptsState,
  receiptsStatus,
  receiptsToRead,
  receiptsView,
  receiptToFile,
  unseenToAsk,
} from "../src/app/web/receipts-view";
import { inLine } from "../src/app/web/click-line";
import { lineId } from "../src/app/web/line-choice";
import { bankLine, halfFiled, OFFER, scan, waits, withTip } from "./helpers/receipts-pile";

const FREE: Held = { runIsGoing: false, noUndo: false };
const RUN: Held = { runIsGoing: true, noUndo: true };
const [A, B, C] = ["Example Bakery", "Example Cinema", "Example Florist"] as const;

const after = (state: ReceiptsState, ...actions: ReceiptsAction[]) => actions.reduce(receiptsReducer, state);

/** The one in front has been there for a moment. */
const stood = (state: ReceiptsState) =>
  state.queue[0] === undefined ? state : after(state, { type: "stands", scan: state.queue[0] });

let n = 100;
/** The receipts it asks for are read, and their pictures drawn. */
function read(state: ReceiptsState, details: Record<string, ScanDetail> = {}): ReceiptsState {
  const all = receiptsToRead(state).reduce((to, id) => {
    const asked = ++n;
    return after(
      to,
      { type: "asked", scan: id, n: asked },
      { type: "read", scan: id, n: asked, detail: details[id] ?? scan(id) },
      { type: "picture", scan: id, is: "shown" },
    );
  }, state);
  return stood(all);
}
function pile(names: readonly string[], details: Record<string, ScanDetail> = {}, waiting = 0): ReceiptsState {
  const receipts = names.map((name) => waits(name));
  const asked = after(noReceipts, { type: "pile-asked", n: 1 });
  return read(after(asked, { type: "pile-read", n: 1, pile: { receipts, waiting, missing: null } }), details);
}
const onIt = (state: ReceiptsState) => state.queue[0]!;
/** Clicks Yes, File It on the receipt in front. */
function press(state: ReceiptsState, as = 1): ReceiptsState {
  const saves = receiptToFile(state, onIt(state));
  if (saves === null) throw new Error("The click does nothing");
  return after(state, { type: "joined", n: as, saves, runIsGoing: false, undoing: false });
}
const answered = (state: ReceiptsState, answer: FileAnswer) => stood(after(state, { type: "answered", n: 1, answer }));
const front = (state: ReceiptsState, held = FREE) => receiptsView(state, held).front!;

describe("Yes, File It", () => {
  it("sends the line's name and the mark on screen, and nothing else", () => {
    expect(receiptToFile(pile([A]), A)).toEqual({
      scan: A,
      name: `${A}, 05.10.2026, €13.40`,
      body: { line: { year: 2026, key: `key ${A}` }, mark: "mark-1" },
      finishes: false,
    });
  });

  it("shows the next receipt at once, already read, and files it too while the first is being saved", () => {
    const saving = press(pile([A, B, C]));
    expect(front(saving)).toMatchObject({ scan: B, lines: [{ vendor: B }], file: { label: "Yes, File It" } });
    const drawn = read(saving);
    expect(front(drawn).file).toMatchObject({ inert: false, waits: null });
    const two = press(drawn, 2);
    expect([two.queue, inLine(two.line).map((c) => [c.scan, c.behind])]).toEqual([
      [C],
      [
        [A, false],
        [B, true],
      ],
    ]);
    expect(two.line.going?.scan).toBe(A);
    // The second of a double click.
    const again = { type: "joined", n: 3, saves: receiptToFile(drawn, B)!, runIsGoing: false, undoing: false } as const;
    expect(after(two, again)).toBe(two);
  });

  it("files nothing for a click made on another receipt", () => {
    expect(receiptToFile(pile([A, B]), B)).toBeNull();
  });

  it("is unavailable for the moment after a receipt takes another's place, and says nothing of it", () => {
    const next = after(pile([A, B]), { type: "later", scan: A });
    expect(front(next).file).toMatchObject({ inert: true, waits: null });
    expect(receiptToFile(next, B)).toBeNull();
    // A moment that was another's doesn't count.
    expect(front(after(next, { type: "stands", scan: A })).file?.inert).toBe(true);
    expect(front(after(next, { type: "stands", scan: B })).file?.inert).toBe(false);
    // What the admin has to give is asked at once, so that nothing moves when the moment is over.
    const asks = pile([A, B], { [B]: scan(B, { bank: { says: null, lines: [withTip(B)] } }) });
    const up = after(asks, { type: "later", scan: A });
    expect(front(up).file?.waits).toBe("Say why the amounts differ first.");
  });

  it("is there at once for the first receipt, and after a moment for one that came back: a click may be another's", () => {
    const receipts = [waits(A), waits(B)];
    const asked = after(noReceipts, { type: "pile-asked", n: 1 });
    const first = after(asked, { type: "pile-read", n: 1, pile: { receipts, waiting: 0, missing: null } });
    const back = after(press(pile([A, B])), { type: "answered", n: 1, answer: { is: "failed", says: "No." } });
    expect([first.stands, back.stands, front(back).file?.inert]).toEqual([A, null, true]);
    expect(front(read(back)).file?.inert).toBe(false);
  });

  it("waits for the receipt's own first page, also when it was on screen before", () => {
    const gone = after(pile([A]), { type: "picture-gone", scan: A });
    expect(front(gone).file).toMatchObject({ inert: true, waits: "Waiting for the receipt's picture..." });
    expect(receiptToFile(gone, onIt(gone))).toBeNull();
  });

  it("says while a run is going that it's saved after it, and is sent then", () => {
    const state = pile([A]);
    expect(front(state, RUN)).toMatchObject({
      lines: [{ vendor: A }],
      file: { inert: false, waits: "A run is going. This is saved once it ends." },
    });
    const saves = receiptToFile(state, A)!;
    const waiting = after(state, { type: "joined", n: 1, saves, runIsGoing: true, undoing: false });
    expect([waiting.line.going, waiting.queue]).toEqual([null, []]);
    expect(receiptsView(waiting, RUN)).toMatchObject({
      saving: { says: "1 receipt waits for the run to end" },
      end: { title: "Waiting for the run to end" },
    });
    expect(after(waiting, { type: "run-over" }).line.going?.scan).toBe(A);
  });
});

describe("what was read ahead", () => {
  const onA = { bank: { says: null, lines: [bankLine(A)] } };

  it("is read again once another receipt takes a line it offers, and can't be filed until then", () => {
    const filed = answered(press(pile([A, B], { [B]: scan(B, onA) })), { is: "filed", change: "c1" });
    expect(front(filed).file).toMatchObject({ inert: true, waits: "Reading the receipt again..." });
    expect([receiptToFile(filed, B), receiptsToRead(filed)]).toEqual([null, [B]]);
  });

  it("is kept when the line it offers is another one", () => {
    const filed = answered(press(pile([A, B])), { is: "filed", change: "c1" });
    expect([front(filed).file?.inert, receiptsToRead(filed)]).toEqual([false, []]);
  });

  it("is read again when the pile is, as after a run or an undo", () => {
    const again = after(pile([A, B]), { type: "pile-asked", n: 2 });
    expect([receiptsToRead(again), front(again).file?.inert]).toEqual([[A, B], true]);
  });

  it("waits a moment before it can be filed, when the offer under the button is another one by then", () => {
    const again = after(pile([A]), { type: "pile-asked", n: 2 }, { type: "asked", scan: A, n: 3 });
    const read = (mark: string) => {
      const lines = [bankLine(A, { file: { ...OFFER, mark } })];
      return after(again, { type: "read", scan: A, n: 3, detail: scan(A, { bank: { says: null, lines } }) });
    };
    expect(receiptToFile(read("mark-2"), A)).toBeNull();
    expect(receiptToFile(stood(read("mark-2")), A)?.body.mark).toBe("mark-2");
    // The same offer read again is the one that was there.
    expect(receiptToFile(read("mark-1"), A)?.body.mark).toBe("mark-1");
  });
});

describe("the word on a total", () => {
  const asking = (total: string) => {
    const needs = { field: "total" as const, why: `Say whether the total is ${total}.` };
    const file = { ...OFFER, mark: `mark ${total}`, needs };
    return scan(A, { bank: { says: null, lines: [bankLine(A, { file })] } });
  };
  const ticked = () => after(pile([A], { [A]: asking("€13.40") }), tick);
  const tick: ReceiptsAction = { type: "chosen", scan: A, choice: { isTotalRight: true } };
  const again = (total: string) => {
    const refused = answered(press(ticked()), { is: "refused", says: "It changed." });
    return front(read(refused, { [A]: asking(total) }));
  };

  it("is taken back when the receipt is read again and asks about another one", () => {
    expect(again("€15.00")).toMatchObject({ total: { isRight: false }, file: { inert: true } });
    expect(again("€13.40")).toMatchObject({ total: { isRight: true }, file: { inert: false } });
  });
});

describe("what an offer asks for", () => {
  it("is why the amounts differ: Tip, or another reason in words", () => {
    const bank = { says: null, lines: [withTip(A)] };
    const state = pile([A], { [A]: scan(A, { bank }) });
    const choose = (choice: object) => after(state, { type: "chosen", scan: A, choice });
    const reason = (s: ReceiptsState) => (receiptToFile(s, onIt(s))?.body as FileReceiptBody | undefined)?.reason;
    expect(front(state)).toMatchObject({
      notes: ["The bank took €13.40, and the receipt says €12.00."],
      reason: { why: { tip: false, other: false }, text: null },
      file: { inert: true, waits: "Say why the amounts differ first." },
      focus: "says",
    });
    expect(reason(state)).toBeUndefined();
    expect(reason(choose({ why: "tip" }))).toEqual({ kind: "tip" });
    expect(front(choose({ why: "other", text: " " })).file?.inert).toBe(true);
    expect(reason(choose({ why: "other", text: " A deposit " }))).toEqual({ kind: "other", text: "A deposit" });
  });

  it("offers no tip when the bank took less, and shows the field at once", () => {
    const file = { ...withTip(A).file!, differs: { tipOffered: false } };
    const state = pile([A], { [A]: scan(A, { bank: { says: null, lines: [bankLine(A, { file })] } }) });
    expect(front(state).reason).toEqual({ why: null, text: "" });
    const typed = after(state, { type: "chosen", scan: A, choice: { text: "A discount" } });
    expect(receiptToFile(typed, onIt(typed))?.body).toMatchObject({ reason: { kind: "other", text: "A discount" } });
  });

  it("is the admin's word on a total that isn't sure, and the reason too when both are missing", () => {
    const why = "The receipt's total isn't sure.";
    const file = { ...withTip(A).file!, needs: { field: "total" as const, why } };
    const state = pile([A], { [A]: scan(A, { bank: { says: null, lines: [bankLine(A, { file })] } }) });
    expect(front(state)).toMatchObject({ total: { says: why, isRight: false }, file: { inert: true } });
    const right = after(state, { type: "chosen", scan: A, choice: { isTotalRight: true } });
    expect(front(right).file).toMatchObject({ inert: true, waits: "Say why the amounts differ first." });
    const both = after(right, { type: "chosen", scan: A, choice: { why: "tip" } });
    expect(receiptToFile(both, onIt(both))?.body).toMatchObject({ isTotalRight: true, reason: { kind: "tip" } });
  });

  it("shows a doubt that stands beside a line that fits", () => {
    const reason = "This receipt was taken off this bank line before.";
    expect(front(pile([A], { [A]: scan(A, { reason }) }))).toMatchObject({ notes: [reason], file: { inert: false } });
  });

  describe("and what it does", () => {
    const facts = (over: Partial<FilingOffer>) => {
      const file = { ...OFFER, ...over };
      return front(pile([A], { [A]: scan(A, { bank: { says: null, lines: [bankLine(A, { file })] } }) })).facts;
    };

    it("is what the receipt reads as, the folder and the name its file gets, and the note, before the click", () => {
      expect(facts({ note: "Missing receipt form" })).toEqual([
        { term: "Reads As", texts: ["Example Bakery, 05.10.2026, €13.40", "Receipt, paid by card"] },
        { term: "Files To", texts: ["(10) October 2026 Receipts", "Example Bakery_€13.40_05.10.2026.pdf"] },
        { term: "Note in Details", texts: ["Missing receipt form"] },
      ]);
    });

    it.each([
      [{ kind: "invoice", paidBy: "transfer" }, ["€13.40", "Invoice, paid by transfer"]],
      [{ kind: "", paidBy: "cash" }, ["€13.40", "Paid in cash"]],
      [{ kind: "", paidBy: "" }, ["€13.40"]],
    ])("leaves out what isn't known: %o", (reads, texts) => {
      const known = { vendor: "", date: "", total: "€13.40", ...reads };
      expect(facts({ reads: known })[0]).toEqual({ term: "Reads As", texts });
    });

    it("isn't told of one that can't be filed here", () => {
      const state = after(pile([A]), { type: "picture", scan: A, is: "failed" });
      expect(front(state).facts).toEqual([]);
    });
  });
});

describe("one that wasn't filed", () => {
  const typed = (state: ReceiptsState) => after(state, { type: "chosen", scan: B, choice: { text: "A deposit" } });

  it("is in front again with why, and can be filed again", () => {
    const failed = answered(typed(press(pile([A, B]))), { is: "failed", says: "Google didn't answer. Try again." });
    expect(receiptsToRead(failed)).toEqual([A]);
    const back = read(failed);
    const says = "This wasn't filed: Google didn't answer. Try again.";
    expect(back.queue).toEqual([A, B]);
    expect(front(back)).toMatchObject({ scan: A, back: { says }, file: { inert: false }, focus: "says" });
    expect([back.chosen[B]?.text, back.filed, back.last]).toEqual(["A deposit", [], null]);
  });

  it("is read again when something changed, and shows the line as it is now", () => {
    const back = answered(press(pile([A, B])), { is: "refused", says: "It changed. Here is how it stands now." });
    expect(front(back).file).toMatchObject({ inert: true, waits: "Reading the receipt again..." });
    expect(receiptsToRead(back)).toEqual([A]);
    const file = { ...OFFER, mark: "mark-2" };
    const now = read(back, { [A]: scan(A, { bank: { says: null, lines: [bankLine(A, { file })] } }) });
    expect(front(now).back?.says).toBe("This wasn't filed: It changed. Here is how it stands now.");
    expect(receiptToFile(now, onIt(now))?.body.mark).toBe("mark-2");
  });

  it("leaves the pile when it was filed elsewhere, and the screen says so", () => {
    const back = answered(press(pile([A, B])), { is: "refused", says: "That bank line has a receipt." });
    const now = read(back, { [A]: scan(A, { state: "filed", bank: null }) });
    expect(now.queue).toEqual([B]);
    expect(receiptsView(now, FREE).notices).toEqual([
      `${A}, 05.10.2026, €13.40 doesn't wait any more: It was filed or set aside elsewhere.`,
    ]);
  });

  describe("that stopped half way", () => {
    const HALF: FileAnswer = {
      is: "half",
      says: "It stopped half way.",
      rest: ["It's on its line.", "It didn't move."],
    };
    const stopped = () => answered(press(pile([A, B])), HALF);
    const halfDone = () => read(stopped(), { [A]: halfFiled(A) });
    const REST = { line: { year: 2026, key: `key ${A}` }, mark: "mark-rest" };

    it("says what is done and is read again, and stays though it is filed", () => {
      const rest = ["It's on its line.", "It didn't move."];
      expect([receiptsToRead(stopped()), front(stopped()).file?.inert]).toEqual([[A], true]);
      expect(halfDone().queue).toEqual([A, B]);
      expect(front(halfDone())).toMatchObject({
        back: { says: "It stopped half way.", rest },
        says: "This one is filed in part.",
        notes: [],
        lines: [{ vendor: A, says: null }],
        file: { label: "Finish Filing", inert: false },
      });
    });

    it("is finished with the line it is on and the mark of the rest, and still can be after that failed", () => {
      expect(receiptToFile(halfDone(), A)).toMatchObject({ body: REST, finishes: true });
      const failed = read(answered(press(halfDone()), { is: "failed", says: "No." }), { [A]: halfFiled(A) });
      expect(front(failed).back?.says).toBe("The rest wasn't done: No.");
      expect(receiptToFile(failed, A)?.body).toEqual(REST);
    });

    it("is there after a reload too, among those to look at, and says what it is", () => {
      const state = pile([A], { [A]: halfFiled(A) });
      expect(front(state)).toMatchObject({
        back: null,
        says: "This one is filed in part.",
        notes: ["It's on its bank line, and the rest of filing it isn't done."],
        file: { label: "Finish Filing", inert: false },
      });
      expect(receiptToFile(state, A)?.body).toEqual(REST);
    });

    it("asks for the word on the total when the rest needs it", () => {
      const needs = { field: "total" as const, why: "The receipt's total isn't sure." };
      const state = pile([A], { [A]: halfFiled(A, { needs }) });
      expect(front(state)).toMatchObject({ total: { says: needs.why, isRight: false }, file: { inert: true } });
      const right = after(state, { type: "chosen", scan: A, choice: { isTotalRight: true } });
      expect(receiptToFile(right, A)?.body).toEqual({ ...REST, isTotalRight: true });
    });

    it("before it was on its line is filed as any other, with why", () => {
      const state = read(stopped());
      expect(front(state)).toMatchObject({
        back: { says: "It stopped half way." },
        says: "This looks like its bank line.",
        file: { label: "Yes, File It", inert: false },
      });
    });

    it("is told as filed in part when no answer came", () => {
      const state = read(answered(press(pile([A, B])), { is: "unheard" }), { [A]: halfFiled(A) });
      expect(front(state)).toMatchObject({
        back: { says: "No answer came when you filed this. It was read again, and it's filed in part." },
        file: { label: "Finish Filing" },
      });
      expect([state.filed, state.last]).toEqual([[], null]);
    });
  });

  describe("when no answer came", () => {
    const unheard = () => answered(press(pile([A, B])), { is: "unheard" });

    it("isn't told as filed or as not filed until it was read again", () => {
      const state = unheard();
      expect(front(state)).toMatchObject({
        scan: A,
        back: { says: "No answer came, so it isn't known whether this was filed. It has to be read again first." },
        file: { inert: true },
      });
      expect([state.filed, state.last, receiptsToRead(state)]).toEqual([[], null, [A]]);
    });

    it("is told as not filed when it is still open", () => {
      expect(front(read(unheard()))).toMatchObject({
        back: { says: "No answer came when you filed this. It was read again, and it isn't filed." },
        file: { inert: false },
      });
    });

    it.each<[string, ScanDetail]>([
      ["was set aside", scan(A, { state: "set-aside", bank: null })],
      ["is on another line", { ...halfFiled(B), id: A, finish: null }],
    ])("isn't told as filed when it %s by then", (_, detail) => {
      const state = read(unheard(), { [A]: detail });
      expect([state.queue, state.filed, receiptsView(state, FREE).last]).toEqual([[B], [], null]);
      expect(receiptsView(state, FREE).notices).toEqual([
        `${A}, 05.10.2026, €13.40 doesn't wait any more: It was filed or set aside elsewhere.`,
      ]);
    });

    it("is told as filed when it is filed, with no undo here", () => {
      const state = read(unheard(), { [A]: { ...halfFiled(A), finish: null } });
      expect(state.queue).toEqual([B]);
      const note = "To undo it, open the Runs page.";
      expect(receiptsView(state, FREE).last).toEqual({
        is: "Filed",
        name: `${A}, 05.10.2026, €13.40`,
        undo: null,
        note,
      });
    });

    it("says so when it can't be read again either, and can be tried again", () => {
      const asked = after(unheard(), { type: "asked", scan: A, n: 7 });
      const failed = after(asked, { type: "read-failed", scan: A, n: 7, message: "Couldn't read the receipts." });
      expect(front(failed)).toMatchObject({ problem: "Couldn't read the receipts.", file: { inert: true } });
      expect(receiptsToRead(failed)).toEqual([]);
      expect(receiptsToRead(after(failed, { type: "again", scan: A }))).toEqual([A]);
    });
  });

  it.each([
    [200, { change: "c1" }, { is: "filed", change: "c1" }],
    // Half a filing: its undo would leave the receipt on its line, so none is offered.
    [200, { change: "c2", onlyTheRest: true as const }, { is: "filed", change: null }],
    [409, { error: "It changed.", offer: OFFER }, { is: "refused", says: "It changed." }],
    [409, { error: "A run is going.", runGoing: true as const }, { is: "run" }],
    [409, { error: "Not yet.", notYetMs: 1000 }, { is: "not-yet", ms: 1000 }],
    [422, { error: "Not there.", offer: null }, { is: "refused", says: "Not there." }],
    // Settings or the run lock, not this receipt: the next one would be refused too.
    [
      422,
      { error: "Settings need fixing.", refusesAll: true as const },
      { is: "failed", says: "Settings need fixing." },
    ],
    [
      502,
      { error: "It stopped.", done: ["One."], left: ["Two."] },
      { is: "half", says: "It stopped.", rest: ["One.", "Two."] },
    ],
    [502, { error: "Google didn't answer." }, { is: "failed", says: "Google didn't answer." }],
    // Nothing says that this one wrote nothing.
    [500, { error: "Internal Server Error" }, { is: "unheard" }],
  ])("a %i with %o", (status, body, answer) => {
    expect(answerOf(status, body)).toEqual(answer);
  });
});

describe("the pile", () => {
  const readAs = (state: ReceiptsState, asked: number, names: readonly string[]) =>
    after(state, { type: "pile-asked", n: asked }, { type: "pile-read", n: asked, pile: pileOf(names) });
  const pileOf = (names: readonly string[]) => ({
    receipts: names.map((name) => waits(name)),
    waiting: 0,
    missing: null,
  });

  it("keeps the receipt in front there when it is read again", () => {
    const left = after(pile([A, B, C]), { type: "later", scan: A });
    expect(readAs(left, 2, [C, A, B])).toMatchObject({ queue: [B, C], later: [A] });
  });

  it("isn't given back one that was filed since the read was asked for, or is being filed", () => {
    const asked = after(press(pile([A, B])), { type: "pile-asked", n: 2 });
    const old: ReceiptsAction = { type: "pile-read", n: 2, pile: pileOf([A, B]) };
    expect(after(asked, old).queue).toEqual([B]);
    const filed = after(answered(asked, { is: "filed", change: "c1" }), old);
    expect(filed.queue).toEqual([B]);
    // A read from after it says that it was taken off its line.
    expect(readAs(filed, 3, [A, B])).toMatchObject({ queue: [B, A], filed: [] });
  });

  it("keeps one whose answer never came, whatever the list says of it, until it is read", () => {
    const unheard = answered(press(pile([A, B])), { is: "unheard" });
    expect(readAs(unheard, 2, [B]).queue).toEqual([A, B]);
  });

  it("passes over an answer older than the newest read, and keeps what it has when a read fails", () => {
    const state = after(pile([A]), { type: "pile-asked", n: 2 });
    expect(after(state, { type: "pile-read", n: 1, pile: pileOf([B]) })).toBe(state);
    const failed = after(state, { type: "pile-failed", n: 2, message: "Couldn't read the receipts." });
    expect(front(failed).scan).toBe(A);
    expect(receiptsView(failed, FREE).notices).toEqual([
      "Couldn't read the receipts. These are the receipts as they were read before.",
    ]);
  });

  it("says once, over the receipts, that a month has two folders, until a read says so no more (#683)", () => {
    const twoFolders = ["October 2026 has two folders in Google Drive."];
    const asked = after(pile([A, B]), { type: "pile-asked", n: 2 });
    const told = after(asked, { type: "pile-read", n: 2, pile: { ...pileOf([A, B]), twoFolders } });
    const later = after(told, { type: "later", scan: A });
    expect([told, later].map((state) => receiptsView(state, FREE).notices)).toEqual([twoFolders, twoFolders]);
    expect(receiptsView(readAs(later, 3, [A, B]), FREE).notices).toEqual([]);
  });

  it("says why it couldn't be read the first time, and counts nothing", () => {
    const asked = after(noReceipts, { type: "pile-asked", n: 1 });
    const failed = after(asked, { type: "pile-failed", n: 1, message: "No." });
    expect(receiptsView(failed, FREE)).toMatchObject({ title: "Receipts", failure: "No.", front: null, end: null });
    expect([receiptsCount(noReceipts), receiptsCount(failed)]).toEqual([null, null]);
  });

  it("is counted in the sidebar, those left for later too", () => {
    const left = after(pile([A, B]), { type: "later", scan: A });
    expect(receiptsCount(left)).toEqual({ shown: "2", said: "2 receipts need you" });
    const missing = "Some items couldn't be read.";
    const short = { ...left, pile: { state: "shown" as const, waiting: 0, missing, twoFolders: [], failure: null } };
    expect(receiptsCount(short)).toEqual({ shown: "2+", said: `At least 2 receipts need you. ${missing}` });
  });
});

describe("a receipt that can't be filed here", () => {
  it("shows why when a page of it is missing, with no line to choose, and only Leave for Later", () => {
    const why = "Not every page of this receipt can be found, so nothing can be done with it yet.";
    expect(front(pile([A], { [A]: scan(A, { reason: why, bank: null }) }))).toMatchObject({
      says: why,
      notes: ["The app can't file this one yet. Click Leave for Later, and tell support."],
      lines: [],
      file: null,
      another: null,
      choose: null,
    });
  });

  it.each([
    ["no page of it can be drawn", (s: ScanDetail) => ({ ...s, pages: 0 }), []],
    ["its page isn't drawn", (s: ScanDetail) => s, [{ type: "picture", scan: A, is: "failed" } as const]],
  ])("has the PDF and no way to file it when %s", (_, detail, actions: ReceiptsAction[]) => {
    const state = after(pile([A], { [A]: detail(scan(A)) }), ...actions);
    const view = receiptsView(state, FREE);
    expect(view.front).toMatchObject({
      problem: "This receipt can't be shown here, so it can't be filed here.",
      pdfs: [{ label: "Open the PDF", address: "/api/scans/Example%20Bakery/pdf" }],
      file: null,
    });
    expect([view.pictures, receiptToFile(state, onIt(state))]).toEqual([[], null]);
  });

  describe("asks why its picture didn't come", () => {
    const NOT_FETCHED = "This receipt couldn't be fetched from Google Drive.";
    const failed = { type: "picture", scan: A, is: "failed" } as const;
    const asked = (state: ReceiptsState) => after(state, { type: "unseen-asked", scan: A, n: 7 });
    const told = (state: ReceiptsState, says: string | null, problemId?: string) =>
      after(asked(state), { type: "unseen-told", scan: A, n: 7, why: { says, problemId } });

    it("once for each read of it, only for the one in front, and never for one that is on screen", () => {
      const state = after(pile([A, B]), { type: "picture", scan: B, is: "failed" });
      expect(unseenToAsk(state)).toBeNull();
      const gone = after(state, failed);
      expect([unseenToAsk(gone), unseenToAsk(asked(gone)), unseenToAsk(told(gone, null))]).toEqual([A, null, null]);
      const again = read(
        after(told(pile([A], { [A]: scan(A, { pages: 0 }) }), "No.", "p1"), { type: "again", scan: A }),
        {
          [A]: scan(A, { pages: 0 }),
        },
      );
      expect(unseenToAsk(again)).toBe(A);
      // What was told stands until the new answer is here.
      expect(front(again)).toMatchObject({ problem: "No.", problemId: "p1" });
    });

    it("and says it with the problem to report, with no word of support beside it", () => {
      const view = front(told(after(pile([A]), failed), "The app isn't signed in.", "p1"));
      expect(view).toMatchObject({ problem: "The app isn't signed in.", problemId: "p1", notes: [], file: null });
    });

    it("and doesn't say twice what stands beside its bank line", () => {
      const missing = scan(A, { pages: 0, reason: NOT_FETCHED, bank: { says: null, lines: [] } });
      const view = front(told(pile([A], { [A]: missing }), NOT_FETCHED, "p1"));
      expect(view).toMatchObject({ says: NOT_FETCHED, problem: expect.stringMatching(/can't be shown here/) });
      expect([view.problemId, view.notes]).toEqual(["p1", []]);
    });

    it("but says it where the amounts that differ stand there instead", () => {
      const missing = scan(A, { pages: 0, reason: NOT_FETCHED, bank: { says: null, lines: [withTip(A)] } });
      const view = front(told(pile([A], { [A]: missing }), NOT_FETCHED, "p1"));
      expect(view).toMatchObject({ problem: NOT_FETCHED, problemId: "p1" });
      expect(view.notes).toEqual([expect.stringMatching(/^The bank took/)]);
    });

    it("and sends nobody to support when it is the app that isn't running", () => {
      const view = front(told(after(pile([A]), failed), "The app isn't running."));
      expect(view).toMatchObject({ problem: "The app isn't running.", problemId: undefined, notes: [] });
    });

    it("and keeps today's words with nothing to report after a refusal", () => {
      const view = front(told(after(pile([A]), failed), null));
      expect(view.problem).toMatch(/can't be shown here/);
      expect([view.problemId, view.notes]).toEqual([undefined, ["Click Leave for Later, and tell support."]]);
    });

    it("and leaves the button to a click's own problem, and an answer to an older question alone", () => {
      const answer = { is: "failed", says: "No.", problemId: "click" } as const;
      const back = after(answered(press(pile([A])), answer), failed);
      expect(front(told(back, "Gone.", "p1"))).toMatchObject({ problem: "Gone.", problemId: undefined });
      const late = after(asked(back), { type: "unseen-told", scan: A, n: 6, why: { says: "Old." } });
      expect(front(late).problem).toMatch(/can't be shown here/);
    });
  });
});

describe("a receipt the Mac is still reading", () => {
  const SLOW = "This receipt is taking a long time to read.";
  const slow = scan(A, { reason: SLOW, stillReading: true, bank: { says: null, lines: [] } });

  it("says so with Try Again, and offers no line to file it on until it is read", () => {
    const state = pile([A, B], { [A]: slow });
    expect(front(state)).toMatchObject({
      problem: SLOW,
      says: "Its bank line shows here once the receipt is read.",
      notes: [],
      choose: null,
      file: null,
    });
    expect([linesToAsk(state)?.search ?? null, receiptToFile(state, A)]).toEqual([null, null]);
  });

  it("stays in the pile when it is on its line already, since there may be more to do", () => {
    const onLine = { ...halfFiled(A), finish: null, reason: SLOW, stillReading: true as const };
    const state = pile([A, B], { [A]: onLine });
    expect([state.queue, front(state).problem]).toEqual([[A, B], SLOW]);
    const unheard = read(answered(press(pile([A, B])), { is: "unheard" }), { [A]: onLine });
    expect(front(unheard).back?.says).toBe(
      "No answer came when you filed this. It was read again, and it's filed in part.",
    );
  });

  it("shows nothing of a line that was picked for it before", () => {
    const picked = bankLine(C);
    const unread = scan(A, { bank: { says: null, lines: [] } });
    const line = { type: "picked" as const, line: lineId(picked) };
    const found = { type: "found" as const, n: 1, found: { lines: [picked], says: null } };
    const chosen = after(
      pile([A, B], { [A]: unread }),
      { type: "lines", scan: A, action: { type: "typed", text: "flor" } },
      { type: "lines", scan: A, action: { type: "searching", n: 1, q: "flor" } },
      { type: "lines", scan: A, action: found },
      { type: "lines", scan: A, action: line },
    );
    expect(front(chosen).pickedLine).not.toBeNull();
    const again = read(after(chosen, { type: "again", scan: A }), { [A]: slow });
    expect(front(again)).toMatchObject({ problem: SLOW, pickedLine: null, facts: [], file: null });
  });

  it("is read again on Try Again, and can then be filed: its picture is still on the page", () => {
    const again = after(pile([A, B], { [A]: slow }), { type: "again", scan: A });
    expect(receiptsToRead(again)).toEqual([A]);
    const state = after(
      again,
      { type: "asked", scan: A, n: 7 },
      { type: "read", scan: A, n: 7, detail: scan(A) },
      { type: "stands", scan: A },
    );
    expect(front(state)).toMatchObject({ problem: null, file: { inert: false, waits: null } });
  });
});

describe("a run that stopped part-way, told by a click that took over its lock", () => {
  const stoppedRun = "The last run (Fill categories) stopped at 1 of 1. What it did is kept.";
  const sent = () => press(pile([A, B, C]));

  it.each<[string, FileAnswer]>([
    ["was filed", { is: "filed", change: "c1", stoppedRun }],
    ["stopped half way", { is: "half", says: "It stopped.", rest: [], stoppedRun }],
  ])("is on the screen and said aloud when the receipt %s, until the next answer", (_, answer) => {
    const told = read(answered(sent(), answer));
    expect(receiptsView(told, FREE).notices).toEqual([stoppedRun]);
    expect(receiptsStatus(told)).toContain(stoppedRun);
    const next = after(told, { type: "later", scan: onIt(told) });
    const saving = press(read(next));
    expect(receiptsView(saving, FREE).notices).toEqual([stoppedRun]);
    expect(receiptsView(answered(saving, { is: "filed", change: "c2" }), FREE).notices).toEqual([]);
  });

  it("stays while those behind it in the line are answered, within seconds", () => {
    const first = read(sent());
    const saves = receiptToFile(first, B)!;
    const two = after(first, { type: "joined", n: 2, saves, runIsGoing: false, undoing: false });
    const told = answered(two, { is: "filed", change: "c1", stoppedRun });
    const both = after(told, { type: "answered", n: 2, answer: { is: "filed", change: "c2" } });
    expect(receiptsView(both, FREE).notices).toEqual([stoppedRun]);
  });

  it("is taken from any answer of the server's", () => {
    expect(answerOf(200, { change: "c1", stoppedRun })).toEqual({ is: "filed", change: "c1", stoppedRun });
    expect(answerOf(502, { error: "No.", left: ["Two."], stoppedRun })).toEqual({
      is: "half",
      says: "No.",
      rest: ["Two."],
      stoppedRun,
    });
  });
});

describe("the pictures", () => {
  it("are all the pages of the receipt in front, and the first of the next one, hidden", () => {
    const three = (name: string) => scan(name, { pages: 3 });
    const state = pile([A, B, C], { [A]: three(A), [B]: three(B) });
    expect(receiptsView(state, FREE).pictures).toEqual([
      { scan: A, hidden: false, pages: [1, 2, 3].map((p) => page(A, p)) },
      { scan: B, hidden: true, pages: [page(B, 1)] },
    ]);
  });
  const page = (name: string, p: number) => ({
    address: `/api/scans/${encodeURIComponent(name)}/pages/${p}`,
    alt: `The receipt, page ${p} of 3`,
  });
});

describe("Undo", () => {
  const filed = () => answered(press(pile([A, B])), { is: "filed", change: "c1" });

  it("is offered on the last one filed, and opens the preview of its change", () => {
    const { last } = receiptsView(filed(), FREE);
    expect(last).toMatchObject({ is: "Filed", undo: { name: `Undo: ${A}, 05.10.2026, €13.40`, disabled: false } });
    const { of, finish } = last!.undo!;
    const open = after(filed(), { type: "undo", action: { type: "undo-opened", of, finish } });
    expect(receiptsView(open, FREE)).toMatchObject({
      asks: { path: "/api/undo/changes/c1" },
      undo: { title: "Undo This Change" },
    });
    // The next filing closes it.
    expect(receiptsView(press(read(open)), FREE).undo).toBeNull();
  });

  it("is unavailable during a run, and not there for one with no change", () => {
    expect(receiptsView(filed(), RUN).last?.undo?.disabled).toBe(true);
    const none = answered(press(pile([A, B])), { is: "filed", change: null });
    expect(receiptsView(none, FREE).last?.undo).toBeNull();
  });

  it("isn't there for one finished after it stopped half way: that Change is the second half alone", () => {
    const finished = answered(press(pile([A, B], { [A]: halfFiled(A) })), { is: "filed", change: "c2" });
    expect(receiptsView(finished, FREE).last).toMatchObject({ undo: null, note: "To undo it, open the Runs page." });
  });

  it("takes the line away once it is undone, and the focus goes to the title when that is closed", () => {
    const { of, finish } = receiptsView(filed(), FREE).last!.undo!;
    const done = { summary: "Undid 1 change", undone: ["Filed it"], kept: [], missed: [] };
    const undone = after(
      filed(),
      { type: "undo", action: { type: "undo-opened", of, finish } },
      { type: "undo", action: { type: "change-undone", n: 2, done } },
    );
    expect(receiptsView(undone, FREE)).toMatchObject({ last: null, undo: { result: "Undid 1 change" } });
    const closed = after(undone, { type: "undo", action: { type: "undo-cancelled" } });
    expect(receiptsView(closed, FREE)).toMatchObject({ undo: null, undoFocus: { at: "home" } });
  });
});

describe("Leave for Later", () => {
  it("takes the receipt off the pile until the end, once for each click on it", () => {
    const left = after(pile([A, B]), { type: "later", scan: A });
    expect(left).toMatchObject({ queue: [B], later: [A] });
    expect(after(left, { type: "later", scan: A })).toBe(left);
    expect(after(left, { type: "take-up-later" })).toMatchObject({ queue: [B, A], later: [] });
  });
});

describe("the older receipts", () => {
  const [OLD, OLDER] = ["Example Garage", "Example Hotel"] as const;
  const mixed = (fresh: readonly string[], older: readonly string[] = [OLD, OLDER], asked = 1) => ({
    type: "pile-read" as const,
    n: asked,
    pile: {
      receipts: [...fresh.map((name) => waits(name)), ...older.map((name) => waits(name, { isOlder: true }))],
      waiting: 3,
      missing: null,
    },
  });
  const start = (fresh: readonly string[], older?: readonly string[]) =>
    read(after(noReceipts, { type: "pile-asked", n: 1 }, mixed(fresh, older)));
  const cross = (state: ReceiptsState) => read(after(state, { type: "other-pile" }));
  const view = (state: ReceiptsState) => receiptsView(state, FREE);

  it("wait behind the new ones, which alone are counted", () => {
    const state = start([A, B]);
    expect(receiptsCount(state)).toEqual({ shown: "2", said: "2 receipts need you" });
    expect(view(state)).toMatchObject({
      title: "2 receipts to go",
      front: { scan: A },
      other: {
        says: "Older receipts: 2 have no decision yet. Go through some whenever you like.",
        label: "Go Through Older Ones",
      },
    });
    expect(view(start([A], [OLD])).other?.says).toBe(
      "Older receipts: 1 has no decision yet. Go through it whenever you like.",
    );
    expect(view(start([A], [])).other).toBeNull();
  });

  it("are on the same screen, and the way back is there", () => {
    const state = cross(start([A]));
    expect(view(state)).toMatchObject({
      title: "Older receipts: 2 to go",
      front: { scan: OLD },
      other: { says: "1 new receipt needs you.", label: "Back to New Receipts" },
    });
    expect(receiptsCount(state)?.shown).toBe("1");
    expect(view(cross(state))).toMatchObject({ title: "1 receipt to go", front: { scan: A } });
    expect(view(cross(start([]))).other?.says).toBe("No new receipts need you.");
  });

  it("are filed as any other, and only once the first one has stood there", () => {
    const crossed = after(start([]), { type: "other-pile" });
    // The button may be clicked twice.
    expect(crossed.stands).toBeNull();
    const filed = answered(press(read(crossed)), { is: "filed", change: "c1" });
    expect(view(filed)).toMatchObject({ title: "Older receipts: 1 to go", last: { is: "Filed" } });
  });

  it("have an end of their own, which doesn't count the new ones", () => {
    const state = answered(press(start([A])), { is: "filed", change: "c1" });
    expect(view(state).end).toMatchObject({ title: "All done", says: "1 receipt filed, 3 wait for the bank." });
    const left = after(cross(state), { type: "later", scan: OLD }, { type: "later", scan: OLDER });
    expect(view(left).end).toEqual({ title: "All done", says: "2 left for later.", again: "Look at Those You Left" });
    expect(after(left, { type: "take-up-later" }).queue).toEqual([OLD, OLDER]);
    const none = after(cross(start([A])), { type: "pile-asked", n: 2 });
    // What is in front stays until it is read again.
    const [front] = none.queue;
    const settled = after(none, mixed([A], [], 2), { type: "asked", scan: front!, n: 9 });
    expect(view(settled).end).toMatchObject({
      title: "No older receipts need you",
      says: "Each has a decision, or waits for the bank.",
    });
  });

  it("are named when there is no new one", () => {
    expect(view(start([])).end?.title).toBe("No new receipts need you");
  });

  it("stay behind the new ones when the pile is read again, and those left stay left", () => {
    const left = after(cross(start([A])), { type: "later", scan: OLD }, { type: "pile-asked", n: 2 });
    expect(after(left, mixed([A, B], [OLD, OLDER], 2))).toMatchObject({ queue: [OLDER], rest: [A, B], later: [OLD] });
  });

  it("are left when the screen is opened again, unless one of them wasn't filed", () => {
    const left = after(cross(start([A])), { type: "later", scan: OLD });
    expect(after(left, { type: "opened" })).toMatchObject({ inOlder: false, queue: [A], rest: [OLDER], later: [OLD] });
    const back = answered(press(cross(start([A]))), { is: "failed", says: "Nothing was changed." });
    expect(after(back, { type: "opened" })).toMatchObject({ inOlder: true, queue: [OLD, OLDER] });
  });

  it("has one that wasn't filed in front, in its own pile, which alone is counted", () => {
    const failed = { is: "failed", says: "Nothing was changed." } as const;
    const back = answered(cross(press(start([A, B]))), failed);
    expect(view(back)).toMatchObject({ title: "2 receipts to go", front: { scan: A } });
    expect(view(back).other?.says).toBe("Older receipts: 2 have no decision yet. Go through some whenever you like.");
    expect(cross(back)).toMatchObject({ queue: [OLD, OLDER], rest: [A, B] });
    const older = answered(cross(press(cross(start([A])))), failed);
    expect(view(older)).toMatchObject({ title: "Older receipts: 2 to go", front: { scan: OLD } });
    expect(view(older).other?.says).toBe("1 new receipt needs you.");
  });

  it("has one that stopped half way with the new ones once it reads as on its line, whatever its month", () => {
    const stopped = (is: "half" | "unheard") =>
      answered(press(cross(start([A]))), is === "half" ? { is, says: "It stopped half way.", rest: [] } : { is });
    for (const is of ["half", "unheard"] as const) {
      const half = read(stopped(is), { [OLD]: halfFiled(OLD) });
      expect(receiptsCount(half)?.shown).toBe("2");
      expect(view(half)).toMatchObject({ title: "2 receipts to go", front: { scan: OLD } });
      expect(view(half).other?.says).toBe("Older receipts: 1 has no decision yet. Go through it whenever you like.");
    }
    // Not on its line yet, it is filed as any other, and stays where the next read of the pile has it.
    expect(view(read(stopped("half"))).title).toBe("Older receipts: 2 to go");
  });
});

describe("a receipt a link opens the screen on", () => {
  const OLD = "Example Garage";
  const piled = (n: number, ...names: string[]): ReceiptsAction => {
    const receipts = names.map((name) => waits(name, { isOlder: name === OLD }));
    return { type: "pile-read", n, pile: { receipts, waiting: 0, missing: null } };
  };
  const start = (...names: string[]) => read(after(noReceipts, { type: "pile-asked", n: 1 }, piled(1, ...names)));
  const opened = (asked: string | null): ReceiptsAction => ({ type: "opened", asked });

  it("is in front at once, and no click can be meant for the one before it", () => {
    const state = after(start(A, B, C), opened(C));
    expect(state).toMatchObject({ queue: [C, A, B], stands: null });
    expect(front(stood(state)).scan).toBe(C);
  });

  it("is in front from the older ones too, and when it was left for later", () => {
    expect(after(start(A, OLD), opened(OLD))).toMatchObject({ inOlder: true, queue: [OLD], rest: [A] });
    const left = after(
      start(A, B),
      { type: "later", scan: A },
      { type: "stands", scan: B },
      { type: "later", scan: B },
    );
    expect(after(left, opened(B))).toMatchObject({ queue: [B, A], later: [] });
  });

  it("is in front once the pile is there, and only then: the next read leaves the front as it is", () => {
    const first = after(noReceipts, opened(B), { type: "pile-asked", n: 1 }, piled(1, A, B, C));
    expect(first.queue).toEqual([B, A, C]);
    const next = after(stood(first), { type: "later", scan: B }, { type: "pile-asked", n: 2 }, piled(2, A, B, C));
    expect(next).toMatchObject({ queue: [A, C], later: [B] });
  });

  it("isn't brought back when the admin went on from it before the pile was read again, nor told as gone", () => {
    const asked = after(start(A, B), opened(B), { type: "pile-asked", n: 2 }, { type: "stands", scan: B });
    const left = after(asked, { type: "later", scan: B }, piled(2, A, B));
    expect(left).toMatchObject({ queue: [A], later: [B], gone: null });
    const saving = after(press(read(asked)), piled(2, A, B));
    expect(saving).toMatchObject({ queue: [A], line: { going: { scan: B } }, gone: null });
    const older = after(start(A, OLD), opened(OLD), { type: "pile-asked", n: 2 }, { type: "other-pile" });
    expect(after(older, piled(2, A, OLD))).toMatchObject({ inOlder: false, queue: [A], gone: null });
  });

  it("that doesn't wait any more is told, and the others are there", () => {
    const says = (state: ReceiptsState) => receiptsView(state, FREE).notices;
    const known = after(start(A, B), opened(B), { type: "pile-asked", n: 2 }, piled(2, A));
    expect(known.queue).toEqual([A]);
    expect(says(known)).toEqual([
      `${B}, 05.10.2026, €13.40 doesn't wait any more: It was filed or set aside elsewhere.`,
    ]);
    const unknown = after(noReceipts, opened("gone"), { type: "pile-asked", n: 1 }, piled(1, A));
    expect(says(unknown)).toEqual(["That receipt doesn't wait any more: It was filed or set aside elsewhere."]);
  });

  it("isn't told as filed elsewhere while the admin's own filing of it is on its way", () => {
    const filing = press(start(A, B));
    const state = after(filing, opened(A), { type: "pile-asked", n: 2 }, piled(2, A, B));
    expect(state).toMatchObject({ queue: [B], line: { going: { scan: A } }, gone: null, askedFor: null });
  });

  it("is nobody's when the screen is opened without one", () => {
    expect(after(start(A, B), opened(null), { type: "pile-asked", n: 2 }, piled(2, A, B))).toMatchObject({
      ...{ queue: [A, B], gone: null },
    });
  });
});

describe("the end", () => {
  const end = (state: ReceiptsState) => receiptsView(state, FREE).end;

  it("isn't told as done while one is being saved", () => {
    const saving = press(pile([A]));
    expect(end(saving)).toMatchObject({ title: "Saving the last one..." });
    expect(receiptSaving(saving)).toBe("1 receipt is still being saved. Try again once it is.");
    expect(receiptSaving(answered(saving, { is: "filed", change: "c1" }))).toBeNull();
  });

  it("says how many were filed, left and wait", () => {
    const filed = answered(press(pile([A, B], {}, 6)), { is: "filed", change: "c1" });
    expect(end(after(filed, { type: "later", scan: B }))).toEqual({
      title: "All done",
      says: "1 receipt filed, 1 left for later, 6 wait for the bank.",
      again: "Look at Those You Left",
    });
  });

  it("has its own words when there was none", () => {
    expect(end(pile([]))).toEqual({
      title: "No receipts need you",
      says: "New ones show here once a run brings them in.",
      again: null,
    });
    expect(end(pile([], {}, 1))?.says).toBe("1 waits for the bank.");
  });
});

describe("what a screen reader hears", () => {
  it("is each new receipt, and how the last click goes and ended", () => {
    const state = pile([A, B]);
    expect(receiptsView(state, FREE).spoken).toBe(`2 receipts to go. ${A}, 05.10.2026, €13.40.`);
    const saving = press(state);
    const name = `${A}, 05.10.2026, €13.40`;
    const half: FileAnswer = { is: "half", says: "It stopped.", rest: ["One.", "Two."] };
    expect([
      receiptsStatus(state),
      receiptsStatus(saving),
      receiptsStatus(answered(saving, { is: "filed", change: "c1" })),
      receiptsStatus(answered(saving, half)),
    ]).toEqual([null, `Saving ${name}...`, `Filed: ${name}`, "It stopped. One. Two."]);
  });
});
