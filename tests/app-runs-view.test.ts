// The Runs screen's view model: what it says and shows for each answer of the server, and which reads it asks for.
// Pure, on Node, as the run panel's is. Synthetic data.

import { describe, expect, it } from "vitest";
import type { LogChangeView, LogEntryView, LogLastRunView, LogLineView, LogView } from "../src/app/api";
import {
  initialRuns,
  type RunsAction,
  runsReducer,
  type RunsState,
  runsView,
  type RunsView,
} from "../src/app/web/runs-view";

type Ready = Extract<LogView, { state: "ready" }>;

const READING = "Reading the log...";
const REFUSED = "Couldn't read the log. Try again, and call support if it keeps happening.";

const entry = (id: string, over: Partial<LogEntryView> = {}): LogEntryView => ({
  id,
  kind: "run",
  what: `Run ${id}`,
  when: "15.12.2026, 18:01 to 18:03",
  who: "The admin (admin@example.org), in the app",
  ended: "Marked 14 rows",
  tags: [],
  ...over,
});
const change = (n: number, over: Partial<LogChangeView> = {}): LogChangeView => ({
  id: `change-${n}`,
  time: "18:01",
  what: `Marked Shop ${n}, 02.12.2026, €18.40, December as needing no receipt`,
  why: "Its Category needs no receipt",
  undone: null,
  noUndo: null,
  ...over,
});
const single = (n: number, over: Partial<LogChangeView> = {}): LogLineView => ({ kind: "change", ...change(n, over) });
/** Fourteen marked rows, as the server groups them. */
const FOURTEEN: LogLineView[] = [
  single(1),
  single(2),
  {
    kind: "more",
    words: "Marked 12 more rows as needing no receipt",
    changes: Array.from({ length: 12 }, (_, i) => change(i + 3)),
  },
];
const LAST: LogLastRunView = {
  entry: entry("b", { tags: ["Last Run"] }),
  lines: FOURTEEN,
  nothingAfter: 0,
  noUndo: null,
  undoStopped: null,
};
const ready = (over: Partial<Ready> = {}): Ready => ({
  state: "ready",
  entries: [entry("c", { ended: "Marked 0 rows", tags: ["Changed Nothing"] }), LAST.entry, entry("a")],
  more: false,
  last: LAST,
  logUrl: "https://docs.google.com/spreadsheets/d/demo-log",
  ...over,
});

const after = (...actions: RunsAction[]): RunsState => actions.reduce(runsReducer, initialRuns);
const sent = (read: number): RunsAction => ({ type: "read-sent", read });
const shown = (view: LogView, read = 1): RunsAction => ({ type: "read-shown", read, view });
const opened = (view: LogView = ready()): RunsAction[] => [sent(1), shown(view)];
const view = (...actions: RunsAction[]): RunsView => runsView(after(...actions));

describe("before there's a list", () => {
  it("says the log is being read, from the first moment", () => {
    for (const v of [view(), view(sent(1))])
      expect(v).toMatchObject({ loading: READING, problem: null, empty: null, last: null, history: [], earlier: null });
  });

  it("gives the server's sentence with Try Again when the log can't be read, and reads again on it", () => {
    const failed: RunsAction[] = [sent(1), { type: "read-failed", read: 1, message: REFUSED }];

    expect(view(...failed)).toMatchObject({ loading: null, problem: { message: REFUSED, tryAgain: "Try Again" } });
    expect(view(...failed, sent(2))).toMatchObject({ loading: READING, problem: null });
  });

  it("names the problem the server kept for it, for the stuck panel, and none when it kept none", () => {
    const failed = (problemId?: string) =>
      view(sent(1), { type: "read-failed", read: 1, message: REFUSED, problemId }).problem;
    // `retry`: the panel stands beside Try Again, so Report a Problem isn't the first thing to do.
    expect(failed("p1")).toEqual({ message: REFUSED, tryAgain: "Try Again", problemId: "p1", retry: true });
    // The app isn't running.
    expect(failed()).toEqual({ message: REFUSED, tryAgain: "Try Again", problemId: null, retry: true });
  });

  it("gives the server's sentence alone when no tool spreadsheet is set up: trying again can't help", () => {
    const message = "The log sits beside the tool spreadsheet, which isn't set up. Call support.";
    expect(view(...opened({ state: "unavailable", message }))).toMatchObject({
      loading: null,
      problem: { message, tryAgain: null, problemId: null, retry: false },
      empty: null,
      last: null,
    });
  });

  it("says no runs yet when neither log holds one", () => {
    expect(view(...opened(ready({ entries: [], last: null, logUrl: null })))).toMatchObject({
      loading: null,
      problem: null,
      empty: "No runs yet. Each run is listed here with what it changed, once it starts.",
      last: null,
      history: [],
      logUrl: null,
    });
  });
});

