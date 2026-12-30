// The Missing Receipt Form on the screen, pure (src/app/web/form-view.ts): what its card shows, when Approve can be used and
// what it sends, what each answer means, and what is kept when a line or the page is left. Made-up data only.

import { describe, expect, it } from "vitest";
import type { PreparedForm, UndoDone, UndoPreview } from "../src/app/api";
import {
  allSends,
  type ApproveEnd,
  discardAsks,
  filedAs,
  FORM_UNANSWERED,
  formCards,
  type FormLine,
  type FormsAction,
  formsApart,
  formSending,
  formSends,
  formsReducer,
  type FormsState,
  formsStatus,
  formUndoes,
  lineFormOf,
  makeBar,
  noForms,
  previewSends,
  readsAfterForm,
} from "../src/app/web/form-view";
import { CANT_PRINT, CHANGED, filed, FILED_SAYS, HALF_FILED, noForm, OVER_LIMIT, prepared } from "./helpers/forms-page";

const lineOf = (vendor: string): FormLine => ({
  year: 2026,
  key: `row:${vendor}`,
  what: `${vendor}, 03.10.2026, €24.90`,
  month: "2026-10",
});
const KIOSK = lineOf("Example Kiosk");
const RUN = "A run is going.";

const after = (...actions: FormsAction[]) => actions.reduce(formsReducer, { ...noForms, page: { month: "2026-10" } });
const then = (state: FormsState, ...actions: FormsAction[]) => actions.reduce(formsReducer, state);
const type = (field: "items" | "purpose" | "attendees", text: string, { key } = KIOSK): FormsAction => ({
  ...{ type: "typed", key, field, text },
});
/** Lost was chosen, and the card came. */
const lost = (form: PreparedForm = prepared("Example Kiosk")): FormsAction[] => [
  { type: "chose", line: KIOSK, kind: "lost" },
  { type: "asked", n: 1, lines: [KIOSK] },
  { type: "prepared", n: 1, forms: [form] },
];
const FILLED = [type("items", "Two folders"), type("purpose", "Orientation week")];
const ready = after(...lost(), ...FILLED);
const sent: FormsAction = { type: "sent", key: KIOSK.key, n: 2 };
const answer = (end: ApproveEnd): FormsAction => ({ type: "answered", n: 2, end });
const DONE = answer(filedAs(filed("change-1"), 200));

const shown = (state: FormsState, over: { held?: string | null; noReceipt?: boolean } = {}) =>
  lineFormOf(state, KIOSK.key, { held: null, noReceipt: true, ...over });
const form = (state: FormsState, held: string | null = null) => shown(state, { held })!.form!;
const card = (state: FormsState, held: string | null = null) => form(state, held).card!;

describe("the question on an opened line", () => {
  it("is asked of a line with no receipt, and of no other", () => {
    expect(shown(after())).toMatchObject({ ask: { lost: false, never: false, neverSays: null }, form: null });
    expect(shown(after(), { noReceipt: false })).toBeNull();
  });

  it("answers Never Given with where to go until there are records, and keeps what was typed for Lost", () => {
    const never = then(ready, { type: "chose", line: KIOSK, kind: "never" });
    expect(shown(never)).toMatchObject({
      ask: { lost: false, never: true, neverSays: "Records come in a later update. Until then, ask support." },
      form: null,
    });
    expect(card(then(never, { type: "chose", line: KIOSK, kind: "lost" })).fields[0]!.value).toBe("Two folders");
  });
});

