// Seam 1: the log's two reads through the app's HTTP API, in-process on the fake ports. They list the runs and the
// admin's single changes in plain words, answer while Settings need fixing and while a run holds the lock, and write
// nothing, make no log and take no lock. The words themselves are tests/log-history.test.ts's. Synthetic data only.

import { describe, expect, it, vi } from "vitest";
import type { LogRunView, LogView, Refused, SupportView } from "../src/app/api";
import { createApp, type AppOptions } from "../src/app/server/app";
import { memoryAssets } from "../src/app/server/assets";
import { LOG_UNREADABLE, NO_TOOL_SPREADSHEET, NOT_IN_THE_LOG } from "../src/app/server/routes/log";
import { FakeAmazonSession } from "../src/sandbox/fakes/amazon-session";
import { fakePorts, type FakePorts } from "../src/sandbox/fakes/ports";
import { FakeSetup } from "../src/sandbox/fakes/setup";
import { cell, headerRow } from "../src/sandbox/fakes/sheets";
import { parseConfig } from "../src/shared/config";
import { AuthError } from "../src/shared/google-errors";
import { buildLogRow, LOG_TAB, type LogEntry } from "../src/shared/log/format";
import { LogStore } from "../src/shared/log/store";
import { PROBLEM_WORDS } from "../src/shared/problem-report/codes";
import { launchFromDataFolder, type Program, programFromConfig } from "../src/shared/program";
import { RUN_LOCK_HEADERS, RUN_LOCK_TAB } from "../src/shared/run-lock/record";
import type { CellInfo } from "../src/shared/sheet-cells";
import { UNDONE_WHOLE, withLog } from "../src/shared/write-path/run";
import { fillSettings } from "./helpers/settings";
import { opened, staged } from "./helpers/shots-stage";
import { WHOLE_CYCLE } from "./helpers/whole-cycle";

const PORT = 4321;
const TOKEN = "made-at-launch-for-this-test";
const HOST = `127.0.0.1:${PORT}`;
const FINANCE = "demo-test-copy";
const TOOL = "demo-tool-test";
const ADMIN = "Demo admin (admin@example.org)";
const SUPPORT = "Support S (support@example.org)";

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

const line = (date: string, vendor: string, amount: string, category = ""): CellInfo[] =>
  [date, vendor, amount, category, "", ""].map((t) => cell(t));

async function build(opts: Partial<AppOptions> & { settings?: Record<string, string> } = {}) {
  const fakes = fakePorts(PROGRAM, { now: new Date("2026-11-02T09:00:00.000Z") });
  await fakes.sheet(TOOL).addTab(RUN_LOCK_TAB, [headerRow([...RUN_LOCK_HEADERS])]);
  const toolFolder = fakes.drive.addPath(["2026 Demo Finances", "Demo test", "Demo tool (test copy)"]);
  fakes.drive.placeSpreadsheet(toolFolder, TOOL, "Demo tool (test copy) – settings and state");
  await fillSettings(fakes, TOOL, PROGRAM, opts.settings);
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
    thisMac: { host: "Admin-Mac#aaaabbbb", pid: 4242, processAlive: () => true },
    ...opts,
  });
  return { app, fakes, logged, toolFolder };
}

type App = ReturnType<typeof createApp>;

const get = (app: App, path: string): Promise<Response> =>
  Promise.resolve(app.request(path, { headers: { host: HOST, cookie: `books-token=${TOKEN}` } }));

async function ready(app: App, path = "/api/log"): Promise<Extract<LogView, { state: "ready" }>> {
  const res = await get(app, path);
  const view = (await res.json()) as LogView;
  if (res.status !== 200 || view.state !== "ready") throw new Error(`${path}: ${res.status} ${JSON.stringify(view)}`);
  return view;
}

