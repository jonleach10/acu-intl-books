// What an opened bank line's form shows, what typing and each key do in its Category field, what Save sends, and what each
// answer leaves on the screen. Pure, on Node. Made-up data only.

import { describe, expect, it } from "vitest";
import type { LineDetail, LineRefused, LineSaved, UndoDone, UndoPreview } from "../src/app/api";
import {
  decided,
  type Field,
  fieldAtRest,
  type FieldOption,
  fieldReducer,
  fieldView,
  keyDoes,
} from "../src/app/web/choice-field";
import { readsAfterUndo, undoneAs, undoSend, undoUnanswered } from "../src/app/web/click-undo";
import { sendingReason } from "../src/app/web/clicks";
import {
  type LineFormView,
  lineForm,
  lineOnPage,
  lineSends,
  type LinesAction,
  linesApart,
  linesAsRead,
  linesReducer,
  type LinesState,
  linesStatus,
  lineUndoes,
  noLines,
  readsAfterSave,
  type SaveAnswer,
  savedAs,
  saveUnanswered,
} from "../src/app/web/line-form";
import { bankLine, lineDetail, octoberView, onLine } from "./helpers/month-items";

const EMPTY = bankLine({ vendor: "Example Kiosk", state: "needs-you", category: "" });
const BOOKS = bankLine({ vendor: "Example Books", category: "Books" });
const KEY = EMPTY.key!;
const WHAT = "Example Kiosk, 03.10.2026, €24.90";
const VIEW = octoberView({
  lines: [EMPTY, BOOKS],
  open: [onLine(1, EMPTY, { kind: 7, kindName: "No Category" }, { missingReceipt: false, noCategory: true })],
});
const CHANGED = "This bank line changed since you opened it. Here is how it is now.";

const after = (state: LinesState, ...actions: LinesAction[]): LinesState => actions.reduce(linesReducer, state);
const at = (key: string, held: string | null = null) => ({ held, page: lineOnPage(VIEW, key) });
const form = (state: LinesState, key = KEY, held: string | null = null): LineFormView =>
  lineForm(state, key, at(key, held));
/** The state once the line was opened and its answer came, as question `n`. */
const opened = (detail: LineDetail, from = noLines, n = 1): LinesState => {
  const key = detail.line.key!;
  const beside = lineOnPage(VIEW, key)?.category ?? "";
  return after(from, { type: "asked", key, n, beside }, { type: "read-shown", key, n, detail });
};
const type = (text: string, key = KEY): LinesAction => ({ type: "field", key, act: { do: "type", text } });
const pick = (value: string, key = KEY): LinesAction => ({ type: "field", key, act: { do: "pick", value } });
const tag = (name: string, key = KEY): LinesAction => ({ type: "tag", key, tag: name });
/** The state once Save was pressed, as click 10. */
function save(state: LinesState, key = KEY): LinesState {
  const send = lineSends(state, key, at(key));
  if (send === null) throw new Error("Nothing to send");
  return after(state, { type: "sent", save: { ...send.save, n: 10 } });
}
const answer = (state: LinesState, answered: SaveAnswer) => after(state, { type: "answered", n: 10, answer: answered });
const says = (status: number, body: LineSaved | LineRefused) => (state: LinesState) =>
  answer(state, savedAs(status, body));
const body = (state: LinesState, key = KEY) => lineSends(state, key, at(key))?.body;

const LINE = opened(lineDetail(EMPTY));
const TRAVEL = after(LINE, pick("Travel"));
const HELD = opened(lineDetail(BOOKS, { tags: ["Events"] }));
const ruled = (line: typeof EMPTY, category: string, tags: string[] = [], held: string[] = []) =>
  opened(lineDetail(line, { tags: held, rules: { category, tags, says: "Matched by the Vendor column" } }));

