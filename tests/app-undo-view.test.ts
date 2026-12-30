// Undo on the Runs screen, through its pure view model: which run and which change offers an undo, when it is
// unavailable and why, what its preview, confirm and result show, what is asked for and sent, and where the focus goes.
// On Node, as the Runs screen's own (app-runs-view.test.ts). Synthetic data.

import { describe, expect, it } from "vitest";
import type {
  LogChangeView,
  LogEntryView,
  LogLastRunView,
  LogLineView,
  LogView,
  UndoDone,
  UndoPreview,
} from "../src/app/api";
import { initialPanel, type PanelAction, panelReducer, panelView, UNDO_RUN } from "../src/app/web/run-panel";
import {
  BANNER_ID,
  type ChangeRow,
  HOME_LAST,
  HOME_TITLE,
  initialRuns,
  NO_UNDO_ID,
  type RunsAction,
  runsReducer,
  type RunsState,
  runsView,
  type RunsView,
  UNDO_REASON_ID,
} from "../src/app/web/runs-view";
import { leftByUndo } from "../src/app/web/click-undo";
import { doneLists, previewLists, type UndoAction, type UndoOf, undoTakesLong } from "../src/app/web/undo-view";

const entry = (id: string, over: Partial<LogEntryView> = {}): LogEntryView => ({
  id,
  kind: "run",
  what: `Run ${id}`,
  when: "15.12.2026, 18:01",
  who: "The admin (admin@example.org), in the app",
  ended: "Marked 2 rows",
  tags: [],
  ...over,
});
const change = (id: string, over: Partial<LogChangeView> = {}): LogChangeView => ({
  id,
  time: "18:01",
  what: `Marked Shop ${id}`,
  why: "A reason",
  undone: null,
  noUndo: null,
  ...over,
});
const line = (id: string, over: Partial<LogChangeView> = {}): LogLineView => ({ kind: "change", ...change(id, over) });
const last = (over: Partial<LogLastRunView> = {}): LogLastRunView => ({
  entry: entry("b", { tags: ["Last Run"] }),
  lines: [line("b-1"), { kind: "more", words: "Marked 2 more rows", changes: [change("b-2"), change("b-3")] }],
  nothingAfter: 0,
  noUndo: null,
  undoStopped: null,
  ...over,
});
const log = (over: Partial<Extract<LogView, { state: "ready" }>> = {}): LogView => ({
  state: "ready",
  entries: [entry("b", { tags: ["Last Run"] }), entry("a")],
  more: false,
  last: last(),
  logUrl: null,
  ...over,
});

const PREVIEW: UndoPreview = {
  entry: entry("b"),
  undo: [{ what: "Marked Shop 1", effect: "Clears Receipt" }],
  kept: [{ what: "Marked Shop 2", because: "Changed by hand in the sheet since the run" }],
  confirm: "Undo 1 Change",
  nothing: null,
  digest: "digest-1",
};
const NOTHING: UndoPreview = { ...PREVIEW, undo: [], confirm: null, nothing: "Nothing here can be undone." };
const DONE: UndoDone = {
  summary: "Undid 1 change; kept 1",
  undone: ["Marked Shop 1"],
  kept: PREVIEW.kept,
  missed: ["Receipt isn't as it was"],
};

/** The shell's view of undo runs after these, with the lock free. */
const runs = (...actions: PanelAction[]) =>
  panelView(actions.reduce(panelReducer, panelReducer(initialPanel, { type: "lock", lock: { state: "free" } })), {
    of: "undo",
  });
const RUN_GOING = "A run is going: File receipts.";
const HELD = runs({ type: "lock", lock: { state: "held", ours: false, banner: RUN_GOING } });
const TO_FIX = runs({ type: "lock", lock: { state: "unavailable", message: "Signer: Fill in its Value." } });