/** Starts the app's run and waits for its end. */
async function runToEnd(app: App): Promise<string> {
  const res = await app.request("/api/runs", {
    method: "POST",
    headers: {
      host: HOST,
      cookie: `books-token=${TOKEN}`,
      origin: `http://${HOST}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ kind: "mark-no-receipt" }),
  });
  expect(res.status).toBe(202);
  const { runId } = (await res.json()) as { runId: string };
  await (await get(app, `/api/runs/${runId}/events`)).text();
  return runId;
}

const RUN_ID = "20261102-095500-cccccc";

function row(run: string, at: string, over: Partial<LogEntry> = {}): string[] {
  return buildLogRow({
    time: new Date(at),
    offsetMinutes: 60,
    run,
    person: SUPPORT,
    why: "Fill categories",
    change: "",
    kind: "run started",
    where: "Tool spreadsheet",
    via: "CLI fill-categories",
    version: "0.1.0",
    ...over,
  });
}

/** A year's log holding these rows, made in the Tool folder as a run makes it. */
async function plantLog(fakes: FakePorts, year: number, rows: string[][]): Promise<string> {
  const store = new LogStore({ drive: fakes.drive, openSpreadsheet: async (id) => fakes.sheet(id) }, TOOL);
  const first = rows[0]!;
  const { log } = await store.open(year, () => first);
  await log.append(rows.slice(1));
  return (await fakes.drive.findSpreadsheet(await store.toolFolder(), `Log ${year}`))!;
}

/** Support's command-line run in the Run lock record, refreshed at `refreshed`, from another Mac. */
function plantLock(fakes: FakePorts, refreshed = "2026-11-02T08:59:00.000Z"): void {
  fakes.sheet(TOOL).tab(RUN_LOCK_TAB).grid[1] = [
    RUN_ID,
    SUPPORT,
    "CLI fill-categories",
    "Fill categories",
    "2026-11-02T09:55:00+01:00",
    refreshed,
    "1 of 1: Fill categories",
    "Support-Mac#sssstttt:101",
  ].map((t) => cell(t));
}

describe("GET /api/log", () => {
  it("lists the app's run and an admin's single change, and gives this year's log's address", async () => {
    const { app, fakes } = await build();
    await fakes
      .sheet(FINANCE)
      .addMonth("(1) January 2026", [
        line("05.01.2026", "Demo Bank", "€4.40", "Bank Fees"),
        line("06.01.2026", "Fiktiv Books", "€13.00"),
      ]);
    const runId = await runToEnd(app);
    const single = withLog(fakes, {
      run: "20261102-101500-dddddd",
      person: ADMIN,
      via: "app",
      version: "0.1.0",
      why: "Lunch with the group",
      holdsLock: false,
      toolSpreadsheet: { id: TOOL, isProduction: false, label: "the test tool spreadsheet" },
    });
    const finance = await single.openSheets({ id: FINANCE, isProduction: false, label: "the test copy" });
    const january = (await finance.listTabs()).find((t) => t.title === "(1) January 2026")!;
    await finance.writeCells(january.sheetId, [{ row: 2, col: 4, value: { kind: "text", text: "Lunch" } }]);

    const view = await ready(app);

    expect(view.entries).toEqual([
      expect.objectContaining({
        id: "20261102-101500-dddddd",
        kind: "change",
        what: "Changed Details for Fiktiv Books, 06.01.2026, €13.00, January",
        who: `${ADMIN}, in the app`,
        ended: null,
        tags: [],
      }),
      expect.objectContaining({
        id: runId,
        kind: "run",
        what: "Mark rows that need no receipt",
        who: `${ADMIN}, in the app`,
        ended: "Marked 1 row",
        tags: ["Last Run"],
      }),
    ]);
    expect(view.more).toBe(false);
    const log = await fakes.drive.findSpreadsheet(await fakes.drive.parentOf(TOOL), "Log 2026");
    expect(view.logUrl).toBe(`https://docs.google.com/spreadsheets/d/${log}`);
  });

  it("gives the last run with its changes, also when 20 newer changes push it off the page", async () => {
    const { app, fakes } = await build();
    await fakes.sheet(FINANCE).addMonth("(1) January 2026", [line("05.01.2026", "Demo Bank", "€4.40", "Bank Fees")]);
    const runId = await runToEnd(app);
    const store = new LogStore({ drive: fakes.drive, openSpreadsheet: async (id) => fakes.sheet(id) }, TOOL);
    const single = (n: number) =>
      row(`20261102-1100${n + 10}-eeeeee`, "2026-11-02T10:00:00Z", {
        change: `20261102-1100${n + 10}-eeeeee-1`,
        kind: "label",
        where: "Gmail",
        what: { id: `mail-${n}` },
      });
    await (await store.find(2026))!.append(Array.from({ length: 20 }, (_, n) => single(n)));

    const view = await ready(app);

    expect(view.entries.map((e) => e.id)).not.toContain(runId);
    const one = (await (await get(app, `/api/log/runs/${runId}`)).json()) as LogRunView;
    expect(view.last).toEqual({ ...one, nothingAfter: 0, noUndo: null, undoStopped: null });
    expect(view.last!.lines).toEqual([expect.objectContaining({ what: expect.stringMatching(/^Marked Demo Bank/) })]);
  });

  it("counts the runs after the last run that changed nothing, though they fill the page", async () => {
    const { app, fakes } = await build();
    await fakes.sheet(FINANCE).addMonth("(1) January 2026", [line("05.01.2026", "Demo Bank", "€4.40", "Bank Fees")]);
    const runId = await runToEnd(app);
    const store = new LogStore({ drive: fakes.drive, openSpreadsheet: async (id) => fakes.sheet(id) }, TOOL);
    await (await store.find(2026))!.append(
      Array.from({ length: 23 }, (_, n) => `20261102-1100${n + 10}-eeeeee`).flatMap((run) => [
        row(run, "2026-11-02T10:00:00Z"),
        row(run, "2026-11-02T10:00:00Z", { kind: "run finished", why: "Filled 0 categories" }),
      ]),
    );

    const view = await ready(app);

    expect(view.entries).toHaveLength(20);
    expect(view.last).toMatchObject({ entry: { id: runId }, nothingAfter: 23 });
  });

  it("gives 20 at a time across this year's and last year's logs, and no older year's", async () => {
    const { app, fakes } = await build();
    const id = (year: number, n: number) => `${year}0101-1000${String(n).padStart(2, "0")}-aaaaaa`;
    const rows = (year: number, count: number) =>
      Array.from({ length: count }, (_, n) => row(id(year, n), `${year}-01-01T09:00:00Z`));
    await plantLog(fakes, 2024, rows(2024, 3));
    await plantLog(fakes, 2025, rows(2025, 25));
    await plantLog(fakes, 2026, rows(2026, 10));

    const first = await ready(app);
    const second = await ready(app, `/api/log?before=${first.entries.at(-1)!.id}`);

    expect([first.entries.length, first.more, second.entries.length, second.more]).toEqual([20, true, 15, false]);
    expect([...first.entries, ...second.entries].map((e) => e.id)).toEqual([
      ...Array.from({ length: 10 }, (_, n) => id(2026, 9 - n)),
      ...Array.from({ length: 25 }, (_, n) => id(2025, 24 - n)),
    ]);
  });

  it("answers 404 for a page after an entry the logs don't hold", async () => {
    const { app } = await build();
    const res = await get(app, `/api/log?before=${RUN_ID}`);
    expect([res.status, await res.json()]).toEqual([404, { error: NOT_IN_THE_LOG }]);
  });

  it("is empty, with no address, when neither year has a log", async () => {
    const { app } = await build();
    expect(await ready(app)).toEqual({ state: "ready", entries: [], more: false, last: null, logUrl: null });
  });

  it("lists last year's runs with last year's address when this year has no log yet, then this year's", async () => {
    const { app, fakes } = await build();
    const lastYear = await plantLog(fakes, 2025, [row("20251230-100000-aaaaaa", "2025-12-30T09:00:00Z")]);
    const inJanuary = await ready(app);
    const thisYear = await plantLog(fakes, 2026, [row(RUN_ID, "2026-11-02T08:55:00Z")]);

    const later = await ready(app);

    const address = (id: string) => `https://docs.google.com/spreadsheets/d/${id}`;
    expect([inJanuary.entries.length, inJanuary.logUrl]).toEqual([1, address(lastYear)]);
    expect([later.entries.length, later.logUrl]).toEqual([2, address(thisYear)]);
  });

  it("says so when the program has no tool spreadsheet", async () => {
    const { app } = await build({ program: { ...PROGRAM, testToolSpreadsheetId: null } });

    const list = await get(app, "/api/log");
    const one = await get(app, `/api/log/runs/${RUN_ID}`);

    expect([list.status, await list.json()]).toEqual([200, { state: "unavailable", message: NO_TOOL_SPREADSHEET }]);
    expect([one.status, await one.json()]).toEqual([404, { error: NO_TOOL_SPREADSHEET }]);
  });
});

