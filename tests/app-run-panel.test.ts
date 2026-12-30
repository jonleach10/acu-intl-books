// Seam 8 (#53, build decision 8): the run panel and the read-only banner, through their pure view model. The
// screen only draws what `panelView` says and sends what the buttons ask for; everything it decides is here.

import { describe, expect, it } from "vitest";
import type { LockView, RunEvent, RunView } from "../src/app/api";
import {
  BRING_IN_RUN,
  FINISH_RUN,
  IMPORT_RUN,
  initialPanel,
  panelReducer,
  panelView,
  SseParser,
  type PanelAction,
  type PanelState,
  UNDO_RUN,
} from "../src/app/web/run-panel";

const BANNER =
  "A run is going: Mark rows that need no receipt, started by Support at 16:15 on 14.11.2026. 2 of 5: Marking (2) February 2026. You can look around; changes wait until it finishes.";

const FREE: LockView = { state: "free" };
const HELD_ELSEWHERE: LockView = { state: "held", ours: false, banner: BANNER };
const HELD_BY_US: LockView = { state: "held", ours: true, banner: BANNER };

function after(...actions: PanelAction[]): PanelState {
  return actions.reduce(panelReducer, initialPanel);
}

const event = (e: RunEvent): PanelAction => ({ type: "event", event: e });
const step = (n: number, of: number, name: string): PanelAction => event({ type: "step", n, of, name });
const done = (outcome: "finished" | "stopped" | "failed" | "lost-lock", marked?: number, message?: string) =>
  event({ type: "done", outcome, counts: marked === undefined ? {} : { marked }, ...(message ? { message } : {}) });

/** What the stuck panel can still say of a run whose problem the server no longer knows. */
const KEPT = "What the run did is kept.";
const RUN_ID = "20261115-140000-abcdef";
const started: PanelAction = { type: "started", runId: RUN_ID };

describe("the banner (story 18)", () => {
  it("shows the server's banner on every screen while any run holds the lock, and nothing while it's free", () => {
    expect(panelView(after({ type: "lock", lock: HELD_ELSEWHERE })).banner).toBe(BANNER);
    expect(panelView(after({ type: "lock", lock: HELD_BY_US })).banner).toBe(BANNER);
    expect(panelView(after({ type: "lock", lock: FREE })).banner).toBeNull();
    expect(panelView(initialPanel).banner).toBeNull();
  });

  it("drops the banner when a later read finds the lock free", () => {
    expect(panelView(after({ type: "lock", lock: HELD_ELSEWHERE }, { type: "lock", lock: FREE })).banner).toBeNull();
  });
});

describe("Start", () => {
  it("is available only once the lock has been read and is free", () => {
    expect(panelView(after({ type: "lock", lock: FREE })).start).toEqual({
      label: "Start",
      disabled: false,
      reason: null,
    });
  });

  it("waits for the first read of the lock", () => {
    expect(panelView(initialPanel).start).toEqual({
      label: "Start",
      disabled: true,
      reason: "Checking whether another run is going...",
    });
  });

  it("is unavailable with the banner's reason while another Mac or support's command line holds the lock", () => {
    expect(panelView(after({ type: "lock", lock: HELD_ELSEWHERE })).start).toEqual({
      label: "Start",
      disabled: true,
      reason: BANNER,
    });
  });

  it("is unavailable with the server's message when the tool spreadsheet isn't set up, which shows as a notice", () => {
    const message = "The tool spreadsheet has no Run lock tab. Ask support to run tool-setup.";
    const view = panelView(after({ type: "lock", lock: { state: "unavailable", message } }));
    expect(view.start).toEqual({ label: "Start", disabled: true, reason: message });
    expect(view.notice).toBe(message);
  });

  it("says Starting... and can't be sent twice while the server hasn't answered", () => {
    expect(panelView(after({ type: "lock", lock: FREE }, { type: "start-sent" })).start).toEqual({
      label: "Starting...",
      disabled: true,
      reason: null,
    });
  });

  it("stays unavailable while this app's own run goes, even before the next read of the lock", () => {
    const view = panelView(after({ type: "lock", lock: FREE }, { type: "start-sent" }, started));
    expect(view.start.disabled).toBe(true);
    expect(view.start.label).toBe("Start");
  });

  it("is available again after the run ends and the lock reads free", () => {
    const state = after({ type: "lock", lock: FREE }, { type: "start-sent" }, started, done("finished", 3), {
      type: "lock",
      lock: FREE,
    });
    expect(panelView(state).start.disabled).toBe(false);
  });

  it("shows a refusal (409 naming the other run) as a notice, and is usable again once the lock reads free", () => {
    const refusal = "A run is going: Import bank statement, started by Support (cli). Try again when it finishes.";
    const refused = after({ type: "lock", lock: FREE }, { type: "start-sent" }, { type: "refused", message: refusal });
    expect(panelView(refused).notice).toBe(refusal);
    expect(panelView(refused).start.label).toBe("Start");
    expect(panelView(panelReducer(refused, { type: "lock", lock: FREE })).start.disabled).toBe(false);
  });

  it("clears an old notice when the admin starts again", () => {
    const state = after({ type: "lock", lock: FREE }, { type: "refused", message: "No." }, { type: "start-sent" });
    expect(panelView(state).notice).toBeNull();
  });
});