const read = (view: LogView, n = 1): RunsAction[] => [
  { type: "read-sent", read: n },
  { type: "read-shown", read: n, view },
];
const after = (...actions: RunsAction[]): RunsState => actions.reduce(runsReducer, initialRuns);
const undo = (action: UndoAction): RunsAction => ({ type: "undo", action });
const LAST_RUN: UndoOf = { of: "last run" };
const CHANGE: UndoOf = { of: "change", id: "b-1", place: "last b", group: null };
const opened = (of: UndoOf): RunsAction[] => [...read(log()), undo({ type: "undo-opened", of, finish: false })];
const shown = (of: UndoOf, preview = PREVIEW): RunsAction[] => [
  ...opened(of),
  undo({ type: "preview-shown", n: 1, preview }),
];
const sent = undo({ type: "confirm-sent", n: 1, beside: null });

type Change = Extract<ChangeRow, { kind: "change" }>;
const changesOf = (rows: ChangeRow[]): Change[] => rows.filter((r): r is Change => r.kind === "change");
const firstChange = (view: RunsView): Change => changesOf(view.last!.rows)[0]!;
/** Every place an undo can stand. */
const panels = (view: RunsView) =>
  [
    view.last?.panel,
    view.undoRun?.panel,
    view.loosePanel,
    ...[...(view.last?.rows ?? []), ...view.history.flatMap((h) => h.details?.rows ?? [])].map((r) =>
      r.kind === "change" ? r.panel : null,
    ),
  ].filter((p) => p != null);

describe("what offers an undo", () => {
  it("is the last run, and each change that stands, named in full for a screen reader", () => {
    const view = runsView(after(...read(log())), runs());
    expect(view.last!.undo).toMatchObject({ label: "Undo Last Run...", disabled: false, describedBy: null });
    expect(firstChange(view).undo).toMatchObject({ label: "Undo", name: "Undo: Marked Shop b-1", of: CHANGE });
  });

  it("isn't a change undone whole, and is Finish the Undo for one undone in part", () => {
    const lines = [
      line("1", { undone: "Undone on 16.12.2026 at 09:12" }),
      line("2", { undone: "Its undo on 16.12.2026 at 09:13 didn't finish", undoUnfinished: true }),
    ];
    const rows = changesOf(runsView(after(...read(log({ last: last({ lines }) })))).last!.rows);
    expect(rows.map((r) => r.undo?.label ?? null)).toEqual([null, "Finish the Undo"]);
    expect(rows[1]!.undo!.finish).toBe(true);
  });

  it("isn't a change its log row says can't be undone: the reason stands on its line, or once for them all", () => {
    const why = "An undo can't be undone";
    const open = (lines: LogLineView[]) =>
      runsView(
        after(
          ...read(log()),
          { type: "entry-pressed", id: "a" },
          { type: "changes-shown", read: 1, run: { entry: entry("a"), lines } },
        ),
      ).history[1]!.details!;
    const all = open([line("1", { noUndo: why }), line("2", { noUndo: why })]);
    expect([all.noUndo, ...changesOf(all.rows).map((r) => [r.undo, r.noUndo])]).toEqual([
      why,
      [null, null],
      [null, null],
    ]);
    const one = open([line("1", { noUndo: why }), line("2")]);
    expect([one.noUndo, ...changesOf(one.rows).map((r) => [r.undo?.label ?? null, r.noUndo])]).toEqual([
      null,
      [null, why],
      ["Undo", null],
    ]);
  });

  it("is said to be nothing when no run has changed anything, and nothing is said of it before any run", () => {
    const entries = [entry("a", { tags: ["Changed Nothing"] })];
    expect(runsView(after(...read(log({ last: null, entries })))).nothingToUndo).toBe("There's nothing to undo.");
    expect(runsView(after(...read(log({ last: null, entries: [] })))).nothingToUndo).toBeNull();
  });

  it("is only said to be no run when a change below, or on an earlier page, may have its own undo", () => {
    const says = (entries: LogEntryView[], more = false) =>
      runsView(after(...read(log({ last: null, entries, more })))).nothingToUndo;
    const nothing = entry("n", { tags: ["Changed Nothing"] });
    const undone = entry("u", { kind: "change", ended: null, tags: ["Undo"] });
    const single = entry("s", { kind: "change", ended: null });
    expect(says([nothing, undone])).toBe("There's nothing to undo.");
    expect(says([nothing, single, undone])).toBe("There's no run to undo.");
    expect(says([nothing], true)).toBe("There's no run to undo.");
  });
});

