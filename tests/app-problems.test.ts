// Seam 1 (#77, 77a): the stuck views and Report a Problem through the app's HTTP API, in-process on the fake ports. A run that
// fails or loses its lock, Settings that need fixing, a start that can't take the lock and a page Amazon showed that
// the app doesn't know each keep a problem; its stuck view says what is stuck in plain words, and the problem report's
// preview holds only what the gate lets through, and writes nothing. Test-only kinds of run stand in for a step that
// meets a moved header or notes unreadable invoices. Synthetic data: demo people, Macs, IDs and DE00 IBANs.

import { afterEach, describe, expect, it, vi } from "vitest";
import type { AmazonView, Refused, ReportPreview, RunView, StuckView, SupportView } from "../src/app/api";
import { createApp, type AppOptions } from "../src/app/server/app";
import { memoryAssets } from "../src/app/server/assets";
import {
  AppProblems,
  denyList,
  type KeptReport,
  MAX_PREVIEWS,
  LOG_WAITS_MS,
  MAX_PROBLEMS,
  NOTHING_TO_REPORT,
  PREVIEW_MS,
  PROBLEM_GONE,
  previewReport,
  REPORT_UNSAFE,
  settingNamesIn,
  stuckView,
} from "../src/app/server/problems";
import { PREVIEW_BODY, WAIT_FOR_ACCOUNT_MS } from "../src/app/server/routes/problems";
import { SETTINGS_WAIT_MS } from "../src/app/server/routes/settings";
import { RUN_GONE, RUN_KINDS, type RunKinds } from "../src/app/server/runs";
import { FakeAmazonSession } from "../src/sandbox/fakes/amazon-session";
import { fakePorts, type FakePorts } from "../src/sandbox/fakes/ports";
import { cell, headerRow, type FakeSheets } from "../src/sandbox/fakes/sheets";
import { parseConfig } from "../src/shared/config";
import { AuthError } from "../src/shared/google-errors";
import { PROBLEM_WORDS } from "../src/shared/problem-report/codes";
import { checkReport, WORDS_REFUSED } from "../src/shared/problem-report/gate";
import { parseRunId } from "../src/shared/problem-report/report";
import { type Program, programFromConfig } from "../src/shared/program";
import { RUN_LOCK_HEADERS, RUN_LOCK_TAB } from "../src/shared/run-lock/record";
import { HeaderNotFoundError, type CellInfo } from "../src/shared/sheet-cells";
import { fillSettings } from "./helpers/settings";

const PORT = 4321;
const TOKEN = "made-at-launch-for-this-test";
const HOST = `127.0.0.1:${PORT}`;
const ORIGIN = `http://127.0.0.1:${PORT}`;
const FINANCE = "demo-test-copy";
const TOOL = "demo-tool-test";
const IBAN = "DE00 1234 5678 9012 3456 78";

const PROGRAM: Program = programFromConfig(
  parseConfig({
    spreadsheetId: "demo-finance-sheet",
    testSpreadsheetId: FINANCE,
    testToolSpreadsheetId: TOOL,
    sharedDriveName: "Demo drive",
    testDriveFolder: "Demo test",
    yearFolderTemplate: "{year} Demo Finances",
    monthFolderTemplate: "({n}) {month} {year} Receipts",
    vendorName: "Amazon",
    reportsDir: "/demo/reports",
  }),
);

const MARK = "Mark rows that need no receipt";

/** The run's fakes, for the test-only kinds' steps. */
let current: FakePorts | null = null;

/** Test-only kinds of run: a moved header, wrapped as the gap export wraps it, notes, and another run taking over. */
const KINDS: RunKinds = {
  ...RUN_KINDS,
  "demo-moved-header": {
    what: "Read the demo months",
    usesAmazon: false,
    steps: async () => [
      { name: "Before", run: async (ctx) => ctx.count("read", 1) },
      {
        name: "Header",
        run: async () => {
          const moved = new HeaderNotFoundError(`No header row with Date in ${FINANCE}'s first 10 rows`);
          throw new Error(`(2) February 2026: ${moved.message}`, { cause: moved });
        },
      },
    ],
    finished: () => "Read the demo months",
  },
  "demo-notes": {
    what: "Get the demo invoices",
    usesAmazon: false,
    steps: async () => [
      {
        name: "Invoices",
        run: async (ctx) => {
          ctx.count("filed", 3);
          ctx.note("amazon-invoices-unreadable", 1);
          ctx.note("amazon-invoices-unreadable", 1);
        },
      },
    ],
    finished: () => "Got the demo invoices",
  },
  "demo-taken-over": {
    what: "Hand the lock over",
    usesAmazon: false,
    steps: async () => [
      {
        name: "First",
        run: async (ctx) => {
          ctx.count("read", 2);
          plantSupport(current!);
        },
      },
      { name: "Second", run: async () => {} },
    ],
    finished: () => "Handed over",
  },
  "demo-secret-error": {
    what: "Fail with a secret",
    usesAmazon: false,
    steps: async () => [
      {
        name: "Secret",
        run: async () => {
          throw new Error(`Couldn't write ${FINANCE} for support@example.org: ${IBAN}, €12.34`);
        },
      },
    ],
    finished: () => "Failed",
  },
};

interface BuildOptions extends Partial<AppOptions> {
  settings?: Record<string, string>;
  lockTab?: boolean;
  session?: FakeAmazonSession;
}

function build(opts: BuildOptions = {}) {
  const session = opts.session ?? new FakeAmazonSession({ profile: "none" });
  const fakes = fakePorts(PROGRAM, { now: new Date("2026-11-02T09:00:00.000Z"), amazonSession: session });
  current = fakes;
  if (opts.lockTab !== false) void fakes.sheet(TOOL).addTab(RUN_LOCK_TAB, [headerRow([...RUN_LOCK_HEADERS])]);
  const toolFolder = fakes.drive.addPath(["2026 Demo Finances", "Demo test", "Demo tool (test copy)"]);
  fakes.drive.placeSpreadsheet(toolFolder, TOOL, "Demo tool (test copy) – settings and state");
  void fillSettings(fakes, TOOL, PROGRAM, opts.settings);
  const logged: string[] = [];
  const app = createApp({
    token: TOKEN,
    workFolder: "/demo/downloads",
    port: PORT,
    person: { name: "the admin" },
    program: PROGRAM,
    ports: () => fakes,
    production: false,
    screens: memoryAssets({ "index.html": "<div id=root></div>" }),
    log: (l) => void logged.push(l),
    thisMac: { host: "Admin-Mac#aaaabbbb", pid: 4242, processAlive: () => false },
    runKinds: KINDS,
    ...opts,
  });
  return { app, fakes, logged, session, toolFolder };
}

