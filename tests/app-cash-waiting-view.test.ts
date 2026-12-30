// The Cash page's card for withdrawals that aren't on the Cash tab, as its pure view model: what is selected by itself, how an
// amount splits as the cash is typed, the balance after, what is sent, and how the click and its undo end. Synthetic data only.

import { describe, expect, it } from "vitest";
import type { CashWaiting, CashWaitingLine, UndoPreview } from "../src/app/api";
import {
  addedAs,
  addUnanswered,
  cashAdds,
  cashCard,
  type CashCardAction,
  cashCardReducer,
  cashCardStatus,
  type CashCardView,
  cashSending,
  cashUndoes,
  noCashCard,
} from "../src/app/web/cash-waiting";

type Ready = Extract<CashWaiting, { state: "ready" }>;
const line = (id: string, over: Partial<CashWaitingLine> = {}): CashWaitingLine => ({
  ...{ id, date: "20.10.2026", year: 2026, amount: "€55.50", amountCents: 5550 },
  ...{ split: { cash: "€51.06", fee: "€4.44" }, addsCents: 5106, isFeeThere: false, mayBe: null },
  ...over,
});
const KNOWN = line("known");
const UNKNOWN = line("unknown", { amount: "€66.60", amountCents: 6660, split: null, addsCents: null });
const TWIN = line("twin", { mayBe: { is: "withdrawal", date: "18.10.2026", amount: "€51.06" } });
const WAITING: Ready = {
  state: "ready",
  lines: [KNOWN, UNKNOWN, TWIN],
  balances: [
    { year: 2026, cents: 10000 },
    { year: 2027, cents: 0 },
  ],
  notes: [],
  money: { prefix: "€", suffix: "", group: ",", decimal: "." },
  digest: "digest-1",
};
const READ: CashCardAction = { type: "read", waiting: WAITING };
const readOf = (over: Partial<Ready>): CashCardAction => ({ type: "read", waiting: { ...WAITING, ...over } });
const typed = (text: string): CashCardAction => ({ type: "typed", id: "unknown", text });
const select = (id: string, on: boolean): CashCardAction => ({ type: "selected", id, on });

const after = (...actions: CashCardAction[]) => actions.reduce(cashCardReducer, noCashCard);
function card(...actions: CashCardAction[]): CashCardView {
  const view = cashCard(after({ type: "page", isShown: true }, ...actions), null);
  if (view === null) throw new Error("There is no card");
  return view;
}
const balances = (view: CashCardView) => view.balances.map((b) => `${b.label}: ${b.amount}`);
const selected = (view: CashCardView) => view.rows.filter((r) => r.selected).map((r) => r.id);