describe("unavailable, with the reason", () => {
  it("while a run is going, which the shell's banner says", () => {
    const view = runsView(after(...read(log())), HELD);
    expect(view.undoReason).toBeNull();
    for (const button of [view.last!.undo!, firstChange(view).undo!])
      expect(button).toMatchObject({ disabled: true, describedBy: BANNER_ID });
  });

  it("while Settings need fixing, which the page says", () => {
    const view = runsView(after(...read(log())), TO_FIX);
    expect(view.undoReason).toBe("Undo is unavailable. Signer: Fill in its Value.");
    for (const button of [view.last!.undo!, firstChange(view).undo!])
      expect(button).toMatchObject({ disabled: true, describedBy: UNDO_REASON_ID });
  });

  it("until the lock has been read, without a word that would go at once", () => {
    const view = runsView(after(...read(log())), panelView(initialPanel, { of: "undo" }));
    expect([view.undoReason, view.last!.undo!.disabled]).toEqual([null, true]);
  });

  it("after a bank import: for the run, with its reason beside the button, and not for other changes", () => {
    const noUndo = "A bank import can't be undone yet. Call support.";
    const imported = last({ noUndo, lines: [line("1", { noUndo }), line("2")] });
    const { last: shownLast } = runsView(after(...read(log({ last: imported }))), runs());
    expect(shownLast).toMatchObject({ noUndo, undo: { disabled: true, describedBy: NO_UNDO_ID } });
    // The card has said it.
    expect(changesOf(shownLast!.rows).map((r) => [r.undo?.disabled, r.noUndo])).toEqual([
      [undefined, null],
      [false, null],
    ]);
  });

  it("also for a confirm on screen when a run starts meanwhile: it sends nothing", () => {
    const state = after(...shown(LAST_RUN));
    expect(runsView(state, runs()).sends).not.toBeNull();
    const view = runsView(state, HELD);
    expect([view.sends, view.last!.panel!.confirm!.disabled]).toEqual([null, true]);
  });
});

