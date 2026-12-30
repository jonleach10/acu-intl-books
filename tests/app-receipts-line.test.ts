// The receipts that are still being saved, on the Receipts screen: what comes back to the pile and how, two for one bank
// line, Undo meanwhile, the words, and Quit. The line's own rules are app-click-line.test.ts's. Made-up data only.

import { describe, expect, it } from "vitest";
import type { ScanDetail } from "../src/app/api";
import { inLine } from "../src/app/web/click-line";
import { lineId } from "../src/app/web/line-choice";
import {
  type FileAnswer,
  type Held,
  lineGoesOn,
  noReceipts,
  quitAsks,
  quitQuestion,
  quitsNow,
  type ReceiptsAction,
  receiptsBack,
  receiptSaving,
  receiptsReducer,
  type ReceiptsState,
  receiptsStatus,
  receiptsToRead,
  receiptsView,
  receiptToFile,
  startingWith,
  unsavedToKeep,
} from "../src/app/web/receipts-view";
import { bankLine, scan, waits } from "./helpers/receipts-pile";

const FREE: Held = { runIsGoing: false, noUndo: false };
const [A, B, C, D] = ["Example Bakery", "Example Cinema", "Example Florist", "Example Garage"] as const;
const FILED: FileAnswer = { is: "filed", change: "c1" };
const REFUSED: FileAnswer = { is: "refused", says: "It changed." };
const nameOf = (vendor: string) => `${vendor}, 05.10.2026, €13.40`;

const after = (state: ReceiptsState, ...actions: ReceiptsAction[]) => actions.reduce(receiptsReducer, state);

let asked = 100;
/** The receipts it asks for are read and drawn, and the one in front has been there for a moment. */
function read(state: ReceiptsState, details: Record<string, ScanDetail> = {}): ReceiptsState {
  const all = receiptsToRead(state).reduce((to, id) => {
    const n = ++asked;
    const detail = details[id] ?? scan(id);
    return after(to, { type: "asked", scan: id, n }, { type: "read", scan: id, n, detail });
  }, state);
  const drawn = all.queue.slice(0, 2).map((id) => ({ type: "picture", scan: id, is: "shown" }) as const);
  const [front] = all.queue;
  return after(all, ...drawn, ...(front === undefined ? [] : [{ type: "stands", scan: front } as const]));
}
function pile(...names: string[]): ReceiptsState {
  const receipts = names.map((name) => waits(name));
  return after(
    noReceipts,
    { type: "pile-asked", n: 1 },
    { type: "pile-read", n: 1, pile: { receipts, waiting: 0, missing: null } },
  );
}
/** Files the first `count` receipts, one click after the other. The line has them as 1, 2 and so on. */
function press(state: ReceiptsState, count: number, details: Record<string, ScanDetail> = {}): ReceiptsState {
  let now = read(state, details);
  for (let n = 1; n <= count; n++) {
    const saves = receiptToFile(now, now.queue[0]!);
    if (saves === null) throw new Error(`Click ${n} does nothing`);
    now = read(after(now, { type: "joined", n, saves, runIsGoing: false, undoing: false }), details);
  }
  return now;
}
/** The one on its way is answered. */
const answer = (state: ReceiptsState, is: FileAnswer) =>
  after(state, { type: "answered", n: state.line.going!.n, answer: is });
const inTheLine = (state: ReceiptsState) => inLine(state.line).map((c) => c.scan);
const view = (state: ReceiptsState) => receiptsView(state, FREE);

