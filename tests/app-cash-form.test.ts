// What the Cash tab's card decides, on Node, in the whole Receipts screen's view model: when it stands there, when it asks for
// a preview, that a click only ever sends the plan on screen, and what becomes of one that wasn't filed. Made-up data only.

import { describe, expect, it } from "vitest";
import type { CashPlace, CashPreview, ScanDetail } from "../src/app/api";
import { CASH_WORDS } from "../src/app/web/cash-form";
import type { FieldAction } from "../src/app/web/choice-field";
import { lineId } from "../src/app/web/line-choice";
import {
  cashAnswerOf,
  cashAsk,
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
  unsavedToKeep,
} from "../src/app/web/receipts-view";
import { bankLine, scan, waits } from "./helpers/receipts-pile";

const FREE: Held = { runIsGoing: false, noUndo: false };
const [A, B] = ["Example Kiosk", "Example Florist"] as const;
const NAME = "Cash, Example Kiosk, 12.10.2026, €8.88";
const PAID_IN_CASH = "It was paid in cash, so no bank line fits.";

/** A receipt that reads as paid in cash. */
const inCash = (name: string, over: Partial<ScanDetail> = {}): ScanDetail =>
  scan(name, {
    fields: { vendor: name, total: "€8.88", date: "12.10.2026", paidBy: "cash", card: "", kind: "receipt" },
    reason: PAID_IN_CASH,
    paidInCash: true,
    canGoOnCash: true,
    bank: { says: null, lines: [] },
    ...over,
  });
const NEW: CashPlace = {
  label: "Example Kiosk, 12.10.2026, €8.88",
  name: NAME,
  says: "Files to: Cash, Example Kiosk, 12.10.2026, €8.88.",
  details: "CASH PAYMENT",
};
const THERE: CashPlace = { ...NEW, says: "Files to the Cash line already there: ...", details: null };
/** The question that comes with a choice. */
const ASKS = "Which one is it?";
const preview = (
  mark = "m1",
  places = [NEW],
  over: Partial<CashPreview> = {},
  asks = places.length > 1 ? ASKS : null,
): CashPreview => ({
  plan: { mark, asks, places, filesTo: { folder: "(10) October 2026 Receipts", name: "Example Kiosk.pdf" } },
  errors: {},
  why: null,
  category: "Supplies",
  categories: ["Books", "Supplies"],
  ...over,
});
/** The florist's, of the second receipt. */
const FLOWERS: CashPlace = { ...NEW, name: "Cash, Example Florist, 12.10.2026, €8.88" };
const FLORIST = preview("m2", [FLOWERS]);
const refused = (over: Partial<CashPreview>): CashPreview => ({ ...preview(), plan: null, ...over });

const after = (state: ReceiptsState, ...actions: ReceiptsAction[]) => actions.reduce(receiptsReducer, state);
const stood = (state: ReceiptsState) =>
  state.queue[0] === undefined ? state : after(state, { type: "stands", scan: state.queue[0] });
let n = 100;
function read(state: ReceiptsState, details: Record<string, ScanDetail> = {}): ReceiptsState {
  return receiptsToRead(state).reduce((to, id) => {
    const asked = ++n;
    return after(
      to,
      { type: "asked", scan: id, n: asked },
      { type: "read", scan: id, n: asked, detail: details[id] ?? inCash(id) },
      { type: "picture", scan: id, is: "shown" },
    );
  }, state);
}
function pile(names: readonly string[], details: Record<string, ScanDetail> = {}): ReceiptsState {
  const asked = after(noReceipts, { type: "pile-asked", n: 1 });
  const receipts = names.map((name) => waits(name));
  return stood(read(after(asked, { type: "pile-read", n: 1, pile: { receipts, waiting: 0, missing: null } }), details));
}
const act = (state: ReceiptsState, action: Extract<ReceiptsAction, { type: "cash" }>["action"], of: string = A) =>
  after(state, { type: "cash", scan: of, action });
/** The preview the card asks for now is asked and comes. */
function shown(state: ReceiptsState, answer = preview()): ReceiptsState {
  const asks = cashAsk(state);
  if (asks === null) throw new Error("Nothing is asked");
  const asked = act(state, { type: "asked", n: ++n, key: asks.key }, asks.scan);
  return stood(act(asked, { type: "previewed", n, preview: answer }, asks.scan));
}
const type = (state: ReceiptsState, field: "vendor" | "total" | "date" | "whatFor", text: string) =>
  act(state, { type: "typed", field, text });