describe("Stop (Q6: only on this app's own run)", () => {
  it("doesn't show before a run, or while another Mac's run holds the lock", () => {
    expect(panelView(after({ type: "lock", lock: FREE })).stop.shown).toBe(false);
    expect(panelView(after({ type: "lock", lock: HELD_ELSEWHERE })).stop.shown).toBe(false);
  });

  it("shows while this app's run goes", () => {
    expect(panelView(after({ type: "lock", lock: FREE }, started)).stop).toEqual({
      shown: true,
      disabled: false,
      label: "Stop",
    });
  });

  it("says Stopping... once sent, and again after the run says it is stopping", () => {
    const sent = { shown: true, disabled: true, label: "Stopping..." };
    expect(panelView(after(started, { type: "stop-sent" })).stop).toEqual(sent);
    expect(panelView(after(started, event({ type: "stopping" }))).stop).toEqual(sent);
  });

  it("goes when the run ends", () => {
    expect(panelView(after(started, done("finished", 0))).stop.shown).toBe(false);
  });

  it("stays gone, with Start available, when an event comes after the run ended", () => {
    const view = panelView(
      after({ type: "lock", lock: FREE }, started, done("finished", 0), event({ type: "stopping" })),
    );
    expect(view.stop.shown).toBe(false);
    expect(view.start.disabled).toBe(false);
  });

  it("shows for this app's run found on load (GET /api/runs/current), and not for one that has ended", () => {
    const running: RunView = {
      runId: RUN_ID,
      what: "Mark rows that need no receipt",
      state: "running",
      step: { n: 2, of: 5, name: "Marking (2) February 2026" },
      outcome: null,
      message: null,
    };
    expect(panelView(after({ type: "current", run: running })).stop.shown).toBe(true);
    const ended: RunView = { ...running, state: "done", outcome: "finished" };
    expect(panelView(after({ type: "current", run: ended })).stop.shown).toBe(false);
  });
});