describe("one that comes back", () => {
  it("refused in mid-line, is in front with why and is read again, and the others go on", () => {
    const back = answer(answer(press(pile(A, B, C, D), 3), FILED), REFUSED);
    expect([back.queue, inTheLine(back), back.line.going?.scan]).toEqual([[B, D], [C], C]);
    expect(view(back).front).toMatchObject({ scan: B, back: { says: "This wasn't filed: It changed." } });
    expect([receiptsToRead(back), receiptToFile(back, B)]).toEqual([[B], null]);
    // A click may have been meant for the one that was in front.
    expect(back.stands).toBeNull();
    // What was refused is still said, also when the next one is filed.
    const next = answer(back, FILED);
    expect([next.queue, receiptsStatus(next)]).toEqual([[B, D], "This wasn't filed: It changed."]);
  });

  it.each<FileAnswer>([
    { is: "failed", says: "Google didn't answer." },
    { is: "half", says: "It stopped half way.", rest: [] },
    { is: "unheard" },
  ])("because the line stopped is in front, with those not sent yet behind it, unfiled: %o", (is) => {
    const back = answer(press(pile(A, B, C, D), 3), is);
    expect([back.queue, inTheLine(back), back.filed]).toEqual([[A, B, C, D], [], []]);
    expect([back.back[A] !== undefined, back.back[B], back.back[C]]).toEqual([true, undefined, undefined]);
    // All of them are looked at afresh.
    expect([A, B, C].map((id) => back.details[id]?.fresh)).toEqual([false, false, false]);
    const others = "The other 2 receipts aren't saved, and are back in the pile.";
    expect(view(back).front?.back?.rest).toEqual([others]);
    expect(receiptsStatus(back)).toContain(others);
    // Also once it is known what became of the first.
    expect(view(read(back)).front?.back?.rest).toEqual([others]);
  });

  it("is counted on every other page until this one is opened, with those that came back beside it", () => {
    const says = (state: ReceiptsState) => receiptsBack(state)?.says ?? null;
    const refused = answer(press(pile(A, B, C, D), 4), REFUSED);
    expect([says(press(pile(A, B), 1)), says(refused)]).toEqual([
      null,
      "1 receipt is back on the Receipts page, which says why.",
    ]);
    const stopped = answer(answer(refused, FILED), { is: "failed", says: "No." });
    expect(says(stopped)).toBe("3 receipts are back on the Receipts page, which says why.");
    expect(says(after(stopped, { type: "back-seen" }))).toBeNull();
    // Only a word: they stay in the pile, with why.
    expect(after(stopped, { type: "back-seen" }).back).toBe(stopped.back);
  });

  it("says no more of the others once the admin goes on to them", () => {
    const back = read(answer(press(pile(A, B, C, D), 3), { is: "failed", says: "No." }));
    const left = after(back, { type: "later", scan: A }, { type: "take-up-later" });
    const saves = receiptToFile(read(after(back, { type: "later", scan: A })), B)!;
    const filed = after(
      back,
      { type: "later", scan: A },
      { type: "joined", n: 9, saves, runIsGoing: false, undoing: false },
    );
    for (const state of [left, filed]) expect(state.back[A]).toMatchObject({ others: null });
    // Why it wasn't filed itself is still so.
    expect(left.back[A]?.says).toBe("This wasn't filed: No.");
  });

  it("says so of a single other one, and nothing when it was alone", () => {
    const failed: FileAnswer = { is: "failed", says: "No." };
    const restOf = (count: number) => view(answer(press(pile(A, B, C), count), failed)).front?.back?.rest;
    expect([restOf(2), restOf(1)]).toEqual([["The other receipt isn't saved, and is back in the pile."], []]);
  });

  it.each<[string, FileAnswer, string, string[]]>([
    ["failed", { is: "failed", says: "No.", problemId: "p1" }, "words", []],
    [
      "stopped half way",
      { is: "half", says: "No.", rest: ["The file isn't moved."], problemId: "p1" },
      "buttons",
      ["The file isn't moved."],
    ],
  ])("can be reported when it %s, and still says that another one came back", (_what, is, where, rest) => {
    const back = answer(press(pile(A, B, C), 2), is);
    const others = "The other receipt isn't saved, and is back in the pile.";
    for (const state of [back, read(back)])
      expect(view(state).front?.back).toMatchObject({
        rest: [...rest, others],
        report: { problemId: "p1", after: where },
      });
    // The other one was never sent, so there is nothing to report of it.
    expect(back.back[B]).toBeUndefined();
  });

  it("isn't there for one whose turn it isn't yet: it is still being saved, and can be taken back", () => {
    const two = after(press(pile(A, B, C), 2), { type: "line-pressed" });
    const paused = answer(two, { is: "not-yet", ms: 20_000 });
    expect([paused.queue, view(paused).saving?.says]).toEqual([[C], "2 receipts are still being saved"]);
    expect(view(paused).saving?.list?.map((l) => l.isSent)).toEqual([false, false]);
    expect(receiptsStatus(paused)).toBe(receiptsStatus(two));
    expect(lineGoesOn(paused, FREE)).toEqual({ type: "pause-over", ms: 20_000 });
    expect(after(paused, { type: "pause-over" }).line.going?.scan).toBe(A);
    expect(inTheLine(after(paused, { type: "take-back", n: 1 }))).toEqual([B]);
  });

  it("lets the line go on five seconds after a run is seen no more", () => {
    const held = answer(press(pile(A, B), 1), { is: "run" });
    expect(lineGoesOn(held, { runIsGoing: true })).toBeNull();
    expect(lineGoesOn(held, FREE)).toEqual({ type: "run-over", ms: 5000 });
    expect(lineGoesOn(press(pile(A, B), 1), FREE)).toBeNull();
  });

  it("isn't there for a run: the line waits, and nothing is in the pile again", () => {
    const held = answer(press(pile(A, B, C), 2), { is: "run" });
    expect([held.queue, inTheLine(held), held.line.going]).toEqual([[C], [A, B], null]);
    expect(view(held).saving?.says).toBe("2 receipts wait for the run to end");
    expect(receiptsStatus(held)).toBe("2 receipts wait for the run to end.");
    expect(after(held, { type: "run-over" }).line.going?.scan).toBe(A);
  });

  it("isn't put in the pile by a read of it while it is in the line", () => {
    const saving = press(pile(A, B, C), 2);
    const receipts = [A, B, C].map((name) => waits(name));
    const again = after(
      saving,
      { type: "pile-asked", n: 2 },
      { type: "pile-read", n: 2, pile: { receipts, waiting: 0, missing: null } },
    );
    expect([again.queue, inTheLine(again)]).toEqual([[C], [A, B]]);
  });
});