describe("Last Run", () => {
  it("says what it was, when, who and how it ended, with its changes open", () => {
    const { last } = view(...opened());

    expect(last).toMatchObject({
      what: "Run b",
      when: "15.12.2026, 18:01 to 18:03",
      who: "The admin (admin@example.org), in the app",
      result: { text: "Marked 14 rows", muted: false },
    });
    expect(last!.rows.map((r) => (r.kind === "change" ? [r.time, r.what, r.why] : [r.words, r.label]))).toEqual([
      ["18:01", "Marked Shop 1, 02.12.2026, €18.40, December as needing no receipt", "Its Category needs no receipt"],
      ["18:01", "Marked Shop 2, 02.12.2026, €18.40, December as needing no receipt", "Its Category needs no receipt"],
      ["Marked 12 more rows as needing no receipt", "Show 12"],
    ]);
  });

  it("isn't tagged Last Run under its own heading, and keeps its other tags", () => {
    const last = { ...LAST, entry: { ...LAST.entry, tags: ["Last Run" as const, "Stopped" as const] } };
    const v = view(...opened(ready({ last, entries: [last.entry] })));

    expect(v.last!.tags).toEqual(["Stopped"]);
    expect(v.history[0]!.tags).toEqual(["Last Run", "Stopped"]);
  });

  it.each([
    [0, null],
    [1, "1 later run changed nothing."],
    [2, "2 later runs changed nothing."],
    [1200, "1,200 later runs changed nothing."],
  ])("says how many later runs changed nothing: %i", (nothingAfter, words) => {
    expect(view(...opened(ready({ last: { ...LAST, nothingAfter } }))).last!.later).toBe(words);
  });

  it("is there when newer entries push it off the list's first page, and not when there's none", () => {
    expect(view(...opened(ready({ entries: [entry("z")] }))).last!.id).toBe("b");
    expect(view(...opened(ready({ last: null }))).last).toBeNull();
  });
});

describe("a group", () => {
  const rowsOf = (v: RunsView) => v.last!.rows;
  const more = (v: RunsView) => rowsOf(v).find((r) => r.kind === "more")!;

  it("opens in place on Show, which becomes Hide, and closes again", () => {
    const before = after(...opened());
    const { key } = more(runsView(before));
    const open = runsReducer(before, { type: "group-pressed", key, place: "last b" });

    expect(more(runsView(open))).toMatchObject({ label: "Hide", open: true });
    expect(rowsOf(runsView(open))).toHaveLength(2 + 1 + 12);
    expect(rowsOf(runsView(open))[3]).toMatchObject({ kind: "change", what: expect.stringMatching(/^Marked Shop 3,/) });
    const closed = runsView(runsReducer(open, { type: "group-pressed", key, place: "last b" }));
    expect(more(closed)).toMatchObject({ label: "Show 12", open: false });
    expect(rowsOf(closed)).toHaveLength(3);
  });

  it("opens where it was pressed only: the last run is in the list too", () => {
    const both = after(...opened(), { type: "entry-pressed", id: "b" });
    const v = runsView(runsReducer(both, { type: "group-pressed", key: more(runsView(both)).key, place: "last b" }));

    expect(more(v).open).toBe(true);
    expect(v.history[1]!.details!.rows.find((r) => r.kind === "more")).toMatchObject({ label: "Show 12", open: false });
  });

  it("parts thousands in its count", () => {
    const changes = Array.from({ length: 1200 }, (_, i) => change(i));
    const last = { ...LAST, lines: [{ kind: "more" as const, words: "Marked 1,200 more rows", changes }] };
    expect(more(view(...opened(ready({ last }))))).toMatchObject({ label: "Show 1,200" });
  });
});