describe("the Category field", () => {
  const OPTIONS: FieldOption[] = ["Books", "Meals", "Travel", "Transport"].map((v) => ({ value: v, label: v }));
  const rest = (value = ""): Field => ({ value, ...fieldAtRest });
  /** What the keys and texts leave: a text is typed, and a key is pressed. */
  const does = (from: Field, ...steps: ({ key: string } | string)[]): Field =>
    steps.reduce((field, step) => {
      const action =
        typeof step === "string" ? ({ do: "type", text: step } as const) : keyDoes(field, OPTIONS, step.key);
      return action === null ? field : fieldReducer(field, OPTIONS, action);
    }, from);
  const key = (name: string) => ({ key: name });
  const labels = (field: Field) => fieldView(field, OPTIONS).options.map((o) => (o.active ? `[${o.label}]` : o.label));

  it("lists the names that start with what is typed, whatever its case, the first ready to be taken", () => {
    expect(labels(does(rest(), "tr"))).toEqual(["[Travel]", "Transport"]);
    expect(labels(does(rest(), " TRANS"))).toEqual(["[Transport]"]);
    // Only the start counts.
    expect(fieldView(does(rest(), "ravel"), OPTIONS)).toMatchObject({ options: [], fitsNone: true, text: "ravel" });
    expect(labels(does(rest("Meals"), ""))).toEqual(["Books", "Meals", "Travel", "Transport"]);
  });

  it.each(["Enter", "Tab"])("takes that one with %s, and shows it", (taking) => {
    const taken = does(rest(), "tr", key(taking));
    expect(taken).toEqual(rest("Travel"));
    expect(fieldView(taken, OPTIONS)).toMatchObject({ text: "Travel", options: [] });
  });

  it("goes through the list with the arrows, round its ends, and opens on what it holds", () => {
    expect(labels(does(rest("Meals"), key("ArrowDown")))).toEqual(["Books", "[Meals]", "Travel", "Transport"]);
    expect(does(rest(), key("ArrowDown")).list).toEqual({ active: "Books" });
    expect(does(rest(), key("ArrowUp")).list).toEqual({ active: "Transport" });
    expect(does(rest("Meals"), key("ArrowDown"), key("ArrowDown"), key("Enter")).value).toBe("Travel");
    expect(does(rest("Transport"), key("ArrowDown"), key("ArrowDown")).list).toEqual({ active: "Books" });
    expect(does(rest(), "tr", key("ArrowUp")).list).toEqual({ active: "Transport" });
  });

  it("never guesses: it stands for no value until the text is one of the list, or empty", () => {
    const value = (text: string) => decided(does(rest("Meals"), text), OPTIONS);
    expect([value("tr"), value("travel "), value("  "), value("xyz")]).toEqual([null, "Travel", "", null]);
    const left = (text: string) => fieldReducer(does(rest("Meals"), text), OPTIONS, { do: "leave" });
    expect(left("travel")).toEqual(rest("Travel"));
    expect(left("")).toEqual(rest(""));
    expect(left("tr")).toEqual({ value: "Meals", typed: "tr", list: null });
  });

  it("puts back what it held with Escape, and leaves every other key alone", () => {
    expect(does(rest("Meals"), "tr", key("Escape"))).toEqual(rest("Meals"));
    for (const name of ["Escape", "Enter", "Tab", "a", "Home"])
      expect(keyDoes(rest("Meals"), OPTIONS, name)).toBeNull();
    // With none to take, Enter is the form's.
    expect(keyDoes(does(rest(), "xyz"), OPTIONS, "Enter")).toBeNull();
    expect(does(rest("Meals"), "", key("Enter"))).toEqual(rest(""));
  });
});

describe("an opened line", () => {
  it("is asked for, and shows its own answer: a Category to choose, its tags, and why there is nothing to save", () => {
    const asked = after(noLines, { type: "asked", key: KEY, n: 1, beside: "" });
    expect(form(asked)).toMatchObject({ reading: "Reading its Category...", category: null, save: null });

    expect(form(HELD, BOOKS.key!)).toMatchObject({
      reading: null,
      category: { text: "Books", none: null, now: null, options: [] },
      tags: {
        choices: [
          { tag: "Events", on: true },
          { tag: "Term 1", on: false },
        ],
      },
      rules: null,
      save: { label: "Save", inert: true, why: "Nothing to save yet." },
      cancels: false,
    });
    expect(lineSends(HELD, BOOKS.key!, at(BOOKS.key!))).toBeNull();
  });

  it("starts in the field only when it has no Category and it can be set", () => {
    expect([form(LINE).startsInField, form(HELD, BOOKS.key!).startsInField]).toEqual([true, false]);
    expect(form(LINE, KEY, "A run is going.").startsInField).toBe(false);
    expect(form(TRAVEL).startsInField).toBe(false);
  });

  it("that couldn't be read says why, and passes a late answer over", () => {
    const failed = after(
      noLines,
      { type: "asked", key: KEY, n: 1, beside: "" },
      { type: "asked", key: KEY, n: 2, beside: "" },
      { type: "read-shown", key: KEY, n: 1, detail: lineDetail(EMPTY) },
      { type: "read-failed", key: KEY, n: 2, message: "Couldn't read the sheet." },
    );
    expect(form(failed)).toMatchObject({ problem: "Couldn't read the sheet.", reading: null, category: null });
    expect(form(opened(lineDetail(EMPTY), failed, 3))).toMatchObject({ problem: null, category: { text: "" } });
  });

  it("whose choices can't be read says its Category in words, and why Save is unavailable", () => {
    const missing = ["The Categories tab is empty.", "The rules need fixing."];
    const state = opened(lineDetail(BOOKS, { choices: null, rules: null, missing }));
    expect(form(state, BOOKS.key!)).toMatchObject({
      holds: "Books",
      category: null,
      tags: null,
      missing: null,
      save: { inert: true, why: `Save is unavailable. ${missing.join(" ")}` },
    });
    // With only the rules unread, the choices are there and a note says what is missing.
    const noRules = opened(lineDetail(BOOKS, { rules: null, missing: ["The rules need fixing."] }));
    expect(form(noRules, BOOKS.key!)).toMatchObject({ category: { text: "Books" }, missing: "The rules need fixing." });
  });

  it("shows what the server says of a cell, and no tags where there are none", () => {
    const { choices } = lineDetail(EMPTY);
    const category = { ...choices!.category, says: "The Category cell holds a link." };
    const view = form(opened(lineDetail(EMPTY, { choices: { category, tag: null } })));
    expect(view).toMatchObject({ category: { says: "The Category cell holds a link." }, tags: null });
  });
});

