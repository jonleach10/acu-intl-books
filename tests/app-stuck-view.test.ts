// The stuck panel through its pure view model: the order it says things in, when Report a Problem is what to do next, and
// that every problem code has words that fit where it was met. Made-up problems only.

import { describe, expect, it } from "vitest";
import type { StuckView } from "../src/app/api";
import { type AppProblem, stuckView } from "../src/app/server/problems";
import {
  amazonProblem,
  bothCards,
  metProblem,
  monthsProblem,
  type OtherPanel,
  showsBeside,
  type StuckAnswer,
  stuckPanelView,
} from "../src/app/web/stuck-view";
import { PROBLEM_CODES, type ProblemCode } from "../src/shared/problem-report/codes";

const VIEW: StuckView = {
  problemId: "p 1",
  sameAs: "p 1",
  title: "Mark rows that need no receipt stopped",
  stuck: "A tab's columns aren't where the app expects them.",
  kept: "What the run did is kept: marked 4.",
  works: ["Other months and screens still work."],
  canStartAgain: false,
};
const panel = (over: Partial<StuckView> = {}, opts?: { retry?: boolean }) =>
  stuckPanelView({ state: "shown", view: { ...VIEW, ...over } }, opts);

describe("the stuck panel", () => {
  it("says what is stuck, then what was done is kept, then what still works, then the way to support", () => {
    expect(panel()).toEqual({
      title: VIEW.title,
      stuck: VIEW.stuck,
      blocks: [
        { heading: "What Was Done", sentences: [VIEW.kept] },
        { heading: "What Still Works", sentences: VIEW.works },
      ],
      report: { label: "Report a Problem", address: "/report-a-problem?problem=p%201", primary: true },
    });
  });

  it("makes Report a Problem the first thing to do only when trying again won't help", () => {
    expect(panel({ canStartAgain: false }).report.primary).toBe(true);
    expect(panel({ canStartAgain: true }).report.primary).toBe(false);
    // The months screen has Read Again.
    expect(panel({ canStartAgain: false }, { retry: true }).report.primary).toBe(false);
  });

  it("doesn't repeat what the notice right above it says, alone or among other words, and else says what is stuck", () => {
    const answer = { state: "shown", view: VIEW } as const;
    for (const said of [VIEW.stuck, `Step 2 of 2 failed: ${VIEW.stuck}`, `${VIEW.stuck} Couldn't check the file.`])
      expect(stuckPanelView(answer, { said })).toMatchObject({ title: VIEW.title, stuck: null });
    for (const said of [null, "Couldn't check the file."])
      expect(stuckPanelView(answer, { said }).stuck).toBe(VIEW.stuck);
  });

  it("still leads to support when the server can't say what is stuck", () => {
    const gone = { state: "failed", status: 404, message: "That problem isn't known any more." } as const;
    expect(stuckPanelView(gone)).toEqual({
      title: null,
      stuck: "That problem isn't known any more.",
      blocks: [],
      report: { label: "Report a Problem", address: "/report-a-problem", primary: false },
    });
    // Under a run's result, what it did is still kept, and still said.
    expect(stuckPanelView(gone, { kept: "What the run did is kept." }).blocks).toEqual([
      { heading: "What Was Done", sentences: ["What the run did is kept."] },
    ]);
  });

  const run = (problemId: string | null, over: { settled?: boolean; unavailable?: string } = {}) => ({
    stuck: problemId === null ? null : { problemId },
    unavailable: over.unavailable ?? null,
    settled: over.settled ?? true,
  });

  it("shows a page Amazon showed during a run once, under the run, and waits until the run's problem is known", () => {
    expect(amazonProblem("p1", run(null)).problemId).toBe("p1");
    expect(amazonProblem("p1", run("p2")).problemId).toBe("p1");
    expect(amazonProblem("p1", run("p1")).problemId).toBeNull();
    expect(amazonProblem(null, run("p1")).problemId).toBeNull();
    expect(amazonProblem("p1", run(null, { settled: false })).problemId).toBeNull();
  });

  it.each([
    ["Amazon's notice", amazonProblem],
    ["the months", monthsProblem],
  ])("under %s comes after the run panel's, and waits for an ended run's too", (_what, problem) => {
    expect(problem("x1", run("p1"))).toEqual({ problemId: "x1", besides: ["p1", null] });
    expect(problem("x1", run(null, { unavailable: "s1" }))).toEqual({ problemId: "x1", besides: [null, "s1"] });
    expect(problem("x1", run(null, { settled: false })).problemId).toBeNull();
  });

  it("comes after both cards' on the Months page, whichever of them ran", () => {
    const [none, ended] = [run(null, { unavailable: "s1" }), run("p1")];
    expect(monthsProblem("x1", bothCards(ended, none))).toEqual({ problemId: "x1", besides: ["p1", "s1"] });
    expect(monthsProblem("x1", bothCards(run(null), ended))).toEqual({ problemId: "x1", besides: ["p1", null] });
    for (const cards of [
      bothCards(run(null, { settled: false }), none),
      bothCards(run(null), run(null, { settled: false })),
    ])
      expect(monthsProblem("x1", cards).problemId).toBeNull();
    // A refused start on the one card and a failed run on the other: it comes after both.
    expect(monthsProblem("x1", bothCards(run("p2"), run("p1"))).besides).toEqual(["p2", "p1"]);
    expect(amazonProblem("p1", bothCards(run("p2"), run("p1"))).besides).toEqual(["p2", "p1"]);
  });

  it("leaves the sidebar on the run's problem when it shows for the same one again, and else on its own", () => {
    const answer = (sameAs: string): StuckAnswer => ({ state: "shown", view: { ...VIEW, problemId: "log", sameAs } });
    expect(metProblem(answer("run"))).toBe("run");
    expect(metProblem(answer("log"))).toBe("log");
    expect(metProblem({ state: "failed", status: 404, message: "Gone." })).toBeNull();
    expect(metProblem(null)).toBeNull();
  });
});