type App = ReturnType<typeof createApp>;

function get(app: App, path: string): Promise<Response> {
  return Promise.resolve(app.request(path, { headers: { host: HOST, cookie: `books-token=${TOKEN}` } }));
}

function post(app: App, path: string, body: unknown = {}): Promise<Response> {
  return Promise.resolve(
    app.request(path, {
      method: "POST",
      headers: { host: HOST, cookie: `books-token=${TOKEN}`, origin: ORIGIN, "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  );
}

async function json<T>(res: Response | Promise<Response>): Promise<T> {
  return (await (await res).json()) as T;
}

/** Starts a run and reads its events to the end; gives its run ID. */
async function runToEnd(app: App, kind: string): Promise<string> {
  const res = await post(app, "/api/runs", { kind });
  if (res.status !== 202) throw new Error(`start answered ${res.status}: ${await res.text()}`);
  const { runId } = (await res.json()) as { runId: string };
  await (await get(app, `/api/runs/${runId}/events`)).text();
  return runId;
}

async function currentRun(app: App): Promise<RunView> {
  return json<RunView>(get(app, "/api/runs/current"));
}

async function stuck(app: App, problemId: string): Promise<StuckView> {
  const res = await get(app, `/api/problems/${problemId}`);
  expect(res.status).toBe(200);
  return (await res.json()) as StuckView;
}

async function preview(app: App, problemId: string | null, words?: string): Promise<Response> {
  return post(app, "/api/problems/report/preview", words === undefined ? { problemId } : { problemId, words });
}

async function previewText(app: App, problemId: string | null, words?: string): Promise<ReportPreview> {
  const res = await preview(app, problemId, words);
  expect(res.status).toBe(200);
  return (await res.json()) as ReportPreview;
}

function line(date: string, vendor: string, amount: string, category = ""): CellInfo[] {
  return [cell(date), cell(vendor), cell(amount), cell(category), cell(""), cell("")];
}

async function twoMonths(sheet: FakeSheets): Promise<void> {
  await sheet.addMonth("(1) January 2026", [
    line("05.01.2026", "Demo Bank", "€4.40", "Bank Fees"),
    line("06.01.2026", "Fiktiv Books", "€13.00"),
  ]);
  await sheet.addMonth("(2) February 2026", [line("05.02.2026", "Demo Bank", "€4.40", "Bank Fees")]);
}

/** Support's command-line run, refreshed a minute ago, from another Mac. */
function plantSupport(fakes: FakePorts): void {
  fakes.sheet(TOOL).tab(RUN_LOCK_TAB).grid[1] = [
    "20261102-095500-cccccc",
    "Support S (support@example.org)",
    "CLI fill-categories",
    "Fill categories",
    "2026-11-02T09:55:00+00:00",
    "2026-11-02T08:59:00.000Z",
    "1 of 1: Fill categories",
    "Support-Mac#sssstttt:101",
  ].map((t) => cell(t));
}

/** Every write the fakes saw: sheets, Drive files and uploads. */
function writes(fakes: FakePorts): number[] {
  return [
    fakes.spreadsheets.journal.length,
    fakes.drive.files.length,
    fakes.drive.uploads.length,
    fakes.drive.moves.length,
  ];
}

describe("a run that fails keeps a problem (#77, story 120)", () => {
  it("gives the run's problemId, and its stuck view says what is stuck, what is kept and what works", async () => {
    const { app, fakes } = build();
    await twoMonths(fakes.sheet(FINANCE));
    fakes.sheet(FINANCE).throwOnTab = "(2) February 2026";

    await runToEnd(app, "mark-no-receipt");
    const run = await currentRun(app);

    expect(run).toMatchObject({ outcome: "failed", problemId: expect.any(String) });
    expect(await stuck(app, run.problemId!)).toEqual({
      problemId: run.problemId,
      sameAs: run.problemId,
      title: `${MARK} stopped`,
      stuck: PROBLEM_WORDS["step-failed"].stuck,
      kept: "What the run did is kept: marked 1. Starting it again won't write anything twice.",
      works: [PROBLEM_WORDS["step-failed"].works],
      canStartAgain: true,
    });
    expect((await json<SupportView>(get(app, "/api/support"))).problemId).toBe(run.problemId);
  });

  it("names a moved header as the sheet's layout, through the error that wraps it (Q10 (a))", async () => {
    const { app } = build();
    await runToEnd(app, "demo-moved-header");
    const { problemId } = await currentRun(app);

    const view = await stuck(app, problemId!);
    const report = await previewText(app, problemId!);

    expect(view).toMatchObject({ stuck: PROBLEM_WORDS["sheet-layout"].stuck, canStartAgain: false });
    expect(report.text).toContain("Error: HeaderNotFoundError\n");
    expect(report.text).toContain("Where: Read the demo months, step 2 of 2\n");
    expect(report.text).not.toContain(FINANCE);
  });

  it("keeps a step's notes, added up, on a run that finishes (Q9 (a))", async () => {
    const { app } = build();
    await runToEnd(app, "demo-notes");
    const run = await currentRun(app);

    expect(run).toMatchObject({ outcome: "finished", problemId: expect.any(String) });
    expect(await stuck(app, run.problemId!)).toMatchObject({
      title: "Get the demo invoices finished, but some rows wait",
      stuck: PROBLEM_WORDS["amazon-invoices-unreadable"].stuck,
      kept: "What the run did is kept: filed 3.",
      canStartAgain: false,
    });
    expect((await previewText(app, run.problemId!)).text).toContain(
      "Outcome: finished\nDone before it stopped: filed 3\n",
    );
  });

  it("has no problem when a run finishes without a note", async () => {
    const { app, fakes } = build();
    await twoMonths(fakes.sheet(FINANCE));
    await runToEnd(app, "mark-no-receipt");

    expect(await currentRun(app)).toMatchObject({ outcome: "finished", problemId: null });
    expect((await json<SupportView>(get(app, "/api/support"))).problemId).toBeNull();
  });

  it("keeps lock-lost when another run takes the lock over during the run", async () => {
    const { app } = build();
    await runToEnd(app, "demo-taken-over");
    const run = await currentRun(app);

    expect(run.outcome).toBe("lost-lock");
    expect(await stuck(app, run.problemId!)).toMatchObject({
      title: "Hand the lock over stopped",
      stuck: PROBLEM_WORDS["lock-lost"].stuck,
      kept: "What the run did is kept: read 2. Starting it again won't write anything twice.",
      canStartAgain: true,
    });
    expect((await previewText(app, run.problemId!)).text).toContain("Where: Hand the lock over, step 1 of 2\n");
  });

  it("keeps a start the lock can't take as a tool spreadsheet that isn't set up", async () => {
    const { app } = build({ lockTab: false });

    expect((await post(app, "/api/runs", { kind: "mark-no-receipt" })).status).toBe(422);
    const { problemId } = await json<SupportView>(get(app, "/api/support"));

    expect(await stuck(app, problemId!)).toEqual({
      problemId,
      sameAs: problemId,
      title: `${MARK} didn't start`,
      stuck: PROBLEM_WORDS["tool-not-set-up"].stuck,
      kept: "The run didn't start, so nothing was changed.",
      works: [PROBLEM_WORDS["tool-not-set-up"].works],
      canStartAgain: false,
    });
  });

  describe("a refused start's answer names its problem, for the stuck panel", () => {
    /** The answer to Start, and the stuck view of the problem it names. */
    const refusedStart = async (app: App) => {
      const res = await post(app, "/api/runs", { kind: "mark-no-receipt" });
      const { problemId } = (await res.json()) as Refused;
      return { status: res.status, view: problemId === undefined ? null : await stuck(app, problemId) };
    };

    it("when Google doesn't say who is signed in: something went wrong before the first step", async () => {
      const { app, fakes } = build();
      fakes.whoAmI = async () => {
        throw new Error("Google didn't answer");
      };
      expect(await refusedStart(app)).toMatchObject({
        status: 502,
        view: { title: `${MARK} didn't start`, stuck: PROBLEM_WORDS["start-failed"].stuck, canStartAgain: true },
      });
    });

    it("when Google can't be reached for Settings, by its own problem, not the run panel's read of the lock", async () => {
      const { app, fakes } = build();
      const open = fakes.openSheets.bind(fakes);
      fakes.openSheets = async (target) => {
        if (target.id !== TOOL) return open(target);
        throw Object.assign(new Error(`getaddrinfo ENOTFOUND for ${TOOL}`), { code: "ENOTFOUND" });
      };
      const lock = await json<{ problemId: string }>(get(app, "/api/lock"));

      const { status, view } = await refusedStart(app);

      expect(status).toBe(422);
      expect(view!.problemId).not.toBe(lock.problemId);
      expect(view).toMatchObject({
        title: "The run didn't start",
        stuck: PROBLEM_WORDS["google-unreachable"].stuck,
        kept: "The run didn't start, so nothing was changed.",
        canStartAgain: true,
      });
      const report = await previewText(app, view!.problemId);
      expect(report.text).toContain("Error: Error · code ENOTFOUND\n");
      expect(report.text).not.toContain(TOOL);
    });

    it.each(["ENETUNREACH", "EHOSTUNREACH", "ENETDOWN", "ECONNREFUSED"])(
      "when Settings can't be read for a network that fails with %s: Google couldn't be reached",
      async (code) => {
        const { app, fakes } = build();
        fakes.openSheets = () => Promise.reject(Object.assign(new Error("connect"), { code }));
        expect((await refusedStart(app)).view).toMatchObject({
          stuck: PROBLEM_WORDS["google-unreachable"].stuck,
          canStartAgain: true,
        });
      },
    );

    it("when Settings can't be read for a reason the app doesn't know: it never says that nothing is set up", async () => {
      const { app, fakes } = build();
      fakes.openSheets = () => Promise.reject(new Error("Odd"));
      expect((await refusedStart(app)).view).toMatchObject({
        stuck: PROBLEM_WORDS["tool-unread"].stuck,
        canStartAgain: true,
      });
    });

    it("when Settings need fixing: the setting to fix", async () => {
      const { app } = build({ settings: { Signer: "" } });
      expect(await refusedStart(app)).toMatchObject({
        status: 422,
        view: { title: "Runs can't start", stuck: "Settings need fixing: Signer." },
      });
    });

    it("but names none when another run holds the lock: nothing went wrong", async () => {
      const { app, fakes } = build();
      plantSupport(fakes);
      expect(await refusedStart(app)).toEqual({ status: 409, view: null });
    });
  });

  it("names the problem of a months read that failed, and never calls it a run's step", async () => {
    const { app, fakes } = build();
    await twoMonths(fakes.sheet(FINANCE));
    const open = fakes.openSheets.bind(fakes);
    fakes.openSheets = async (target) => {
      if (target.id === FINANCE) throw new Error("Sheets is down");
      return open(target);
    };

    const { problemId } = await json<Refused>(get(app, "/api/months"));

    expect(await stuck(app, problemId!)).toMatchObject({
      title: "The months couldn't be read",
      stuck: PROBLEM_WORDS["read-failed"].stuck,
      works: [PROBLEM_WORDS["read-failed"].works],
    });
    expect((await previewText(app, problemId!)).text).toContain(
      `What went wrong: ${PROBLEM_WORDS["read-failed"].stuck}\n`,
    );
  });

  it("keeps google-signed-out when the months read meets an AuthError, and its text stays out", async () => {
    const { app, fakes } = build();
    const open = fakes.openSheets.bind(fakes);
    fakes.openSheets = async (target) => {
      if (target.id === FINANCE) throw new AuthError(`Sign in again for ${FINANCE}`);
      return open(target);
    };

    const res = await get(app, "/api/months");
    const { problemId } = await json<SupportView>(get(app, "/api/support"));
    // The admin can sign in alone, so no word of it sends them to support.
    expect([res.status, await res.json()]).toEqual([
      502,
      {
        error:
          "Couldn't read the sheet: The app isn't signed in to Google any more. Click Quit, open ACU Int'l Books from the Dock, then sign in to Google.",
        problemId,
      },
    ]);

    expect(await stuck(app, problemId!)).toEqual({
      problemId,
      sameAs: problemId,
      title: "The months couldn't be read",
      stuck: PROBLEM_WORDS["google-signed-out"].stuck,
      kept: "Nothing was changed.",
      works: [PROBLEM_WORDS["google-signed-out"].works],
      canStartAgain: false,
    });
    const { text } = await previewText(app, problemId!);
    expect(text).toContain("Error: AuthError\n");
    expect(text).not.toContain(FINANCE);
  });

  it("keeps app-restarted when the screen asks for a run this app doesn't have", async () => {
    const { app } = build();

    const res = await get(app, "/api/runs/20261102-085500-aaaaaa/events");
    const { problemId } = await json<SupportView>(get(app, "/api/support"));

    expect(await res.json()).toEqual({ error: RUN_GONE, problemId });
    expect(await stuck(app, problemId!)).toMatchObject({
      title: "The run stopped",
      stuck: PROBLEM_WORDS["app-restarted"].stuck,
      canStartAgain: true,
    });
  });

  it("keeps no app-restarted when the screen asks for an older run of this launch", async () => {
    const { app, fakes } = build();
    await twoMonths(fakes.sheet(FINANCE));
    const first = await runToEnd(app, "mark-no-receipt");
    await runToEnd(app, "mark-no-receipt");

    expect((await get(app, `/api/runs/${first}/events`)).status).toBe(404);
    expect((await json<SupportView>(get(app, "/api/support"))).problemId).toBeNull();
  });

  it("answers 404 for a problem it doesn't know", async () => {
    const { app } = build();

    const res = await get(app, "/api/problems/not-a-problem");

    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: PROBLEM_GONE });
    expect((await preview(app, "not-a-problem")).status).toBe(404);
  });
});

describe("Settings and Amazon keep problems too", () => {
  it("gives support's name and email while another setting needs fixing, and keeps them while Google is away", async () => {
    const { app, fakes } = build({ settings: { Signer: "" } });
    const contact = { name: "Support", email: "support@example.org" };
    expect(await json<SupportView>(get(app, "/api/support"))).toMatchObject(contact);
    fakes.openSheets = () => Promise.reject(Object.assign(new Error("getaddrinfo"), { code: "ENOTFOUND" }));
    expect(await json<SupportView>(get(app, "/api/support"))).toMatchObject(contact);
  });

  it("names the settings to fix, from SETTINGS, and gives what they still say of support", async () => {
    const { app } = build({ settings: { Signer: "", "Support email": "" } });

    await get(app, "/api/lock");
    const support = await json<SupportView>(get(app, "/api/support"));

    expect(support).toMatchObject({ name: "Support", email: null, unsent: [] });
    expect(await stuck(app, support.problemId!)).toEqual({
      problemId: support.problemId,
      sameAs: support.problemId,
      title: "Runs can't start",
      stuck: "Settings need fixing: Signer, Support email.",
      kept: "Nothing was changed.",
      works: [PROBLEM_WORDS["settings-need-fixing"].works],
      canStartAgain: false,
    });
    expect((await previewText(app, support.problemId)).text).toContain("Where: Settings: Signer, Support email\n");
  });

  it.each<[string, BuildOptions, (fakes: FakePorts) => void]>([
    ["has no tab", { lockTab: false }, () => undefined],
    [
      "can't be read",
      {},
      (fakes) => {
        const sheet = fakes.sheet(TOOL);
        const read = sheet.readCells.bind(sheet);
        sheet.readCells = async (title, range) => {
          if (title === RUN_LOCK_TAB) throw new Error("Odd");
          return read(title, range);
        };
      },
    ],
  ])("names the setting to fix also when the lock %s", async (_what, opts, breakLock) => {
    const { app, fakes } = build({ ...opts, settings: { Signer: "" } });
    breakLock(fakes);
    const { state, problemId } = await json<{ state: string; problemId: string }>(get(app, "/api/lock"));
    expect(state).toBe("unavailable");
    expect((await stuck(app, problemId)).stuck).toBe("Settings need fixing: Signer.");
  });

  it("with no tool spreadsheet never says that a screen works which needs it", async () => {
    const { app } = build({ program: { ...PROGRAM, testToolSpreadsheetId: null } });
    const { problemId } = await json<{ problemId: string }>(get(app, "/api/lock"));
    expect((await stuck(app, problemId)).works).toEqual(["Screens that don't need the tool spreadsheet still work."]);
    expect(await json<{ state: string }>(get(app, "/api/log"))).toMatchObject({ state: "unavailable" });
  });

  it("keeps one problem while the same Settings are read again and again", async () => {
    const { app } = build({ settings: { Signer: "" } });

    await get(app, "/api/lock");
    const first = (await json<SupportView>(get(app, "/api/support"))).problemId;
    await get(app, "/api/lock");
    await get(app, "/api/months");

    expect((await json<SupportView>(get(app, "/api/support"))).problemId).toBe(first);
  });

  it("keeps that problem while a run elsewhere holds the lock: the setting still needs fixing", async () => {
    const { app, fakes } = build({ settings: { Signer: "" } });
    const lock = () => json<{ state: string; problemId?: string }>(get(app, "/api/lock"));
    const { problemId } = await lock();
    const { grid } = fakes.sheet(TOOL).tab(RUN_LOCK_TAB);
    plantSupport(fakes);
    expect((await lock()).state).toBe("held");
    grid.length = 1;
    expect(await lock()).toMatchObject({ state: "unavailable", problemId });
  });

  it("gives support's name and email from Settings that read well", async () => {
    const { app } = build();

    expect(await json<SupportView>(get(app, "/api/support"))).toEqual({
      name: "Support",
      email: "support@example.org",
      problemId: null,
      unsent: [],
    });
  });

  it("keeps a page the Amazon window didn't know, with the kind of page", async () => {
    const session = new FakeAmazonSession({ profile: "none" });
    session.scripts = [{ landed: "foreign" }];
    const { app } = build({ session });

    const view = await json<AmazonView>(post(app, "/api/amazon/sign-in"));

    expect(view).toMatchObject({ state: "unexpected", problemId: expect.any(String) });
    const problemId = (view as { problemId: string }).problemId;
    expect(await json<AmazonView>(get(app, "/api/amazon"))).toMatchObject({ problemId });
    expect(await stuck(app, problemId)).toMatchObject({
      title: "Amazon sign-in stopped",
      stuck: PROBLEM_WORDS["amazon-unexpected-page"].stuck,
      canStartAgain: false,
    });
    expect((await previewText(app, problemId)).text).toContain("Amazon page: foreign\n");
  });
});

describe("the problem report's preview (#77, story 122)", () => {
  it("is the admin's own report when there's no problem", async () => {
    const { app } = build();

    const report = await previewText(app, null, "The months look odd.");

    expect(report).toMatchObject({ reportName: expect.stringMatching(/^Problem report \d{8}-\d{6}-[0-9a-f]{6}$/) });
    expect(report.text).toContain(`What went wrong: ${PROBLEM_WORDS["admin-report"].stuck}\n`);
    expect(report.text).toContain("Sheet: test copy\n");
    expect(report.text).toContain("In your words:\n  The months look odd.\n");
    expect(report.wordsChanged).toBe(false);
    expect(checkReport(report.text, [], { runs: [MARK] })).toEqual({ ok: true });
  });

  it("shows the failed run's log rows, read once", async () => {
    const { app, fakes } = build();
    await twoMonths(fakes.sheet(FINANCE));
    fakes.sheet(FINANCE).throwOnTab = "(2) February 2026";
    const runId = await runToEnd(app, "mark-no-receipt");

    const { text } = await previewText(app, (await currentRun(app)).problemId!);

    expect(text).toMatch(
      new RegExp(`^Log: run ${runId}, Log 2026, \\d+ rows \\(0 masked\\), run started: yes, run finished: no$`, "m"),
    );
    expect(text).toContain(`· ${runId}-2 · cell · `);
    expect(text).toContain(`Outcome: failed\nDone before it stopped: marked 1\n`);
  });

  it("says the log isn't readable now, and still answers 200", async () => {
    const { app, fakes } = build();
    await twoMonths(fakes.sheet(FINANCE));
    fakes.sheet(FINANCE).throwOnTab = "(2) February 2026";
    const runId = await runToEnd(app, "mark-no-receipt");
    fakes.drive.files = fakes.drive.files.filter((f) => f.id !== TOOL); // The Tool folder can't be found.

    const { text } = await previewText(app, (await currentRun(app)).problemId!);

    expect(text).toContain(`Log: run ${runId}, not readable now\n`);
  });

  it("writes nothing, even when the year has no log yet", async () => {
    const { app, fakes } = build({ settings: { Signer: "" } });
    await get(app, "/api/lock");
    const { problemId } = await json<SupportView>(get(app, "/api/support"));
    const before = writes(fakes);

    await previewText(app, problemId);
    await previewText(app, null, "Words.");

    expect(writes(fakes)).toEqual(before);
  });

  it("answers while another run holds the lock", async () => {
    const { app, fakes } = build();
    plantSupport(fakes);

    expect((await preview(app, null, "Odd.")).status).toBe(200);
  });

  it("refuses a report with neither a problem nor words, whitespace alone included", async () => {
    const { app } = build();
    for (const words of [undefined, "", " \n "]) {
      const res = await preview(app, null, words);
      expect([res.status, await res.json()]).toEqual([422, { error: NOTHING_TO_REPORT }]);
    }
  });

  it("keeps out the names Settings gave before Google went away", async () => {
    const { app, fakes } = build({ settings: { Signer: "Erika Example" } });
    await get(app, "/api/lock");
    fakes.openSheets = () => Promise.reject(Object.assign(new Error("getaddrinfo"), { code: "ENOTFOUND" }));
    await get(app, "/api/months");
    expect((await previewText(app, null, "Ask Erika Example.")).text).toContain("Ask ….");
  });

  describe("and the name on the Google account", () => {
    const NAME = "Planted Person";
    const account = () => Promise.resolve(`${NAME} (planted@example.org)`);
    const never = () => new Promise<never>(() => undefined);
    const words = `${NAME} saw it stop.`;
    /** What a preview says of these words, at the time given if Google is slow. */
    const said = async (app: App, ms = 0): Promise<ReportPreview> => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      const answer = previewText(app, null, words);
      await vi.advanceTimersByTimeAsync(ms);
      vi.useRealTimers();
      return answer;
    };
    afterEach(() => void vi.useRealTimers());

    it("is kept out when Google takes seconds to give it", async () => {
      const { app, fakes } = build();
      fakes.whoAmI = async () => {
        await new Promise((r) => setTimeout(r, WAIT_FOR_ACCOUNT_MS - 1));
        return account();
      };
      const report = await said(app, WAIT_FOR_ACCOUNT_MS);
      expect(report.text).not.toContain(NAME);
      expect(report).toMatchObject({ wordsChanged: true, nameUnchecked: false });
    });

    it.each<[string, (built: ReturnType<typeof build>) => Promise<unknown>]>([
      ["a report", ({ app }) => previewText(app, null, "Odd.")],
      ["a run", ({ app }) => runToEnd(app, "demo-notes")],
    ])("is kept out by what Google said for %s before, when it can't be asked now", async (_what, before) => {
      const built = build();
      built.fakes.whoAmI = account;
      await before(built);
      built.fakes.whoAmI = never;
      const report = await said(built.app, WAIT_FOR_ACCOUNT_MS);
      expect(report.text).not.toContain(NAME);
      expect(report.nameUnchecked).toBe(false);
      built.fakes.whoAmI = () => Promise.reject(new Error("Google is away"));
      expect((await said(built.app)).text).not.toContain(NAME);
    });

    it("is said not to be checked for when Google never gave it, and is kept out from when it does", async () => {
      const { app, fakes } = build();
      let answer!: (name: string) => void;
      fakes.whoAmI = () => new Promise((resolve) => (answer = resolve));
      expect((await said(app, WAIT_FOR_ACCOUNT_MS)).nameUnchecked).toBe(true);
      // The answer comes after the report was made.
      answer(await account());
      await vi.waitFor(async () => {
        fakes.whoAmI = () => Promise.reject(new Error("Google is away"));
        expect(await said(app)).toMatchObject({ nameUnchecked: false, wordsChanged: true });
      });
    });

    it("isn't spoken of for a report with no words: there is nothing to check", async () => {
      const { app, fakes } = build();
      fakes.whoAmI = () => Promise.reject(new Error("Google is away"));
      await runToEnd(app, "demo-notes").catch(() => undefined);
      const { problemId } = await json<SupportView>(get(app, "/api/support"));
      expect((await previewText(app, problemId)).nameUnchecked).toBe(false);
    });
  });

  it("says the words weren't checked for the program's legal name until Settings give it, then keeps it out", async () => {
    // As the installed app opens with Google away: its launch program has no legal name.
    const { app, fakes } = build();
    fakes.whoAmI = () => Promise.resolve("Planted Person (planted@example.org)");
    const { openSheets } = fakes;
    fakes.openSheets = () => Promise.reject(Object.assign(new Error("getaddrinfo"), { code: "ENOTFOUND" }));
    const words = "Demo Program GmbH has two rows missing.";
    expect((await previewText(app, null, words)).nameUnchecked).toBe(true);

    fakes.openSheets = openSheets;
    const report = await previewText(app, null, words);
    expect(report).toMatchObject({ nameUnchecked: false, wordsChanged: true });
    expect(report.text).not.toContain("Demo Program GmbH");
  });

  it.each(["Program name", "Legal name", "Signer", "Support name"])(
    "says the same while the %s setting is blank",
    async (setting) => {
      const { app, fakes } = build({ settings: { [setting]: "" } });
      fakes.whoAmI = () => Promise.resolve("Planted Person (planted@example.org)");
      expect((await previewText(app, null, "Two rows are missing.")).nameUnchecked).toBe(true);
    },
  );

  it("says the same when Google gives the account's email with no name", async () => {
    const { app, fakes } = build();
    fakes.whoAmI = () => Promise.resolve("planted@example.org");
    expect((await previewText(app, null, "Two rows are missing.")).nameUnchecked).toBe(true);
  });

  it("keeps out support's name while Settings have needed fixing since the app was opened", async () => {
    const { app } = build({ settings: { Signer: "", "Support name": "Planted Helper" } });
    expect(await json<SupportView>(get(app, "/api/support"))).toMatchObject({ name: "Planted Helper" });
    const report = await previewText(app, null, "I told Planted Helper.");
    expect(report.text).toContain("I told ….");
    expect(report.wordsChanged).toBe(true);
  });

  it("never holds the error's text, a program value, an email, a link or bank details (canary)", async () => {
    const { app } = build();
    await runToEnd(app, "demo-secret-error");
    const { problemId } = await currentRun(app);

    const { text } = await previewText(app, problemId!);

    expect(text).toContain("Error: Error\n");
    for (const value of [FINANCE, "support@example.org", "DE00", "12.34", "Couldn't write", TOKEN])
      expect(text).not.toContain(value);
    for (const value of ["Admin-Mac", "aaaabbbb"]) expect(text).not.toContain(value);
  });

  it("replaces a program value in the words with …, and says the words changed", async () => {
    const { app } = build();

    const report = await previewText(app, null, `The sheet ${FINANCE} on Admin-Mac.`);

    expect(report.text).toContain("In your words:\n  The sheet … on ….\n");
    expect(report.wordsChanged).toBe(true);
  });

  it.each(["Admin-Mac", "Admin-Mac#aaaabbbb", "aaaabbbb", "admin-mac"])(
    "takes this Mac's name out of the words, alone or with its letters: %s",
    async (typed) => {
      const { app } = build();

      const report = await previewText(app, null, `It stopped on ${typed} today.`);

      expect(report.text).toContain("In your words:\n  It stopped on … today.\n");
      expect(report.text).not.toMatch(/admin-mac|aaaabbbb/i);
    },
  );

  it("takes an IBAN in capitals out of the words, and says the words changed", async () => {
    const { app } = build();

    const report = await previewText(app, null, `Paid from ${IBAN}`);

    expect(report.text).not.toContain("DE00");
    expect(report.wordsChanged).toBe(true);
  });

  it("refuses words with bank details it can't take out, an email or a link with 422, naming which", async () => {
    const { app } = build();

    for (const [words, refused] of [
      [`Paid from ${IBAN.toLowerCase()}`, "bank-details"],
      ["Write to someone@example.org", "email"],
      ["See https://example.org", "link"],
    ] as const) {
      const res = await preview(app, null, words);
      expect(res.status).toBe(422);
      expect(await res.json()).toEqual({ error: WORDS_REFUSED[refused] });
    }
  });

  it("refuses a body that isn't a preview's with 400", async () => {
    const { app } = build();

    for (const body of [{}, { problemId: 7 }, { problemId: null, words: 7 }]) {
      const res = await post(app, "/api/problems/report/preview", body);
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: PREVIEW_BODY });
    }
  });

  it("refuses a preview that doesn't come from the app's own page", async () => {
    const { app } = build();

    const res = await app.request("/api/problems/report/preview", {
      method: "POST",
      headers: { host: HOST, cookie: `books-token=${TOKEN}`, "content-type": "application/json" },
      body: JSON.stringify({ problemId: null }),
    });

    expect(res.status).toBe(403);
  });
});

