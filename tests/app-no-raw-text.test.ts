// No error's own text on a screen, in a run's events or in the server's log. Google's client puts the whole address it
// asked for in its message, the spreadsheet's ID included, so such an address is planted in every place the app meets
// Google, one at a time, and everything the app then says is looked through. The text stays in one place: in memory,
// for the error's file that Send to Support keeps on this Mac. In-process on the fakes; made-up data only.

import { afterEach, describe, expect, it, vi } from "vitest";
import type { LockView, Refused, RunView, StuckView } from "../src/app/api";
import { createApp, REQUEST_FAILED } from "../src/app/server/app";
import { MAX_PROBLEMS } from "../src/app/server/problems";
import { singleAction } from "../src/app/server/single-action";
import { UNEXPECTED_ERROR } from "../src/app/server/told";
import { googleDown } from "../src/sandbox/fakes/google-down";
import type { FakePorts } from "../src/sandbox/fakes/ports";
import { FakeAmazonSession } from "../src/sandbox/fakes/amazon-session";
import { FakeReportFiles } from "../src/sandbox/fakes/report-files";
import { FakeSetup } from "../src/sandbox/fakes/setup";
import { cell } from "../src/sandbox/fakes/sheets";
import { PROBLEM_WORDS } from "../src/shared/problem-report/codes";
import { launchFromDataFolder } from "../src/shared/program";
import {
  type Built,
  buildApp,
  demoFakes,
  events,
  FINANCE,
  get,
  JANUARY,
  line,
  post,
  TOOL,
} from "./helpers/app-context";
import { logLine } from "./helpers/log-places";

const PLANTED = "planted-sheet-id-planted-sheet-id";
/** The same address in an error of a kind the app knows, and in one of none. */
const FAILURES: [string, () => Error][] = [
  ["a lost connection", () => googleDown(PLANTED)],
  ["an error of no kind", () => new Error(googleDown(PLANTED).message)],
];

const OFFLINE = PROBLEM_WORDS["google-unreachable"].stuck;

/** Where the app meets Google. Each breaks the fakes there, with this error. */
const PLACES: [string, (built: Built, fail: () => never) => void][] = [
  [
    "everywhere",
    ({ fakes }, fail) => {
      fakes.openSheets = async () => fail();
      fakes.openDrive = async () => fail();
      fakes.whoAmI = async () => fail();
    },
  ],
  ["the tool spreadsheet", ({ fakes }, fail) => breakSheet(fakes, TOOL, fail)],
  ["the finance sheet", ({ fakes }, fail) => breakSheet(fakes, FINANCE, fail)],
  [
    "the lock's tab",
    ({ fakes }, fail) => {
      const sheet = fakes.sheet(TOOL);
      const read = sheet.readCells.bind(sheet);
      sheet.readCells = async (title, range) => (title === "Run lock" ? fail() : read(title, range));
    },
  ],
  ["the signed-in account", ({ fakes }, fail) => void (fakes.whoAmI = async () => fail())],
  ["Drive", ({ fakes }, fail) => void (fakes.openDrive = async () => fail())],
  ["the log's folder", ({ fakes }, fail) => void (fakes.drive.parentOf = async () => fail())],
  ["a write to the finance sheet", ({ fakes }, fail) => void (fakes.sheet(FINANCE).writeCells = async () => fail())],
];

function breakSheet(fakes: FakePorts, id: string, fail: () => never): void {
  const open = fakes.openSheets.bind(fakes);
  fakes.openSheets = async (target) => (target.id === id ? fail() : open(target));
}

const GETS = [
  "/api/setup",
  "/api/lock",
  "/api/runs/current",
  "/api/months",
  "/api/items/none",
  "/api/items/closed?month=2026-01",
  `/api/lines/${encodeURIComponent(`row:${JANUARY}|05.01.2026|440|1`)}`,
  "/api/log",
  "/api/log/runs/none",
  "/api/rules",
  "/api/settings",
  "/api/settings?read=again",
  "/api/amazon",
  "/api/claude/status",
  "/api/about",
  "/api/support",
];

async function ready(): Promise<Built> {
  const built = buildApp({ reportFiles: new FakeReportFiles() });
  await built.fakes.sheet(FINANCE).addMonth(JANUARY, [line("05.01.2026", "Demo Bank", "€4.40", "Bank Fees")]);
  return built;
}

const text = async (res: Response | Promise<Response>): Promise<string> => (await res).text();
const json = async <T>(res: Response | Promise<Response>): Promise<T> => (await (await res).json()) as T;