describe("the preview", () => {
  it("is asked for once it is opened, says so once, and stands in place of its button", () => {
    const view = runsView(after(...opened(LAST_RUN)));
    expect(view.asks).toEqual({ n: 1, path: "/api/undo/last-run" });
    expect(view.undoStatus).toBe("Looking at what the undo would put back...");
    expect(view.last).toMatchObject({ undo: null, panel: { title: "Undo Last Run", progress: view.undoStatus } });
    expect(view.last!.panel).toMatchObject({ confirm: null, cancel: { label: "Cancel" } });
    expect([view.focus!.at, view.sends]).toEqual(["panel", null]);
    // The rest of the page can still be used.
    expect(firstChange(view).undo!.disabled).toBe(false);
  });

  it("names the run, lists what goes back and what is kept in the server's words, and offers its confirm", () => {
    const view = runsView(after(...shown(LAST_RUN)));
    expect(view.asks).toBeNull();
    expect(view.last!.panel).toMatchObject({
      run: "Run b, 15.12.2026, 18:01",
      progress: null,
      lists: [
        { heading: "What the undo puts back", lines: [{ what: "Marked Shop 1", note: "Clears Receipt" }] },
        {
          heading: "Kept",
          lines: [{ what: "Marked Shop 2", note: "Changed by hand in the sheet since the run" }],
        },
      ],
      confirm: { label: "Undo 1 Change", disabled: false },
      cancel: { label: "Cancel" },
    });
  });

  it("has only the sentence, what is kept and Close when there is nothing to undo", () => {
    const view = runsView(after(...shown(LAST_RUN, NOTHING)));
    expect(view.last!.panel).toMatchObject({ nothing: NOTHING.nothing, confirm: null, cancel: { label: "Close" } });
    expect(view.last!.panel!.lists.map((l) => l.heading)).toEqual(["Kept"]);
    expect([view.sends, view.undoStatus]).toEqual([null, NOTHING.nothing]);
  });

  it("says whose run it is and that an undo is final, and to ask support first when the run was support's", () => {
    const notes = (of: UndoOf, preview: UndoPreview) => {
      const view = runsView(after(...shown(of, preview)));
      return (of.of === "last run" ? view.last!.panel : firstChange(view).panel)!.notes;
    };
    const FINAL =
      "An undo can't be undone. To take back one thing you changed, find it in Run History and click Undo there.";
    expect(notes(LAST_RUN, PREVIEW)).toEqual(["Started by The admin (admin@example.org), in the app.", FINAL]);

    const who = "Support (support@example.org), from the command line";
    const supports = { entry: entry("b", { who, fromCommandLine: true }) };
    expect(notes(LAST_RUN, { ...PREVIEW, ...supports })).toEqual([
      `Started by ${who}.`,
      "Support started this run, not you. Ask support before you undo it.",
      FINAL,
    ]);
    // With no button there is nothing to be careful of.
    expect(notes(LAST_RUN, { ...NOTHING, ...supports })).toEqual([`Started by ${who}.`]);
    expect(notes(LAST_RUN, { ...NOTHING, entry: null })).toEqual([]);
    expect(notes(CHANGE, PREVIEW)).toEqual(["An undo can't be undone."]);
  });

  it("that fails says so, with its problem, and is asked for again on Try Again", () => {
    const failed = after(
      ...opened(LAST_RUN),
      undo({ type: "preview-failed", n: 1, message: "Couldn't read the log.", problemId: "p1" }),
    );
    expect(runsView(failed).last!.panel!.problem).toMatchObject({
      message: "Couldn't read the log.",
      tryAgain: "Try Again",
      problemId: "p1",
    });
    const again = runsView(runsReducer(failed, undo({ type: "undo-again", finish: false })));
    expect([again.asks, again.last!.panel!.problem]).toEqual([{ n: 2, path: "/api/undo/last-run" }, null]);
  });

  it("of one change stands under that change only, where it was clicked, and asks for it by its ID", () => {
    const state = after(...opened(CHANGE), { type: "entry-pressed", id: "b" });
    const view = runsView(state);
    expect(view.asks!.path).toBe("/api/undo/changes/b-1");
    expect(firstChange(view)).toMatchObject({ undo: null, panel: { title: "Undo This Change", run: null } });
    expect(panels(view)).toHaveLength(1);
    // The same change in Run History keeps its button.
    expect(changesOf(view.history[0]!.details!.rows)[0]).toMatchObject({ undo: { label: "Undo" }, panel: null });
  });

  it("passes over an answer that comes after Cancel, or after another undo was opened", () => {
    const late = undo({ type: "preview-shown", n: 1, preview: PREVIEW });
    const cancelled = after(...opened(LAST_RUN), undo({ type: "undo-cancelled" }));
    expect(runsReducer(cancelled, late)).toEqual(cancelled);
    const other = after(...opened(LAST_RUN), undo({ type: "undo-opened", of: CHANGE, finish: false }));
    expect(runsReducer(other, late)).toEqual(other);
    // A page opened again asks twice. The second answer mustn't take back a confirm that was sent by then.
    const confirmed = after(...shown(LAST_RUN), sent);
    expect(runsReducer(confirmed, late)).toEqual(confirmed);
  });

  it("goes when the group or the line it stands in is closed", () => {
    const key = "last b 1";
    const inGroup: UndoOf = { of: "change", id: "b-2", place: "last b", group: key };
    const press: RunsAction = { type: "group-pressed", key, place: "last b" };
    const open = after(...read(log()), press, undo({ type: "undo-opened", of: inGroup, finish: false }));
    expect(panels(runsView(open))).toHaveLength(1);
    expect(panels(runsView(runsReducer(open, press)))).toEqual([]);
    // Another group's Show leaves it.
    expect(panels(runsView(runsReducer(open, { ...press, key: "last b 9" })))).toHaveLength(1);
  });
});