describe("the card", () => {
  it("has the server's words, the fixed fields as text, and three fields to fill in", () => {
    const { filesTo, facts, fields, paidBy } = card(
      after(...lost(prepared("Example Kiosk", { attendees: "Students" }))),
    );
    expect(filesTo).toBe("Files to: Example Kiosk, 03.10.2026, €24.90, October");
    expect(facts.map(({ term, text }) => `${term}: ${text}`)).toEqual([
      "Date of Transaction: 02.10.2026",
      "Purchased From: Example Kiosk (EXAMPLE 123)",
      "Amount: €24.90",
      "Paid By: Card",
      "Signed By: Alex Example, 10.11.2026",
    ]);
    expect(fields.map(({ label, value }) => [label, value])).toEqual([
      ["Items", ""],
      ["Purpose", ""],
      ["Attendees", "Students"],
    ]);
    expect(paidBy).toBeNull();
  });

  it("asks how it was paid only when the bank doesn't say, and then sends it", () => {
    const state = after(...lost(prepared("Example Kiosk", { paidBy: null })), ...FILLED);
    expect(card(state).facts.map((f) => f.term)).not.toContain("Paid By");
    expect(card(state).why).toBe("Select how it was paid.");
    const picked = then(state, { type: "paid-by", key: KIOSK.key, paidBy: "cash" });
    expect(
      card(picked)
        .paidBy!.choices.filter((c) => c.on)
        .map((c) => c.label),
    ).toEqual(["Cash"]);
    expect(formSends(picked, KIOSK.key, null)).toMatchObject({ paidBy: "cash" });
    expect(formSends(ready, KIOSK.key, null)).not.toHaveProperty("paidBy");
  });

  describe("where nothing says that the line is a payment out", () => {
    const ASKS = "Nothing says whether this bank line is a payment out.";
    const asking = prepared("Example Kiosk", { asksPayment: ASKS });
    const say = (isPayment: boolean): FormsAction => ({ type: "is-payment", key: KIOSK.key, isPayment });
    const asked = after(...lost(asking), ...FILLED);

    it("asks it, and Approve and Preview wait until the admin has said it", () => {
      expect(card(ready).asksPayment).toBeNull();
      expect(card(asked)).toMatchObject({
        ...{ asksPayment: { says: ASKS, on: false }, why: "Say whether something was paid for." },
        ...{ approve: { inert: true }, preview: { inert: true } },
      });
      expect([formSends(asked, KIOSK.key, null), previewSends(asked, KIOSK.key)]).toEqual([null, null]);
      const said = then(asked, say(true));
      expect(card(said)).toMatchObject({ asksPayment: { on: true }, why: null, approve: { inert: false } });
      expect(formSends(said, KIOSK.key, null)).toMatchObject({ isPayment: true });
      expect(previewSends(said, KIOSK.key)).toMatchObject({ isPayment: true });
      expect(formSends(then(said, say(false)), KIOSK.key, null)).toBeNull();
    });

    it("sends it only where it was asked", () => {
      expect(formSends(then(ready, say(true)), KIOSK.key, null)).not.toHaveProperty("isPayment");
    });

    it("asks once more when the card is read again: the line may be another by then", () => {
      const read = (state: FormsState, form: PreparedForm) =>
        then(
          state,
          ...[sent, answer(filedAs({ error: CHANGED }, 409))],
          ...[{ type: "asked", n: 7, lines: [KIOSK] } as const, { type: "prepared", n: 7, forms: [form] } as const],
        );
      const again = read(then(asked, say(true)), asking);
      expect(card(again)).toMatchObject({ asksPayment: { on: false }, approve: { inert: true } });
      expect(card(again).fields[0]!.value).toBe("Two folders");
      // A card that didn't ask before doesn't say that it is as it was.
      expect(form(read(ready, asking)).found).toBe("Read again. Say whether something was paid for.");
    });

    it("counts as something typed, and doesn't change while the form is sent", () => {
      expect(discardAsks(then(after(...lost(asking)), say(true)), null)).not.toBeNull();
      const going = then(asked, say(true), sent);
      expect(card(then(going, say(false))).asksPayment!.on).toBe(true);
    });
  });

  it("says why a line can have no form, in place of the fields", () => {
    const { noForm: why, card: none } = form(after(...lost(noForm("Example Kiosk"))));
    expect([why, none]).toEqual([OVER_LIMIT, null]);
  });

  it("says why it couldn't be read, and passes over an answer to an older question", () => {
    const failed = after(...lost().slice(0, 2), {
      type: "prepare-failed",
      n: 1,
      message: "Couldn't work out the form.",
    });
    expect(form(failed)).toMatchObject({ problem: "Couldn't work out the form.", card: null, reading: null });
    const again = then(failed, { type: "asked", n: 3, lines: [KIOSK] });
    expect(form(again)).toMatchObject({ problem: null, reading: "Reading the bank line..." });
    expect(form(then(again, { type: "prepared", n: 1, forms: [noForm("Example Kiosk")] })).noForm).toBeNull();
  });
});