describe("what Save sends", () => {
  it("is only what differs, with the answer's `seen`, to the line's own address", () => {
    expect(lineSends(TRAVEL, KEY, at(KEY))).toEqual({
      path: `/api/lines/${encodeURIComponent(KEY)}/category`,
      body: { category: "Travel", seen: "seen--" },
      save: { do: "save", id: KEY, what: WHAT, month: "2026-10", set: { category: "Travel" }, again: false },
    });
    const key = BOOKS.key!;
    expect(body(after(HELD, tag("Term 1", key)), key)).toEqual({
      tags: ["Events", "Term 1"],
      seen: "seen-Books-Events",
    });
    expect(body(after(HELD, tag("Events", key)), key)).toMatchObject({ tags: [] });
    const both = after(HELD, pick("Meals", key), tag("Events", key));
    expect(body(both, key)).toMatchObject({ category: "Meals", tags: [] });
  });

  it("is nothing once everything is as it was", () => {
    const key = BOOKS.key!;
    const back = after(HELD, pick("Meals", key), pick("Books", key), tag("Events", key), tag("Events", key));
    expect([body(back, key), form(back, key).cancels]).toEqual([undefined, false]);
    const cancelled = after(HELD, pick("Meals", key), tag("Term 1", key), { type: "cancelled", key });
    expect([body(cancelled, key), form(cancelled, key).category!.text]).toEqual([undefined, "Books"]);
  });

  it("clears the Category for an empty field, and for No Category, which only a line that has one offers", () => {
    const key = BOOKS.key!;
    const options = (state: LinesState, of: string) =>
      form(after(state, { type: "field", key: of, act: { do: "open" } }), of).category!.options.map((o) => o.label);
    expect(options(HELD, key)).toEqual(["Books", "Meals", "Travel", "Transport", "No Category"]);
    expect(options(LINE, KEY)).not.toContain("No Category");
    expect(body(after(HELD, type("", key)), key)).toMatchObject({ category: "" });
    expect(body(after(HELD, pick("", key)), key)).toMatchObject({ category: "" });
    expect(form(after(HELD, pick("", key)), key).category!.now).toBe("It is Books until you save.");
  });

  it("is nothing while the text is no Category, and says what to do", () => {
    const half = after(LINE, type("tr"));
    // The open list shows what to do by itself.
    expect(form(half).save).toMatchObject({ inert: true, why: null });
    expect(body(half)).toBeUndefined();
    const why = "Choose a Category from the list, or empty the field.";
    const left = after(half, { type: "field", key: KEY, act: { do: "leave" } });
    for (const state of [left, after(LINE, type("xyz"))]) expect(form(state).save).toMatchObject({ inert: true, why });
    expect(form(after(LINE, type("xyz"))).category!.none).toBe('No Category starts with "xyz".');
    expect(body(after(LINE, type("travel")))).toMatchObject({ category: "Travel" });
  });

  it("is nothing while something holds it back, and says what", () => {
    const held = "A run is going: Filing.";
    expect(form(TRAVEL, KEY, held).save).toMatchObject({ inert: true, why: `Save is unavailable. ${held}` });
    expect(lineSends(TRAVEL, KEY, at(KEY, held))).toBeNull();
    // What is picked stays, and more can be.
    expect(form(after(TRAVEL, tag("Events")), KEY, held)).toMatchObject({
      category: { text: "Travel" },
      locked: false,
    });
  });
});

describe("what the vendor rules give", () => {
  const press = (state: LinesState, key = KEY) => form(state, key).rules?.press;

  it("is saved in one press when the line has no Category, with its tags", () => {
    const state = ruled(EMPTY, "travel", ["events"]);
    expect(form(state).rules).toMatchObject({
      says: "The vendor rules give this bank line Travel, and the tag Events.",
      press: { label: "Save Travel, Events", saves: true, inert: false },
    });
    const used = after(state, { type: "rules-used", key: KEY });
    expect(body(used)).toMatchObject({ category: "Travel", tags: ["Events"] });
    expect([form(used).focus, press(used)]).toEqual([{ n: 1, at: "save" }, null]);
    expect(form(state, KEY, "A run is going.").rules!.press!.inert).toBe(true);
    // Once something else is picked, Save alone saves.
    expect(press(after(state, pick("Meals")))).toMatchObject({ label: "Use Travel, Events", saves: false });
  });

  it("is taken into the form, and not saved, when the line has another", () => {
    const state = ruled(BOOKS, "Travel");
    expect(press(state, BOOKS.key!)).toMatchObject({ label: "Use Travel", saves: false });
    const used = after(state, { type: "rules-used", key: BOOKS.key! });
    expect(form(used, BOOKS.key!).category).toMatchObject({ text: "Travel", now: "It is Books until you save." });
    // It can be taken while a run is going, though not saved.
    expect(form(state, BOOKS.key!, "A run is going.").rules!.press!.inert).toBe(false);
  });

  it("is told of tags alone", () => {
    const state = ruled(BOOKS, "Books", ["Events", "Term 1"]);
    expect(form(state, BOOKS.key!).rules).toMatchObject({
      says: "The vendor rules give this bank line the tags Events and Term 1.",
      press: { label: "Use Events, Term 1", saves: false },
    });
  });

  it("isn't said when the line has it, when there is none, and when it can't be picked", () => {
    expect(form(ruled(BOOKS, "books", ["Events"], ["Events"]), BOOKS.key!).rules).toBeNull();
    expect(form(ruled(EMPTY, "")).rules).toBeNull();
    expect(form(ruled(EMPTY, "Turned Off", ["Old"])).rules).toBeNull();
  });
});