describe("progress", () => {
  it("says the run is starting until its first step", () => {
    expect(panelView(after(started)).progress).toEqual({ text: "Starting...", share: 0 });
  });

  it("names the step it is on, with the share of steps already done", () => {
    expect(panelView(after(started, step(1, 4, "Marking (1) January 2026"))).progress).toEqual({
      text: "Step 1 of 4: Marking (1) January 2026",
      share: 0,
    });
    expect(
      panelView(after(started, step(1, 4, "Marking (1) January 2026"), step(3, 4, "Marking (3) March 2026"))).progress,
    ).toEqual({ text: "Step 3 of 4: Marking (3) March 2026", share: 0.5 });
  });

  it("says it stops after this step once stopping", () => {
    expect(
      panelView(after(started, step(2, 4, "Marking (2) February 2026"), event({ type: "stopping" }))).progress?.text,
    ).toBe("Step 2 of 4: Marking (2) February 2026. Stops after this step.");
  });

  it("counts up in a step that says how far it is, stops after the one it is on, and forgets it at the next step", () => {
    const text = (...actions: PanelAction[]) => panelView(after(started, ...actions)).progress?.text;
    const reading = step(2, 3, "Reading new scans");
    const at = (n: number) => event({ type: "progress", n, of: 250, piece: "receipt" });
    expect(text(reading)).toBe("Step 2 of 3: Reading new scans");
    expect(text(reading, at(41))).toBe("Step 2 of 3: Reading new scans, 41 of 250");
    expect(text(reading, at(41), at(42))).toBe("Step 2 of 3: Reading new scans, 42 of 250");
    expect(text(reading, at(42), event({ type: "stopping" }))).toBe(
      "Step 2 of 3: Reading new scans, 42 of 250. Stops after this receipt.",
    );
    expect(text(reading, at(250), step(3, 3, "Labelling emails"))).toBe("Step 3 of 3: Labelling emails");
  });

  it("moves the bar on by the pieces that are done, and never past the end of the step", () => {
    const share = (...actions: PanelAction[]) => panelView(after(started, ...actions)).progress?.share;
    const reading = step(2, 3, "Reading new scans");
    const at = (n: number) => event({ type: "progress", n, of: 250, piece: "receipt" });
    expect(share(reading, at(1))).toBeCloseTo(1 / 3);
    expect(share(reading, at(126))).toBeCloseTo(1 / 2);
    expect(share(reading, at(250))).toBeLessThan(2 / 3);
    expect(share(reading, at(250), step(3, 3, "Labelling emails"))).toBeCloseTo(2 / 3);
  });

  it("keeps the bar where it was while a new connection sends the run again from the start", () => {
    const share = (...actions: PanelAction[]) => panelView(after(...actions)).progress?.share;
    const at = (n: number) => event({ type: "progress", n, of: 250, piece: "receipt" });
    const again = [{ type: "stream-opened" } as const, step(1, 3, "Getting emails")];
    const before = [started, step(2, 3, "Reading new scans"), at(126)];
    expect(share(...before, ...again)).toBeCloseTo(1 / 2);
    expect(share(...before, ...again, step(2, 3, "Reading new scans"), at(1))).toBeCloseTo(1 / 2);
    expect(share(...before, ...again, step(2, 3, "Reading new scans"), at(151))).toBeCloseTo(8 / 15);

    // One found on load as well, and the next run starts from nothing.
    const run: RunView = {
      runId: RUN_ID,
      what: "Bring in receipts",
      state: "running",
      step: { n: 2, of: 3, name: "Reading new scans", at: { n: 126, of: 250, piece: "receipt" } },
      outcome: null,
      message: null,
    };
    expect(share({ type: "current", run }, ...again)).toBeCloseTo(1 / 2);
    expect(share(...before, done("finished", 1), { type: "started", runId: "the next run" })).toBe(0);
  });

  describe("the bar at a run's end", () => {
    const reading = [step(2, 3, "Reading new scans"), event({ type: "progress", n: 126, of: 250, piece: "receipt" })];
    const bar = (...actions: PanelAction[]) => panelView(after(...actions)).bar;

    it("fills when the run finishes, with the result and the buttons there already, and then goes", () => {
      const going = [started, ...reading];
      expect(bar(...going)).toEqual({ percent: 50, goes: false });
      const view = panelView(after(...going, done("finished", 2), { type: "lock", lock: { state: "free" } }));
      expect(view.bar).toEqual({ percent: 100, goes: true });
      expect(view).toMatchObject({ progress: null, result: "Finished. 2 rows marked.", stop: { shown: false } });
      expect(view.start.disabled).toBe(false);
      expect(bar(...going, done("finished", 2), { type: "bar-gone" })).toBeNull();
    });

    it.each(["stopped", "failed", "lost-lock"] as const)("never fills when the run ended as %s", (outcome) => {
      expect(bar(started, ...reading, done(outcome, 1, "It ended"))).toBeNull();
    });

    it("doesn't come back on a page loaded after the run, whose events are sent again", () => {
      const run: RunView = {
        runId: RUN_ID,
        what: "Bring in receipts",
        state: "done",
        step: { n: 3, of: 3, name: "Labelling emails" },
        outcome: "finished",
        message: null,
      };
      const loaded: PanelAction[] = [{ type: "current", run }, { type: "stream-opened" }];
      expect(bar(...loaded, ...reading)).toBeNull();
      expect(bar(...loaded, ...reading, done("finished", 1))).toBeNull();
      // Loaded while it still went, it fills as any other.
      expect(bar({ type: "current", run: { ...run, state: "running", outcome: null } }, done("finished", 1))).toEqual({
        percent: 100,
        goes: true,
      });
    });

    it("starts from nothing for the next run", () => {
      const ended = [started, ...reading, done("finished", 1)];
      expect(bar(...ended, { type: "started", runId: "the next run" })).toEqual({ percent: 0, goes: false });
    });

    it("shows in the place of its own run only", () => {
      const state = after(
        { ...started, kind: "undo-last-run" } as PanelAction,
        step(1, 2, "Undoing"),
        done("finished", 1),
      );
      expect(panelView(state, { of: "undo" }).bar).toEqual({ percent: 100, goes: true });
      expect(panelView(state).bar).toBeNull();
    });
  });

  it("has the count of a run found on load, before its events come", () => {
    const run: RunView = {
      runId: RUN_ID,
      what: "Bring in receipts",
      state: "stopping",
      step: { n: 2, of: 3, name: "Reading new scans", at: { n: 42, of: 250, piece: "receipt" } },
      outcome: null,
      message: null,
    };
    expect(panelView(after({ type: "current", run })).progress?.text).toBe(
      "Step 2 of 3: Reading new scans, 42 of 250. Stops after this receipt.",
    );
  });

  it("is gone once the run ends", () => {
    expect(panelView(after(started, step(1, 1, "Marking (1) January 2026"), done("finished", 1))).progress).toBeNull();
  });

  it("keeps the run's output lines in order", () => {
    const state = after(
      started,
      event({ type: "line", text: "(1) January 2026: 2 rows marked" }),
      event({ type: "line", text: "(2) February 2026: 0 rows marked" }),
    );
    expect(panelView(state).lines).toEqual(["(1) January 2026: 2 rows marked", "(2) February 2026: 0 rows marked"]);
  });

  it("starts the lines again when the stream reconnects and replays the run from the start", () => {
    const state = after(
      started,
      event({ type: "line", text: "first" }),
      { type: "stream-opened" },
      event({
        type: "line",
        text: "first",
      }),
    );
    expect(panelView(state).lines).toEqual(["first"]);
  });
});