describe("a change", () => {
  it("is tagged Undone, or Undo Unfinished when that undo broke off, with when", () => {
    const inPart = { undone: "Its undo on 16.12.2026 at 09:13 didn't finish", undoUnfinished: true as const };
    const lines = [single(1, { undone: "Undone on 16.12.2026 at 09:12" }), single(2, inPart), single(3)];
    const v = view(...opened(ready({ last: { ...LAST, lines } })));

    expect(v.last!.rows.map((r) => r.kind === "change" && r.undone)).toEqual([
      { tag: "Undone", when: "Undone on 16.12.2026 at 09:12" },
      { tag: "Undo Unfinished", when: "Its undo on 16.12.2026 at 09:13 didn't finish" },
      null,
    ]);
  });
});

describe("Run History", () => {
  it("lists every entry in the server's order, the last run included, each closed", () => {
    const v = view(...opened());
    expect(v.history.map((h) => [h.id, h.tags, h.open, h.details])).toEqual([
      ["c", [], false, null],
      ["b", ["Last Run"], false, null],
      ["a", [], false, null],
    ]);
  });

  it("says Changed nothing, muted, in place of a count of 0 and of a tag", () => {
    expect(view(...opened()).history[0]).toMatchObject({ result: { text: "Changed nothing", muted: true }, tags: [] });
  });

  it("says it of a stopped run too, never that what it did is kept", () => {
    const stopped = entry("s", {
      ended: "Stopped before the end. What it did is kept.",
      tags: ["Stopped", "Changed Nothing"],
    });
    expect(view(...opened(ready({ entries: [stopped] }))).history[0]).toMatchObject({
      result: { text: "Changed nothing", muted: true },
      tags: ["Stopped"],
    });
  });

  it("keeps Going Now, Stopped and Undo as tags, with how the run ended", () => {
    const entries = [
      entry("g", { ended: "Still going. This list fills in when it ends.", tags: ["Going Now"] }),
      entry("s", { ended: "Stopped before the end. What it did is kept.", tags: ["Stopped"] }),
      entry("u", { ended: "Undid 1 change", tags: ["Undo"] }),
    ];
    expect(view(...opened(ready({ entries }))).history.map((h) => [h.tags, h.result!.text])).toEqual([
      [["Going Now"], "Still going. This list fills in when it ends."],
      [["Stopped"], "Stopped before the end. What it did is kept."],
      [["Undo"], "Undid 1 change"],
    ]);
  });

  it("gives a single change no ending", () => {
    const entries = [entry("x", { kind: "change", ended: null })];
    expect(view(...opened(ready({ entries }))).history[0]!.result).toBeNull();
  });
});