describe("the card", () => {
  it("isn't there before a read, and when nothing waits", () => {
    expect(cashCard(noCashCard, null)).toBeNull();
    expect(cashCard(after(readOf({ lines: [] })), null)).toBeNull();
  });

  it("selects what is known by itself, and neither one that may be there nor one whose cash isn't typed", () => {
    const view = card(READ);
    expect(selected(view)).toEqual(["known"]);
    expect(view.rows.map((r) => [r.cash, r.fee, r.waits])).toEqual([
      ["€51.06", "€4.44", false],
      [null, "Not known", true],
      ["€51.06", "€4.44", false],
    ]);
    expect(view.rows[2]!.note).toBe(
      "The Cash tab has a withdrawal of 18.10.2026, €51.06, that may be this one. If it is, ask support to correct the Cash tab. If it isn't, select this one to add it.",
    );
    expect(view.add).toEqual({ label: "Add 1 Withdrawal", inert: false, why: null });
    expect(balances(view)).toEqual(["Balance Now: €100.00", "Balance After: €151.06"]);
  });

  it("splits the amount as the cash is typed, and selects it then", () => {
    const view = card(READ, typed("61.05"));
    expect(view.rows[1]).toMatchObject({ fee: "€5.55", selected: true, waits: false, field: { refusal: null } });
    expect(view.add!.label).toBe("Add 2 Withdrawals");
    expect(balances(view)).toEqual(["Balance Now: €100.00", "Balance After: €212.11"]);
    expect(card(READ, typed("€66.60")).rows[1]).toMatchObject({ fee: "None", selected: true });
  });

  it.each(["0", "-5", "66.61", "sixty", "61,05"])("takes %s for no cash it can be, and says what can be", (text) => {
    // Selected before it was typed over, it isn't added either.
    const state = after(READ, typed("61.05"), select("unknown", true), typed(text));
    const row = cashCard(state, null)!.rows[1]!;
    expect(row).toMatchObject({ fee: "Not known", selected: false, waits: true });
    expect(row.field!.refusal).toBe("Enter an amount above €0.00 and up to €66.60, such as €60.00.");
    expect(cashAdds(state, null)!.lines).toEqual([{ id: "known" }]);
  });

  it("goes by what the admin selects and clears, and says when nothing is", () => {
    const view = card(READ, select("known", false), select("twin", true));
    expect(selected(view)).toEqual(["twin"]);
    expect(card(READ, select("known", false)).add).toEqual({
      label: "Add Withdrawals",
      inert: true,
      why: "No withdrawal is selected.",
    });
    expect(cashAdds(after(READ, select("known", false)), null)).toBeNull();
  });

  it("shows each year's balance where lines go on two, and none that can't be read", () => {
    const next = line("next", { year: 2027 });
    const two = card(
      readOf({
        lines: [KNOWN, next],
        balances: [
          { year: 2026, cents: null },
          { year: 2027, cents: -500 },
        ],
      }),
    );
    expect(balances(two)).toEqual([
      "Balance Now, 2026: -",
      "Balance After, 2026: -",
      "Balance Now, 2027: -€5.00",
      "Balance After, 2027: €46.06",
    ]);
  });

  it("doesn't select one the bank may have given twice, and says so", () => {
    const mayBe = { is: "same", date: "20.10.2026", amount: "€55.50" } as const;
    const { rows } = card(readOf({ lines: [line("a"), line("b", { mayBe })] }));
    expect(rows.map((r) => [r.selected, r.note])).toEqual([
      [true, null],
      [
        false,
        "The bank has another withdrawal of 20.10.2026, €55.50, so this one may be a duplicate. If it is, ask support to correct the finance sheet. If it isn't, select it to add it.",
      ],
    ]);
  });

  it("says a card fee that is there, one that may be, and a line with no date to read", () => {
    const mayBe = { is: "fee", date: null, amount: "€4.44" } as const;
    const { rows } = card(readOf({ lines: [line("a", { isFeeThere: true }), line("b", { mayBe })] }));
    expect(rows.map((r) => r.note)).toEqual([
      "Its card fee is on the Cash tab already.",
      "The Cash tab has a card fee with no date that can be read, €4.44, that may be this one's. If it is, ask support to correct the Cash tab. If it isn't, select this one to add it.",
    ]);
  });

  it("says why none can be shown, and why a read failed, beside what was read before", () => {
    const why = "The finance sheet for 2026 has no Cash tab. Tell support.";
    expect(card({ type: "read", waiting: { state: "refused", why } })).toMatchObject({ notes: [why], add: null });
    const failed: CashCardAction = { type: "read-failed", message: "Couldn't look.", problemId: "p1" };
    expect(card(failed)).toMatchObject({ failure: { problemId: "p1" }, rows: [], add: null });
    expect(card(READ, failed).rows).toHaveLength(3);
    expect(card(READ, failed, READ).failure).toBeNull();
  });

  it("keeps what was typed and selected for those that still wait after another read", () => {
    const state = after(READ, typed("61.05"), select("known", false), readOf({ lines: [UNKNOWN], digest: "digest-2" }));
    expect([state.typed, state.chosen]).toEqual([{ unknown: "61.05" }, {}]);
    expect(cashAdds(state, null)).toEqual({ digest: "digest-2", lines: [{ id: "unknown", cashCents: 6105 }] });
  });
});