describe("while Google never answers", () => {
  const never = () => new Promise<never>(() => undefined);
  afterEach(() => void vi.useRealTimers());

  /** The app after a failed run, with Settings that have to be read again and nothing at Google answering any more. */
  async function hanging() {
    const { app, fakes } = build();
    await twoMonths(fakes.sheet(FINANCE));
    fakes.sheet(FINANCE).throwOnTab = "(2) February 2026";
    const runId = await runToEnd(app, "mark-no-receipt");
    const { problemId } = await currentRun(app);
    fakes.openSheets = () => Promise.reject(Object.assign(new Error("getaddrinfo"), { code: "ENOTFOUND" }));
    await get(app, "/api/months");
    fakes.openSheets = never;
    fakes.openDrive = never;
    fakes.whoAmI = never;
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    return { app, runId, problemId: problemId! };
  }

  /** The answer, given within this time. */
  async function answered(res: Promise<Response>, ms: number): Promise<Response> {
    let done: Response | null = null;
    void res.then((r) => (done = r));
    await vi.advanceTimersByTimeAsync(ms);
    expect(done).not.toBeNull();
    return done!;
  }

  it("Report a Problem and the run's panel answer from what the app has, within seconds", async () => {
    const { app, runId, problemId } = await hanging();
    const support = await answered(get(app, "/api/support"), SETTINGS_WAIT_MS);
    expect(await support.json()).toMatchObject({ name: "Support", email: "support@example.org" });
    for (const path of [`/api/problems/${problemId}`, "/api/runs/current", `/api/runs/${runId}/events`])
      expect((await answered(get(app, path), SETTINGS_WAIT_MS)).status).toBe(200);
  });

  it("the preview is made without the log, and says so: the account and the log are asked for together", async () => {
    const { app, runId, problemId } = await hanging();
    expect(SETTINGS_WAIT_MS + Math.max(WAIT_FOR_ACCOUNT_MS, LOG_WAITS_MS)).toBeLessThan(9_000);
    const res = await answered(preview(app, problemId), SETTINGS_WAIT_MS + Math.max(WAIT_FOR_ACCOUNT_MS, LOG_WAITS_MS));
    expect(((await res.json()) as ReportPreview).text).toContain(`Log: run ${runId}, not readable now\n`);
  });

  it("the page answers also when Settings were never read", async () => {
    const { app, fakes } = build();
    fakes.openSheets = never;
    fakes.whoAmI = never;
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const support = await answered(get(app, "/api/support"), SETTINGS_WAIT_MS);
    expect(await support.json()).toEqual({ name: null, email: null, problemId: null, unsent: [] });
    expect((await answered(preview(app, null, "Odd."), SETTINGS_WAIT_MS + WAIT_FOR_ACCOUNT_MS)).status).toBe(200);
  });
});