describe("Take Back", () => {
  it("puts one that waits in front, to be read again first, and leaves the one on its way", () => {
    const saving = press(pile(A, B, C, D), 3);
    const back = after(saving, { type: "take-back", n: 2 });
    expect([back.queue, inTheLine(back)]).toEqual([
      [B, D],
      [A, C],
    ]);
    expect(view(back).front).toMatchObject({ scan: B, back: null, file: { waits: "Reading the receipt again..." } });
    expect([receiptsToRead(back), back.stands]).toEqual([[B], null]);
    expect(receiptToFile(read(back), B)).not.toBeNull();
    expect(after(saving, { type: "take-back", n: 1 })).toBe(saving);
  });

  it("goes to the pile it is of, also when the other one is on screen", () => {
    const older = after(
      noReceipts,
      { type: "pile-asked", n: 1 },
      {
        type: "pile-read",
        n: 1,
        pile: { receipts: [waits(A), waits(B), waits(C, { isOlder: true })], waiting: 0, missing: null },
      },
    );
    const crossed = after(press(older, 2), { type: "other-pile" });
    expect(view(crossed).front?.scan).toBe(C);
    const back = after(crossed, { type: "take-back", n: 2 });
    expect([back.inOlder, back.queue, back.rest]).toEqual([false, [B], [C]]);
  });
});