const front = (state: ReceiptsState, held = FREE) => receiptsView(state, held).front!;
const sends = (state: ReceiptsState) => receiptToFile(state, state.queue[0]!);
/** Puts a click in the line, by this number. */
const join = (state: ReceiptsState, saves: ToSave, by = 1, runIsGoing = false): ReceiptsState =>
  stood(after(state, { type: "joined", n: by, saves, runIsGoing, undoing: false }));
const press = (state: ReceiptsState, by = 1, runIsGoing = false) => join(state, sends(state)!, by, runIsGoing);
const answered = (state: ReceiptsState, answer: FileAnswer, by = 1) =>
  stood(after(state, { type: "answered", n: by, answer }));
const askedWith = (state: ReceiptsState) => JSON.parse(cashAsk(state)!.key) as unknown;

describe("where the card stands", () => {
  it("is in the place of the bank lines for a receipt that reads as cash, with the reading in its fields", () => {
    const view = front(pile([A]));
    expect(view).toMatchObject({ says: PAID_IN_CASH, choose: null, lines: [], another: null });
    expect(view.cash!.texts.map((t) => [t.label, t.text])).toEqual([
      ["Vendor", A],
      ["Total", "€8.88"],
      ["Date", "12.10.2026"],
      ["What For", ""],
    ]);
    expect(view.toOther).toEqual({ label: CASH_WORDS.toBank, isOpen: false });
    expect(linesToAsk(pile([A]))).toBeNull();
  });

  it("is one button away for any other receipt with no line to file on", () => {
    const loose = inCash(A, { paidInCash: undefined, fields: null, reason: "No bank line fits yet." });
    const state = pile([A], { [A]: loose });
    expect(front(state)).toMatchObject({ cash: null, toOther: { label: CASH_WORDS.toCash, isOpen: true } });
    const opened = act(state, { type: "open", isOpen: true });
    expect(front(opened)).toMatchObject({ says: CASH_WORDS.goesThere, choose: null });
    expect(front(opened).file).toMatchObject({ inert: true, waits: CASH_WORDS.fillIn });
    // Asked all the same, for the Categories, and an empty field isn't called wrong.
    const answered = shown(opened, refused({ errors: { vendor: "Type a vendor." } }));
    expect(front(answered)).toMatchObject({ file: { inert: true, waits: CASH_WORDS.fillIn } });
    expect(front(answered).cash!.texts[0]!.refusal).toBeNull();
    expect(front(answered).cash!.category.field.keys("ArrowDown")).not.toBeNull();
  });

  it("is among what is behind It's Something Else beside a suggested or a picked bank line, and gives way to it again", () => {
    const aside = { mark: "mark-a", rest: null };
    const open = (state: ReceiptsState) => after(state, { type: "aside", scan: A, action: { type: "open" } });
    const suggested = pile([A], { [A]: scan(A, { aside, canGoOnCash: true }) });
    const other = bankLine(B, { suggested: false });
    const loose = pile([A], { [A]: scan(A, { aside, canGoOnCash: true, bank: { says: null, lines: [other] } }) });
    expect(front(loose).toOther).not.toBeNull();
    const picked = after(loose, { type: "lines", scan: A, action: { type: "picked", line: lineId(other) } });
    for (const state of [suggested, picked]) {
      expect(front(state)).toMatchObject({ cash: null, toOther: null, aside: { reasons: [] } });
      expect(front(open(state)).aside).toMatchObject({ toCash: { label: CASH_WORDS.toCash }, reasons: [{}, {}, {}] });
      const card = act(open(state), { type: "open", isOpen: true });
      expect(front(card)).toMatchObject({
        file: { label: CASH_WORDS.file },
        toOther: { label: CASH_WORDS.toBank },
        aside: { reasons: [], toCash: null },
      });
      expect(front(act(card, { type: "open", isOpen: false })).lines).toHaveLength(1);
    }
    const noClick = pile([A], { [A]: scan(A, { aside }) });
    expect(front(open(noClick)).aside!.toCash).toBeNull();
  });

  it("isn't there, nor the button to it, while the app has no click that files on the Cash tab", () => {
    for (const paidInCash of [true as const, undefined]) {
      const state = pile([A], { [A]: inCash(A, { paidInCash, canGoOnCash: undefined }) });
      expect(front(state)).toMatchObject({ cash: null, toOther: null, choose: { lines: [] } });
      expect(cashAsk(state)).toBeNull();
    }
  });

  it("gives way to the bank lines and comes back with what was typed", () => {
    const typed = type(pile([A]), "whatFor", "Coffee");
    const lines = act(typed, { type: "open", isOpen: false });
    expect(front(lines)).toMatchObject({ cash: null, choose: { lines: [] }, file: null });
    expect(front(act(lines, { type: "open", isOpen: true })).cash!.texts[3]!.text).toBe("Coffee");
  });

  it("isn't there for a receipt that is on a line, has a page missing or can't be shown", () => {
    for (const over of [{ bank: null }, { pages: 0 }, { stillReading: true as const }])
      expect(front(pile([A], { [A]: inCash(A, over) })).cash).toBeNull();
  });
});