describe("Approve", () => {
  it.each([
    [[], "Fill in Items and Purpose first."],
    [[type("items", "Two folders"), type("purpose", "  ")], "Fill in Purpose first."],
    [[type("purpose", "Orientation week")], "Fill in Items first."],
  ])("can't be used until Items and Purpose are filled, and says what is missing: %#", (typed, why) => {
    const state = after(...lost(), ...typed);
    expect(card(state)).toMatchObject({ why, approve: { inert: true }, preview: { inert: true } });
    expect([formSends(state, KIOSK.key, null), previewSends(state, KIOSK.key)]).toEqual([null, null]);
  });

  it("sends what is on the card, with its mark, and the attendees as they stand", () => {
    const body = { line: { year: 2026, key: KIOSK.key }, items: "Two folders", purpose: "Orientation week" };
    expect(formSends(ready, KIOSK.key, null)).toEqual({ ...body, attendees: "", mark: "mark-Example Kiosk" });
    expect(previewSends(ready, KIOSK.key)).toEqual({ ...body, attendees: "" });
    const none = after(...lost(prepared("Example Kiosk", { attendees: "Students" })), ...FILLED, type("attendees", ""));
    expect(formSends(none, KIOSK.key, null)!.attendees).toBe("");
  });

  it("waits while a run is going, and Preview, which only reads, doesn't", () => {
    expect(card(ready, RUN)).toMatchObject({
      why: "Approve is unavailable. A run is going.",
      approve: { inert: true },
      preview: { inert: false },
    });
    expect(formSends(ready, KIOSK.key, RUN)).toBeNull();
  });

  it("isn't sent twice, and nothing on the card changes while it goes", () => {
    const going = then(ready, sent);
    expect(form(going)).toMatchObject({ progress: "Filing the form...", card: { locked: true, why: null } });
    expect([formSends(going, KIOSK.key, null), previewSends(going, KIOSK.key)]).toEqual([null, null]);
    expect(card(then(going, type("items", "Other"))).fields[0]!.value).toBe("Two folders");
    expect(formSending(going)).toBe("The app is still busy with your last click.");
    expect(formsStatus(going)).toBe("Example Kiosk, 03.10.2026, €24.90: Filing the form...");
  });
});

describe("a form that is filed", () => {
  it("says so in the server's words with what it left out, has Undo, and no card any more", () => {
    const warnings = ["Bank details were left out of the form's text."];
    const done = then(ready, sent, answer(filedAs(filed("change-1", { warnings }), 200)));
    expect(shown(done, { noReceipt: false })).toMatchObject({
      ask: null,
      form: { result: FILED_SAYS, notes: warnings, alert: null, card: null, undo: { inert: false } },
    });
    expect(formsStatus(done)).toBe(`Example Kiosk, 03.10.2026, €24.90: ${FILED_SAYS} ${warnings[0]}`);
    expect(formUndoes(done, KIOSK.key, null)).toEqual({
      send: { path: "/api/undo/changes/change-1", body: null },
      confirms: false,
    });
    expect(formUndoes(done, KIOSK.key, RUN)).toBeNull();
    expect(form(done, RUN).undo).toEqual({ inert: true, why: "Undo is unavailable. A run is going." });
  });

  it("says what goes with it and isn't in", () => {
    const missed = "The form is filed, but the Needs attention tab may not say so.";
    expect(form(then(ready, sent, answer(filedAs(filed("c", { missed }), 200))))).toMatchObject({
      result: FILED_SAYS,
      alert: missed,
    });
  });

  it("can be undone, and then made again from what was typed", () => {
    const preview = { digest: "d1", undo: [], kept: [], nothing: null, confirm: "Undo Change", entry: null };
    const asks = then(ready, sent, DONE, { type: "undo-sent", key: KIOSK.key, n: 3, confirms: false });
    const looked = then(asks, {
      ...{ type: "undo-answered", n: 3 },
      answer: { end: { is: "asks", changed: null }, preview: preview as unknown as UndoPreview },
    });
    expect(form(looked)).toMatchObject({ card: null, undo: null, step: { confirm: "Undo Change", inert: false } });
    expect(looked.focus).toMatchObject({ at: "step" });
    expect(formUndoes(looked, KIOSK.key, null)).toMatchObject({ send: { body: { digest: "d1" } }, confirms: true });

    const back = then(looked, { type: "undo-cancelled", key: KIOSK.key });
    expect([form(back).result, back.focus!.at]).toEqual([FILED_SAYS, "undo"]);

    const done: UndoDone = { summary: "Undid 1 change", undone: [], kept: [], missed: [] };
    const undone = then(
      looked,
      { type: "undo-sent", key: KIOSK.key, n: 4, confirms: true },
      { type: "undo-answered", n: 4, answer: { end: { is: "undone", done } } },
      { type: "asked", n: 5, lines: [KIOSK] },
      { type: "prepared", n: 5, forms: [prepared("Example Kiosk", { mark: "new" })] },
    );
    expect(form(undone)).toMatchObject({ result: "Undid 1 change.", step: null, card: { second: null } });
    expect(formSends(undone, KIOSK.key, null)).toMatchObject({ items: "Two folders", mark: "new" });
  });
});