describe("while an undo is on its way", () => {
  const DONE = { summary: "Undid 1 change", undone: ["Filed it"], kept: [], missed: [] };
  /** The first is filed, and its undo confirmed. The next has the first's bank line among its own, which is taken. */
  const taken = bankLine(A, { suggested: false, taken: "It has a receipt already.", takenBy: A, file: null });
  const withTaken = { [B]: scan(B, { bank: { says: null, lines: [bankLine(B), taken] } }) };
  function undoing() {
    const filed = read(answer(press(pile(A, B, C), 1), FILED), withTaken);
    const { of, finish } = view(filed).last!.undo!;
    const opened = after(filed, { type: "undo", action: { type: "undo-opened", of, finish } });
    const { n } = opened.undo;
    const preview = { entry: null, undo: [], kept: [], confirm: "Undo Change", nothing: null, digest: "d" };
    const sent = after(
      opened,
      { type: "undo", action: { type: "preview-shown", n, preview } },
      { type: "undo", action: { type: "confirm-sent", n, beside: null } },
    );
    return { sent, n };
  }
  const file = (state: ReceiptsState) =>
    after(state, { type: "joined", n: 9, saves: receiptToFile(state, B)!, runIsGoing: false, undoing: true });

  it("the next receipt can be filed, and the server is told that it's behind something", () => {
    const { sent } = undoing();
    expect(view(sent).front?.file).toMatchObject({ inert: false, waits: null });
    const joined = file(sent);
    expect(joined.line.going).toMatchObject({ scan: B, behind: true });
    // The undo goes on, is still said, and what comes of it is shown.
    const says = "Undoing the change... This can take a minute.";
    expect([view(joined).undo?.progress, receiptsStatus(joined)]).toEqual([says, says]);
    const done = after(joined, { type: "undo", action: { type: "change-undone", n: joined.undo.n, done: DONE } });
    expect(view(done).undo?.result).toBe("Undid 1 change");
  });

  it("its bank line can't be picked, and after it only by a receipt that was read again", () => {
    const { sent, n } = undoing();
    const pick: ReceiptsAction = { type: "lines", scan: B, action: { type: "picked", line: lineId(taken) } };
    expect(after(sent, pick)).toBe(sent);
    const done = after(
      sent,
      { type: "undo", action: { type: "change-undone", n, done: DONE } },
      { type: "pile-asked", n: 50 },
    );
    expect(receiptToFile(done, B)).toBeNull();
    const receipts = [A, B, C].map((name) => waits(name));
    const back = after(done, { type: "pile-read", n: 50, pile: { receipts, waiting: 0, missing: null } });
    expect([...back.queue].sort()).toEqual([A, B, C]);
    expect(receiptsToRead(back)).toContain(B);
  });
});

describe("two receipts for one bank line", () => {
  /** Both look like the same line, and the second has another it may go on. */
  const other = bankLine(D, { suggested: false });
  const twins = { [B]: scan(B, { bank: { says: null, lines: [bankLine(A), other] } }) };
  const saving = () => press(pile(A, B), 1, twins);

  it("the second is offered none that is in the line, and can go on another", () => {
    const { front } = view(saving());
    expect(front).toMatchObject({ scan: B, file: null, lines: [{ vendor: A }] });
    expect(front?.notes).toEqual([
      "A receipt that is still being saved goes on this bank line.",
      "Pick another line, or click Leave for Later.",
    ]);
    expect(front?.choose?.lines.map((l) => [l.line.vendor, l.canPick])).toEqual([
      [A, false],
      [D, true],
    ]);
    expect(receiptToFile(saving(), B)).toBeNull();
    const picked = after(
      saving(),
      { type: "lines", scan: B, action: { type: "picked", line: lineId(other) } },
      { type: "stands", scan: B },
    );
    expect(receiptToFile(picked, B)?.body).toMatchObject({ line: { key: `key ${D}` } });
  });

  it("the second is offered it again once the first is taken back", () => {
    const first = press(pile(C, A, B), 2, twins);
    expect(view(first).front).toMatchObject({ scan: B, file: null });
    const back = after(first, { type: "take-back", n: 2 }, { type: "later", scan: A }, { type: "stands", scan: B });
    expect(receiptToFile(back, B)?.body).toMatchObject({ line: { key: `key ${A}` } });
  });
});