describe("GET /api/log/runs/:id", () => {
  it("gives one entry's changes", async () => {
    const { app, fakes } = await build();
    await fakes.sheet(FINANCE).addMonth("(1) January 2026", [line("05.01.2026", "Demo Bank", "€4.40", "Bank Fees")]);
    const runId = await runToEnd(app);

    const res = await get(app, `/api/log/runs/${runId}`);

    expect(res.status).toBe(200);
    const view = (await res.json()) as LogRunView;
    expect(view.entry).toEqual((await ready(app)).entries[0]);
    expect(view.lines).toEqual([
      expect.objectContaining({
        kind: "change",
        time: expect.stringMatching(/^\d{2}:\d{2}$/),
        what: "Marked Demo Bank, 05.01.2026, €4.40, January as needing no receipt",
        undone: null,
      }),
    ]);
  });

  it("answers 404 for one the logs don't hold", async () => {
    const { app } = await build();
    const res = await get(app, `/api/log/runs/${RUN_ID}`);
    expect([res.status, await res.json()]).toEqual([404, { error: NOT_IN_THE_LOG }]);
  });
});

describe("a problem the log's reads keep", () => {
  /** Reads of the year's log fail until the call it gives. */
  const down = (fakes: FakePorts, log: string): (() => void) => {
    const sheet = fakes.sheet(log);
    const read = sheet.readCells.bind(sheet);
    sheet.readCells = async () => {
      throw new Error("Sheets is down");
    };
    return () => void (sheet.readCells = read);
  };
  const planted = async () => {
    const built = await build();
    const log = await plantLog(built.fakes, 2026, [row(RUN_ID, "2026-11-02T08:55:00Z")]);
    const failed = async (path = "/api/log") => ((await (await get(built.app, path)).json()) as Refused).problemId;
    return { ...built, log, failed };
  };

  it("is one while the log can't be read, for every read of it, and a new one once it could be in between", async () => {
    const { app, fakes, log, failed } = await planted();
    const mend = down(fakes, log);
    const first = await failed();
    expect(first).toEqual(expect.any(String));
    expect([
      await failed(),
      await failed(`/api/log?before=${RUN_ID}`),
      await failed(`/api/log/runs/${RUN_ID}`),
    ]).toEqual([first, first, first]);
    expect(((await (await get(app, "/api/support")).json()) as SupportView).problemId).toBe(first);
    mend();
    await ready(app);
    down(fakes, log);
    expect(await failed()).not.toBe(first);
  });

  it("is a new one, and the latest, when one run's changes fail again after they were read well", async () => {
    const { app, fakes, log, failed } = await planted();
    const latest = async () => ((await (await get(app, "/api/support")).json()) as SupportView).problemId;
    const changes = `/api/log/runs/${RUN_ID}`;
    const mend = down(fakes, log);
    const first = await failed(changes);
    mend();
    expect((await get(app, changes)).status).toBe(200);
    // Another failure in between, which the sidebar would else stay on.
    const session = new FakeAmazonSession();
    session.openFails = new Error("Executable doesn't exist");
    fakes.amazonSession = session;
    const signIn = await app.request("/api/amazon/sign-in", {
      method: "POST",
      headers: {
        host: HOST,
        cookie: `books-token=${TOKEN}`,
        origin: `http://${HOST}`,
        "content-type": "application/json",
      },
      body: "{}",
    });
    expect(await latest()).toBe(((await signIn.json()) as Refused).problemId);
    down(fakes, log);
    const second = await failed(changes);
    expect(second).not.toBe(first);
    expect(await latest()).toBe(second);
  });

  it("is another for another cause, so the report on the first still names its own", async () => {
    const { app, fakes, log, failed } = await planted();
    const mend = down(fakes, log);
    const unread = await failed();
    mend();
    const { folderId } = fakes.drive.files.find((f) => f.id === log)!;
    fakes.drive.placeSpreadsheet(folderId, "a-second-log", "Log 2026");
    const twoLogs = await failed();
    expect(twoLogs).not.toBe(unread);
    for (const id of [unread, twoLogs]) expect((await get(app, `/api/problems/${id}`)).status).toBe(200);
  });

  it("isn't there for a log that isn't there yet, a program without one, or an entry the logs don't hold", async () => {
    const { app } = await build();
    await ready(app);
    await get(app, `/api/log/runs/${RUN_ID}`);
    const none = await build({ program: { ...PROGRAM, testToolSpreadsheetId: null } });
    await get(none.app, "/api/log");
    for (const one of [app, none.app])
      expect(((await (await get(one, "/api/support")).json()) as SupportView).problemId).toBeNull();
  });
});