/** What the app says of a kept problem: its stuck view, and the report on it. */
const aboutProblem = async ({ app }: Built, id: string): Promise<string[]> => [
  await text(get(app, `/api/problems/${id}`)),
  await text(post(app, "/api/problems/report/preview", { problemId: id, words: "" })),
];

describe.each(FAILURES)("%s, with an address in its text", (_what, failure) => {
  it.each(PLACES)("from %s, reaches no answer, event or log line", async (_where, breakIt) => {
    const built = await ready();
    const { app, ctx, served } = built;
    await get(app, "/api/lock"); // Settings read well once, as they have when a connection drops.
    breakIt(built, () => {
      throw failure();
    });

    const said: string[] = [];
    for (const path of GETS) said.push(await text(get(app, path)));
    const started = await text(post(app, "/api/runs", { kind: "mark-no-receipt" }));
    said.push(started);
    const { runId } = JSON.parse(started) as { runId?: string };
    if (runId !== undefined) said.push(JSON.stringify(await events(app, runId)));
    for (const path of GETS) said.push(await text(get(app, path)));
    // Every problem kept: its stuck view, and the report on it.
    const { problems } = ctx.problems as unknown as { problems: { id: string; raw?: string }[] };
    for (const { id } of problems) said.push(...(await aboutProblem(built, id)));

    expect([...said, ...served].filter((s) => s.includes("planted") || s.includes("googleapis"))).toEqual([]);
    // The plant did reach the app: the one place that keeps it is the problem's own.
    expect(problems.some((p) => p.raw?.includes(PLANTED))).toBe(true);
  });

  it("from any read of the log, reaches no answer, stuck view, report or log line, and only the problem keeps it", async () => {
    const built = await ready();
    built.fakes.drive.parentOf = () => Promise.reject(failure());
    const said: string[] = [];
    for (const path of ["/api/log", "/api/log?before=none", "/api/log/runs/none"]) {
      const answer = await text(get(built.app, path));
      said.push(answer, ...(await aboutProblem(built, (JSON.parse(answer) as Refused).problemId!)));
    }
    expect(built.served).toHaveLength(3);
    expect([...said, ...built.served].join("\n")).not.toMatch(/planted|googleapis/);
    expect(built.ctx.problems.latest()).toMatchObject({ source: "log", raw: expect.stringContaining(PLANTED) });
  });

  it("from an Amazon window that didn't open, reaches no answer, stuck view, report or log line", async () => {
    const built = await ready();
    const session = new FakeAmazonSession({ profile: "none" });
    session.openFails = failure();
    built.fakes.amazonSession = session;
    const answer = await text(post(built.app, "/api/amazon/sign-in"));
    const { problemId } = JSON.parse(answer) as Refused;
    const said = [answer, ...(await aboutProblem(built, problemId!)), await text(get(built.app, "/api/amazon"))];

    expect(built.served).toHaveLength(1);
    expect([...said, ...built.served].join("\n")).not.toMatch(/planted|googleapis|ENOTFOUND sheets/);
    // Even the problem keeps the text without its address.
    const { raw } = built.ctx.problems.get(problemId!)!;
    expect(raw).toContain("request to (address) failed");
    expect(raw).not.toContain(PLANTED);
  });

  it("from a single action's check, or from a change that finds the lock unread, reaches no answer or log line", async () => {
    const built = await ready();
    const action = {
      why: "Demo",
      click: "Setting a Category or Tag" as const,
      check: async () => {
        throw failure();
      },
      write: async () => undefined,
    };
    const failed = await singleAction(built.ctx, action);
    breakSheet(built.fakes, TOOL, () => {
      throw failure();
    });
    const refused = await singleAction(built.ctx, action);

    expect([failed.status, refused.status]).toEqual([502, 422]);
    expect(JSON.stringify([failed, refused, built.served])).not.toMatch(/planted|googleapis/);
  });

  it("from first run, reaches no answer or log line", async () => {
    const { fakes } = demoFakes();
    const setup = new FakeSetup({ token: true, found: [] });
    const served: string[] = [];
    const { app } = buildApp({
      program: launchFromDataFolder(null),
      ports: () => fakes,
      setup: { ports: setup, data: setup },
      log: (l) => void served.push(l),
    });
    fakes.openSheets = () => Promise.reject(failure());
    setup.findToolSpreadsheets = () => Promise.reject(failure());
    const said = [
      await text(get(app, "/api/setup/tool-spreadsheets")),
      await text(post(app, "/api/setup/tool-spreadsheet", { id: TOOL })),
    ];
    setup.checkSignIn = () => Promise.reject(failure());
    said.push(await text(get(app, "/api/setup")));

    expect(served).toHaveLength(2);
    expect([...said, ...served].join("\n")).not.toMatch(/planted|googleapis/);
  });

  it("from Sign In Now's run, reaches neither Amazon's view nor the log", async () => {
    const built = await ready();
    const session = new FakeAmazonSession({ profile: "none" });
    session.scripts = [{ landed: "ok", cookies: { status: "persistent", lastsUntil: null } }] as never;
    built.fakes.amazonSession = session;
    const { startPending } = (
      built.ctx.amazon as unknown as { opts: { startPending: (k: string) => Promise<Refused> } }
    ).opts;
    built.fakes.whoAmI = () => Promise.reject(failure());
    const refused = await startPending("mark-no-receipt");
    breakSheet(built.fakes, TOOL, () => {
      throw failure();
    });
    const unread = await startPending("mark-no-receipt");

    for (const { problemId } of [refused, unread]) expect(built.ctx.problems.get(problemId!)?.raw).toContain(PLANTED);
    expect(JSON.stringify([refused, unread, built.served])).not.toMatch(/planted|googleapis/);
  });
});