describe("the preview", () => {
  it("is asked once when the card opens, with the Category left to the vendor rules", () => {
    const state = pile([A]);
    expect(cashAsk(state)).toMatchObject({ scan: A, afterMs: 0 });
    expect(askedWith(state)).toEqual({ vendor: A, total: "€8.88", date: "12.10.2026", whatFor: "", category: null });
    expect(cashAsk(shown(state))).toBeNull();
  });

  it("is asked again once the typing stops, and nothing can be filed until it is of what the fields hold", () => {
    const typed = type(shown(pile([A])), "total", "€9.99");
    expect(cashAsk(typed)).toMatchObject({ afterMs: 500 });
    expect(front(typed)).toMatchObject({
      file: { inert: true, waits: CASH_WORDS.checking },
      cash: { isPresent: false, says: NEW.says },
    });
    expect(sends(typed)).toBeNull();
    // Back to what was previewed: that one holds.
    expect(sends(stood(type(typed, "total", "€8.88")))).toMatchObject({ body: { mark: "m1" } });
    expect(sends(shown(typed, preview("m2")))).toMatchObject({ body: { mark: "m2" } });
  });

  it("that comes late, for values the fields don't hold any more, is thrown away", () => {
    const first = act(pile([A]), { type: "asked", n: 1, key: cashAsk(pile([A]))!.key });
    const typed = type(first, "total", "€9.99");
    const second = act(typed, { type: "asked", n: 2, key: cashAsk(typed)!.key });
    const late = stood(act(second, { type: "previewed", n: 1, preview: preview() }));
    expect([sends(late), front(late).cash!.says]).toEqual([null, null]);
  });

  it("can't be filed by a click that was on its way when it came", () => {
    const state = pile([A]);
    const asked = act(state, { type: "asked", n: 1, key: cashAsk(state)!.key });
    const now = act(asked, { type: "previewed", n: 1, preview: preview() });
    expect([sends(now), front(now).file]).toEqual([null, { label: CASH_WORDS.file, inert: true, waits: null }]);
    expect(sends(stood(now))).not.toBeNull();
    expect([front(now).said, front(stood(now)).said]).toEqual(["", CASH_WORDS.ready]);
  });

  it("says by field, or in a sentence, what can't be filed", () => {
    const wrong = front(shown(pile([A]), refused({ errors: { total: "Type the total.", category: "Choose." } })));
    expect(wrong.cash!.texts[1]!.refusal).toBe("Type the total.");
    expect(wrong.cash!.category.refusal).toBe("Choose.");
    expect(wrong.file).toMatchObject({ inert: true, waits: null });
    const copy = shown(pile([A]), refused({ why: "This looks like a copy." }));
    expect([front(copy).cash!.why, sends(copy)]).toEqual(["This looks like a copy.", null]);
  });

  it("that didn't come says so, and Try Again asks once more", () => {
    const state = pile([A]);
    const asked = act(state, { type: "asked", n: 1, key: cashAsk(state)!.key });
    const failed = act(asked, { type: "failed", n: 1, message: "Couldn't read it.", problemId: "p1" });
    expect([front(failed).cash!.failure, cashAsk(failed), sends(failed)]).toEqual(["Couldn't read it.", null, null]);
    expect(front(failed).cash!.problemId).toBe("p1");
    expect(cashAsk(act(failed, { type: "again" }))).not.toBeNull();
  });

  it("shows where it goes, its Details and its file, and for a line that is there that only its receipt is filled in", () => {
    const files = { term: "File Goes To", texts: ["(10) October 2026 Receipts", "Example Kiosk.pdf"] };
    expect(front(shown(pile([A]))).cash).toMatchObject({
      says: NEW.says,
      note: null,
      facts: [{ term: "Details", texts: ["CASH PAYMENT"] }, files],
    });
    expect(front(shown(pile([A]), preview("m1", [THERE]))).cash).toMatchObject({
      says: THERE.says,
      note: CASH_WORDS.onLine,
      facts: [files],
    });
  });
});