describe.each(["/api/log", `/api/log/runs/${RUN_ID}`])("%s", (path) => {
  const planted = [row(RUN_ID, "2026-11-02T08:55:00Z")];

  it.each<[string, (fakes: FakePorts, log: string) => void]>([
    [
      "the log can't be read",
      (fakes, log) => {
        fakes.sheet(log).readCells = async () => {
          throw new Error("Sheets is down");
        };
      },
    ],
    [
      "two logs have the year's name",
      (fakes, log) => {
        const { folderId } = fakes.drive.files.find((f) => f.id === log)!;
        fakes.drive.placeSpreadsheet(folderId, "a-second-log", "Log 2026");
      },
    ],
    [
      "the Run lock record can't be read, so an unfinished run may be going",
      (fakes) => {
        const tool = fakes.sheet(TOOL);
        const read = tool.readCells.bind(tool);
        tool.readCells = async (title, range) => {
          if (title === RUN_LOCK_TAB) throw new Error("Sheets is down");
          return read(title, range);
        };
      },
    ],
  ])("answers 502 in plain words, and tells support's line, when %s", async (_what, fail) => {
    const { app, fakes, logged } = await build();
    fail(fakes, await plantLog(fakes, 2026, planted));

    const res = await get(app, path);

    const { error, problemId } = (await res.json()) as Refused;
    expect([res.status, error]).toEqual([502, LOG_UNREADABLE]);
    expect(LOG_UNREADABLE).toBe("Couldn't read the log. Try again, and call support if it keeps happening.");
    expect(logged).toHaveLength(1);
    expect(logged[0]).toMatch(
      new RegExp(`^GET /api/log.*: log-unread \\(problem ${problemId}\\) (Error|SameNameError) at src/`),
    );
    expect(await (await get(app, `/api/problems/${problemId}`)).json()).toEqual({
      problemId,
      sameAs: problemId,
      title: "The log couldn't be read",
      stuck: PROBLEM_WORDS["log-unread"].stuck,
      kept: "The app was only reading, so nothing was changed.",
      works: [PROBLEM_WORDS["log-unread"].works],
      canStartAgain: false,
    });
  });

  it("says first that the app has to be signed in to Google again, when that is why", async () => {
    const { app, fakes } = await build();
    await plantLog(fakes, 2026, planted);
    fakes.drive.parentOf = () => Promise.reject(new AuthError("Google token was revoked or has expired."));
    const res = await get(app, path);
    const { error } = (await res.json()) as Refused;
    expect([res.status, error]).toEqual([502, `${PROBLEM_WORDS["google-signed-out"].stuck} ${LOG_UNREADABLE}`]);
  });

  it("answers while Settings need fixing", async () => {
    const { app, fakes } = await build({ settings: { Signer: "" } });
    await plantLog(fakes, 2026, planted);
    expect(await (await get(app, "/api/lock")).json()).toMatchObject({ state: "unavailable" });

    expect((await get(app, path)).status).toBe(200);
  });

  it("answers while Settings need fixing in the installed app, whose shared drive only Settings name", async () => {
    // The real Drive port opens the drive by its name, so a program that names none can't open it.
    let fakes: FakePorts | null = null;
    const { app, fakes: built } = await build({
      settings: { Signer: "" },
      program: launchFromDataFolder(null),
      setup: (() => {
        const setup = new FakeSetup({ token: true, picked: TOOL });
        return { ports: setup, data: setup };
      })(),
      ports: (program) => ({
        ...fakes!,
        openDrive: async () => {
          if (program.sharedDriveName !== "Demo drive") throw new Error(`No shared drive "${program.sharedDriveName}"`);
          return fakes!.drive;
        },
      }),
    });
    fakes = built;
    await plantLog(built, 2026, planted);

    const res = await get(app, path);

    expect([res.status, await res.text()]).toEqual([200, expect.stringContaining("Fill categories")]);
  });

  it("shows dates and money in the program's formats while another setting needs fixing", async () => {
    const { app, fakes } = await build({
      settings: {
        Signer: "",
        "Date format": "MM/DD/YYYY",
        "Money format": "1.234,56 €",
        "Missing Receipt Form limit": "60,00 €",
      },
    });
    const change = row(RUN_ID, "2026-11-02T08:55:00Z", {
      change: `${RUN_ID}-1`,
      kind: "cell",
      where: "Finance sheet",
      tab: "(1) January 2026",
      row: 2,
      column: "Receipt",
      rowIs: "05.01.2026 · Demo Bank · 4,40 €",
      oldExact: { kind: "empty" },
      newExact: { kind: "text", text: "N/A" },
    });
    await plantLog(fakes, 2026, [...planted, change]);

    const text = await (await get(app, path)).text();

    expect(text).toContain("11/02/2026, 09:55");
    if (path !== "/api/log") expect(text).toContain("Demo Bank, 01/05/2026, 4,40 €, January");
  });

  it("answers 502 and names the setting when Shared drive names a drive the tool spreadsheet isn't on", async () => {
    const { app, fakes, logged } = await build();
    await plantLog(fakes, 2026, planted);
    // Drive finds the tool spreadsheet's folder by its ID on any drive, but a list answers for the opened drive alone.
    fakes.drive.findSpreadsheet = async () => null;
    fakes.drive.listFiles = async () => [];

    const res = await get(app, path);

    const { error, problemId } = (await res.json()) as Refused;
    expect([res.status, error]).toEqual([
      502,
      "Couldn't read the log. The Shared drive setting names a drive the tool spreadsheet isn't on. Call support.",
    ]);
    expect(logged).toHaveLength(1);
    expect(logged[0]).toMatch(
      new RegExp(
        `^GET /api/log.*: settings-need-fixing \\(problem ${problemId}\\) OtherDrive at src/app/server/routes/log\\.ts:\\d+`,
      ),
    );
    // The panel names the setting, and says what works of the log alone.
    expect(await (await get(app, `/api/problems/${problemId}`)).json()).toMatchObject({
      title: "The log couldn't be read",
      stuck: "Settings need fixing: Shared drive.",
      works: [PROBLEM_WORDS["log-unread"].works],
    });
  });

  it.each([
    ["none when a log is there", true, 0],
    ["one when neither year has a log", false, 1],
  ])("asks Drive whether the tool spreadsheet is on the drive: %s", async (_what, hasLog, times) => {
    const { app, fakes } = await build();
    if (hasLog) await plantLog(fakes, 2026, planted);
    const list = fakes.drive.listFiles.bind(fakes.drive);
    let lists = 0;
    fakes.drive.listFiles = async (folder) => {
      lists++;
      return list(folder);
    };

    expect((await get(app, path)).status).toBe(hasLog || path === "/api/log" ? 200 : 404);
    expect(lists).toBe(times);
  });

  it.each([
    ["free", "a log", false, true],
    ["held", "a log", true, true],
    ["free", "no log", false, false],
    ["held", "no log", true, false],
  ])("writes nothing, makes no log and leaves the lock, with the lock %s and %s", async (_l, _g, held, hasLog) => {
    const { app, fakes } = await build();
    await fakes.sheet(FINANCE).addMonth("(1) January 2026", [line("05.01.2026", "Demo Bank", "€4.40", "Bank Fees")]);
    if (hasLog) await plantLog(fakes, 2026, planted);
    if (held) plantLock(fakes);
    const state = () =>
      structuredClone({
        writes: fakes.spreadsheets.journal.length,
        sheets: [...new Set([TOOL, FINANCE, ...fakes.spreadsheets.ids()])].map((id) =>
          fakes.sheet(id).tabs.map((t) => [t.title, t.grid]),
        ),
        files: fakes.drive.files,
        folders: fakes.drive.folders,
        mail: fakes.gmail.modified,
      });
    const before = state();

    const res = await get(app, path);

    expect(res.status).toBe(hasLog || path === "/api/log" ? 200 : 404);
    expect(state()).toEqual(before);
  });
});