describe("how a run ended", () => {
  it("finished: the rows it marked", () => {
    expect(panelView(after(started, done("finished", 12))).result).toBe("Finished. 12 rows marked.");
    expect(panelView(after(started, done("finished", 1))).result).toBe("Finished. 1 row marked.");
    expect(panelView(after(started, done("finished", 0))).result).toBe("Finished. 0 rows marked.");
  });

  it("finished with no month tabs: no count to give", () => {
    expect(panelView(after(started, done("finished"))).result).toBe("Finished.");
  });

  it("stopped: the server's message, the count, and how to do the rest", () => {
    expect(
      panelView(after(started, done("stopped", 3, "Stopped after step 2 of 5. What it did is kept."))).result,
    ).toBe("Stopped after step 2 of 5. What it did is kept. 3 rows marked. Start it again to do the rest.");
  });

  it("failed: the server's message and the count, and what to do only when no stuck panel says it", () => {
    const failed = [started, done("failed", 2, "Step 3 of 5 failed: Google didn't answer")];
    const problem = (problemId: string | null): PanelAction => ({ type: "problem", runId: RUN_ID, problemId });
    const what = "Step 3 of 5 failed: Google didn't answer. 2 rows marked.";
    // Not asked yet: nothing is said that the panel would then take back.
    expect(panelView(after(...failed))).toMatchObject({ result: what, stuck: null });
    expect(panelView(after(...failed, problem("p1")))).toMatchObject({
      result: what,
      stuck: { problemId: "p1", under: "result", kept: KEPT },
    });
    expect(panelView(after(...failed, problem(null)))).toMatchObject({
      result: `${what} What it did is kept. Try again, and call support if it keeps happening.`,
      stuck: null,
    });
  });

  it("lost the lock: the server's message and the count", () => {
    expect(
      panelView(after(started, done("lost-lock", 4, "Another run took the lock. What this run did is kept."))).result,
    ).toBe("Another run took the lock. What this run did is kept. 4 rows marked.");
  });

  it("has no result while the run goes", () => {
    expect(panelView(after(started, step(1, 2, "Marking (1) January 2026"))).result).toBeNull();
  });

  it("says the app restarted when the run is gone (a 404), with the server's text", () => {
    const view = panelView(after(started, { type: "run-gone", message: "The app restarted during the run." }));
    expect(view.notice).toBe("The app restarted during the run.");
    expect(view.stop.shown).toBe(false);
    expect(view.progress).toBeNull();
    expect(view.streamRunId).toBeNull();
  });
});

describe("the problem the stuck panel shows", () => {
  const problem = (runId: string, problemId: string | null): PanelAction => ({ type: "problem", runId, problemId });
  const refused = (problemId?: string): PanelAction => ({
    type: "refused",
    message: "Google didn't answer",
    problemId,
  });
  const stuck = (...actions: PanelAction[]) => panelView(after(...actions)).stuck;

  it("is an ended run's, however it ended, and only that run's", () => {
    for (const outcome of ["failed", "lost-lock", "finished"] as const)
      expect(stuck(started, done(outcome), problem(RUN_ID, "p1"))).toEqual({
        problemId: "p1",
        under: "result",
        kept: KEPT,
      });
    expect(stuck(started, done("failed"), problem("an-older-run", "p1"))).toBeNull();
    expect(stuck(started, done("finished"), problem(RUN_ID, null))).toBeNull();
  });

  it("is there for a run that had already ended when the screen opened, while its events come again", () => {
    const run: RunView = {
      runId: RUN_ID,
      what: "Mark rows",
      state: "done",
      step: null,
      outcome: "failed",
      message: "It stopped",
      problemId: "p1",
    };
    expect(stuck({ type: "current", run })).toEqual({ problemId: "p1", under: "result", kept: KEPT });
    expect(stuck({ type: "current", run }, { type: "stream-opened" }, done("failed"))).toEqual({
      problemId: "p1",
      under: "result",
      kept: KEPT,
    });
  });

  it("is a failed start's, before the last run's, until the next Start; a start a run refused has none", () => {
    const ended = [started, done("failed"), problem(RUN_ID, "p1")];
    expect(stuck(...ended, refused("p2"))).toEqual({ problemId: "p2", under: "notice", kept: null });
    expect(stuck(...ended, refused("p2"), { type: "start-sent" })).toEqual({
      problemId: "p1",
      under: "result",
      kept: KEPT,
    });
    expect(stuck(refused("p2"), started)).toBeNull();
    expect(stuck(refused())).toBeNull();
  });

  it("is a lost run's, when the app restarted during it", () => {
    const gone: PanelAction = { type: "run-gone", message: "The app restarted during the run.", problemId: "p1" };
    expect(stuck(started, gone)).toEqual({ problemId: "p1", under: "notice", kept: null });
  });

  it("is the reason why Start is unavailable, before anyone clicked it, while the notice says that reason", () => {
    const lock: PanelAction = {
      type: "lock",
      lock: { state: "unavailable", message: "The app couldn't reach Google.", problemId: "s1" },
    };
    const unavailable = (...actions: PanelAction[]) => panelView(after(...actions)).unavailable;
    expect(panelView(after(lock))).toMatchObject({ notice: "The app couldn't reach Google.", unavailable: "s1" });
    expect(unavailable(lock, { type: "lock", lock: FREE })).toBeNull();
    // A refused start's notice is on screen instead.
    expect(unavailable(refused("p2"), lock)).toBeNull();
    // Beside an ended run's, once that is known: stuck-view.ts says which of the two shows.
    expect(unavailable(started, done("failed"), lock)).toBeNull();
    expect(unavailable(started, done("failed"), lock, problem(RUN_ID, "p1"))).toBe("s1");
  });

  describe("when the lock can't be read", () => {
    const message = "Google asked the app to slow down.";
    const lock: PanelAction = { type: "lock", lock: { state: "unavailable", message, problemId: "s1" } };
    const says = (...actions: PanelAction[]) => {
      const { notice, unavailable, start } = panelView(after(...actions));
      return { notice, unavailable, disabled: start.disabled };
    };

    it("says nothing of it while this app's own run goes, or is stopping: the run changes the sheet", () => {
      const quiet = { notice: null, unavailable: null, disabled: true };
      expect(says(started, lock)).toEqual(quiet);
      expect(says(started, { type: "event", event: { type: "stopping" } }, lock)).toEqual(quiet);
      // Once it has ended, and its problem is known, the lock's says why Start is unavailable.
      expect(says(started, lock, done("finished"), problem(RUN_ID, null))).toEqual({
        notice: message,
        unavailable: "s1",
        disabled: true,
      });
    });

    it("says so instead of a refusal that has no problem of its own, and never instead of one that has", () => {
      const refusal: PanelAction = { type: "refused", message: "Another run is going.", byRun: true };
      expect(says(refusal, lock)).toEqual({ notice: message, unavailable: "s1", disabled: true });
      expect(says(refused("p2"), lock)).toEqual({ notice: "Google didn't answer", unavailable: null, disabled: true });
    });
  });

  it("isn't known from a run's end until the server has said whether it has one", () => {
    const settled = (...actions: PanelAction[]) => panelView(after(...actions)).settled;
    expect([settled(), settled(started)]).toEqual([true, true]);
    expect(settled(started, done("finished"))).toBe(false);
    for (const id of ["p1", null]) expect(settled(started, done("finished"), problem(RUN_ID, id))).toBe(true);
  });
});