describe("the Category", () => {
  const category = (state: ReceiptsState) => front(state).cash!.category;

  it("is the vendor rules' until the admin takes another, and follows the vendor until then", () => {
    const state = shown(pile([A]));
    expect(category(state)).toMatchObject({ field: { text: "Supplies" }, says: CASH_WORDS.byRule });
    const other = shown(type(state, "vendor", B), preview("m2", [NEW], { category: "" }));
    expect(category(other)).toMatchObject({ field: { text: "" }, says: null });

    const taken = act(state, { type: "category", does: { do: "pick", value: "Books" } });
    expect(askedWith(taken)).toMatchObject({ category: "Books" });
    expect(category(shown(taken, preview("m2", [NEW], { category: "Books" })))).toMatchObject({ says: null });
  });

  it("asks nothing when its list is only opened and left", () => {
    const state = shown(pile([A]));
    const left = act(act(state, { type: "category", does: { do: "open" } }), {
      type: "category",
      does: { do: "leave" },
    });
    expect([cashAsk(left), sends(stood(left))]).toEqual([null, sends(state)]);
  });

  const does = (state: ReceiptsState, ...actions: FieldAction[]) =>
    actions.reduce((to, action) => act(to, { type: "category", does: action }), state);

  it("stays the vendor rules' when the field is only passed through, before the new vendor's is here", () => {
    const typed = type(shown(pile([A])), "vendor", B);
    for (const passing of [
      [{ do: "leave" }],
      [{ do: "open" }, { do: "move", by: 1 }, { do: "leave" }],
      [{ do: "open" }, { do: "pick", value: "Supplies" }],
      [{ do: "type", text: "Bo" }, { do: "put-back" }, { do: "leave" }],
    ] satisfies FieldAction[][]) {
      const left = does(typed, ...passing);
      expect(askedWith(left)).toMatchObject({ vendor: B, category: null });
      expect(category(shown(left, preview("m2", [NEW], { category: "Books" })))).toMatchObject({
        field: { text: "Books" },
        says: CASH_WORDS.byRule,
      });
    }
  });

  it("stays cleared, or as it was typed, when the field is left once more", () => {
    for (const text of ["", "books"]) {
      const chosen = does(shown(pile([A])), { do: "type", text }, { do: "leave" });
      const held = text === "" ? "" : "Books";
      expect(askedWith(chosen)).toMatchObject({ category: held });
      const again = does(shown(chosen, preview("m2", [NEW], { category: held })), { do: "leave" });
      expect(cashAsk(again)).toBeNull();
      expect(askedWith(type(again, "vendor", B))).toMatchObject({ vendor: B, category: held });
    }
  });

  it("says nothing of a list that isn't here yet", () => {
    expect(category(pile([A])).field.none).toBeNull();
  });

  it("can be cleared, and waits while it is none of the list", () => {
    const typed = (text: string) => act(shown(pile([A])), { type: "category", does: { do: "type", text } });
    expect(askedWith(typed(""))).toMatchObject({ category: "" });
    expect(cashAsk(typed("Boo"))).toBeNull();
    expect(front(typed("Boo")).file).toMatchObject({ inert: true, waits: CASH_WORDS.pickCategory });
  });
});