describe("a save", () => {
  const going = save(TRAVEL);

  it("goes once: its line changes nothing meanwhile, and another can be filled in but not saved", () => {
    expect(form(going)).toMatchObject({ progress: "Saving...", locked: true, save: { inert: true, why: null } });
    expect(linesStatus(going)).toBe("Saving...");
    expect(lineSends(going, KEY, at(KEY))).toBeNull();
    expect(after(going, type("Meals"), tag("Events"))).toEqual(going);

    const key = BOOKS.key!;
    const two = after(opened(lineDetail(BOOKS), going, 11), pick("Meals", key));
    expect(form(two, key)).toMatchObject({
      category: { text: "Meals" },
      save: { inert: true, why: `Save is unavailable. ${sendingReason(two)}` },
    });
    expect(lineSends(two, key, at(key))).toBeNull();
    expect(form(two).category!.text).toBe("Travel");
    // Its answer frees the other, which still has what was picked.
    expect(body(says(200, { saved: true })(two), key)).toMatchObject({ category: "Meals" });
  });

  it("says what the line has now, and is over once something else is picked", () => {
    const saved = says(200, { saved: true })(going);
    const result = "Saved. Its Category is Travel now.";
    expect(form(saved)).toMatchObject({ result, alert: null, progress: null, save: { inert: true } });
    expect(linesStatus(saved)).toBe(`${WHAT}: ${result}`);
    const read = opened(lineDetail({ ...EMPTY, category: "Travel" }), saved, 11);
    expect(form(read)).toMatchObject({ result, cancels: false, save: { why: "Nothing left to save." } });
    expect(form(after(read, pick("Meals"))).result).toBeNull();
    expect(form(after(read, { type: "field", key: KEY, act: { do: "leave" } })).result).toBe(result);
  });

  it.each<[LinesAction[], string]>([
    [[pick("")], "Saved. It has no Category now."],
    [[tag("Events")], "Saved. It has no tags now."],
    [[tag("Term 1")], "Saved. Its tags are Events and Term 1 now."],
    [[pick("Meals"), tag("Events"), tag("Term 1")], "Saved. Its Category is Meals now. Its tag is Term 1 now."],
  ])("says it for %o", (picked, result) => {
    const key = BOOKS.key!;
    const actions = picked.map((a) => ({ ...a, key }) as LinesAction);
    expect(form(says(200, { saved: true })(save(after(HELD, ...actions), key)), key).result).toBe(result);
  });

  it("whose line somebody changed again since shows theirs, not what was saved", () => {
    const saved = says(200, { saved: true })(going);
    const read = opened(lineDetail({ ...EMPTY, category: "Travel" }), saved, 11);
    for (const from of [saved, read]) {
      const theirs = opened(lineDetail({ ...EMPTY, category: "Meals" }), from, 12);
      expect(form(theirs)).toMatchObject({ category: { text: "Meals" }, cancels: false, result: null });
      expect(linesStatus(theirs)).toBeNull();
    }
    // The same for its tags, and while the line is closed, by what the months have.
    const key = BOOKS.key!;
    const tagged = says(200, { saved: true })(save(after(HELD, tag("Term 1", key)), key));
    expect(form(opened(lineDetail(BOOKS, { tags: ["Events"] }), tagged, 11), key).result).toBeNull();
    expect(form(opened(lineDetail(BOOKS, { tags: ["Term 1", "Events"] }), tagged, 11), key).result).not.toBeNull();
    const october = { month: "2026-10", opened: [] };
    expect(linesApart(after(read, { type: "months-read", free: true, view: VIEW }), october)).toEqual([]);
    expect(linesApart(after(read, { type: "months-read", free: true, view: null }), october)).toHaveLength(1);
  });

  it("half done says so in the server's words, and the same values can be sent again, once the line is read too", () => {
    const message = "The Category is saved, but the tab couldn't be updated.";
    const missed = says(200, { saved: true, missed: message })(going);
    expect(form(missed).save!.inert).toBe(true);
    const read = opened(lineDetail({ ...EMPTY, category: "Travel" }), missed, 11);
    expect(form(read)).toMatchObject({ alert: message, save: { label: "Save Again", inert: false, why: null } });
    expect(body(read)).toEqual({ category: "Travel", seen: "seen-Travel-" });
    // Another Category is another save.
    const other = after(read, pick("Meals"));
    expect(form(other).save!.label).toBe("Save");
    expect(body(other)).toMatchObject({ category: "Meals" });
    expect(form(says(200, { saved: true })(save(read))).alert).toBeNull();
  });

  it("half done, then changed in one of its two values, sends both", () => {
    const key = BOOKS.key!;
    const both = save(after(HELD, pick("Meals", key), tag("Term 1", key)), key);
    const missed = says(200, { saved: true, missed: "Half." })(both);
    const now = lineDetail({ ...BOOKS, category: "Meals" }, { tags: ["Events", "Term 1"] });
    const other = after(opened(now, missed, 11), pick("Travel", key));
    expect(form(other, key).save!.label).toBe("Save");
    expect(body(other, key)).toMatchObject({ category: "Travel", tags: ["Events", "Term 1"] });
  });

  it("that is refused says so in the server's words, and keeps what was picked", () => {
    const refused = says(422, { error: '"Travel" is turned off. Choose another Category.' })(going);
    expect(form(refused)).toMatchObject({
      alert: '"Travel" is turned off. Choose another Category.',
      category: { text: "Travel" },
      save: { label: "Save", inert: false },
    });
    // It is over with the next pick, and not when the field is only left.
    expect(form(after(refused, { type: "field", key: KEY, act: { do: "leave" } })).alert).not.toBeNull();
    expect(form(after(refused, pick("Meals"))).alert).toBeNull();
  });

  it("that a run was in the way of says so until the next pick, though the run is over by the time the months are read", () => {
    const error = "A run is going on another Mac.";
    const refused = says(409, { error, runGoing: true })(going);
    const read = after(opened(lineDetail(EMPTY), refused, 11), { type: "months-read", free: true, view: VIEW });
    expect(form(read)).toMatchObject({ alert: error, category: { text: "Travel" }, save: { inert: false } });
    expect(form(after(read, pick("Meals"))).alert).toBeNull();
    // With nothing picked any more there is nothing it would explain.
    const taken = opened(lineDetail({ ...EMPTY, category: "Travel" }), refused, 11);
    expect(form(after(taken, { type: "months-read", free: false, view: VIEW })).alert).toBe(error);
    expect(form(after(taken, { type: "months-read", free: true, view: VIEW })).alert).toBeNull();
  });

  it("that finishes another keeps offering that when a run is in its way", () => {
    const missed = says(200, { saved: true, missed: "Half." })(going);
    const again = save(opened(lineDetail({ ...EMPTY, category: "Travel" }), missed, 11));
    const refused = says(409, { error: "A run is going.", runGoing: true })(again);
    const read = after(refused, { type: "months-read", free: true, view: VIEW });
    expect(form(read)).toMatchObject({ alert: "A run is going.", save: { label: "Save Again", inert: false } });
  });

  it("can be sent while the line is only read again, but not until what was saved is", () => {
    const asking = after(TRAVEL, { type: "asked", key: KEY, n: 5, beside: "" });
    expect(form(asking).save).toMatchObject({ inert: false });
    const saved = after(says(200, { saved: true })(going), { type: "asked", key: KEY, n: 11, beside: "" });
    expect([form(saved).save!.inert, body(saved)]).toEqual([true, undefined]);
  });

  it("with no answer doesn't say whether it was saved, and can be sent again whatever the line holds then", () => {
    const lost = answer(going, saveUnanswered);
    expect(form(lost).alert).toMatch(/^The app didn't answer, so it isn't known whether this was saved\./);
    for (const holds of ["", "Travel"]) {
      const read = opened(lineDetail({ ...EMPTY, category: holds }), lost, 11);
      expect(form(read)).toMatchObject({ category: { text: "Travel" }, save: { label: "Save Again", inert: false } });
    }
    // Put back, there is nothing on screen to send again.
    const unsaved = opened(lineDetail(EMPTY), lost, 11);
    expect(body(after(unsaved, { type: "cancelled", key: KEY }))).toBeUndefined();
  });
});