describe("a form that isn't filed", () => {
  it("has a refusal beside its field, which gets the focus, until that field changes", () => {
    const body = { error: CANT_PRINT, field: "purpose" } as const;
    const refused = then(ready, sent, answer(filedAs(body, 422)));
    expect(card(refused).fields.map((f) => f.refusal)).toEqual([null, CANT_PRINT, null]);
    expect([form(refused).alert, refused.focus!.at]).toEqual([null, "purpose"]);
    expect(card(then(refused, type("items", "Other"))).fields[1]!.refusal).toBe(CANT_PRINT);
    expect(card(then(refused, type("purpose", "Coffee"))).fields[1]!.refusal).toBeNull();
    expect(formSends(refused, KIOSK.key, null)).not.toBeNull();
  });

  it("has the same for a preview, and a refusal of no field stands under the card", () => {
    const previewed = (refused: { error: string; field?: "purpose" }) =>
      then(
        ready,
        { type: "preview-sent", key: KIOSK.key, n: 6 },
        { type: "preview-ended", key: KIOSK.key, n: 6, refused },
      );
    expect(card(previewed({ error: CANT_PRINT, field: "purpose" })).fields[1]!.refusal).toBe(CANT_PRINT);
    expect(form(previewed({ error: "Couldn't work out the form." })).alert).toBe("Couldn't work out the form.");
  });

  it("because the line changed waits for Read Again, which keeps what was typed and says what is different", () => {
    const changed = then(ready, sent, answer(filedAs({ error: CHANGED }, 409)));
    expect(form(changed)).toMatchObject({ alert: CHANGED, readAgain: true, card: { why: "Use Read Again first." } });
    expect(formSends(changed, KIOSK.key, null)).toBeNull();
    const again = (over: object) => {
      const now = { ...prepared("Example Kiosk", { mark: "new", ...over }) };
      return then(changed, { type: "asked", n: 7, lines: [KIOSK] }, { type: "prepared", n: 7, forms: [now] });
    };
    expect(form(again({}))).toMatchObject({
      found: "Read again. Nothing on this card is different.",
      alert: null,
      readAgain: false,
    });
    expect(form(again({ paidBy: "transfer" })).found).toBe("Read again. Paid By is different now.");
    expect(formSends(again({}), KIOSK.key, null)).toMatchObject({ items: "Two folders", mark: "new" });
  });

  it("whose line is gone after Read Again keeps what was typed on show", () => {
    const gone = noForm("Example Kiosk", "That bank line has changed in the finance sheet, or is gone.");
    const state = then(
      ready,
      sent,
      answer(filedAs({ error: CHANGED }, 409)),
      { type: "asked", n: 7, lines: [KIOSK] },
      { type: "prepared", n: 7, forms: [gone] },
    );
    expect(form(state)).toMatchObject({
      card: null,
      typed: [
        { term: "Items", text: "Two folders" },
        { term: "Purpose", text: "Orientation week" },
      ],
    });
  });

  it("because a run is in the way can be sent again as it is", () => {
    const refused = then(ready, sent, answer(filedAs({ error: RUN, runGoing: true }, 409)));
    expect(form(refused)).toMatchObject({ alert: RUN, readAgain: false });
    expect(formSends(refused, KIOSK.key, null)).not.toBeNull();
  });

  it("because it stopped half way says what is in and what isn't, has Undo, and says first that again makes a second", () => {
    const body = {
      error: HALF_FILED,
      done: ['The form is in the folder "October".'],
      left: ["The form isn't on the bank line."],
      change: "change-2",
    };
    const half = then(ready, sent, answer(filedAs(body, 502)));
    const view = form(half);
    expect(view.alert).toBe(HALF_FILED);
    expect(view.lists.map((l) => [l.heading, l.lines.map((line) => line.what)])).toEqual([
      ["What is done", body.done],
      ["What isn't", body.left],
    ]);
    expect(view.undo).toEqual({ inert: false, why: null });
    expect(view.card!.second).toBe(
      "The first form may be in its folder already, and approving again makes a second one. To take the first one back, use Undo before you approve again.",
    );
    // Typing, or a refusal after it, doesn't make it safe.
    expect(card(then(half, type("items", "Other"))).second).not.toBeNull();
    const nowRefused = then(half, { ...sent, n: 3 }, { type: "answered", n: 3, end: filedAs({ error: "No." }, 422) });
    expect(card(nowRefused).second).toMatch(/makes a second one\.$/);
  });

  describe("warns of a second form for as long as the first may be there", () => {
    const half = then(ready, sent, answer(filedAs({ error: HALF_FILED, left: ["x"], change: "c" }, 502)));
    const again = [{ type: "chose", line: KIOSK, kind: "lost" } as const, ...lost().slice(1)];
    const putAway: FormsAction = { type: "put-away", key: KIOSK.key };
    const discarded: FormsAction = { type: "discarded", keys: null };

    it.each([
      ["closed, then discarded", [{ type: "line-closed", key: KIOSK.key }, putAway, discarded]],
      ["discarded, then closed", [discarded, putAway]],
    ] satisfies [string, FormsAction[]][])("also once it was %s", (_how, actions) => {
      const gone = then(half, ...actions);
      expect(gone.forms).toEqual({});
      expect(card(then(gone, ...again)).second).toMatch(/makes a second one\.$/);
    });

    const undo = (state: FormsState, missed: string[]) => {
      const done: UndoDone = { summary: "Undid 1 change", undone: [], kept: [], missed };
      return then(
        state,
        { type: "undo-sent", key: KIOSK.key, n: 8, confirms: true },
        { type: "undo-answered", n: 8, answer: { end: { is: "undone", done } } },
        { type: "asked", n: 9, lines: [KIOSK] },
        { type: "prepared", n: 9, forms: [prepared("Example Kiosk")] },
      );
    };

    it("until its undo took all of it back", () => {
      expect(card(undo(half, [])).second).toBeNull();
      expect(card(undo(half, ["The form's file"])).second).toMatch(/makes a second one\.$/);
    });

    it("also when a second one was filed and undone", () => {
      const second = then(half, { ...sent, n: 7 }, { type: "answered", n: 7, end: filedAs(filed("c2"), 200) });
      expect(card(undo(second, [])).second).toMatch(/makes a second one\.$/);
    });
  });

  it("names the problem to report when something failed, and none for a refusal", () => {
    const ends: [string, ApproveEnd][] = [
      ["stopped half way", filedAs({ error: HALF_FILED, left: ["x"], change: "c", problemId: "p1" }, 502)],
      ["never began", filedAs({ error: "Google can't be reached.", problemId: "p1" }, 502)],
      ["left its item open", filedAs({ ...filed("c"), missed: "The item may be open.", problemId: "p1" }, 200)],
    ];
    for (const [what, end] of ends) {
      const state = then(ready, sent, answer(end));
      expect([what, form(state).alertReport]).toEqual([what, "p1"]);
      const [apart] = formsApart(state, { month: "2026-10", opened: [], onPage: () => true });
      expect([what, apart!.alertReport]).toEqual([what, "p1"]);
    }
    const changed = then(ready, sent, answer(filedAs({ error: CHANGED }, 409)));
    expect(form(changed).alertReport).toBeUndefined();
    const reading = then(ready, { type: "asked", n: 7, lines: [KIOSK] });
    const unread = then(reading, { type: "prepare-failed", n: 7, message: "No.", problemId: "p2" });
    expect(form(unread)).toMatchObject({ problem: "No.", problemReport: "p2" });
    expect(form(then(unread, { type: "asked", n: 8, lines: [KIOSK] })).problemReport).toBeUndefined();
    const refused = { error: "Google can't be reached.", problemId: "p3" };
    const previewed = then(
      ready,
      { type: "preview-sent", key: KIOSK.key, n: 6 },
      { type: "preview-ended", key: KIOSK.key, n: 6, refused },
    );
    expect(form(previewed)).toMatchObject({ alert: refused.error, alertReport: "p3" });
  });

  it("can be closed, but not while something came of it that has to be seen", () => {
    expect(form(ready).cancels).toBe(true);
    const half = filedAs({ error: HALF_FILED, left: ["x"], change: null }, 502);
    for (const state of [then(ready, sent), then(ready, sent, DONE), then(ready, sent, answer(half))])
      expect(form(state).cancels).toBe(false);
  });

  it("because its line got a receipt meanwhile says so, with what was typed", () => {
    expect(shown(ready, { noReceipt: false })).toMatchObject({
      ask: null,
      form: {
        ...{ card: null, noForm: "This bank line has a receipt now, so it needs no form.", cancels: true },
        typed: [{ text: "Two folders" }, { text: "Orientation week" }],
      },
    });
  });

  it("because the app never answered counts as one that may be there, with nothing to undo", () => {
    const unheard = then(ready, sent, answer(FORM_UNANSWERED));
    expect(form(unheard)).toMatchObject({ undo: null, card: { second: expect.stringMatching(/second one\.$/) } });
    expect(form(unheard).alert).toMatch(/^The app didn't answer, so it isn't known whether the form was filed\./);
  });
});