describe("Undo Last Run, which shows on the Runs screen and not in the run panel", () => {
  const undoing: PanelAction = { type: "started", runId: RUN_ID, kind: UNDO_RUN };
  const ended = (outcome: "finished" | "stopped", counts: Record<string, number>, message?: string) =>
    event({ type: "done", outcome, counts, ...(message ? { message } : {}) });
  const both = (...actions: PanelAction[]) => {
    const state = after({ type: "lock", lock: FREE }, ...actions);
    return { panel: panelView(state), undo: panelView(state, { of: "undo" }) };
  };

  it("has its progress and Stop there, while the run panel says only that Start is unavailable", () => {
    const { panel, undo } = both(undoing, step(1, 2, "Undoing changes 1 to 5 of 7"));
    expect(undo).toMatchObject({
      progress: { text: "Step 1 of 2: Undoing changes 1 to 5 of 7" },
      stop: { shown: true },
      start: { disabled: true },
      streamRunId: RUN_ID,
    });
    expect(panel).toMatchObject({
      progress: null,
      lines: [],
      stop: { shown: false },
      start: { disabled: true },
      streamRunId: RUN_ID,
    });
  });

  it("says what it did, and nothing of what it didn't, and never to start it again", () => {
    const line = event({ type: "line", text: "Kept. Changed since: Marked Shop 1" });
    const finished = both(undoing, line, ended("finished", { undone: 7, kept: 1, inPart: 0 }));
    expect([finished.undo.result, finished.undo.lines]).toEqual([
      "Finished. 7 changes undone. 1 change kept.",
      ["Kept. Changed since: Marked Shop 1"],
    ]);
    expect([finished.panel.result, finished.panel.lines]).toEqual([null, []]);
    expect(both(undoing, ended("finished", { undone: 1, kept: 0, inPart: 2 })).undo.result).toBe(
      "Finished. 1 change undone. 2 changes undone only in part.",
    );
    const message = "Stopped after step 1 of 2. What it did is kept.";
    expect(both(undoing, ended("stopped", { undone: 5 }, message)).undo.result).toBe(`${message} 5 changes undone.`);
  });

  it("keeps its own problems, and the run panel keeps its own", () => {
    const failed = both(undoing, ended("finished", {}), { type: "problem", runId: RUN_ID, problemId: "p1" });
    expect([failed.undo.stuck?.problemId, failed.panel.stuck]).toEqual(["p1", null]);
    const gone = both(undoing, { type: "run-gone", message: "The app restarted during the run." });
    expect([gone.undo.notice, gone.panel.notice]).toEqual(["The app restarted during the run.", null]);
    const noStop = both(undoing, { type: "stop-sent" }, { type: "refused", message: "No answer." });
    expect([noStop.undo.notice, noStop.panel.notice]).toEqual(["No answer.", null]);
    const noStart = both({ type: "start-sent" }, { type: "refused", message: "No answer." });
    expect([noStart.undo.notice, noStart.panel.notice]).toEqual([null, "No answer."]);
  });

  it("leaves every other run to the run panel", () => {
    const { panel, undo } = both(started, done("finished", 3));
    expect([panel.result, undo.result, undo.streamRunId]).toEqual(["Finished. 3 rows marked.", null, RUN_ID]);
  });
});