describe("a line that isn't as the screen showed it", () => {
  const now = (category: string, over = {}) => lineDetail({ ...EMPTY, category }, over);

  it("is shown as it is now, with what was picked still there, and sends the new `seen`", () => {
    const changed = says(409, { error: "Read it again.", line: now("Meals", { tags: ["Term 1"] }) })(
      save(after(TRAVEL, tag("Events"))),
    );
    expect(form(changed)).toMatchObject({
      alert: CHANGED,
      category: { text: "Travel", now: "It is Meals until you save." },
      tags: { now: "Its tag is Term 1 until you save." },
      save: { label: "Save", inert: false },
    });
    // A tag somebody else put on isn't taken off by the way.
    expect(body(changed)).toEqual({ category: "Travel", tags: ["Events", "Term 1"], seen: "seen-Meals-Term 1" });
  });

  it.each([
    ["before the save", 9],
    ["while the save was on its way", 11],
  ])("stays as that answer has it when an answer to a question from %s comes after it", (_when, n) => {
    // It was asked for beside the months, and the save was refused with the line as it is now.
    const asked = { type: "asked", key: KEY, n, beside: "" } as const;
    const saving = n < 10 ? save(after(TRAVEL, asked)) : after(save(TRAVEL), asked);
    const old = { type: "read-shown", key: KEY, n, detail: lineDetail(EMPTY) } as const;
    const failed = { type: "read-failed", key: KEY, n, message: "No." } as const;
    const changed = says(409, { error: "Read it again.", line: now("Meals") })(saving);
    const gone = says(409, { error: "Read it again.", line: null })(saving);
    for (const late of [old, failed]) {
      expect(form(after(changed, late))).toMatchObject({
        problem: null,
        alert: CHANGED,
        category: { text: "Travel", now: "It is Meals until you save." },
      });
      expect(form(after(gone, late))).toMatchObject({ problem: "Read it again.", category: null });
    }
    // A question from after it counts.
    expect(form(opened(now("Books"), changed, 12)).category!.now).toBe("It is Books until you save.");
  });

  it("lets go of what can't be set any more", () => {
    const line = now("Meals");
    const { category } = line.choices!;
    const without = {
      ...line,
      choices: { category: { ...category, choices: ["Books", "Meals"] }, tag: null },
    };
    const changed = says(409, { error: "Read it again.", line: without })(save(after(TRAVEL, tag("Events"))));
    expect(form(changed)).toMatchObject({ category: { text: "Meals", now: null }, tags: null, cancels: false });
  });

  it("says the server's sentence once when it is gone, with Try Again", () => {
    const gone = says(409, { error: "Read it again.", line: null })(save(TRAVEL));
    expect(form(gone)).toMatchObject({ problem: "Read it again.", alert: null, category: null, save: null });
    expect(linesApart(gone, { month: "2026-10", opened: [] })).toMatchObject([{ what: WHAT, alert: "Read it again." }]);
  });

  it("that couldn't be read again in that answer is said to have changed once it is", () => {
    const refused = says(409, { error: "Read it again." })(save(TRAVEL));
    expect(form(refused).alert).toBe("Read it again.");
    // It is no run that was in the way, so nothing makes it go but the line's own answer.
    expect(form(after(refused, { type: "months-read", free: true, view: VIEW })).alert).toBe("Read it again.");
    expect(form(opened(now("Meals"), refused, 11)).alert).toBe(CHANGED);
  });
});