describe("an earlier run that stopped part-way, which only this answer tells of", () => {
  const stoppedRun = "The last run (Fill categories) stopped at 1 of 1. What it did is kept.";
  it.each([
    ["was filed", filedAs({ ...filed("c"), stoppedRun }, 200)],
    ["was refused", filedAs({ error: CANT_PRINT, field: "purpose", stoppedRun }, 422)],
    ["changed", filedAs({ error: CHANGED, stoppedRun }, 409)],
    ["stopped half way", filedAs({ error: HALF_FILED, left: ["x"], change: "c", stoppedRun }, 502)],
  ])("is told beside a form that %s, and said", (_how, end) => {
    const told = then(ready, sent, answer(end));
    expect(form(told).stoppedRun).toBe(stoppedRun);
    expect(formsStatus(told)).toContain(stoppedRun);
    // The next answer doesn't take it away.
    const again = { ...end, stoppedRun: undefined };
    const next = then(told, { ...sent, n: 3 }, { type: "answered", n: 3, end: again });
    expect(form(next).stoppedRun).toBe(stoppedRun);
  });

  it("is told at the top when the line was closed meanwhile", () => {
    const end = filedAs({ ...filed("c"), stoppedRun }, 200);
    const state = then(ready, sent, { type: "line-closed", key: KIOSK.key }, answer(end));
    expect(formsApart(state, { month: "2026-10", opened: [], onPage: () => true })).toMatchObject([{ stoppedRun }]);
  });
});