describe("what the screen says", () => {
  it("is how many are still being saved, and the list with Take Back once it is opened", () => {
    const saving = press(pile(A, B, C, D), 3);
    expect(view(saving).saving).toEqual({ says: "3 receipts are still being saved", list: null });
    const open = after(saving, { type: "line-pressed" });
    expect(view(open).saving?.list).toEqual([
      { n: 1, name: nameOf(A), isSent: true },
      { n: 2, name: nameOf(B), isSent: false },
      { n: 3, name: nameOf(C), isSent: false },
    ]);
    const done = [FILED, FILED, FILED].reduce(answer, open);
    expect([view(done).saving, done.lineOpen]).toEqual([null, false]);
  });

  it("is at the end how many are left", () => {
    expect(view(press(pile(A, B), 2)).end).toMatchObject({
      title: "Saving the last 2...",
      says: "Keep this window open until they're saved.",
    });
  });

  it("is that Undo of the last one waits until the line is empty", () => {
    const one = answer(press(pile(A, B, C), 2), FILED);
    expect(view(one).last).toMatchObject({
      name: nameOf(A),
      undo: { disabled: true },
      note: "Undo is available once your receipts are saved.",
    });
    expect(view(answer(one, FILED)).last).toMatchObject({ name: nameOf(B), undo: { disabled: false }, note: null });
    expect(receiptsStatus(one)).toBe(`Filed: ${nameOf(A)}. Saving ${nameOf(B)}...`);
  });

  it("is why a run and closing the window wait", () => {
    expect(receiptSaving(press(pile(A, B), 2))).toBe("2 receipts are still being saved. Try again once they are.");
    expect(receiptSaving(pile(A))).toBeNull();
  });
});

describe("after the app closed on a line", () => {
  const TWO = "The app closed while 2 receipts were still being saved. Any that weren't saved are here again.";

  it("keeps how many aren't saved in mind, and nothing once they are", () => {
    const two = press(pile(A, B), 2);
    expect([pile(A), two, answer(two, FILED), answer(answer(two, FILED), FILED)].map(unsavedToKeep)).toEqual([
      0, 2, 1, 0,
    ]);
    // Those that came back with a word on the screen are lost to nobody.
    expect(unsavedToKeep(answer(two, { is: "failed", says: "No." }))).toBe(0);
  });

  it("counts those that came back with no answer until one can be read again: the app may be gone", () => {
    const unheard = answer(press(pile(A, B), 2), { is: "unheard" });
    expect([unheard, read(unheard)].map(unsavedToKeep)).toEqual([2, 0]);
  });

  it("keeps nothing after Quit Without Them, and all of it when the server refuses that", () => {
    const sent = after(
      answer(press(pile(A, B), 2), { is: "run" }),
      { type: "quit-asked" },
      { type: "quit-without" },
      { type: "quit-sent" },
    );
    expect([sent, after(sent, { type: "quit-refused" })].map(unsavedToKeep)).toEqual([0, 2]);
  });

  it("says so on the screen until it is opened a second time, and keeps the number until it was shown", () => {
    const started = startingWith("2");
    const first = after(started, { type: "opened" });
    const second = after(first, { type: "opened" });
    expect([started, first, second].map(unsavedToKeep)).toEqual([2, 0, 0]);
    expect([view(first).notices, view(second).notices]).toEqual([[TWO], []]);
    expect(view(startingWith("1")).notices).toEqual([
      "The app closed while 1 receipt was still being saved. If it wasn't saved, it's here again.",
    ]);
  });

  it.each([null, "", "0", "-1", "1.5", "many", "99999999"])("says nothing for %o", (kept) => {
    expect(startingWith(kept)).toBe(noReceipts);
  });
});