describe("what is read again after an answer", () => {
  const read = (answer: SaveAnswer) =>
    Object.entries(readsAfterSave(answer)).flatMap(([what, is]) => (is ? [what] : []));
  it.each<[string, SaveAnswer, string[]]>([
    ["saved", savedAs(200, { saved: true }), ["line", "months"]],
    ["half saved", savedAs(200, { saved: true, missed: "Half." }), ["line", "months"]],
    ["changed", savedAs(409, { error: "", line: lineDetail(EMPTY) }), ["months"]],
    ["gone", savedAs(409, { error: "", line: null }), ["months"]],
    ["a run in the way", savedAs(409, { error: "", runGoing: true }), ["line", "months", "lock"]],
    ["changed, and not read again", savedAs(409, { error: "" }), ["line", "months", "lock"]],
    ["Settings, or a value that can't be set", savedAs(422, { error: "" }), ["lock"]],
    ["part of it may be saved", savedAs(502, { error: "" }), ["line", "months", "lock"]],
    ["no answer", saveUnanswered, ["line", "months", "lock"]],
  ])("%s", (_what, answered, again) => expect(read(answered)).toEqual(again));
});

describe("the page and the line's own answer", () => {
  const travel = { ...EMPTY, category: "Travel" };

  it("show the newer Category on the line, and no gap where one was filled", () => {
    const read = linesAsRead(VIEW, opened(lineDetail(travel)));
    expect(read.months[0]!.lines[0]!.category).toBe("Travel");
    expect(read.items.open[0]!.line).toMatchObject({ category: "Travel", noCategory: false });
    // The months were read again since, and have it another way.
    const older = after(
      noLines,
      { type: "asked", key: KEY, n: 1, beside: "Meals" },
      { type: "read-shown", key: KEY, n: 1, detail: lineDetail(travel) },
    );
    expect(linesAsRead(VIEW, older)).toBe(VIEW);
    expect(linesAsRead(VIEW, LINE)).toBe(VIEW);
  });

  it("show the page's own once it is read again, also when it is back to what it was before the save", () => {
    const saved = opened(lineDetail(travel));
    expect(linesAsRead(VIEW, saved)).not.toBe(VIEW);
    // Somebody cleared the cell since, so the months are as they were when the line was asked for.
    expect(linesAsRead(VIEW, after(saved, { type: "months-read", free: true, view: VIEW }))).toBe(VIEW);
  });

  it("keep what is picked when the line is read again", () => {
    const again = opened(lineDetail({ ...EMPTY, category: "Meals" }), TRAVEL, 2);
    expect(form(again).category).toMatchObject({ text: "Travel", now: "It is Meals until you save." });
  });
});