describe("what an answer has read again", () => {
  it.each([
    [filedAs(filed("c"), 200), { months: true, lock: false }],
    [filedAs({ error: HALF_FILED, left: ["x"], change: null }, 502), { months: true, lock: true }],
    [filedAs({ error: "Couldn't reach Google." }, 502), { months: false, lock: true }],
    [filedAs({ error: CHANGED }, 409), { months: false, lock: true }],
  ])("%#", (end, reads) => expect(readsAfterForm(end)).toEqual(reads));
});

describe("when the line is closed or the page left", () => {
  const closed: FormsAction = { type: "line-closed", key: KIOSK.key };
  const at = { month: "2026-10", opened: [], onPage: () => true };

  it("keeps what was typed for the next time it is opened, and nothing of an empty card", () => {
    expect(card(then(ready, closed)).fields[0]!.value).toBe("Two folders");
    expect(then(after(...lost()), closed).forms).toEqual({});
    expect(then(ready, sent, DONE, closed).forms).toEqual({});
  });

  it("tells at the top how one goes that was closed meanwhile, on any page, until Close", () => {
    const going = then(ready, sent, closed);
    expect(formsApart(going, at)).toMatchObject([{ progress: "Filing the form...", closes: false }]);
    const ended = then(going, { type: "page-shown", page: null }, answer(filedAs({ error: RUN, runGoing: true }, 409)));
    expect(formsStatus(ended)).toBe(`${KIOSK.what}: ${RUN}`);
    expect(formsApart(ended, at)).toMatchObject([{ alert: RUN, closes: true, typed: [] }]);
    expect(formsApart(ended, { ...at, opened: [KIOSK.key] })).toEqual([]);
    expect(formsApart(ended, { ...at, month: "2026-09" })).toEqual([]);
    const away = then(ended, { type: "put-away", key: KIOSK.key });
    expect(formsApart(away, at)).toEqual([]);
    expect(card(away).fields[0]!.value).toBe("Two folders");
  });

  it("keeps a half filed one, with its undo, though the line is closed", () => {
    const half = filedAs({ error: HALF_FILED, left: ["x"], change: "c" }, 502);
    const state = then(ready, sent, answer(half), closed);
    expect(formsApart(state, at)).toMatchObject([{ alert: HALF_FILED }]);
    expect(form(state).undo).not.toBeNull();
    expect(then(state, { type: "discarded", keys: null }).forms).not.toEqual({});
  });

  it("shows what was typed for a line that isn't on the page any more", () => {
    expect(formsApart(ready, { ...at, onPage: () => false })).toMatchObject([
      { alert: expect.stringMatching(/isn't on the page any more/), typed: [{ text: "Two folders" }, {}] },
    ]);
    expect(formsApart(ready, at)).toEqual([]);
  });

  it("asks first only when something typed would go, and names whose it is", () => {
    expect(discardAsks(ready, null)).toEqual({
      title: "Discard What You Typed?",
      says: "You typed something on the form of Example Kiosk, 03.10.2026, €24.90. It isn't filed yet.",
    });
    expect(discardAsks(ready, ["row:another"])).toBeNull();
    for (const state of [after(...lost()), then(ready, sent), then(ready, sent, DONE)])
      expect(discardAsks(state, null)).toBeNull();
    expect(then(ready, { type: "discarded", keys: null }).forms).toEqual({});
  });
});

describe("several at once", () => {
  const [CAFE, BOOKS, PIANO] = [lineOf("Example Cafe"), lineOf("Example Books"), lineOf("Example Pianos")];
  const LINES = [KIOSK, CAFE, BOOKS, PIANO];
  const CARDS = [prepared("Example Kiosk"), prepared("Example Cafe"), prepared("Example Books")];
  const opened: FormsAction[] = [
    { type: "cards-opened", month: "2026-10", lines: LINES },
    { type: "asked", n: 1, lines: LINES },
  ];
  const three = after(...opened, { type: "prepared", n: 1, forms: [...CARDS, noForm("Example Pianos")] });
  const fill = (line: FormLine) => [type("items", `Items of ${line.what}`, line), type("purpose", "Term start", line)];
  const allFilled = then(three, ...fill(KIOSK), ...fill(CAFE), ...fill(BOOKS));
  const cards = (state: FormsState, held: string | null = null) =>
    formCards(state, { month: "2026-10", name: "October 2026", held })!;
  const one = (state: FormsState, { key }: FormLine) => cards(state).cards.find((c) => c.key === key)!;
  const send = ({ key }: FormLine, n: number): FormsAction => ({ type: "sent", key, n });
  const answerTo = (n: number, end: ApproveEnd): FormsAction => ({ type: "answered", n, end });
  const FILED = filedAs(filed("c"), 200);

  it("has a bar that counts the ticked lines on the page, and one primary button at most", () => {
    const ticked = after({ type: "ticked", key: "a" }, { type: "ticked", key: "b" }, { type: "ticked", key: "gone" });
    expect(makeBar(after(), [], false)).toBeNull();
    expect(makeBar(after(), ["a"], false)).toEqual({
      ...{ says: "Tick the lines whose receipt is lost.", label: "Make Forms", inert: true, isPrimary: false },
    });
    expect(makeBar(ticked, ["a", "b", "c"], false)).toEqual({
      ...{ says: "2 lines ticked.", label: "Make Forms for 2 Lines", inert: false, isPrimary: true },
    });
    expect(makeBar(then(ticked, { type: "ticked", key: "b" }), ["a", "b"], true)).toMatchObject({
      ...{ says: "1 line ticked.", label: "Make a Form for 1 Line", isPrimary: false },
    });
  });

  it("shows the cards in the page's order, and the line over the limit apart with its reason", () => {
    const view = cards(three);
    expect(view.cards.map((c) => c.what)).toEqual([KIOSK.what, CAFE.what, BOOKS.what]);
    expect(view.apart).toEqual([{ key: PIANO.key, what: PIANO.what, why: OVER_LIMIT, typed: [] }]);
    expect([view.says, view.back]).toEqual(["3 forms to make.", "Back to October 2026"]);
    expect(formCards(three, { month: "2026-09", name: "September 2026", held: null })).toBeNull();
    // Nothing takes the focus from what is over them all.
    expect(three.focus).toBeNull();
  });

  it("says that it reads them, and why it couldn't, once and not on each card", () => {
    const reading = after(...opened);
    expect(cards(reading)).toMatchObject({ reading: "Reading 4 bank lines...", problem: null, cards: [], all: null });
    const failed = then(reading, { type: "prepare-failed", n: 1, message: "Couldn't work out the form." });
    expect(cards(failed)).toMatchObject({ reading: null, problem: "Couldn't work out the form.", cards: [] });
  });

  it("can approve all only once each is ready, and sends each its own words in order", () => {
    const two = then(three, ...fill(KIOSK), ...fill(CAFE));
    expect(cards(two).all).toEqual({ inert: true, why: "1 form isn't ready yet, and says why." });
    expect(cards(three).all!.why).toBe("3 forms aren't ready yet, and say why.");
    expect(allSends(two, null)).toBeNull();
    expect(cards(allFilled).all).toEqual({ inert: false, why: null });
    expect(allSends(allFilled, null)!.map(({ body }) => [body.items, body.mark])).toEqual([
      [`Items of ${KIOSK.what}`, "mark-Example Kiosk"],
      [`Items of ${CAFE.what}`, "mark-Example Cafe"],
      [`Items of ${BOOKS.what}`, "mark-Example Books"],
    ]);
    expect(cards(allFilled, RUN).all).toEqual({ inert: true, why: "Approve All is unavailable. A run is going." });
    expect(allSends(allFilled, RUN)).toBeNull();
  });

  it("locks every card while it goes, says each result, and keeps what was typed where it stopped", () => {
    const going = then(allFilled, { type: "all", isGoing: true }, send(KIOSK, 2));
    expect(cards(going).all).toEqual({ inert: true, why: "Filing one form after another..." });
    expect(cards(going).cards.map((c) => c.card!.locked)).toEqual([true, true, true]);
    expect(then(going, type("items", "Other", BOOKS)).forms).toEqual(going.forms);

    const next = then(going, answerTo(2, FILED), send(CAFE, 3));
    expect(formsStatus(next)).toBe(`${KIOSK.what}: ${FILED_SAYS} ${CAFE.what}: Filing the form...`);
    const refused = filedAs({ error: CANT_PRINT, field: "purpose" }, 422);
    const stopped = then(next, answerTo(3, refused), { type: "all", isGoing: false });
    expect(cards(stopped).says).toBe("1 of 3 forms is filed.");
    expect(one(stopped, KIOSK)).toMatchObject({ result: FILED_SAYS, card: null, undo: { inert: false } });
    expect(one(stopped, CAFE).card!.fields.map((f) => f.refusal)).toEqual([null, CANT_PRINT, null]);
    expect(one(stopped, BOOKS).card!.fields[0]!.value).toBe(`Items of ${BOOKS.what}`);
    expect(stopped.focus).toMatchObject({ key: CAFE.key, at: "purpose" });
    expect(allSends(stopped, null)!.map((s) => s.key)).toEqual([CAFE.key, BOOKS.key]);
  });

  it("has no Approve All once every form is filed, or for one card", () => {
    const state = [KIOSK, CAFE, BOOKS].reduce(
      (s, line, i) => then(s, send(line, i + 2), answerTo(i + 2, FILED)),
      allFilled,
    );
    expect(cards(state)).toMatchObject({ all: null, says: "All 3 forms are filed.", hint: null });
    const single = after(
      { type: "cards-opened", month: "2026-10", lines: [KIOSK] },
      { type: "asked", n: 1, lines: [KIOSK] },
      { type: "prepared", n: 1, forms: [prepared("Example Kiosk")] },
    );
    expect(cards(single)).toMatchObject({ all: null, says: "1 form to make.", cards: [{ card: { copy: null } }] });
    expect(single.focus).toMatchObject({ at: "title" });
  });

  it("leaves a form that stopped half way out of Approve All, and says so", () => {
    const half = filedAs({ error: HALF_FILED, left: ["x"], change: "c" }, 502);
    const state = then(allFilled, send(KIOSK, 2), answerTo(2, half));
    expect(allSends(state, null)!.map((s) => s.key)).toEqual([CAFE.key, BOOKS.key]);
    expect(cards(state).note).toBe(
      "Approve All leaves out 1 form that may be in its folder already. Approve it by itself.",
    );
    // By itself it can still be sent.
    expect(formSends(state, KIOSK.key, null)).not.toBeNull();
  });

  it("copies what was typed on one into the empty fields of the others, and nothing over what is there", () => {
    const picked = prepared("Example Books", { paidBy: null, asksPayment: "Was it a payment?" });
    const start = after(...opened, {
      ...{ type: "prepared", n: 1 },
      forms: [prepared("Example Kiosk", { paidBy: null }), CARDS[1]!, picked, noForm("Example Pianos")],
    });
    expect(one(start, KIOSK).card!.copy).toEqual({ inert: true });
    const typed = then(
      start,
      type("purpose", "Term start"),
      type("attendees", "Students"),
      { type: "paid-by", key: KIOSK.key, paidBy: "cash" },
      { type: "is-payment", key: KIOSK.key, isPayment: true },
      type("items", "Plasters", CAFE),
      type("purpose", "First aid", CAFE),
    );
    expect(one(typed, KIOSK).card!.copy).toEqual({ inert: false });
    const copied = then(typed, { type: "copied", key: KIOSK.key });
    const values = (line: FormLine) => one(copied, line).card!.fields.map((f) => f.value);
    expect(values(CAFE)).toEqual(["Plasters", "First aid", "Students"]);
    expect(values(BOOKS)).toEqual(["", "Term start", "Students"]);
    // How it was paid, and that it was, is a fact of each payment.
    expect(one(copied, BOOKS).card!.why).toBe(
      "Say whether something was paid for. Fill in Items first. Select how it was paid.",
    );
    expect(formsStatus(copied)).toBe("Copied to 2 other forms.");
    expect(one(copied, KIOSK).card!.copy).toEqual({ inert: true });
  });

  it("leaves the Settings' attendees on the other cards as they are, since that field isn't empty", () => {
    const terms = { attendees: "Students and staff" };
    const start = after(
      { type: "cards-opened", month: "2026-10", lines: [KIOSK, CAFE] },
      { type: "asked", n: 1, lines: [KIOSK, CAFE] },
      { type: "prepared", n: 1, forms: [prepared("Example Kiosk", terms), prepared("Example Cafe", terms)] },
    );
    for (const typed of ["Alex Example", ""]) {
      const copied = then(start, ...FILLED, type("attendees", typed), { type: "copied", key: KIOSK.key });
      expect(one(copied, CAFE).card!.fields.map((f) => f.value)).toEqual([
        ...["Two folders", "Orientation week", "Students and staff"],
      ]);
      expect(formSends(copied, CAFE.key, null)!.attendees).toBe("Students and staff");
    }
  });

  it("closed, forgets the cards and what was typed, and keeps the ticks", () => {
    const ticked = then(allFilled, { type: "ticked", key: BOOKS.key });
    expect(discardAsks(ticked, ticked.cards!.keys)!.says).toBe(
      "You typed something on 3 forms. They aren't filed yet.",
    );
    const closed = then(ticked, { type: "discarded", keys: ticked.cards!.keys }, { type: "cards-closed" });
    expect([closed.forms, closed.cards, closed.ticks]).toEqual([{}, null, [BOOKS.key]]);
    expect(then(ticked, { type: "discarded", keys: null }).cards).toBeNull();
  });
});