describe("a bank import, which shows on the Bank Import screen and not in the run panel", () => {
  const importing: PanelAction = { type: "started", runId: RUN_ID, kind: IMPORT_RUN };
  const ended = (outcome: "finished" | "stopped" | "failed", counts: Record<string, number>, message: string) =>
    event({ type: "done", outcome, counts, message });
  const viewsOf = (...actions: PanelAction[]) => {
    const state = after({ type: "lock", lock: FREE }, ...actions);
    return { panel: panelView(state), here: panelView(state, { of: "import" }) };
  };

  it("has its progress there, while the run panel says only that Start is unavailable", () => {
    const { panel, here } = viewsOf(importing, step(2, 3, "Adding the rows"));
    expect(here).toMatchObject({ progress: { text: "Step 2 of 3: Adding the rows" }, outcome: null });
    expect(panel).toMatchObject({ progress: null, stop: { shown: false }, start: { disabled: true } });
  });

  it("says what it did in the server's words, without its counts again", () => {
    const words = "Imported 2 rows into October.";
    const { panel, here } = viewsOf(
      importing,
      ended("finished", { kept: 1, imported: 2, months: 1, marked: 0 }, words),
    );
    expect([here.result, here.outcome, panel.result]).toEqual([words, "finished", null]);
  });

  it("shows Finish the Last Import there too, by its kind, with its counts in words", () => {
    const { panel, here } = viewsOf(
      { type: "started", runId: RUN_ID, kind: FINISH_RUN },
      event({ type: "done", outcome: "finished", counts: { recorded: 3, importAgain: 1 } }),
    );
    expect([here.kind, panel.kind, panel.result]).toEqual([FINISH_RUN, null, null]);
    expect(here.result).toBe(
      "Finished. 3 rows added to the import record. 1 row never reached the finance sheet: import the file again.",
    );
  });

  it("says the lines a finish added to the Cash tab in words", () => {
    const finish = (cashLines: number) =>
      viewsOf(
        { type: "started", runId: RUN_ID, kind: FINISH_RUN },
        event({ type: "done", outcome: "finished", counts: { recorded: 3, cashLines } }),
      ).here.result;
    expect([2, 1, 0].map(finish)).toEqual([
      "Finished. 3 rows added to the import record. 2 lines added to the Cash tab.",
      "Finished. 3 rows added to the import record. 1 line added to the Cash tab.",
      "Finished. 3 rows added to the import record.",
    ]);
  });

  const CASH_LEFT = "Its cash withdrawals may not be on the Cash tab.";

  it("that didn't finish says how many rows are in, and never to start it again", () => {
    const result = (...actions: PanelAction[]) => viewsOf(importing, ...actions).here.result;
    const counts = { kept: 1, imported: 2, months: 1 };
    const stopped = "Stopped after step 2 of 3. What it did is kept.";
    expect(result(ended("stopped", counts, stopped))).toBe(
      `${stopped} 2 rows added. Start Mark rows that need no receipt to do the rest.`,
    );
    const failed = "Step 2 of 3 failed: Call support.";
    const noProblem: PanelAction = { type: "problem", runId: RUN_ID, problemId: null };
    expect(result(ended("failed", counts, failed), noProblem)).toBe(`${failed} 2 rows added.`);
    // Its file was kept and no row is in: "kept" is no change of an undo's, and there is nothing to mark.
    expect(result(ended("failed", { kept: 1 }, failed), noProblem)).toBe(failed);
    expect(result(ended("stopped", { kept: 1 }, stopped))).toBe(stopped);
  });

  it("that lost the lock after its rows went in says that they aren't marked, and before that nothing of it", () => {
    const lost = (counts: Record<string, number>) =>
      viewsOf(importing, event({ type: "done", outcome: "lost-lock", counts, message: "Another run took the lock." }))
        .here.result;
    expect(lost({ kept: 1, imported: 2, months: 1 })).toBe(
      "Another run took the lock. 2 rows added. Start Mark rows that need no receipt to do the rest.",
    );
    expect(lost({ kept: 1 })).toBe("Another run took the lock.");
  });

  it.each([
    [2, 3, "Start Mark rows that need no receipt to do the rest."],
    [2, 5, "Start Mark rows that need no receipt, then import the file again to do the rest."],
    [3, 5, "Import the file again to do the rest."],
    [4, 5, "Start Mark rows that need no receipt to do the rest."],
    [4, 7, "Start Mark rows that need no receipt, then import the file again to do the rest."],
    [5, 7, "Import the file again to do the rest."],
    // With the step for cash withdrawals after them.
    [2, 4, `Start Mark rows that need no receipt to do the rest. ${CASH_LEFT}`],
    [3, 4, CASH_LEFT],
    [2, 6, "Start Mark rows that need no receipt, then import the file again to do the rest."],
    [3, 6, "Import the file again to do the rest."],
    [4, 6, `Start Mark rows that need no receipt to do the rest. ${CASH_LEFT}`],
    [5, 6, CASH_LEFT],
  ])("that ended after step %i of %i says what is left, of one year's rows, two or three", (n, of, left) => {
    for (const outcome of ["stopped", "lost-lock"] as const) {
      const over = event({ type: "done", outcome, counts: { kept: 1, imported: 2, months: 1 }, message: "It ended." });
      expect(viewsOf(importing, step(n, of, "A step"), over).here.result).toBe(`It ended. 2 rows added. ${left}`);
    }
  });

  describe("still in its check, as the lock tells it", () => {
    const checking: PanelAction = {
      type: "lock",
      lock: { state: "held", ours: true, starting: IMPORT_RUN, banner: BANNER },
    };
    const older = [importing, ended("finished", { imported: 9 }, "Imported 9 rows into September.")];

    it("shows as starting, and never the import before it", () => {
      const { panel, here } = viewsOf(...older, checking);
      expect(here).toMatchObject({ progress: { text: "Starting...", share: 0 }, result: null, runId: null, lines: [] });
      expect([here.starting, panel.starting, panel.progress]).toEqual([true, true, null]);
    });

    it("shows as itself once it is followed, and the one before it is back when it was refused", () => {
      const next: PanelAction = { type: "started", runId: "the-next", kind: IMPORT_RUN };
      const over = event({ type: "done", outcome: "finished", counts: {}, message: "Imported 1 row." });
      // The lock isn't read again before it ends.
      expect(viewsOf(...older, checking, next, over).here).toMatchObject({
        result: "Imported 1 row.",
        starting: false,
      });
      const free: PanelAction = { type: "lock", lock: FREE };
      expect(viewsOf(...older, checking, free).here.result).toBe("Imported 9 rows into September.");
    });
  });

  it("keeps the notice that the app lost it", () => {
    const { panel, here } = viewsOf(importing, { type: "run-gone", message: "The app restarted during the run." });
    expect([here.notice, panel.notice]).toEqual(["The app restarted during the run.", null]);
  });
});