describe("opening an entry", () => {
  const pressed: RunsAction = { type: "entry-pressed", id: "a" };
  const answered: RunsAction = { type: "changes-shown", read: 1, run: { entry: entry("a"), lines: [single(9)] } };

  it("asks for its changes, once, and shows them with who made it", () => {
    const asked = after(...opened(), pressed);
    expect(runsView(asked).wanted).toEqual(["a"]);
    const waiting = runsReducer(asked, { type: "changes-sent", id: "a" });
    expect(runsView(waiting)).toMatchObject({ wanted: [], history: [{}, {}, { details: { loading: READING } }] });

    const v = runsView(runsReducer(waiting, answered));
    expect(v.wanted).toEqual([]);
    expect(v.history[2]).toMatchObject({
      open: true,
      details: {
        who: "The admin (admin@example.org), in the app",
        loading: null,
        problem: null,
        nothing: null,
        rows: [{ kind: "change", what: expect.stringMatching(/^Marked Shop 9,/) }],
      },
    });
  });

  it("closes it when clicked again, and opens it without a second read", () => {
    const shownOnce = after(...opened(), pressed, { type: "changes-sent", id: "a" }, answered);
    const closed = runsReducer(shownOnce, pressed);
    expect(runsView(closed).history[2]).toMatchObject({ open: false, details: null });
    const again = runsView(runsReducer(closed, pressed));
    expect([again.wanted, again.history[2]!.details!.rows.length]).toEqual([[], 1]);
  });

  it("needs no read for the last run, whose changes came with the list", () => {
    const v = view(...opened(), { type: "entry-pressed", id: "b" });
    expect([v.wanted, v.history[1]!.details!.rows.length]).toEqual([[], 3]);
  });

  it("gives the server's sentence with Try Again when they can't be read, and asks again on it", () => {
    const failed = after(
      ...opened(),
      pressed,
      { type: "changes-sent", id: "a" },
      { type: "changes-failed", read: 1, id: "a", message: REFUSED },
    );
    expect(runsView(failed).history[2]!.details).toMatchObject({
      loading: null,
      problem: { message: REFUSED, tryAgain: "Try Again" },
      rows: [],
    });
    expect(runsView(failed).wanted).toEqual([]);
    expect(runsView(runsReducer(failed, { type: "changes-again", id: "a" })).wanted).toEqual(["a"]);
  });

  it("says so when it changed nothing, and that a going run has no changes yet", () => {
    const nothing = (tags: LogEntryView["tags"], lines: LogLineView[] = []) => {
      const e = entry("n", { tags });
      return view(
        ...opened(ready({ entries: [e] })),
        { type: "entry-pressed", id: "n" },
        { type: "changes-shown", read: 1, run: { entry: e, lines } },
      ).history[0]!.details!.nothing;
    };
    expect([nothing(["Changed Nothing"]), nothing(["Going Now"]), nothing(["Going Now"], [single(1)])]).toEqual([
      "Nothing was changed.",
      "No changes yet.",
      null,
    ]);
  });
});

describe("Show Earlier Runs", () => {
  const first = opened(ready({ more: true }));
  const page = (ids: string[], more: boolean, read = 1): RunsAction => ({
    type: "earlier-shown",
    read,
    view: ready({ entries: ids.map((id) => entry(id)), more, last: null }),
  });

  it("is there only while there are more, and asks for those after the last entry shown", () => {
    expect(view(...opened()).earlier).toBeNull();
    expect(view(...first).earlier).toEqual({
      label: "Show Earlier Runs",
      disabled: false,
      problem: null,
      problemId: null,
      retry: false,
      beside: null,
      before: "a",
    });
  });

  it("adds them under the ones shown, and leaves the last run as it was", () => {
    const v = view(...first, { type: "earlier-sent" }, page(["9", "8"], true));
    expect(v.history.map((h) => h.id)).toEqual(["c", "b", "a", "9", "8"]);
    expect(v.last!.id).toBe("b");
    expect(v.earlier).toMatchObject({ label: "Show Earlier Runs", disabled: false, before: "8" });
    expect(view(...first, { type: "earlier-sent" }, page(["9"], false)).earlier).toBeNull();
  });

  it("waits while it loads, and while the list is read again", () => {
    expect(view(...first, { type: "earlier-sent" }).earlier).toMatchObject({ label: "Loading...", disabled: true });
    expect(view(...first, sent(2)).earlier).toMatchObject({ disabled: true });
  });

  it("keeps the list and gives the server's sentence with Try Again when they can't be read", () => {
    const failed: RunsAction = { type: "earlier-failed", read: 1, message: REFUSED, problemId: "p1" };
    const v = view(...first, { type: "earlier-sent" }, failed);
    expect(v.history).toHaveLength(3);
    expect(v.earlier).toEqual({
      label: "Try Again",
      disabled: false,
      problem: REFUSED,
      problemId: "p1",
      retry: true,
      beside: null,
      before: "a",
    });
  });
});