describe("Quit", () => {
  const asks = (count: number) => after(press(pile(A, B, C), count), { type: "quit-asked" });

  it("says how many aren't saved, and what becomes of them", () => {
    expect(quitQuestion(press(pile(A), 1))).toBeNull();
    expect([quitAsks(press(pile(A), 1)), quitAsks(pile(A))]).toEqual([true, false]);
    expect(quitQuestion(asks(3))).toEqual({
      title: "3 receipts aren't saved yet",
      says: "One is being saved now, and the app quits after it. The other 2 won't be saved, and show on the Receipts page again next time.",
      stay: "Keep the App Open",
      leave: "Quit Without Them",
    });
    expect(quitQuestion(asks(2))).toMatchObject({
      says: "One is being saved now, and the app quits after it. The other one won't be saved, and shows on the Receipts page again next time.",
      leave: "Quit Without It",
    });
    expect(quitQuestion(asks(1))).toMatchObject({ title: "1 receipt isn't saved yet", leave: "Quit Once It's Saved" });
    const held = answer(press(pile(A, B, C), 2), { is: "run" });
    expect(quitQuestion(after(held, { type: "quit-asked" }))).toMatchObject({
      says: "If you quit now, 2 receipts won't be saved, and show on the Receipts page again next time.",
    });
  });

  it("goes on with the line while it asks, and after Keep the App Open", () => {
    expect(answer(asks(2), FILED).line.going?.scan).toBe(B);
    const stays = after(answer(after(asks(2), { type: "quit-without" }), FILED), { type: "quit-stay" });
    expect([quitQuestion(stays), stays.line.going?.scan]).toEqual([null, B]);
  });

  it("without them waits for the one on its way, sends no other, and then quits", () => {
    const leaving = after(asks(3), { type: "quit-without" });
    expect([quitsNow(leaving), quitQuestion(leaving)]).toEqual([
      false,
      {
        title: "Quitting once it's saved...",
        says: `${nameOf(A)}.`,
        stay: "Keep the App Open",
        leave: null,
      },
    ]);
    const filed = answer(leaving, FILED);
    expect([quitsNow(filed), filed.line.going]).toEqual([true, null]);
    expect(quitsNow(after(filed, { type: "quit-sent" }))).toBe(false);
  });

  it("refused by the server loses none of them", () => {
    const sent = after(answer(after(asks(3), { type: "quit-without" }), FILED), { type: "quit-sent" });
    const refused = after(sent, { type: "quit-refused" });
    expect([quitQuestion(refused), refused.line.going?.scan, inTheLine(refused)]).toEqual([null, B, [B, C]]);
  });

  describe.each([
    ["Quit Once It's Saved", 1],
    ["Quit Without Them", 3],
  ])("after %s", (leave, count) => {
    const leaving = () => {
      const asked = asks(count);
      expect(quitQuestion(asked)?.leave).toBe(leave);
      return after(asked, { type: "quit-without" });
    };

    it.each<FileAnswer>([
      REFUSED,
      { is: "failed", says: "No." },
      { is: "half", says: "It stopped.", rest: [] },
      { is: "unheard" },
    ])("is off when the one on its way isn't filed, and the app shows why: %o", (is) => {
      const back = answer(leaving(), is);
      expect([quitsNow(back), quitQuestion(back), back.line.leaving]).toEqual([false, null, null]);
      expect(view(back).front).toMatchObject({ scan: A, back: { says: expect.any(String) } });
      // After a refusal the others go on.
      if (is.is === "refused" && count > 1) expect(back.line.going?.scan).toBe(B);
    });

    it("is off when a run is in the way, and the line waits for it", () => {
      const held = answer(leaving(), { is: "run" });
      expect([quitsNow(held), quitQuestion(held), held.line.leaving]).toEqual([false, null, null]);
      expect([held.line.runGoing, inTheLine(held).length]).toEqual([true, count]);
    });

    it("keeps its word when it isn't its turn yet: it's sent once it is, and the app quits after it", () => {
      const paused = answer(leaving(), { is: "not-yet", ms: 1000 });
      expect(quitsNow(paused)).toBe(false);
      expect(quitQuestion(paused)).toMatchObject({ title: "Quitting once it's saved...", says: `${nameOf(A)}.` });
      const again = after(paused, { type: "pause-over" });
      expect(again.line.going?.scan).toBe(A);
      const saved = answer(again, FILED);
      expect([quitsNow(saved), saved.line.going]).toEqual([true, null]);
      // Or the admin keeps the app open meanwhile, and the line goes on as before.
      const stays = after(paused, { type: "quit-stay" }, { type: "pause-over" });
      expect([quitQuestion(stays), quitsNow(stays), stays.line.going?.scan]).toEqual([null, false, A]);
    });
  });

  it("asks once more when all are saved by then", () => {
    const saved = answer(asks(1), FILED);
    expect(quitQuestion(saved)).toMatchObject({ title: "Quit the App?", leave: "Quit" });
    expect(quitsNow(after(saved, { type: "quit-without" }))).toBe(true);
  });
});