describe("Bring In Receipts, which shows on its own card beside the run panel", () => {
  const RUN = "Bring In Receipts";
  const going: PanelAction = { type: "started", runId: RUN_ID, kind: BRING_IN_RUN };
  const ended = (outcome: "finished" | "stopped" | "failed" | "lost-lock", message: string) =>
    event({
      type: "done",
      outcome,
      counts: { emailed: 3, read: 14, withLine: 11, toLookAt: 3, added: 5, labelled: 1, heldBack: 2 },
      message,
    });
  const both = (...actions: PanelAction[]) => {
    const state = after({ type: "lock", lock: FREE }, ...actions);
    return { panel: panelView(state), card: panelView(state, { of: "receipts" }) };
  };
  /** Each card's button. */
  const buttons = (...actions: PanelAction[]) => {
    const { panel, card } = both(...actions);
    return [card.start, panel.start].map(({ label, disabled }) => [label, disabled]);
  };

  it("has a button of its own name, which alone says Starting... when it was pressed", () => {
    expect(buttons()).toEqual([
      [RUN, false],
      ["Start", false],
    ]);
    expect(buttons({ type: "start-sent", kind: BRING_IN_RUN })).toEqual([
      ["Starting...", true],
      ["Start", true],
    ]);
    expect(buttons({ type: "start-sent", kind: "mark-no-receipt" })).toEqual([
      [RUN, true],
      ["Starting...", true],
    ]);
  });

  it("goes and stops on its card, while the other card says only that Start is unavailable", () => {
    const { panel, card } = both(going, step(2, 3, "Reading new scans"));
    expect(card).toMatchObject({ progress: { text: "Step 2 of 3: Reading new scans" }, stop: { shown: true } });
    expect(panel).toMatchObject({ progress: null, stop: { shown: false }, start: { disabled: true }, lines: [] });
    const stopping = both(going, step(2, 3, "Reading new scans"), event({ type: "stopping" })).card;
    expect(stopping.progress!.text).toBe("Step 2 of 3: Reading new scans. Stops after this step.");
  });

  it("is found again after a reload, by its kind, and in its check", () => {
    const run: RunView = {
      runId: RUN_ID,
      kind: BRING_IN_RUN,
      what: "Bring in receipts",
      state: "running",
      step: { n: 1, of: 3, name: "Getting receipts from email" },
      outcome: null,
      message: null,
    };
    const found = both({ type: "current", run });
    expect([found.card.stop.shown, found.panel.stop.shown]).toEqual([true, false]);
    const checking: LockView = { state: "held", ours: true, starting: BRING_IN_RUN, banner: BANNER };
    const starting = both({ type: "lock", lock: checking });
    expect([starting.card.progress?.text, starting.panel.progress]).toEqual(["Starting...", null]);
  });

  it("ends in words, with no count by its name in the code", () => {
    const finished = "Finished. 5 new receipts came in. 14 receipts are on your list, 11 of them with a bank line.";
    const counted = "3 receipts brought in from email. 14 receipts read. 1 email labelled.";
    const result = (...actions: PanelAction[]) => both(going, ...actions).card.result;
    expect(result(ended("finished", finished))).toBe(finished);
    const stopped = "Stopped after step 2 of 3. What it did is kept.";
    expect(result(ended("stopped", stopped))).toBe(`${stopped} ${counted} Start it again to do the rest.`);
    const inside = "Stopped in step 2 of 3. What it did is kept.";
    expect(result(event({ type: "done", outcome: "stopped", counts: { read: 42, added: 42 }, message: inside }))).toBe(
      `${inside} 42 receipts read. Start it again to do the rest.`,
    );
    const failed = "Step 2 of 3 failed: Google didn't answer.";
    expect(result(ended("failed", failed))).toBe(`${failed} ${counted}`);
    expect(result(ended("failed", failed), { type: "problem", runId: RUN_ID, problemId: null })).toBe(
      `${failed} ${counted} What it did is kept. Try again, and call support if it keeps happening.`,
    );
    const lost = "Another run took the lock. What this run did is kept.";
    expect(result(ended("lost-lock", lost))).toBe(`${lost} ${counted}`);
    expect(both(going, ended("finished", finished)).panel.result).toBeNull();
  });

  it("says one of each in the singular, and nothing of what it didn't do", () => {
    const { card } = both(
      going,
      event({ type: "done", outcome: "stopped", counts: { emailed: 1, read: 1 }, message: "Stopped." }),
    );
    expect(card.result).toBe(
      "Stopped. 1 receipt brought in from email. 1 receipt read. Start it again to do the rest.",
    );
  });

  it("keeps its refusals and its problems, and the other card keeps its own", () => {
    const refused: PanelAction = { type: "refused", message: "No answer.", problemId: "p1" };
    const mine = both({ type: "start-sent", kind: BRING_IN_RUN }, refused);
    expect([mine.card.notice, mine.card.stuck?.problemId, mine.panel.notice, mine.panel.stuck]).toEqual([
      "No answer.",
      "p1",
      null,
      null,
    ]);
    const other = both({ type: "start-sent", kind: "mark-no-receipt" }, refused);
    expect([other.card.notice, other.panel.notice]).toEqual([null, "No answer."]);
    const noStop = both(going, { type: "stop-sent" }, { type: "refused", message: "No answer." });
    expect([noStop.card.notice, noStop.panel.notice]).toEqual(["No answer.", null]);
    const gone = both(going, { type: "run-gone", message: "The app restarted during the run." });
    expect([gone.card.notice, gone.panel.notice]).toEqual(["The app restarted during the run.", null]);
  });

  it("is unavailable with the reason, as Start is, and leaves the notice of a lock that can't be read to the run panel", () => {
    const message = "Settings need fixing: Signer.";
    const { panel, card } = both({ type: "lock", lock: { state: "unavailable", message, problemId: "s1" } });
    expect(card).toMatchObject({ start: { label: RUN, disabled: true, reason: message }, notice: null });
    expect(panel.notice).toBe(message);
    expect(both({ type: "lock", lock: HELD_ELSEWHERE }).card.start).toEqual({
      label: RUN,
      disabled: true,
      reason: BANNER,
    });
  });
});