describe("AppProblems", () => {
  const ids = (): (() => string) => {
    let n = 0;
    return () => `p${++n}`;
  };

  it("keeps the last ten problems", () => {
    const problems = new AppProblems({ newId: ids() });
    for (let i = 0; i < MAX_PROBLEMS + 2; i++)
      problems.record({
        code: "step-failed",
        source: "run",
        run: { id: null, what: MARK, step: null, outcome: "failed", counts: {} },
      });

    expect(problems.get("p1")).toBeNull();
    expect(problems.get("p3")).not.toBeNull();
    expect(problems.latest()?.id).toBe(`p${MAX_PROBLEMS + 2}`);
  });

  describe("a problem that comes back", () => {
    const months = { code: "google-unreachable", source: "months" } as const;
    const lock = { code: "google-unreachable", source: "settings" } as const;
    const run = (code: "google-unreachable" | "step-failed") =>
      ({ code, source: "run", run: { id: null, what: MARK, step: null, outcome: "failed", counts: {} } }) as const;

    it("after a good read of the same kind is a new one, and is the latest", () => {
      const problems = new AppProblems({ newId: ids() });
      const first = problems.record(months);
      problems.readWell("months");
      const start = problems.record({ code: "start-failed", source: "start" });
      const second = problems.record(months);
      expect(second.id).not.toBe(first.id);
      expect(problems.latest()?.id).toBe(second.id);
      expect([problems.get(first.id), problems.get(start.id)]).not.toContain(null);
      // Failures in a row keep one.
      expect(problems.record(months).id).toBe(second.id);
    });

    it("keeps its ID while no read of its kind went well, whatever else did", () => {
      const problems = new AppProblems({ newId: ids() });
      const first = problems.record(months);
      problems.record(run("step-failed"));
      problems.readWell("settings");
      expect(problems.record(months).id).toBe(first.id);
    });

    it("hours after a run met the same is the latest, once the read went well between: the run's isn't just met", () => {
      const problems = new AppProblems({ newId: ids() });
      const failed = problems.record(run("google-unreachable"));
      const soon = problems.record(months);
      expect(problems.latest()?.id).toBe(failed.id);
      // Another kind of read that goes well says nothing of this one.
      problems.readWell("settings");
      expect(problems.latest()?.id).toBe(failed.id);
      problems.readWell("months");
      const later = problems.record(months);
      expect(later.id).not.toBe(soon.id);
      expect(problems.latest()?.id).toBe(later.id);
    });

    const log = { code: "google-unreachable", source: "log" } as const;

    it.each([
      ["the log", log],
      ["the months", months],
      ["the lock", lock],
    ])("is the run's for %s, also when an Amazon window failed between the run and the read", (_what, read) => {
      const problems = new AppProblems({ newId: ids() });
      const failed = problems.record(run("google-unreachable"));
      problems.windowFailed(new Error("Executable doesn't exist"));
      expect(problems.sameAs(problems.record(read)).id).toBe(failed.id);
      expect(problems.latest()?.id).toBe(failed.id);
    });

    it.each(["settings", "months", "log"] as const)(
      "for the log isn't the run's any more once a read of %s went well since the run",
      (well) => {
        const problems = new AppProblems({ newId: ids() });
        const failed = problems.record(run("google-unreachable"));
        expect(problems.sameAs(problems.record(log)).id).toBe(failed.id);
        problems.readWell(well);
        const later = problems.record(log);
        expect(problems.sameAs(later).id).toBe(later.id);
        expect(problems.latest()?.id).toBe(later.id);
      },
    );

    it("counts from the last good read also when what came before has gone from the ten", () => {
      const problems = new AppProblems({ newId: ids() });
      problems.record(months);
      problems.readWell("months");
      for (let i = 0; i < MAX_PROBLEMS - 1; i++) problems.record(run("step-failed"));
      const again = problems.record(months);
      problems.record(run("step-failed"));
      expect(problems.record(months).id).toBe(again.id);
    });

    it("isn't a run's when the run failed for another reason: the later read is the latest", () => {
      const problems = new AppProblems({ newId: ids() });
      problems.record(run("step-failed"));
      const later = problems.record(lock);
      expect(problems.latest()?.id).toBe(later.id);
    });

    it("is new in the app too, for the months and for the lock", async () => {
      const { app, fakes } = build();
      await twoMonths(fakes.sheet(FINANCE));
      const open = fakes.openSheets.bind(fakes);
      const failing = async (id: string, path: string) => {
        fakes.openSheets = async (target) => (target.id === id ? Promise.reject(new Error("Odd")) : open(target));
        const { problemId } = await json<{ problemId: string }>(get(app, path));
        expect((await json<{ problemId: string }>(get(app, path))).problemId).toBe(problemId);
        fakes.openSheets = open;
        await get(app, path);
        return problemId;
      };
      await get(app, "/api/lock");
      for (const [id, path] of [
        [FINANCE, "/api/months"],
        [TOOL, "/api/lock"],
      ] as const)
        expect(await failing(id, path)).not.toBe(await failing(id, path));
    });
  });

  it("keeps two causes under one code apart, by the error's class and its place, and finds each again", () => {
    const problems = new AppProblems({ newId: ids(), root: "/demo/app" });
    const thrown = (err: Error, at: number) => {
      err.stack = `Error: x\n    at read (/demo/app/src/shared/a.ts:${at}:1)`;
      return problems.recordError(err, { source: "months", fallback: "read-failed" }).id;
    };
    const first = thrown(new TypeError("x"), 1);
    const other = thrown(new RangeError("x"), 1);
    const place = thrown(new TypeError("x"), 2);
    expect(new Set([first, other, place]).size).toBe(3);
    expect(problems.get(first)?.error?.class).toBe("TypeError");
    expect([thrown(new TypeError("x"), 1), thrown(new RangeError("x"), 1)]).toEqual([first, other]);
  });

  it("keeps a run's own error out of every field but raw, bank-scrubbed", () => {
    const problems = new AppProblems({ newId: ids(), root: "/demo/app" });

    const kept = problems.recordError(new Error(`No access to ${FINANCE} for ${IBAN}`), { source: "start" });

    expect(kept.code).toBe("step-failed");
    expect(JSON.stringify({ ...kept, raw: undefined })).not.toContain(FINANCE);
    expect(kept.raw).not.toContain("DE00 1234");
  });

  it("gives a Google status from a cause the error wraps", () => {
    const problems = new AppProblems({ newId: ids() });
    const google = Object.assign(new Error("Quota exceeded"), { status: 429 });

    expect(problems.recordError(new Error("Read failed", { cause: google }), { source: "months" }).code).toBe(
      "google-busy",
    );
  });

  it("keeps previews for 30 minutes, the last five", () => {
    const id = parseRunId("20261102-100000-aaaaaa")!;
    const kept = (text: string): KeptReport => ({ id, text, code: "admin-report", errorText: null, tool: null });
    let now = new Date("2026-11-02T09:00:00.000Z");
    const problems = new AppProblems({ newId: ids(), now: () => now });
    const first = problems.keepPreview(kept("first"));
    for (let i = 0; i < MAX_PREVIEWS; i++) problems.keepPreview(kept(`later ${i}`));
    const last = problems.keepPreview(kept("last"));

    expect(problems.preview(first)).toBeNull();
    expect(problems.preview(last)).toEqual(kept("last"));
    now = new Date(now.getTime() + PREVIEW_MS);
    expect(problems.preview(last)).toBeNull();
  });

  it("finds the settings Settings' errors name, longest name first, and never a name typed in the sheet", () => {
    expect(
      settingNamesIn([
        "Row 26, Signer: Fill in its Value.",
        "Personal cards folder has no row: Add it with its Value.",
        "Row 40, Demo extra: not a setting this version knows; it is ignored.",
        "Test folder must be filled in, in the test copy's Settings.",
        "Row 28, Signer: Fill in its Value.",
      ]),
    ).toEqual(["Signer", "Personal cards folder", "Test folder"]);
  });

  it("says a restart's run can be started again, and a finished run's can't", () => {
    const at = new Date("2026-11-02T09:00:00.000Z");
    expect(stuckView({ id: "p1", code: "app-restarted", source: "restart", at }).canStartAgain).toBe(true);
    expect(
      stuckView({
        id: "p2",
        code: "amazon-invoices-unreadable",
        source: "run",
        at,
        run: { id: null, what: MARK, step: null, outcome: "finished", counts: {} },
      }).canStartAgain,
    ).toBe(false);
  });

  it("denies every text in the programs, the signed-in account's parts, the Mac, the person and the token", () => {
    const deny = denyList({
      programs: [{ ...PROGRAM, otherSpreadsheetIds: ["demo-next-year-sheet"] }],
      token: TOKEN,
      host: "Admin-Mac.local#aaaabbbb",
      person: "the admin",
      support: { name: "Planted Helper", email: "helper@example.org" },
      signedIn: "Admin A (admin@example.org)",
    });

    for (const value of [
      FINANCE,
      "demo-next-year-sheet",
      TOOL,
      "Demo drive",
      "the admin",
      TOKEN,
      "Admin A",
      "admin@example.org",
      "Planted Helper",
      "helper@example.org",
    ])
      expect(deny).toContain(value);
    // The Mac, as it gives its name, as a person types it, and by its letters.
    for (const value of ["Admin-Mac.local#aaaabbbb", "Admin-Mac.local", "Admin-Mac", "aaaabbbb"])
      expect(deny).toContain(value);
  });

  it("has the last update check, which no screen tells the admin of (#701)", async () => {
    const { app } = build({
      lifetime: {
        now: Date.now,
        exit: () => {},
        changes: [],
        update: {
          unreachable: true,
          at: "2026-11-02T08:00:00Z",
          failed: { what: "install", to: "9.9.9", step: "download" },
        },
      },
    });
    const { text } = await previewText(app, null, "Settings names a version.");
    expect(text).toMatch(/^Update check: .+, the update to 9\.9\.9 didn't install: the download failed$/m);
    // Under npm run app nothing says, so the report doesn't either.
    expect((await previewText(build().app, null, "The same.")).text).not.toContain("Update check");
  });

  it("answers 500 and logs only the rule when the generated part fails the gate, keeping no preview", async () => {
    class DemoSecretError extends Error {
      override name = "DemoSecretError";
    }
    const problems = new AppProblems({ newId: ids() });
    const kept = problems.recordError(new DemoSecretError("Nothing to see"), { source: "start" });
    const logged: string[] = [];

    const answer = await previewReport(
      {
        problems,
        catalogue: { runs: [MARK] },
        deny: async () => ({ values: ["DemoSecretError"], namesKnown: true }),
        production: false,
        now: new Date("2026-11-02T09:00:00.000Z"),
        findLog: null,
        toDrive: false,
        log: (l) => void logged.push(l),
      },
      { problemId: kept.id, words: "" },
    );

    expect(answer).toEqual({ status: 500, error: REPORT_UNSAFE });
    expect(logged).toEqual([expect.stringContaining("by its deny rule")]);
    expect(logged.join("\n")).not.toContain("DemoSecretError");
    expect(problems.preview("p2")).toBeNull();
  });
});