describe("several lines that fit", () => {
  const PLACES = [THERE, { ...THERE, label: "Another one" }, { ...NEW, label: "New Cash Line" }];

  it("are a choice to make first, and the click sends the one that was made", () => {
    const state = shown(pile([A]), preview("m1", PLACES));
    expect(front(state)).toMatchObject({ file: { inert: true, waits: CASH_WORDS.pickLine }, cash: { says: null } });
    const picked = stood(act(state, { type: "picked", place: 2 }));
    expect(front(picked).cash).toMatchObject({
      says: NEW.says,
      places: [{ isOn: false }, { isOn: false }, { isOn: true }],
    });
    expect(sends(picked)).toEqual({ scan: A, name: NAME, body: { mark: "m1", place: 2 }, finishes: false });
  });

  it("and a new line alone that may be a copy, are never chosen for the admin", () => {
    const alone = [{ ...NEW, label: "New Cash Line" }];
    const state = shown(pile([A]), preview("m1", alone, {}, "This may be one already there."));
    expect(front(state)).toMatchObject({
      file: { inert: true, waits: CASH_WORDS.pickLine },
      cash: { asks: "This may be one already there.", places: [{ label: "New Cash Line", isOn: false }], says: null },
    });
    const picked = stood(act(state, { type: "picked", place: 0 }));
    expect(sends(picked)).toMatchObject({ body: { mark: "m1", place: 0 } });
    // Another line that it may be is another question.
    const typed = type(picked, "whatFor", "Coffee");
    expect(sends(shown(typed, preview("m2", alone, {}, "This may be another one there.")))).toBeNull();
  });

  it("keep the choice through a new preview of the same lines, and lose it when they are others", () => {
    const picked = act(shown(pile([A]), preview("m1", PLACES)), { type: "picked", place: 1 });
    const typed = type(picked, "whatFor", "Coffee");
    expect(sends(shown(typed, preview("m2", PLACES)))).toMatchObject({ body: { mark: "m2", place: 1 } });
    expect(sends(shown(typed, preview("m2", PLACES.slice(1))))).toBeNull();
  });
});

describe("File on Cash Tab", () => {
  it("sends the plan on screen, and the next receipt comes to the front", () => {
    const state = shown(pile([A, B]));
    expect(sends(state)).toEqual({ scan: A, name: NAME, body: { mark: "m1", place: 0 }, finishes: false });
    const saving = press(state);
    expect(saving.queue).toEqual([B]);
    expect(front(saving).file).toMatchObject({ inert: true, waits: CASH_WORDS.checking });
    expect(receiptsStatus(saving)).toBe(`Saving ${NAME}...`);
    const done = answered(saving, { is: "filed", change: "c1" });
    expect(receiptsView(done, FREE).last).toMatchObject({ is: "Filed", name: NAME, undo: { name: `Undo: ${NAME}` } });
  });

  it("does nothing for another receipt or before the picture is there", () => {
    const state = shown(pile([A, B]));
    expect(receiptToFile(state, B)).toBeNull();
    expect(sends(after(state, { type: "picture-gone", scan: A }))).toBeNull();
  });

  it("asks the next one's preview again after a filing: the Cash tab has another line", () => {
    const next = shown(press(shown(pile([A, B]))), FLORIST);
    expect(cashAsk(next)).toBeNull();
    const done = answered(next, { is: "filed", change: "c1" });
    expect([cashAsk(done)?.scan, sends(done)]).toEqual([B, null]);
  });

  it("brings one that was refused back in front with why, what was typed, and a new preview to ask", () => {
    const typed = shown(type(pile([A]), "whatFor", "Coffee"));
    const back = answered(press(typed), { is: "refused", says: "It changed." });
    expect(front(back).back).toEqual({ says: "This wasn't filed: It changed.", rest: [] });
    const now = stood(read(back));
    expect([front(now).cash!.texts[3]!.text, sends(now)]).toEqual(["Coffee", null]);
    expect(cashAsk(now)).not.toBeNull();
  });

  it("tells one with no answer as filed only when it is on the Cash tab", () => {
    const unheard = answered(press(shown(pile([A]))), { is: "unheard" });
    const filed = read(unheard, { [A]: inCash(A, { state: "filed", bank: null, onCash: true }) });
    expect([filed.queue, receiptsView(filed, FREE).last]).toMatchObject([[], { is: "Filed", name: NAME, undo: null }]);
    const elsewhere = read(unheard, { [A]: inCash(A, { state: "filed", bank: null, on: bankLine(A) }) });
    expect(receiptsView(elsewhere, FREE).last).toBeNull();
    expect(front(read(unheard)).back?.says).toContain("it isn't filed");
  });

  it("says what isn't in, though it is filed", () => {
    const missed = "The receipt is filed, but the Needs attention tab may not say so.";
    const answer = cashAnswerOf(200, { change: "c1", missed });
    const done = answered(press(shown(pile([A]))), answer);
    expect(receiptsView(done, FREE).last).toMatchObject({ is: "Filed", note: missed, undo: { label: "Undo" } });
    expect(receiptsStatus(done)).toBe(`Filed: ${NAME}. ${missed}`);
  });
});