describe("Cancel", () => {
  it("closes the preview, sends nothing, and gives the focus back to the button", () => {
    const view = runsView(after(...shown(CHANGE), undo({ type: "undo-cancelled" })));
    expect([panels(view), view.sends, view.asks, view.focus!.at]).toEqual([[], null, null, "opener"]);
    expect([firstChange(view).undo!.returns, view.last!.undo!.returns]).toEqual([true, false]);
  });

  it("takes the focus to what the undo stood under when its button can't have it: unavailable, or gone", () => {
    const cancelled = undo({ type: "undo-cancelled" });
    const focus = (...actions: RunsAction[]) => runsView(after(...actions, cancelled), HELD).focus;
    const at = (home: string) => ({ at: "home", home });
    expect(focus(...shown(CHANGE))).toMatchObject(at(HOME_LAST));
    expect(focus(...shown(LAST_RUN))).toMatchObject(at(HOME_LAST));
    const inHistory: UndoOf = { of: "change", id: "a-1", place: "a", group: null };
    expect(focus(...shown(inHistory))).toMatchObject(at("a"));
    // Its line isn't on the page any more.
    expect(focus(...shown({ ...inHistory, place: "z" }))).toMatchObject(at(HOME_TITLE));
    // An undo to finish stands under the heading of the undo run.
    const stopped = read(log({ last: last({ undoStopped: "The undo of the last run stopped." }) }));
    const finish = undo({ type: "undo-opened", of: LAST_RUN, finish: true });
    expect(focus(...stopped, finish)).toMatchObject({ at: "run" });
  });
});