describe("one failure, one panel", () => {
  const answer = (stuck: string): StuckAnswer => ({ state: "shown", view: { ...VIEW, stuck } });
  const offline = answer("The app couldn't reach Google.");
  const moved = answer("A tab's columns moved.");
  const failed: StuckAnswer = { state: "failed", status: 404, message: "Gone." };

  it.each<[string, boolean, OtherPanel[]]>([
    ["with no other panel", true, [{ problemId: null, answer: null }]],
    ["for another reason than the other panel's", true, [{ problemId: "p1", answer: moved }]],
    ["for the same reason", false, [{ problemId: "p1", answer: offline }]],
    [
      "for the same reason as the second of two",
      false,
      [
        { problemId: "p1", answer: moved },
        { problemId: "p2", answer: offline },
      ],
    ],
    ["until the other's reason is known", false, [{ problemId: "p1", answer: null }]],
    ["when nobody can say what the other's reason is", true, [{ problemId: "p1", answer: failed }]],
  ])("a second one, %s: shows %s", (_what, shows, others) => {
    expect(showsBeside(offline, others)).toBe(shows);
  });
});

describe("each stuck view the server gives", () => {
  const at = new Date("2026-11-02T09:00:00.000Z");
  const problem = (over: Partial<AppProblem> & Pick<AppProblem, "code" | "source">): StuckView =>
    stuckView({ id: "p1", at, ...over });
  const run = { id: null, what: "Mark rows", step: null, outcome: "failed", counts: { marked: 4 } } as const;

  const CASES: [string, StuckView, { title: string; kept: string; primary: boolean }][] = [
    [
      "a failed run",
      problem({ code: "step-failed", source: "run", run }),
      {
        title: "Mark rows stopped",
        kept: "What the run did is kept: marked 4. Starting it again won't write anything twice.",
        primary: false,
      },
    ],
    [
      "a run that lost its lock",
      problem({ code: "lock-lost", source: "run", run: { ...run, outcome: "lost-lock", counts: {} } }),
      {
        title: "Mark rows stopped",
        kept: "What the run did is kept. Starting it again won't write anything twice.",
        primary: false,
      },
    ],
    [
      "a moved column, which starting again won't mend",
      problem({ code: "sheet-layout", source: "run", run }),
      {
        title: "Mark rows stopped",
        kept: "What the run did is kept: marked 4. Starting it again won't write anything twice.",
        primary: true,
      },
    ],
    [
      "a start that failed",
      problem({ code: "start-failed", source: "start", run: { ...run, outcome: null, counts: {} } }),
      { title: "Mark rows didn't start", kept: "The run didn't start, so nothing was changed.", primary: false },
    ],
    [
      "a finished run with rows left",
      problem({ code: "amazon-invoices-unreadable", source: "run", run: { ...run, outcome: "finished" } }),
      {
        title: "Mark rows finished, but some rows wait",
        kept: "What the run did is kept: marked 4.",
        primary: true,
      },
    ],
    [
      "a run lost to a restart",
      problem({ code: "app-restarted", source: "restart" }),
      {
        title: "The run stopped",
        kept: "What the run did before the restart is kept. Starting it again won't write anything twice.",
        primary: false,
      },
    ],
    [
      "Amazon's unknown page",
      problem({ code: "amazon-unexpected-page", source: "amazon" }),
      { title: "Amazon sign-in stopped", kept: "Nothing was changed.", primary: true },
    ],
    [
      "an Amazon window that didn't open, whose notice says to try again",
      problem({ code: "amazon-window-failed", source: "amazon" }),
      { title: "Amazon sign-in didn't start", kept: "Nothing was changed.", primary: false },
    ],
    [
      "a log that can't be read",
      problem({ code: "log-unread", source: "log" }),
      // Not "Nothing was changed.": the panel can be in the line of a run that changed something.
      {
        title: "The log couldn't be read",
        kept: "The app was only reading, so nothing was changed.",
        primary: true,
      },
    ],
    [
      "Settings to fix",
      problem({ code: "settings-need-fixing", source: "settings", settingNames: ["Signer"] }),
      { title: "Runs can't start", kept: "Nothing was changed.", primary: true },
    ],
    [
      "no connection before anyone clicked Start, which the app tries again itself",
      problem({ code: "google-unreachable", source: "settings" }),
      { title: "Runs can't start", kept: "Nothing was changed.", primary: false },
    ],
  ];

  it.each(CASES)("%s", (_what, view, { title, kept, primary }) => {
    const shown = stuckPanelView({ state: "shown", view });
    expect([shown.title, shown.blocks[0]!.sentences, shown.report.primary]).toEqual([title, [kept], primary]);
    expect(shown.blocks[1]!.sentences).toEqual(view.works);
  });

  // What a read of the months or the log can meet: Google's refusals, a moved column (the lock's, for the log), and
  // anything else. And for the log a drive that isn't the tool spreadsheet's.
  const GOOGLES: ProblemCode[] = [
    "google-signed-out",
    "google-no-access",
    "google-busy",
    "google-unreachable",
    "sheet-layout",
  ];
  const words = (view: StuckView) => [view.title, view.stuck, view.kept, ...view.works].join(" ");

  it.each<[string, AppProblem["source"], ProblemCode[], boolean]>([
    ["the months", "months", [...GOOGLES, "read-failed"], false],
    ["the log", "log", [...GOOGLES, "settings-need-fixing", "log-unread"], false],
    ["Amazon's window", "amazon", ["amazon-window-failed", "amazon-unreachable"], true],
  ])("%s, no step of a run: nothing says a run failed or to start one", (_what, source, codes, again) => {
    for (const code of codes) {
      const view = problem({ code, source });
      expect([code, words(view)]).toEqual([code, expect.not.stringMatching(/\bruns?\b/i)]);
      expect([code, view.canStartAgain]).toEqual([code, again]);
    }
  });

  it("a log that can't be read says nothing of the finance sheet not working, which may be fine", () => {
    for (const code of ["sheet-layout", "settings-need-fixing", "log-unread"] as const)
      expect([code, problem({ code, source: "log" }).works]).toEqual([
        code,
        ["Screens that don't need the log still work."],
      ]);
    // The setting is named, as wherever Settings need fixing.
    const drive = problem({ code: "settings-need-fixing", source: "log", settingNames: ["Shared drive"] });
    expect(drive.stuck).toBe("Settings need fixing: Shared drive.");
  });

  it("Amazon's window: everything but Amazon still works", () => {
    const view = problem({ code: "amazon-window-failed", source: "amazon" });
    expect([view.stuck, view.works]).toEqual([
      "The app couldn't open the Amazon window.",
      ["Everything but the Amazon rows still works."],
    ]);
  });

  it("Amazon that can't be reached: never that anything else still works, which it may not without internet", () => {
    const view = problem({ code: "amazon-unreachable", source: "amazon" });
    expect(view.title).toBe("Amazon sign-in didn't start");
    expect(view.works.join(" ")).toContain("Check the internet connection, then try again.");
    expect(view.works.join(" ")).not.toMatch(/still works?/);
  });

  it("no word says that something works which doesn't, where no month shows or nothing can start", () => {
    for (const source of ["months", "settings", "start", "run"] as const) {
      // One moved column stops the read of every month, and a busy Google stops all of the app's reads.
      const [moved] = problem({ code: "sheet-layout", source, run }).works;
      const [busy] = problem({ code: "google-busy", source, run }).works;
      expect([source, moved]).toEqual([source, "Screens that don't need the finance sheet still work."]);
      expect([source, busy]).toEqual([source, expect.not.stringMatching(/still works?/)]);
    }
    // A read of the months writes nothing.
    expect(problem({ code: "sheet-layout", source: "months" }).stuck).not.toMatch(/write/);
  });

  it("every problem says in whole sentences what is stuck, what is kept and what still works", () => {
    for (const code of PROBLEM_CODES) {
      const { stuck, kept, works } = problem({ code, source: "run", run });
      for (const sentence of [stuck, kept, ...works])
        expect([code, sentence]).toEqual([code, expect.stringMatching(/^[A-Z].*\.$/)]);
    }
  });
});