describe("in the line of receipts", () => {
  const C = "Example Books";
  /** The kiosk's is on its way, and the florist's waits. */
  const two = (over: Record<string, ScanDetail> = {}) =>
    press(shown(read(press(shown(pile([A, B, C], over))), over), FLORIST), 2);
  const listed = (state: ReceiptsState) =>
    receiptsView(after(state, { type: "line-pressed" }), FREE).saving!.list!.map((c) => [c.name, c.isSent]);

  it("the next one can be filed at once, each is sent when its turn comes, and both are told as not saved", () => {
    const state = two();
    expect(state.line).toMatchObject({ going: { scan: A, behind: false }, waiting: [{ scan: B, behind: true }] });
    expect(listed(state)).toEqual([
      [NAME, true],
      [FLOWERS.name, false],
    ]);
    expect(receiptSaving(state)).toBe("2 receipts are still being saved. Try again once they are.");
    expect(unsavedToKeep(state)).toBe(2);
    expect(quitQuestion(after(state, { type: "quit-asked" }))!.title).toBe("2 receipts aren't saved yet");
    const first = answered(state, { is: "filed", change: "c1" });
    expect(first.line).toMatchObject({ going: { scan: B, body: { mark: "m2", place: 0 } }, waiting: [] });
    expect(receiptsView(first, FREE).last).toMatchObject({ name: NAME, undo: { disabled: true } });
    const both = answered(first, { is: "filed", change: "c2" }, 2);
    expect(receiptsView(both, FREE).last).toMatchObject({ name: FLOWERS.name, undo: { disabled: false } });
  });

  it("one that waits can be taken back, with what was typed, and is previewed again", () => {
    const back = stood(read(after(two(), { type: "take-back", n: 2 })));
    expect([back.queue[0], back.line.waiting]).toEqual([B, []]);
    expect([front(back).cash!.texts[0]!.text, sends(back), cashAsk(back)?.scan]).toEqual([B, null, B]);
  });

  it("one that is refused comes back in front with why, and the others go on", () => {
    const state = answered(two(), { is: "refused", says: "It changed." });
    expect([state.queue, state.line.going?.scan]).toEqual([[A, C], B]);
    expect(front(state).back!.says).toBe("This wasn't filed: It changed.");
  });

  it("one that stopped half way brings the others back unfiled, and its Undo is there at once", () => {
    const state = answered(two(), cashAnswerOf(502, { error: "It stopped.", left: ["The line isn't."], change: "c1" }));
    expect([state.queue, state.line.going]).toEqual([[A, B, C], null]);
    expect(front(state).back!.rest).toEqual([
      "The line isn't.",
      "The other receipt isn't saved, and is back in the pile.",
    ]);
    expect(receiptsView(state, FREE).last).toMatchObject({ is: "Filed in part", undo: { disabled: false } });
    // It is in the next read of the pile too, and its Undo stays.
    const pileRead = { receipts: [waits(A), waits(B), waits(C)], waiting: 0, missing: null };
    const again = after(state, { type: "pile-asked", n: 9 }, { type: "pile-read", n: 9, pile: pileRead });
    expect(receiptsView(again, FREE).last).toMatchObject({ is: "Filed in part", name: NAME });
  });

  it("waits for a run to end, and for its turn", () => {
    const state = shown(pile([A, B]));
    expect(front(state, { runIsGoing: true, noUndo: true }).file).toMatchObject({
      inert: false,
      waits: "A run is going. This is saved once it ends.",
    });
    const held = press(state, 1, true);
    expect(held.line).toMatchObject({ going: null, waiting: [{ scan: A }], runGoing: true });
    const later = answered(two(), cashAnswerOf(409, { error: "Not yet.", notYetMs: 4000 }));
    expect(later.line).toMatchObject({ going: null, pause: { ms: 4000 } });
    const stopped = answered(two(), cashAnswerOf(422, { error: "Settings.", refusesAll: true }));
    expect([stopped.queue, stopped.line.going]).toEqual([[A, B, C], null]);
  });

  it("holds no bank line back, and holds another receipt that would go on the same Cash line until it is saved", () => {
    const mine = { [B]: scan(B) };
    const state = read(press(shown(pile([A, B, C], mine))), mine);
    expect(front(state).file).toMatchObject({ label: "Yes, File It", inert: false });
    const same = shown(read(press(shown(pile([A, B])))), preview("m2"));
    expect([front(same).file, sends(same)]).toEqual([
      { label: CASH_WORDS.file, inert: true, waits: CASH_WORDS.lineTaken },
      null,
    ]);
    // Refused, it goes there no more.
    const free = answered(same, { is: "refused", says: "It changed." });
    expect(sends(stood(after(free, { type: "later", scan: A })))).toMatchObject({ body: { mark: "m2" } });
  });

  it("can't be what another is a copy of, which the pick says while one is on its way", () => {
    const mine = { [C]: scan(C, { bank: { says: null, lines: [] }, aside: { mark: "mark-c", rest: null } }) };
    const copy = (state: ReceiptsState, text = "") =>
      front(
        after(
          read(state, mine),
          { type: "aside", scan: C, action: { type: "copy" } },
          { type: "aside", scan: C, action: { type: "typed", text } },
          { type: "aside", scan: C, action: { type: "searching", n: 1, q: text } },
          { type: "aside", scan: C, action: { type: "found", n: 1, found: { lines: [], says: null } } },
        ),
      ).aside!.copy!;
    const LEAVE = "click Leave for Later, and tell support.";
    expect(copy(two(mine))).toMatchObject({
      says: `2 receipts are still being filed on the Cash tab. If this is a copy of one, ${LEAVE}`,
      saving: [],
    });
    expect(copy(two(mine), "kiosk").says).toBe(
      `${NAME} is still being filed on the Cash tab. If this is a copy of it, ${LEAVE}`,
    );
    expect(copy(two(mine), "bakery").says).toBe("No receipt fits.");
  });
});