describe("which run's events to read", () => {
  it("is this app's run once started or found on load, whether it goes or has ended (the stream replays it)", () => {
    expect(panelView(initialPanel).streamRunId).toBeNull();
    expect(panelView(after(started)).streamRunId).toBe(RUN_ID);
    expect(panelView(after(started, done("finished", 0))).streamRunId).toBe(RUN_ID);
  });
});

describe("a run this screen doesn't follow, on another Mac, the command line or another window", () => {
  const lock = (read: LockView): PanelAction => ({ type: "lock", lock: read });
  const ended = (...actions: PanelAction[]) => panelView(after(...actions)).endedElsewhere;

  it("has ended once the lock it held reads free, each one once", () => {
    expect(ended(lock(FREE), lock(HELD_ELSEWHERE), lock(HELD_ELSEWHERE))).toBe(0);
    expect(ended(lock(HELD_ELSEWHERE), lock(FREE), lock(FREE))).toBe(1);
    expect(ended(lock(HELD_ELSEWHERE), lock(FREE), lock(HELD_BY_US), lock(FREE))).toBe(2);
  });

  it("has ended too when the lock couldn't be read between", () => {
    const unavailable: LockView = { state: "unavailable", message: "The tool spreadsheet isn't set up." };
    expect(ended(lock(HELD_ELSEWHERE), lock(unavailable))).toBe(0);
    expect(ended(lock(HELD_ELSEWHERE), lock(unavailable), lock(FREE))).toBe(1);
  });

  it("is never the run it follows, whose own events say when it ends", () => {
    const current: PanelAction = {
      type: "current",
      run: { runId: RUN_ID, what: "Mark rows", state: "running", step: null, outcome: null, message: null },
    };
    expect(ended(started, lock(HELD_BY_US), lock(FREE), done("finished", 1))).toBe(0);
    expect(ended(started, lock(HELD_BY_US), done("finished", 1), lock(FREE))).toBe(0);
    // The lock can say held before the answer that names the run.
    expect(ended(lock(HELD_BY_US), started, done("finished", 1), lock(FREE))).toBe(0);
    expect(ended(lock(HELD_BY_US), current, done("finished", 1), lock(FREE))).toBe(0);
  });

  it("counts when only a refused Start saw it: it ended before the lock was read again", () => {
    const refused: PanelAction = { type: "refused", message: "A run is going on another Mac.", byRun: true };
    expect(ended(lock(FREE), { type: "start-sent" }, refused, lock(FREE), lock(FREE))).toBe(1);
    expect(ended(lock(FREE), { type: "start-sent" }, refused, lock(HELD_ELSEWHERE), lock(FREE))).toBe(1);
    expect(ended(lock(FREE), { type: "start-sent" }, { type: "refused", message: "No." }, lock(FREE))).toBe(0);
    expect(ended(started, refused, done("finished", 1), lock(FREE))).toBe(0);
  });

  it("may come after one it followed", () => {
    expect(ended(started, done("finished", 1), lock(FREE), lock(HELD_ELSEWHERE), lock(FREE))).toBe(1);
  });
});

describe("SseParser: the events stream", () => {
  const block = (e: RunEvent): string => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`;

  it("reads whole events and skips the heartbeat comments", () => {
    const parser = new SseParser();
    const text = block({ type: "step", n: 1, of: 2, name: "Marking (1) January 2026" }) + ": heartbeat\n\n";
    expect(parser.push(text)).toEqual([{ type: "step", n: 1, of: 2, name: "Marking (1) January 2026" }]);
  });

  it("keeps a part-sent event until the rest arrives", () => {
    const parser = new SseParser();
    const text = block({ type: "line", text: "(1) January 2026: 2 rows marked" });
    expect(parser.push(text.slice(0, 20))).toEqual([]);
    expect(parser.push(text.slice(20))).toEqual([{ type: "line", text: "(1) January 2026: 2 rows marked" }]);
  });

  it("reads several events from one chunk, in order", () => {
    const parser = new SseParser();
    const events: RunEvent[] = [{ type: "stopping" }, { type: "done", outcome: "stopped", counts: { marked: 1 } }];
    expect(parser.push(events.map(block).join(""))).toEqual(events);
  });
});