describe("what is said instead", () => {
  it("a run without parameters: the step, the plain words and the rows, and the problem keeps the error's text", async () => {
    const built = await ready();
    const { app, fakes, ctx } = built;
    await fakes.sheet(FINANCE).addMonth("(2) February 2026", [line("05.02.2026", "Demo Bank", "€4.40", "Bank Fees")]);
    const run = async (failure: Error) => {
      const sheet = fakes.sheet(FINANCE);
      const read = sheet.readCells.bind(sheet);
      sheet.readCells = async (title, range) => {
        if (title.startsWith("(2)")) throw failure;
        return read(title, range);
      };
      const { runId } = await json<{ runId: string }>(post(app, "/api/runs", { kind: "mark-no-receipt" }));
      const done = (await events(app, runId)).at(-1);
      sheet.readCells = read;
      return done;
    };

    expect(await run(googleDown(PLANTED))).toEqual({
      type: "done",
      outcome: "failed",
      counts: { marked: 1 },
      message: `Step 2 of 2 failed: ${OFFLINE}`,
    });
    const { problemId } = await json<RunView>(get(app, "/api/runs/current"));
    expect(ctx.problems.get(problemId!)?.raw).toContain(PLANTED);
    expect(await run(new Error("x"))).toMatchObject({ message: `Step 2 of 2 failed: ${UNEXPECTED_ERROR}` });
  });

  it("a refused start: the problem's words, and the log has its code and ID", async () => {
    const { app, fakes, served } = await ready();
    fakes.whoAmI = () => Promise.reject(googleDown(PLANTED));
    const { error, problemId } = await json<Refused>(post(app, "/api/runs", { kind: "mark-no-receipt" }));
    expect(error).toBe(OFFLINE);
    expect(served).toEqual([
      expect.stringMatching(logLine(`POST /api/runs: google-unreachable \\(problem ${problemId}\\) Error ENOTFOUND`)),
    ]);
  });

  it("a start another run refuses is in the log without that run's person", async () => {
    const { app, fakes, served } = await ready();
    fakes.sheet(TOOL).tab("Run lock").grid[1] = [
      "20261102-095500-cccccc",
      "Support S (support@example.org)",
      "CLI fill-categories",
      "Fill categories",
      fakes.now().toISOString(),
      fakes.now().toISOString(),
      "1 of 1: Fill categories",
      "Support-Mac#sssstttt:101",
    ].map((t) => cell(t));
    expect((await post(app, "/api/runs", { kind: "mark-no-receipt" })).status).toBe(409);
    expect(served.join()).not.toMatch(/Support S|@/);
  });

  it("a request that fails where no route foresaw it: one plain sentence, and nothing is printed", async () => {
    const printed = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const served: string[] = [];
    const { opts } = (await ready()).ctx;
    const ports = () => {
      throw googleDown(PLANTED);
    };
    const res = await get(createApp({ ...opts, ports, log: (l) => void served.push(l) }), "/api/months");
    expect([res.status, await res.json()]).toEqual([500, { error: REQUEST_FAILED }]);
    expect(served.at(-1)).toMatch(logLine("A request failed: google-unreachable Error ENOTFOUND"));
    expect(served.join()).not.toMatch(/planted|googleapis/);
    expect(printed).not.toHaveBeenCalled();
    printed.mockRestore();
  });
});