describe("setting it aside", () => {
  const mine = inCash(A, { aside: { mark: "mark-a", rest: null } });
  const state = () => shown(pile([A, B], { [A]: mine }));
  const opened = () => after(state(), { type: "aside", scan: A, action: { type: "open" } });

  it("is behind It's Something Else beside the card, and one click then sends the reason", () => {
    expect(front(state()).aside).toMatchObject({ opener: { isOpen: false }, reasons: [] });
    expect(front(opened())).toMatchObject({ cash: { says: NEW.says }, aside: { opener: { isOpen: true } } });
    expect(front(opened()).aside!.reasons).toHaveLength(3);
    const sent = receiptToSetAside(opened(), A, { reason: "not-ours" })!;
    expect(sent.body).toEqual({ reason: "not-ours", mark: "mark-a" });
    const saving = join(opened(), sent);
    const done = answered(saving, { is: "filed", change: "c1" });
    expect(receiptsView(done, FREE).last).toMatchObject({ is: "Set aside", name: "The program didn't pay" });
  });

  it("as a copy searches for what it copies, while the card stays", () => {
    const copy = after(opened(), { type: "aside", scan: A, action: { type: "copy" } });
    const typed = after(copy, { type: "aside", scan: A, action: { type: "typed", text: "kiosk" } });
    expect(linesToAsk(typed)).toMatchObject({ scan: A, search: { q: "kiosk" }, forCopy: true, offer: null });
    expect(front(typed).cash).not.toBeNull();
  });

  it("is there without the card too, beside the button to it", () => {
    const loose = { ...mine, paidInCash: undefined };
    const lineless = front(pile([A], { [A]: loose }));
    expect(lineless).toMatchObject({ aside: { opener: null }, toOther: { label: CASH_WORDS.toCash } });
  });
});