describe("the confirm", () => {
  it("sends the digest of the preview on screen, once", () => {
    expect(runsView(after(...shown(CHANGE))).sends).toEqual({
      n: 1,
      path: "/api/undo/changes/b-1",
      digest: "digest-1",
    });
    const state = after(...shown(CHANGE), sent);
    const view = runsView(state);
    expect([view.sends, view.undoStatus]).toEqual([null, "Undoing the change... This can take a minute."]);
    expect(firstChange(view).panel).toMatchObject({ confirm: { saving: true }, cancel: { saving: true } });
    // Until it is answered, nothing cancels it, hides it or opens another.
    expect(view.last!.undo!.disabled).toBe(true);
    for (const action of [
      undo({ type: "undo-cancelled" }),
      undo({ type: "undo-opened", of: LAST_RUN, finish: false }),
      undo({ type: "undo-hidden", place: "last b", group: null }),
    ])
      expect(runsReducer(state, action)).toEqual(state);
  });

  it("says after 20 seconds that it still goes on, for a change and not for the start of a run", () => {
    const state = after(...shown(CHANGE), sent);
    expect(undoTakesLong(state.undo)).toEqual({ n: 1, afterMs: 20_000 });
    const long = runsView(runsReducer(state, undo({ type: "undo-long", n: 1 })));
    const says =
      "Still undoing the change. Google lets the app do only so much a minute, so this can take another minute.";
    expect([firstChange(long).panel?.progress, long.undoStatus]).toEqual([says, says]);
    // One that ended by then, or that another has taken the place of, is passed over.
    expect(runsReducer(state, undo({ type: "undo-long", n: 0 }))).toEqual(state);
    expect(undoTakesLong(after(...shown(CHANGE)).undo)).toBeNull();
    expect(undoTakesLong(after(...shown(LAST_RUN), sent).undo)).toBeNull();
  });

  it("shows the new preview, and says so, when something changed: the next one sends the new digest", () => {
    const preview = { ...PREVIEW, confirm: "Undo 2 Changes", digest: "digest-2" };
    const message = "Something changed since you looked. Here is the undo as it stands now.";
    const view = runsView(after(...shown(LAST_RUN), sent, undo({ type: "confirm-refused", n: 1, message, preview })));
    expect(view.last!.panel).toMatchObject({ changed: message, confirm: { label: "Undo 2 Changes", saving: false } });
    expect([view.sends!.digest, view.focus!.at]).toEqual(["digest-2", "panel"]);
  });

  it("says once that there is nothing to undo any more", () => {
    const refused = undo({ type: "confirm-refused", n: 1, message: NOTHING.nothing!, preview: NOTHING });
    expect(runsView(after(...shown(LAST_RUN), sent, refused)).last!.panel).toMatchObject({
      changed: null,
      nothing: NOTHING.nothing,
      confirm: null,
    });
  });

  it("says why it was refused, with Try Again, when there is no new preview", () => {
    const view = runsView(after(...shown(LAST_RUN), sent, undo({ type: "confirm-refused", n: 1, message: RUN_GOING })));
    expect(view.last!.panel).toMatchObject({ problem: { message: RUN_GOING, tryAgain: "Try Again" }, confirm: null });
    expect(view.sends).toBeNull();
  });

  it("offers Finish the Undo, under its message, once the log says that the undo began and didn't finish", () => {
    const message = "The app couldn't reach Google. Part of it may be saved. The log shows what was.";
    const refused = after(...shown(CHANGE), sent, undo({ type: "confirm-refused", n: 1, message }));
    expect(firstChange(runsView(refused)).panel).toMatchObject({
      title: "Undo This Change",
      problem: { message, tryAgain: "Try Again" },
      cancel: { label: "Close" },
    });
    const unfinished = { undone: "Its undo on 16.12.2026 at 09:12 didn't finish", undoUnfinished: true as const };
    const again = read(log({ last: last({ lines: [line("b-1", unfinished)] }) }), 2).reduce(runsReducer, refused);
    const { panel } = firstChange(runsView(again));
    expect(panel).toMatchObject({
      title: "Finish the Undo",
      problem: { message, tryAgain: "Finish the Undo", finish: true },
    });
    const finishing = runsReducer(again, undo({ type: "undo-again", finish: panel!.problem!.finish }));
    expect(firstChange(runsView(finishing)).panel).toMatchObject({ title: "Finish the Undo", problem: null });
    // A preview that failed never began anything.
    const failed = [undo({ type: "undo-again", finish: false }), undo({ type: "preview-failed", n: 2, message })];
    const { problem } = firstChange(runsView(failed.reduce(runsReducer, refused))).panel!;
    expect([problem!.tried, problem!.tryAgain]).toEqual([false, "Try Again"]);
  });

  it.each([
    ["its preview", [...opened(CHANGE), undo({ type: "preview-failed", n: 1, message: "It's gone.", gone: true })]],
    [
      "its confirm",
      [...shown(CHANGE), sent, undo({ type: "confirm-refused", n: 1, message: "It's gone.", gone: true })],
    ],
  ])("offers only Close, which reads the list again, when the log doesn't hold the change: at %s", (_at, actions) => {
    const state = after(...actions);
    expect(firstChange(runsView(state)).panel).toMatchObject({
      problem: { message: "It's gone.", tryAgain: null },
      confirm: null,
      cancel: { label: "Close", readsLog: true },
    });
    // Its button goes with the next list, so the focus doesn't wait there for it.
    const closed = runsView(runsReducer(state, undo({ type: "undo-cancelled" })));
    expect(closed.focus).toMatchObject({ at: "home", home: HOME_LAST });
  });
});