describe("a save whose line isn't open", () => {
  const october = { month: "2026-10", opened: [] };
  const failed = says(502, { error: "Google can't be reached." })(save(TRAVEL));

  it("stands apart on its month's page alone, until it is put away", () => {
    expect(linesApart(save(TRAVEL), october)).toMatchObject([{ id: KEY, what: WHAT, progress: "Saving..." }]);
    expect(linesApart(failed, october)).toMatchObject([{ alert: "Google can't be reached.", progress: null }]);
    expect(linesApart(failed, { month: "2026-10", opened: [KEY] })).toEqual([]);
    expect(linesApart(failed, { month: "2026-09", opened: [] })).toEqual([]);
    expect(linesApart(after(failed, { type: "put-away", key: KEY }), october)).toEqual([]);
    expect(after(save(TRAVEL), { type: "put-away", key: KEY })).toEqual(save(TRAVEL));
  });

  it("that went wrong stays when another line is saved, and one that went well doesn't", () => {
    const key = BOOKS.key!;
    const next = (state: LinesState) => save(after(opened(lineDetail(BOOKS), state, 11), pick("Meals", key)), key);
    expect(linesApart(next(failed), october).map((s) => s.id)).toEqual([key, KEY]);
    expect(linesApart(next(says(200, { saved: true })(save(TRAVEL))), october).map((s) => s.id)).toEqual([key]);
  });

  it("is said for a screen reader on every page but its own, where its alert says it", () => {
    const on = (month: string | null) => {
      const shown = after(save(TRAVEL), { type: "page-shown", page: { month } });
      return linesStatus(says(502, { error: "Google can't be reached." })(shown));
    };
    expect([on("2026-10"), on("2026-09")]).toEqual([null, `${WHAT}: Google can't be reached.`]);
  });

  it("is kept when the line is closed if part of it may be missing, and can be sent again once it is opened", () => {
    const close: LinesAction = { type: "line-closed", key: KEY };
    const going = save(TRAVEL);
    const missed = says(200, { saved: true, missed: "Half." })(going);
    for (const state of [missed, answer(going, saveUnanswered)]) {
      const closed = after(state, close);
      expect(linesApart(closed, october)).toHaveLength(1);
      const again = opened(lineDetail({ ...EMPTY, category: "Travel" }), closed, 11);
      expect(form(again).save).toMatchObject({ label: "Save Again", inert: false });
      expect(linesApart(after(closed, { type: "put-away", key: KEY }), october)).toEqual([]);
    }
    const over = [says(200, { saved: true })(going), says(422, { error: "It can't be set." })(going)];
    for (const state of over) expect(linesApart(after(state, close), october)).toEqual([]);
  });
});