describe("one that stopped half way", () => {
  const body = {
    error: "It stopped.",
    done: ["The line is in."],
    left: ["The receipt isn't."],
    change: "c1",
    problemId: "p1",
  };
  const stopped = () => answered(press(shown(pile([A, B]))), cashAnswerOf(502, body));
  const ON_CASH = inCash(A, { state: "filed", bank: null, onCash: true, what: "It's on the Cash tab." });

  it("is in front with what is in and Undo, and can be filed again once it was read and previewed again", () => {
    const view = receiptsView(stopped(), FREE);
    expect(view.front).toMatchObject({
      scan: A,
      back: { says: "It stopped.", rest: ["The line is in.", "The receipt isn't."] },
    });
    expect(view.last).toMatchObject({ is: "Filed in part", name: NAME, undo: { name: `Undo: ${NAME}` } });
    expect(view.front!.back!.report).toEqual({ problemId: "p1", after: "buttons" });
    expect([sends(stopped()), receiptsToRead(stopped())[0]]).toEqual([null, A]);
    // Its line is in, so that is where it goes now.
    const again = shown(read(stopped()), preview("m2", [THERE]));
    expect(front(again).back!.says).toBe("It stopped.");
    expect(sends(again)).toMatchObject({ body: { mark: "m2" } });
  });

  it("gives no Undo for the filing that does the rest, since it would leave the first one's line", () => {
    const again = press(shown(read(stopped()), preview("m2", [THERE])), 2);
    const done = answered(again, { is: "filed", change: "c2" }, 2);
    const last = { is: "Filed", undo: null, note: "To undo it, open the Runs page." };
    expect(receiptsView(done, FREE).last).toMatchObject(last);

    // The same with another receipt filed in between.
    const left = stood(read(after(stopped(), { type: "later", scan: A })));
    const between = answered(press(shown(left, FLORIST), 3), { is: "filed", change: "c3" }, 3);
    const back = shown(stood(read(after(between, { type: "take-up-later" }))), preview("m2", [THERE]));
    expect(receiptsView(answered(press(back, 4), { is: "filed", change: "c4" }, 4), FREE).last).toMatchObject(last);
    // One that stopped again has two Changes too.
    expect(receiptsView(answered(again, cashAnswerOf(502, body), 2), FREE).last).toMatchObject({ undo: null });
  });

  it("gives Undo again once what was half done is taken back", () => {
    const onPage = read(stopped(), { [A]: HALF });
    const again = press(shown(read(after(onPage, { type: "pile-asked", n: 2 })), preview("m2")), 2);
    const done = answered(again, { is: "filed", change: "c2" }, 2);
    expect(receiptsView(done, FREE).last).toMatchObject({ is: "Filed", undo: { label: "Undo" } });
  });

  const HALF = { ...ON_CASH, halfOnCash: true as const };
  const NOTHING_ELSE = { cash: null, file: null, toOther: null, choose: null, aside: null };

  it("waits for its undo while its receipt is on the Cash tab and its file in the inbox", () => {
    const on = read(stopped(), { [A]: HALF });
    expect(on.queue[0]).toBe(A);
    expect(front(on)).toMatchObject({
      says: "This one is filed in part.",
      back: { says: "It stopped." },
      ...{ ...NOTHING_ELSE, notes: [] },
    });
    expect([cashAsk(on), receiptsView(on, FREE).last?.is]).toEqual([null, "Filed in part"]);
    // Undone on the Runs page, nothing of it is left to say.
    const open = read(after(on, { type: "pile-asked", n: 2 }));
    expect([front(open).back, receiptsView(open, FREE).last]).toEqual([null, null]);
    expect(front(open).cash).not.toBeNull();
  });

  it("says where its undo is after a reload, which knows nothing of the click", () => {
    const state = pile([A, B], { [A]: HALF });
    expect(state.queue[0]).toBe(A);
    expect(front(state)).toMatchObject({
      says: "This one is filed in part.",
      back: null,
      ...{ ...NOTHING_ELSE, notes: [expect.stringContaining("Undo its filing on the Runs page")] },
    });
  });

  it("isn't told as filed when no answer came and its file is still in the inbox", () => {
    const unheard = read(answered(press(shown(pile([A, B]))), { is: "unheard" }), { [A]: HALF });
    expect([unheard.queue[0], receiptsView(unheard, FREE).last]).toEqual([A, null]);
    expect(front(unheard).back!.says).toContain("it's filed in part");
    expect(front(unheard).notes).toHaveLength(1);
  });

  it("is filed after all, with its Undo, when its file did leave the inbox", () => {
    const state = read(stopped(), { [A]: ON_CASH });
    expect(state.queue).toEqual([B]);
    expect(receiptsView(state, FREE).last).toMatchObject({ is: "Filed", undo: { name: `Undo: ${NAME}` } });
  });

  it("leaves the pile when somebody else put it on the Cash tab", () => {
    const back = answered(press(shown(pile([A, B]))), { is: "refused", says: "It changed." });
    expect(read(back, { [A]: ON_CASH }).queue).toEqual([B]);
  });
});