describe("one change's result", () => {
  const done = [...shown(CHANGE), sent, undo({ type: "change-undone", n: 1, done: DONE })];

  it("goes on Close, and the focus to what it stood under once the change has no button", () => {
    const undone = last({ lines: [line("b-1", { undone: "Undone on 16.12.2026 at 09:12" })] });
    const view = runsView(after(...done, ...read(log({ last: undone }), 2), undo({ type: "undo-cancelled" })));
    expect(panels(view)).toEqual([]);
    expect(view.focus).toMatchObject({ at: "home", home: HOME_LAST });
  });

  it("names what was undone, also at the top of the page when its change was on an earlier page of the list", () => {
    const of: UndoOf = { of: "change", id: "z-1", place: "z", group: null };
    const state = after(...shown(of), sent, undo({ type: "change-undone", n: 1, done: DONE }), ...read(log(), 2));
    expect(runsView(state).loosePanel!.lists[0]).toEqual({
      heading: "Undone",
      lines: [{ what: "Marked Shop 1", note: null }],
    });
  });

  it("shows what stays in the month's folder and how to move it back, as the preview does, and nothing of it otherwise", () => {
    const left = [{ what: "Shop 1.pdf, in October Receipts", how: "To move it back to Scans, undo its move." }];
    const list = { heading: "Still in the month's folder", lines: [{ what: left[0]!.what, note: left[0]!.how }] };
    const over = after(...shown(CHANGE), sent, undo({ type: "change-undone", n: 1, done: { ...DONE, left } }));
    expect(firstChange(runsView(over)).panel!.lists[1]).toEqual(list);
    expect(previewLists({ ...PREVIEW, left })[1]).toEqual(list);
    // Where the save was made, too: it says what an undo left there, not what it put back.
    expect(leftByUndo({ summary: "Undid 1 change", undone: ["Shop 1"], kept: [], missed: [], left })).toEqual([list]);
    for (const lists of [previewLists(PREVIEW), doneLists(DONE)])
      expect(lists.map((l) => l.heading)).not.toContain(list.heading);
  });

  it("shows in its place: the count, what was kept and what isn't back", () => {
    const view = runsView(after(...done));
    expect(firstChange(view).panel).toMatchObject({
      result: DONE.summary,
      lists: [
        { heading: "Undone", lines: [{ what: "Marked Shop 1", note: null }] },
        { heading: "Kept", lines: [{ what: "Marked Shop 2" }] },
        { heading: "Not put back", lines: [{ what: "Receipt isn't as it was", note: null }] },
      ],
      confirm: null,
      cancel: { label: "Close" },
    });
    expect(view.focus!.at).toBe("result");
  });

  it("stays while the log is read again, and beside what the log then says", () => {
    const undone = last({ lines: [line("b-1", { undone: "Undone on 16.12.2026 at 09:12" })] });
    const again = after(...done, ...read(log({ last: undone }), 2));
    expect(firstChange(runsView(again))).toMatchObject({
      undo: null,
      undone: { tag: "Undone" },
      panel: { key: expect.any(String) },
    });
  });

  it("stays in an opened line of Run History, whose old changes stay until they are here again", () => {
    const of: UndoOf = { of: "change", id: "a-1", place: "a", group: null };
    const state = after(
      ...read(log()),
      { type: "entry-pressed", id: "a" },
      { type: "changes-shown", read: 1, run: { entry: entry("a"), lines: [line("a-1")] } },
      undo({ type: "undo-opened", of, finish: false }),
      undo({ type: "preview-shown", n: 1, preview: PREVIEW }),
      sent,
      undo({ type: "change-undone", n: 1, done: DONE }),
      ...read(log(), 2),
    );
    const rowOf = (s: RunsState) => changesOf(runsView(s).history[1]!.details!.rows)[0]!;
    expect(runsView(state).wanted).toEqual(["a"]);
    const asked = runsReducer(state, { type: "changes-sent", id: "a" });
    expect([runsView(asked).wanted, rowOf(asked).panel!.result]).toEqual([[], DONE.summary]);
    const lines = [line("a-1", { undone: "Undone on 16.12.2026 at 09:12" })];
    const answered = runsReducer(asked, { type: "changes-shown", read: 2, run: { entry: entry("a"), lines } });
    expect(rowOf(answered)).toMatchObject({ undone: { tag: "Undone" }, panel: { result: DONE.summary } });
  });

  it("moves to the top of the page when its change isn't there any more, as when the log can't be read", () => {
    const lost = after(
      ...done,
      { type: "read-sent", read: 2 },
      { type: "read-failed", read: 2, message: "Couldn't read the log." },
    );
    expect(runsView(lost).loosePanel!.result).toBe(DONE.summary);
  });
});