describe("the undo of a save", () => {
  const PREVIEW: UndoPreview = {
    entry: null,
    undo: [{ what: "Set the Category of Example Kiosk", effect: "Clears Category" }],
    kept: [],
    confirm: "Undo Change",
    nothing: null,
    digest: "digest-1",
  };
  const DONE: UndoDone = { summary: "Undid 1 change", undone: ["Set the Category"], kept: [], missed: [] };
  const TAKEN = lineDetail({ ...EMPTY, category: "Travel" });
  const FREE = { held: null };
  const saved = opened(TAKEN, says(200, { saved: true, change: "c1" })(save(TRAVEL)), 11);
  /** The state once Undo..., or the open undo's button, was pressed, as click 20. */
  const press = (state: LinesState): LinesState => {
    const { confirms } = lineUndoes(state, KEY, FREE)!;
    return after(state, { type: "undo-sent", key: KEY, n: 20, confirms });
  };
  const told = (state: LinesState, status: number, said: Parameters<typeof undoneAs>[1]) =>
    after(state, { type: "undo-answered", n: 20, answer: undoneAs(status, said) });
  const asks = told(press(saved), 200, PREVIEW);
  const cancel: LinesAction = { type: "undo-cancelled", key: KEY };

  it("is offered for a save that names its change, half done too, once the line is read again", () => {
    expect([form(saved).undo, form(says(200, { saved: true, change: "c1" })(save(TRAVEL))).undo]).toEqual([
      { inert: false },
      { inert: true },
    ]);
    const half = says(200, { saved: true, missed: "Half.", change: "c1" })(save(TRAVEL));
    expect(form(opened(TAKEN, half, 11)).undo).toEqual({ inert: false });
    expect(form(opened(TAKEN, says(200, { saved: true })(save(TRAVEL)), 11)).undo).toBeNull();
    expect(form(saved, KEY, "A run is going.")).toMatchObject({
      undo: { inert: true },
      save: { why: "Save and Undo are unavailable. A run is going." },
    });
    expect(lineUndoes(saved, KEY, { held: "A run is going." })).toBeNull();
  });

  it("looks first, which writes nothing, and holds back every other click meanwhile", () => {
    expect(lineUndoes(saved, KEY, FREE)).toEqual({
      send: { path: "/api/undo/changes/c1", body: null },
      confirms: false,
    });
    const looking = press(saved);
    expect(form(looking)).toMatchObject({
      step: { title: "Undo This Change", progress: expect.stringMatching(/^Looking/), confirm: null, sending: true },
      ...{ save: null, undo: null, locked: true, focus: { at: "step" } },
    });
    expect([sendingReason(looking), lineUndoes(looking, KEY, FREE)]).toEqual([expect.any(String), null]);
    expect(linesStatus(looking)).toMatch(/^Looking/);
  });

  it("shows what goes back, changes nothing in the form, and sends the digest on screen", () => {
    expect(form(asks)).toMatchObject({
      step: { lists: [{ lines: [{ note: "Clears Category" }] }], confirm: "Undo Change", inert: false },
      alert: null,
      ended: null,
    });
    expect(linesStatus(asks)).toBe("The preview is ready.");
    expect(after(asks, pick("Meals"))).toEqual(asks);
    expect(lineSends(asks, KEY, at(KEY))).toBeNull();
    expect(lineUndoes(asks, KEY, FREE)!.send.body).toEqual({ digest: "digest-1" });
    expect(form(asks, KEY, "A run is going.").step).toMatchObject({
      inert: true,
      why: "Undo is unavailable. A run is going.",
    });
    // Closed with its line, it has nothing to tell.
    expect(linesApart(asks, { month: "2026-10", opened: [] })).toEqual([]);
  });

  it("goes back to what the save said when it is cancelled, unless the line has something else by now", () => {
    const back = after(asks, cancel);
    expect(form(back)).toMatchObject({
      result: "Saved. Its Category is Travel now.",
      ...{ undo: { inert: false }, step: null, focus: { at: "undo" } },
    });
    expect(form(after(opened(lineDetail(EMPTY), asks, 21), cancel))).toMatchObject({ result: null, undo: null });
    expect(after(press(saved), cancel)).toEqual(press(saved));
  });

  it("once done says so, and the line can be set again when it is read", () => {
    const going = press(asks);
    expect(form(going).step).toMatchObject({
      progress: "Undoing the change... This can take a minute.",
      sending: true,
    });
    const done = told(going, 200, DONE);
    expect(form(done)).toMatchObject({ result: "Undid 1 change.", step: null, undo: null, locked: true, ended: 20 });
    expect(linesStatus(done)).toBe(`${WHAT}: Undid 1 change.`);
    const read = opened(lineDetail(EMPTY), done, 21);
    expect(form(read)).toMatchObject({ category: { text: "" }, locked: false, result: "Undid 1 change." });
    expect(form(after(read, pick("Meals"))).result).toBeNull();
    // What it kept or missed is said, and stays when another line is saved.
    const missed = told(going, 200, { ...DONE, missed: ["Category isn't as it was"] });
    expect(form(missed).lists).toEqual([
      { heading: "Not put back", lines: [{ what: "Category isn't as it was", note: null }] },
    ]);
  });

  it("shows the undo as it is now when something changed, says so, and sends the new digest", () => {
    const error = "Something changed since you looked.";
    const now = told(press(asks), 409, { error, preview: { ...PREVIEW, digest: "digest-2" } });
    expect(form(now)).toMatchObject({ alert: error, step: { confirm: "Undo Change" } });
    expect(lineUndoes(now, KEY, FREE)!.send.body).toEqual({ digest: "digest-2" });
    const nothing = "There's nothing to undo.";
    const none = told(press(asks), 422, { error: nothing, preview: { ...PREVIEW, confirm: null, nothing } });
    expect(form(none)).toMatchObject({ alert: null, step: { nothing, confirm: null } });
    expect(lineUndoes(none, KEY, FREE)).toBeNull();
  });

  it("that failed says why, and can be tried again: a look looks, and a confirm confirms", () => {
    const look = told(press(saved), 502, { error: "Couldn't read the log." });
    expect(form(look)).toMatchObject({ alert: "Couldn't read the log.", step: { confirm: "Try Again" } });
    expect(lineUndoes(look, KEY, FREE)).toMatchObject({ confirms: false });
    const confirm = told(press(asks), 502, { error: "Google can't be reached." });
    expect(form(confirm)).toMatchObject({ alert: "Google can't be reached.", step: { confirm: "Undo Change" } });
    expect(lineUndoes(confirm, KEY, FREE)).toMatchObject({ confirms: true });
    // Part of it may be undone, so its words stay when the line is closed.
    const closed = after(confirm, { type: "line-closed", key: KEY });
    expect(linesApart(closed, { month: "2026-10", opened: [] })).toHaveLength(1);
  });

  it("with no answer doesn't say whether it was undone, and a look has nothing to say of it", () => {
    const words = (digest: string | null) => {
      const { end } = undoUnanswered(undoSend("c1", digest), "line");
      return end.is === "failed" ? end.message : "";
    };
    expect(words("digest-1")).toMatch(/it isn't known whether this was undone/);
    expect(words(null)).toMatch(/isn't running/);
  });

  it.each<[string, number, Parameters<typeof undoneAs>[1], string[]]>([
    ["undone", 200, DONE, ["line", "months"]],
    ["changed", 409, { error: "", preview: PREVIEW }, ["line", "months"]],
    ["a run in the way", 409, { error: "" }, ["lock"]],
    ["part of it may be undone", 502, { error: "" }, ["line", "months", "lock"]],
  ])("has read again after its confirm what may have changed: %s", (_what, status, said, again) => {
    const reads = Object.entries(readsAfterUndo(undoneAs(status, said)));
    expect(reads.flatMap(([what, is]) => (is ? [what] : []))).toEqual(again);
  });
});