describe("one stuck panel for one failure, however many reads of the log fail", () => {
  const press = (id: string): RunsAction => ({ type: "entry-pressed", id });
  const lost = (id: string, problemId: string | undefined): RunsAction => ({
    type: "changes-failed",
    read: 1,
    id,
    message: REFUSED,
    problemId,
  });
  const noEarlier: RunsAction = { type: "earlier-failed", read: 1, message: REFUSED, problemId: "p-earlier" };
  /** Each failure on screen: its sentence, and the panel under it. For Show Earlier Runs also the panel it is beside. */
  const panels = (...actions: RunsAction[]) => {
    const { history, earlier } = view(...opened(ready({ more: true })), ...actions);
    const lines = history.map(({ id, details }) => [id, details?.problem?.message, details?.problem?.problemId]);
    return [
      ...lines.filter(([, message]) => message !== undefined),
      ["earlier", earlier!.problem, earlier!.problemId, earlier!.beside],
    ];
  };

  it("is under the first opened line that failed, and the other lines keep their sentence", () => {
    // Show Earlier Runs has its own beside that one, for another reason only: showsBeside goes by the server's words.
    const failed = [press("c"), press("a"), lost("a", "p-a"), lost("c", "p-c"), noEarlier];
    expect(panels(...failed)).toEqual([
      ["c", REFUSED, "p-c"],
      ["a", REFUSED, null],
      ["earlier", REFUSED, "p-earlier", "p-c"],
    ]);
  });

  it("goes to the next one when that line is closed or read again, and past one the server kept no problem for", () => {
    const both = [press("c"), press("a"), lost("c", "p-c"), lost("a", "p-a")];
    const underA = ["a", REFUSED, "p-a"];
    const none = ["earlier", null, null, "p-a"];
    expect(panels(...both, press("c"))).toEqual([underA, none]);
    expect(panels(...both, { type: "changes-again", id: "c" })).toEqual([underA, none]);
    expect(panels(...both, lost("c", undefined))).toEqual([["c", REFUSED, null], underA, none]);
    expect(panels(press("c"), lost("c", "p-c"), press("c"), noEarlier)).toEqual([
      ["earlier", REFUSED, "p-earlier", null],
    ]);
  });
});

describe("reading again, when a run ends", () => {
  it("keeps the list on screen until the new one comes, and says the log is being read", () => {
    const v = view(...opened(), sent(2));
    expect([v.loading, v.history.length, v.last!.id]).toEqual([READING, 3, "b"]);
    expect(view(...opened(), sent(2), shown(ready(), 2)).loading).toBeNull();
  });

  it("shows the new list, keeps an opened entry open and asks for its changes afresh", () => {
    const open = after(
      ...opened(),
      { type: "entry-pressed", id: "a" },
      { type: "changes-shown", read: 1, run: { entry: entry("a"), lines: [single(9)] } },
    );
    const again = [sent(2), shown(ready({ entries: [entry("d"), entry("a")] }), 2)].reduce(runsReducer, open);

    expect(runsView(again).history.map((h) => [h.id, h.open])).toEqual([
      ["d", false],
      ["a", true],
    ]);
    expect(runsView(again).wanted).toEqual(["a"]);
  });

  it("gives the failure in place of a list that may be out of date", () => {
    const v = view(...opened(), sent(2), { type: "read-failed", read: 2, message: REFUSED });
    expect([v.problem!.message, v.last, v.history]).toEqual([REFUSED, null, []]);
  });

  it("passes over every answer to an earlier read", () => {
    const state = after(...opened(ready({ more: true })), { type: "entry-pressed", id: "a" }, sent(2));
    const late: RunsAction[] = [
      shown(ready({ entries: [] }), 1),
      { type: "read-failed", read: 1, message: REFUSED },
      { type: "earlier-shown", read: 1, view: ready({ entries: [entry("9")] }) },
      { type: "earlier-failed", read: 1, message: REFUSED },
      { type: "changes-shown", read: 1, run: { entry: entry("a"), lines: [] } },
      { type: "changes-failed", read: 1, id: "a", message: REFUSED },
    ];
    for (const action of late) expect([action.type, runsReducer(state, action)]).toEqual([action.type, state]);
  });
});