describe("a connection that drops before anyone clicks Start", () => {
  const lockNow = async (built: Built) => json<LockView & { problemId?: string }>(get(built.app, "/api/lock"));

  it("gives the lock's notice in plain words with its problem, under one ID while it lasts", async () => {
    const built = await ready();
    expect(await lockNow(built)).toEqual({ state: "free" });
    breakSheet(built.fakes, TOOL, () => {
      throw googleDown(PLANTED);
    });

    const lock = await lockNow(built);

    expect(lock).toEqual({ state: "unavailable", message: OFFLINE, problemId: expect.any(String) });
    const { problemId } = lock;
    expect(await json<StuckView>(get(built.app, `/api/problems/${problemId}`))).toEqual({
      problemId,
      sameAs: problemId,
      title: "Runs can't start",
      stuck: OFFLINE,
      kept: "Nothing was changed.",
      works: [PROBLEM_WORDS["google-unreachable"].works],
      canStartAgain: true,
    });
    // The months take turns with it, and neither fills the list or gets a new ID.
    breakSheet(built.fakes, FINANCE, () => {
      throw googleDown(PLANTED);
    });
    const months = (await json<Refused>(get(built.app, "/api/months"))).problemId;
    for (let i = 0; i < MAX_PROBLEMS; i++) {
      expect((await lockNow(built)).problemId).toBe(problemId);
      expect((await json<Refused>(get(built.app, "/api/months"))).problemId).toBe(months);
    }
    expect(months).not.toBe(problemId);
  });

  it("keeps a run's problem through an hour of such reads", async () => {
    const built = await ready();
    breakSheet(built.fakes, FINANCE, () => {
      throw googleDown(PLANTED);
    });
    const { problemId } = await json<Refused>(post(built.app, "/api/runs", { kind: "mark-no-receipt" }));
    breakSheet(built.fakes, TOOL, () => {
      throw googleDown(PLANTED);
    });
    // The admin tries Amazon in between, and its window doesn't open: another failure, not the run's.
    const session = new FakeAmazonSession();
    session.openFails = new Error("Executable doesn't exist");
    built.fakes.amazonSession = session;
    expect((await post(built.app, "/api/amazon/sign-in")).status).toBe(502);
    for (let i = 0; i < 3 * MAX_PROBLEMS; i++) await get(built.app, i % 2 ? "/api/months" : "/api/lock");
    expect((await get(built.app, `/api/problems/${problemId}`)).status).toBe(200);
    // What the page opens on after a reload: the run the admin asked for, not the reads that met the same after it. Each
    // of those names the run's too, the log's on its own page included.
    expect((await json<{ problemId: string }>(get(built.app, "/api/support"))).problemId).toBe(problemId);
    built.fakes.drive.parentOf = () => Promise.reject(googleDown(PLANTED));
    for (const path of ["/api/months", "/api/lock", "/api/log"]) {
      const { problemId: read } = await json<Refused>(get(built.app, path));
      const view = await json<StuckView>(get(built.app, `/api/problems/${read}`));
      expect([path, view.problemId, view.sameAs]).toEqual([path, read, problemId]);
    }
  });

  it.each([
    [
      "no Run lock tab",
      "tool-not-set-up",
      ({ fakes }: Built) => {
        const sheet = fakes.sheet(TOOL);
        sheet.tabs = sheet.tabs.filter((t) => t.title !== "Run lock");
      },
    ],
    [
      "no Settings tab",
      "tool-not-set-up",
      ({ fakes }: Built) => {
        const sheet = fakes.sheet(TOOL);
        sheet.tabs = sheet.tabs.filter((t) => t.title !== "Settings");
      },
    ],
    [
      "a setting to fix",
      "settings-need-fixing",
      ({ fakes }: Built) => {
        const { grid } = fakes.sheet(TOOL).tab("Settings");
        grid.find((r) => r[0]!.text === "Signer")![1] = cell("");
      },
    ],
    [
      "an error of no kind",
      "tool-unread",
      ({ fakes }: Built) =>
        breakSheet(fakes, TOOL, () => {
          throw new Error("x");
        }),
    ],
  ] as const)("names a problem for %s too: %s", async (_what, code, breakIt) => {
    const built = await ready();
    breakIt(built);
    const { state, problemId } = await lockNow(built);
    expect(state).toBe("unavailable");
    expect(built.ctx.problems.get(problemId!)).toMatchObject({ code, source: "settings" });
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});