describe("the click", () => {
  const SENT: CashCardAction = { type: "sent", n: 1 };
  const done = addedAs({ withdrawals: 2, fees: 1, change: "change-1" });
  const DONE: CashCardAction = { type: "answered", n: 1, end: done };

  it("sends the selected ones with the digest, and the cash only where the app asked for it", () => {
    expect(cashAdds(after(READ, typed("61.05"), select("twin", true)), null)).toEqual({
      digest: "digest-1",
      lines: [{ id: "known" }, { id: "unknown", cashCents: 6105 }, { id: "twin" }],
    });
  });

  it("is held back by a run or another click, with why, and sends nothing while it is on its way", () => {
    const state = after(READ);
    expect(cashAdds(state, "A run is going.")).toBeNull();
    expect(cashCard(state, "A run is going.")!.add).toMatchObject({
      inert: true,
      why: "Adding withdrawals is unavailable. A run is going.",
    });
    const going = after(READ, SENT);
    expect([cashAdds(going, null), cashSending(going)]).toEqual([null, "The app is still busy with your last click."]);
    expect(cashCard(going, null)).toMatchObject({ progress: "Adding the cash withdrawals...", add: { inert: true } });
    // What is on its way stays as it was sent.
    expect(cashCardReducer(going, select("known", false))).toBe(going);
  });

  it("says what it added, with Undo, also once nothing waits, until the page is left", () => {
    const state = after({ type: "page", isShown: true }, READ, SENT, DONE, readOf({ lines: [] }));
    expect(cashCard(state, null)).toMatchObject({
      result: "2 withdrawals and 1 card fee added to the Cash tab.",
      undo: { inert: false },
      add: null,
    });
    expect(cashCard(cashCardReducer(state, { type: "page", isShown: false }), null)).toBeNull();
    expect(addedAs({ withdrawals: 1, fees: 0, change: "c" })).toMatchObject({
      says: "1 withdrawal added to the Cash tab.",
    });
  });

  it("says what went wrong, and offers Undo only for what is in", () => {
    const failed = (body: Parameters<typeof addedAs>[0]): CashCardAction => ({
      type: "answered",
      n: 1,
      end: addedAs(body),
    });
    const refused = card(READ, SENT, failed({ error: "It changed." }));
    expect(refused).toMatchObject({ alert: "It changed.", undo: null, result: null });
    const half = card(READ, SENT, failed({ error: "It stopped.", problemId: "p1", change: "change-1" }));
    expect(half).toMatchObject({ alert: "It stopped.", alertReport: "p1", undo: { inert: false } });
    expect(card(READ, SENT, { type: "answered", n: 1, end: addUnanswered }).alert).toMatch(/isn't known whether/);
  });

  it("says what isn't in beside what it added, keeps it until it is read, and offers no Undo of a change it can't name", () => {
    const body = { withdrawals: 1, fees: 0, change: null, missed: "Some may not say N/A.", problemId: "p1" };
    const end: CashCardAction = { type: "answered", n: 1, end: addedAs(body) };
    const [says, missed] = ["1 withdrawal added to the Cash tab.", "Some may not say N/A."];
    const state = after({ type: "page", isShown: true }, READ, SENT, end);
    expect(cashCard(state, null)).toMatchObject({ result: says, alert: missed, alertReport: "p1", undo: null });
    const left = cashCardReducer(state, { type: "page", isShown: false });
    expect(cashCard(left, null)).toMatchObject({ alert: missed });
    expect(cashCardStatus(after(READ, SENT, end))).toBe(`${says} ${missed}`);
  });

  it("is told to a screen reader on any page, an alert only where the card isn't", () => {
    const refused: CashCardAction = { type: "answered", n: 1, end: addedAs({ error: "It changed." }) };
    expect(cashCardStatus(after(READ, SENT, refused))).toBe("It changed.");
    expect(cashCardStatus(after({ type: "page", isShown: true }, READ, SENT, refused))).toBeNull();
    expect(cashCardStatus(after(READ, SENT, DONE))).toBe("2 withdrawals and 1 card fee added to the Cash tab.");
  });

  it("is undone in two steps: the look, then the confirm with its digest; Cancel shows the click again", () => {
    const added = after(READ, SENT, DONE);
    const path = "/api/undo/changes/change-1";
    expect(cashUndoes(added, null)).toEqual({ send: { path, body: null }, confirms: false });
    expect(cashUndoes(added, "A run is going.")).toBeNull();
    const preview = {
      digest: "u1",
      confirm: "Undo",
      nothing: null,
      undo: [],
      kept: [],
      entry: null,
    } as unknown as UndoPreview;
    const looked = [
      { type: "undo-sent", n: 2, confirms: false },
      { type: "undo-answered", n: 2, answer: { end: { is: "asks", changed: null }, preview } },
    ] as const;
    const asks = looked.reduce<typeof added>(cashCardReducer, added);
    expect(cashCard(asks, null)).toMatchObject({ step: { confirm: "Undo" }, undo: null });
    expect(cashUndoes(asks, null)).toEqual({ send: { path, body: { digest: "u1" } }, confirms: true });
    expect(cashCard(cashCardReducer(asks, { type: "undo-cancelled" }), null)!.result).toMatch(/added/);

    const undone = [
      { type: "undo-sent", n: 3, confirms: true },
      {
        type: "undo-answered",
        n: 3,
        answer: { end: { is: "undone", done: { summary: "1 change undone", undone: [], kept: [], missed: [] } } },
      },
    ] as unknown as CashCardAction[];
    const over = undone.reduce(cashCardReducer, asks);
    expect(cashCard(over, null)).toMatchObject({ result: "1 change undone.", step: null, undo: null });
    expect(cashUndoes(over, null)).toBeNull();
  });
});