describe("a run going now", () => {
  const unfinished = [row(RUN_ID, "2026-11-02T08:55:00Z")];
  const tags = async (app: App) => (await ready(app)).entries.map((e) => e.tags);

  it("is Going Now while the lock record names it and is fresh, in the list and on its own", async () => {
    const { app, fakes } = await build();
    await plantLog(fakes, 2026, unfinished);
    plantLock(fakes);

    expect(await tags(app)).toEqual([["Going Now"]]);
    const one = (await (await get(app, `/api/log/runs/${RUN_ID}`)).json()) as LogRunView;
    expect(one.entry.tags).toEqual(["Going Now"]);
  });

  it("is the app's own run while it goes, with its changes so far, and then as it ended", async () => {
    const { app, fakes } = await build();
    const finance = fakes.sheet(FINANCE);
    await finance.addMonth("(1) January 2026", [line("05.01.2026", "Demo Bank", "€4.40", "Bank Fees")]);
    const write = finance.writeCells.bind(finance);
    let whileGoing: LogRunView | null = null;
    finance.writeCells = async (sheetId, writes) => {
      const { id } = (await ready(app)).entries[0]!;
      whileGoing = (await (await get(app, `/api/log/runs/${id}`)).json()) as LogRunView;
      await write(sheetId, writes);
    };

    await runToEnd(app);

    expect(whileGoing).toMatchObject({ entry: { tags: ["Going Now"] }, lines: [{ kind: "change" }] });
    expect((await ready(app)).entries).toMatchObject([{ ended: "Marked 1 row", tags: ["Last Run"] }]);
  });

  it("is Stopped once the record is stale, as the run banner takes it", async () => {
    const { app, fakes } = await build();
    await plantLog(fakes, 2026, unfinished);
    plantLock(fakes, "2026-11-02T08:30:00.000Z");

    expect(await (await get(app, "/api/lock")).json()).toEqual({ state: "free" });
    expect(await tags(app)).toEqual([["Stopped", "Changed Nothing"]]);
  });

  it("isn't called Stopped when it ends between the two reads: the lock is read before the log", async () => {
    const { app, fakes } = await build();
    const log = fakes.sheet(await plantLog(fakes, 2026, unfinished));
    plantLock(fakes);
    const read = log.readCells.bind(log);
    log.readCells = async (title, range) => {
      const cells = await read(title, range);
      // The run finishes and clears the lock just after its log was read.
      if (title === LOG_TAB) fakes.sheet(TOOL).tab(RUN_LOCK_TAB).grid[1] = [];
      return cells;
    };

    expect(await tags(app)).toEqual([["Going Now"]]);
  });

  /** Runs `then` once, just before the year's log is next read. */
  function beforeLogRead(fakes: FakePorts, logId: string, then: () => Promise<void>): void {
    const log = fakes.sheet(logId);
    const read = log.readCells.bind(log);
    let done = false;
    log.readCells = async (title, range) => {
      if (title === LOG_TAB && !done) {
        done = true;
        await then();
      }
      return read(title, range);
    };
  }
  const OLD = "20261101-095500-aaaaaa";
  const append = async (fakes: FakePorts, rows: string[][]) => {
    const store = new LogStore({ drive: fakes.drive, openSpreadsheet: async (id) => fakes.sheet(id) }, TOOL);
    await (await store.find(2026))!.append(rows);
  };

  it("isn't called Stopped when it starts between the two reads: the lock is read again", async () => {
    const { app, fakes } = await build();
    // An old stopped run, so the log holds one with no ending that no lock record names.
    const logId = await plantLog(fakes, 2026, [row(OLD, "2026-11-01T08:55:00Z")]);
    beforeLogRead(fakes, logId, async () => {
      plantLock(fakes);
      await append(fakes, unfinished);
    });

    expect(await tags(app)).toEqual([["Going Now"], ["Stopped", "Changed Nothing"]]);
  });

  it("isn't called Stopped when it starts between the two reads, as the run the lock named stops", async () => {
    const { app, fakes } = await build();
    const logId = await plantLog(fakes, 2026, [row(OLD, "2026-11-01T08:55:00Z")]);
    // The lock names the old run at the first read. Then that run stops, and a new one takes the lock.
    plantLock(fakes);
    fakes.sheet(TOOL).tab(RUN_LOCK_TAB).grid[1]![0] = cell(OLD);
    beforeLogRead(fakes, logId, async () => {
      plantLock(fakes);
      await append(fakes, unfinished);
    });

    expect(await tags(app)).toEqual([["Going Now"], ["Stopped", "Changed Nothing"]]);
  });

  it("isn't called going when it ends between the two reads, and its finishing row is in the log", async () => {
    const { app, fakes } = await build();
    const logId = await plantLog(fakes, 2026, unfinished);
    plantLock(fakes);
    beforeLogRead(fakes, logId, async () => {
      await append(fakes, [row(RUN_ID, "2026-11-02T08:59:00Z", { kind: "run finished", why: "Filled 0 categories" })]);
      fakes.sheet(TOOL).tab(RUN_LOCK_TAB).grid[1] = [];
    });

    expect((await ready(app)).entries).toMatchObject([{ ended: "Filled 0 categories", tags: ["Changed Nothing"] }]);
  });

  it("stays Going Now beside an old stopped run when it ends just after the log was read", async () => {
    const { app, fakes } = await build();
    const log = fakes.sheet(await plantLog(fakes, 2026, [row(OLD, "2026-11-01T08:55:00Z"), ...unfinished]));
    plantLock(fakes);
    const read = log.readCells.bind(log);
    log.readCells = async (title, range) => {
      const cells = await read(title, range);
      if (title === LOG_TAB) fakes.sheet(TOOL).tab(RUN_LOCK_TAB).grid[1] = [];
      return cells;
    };

    expect((await tags(app))[0]).toEqual(["Going Now"]);
  });

  it.each([
    ["once when every run in the log ended", ["run started", "run finished"] as const, 1],
    ["twice when one has no ending", ["run started"] as const, 2],
  ])("reads the lock %s", async (_what, kinds, times) => {
    const { app, fakes } = await build();
    await plantLog(
      fakes,
      2026,
      kinds.map((kind) => row(OLD, "2026-11-01T08:55:00Z", { kind })),
    );
    const tool = fakes.sheet(TOOL);
    const read = tool.readCells.bind(tool);
    let locks = 0;
    tool.readCells = async (title, range) => {
      if (title === RUN_LOCK_TAB) locks++;
      return read(title, range);
    };

    await ready(app);

    expect(locks).toBe(times);
  });
});

/** Every call to Google from here on: each method of the Drive and the sheets the app opens, and each time it opens the Drive. */
function callsTo(fakes: FakePorts): string[] {
  const calls: string[] = [];
  const counted = <T extends object>(target: T, name: string): T =>
    new Proxy(target, {
      get(_target, key) {
        const value = Reflect.get(target, key) as unknown;
        if (typeof value !== "function") return value;
        return (...args: unknown[]): unknown => {
          calls.push(`${name}.${String(key)} ${args.at(-1)}`);
          return (value as (...a: unknown[]) => unknown).apply(target, args);
        };
      },
    });
  const { openDrive, openSheets } = fakes;
  fakes.openDrive = async () => {
    calls.push("openDrive");
    return counted(await openDrive(), "drive");
  };
  fakes.openSheets = async (target) => counted(await openSheets(target), "sheets");
  return calls;
}