describe("Undo Last Run as a run", () => {
  const started: PanelAction = { type: "started", runId: "r1", kind: UNDO_RUN };
  const event = (e: Extract<PanelAction, { type: "event" }>["event"]): PanelAction => ({ type: "event", event: e });
  const step = event({ type: "step", n: 1, of: 2, name: "Undoing changes 1 to 5 of 7" });
  const stopped = event({
    type: "done",
    outcome: "stopped",
    counts: { undone: 5, kept: 0, inPart: 0 },
    message: "Stopped after step 1 of 2. What it did is kept.",
  });
  const UNDO_STOPPED = "The undo of the last run stopped before the end. What it put back so far stays.";

  it("closes the preview and takes the focus to the top of the page, where the run shows", () => {
    const state = after(...shown(LAST_RUN), sent, undo({ type: "undo-started", n: 1 }));
    const view = runsView(state, runs(started, step));
    expect([panels(view), view.focus!.at]).toEqual([[], "run"]);
    expect(view.undoRun).toEqual({ stopped: null, finish: null, panel: null });
  });

  it("is known to have started, though its confirm's answer was lost, once the screen sees a run it didn't follow", () => {
    const lost = undo({ type: "confirm-refused", n: 1, message: "ACU Int'l Books isn't running." });
    const state = after(...shown(LAST_RUN), sent, lost);
    const seen = (s: RunsState, ...actions: PanelAction[]) => runsView(s, runs(...actions)).undoRunSeen;
    expect([seen(state), seen(state, started, step), seen(state, started, stopped)]).toEqual([false, true, true]);
    // The run it followed before the confirm isn't this one's.
    const beside = after(...shown(LAST_RUN), undo({ type: "confirm-sent", n: 1, beside: "r1" }), lost);
    expect(seen(beside, started, stopped)).toBe(false);
    // Nor is any run what a failed preview, or one change's undo, was waiting for.
    const noPreview = after(...opened(LAST_RUN), undo({ type: "preview-failed", n: 1, message: "No answer." }));
    expect([seen(noPreview, started), seen(after(...shown(CHANGE), sent, lost), started)]).toEqual([false, false]);

    const cleared = runsView(runsReducer(state, undo({ type: "undo-run-seen" })), runs(started, step));
    expect([panels(cleared), cleared.focus!.at]).toEqual([[], "run"]);
  });

  it("isn't there when no undo ran and the log knows of none that stopped", () => {
    expect(runsView(after(...read(log())), runs()).undoRun).toBeNull();
  });

  it("offers Finish the Undo at the top, in place of Undo Last Run, when the log says that one stopped", () => {
    const state = after(...read(log({ last: last({ undoStopped: UNDO_STOPPED }) })));
    const view = runsView(state, runs());
    expect(view.undoRun).toMatchObject({ stopped: UNDO_STOPPED, finish: { label: "Finish the Undo", finish: true } });
    expect(view.last!.undo).toBeNull();

    const open = runsView(runsReducer(state, undo({ type: "undo-opened", of: LAST_RUN, finish: true })), runs());
    expect(open.undoRun).toMatchObject({ finish: null, panel: { title: "Finish the Undo" } });
    expect(panels(open)).toHaveLength(1);
  });

  it("leaves the log's sentence to the run's own result, and waits for the log before it can be finished", () => {
    const state = after(...read(log({ last: last({ undoStopped: UNDO_STOPPED }) })));
    const ended = runs(started, step, stopped);
    expect(runsView(state, ended).undoRun).toMatchObject({ stopped: null, finish: { disabled: false } });
    const reading = runsReducer(state, { type: "read-sent", read: 2 });
    expect(runsView(reading, ended).undoRun).toMatchObject({ finish: { disabled: true } });
    // While one goes, the one before it is over.
    expect(runsView(state, runs(started, step)).undoRun).toEqual({ stopped: null, finish: null, panel: null });
  });
});