/** Adds rows to a year's log, as a run or a click does. */
async function addToLog(fakes: FakePorts, year: number, rows: string[][]): Promise<void> {
  const store = new LogStore({ drive: fakes.drive, openSpreadsheet: async (id) => fakes.sheet(id) }, TOOL);
  await (await store.find(year))!.append(rows);
}

/** A promise, and what settles it. */
function gate(): { open: () => void; opened: Promise<void> } {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => (open = resolve));
  return { open, opened };
}

describe("the read the newest list came from", () => {
  const id = (n: number) => `20261101-1000${String(n).padStart(2, "0")}-aaaaaa`;
  const change = (run: string, n: number) =>
    row(run, "2026-11-01T09:00:00Z", {
      change: `${run}-${n}`,
      kind: "label",
      where: "Gmail",
      what: { id: `mail-${n}` },
    });
  const ended = (run: string) => [
    row(run, "2026-11-01T09:00:00Z"),
    change(run, 1),
    row(run, "2026-11-01T09:01:00Z", { kind: "run finished", why: "Filled 1 category" }),
  ];
  const runs = (count: number) => Array.from({ length: count }, (_, n) => ended(id(n))).flat();
  const one = async (app: App, run: string) => {
    const res = await get(app, `/api/log/runs/${run}`);
    return [res.status, (await res.json()) as LogRunView] as const;
  };
  const latestProblem = async (app: App) => ((await (await get(app, "/api/support")).json()) as SupportView).problemId;

  it("tells every entry in it without asking Google again, also one on an earlier page", async () => {
    const { app, fakes } = await build();
    await plantLog(fakes, 2025, ended("20251230-100000-bbbbbb"));
    await plantLog(fakes, 2026, runs(25));
    const { entries } = await ready(app);
    const calls = callsTo(fakes);

    for (const run of [entries[0]!.id, id(0), "20251230-100000-bbbbbb"]) {
      const [status, view] = await one(app, run);
      expect([status, view.entry.id, view.lines.length]).toEqual([200, run, 1]);
    }

    expect(calls).toEqual([]);
  });

  it("gives the pages after it without asking Google again, and as they were then", async () => {
    const { app, fakes } = await build();
    await plantLog(fakes, 2026, runs(45));
    const first = await ready(app);
    await addToLog(fakes, 2026, ended(RUN_ID));
    const calls = callsTo(fakes);

    const second = await ready(app, `/api/log?before=${first.entries.at(-1)!.id}`);
    const third = await ready(app, `/api/log?before=${second.entries.at(-1)!.id}`);

    expect(calls).toEqual([]);
    expect([...first.entries, ...second.entries, ...third.entries].map((e) => e.id)).toEqual(
      Array.from({ length: 45 }, (_, n) => id(44 - n)),
    );
    expect([second.more, third.more]).toEqual([true, false]);
    expect([second.last, second.logUrl]).toEqual([first.last, first.logUrl]);
  });

  it("isn't there before a list was read: an earlier page and a line are read from the log", async () => {
    const { app, fakes } = await build();
    await plantLog(fakes, 2026, runs(25));
    const calls = callsTo(fakes);

    const page = await ready(app, `/api/log?before=${id(5)}`);

    expect(page.entries.map((e) => e.id)).toEqual([4, 3, 2, 1, 0].map(id));
    const asked = calls.length;
    expect(asked).toBeGreaterThan(0);
    expect((await one(app, id(5)))[0]).toBe(200);
    expect(calls.length).toBeGreaterThan(asked);
  });

  it("isn't the last word on an entry it doesn't hold: the logs are read again before the answer is 404", async () => {
    const { app, fakes } = await build();
    await plantLog(fakes, 2026, runs(3));
    await ready(app);
    await addToLog(fakes, 2026, ended(RUN_ID));

    expect((await one(app, RUN_ID))[0]).toBe(200);
    expect((await ready(app, `/api/log?before=${RUN_ID}`)).entries.map((e) => e.id)).toEqual([2, 1, 0].map(id));
    const calls = callsTo(fakes);
    for (const path of ["/api/log/runs/20261102-000000-ffffff", "/api/log?before=20261102-000000-ffffff"]) {
      calls.length = 0;
      const res = await get(app, path);
      expect([res.status, await res.json()]).toEqual([404, { error: NOT_IN_THE_LOG }]);
      expect(calls.filter((c) => c === `sheets.readCells ${LOG_TAB}`)).toHaveLength(1);
    }
  });

  it("stays the list's own: a read made for one entry doesn't take its place, and the next list's does", async () => {
    const { app, fakes } = await build();
    await plantLog(fakes, 2026, runs(1));
    await ready(app);
    // An undo of the run's change, as from another page, and then a new run.
    const undo = "20261102-090000-eeeeee";
    await addToLog(fakes, 2026, [
      row(undo, "2026-11-02T08:00:00Z", {
        change: `${undo}-1`,
        kind: "label",
        where: "Gmail",
        what: { id: "mail-1" },
        undoes: `${id(0)}-1`,
      }),
      ...ended(RUN_ID),
    ]);
    const undone = async () => (await one(app, id(0)))[1].lines.map((l) => l.kind === "change" && l.undone);

    expect((await one(app, RUN_ID))[0]).toBe(200);
    expect(await undone()).toEqual([null]);
    await ready(app);
    // The log doesn't say that all of it is back, so that undo broke off.
    expect(await undone()).toEqual([expect.stringMatching(/^Its undo on 02\.11\.2026 .* didn't finish$/)]);
    await addToLog(fakes, 2026, [
      row(undo, "2026-11-02T08:00:01Z", {
        change: `${undo}-1`,
        kind: "undo",
        where: "Tool spreadsheet",
        why: UNDONE_WHOLE,
        undoes: `${id(0)}-1`,
      }),
    ]);
    await ready(app);
    expect(await undone()).toEqual([expect.stringMatching(/^Undone on 02\.11\.2026/)]);
  });

  it("isn't used once Settings give another program, nor when they go back to the first", async () => {
    const { app, fakes } = await build();
    await plantLog(fakes, 2026, runs(1));
    const settings = fakes.sheet(TOOL).tabs.find((t) => t.grid[0]?.[0]?.text === "Setting")!;
    const dateFormat = async (value: string) => {
      settings.grid.find((r) => r[0]?.text === "Date format")![1] = cell(value);
      // The months screen's read, which reads Settings again.
      await get(app, "/api/months");
    };
    const when = async () => (await one(app, id(0)))[1].entry.when;
    await ready(app);
    expect(await when()).toMatch(/^01\.11\.2026/);

    await dateFormat("MM/DD/YYYY");
    const calls = callsTo(fakes);
    expect(await when()).toMatch(/^11\/01\/2026/);
    expect(calls).toContain(`sheets.readCells ${LOG_TAB}`);

    // Back with no list read in between, so only the program itself can keep the first list's read from being used.
    await dateFormat("DD.MM.YYYY");
    calls.length = 0;
    expect(await when()).toMatch(/^01\.11\.2026/);
    expect(calls).toContain(`sheets.readCells ${LOG_TAB}`);
  });

  it("isn't used once another tool spreadsheet is picked", async () => {
    const setup = new FakeSetup({ token: true, picked: TOOL });
    const { app, fakes } = await build({
      program: launchFromDataFolder(null),
      setup: { ports: setup, data: setup },
    });
    await plantLog(fakes, 2026, runs(1));
    // The other tool spreadsheet: its own folder, lock and Settings, and a log that has another run.
    const OTHER = "demo-tool-other";
    await fakes.sheet(OTHER).addTab(RUN_LOCK_TAB, [headerRow([...RUN_LOCK_HEADERS])]);
    const folder = fakes.drive.addPath(["2026 Demo Finances", "Demo test", "Other tool (test copy)"]);
    fakes.drive.placeSpreadsheet(folder, OTHER, "Other tool (test copy) – settings and state");
    await fillSettings(fakes, OTHER, PROGRAM);
    const store = new LogStore({ drive: fakes.drive, openSpreadsheet: async (s) => fakes.sheet(s) }, OTHER);
    const [first, ...rest] = ended(RUN_ID);
    await (await store.open(2026, () => first!)).log.append(rest);
    await ready(app);
    expect((await one(app, id(0)))[0]).toBe(200);

    setup.writePicked(OTHER);
    await get(app, "/api/months");

    expect((await one(app, id(0)))[0]).toBe(404);
    expect((await one(app, RUN_ID))[0]).toBe(200);
  });

  it("isn't one that failed: after it the log is asked again", async () => {
    const { app, fakes } = await build();
    const log = fakes.sheet(await plantLog(fakes, 2026, runs(1)));
    const read = log.readCells.bind(log);
    log.readCells = async () => {
      throw new Error("Sheets is down");
    };
    expect((await get(app, "/api/log")).status).toBe(502);
    expect((await get(app, `/api/log/runs/${id(0)}`)).status).toBe(502);
    log.readCells = read;

    expect((await one(app, id(0)))[0]).toBe(200);
  });

  it("stays when a later list can't be read, and answering from it isn't a good read of the log", async () => {
    const { app, fakes } = await build();
    const log = fakes.sheet(await plantLog(fakes, 2026, runs(25)));
    await ready(app);
    log.readCells = async () => {
      throw new Error("Sheets is down");
    };
    const failed = async () => ((await (await get(app, "/api/log")).json()) as Refused).problemId;
    const first = await failed();
    expect(first).toEqual(expect.any(String));

    expect((await one(app, id(24)))[0]).toBe(200);
    expect((await ready(app, `/api/log?before=${id(5)}`)).entries).toHaveLength(5);

    // Noted as a good read, the same failure would be a new problem.
    expect(await failed()).toBe(first);
    expect(await latestProblem(app)).toBe(first);
  });

  it("is the newest asked for, when two lists are read at once and the older one answers last", async () => {
    const { app, fakes } = await build();
    const log = fakes.sheet(await plantLog(fakes, 2026, runs(1)));
    const read = log.readCells.bind(log);
    const [slow, asked] = [gate(), gate()];
    // The first read has its rows before the new run's are in the log, and gives them only later.
    log.readCells = async (title, range) => {
      log.readCells = read;
      const cells = await read(title, range);
      asked.open();
      await slow.opened;
      return cells;
    };
    const older = ready(app);
    await asked.opened;
    await addToLog(fakes, 2026, ended(RUN_ID));
    const newer = await ready(app);
    slow.open();

    expect((await older).entries.map((e) => e.id)).toEqual([id(0)]);
    expect(newer.entries.map((e) => e.id)).toEqual([RUN_ID, id(0)]);
    const calls = callsTo(fakes);
    expect((await one(app, RUN_ID))[1].entry).toEqual(newer.entries[0]);
    expect(calls).toEqual([]);
  });

  it("isn't used for a run with no ending in it: that one is read again, and the list's others aren't", async () => {
    const { app, fakes } = await build();
    const stopped = row("20261101-080000-dddddd", "2026-11-01T07:00:00Z");
    await plantLog(fakes, 2026, [stopped, ...runs(1), row(RUN_ID, "2026-11-02T08:55:00Z")]);
    plantLock(fakes);
    expect((await ready(app)).entries.map((e) => e.tags[0])).toEqual(["Going Now", "Last Run", "Stopped"]);
    const calls = callsTo(fakes);
    for (const [run, read] of [
      [id(0), false],
      [RUN_ID, true],
      ["20261101-080000-dddddd", true],
    ] as const) {
      calls.length = 0;
      expect((await one(app, run))[0]).toBe(200);
      expect(calls.includes(`sheets.readCells ${LOG_TAB}`)).toBe(read);
    }

    // It ends before the lock's next poll, so the page has no reason to read its list again.
    await addToLog(fakes, 2026, [
      change(RUN_ID, 1),
      row(RUN_ID, "2026-11-02T08:59:00Z", { kind: "run finished", why: "Filled 1 category" }),
    ]);
    fakes.sheet(TOOL).tab(RUN_LOCK_TAB).grid[1] = [];

    expect((await one(app, RUN_ID))[1]).toMatchObject({ entry: { tags: ["Last Run"] }, lines: [{ kind: "change" }] });
  });

  it("still tells its entries once the year has turned, and the next list reads the new year's logs", async () => {
    const { app, fakes } = await build();
    await plantLog(fakes, 2025, ended("20251230-100000-bbbbbb"));
    await plantLog(fakes, 2026, runs(1));
    await ready(app);
    await fakes.clock.advance(60 * 24 * 60 * 60_000);
    expect(fakes.now().getFullYear()).toBe(2027);

    expect((await one(app, "20251230-100000-bbbbbb"))[0]).toBe(200);
    expect((await ready(app)).entries.map((e) => e.id)).toEqual([id(0)]);
    expect((await one(app, "20251230-100000-bbbbbb"))[0]).toBe(404);
  });
});

describe("what a read asks Google", () => {
  const START = row(RUN_ID, "2026-11-02T08:55:00Z");
  const END = row(RUN_ID, "2026-11-02T08:59:00Z", { kind: "run finished", why: "Filled 0 categories" });
  /** Holds the lock's first read until `until`. */
  function holdLock(fakes: FakePorts, until: Promise<void>): void {
    const tool = fakes.sheet(TOOL);
    const read = tool.readCells.bind(tool);
    let held = false;
    tool.readCells = async (title, range) => {
      if (title === RUN_LOCK_TAB && !held) {
        held = true;
        await until;
      }
      return read(title, range);
    };
  }

  it("is each thing once: the drive, the Tool folder, each year's log, the lock and the rows", async () => {
    const { app, fakes } = await build();
    await plantLog(fakes, 2025, [row("20251230-100000-aaaaaa", "2025-12-30T09:00:00Z", { kind: "run finished" })]);
    await plantLog(fakes, 2026, [START, END]);
    await get(app, "/api/lock");
    const calls = callsTo(fakes);

    await ready(app);

    expect(calls.filter((c) => !c.startsWith("sheets.")).sort()).toEqual([
      "drive.findSpreadsheet Log 2025",
      "drive.findSpreadsheet Log 2026",
      `drive.parentOf ${TOOL}`,
      "openDrive",
    ]);
    expect(calls.filter((c) => c.startsWith("sheets.readCells")).sort()).toEqual([
      `sheets.readCells ${LOG_TAB}`,
      `sheets.readCells ${LOG_TAB}`,
      `sheets.readCells ${RUN_LOCK_TAB}`,
    ]);
  });

  it("finds the logs while the lock is read, and reads no row before the lock has answered", async () => {
    const { app, fakes } = await build();
    await plantLog(fakes, 2026, [START, END]);
    await get(app, "/api/lock");
    const calls = callsTo(fakes);
    const lock = gate();
    holdLock(fakes, lock.opened);

    const list = ready(app);
    await vi.waitFor(() => expect(calls).toContain("drive.findSpreadsheet Log 2026"));
    // Everything that doesn't wait for the lock has run.
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(calls).not.toContain(`sheets.readCells ${LOG_TAB}`);
    lock.open();

    expect((await list).entries).toHaveLength(1);
    expect(calls).toContain(`sheets.readCells ${LOG_TAB}`);
  });

  it("looks for this year's log again when a run made it, and ended, while the lock was read", async () => {
    const { app, fakes } = await build();
    // The run began in last year's log, and goes on in this year's, which it makes.
    await plantLog(fakes, 2025, [START]);
    plantLock(fakes);
    const lookedFor = gate();
    holdLock(fakes, lookedFor.opened);
    const find = fakes.drive.findSpreadsheet.bind(fakes.drive);
    fakes.drive.findSpreadsheet = async (folder, name) => {
      const found = await find(folder, name);
      if (name === "Log 2026" && found === null) {
        fakes.drive.findSpreadsheet = find;
        await plantLog(fakes, 2026, [END]);
        fakes.sheet(TOOL).tab(RUN_LOCK_TAB).grid[1] = [];
        lookedFor.open();
      }
      return found;
    };

    expect((await ready(app)).entries).toMatchObject([{ ended: "Filled 0 categories", tags: ["Changed Nothing"] }]);
  });

  it("reads the new year's log when the year turns, and a run ends in it, while the lock was read", async () => {
    const { app, fakes } = await build();
    await fakes.clock.advance(new Date(2026, 11, 31, 23, 59, 59).getTime() - fakes.now().getTime());
    await plantLog(fakes, 2026, [START]);
    plantLock(fakes);
    await get(app, "/api/lock");
    const calls = callsTo(fakes);
    const lock = gate();
    holdLock(fakes, lock.opened);

    const list = ready(app);
    await vi.waitFor(() => expect(calls).toContain("drive.findSpreadsheet Log 2026"));
    await fakes.clock.advance(2_000);
    expect(fakes.now().getFullYear()).toBe(2027);
    await plantLog(fakes, 2027, [END]);
    fakes.sheet(TOOL).tab(RUN_LOCK_TAB).grid[1] = [];
    lock.open();

    expect((await list).entries).toMatchObject([{ ended: "Filled 0 categories", tags: ["Changed Nothing"] }]);
  });

  it("keeps one problem when neither the lock nor the log can be read, whichever fails first", async () => {
    const { app, fakes } = await build();
    await plantLog(fakes, 2026, [START]);
    const tool = fakes.sheet(TOOL);
    const read = tool.readCells.bind(tool);
    let wait = 0;
    tool.readCells = async (title, range) => {
      if (title !== RUN_LOCK_TAB) return read(title, range);
      await new Promise((resolve) => setTimeout(resolve, wait));
      throw new Error("Sheets is down");
    };
    fakes.drive.parentOf = async () => {
      await new Promise((resolve) => setTimeout(resolve, 10 - wait));
      throw new Error("Drive is down");
    };
    const failed = async () => ((await (await get(app, "/api/log")).json()) as Refused).problemId;

    const first = await failed();
    wait = 10;

    expect(first).toEqual(expect.any(String));
    expect(await failed()).toBe(first);
  });
});

describe("on the sandbox's demo month", WHOLE_CYCLE, () => {
  it("lists every run the tools and the app made, naming no tool, no row number and no bank identifier", async () => {
    const app = await opened(await staged("finished-demo"));
    const list = (await (await app.get("/api/log")).json()) as Extract<LogView, { state: "ready" }>;
    const runs = await Promise.all(
      list.entries.map(async (e) => (await (await app.get(`/api/log/runs/${e.id}`)).json()) as LogRunView),
    );

    expect(list.entries.map((e) => e.what)).toEqual(
      expect.arrayContaining(["Import the bank export", "File receipts", "Mark rows that need no receipt"]),
    );
    const imported = runs.find((r) => r.entry.what === "Import the bank export")!;
    expect(imported.lines).toEqual([
      expect.objectContaining({ what: "Imported bank lines into September 2026 and October 2026" }),
    ]);
    expect(list.entries.filter((e) => e.tags.includes("Last Run"))).toHaveLength(1);
    expect(runs.flatMap((r) => r.lines).filter((l) => l.kind === "more").length).toBeGreaterThan(0);
    const all = JSON.stringify([list.entries, runs]);
    expect(all).not.toMatch(
      /CLI|receipts-inbox|tool-setup|import-bank-statement|fill-categories|amazon-receipts|label-email|pull-email/,
    );
    expect(all).not.toMatch(/\brow \d/i);
    expect(all).not.toMatch(/DE\d{2}[ \d]{10}/);
  });
});
