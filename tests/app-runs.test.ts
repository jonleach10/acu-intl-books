// Seam 1 (#44, #53): the app's runs through its HTTP API, in-process on the fake ports. A run takes the run
// lock in the tool spreadsheet, does one month tab per step, tells its progress as server-sent events, and
// stops only between steps. Synthetic data: demo people, Macs and IDs.

import { describe, expect, it } from "vitest";
import type { MonthsView } from "../src/app/api";
import { createApp, type AppOptions } from "../src/app/server/app";
import { memoryAssets } from "../src/app/server/assets";
import { eventStream, FINISH_NOT_LOGGED, PREVIEW_WRITE } from "../src/app/server/runs";
import { UNEXPECTED_ERROR } from "../src/app/server/told";
import { FakeClock } from "../src/sandbox/fakes/clock";
import { parseConfig } from "../src/shared/config";
import { PROBLEM_WORDS } from "../src/shared/problem-report/codes";
import { type Program, programFromConfig } from "../src/shared/program";
import { RUN_LOCK_HEADERS, RUN_LOCK_TAB, readRecord, type LockRecord } from "../src/shared/run-lock/record";
import { fakePorts, type FakePorts } from "../src/sandbox/fakes/ports";
import { cell, headerRow, type FakeSheets } from "../src/sandbox/fakes/sheets";
import type { CellInfo } from "../src/shared/sheet-cells";
import { logRows } from "./helpers/log-rows";
import { logLine } from "./helpers/log-places";
import { fillSettings, listSheets, placeTestCopies } from "./helpers/settings";

const PORT = 4321;
const TOKEN = "made-at-launch-for-this-test";
const HOST = `127.0.0.1:${PORT}`;
const ORIGIN = `http://127.0.0.1:${PORT}`;
const FINANCE = "demo-test-copy";
const TOOL = "demo-tool-test";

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

/** A month tab's bank line: date, vendor, amount, Category, Details, Receipt. */
function line(date: string, vendor: string, amount: string, category = ""): CellInfo[] {
  return [cell(date), cell(vendor), cell(amount), cell(category), cell(""), cell("")];
}

/** `settings`: the Settings tab's Values to change from a filled one, by setting name. */
function build(opts: Partial<AppOptions> & { fakes?: FakePorts; settings?: Record<string, string> } = {}) {
  const fakes = opts.fakes ?? fakePorts(PROGRAM, { now: new Date("2026-11-02T09:00:00.000Z") });
  void fakes.sheet(TOOL).addTab(RUN_LOCK_TAB, [headerRow([...RUN_LOCK_HEADERS])]);
  // The tool spreadsheet in its Tool folder, where the run's log goes (#52b §2.9).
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
    ...opts,
  });
  return { app, fakes, logged, toolFolder };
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

/** Every event of a run, read from its stream until the stream ends after `done`. */
async function events(app: App, runId: string): Promise<{ type: string; [k: string]: unknown }[]> {
  const text = await (await get(app, `/api/runs/${runId}/events`)).text();
  return text
    .split("\n\n")
    .map((block) => block.split("\n").find((l) => l.startsWith("data: ")))
    .filter((l): l is string => l !== undefined)
    .map((l) => JSON.parse(l.slice("data: ".length)) as { type: string });
}

function lockRecord(fakes: FakePorts): LockRecord {
  return readRecord(
    fakes
      .sheet(TOOL)
      .tab(RUN_LOCK_TAB)
      .grid.map((r) => r.map((c) => c.text)),
  ).record;
}

/** Two month tabs with one bank fee each, and a row that needs a receipt. */
async function twoMonths(sheet: FakeSheets): Promise<void> {
  await sheet.addMonth("(1) January 2026", [
    line("05.01.2026", "Demo Bank", "€4.40", "Bank Fees"),
    line("06.01.2026", "Fiktiv Books", "€13.00"),
  ]);
  await sheet.addMonth("(2) February 2026", [line("05.02.2026", "Demo Bank", "€4.40", "Bank Fees")]);
}

describe("Settings that need fixing (#51, Q8)", () => {
  it("refuses a run, naming the setting, and writes nothing, while the months still show", async () => {
    const { app, fakes } = build({ settings: { Signer: "" } });
    await twoMonths(fakes.sheet(FINANCE));

    const lock = await (await get(app, "/api/lock")).json();
    const started = await post(app, "/api/runs", { kind: "mark-no-receipt" });

    expect(lock).toEqual({
      state: "unavailable",
      message: expect.stringContaining("Row 26, Signer: Fill in its Value."),
      problemId: expect.any(String),
    });
    expect(started.status).toBe(422);
    expect(((await started.json()) as { error: string }).error).toContain("Row 26, Signer: Fill in its Value.");
    expect(fakes.sheet(FINANCE).writes).toEqual([]);
    expect(fakes.sheet(TOOL).writes).toEqual([]);
    expect((await get(app, "/api/months")).status).toBe(200);
  });

  it("refuses a run while the test copy's list names another of the program's finance sheets", async () => {
    const other = "demo-next-year-sheet";
    const start = async (program: Program, body: object, testCopy = false) => {
      const { app, fakes } = build({ program });
      if (testCopy) placeTestCopies(fakes.drive, program, other);
      await listSheets(fakes, TOOL, [2026, `https://docs.google.com/spreadsheets/d/${other}/edit`]);
      await twoMonths(fakes.sheet(other));
      const answer = await post(app, "/api/runs", { kind: "mark-no-receipt", ...body });
      return { answer, sheet: fakes.sheet(other), app };
    };

    for (const body of [{}, { preview: true }]) {
      const { answer, sheet } = await start({ ...PROGRAM, otherSpreadsheetIds: [other] }, body);
      const { error } = (await answer.json()) as { error: string };
      expect(answer.status).toBe(422);
      expect(error).toContain("Finance sheets: The row for 2026 names production's finance sheet.");
      expect(error).not.toContain(other);
      expect([...sheet.writes, ...sheet.batches, ...sheet.reads]).toEqual([]);
    }

    // On a config that doesn't know the sheet, where it is in Drive stops it. In the test folder the same list lets the
    // run write there.
    const unknown = await start(PROGRAM, {});
    expect(unknown.answer.status).toBe(502);
    expect([...unknown.sheet.writes, ...unknown.sheet.batches, ...unknown.sheet.reads]).toEqual([]);
    const { answer, sheet, app } = await start(PROGRAM, {}, true);
    const { runId } = (await answer.json()) as { runId: string };
    await events(app, runId);
    expect(answer.status).toBe(202);
    expect(sheet.writes.length).toBeGreaterThan(0);
  });

  // Start is unavailable and the months screen reads only on load, so the run panel's lock poll is how the screen
  // finds out that the problem has gone.
  it("clears at the run panel's next lock poll once support fixes Settings", async () => {
    const { app, fakes } = build({ settings: { Signer: "" } });
    await get(app, "/api/months");
    expect(await (await get(app, "/api/lock")).json()).toMatchObject({ state: "unavailable" });

    // Signer is row 26 on the sheet: 0-based 25, Value in column B.
    const settings = (await fakes.sheet(TOOL).listTabs()).find((t) => t.title === "Settings")!;
    await fakes
      .sheet(TOOL)
      .writeCells(settings.sheetId, [{ row: 25, col: 1, value: { kind: "text", text: "The admin" } }]);

    expect(await (await get(app, "/api/lock")).json()).toEqual({ state: "free" });
  });

  it("clears at the run panel's next lock poll once Google can read the tool spreadsheet again", async () => {
    const { app, fakes } = build();
    const sheet = fakes.sheet(TOOL);
    const readCells = sheet.readCells.bind(sheet);
    let googleDown = true;
    sheet.readCells = async (title, range) => {
      if (googleDown) throw new Error("The service is currently unavailable.");
      return readCells(title, range);
    };
    await get(app, "/api/months");

    googleDown = false;

    expect(await (await get(app, "/api/lock")).json()).toEqual({ state: "free" });
  });

  it("still shows support's run with its banner, since the sheet is changing (story 18)", async () => {
    const { app, fakes } = build({ settings: { Signer: "" } });
    plantSupport(fakes);

    const lock = await (await get(app, "/api/lock")).json();

    expect(lock).toMatchObject({ state: "held", ours: false });
  });
});

describe("a run the admin starts", () => {
  it("takes the lock, marks each month in its own step, tells it as events, and clears the lock at the end", async () => {
    const { app, fakes } = build();
    await twoMonths(fakes.sheet(FINANCE));
    expect(await (await get(app, "/api/lock")).json()).toEqual({ state: "free" });

    const started = await post(app, "/api/runs", { kind: "mark-no-receipt" });

    expect(started.status).toBe(202);
    const { runId } = (await started.json()) as { runId: string };
    expect(await events(app, runId)).toEqual([
      { type: "step", n: 1, of: 2, name: "Marking (1) January 2026" },
      { type: "line", text: "(1) January 2026: 1 row marked" },
      { type: "step", n: 2, of: 2, name: "Marking (2) February 2026" },
      { type: "line", text: "(2) February 2026: 1 row marked" },
      { type: "done", outcome: "finished", counts: { marked: 2 } },
    ]);
    const sheet = fakes.sheet(FINANCE);
    expect([sheet.cellAt("(1) January 2026", 1, 5).text, sheet.cellAt("(1) January 2026", 2, 5).text]).toEqual([
      "N/A",
      "",
    ]);
    expect(sheet.cellAt("(2) February 2026", 1, 5).text).toBe("N/A");
    expect(lockRecord(fakes).run).toBe("");
  });

  it("tells the whole run again to a second connection, as a reload does", async () => {
    const { app, fakes } = build();
    await twoMonths(fakes.sheet(FINANCE));
    const { runId } = (await (await post(app, "/api/runs", { kind: "mark-no-receipt" })).json()) as { runId: string };

    const first = await events(app, runId);
    const second = await events(app, runId);

    expect(second).toEqual(first);
    expect(second.at(-1)).toMatchObject({ type: "done", outcome: "finished" });
    expect(await (await get(app, "/api/runs/current")).json()).toEqual({
      runId,
      kind: "mark-no-receipt",
      what: "Mark rows that need no receipt",
      state: "done",
      step: { n: 2, of: 2, name: "Marking (2) February 2026" },
      outcome: "finished",
      message: null,
      problemId: null,
    });
  });

  it("goes on to the end when the screen reloads mid-run and its events stream is cancelled", async () => {
    const { app, fakes } = build();
    await twoMonths(fakes.sheet(FINANCE));
    const finance = fakes.sheet(FINANCE);
    const { reached, release } = holdFirstWrite(finance);

    const runId = await startRun(app);
    await reached;
    const reader = (await get(app, `/api/runs/${runId}/events`)).body!.getReader();
    await reader.read();
    await reader.cancel(); // The admin reloads.
    release();

    expect((await events(app, runId)).at(-1)).toEqual({ type: "done", outcome: "finished", counts: { marked: 2 } });
    expect(finance.cellAt("(2) February 2026", 1, 5).text).toBe("N/A");
    expect(lockRecord(fakes).run).toBe("");
  });

  it("stops the heartbeat of an events stream the screen cancelled", async () => {
    const clock = new FakeClock(new Date("2026-11-02T09:00:00.000Z"));
    const run = {
      events: [{ type: "step" as const, n: 1, of: 2, name: "Marking (1) January 2026" }],
      listeners: new Set<never>(),
    };
    const reader = eventStream(run, clock).getReader();
    await reader.read();

    await reader.cancel();

    await expect(clock.advance(60_000)).resolves.toBeUndefined();
    expect(run.listeners.size).toBe(0);
  });

  it("ignores a Stop that arrives after the run ended, so a reload shows the run as ended", async () => {
    const { app, fakes } = build();
    await twoMonths(fakes.sheet(FINANCE));
    const runId = await startRun(app);
    await events(app, runId);

    await post(app, `/api/runs/${runId}/stop`);

    expect((await events(app, runId)).map((e) => e.type).at(-1)).toBe("done");
    expect(await (await get(app, "/api/runs/current")).json()).toMatchObject({ state: "done", outcome: "finished" });
  });

  it("refuses a start with what went wrong, and logs it, when Google can't say who is signed in", async () => {
    const { app, fakes, logged } = build();
    await twoMonths(fakes.sheet(FINANCE));
    fakes.whoAmI = async () => {
      throw new Error("Google didn't answer");
    };

    const res = await post(app, "/api/runs", { kind: "mark-no-receipt" });

    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({
      error: PROBLEM_WORDS["start-failed"].stuck,
      problemId: expect.any(String),
    });
    expect(logged).toEqual([
      expect.stringMatching(logLine("POST /api/runs: start-failed \\(problem [0-9a-f]{16}\\) Error")),
    ]);
    expect(fakes.sheet(TOOL).writes).toEqual([]);
    expect(fakes.sheet(FINANCE).writes).toEqual([]);
  });

  it("is refused while support's command-line run holds the lock, naming it, and writes nothing", async () => {
    const { app, fakes } = build();
    await twoMonths(fakes.sheet(FINANCE));
    plantSupport(fakes);

    const res = await post(app, "/api/runs", { kind: "mark-no-receipt" });

    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({
      error:
        "A run is going on another Mac: Fill categories, started by Support S (support@example.org) (CLI fill-categories) at 09:55 on 02.11.2026. 1 of 1: Fill categories. Try again when it finishes.",
    });
    expect(fakes.sheet(FINANCE).writes).toEqual([]);
    expect(lockRecord(fakes).run).toBe(SUPPORT_RUN);
  });

  it("stopped after a step and started again, ends as one straight run, and never writes a cell twice", async () => {
    const straight = build();
    await threeMonths(straight.fakes.sheet(FINANCE));
    await events(straight.app, await startRun(straight.app));

    // The first write waits until the stop has been asked for, so the run stops after step 1.
    const { app, fakes } = build();
    await threeMonths(fakes.sheet(FINANCE));
    const finance = fakes.sheet(FINANCE);
    const { reached, release } = holdFirstWrite(finance);

    const runId = await startRun(app);
    await reached;
    expect((await post(app, `/api/runs/${runId}/stop`)).status).toBe(202);
    release();
    const stopped = await events(app, runId);
    expect(stopped.map((e) => e.type)).toEqual(["step", "stopping", "line", "done"]);
    expect(stopped.at(-1)).toMatchObject({
      outcome: "stopped",
      message: "Stopped after step 1 of 3. What it did is kept.",
    });
    const firstCells = cellsWritten(finance.writes);

    await events(app, await startRun(app));

    expect(grids(finance)).toEqual(grids(straight.fakes.sheet(FINANCE)));
    const secondCells = cellsWritten(finance.writes).slice(firstCells.length);
    expect(secondCells.filter((c) => firstCells.includes(c))).toEqual([]);
    expect(lockRecord(fakes).run).toBe("");
  });

  it("ends failed when a step can't write, releases the lock, and a second start completes", async () => {
    const { app, fakes } = build();
    await twoMonths(fakes.sheet(FINANCE));
    fakes.sheet(FINANCE).throwOnTab = "(2) February 2026";

    const failed = await events(app, await startRun(app));

    expect(failed.at(-1)).toEqual({
      type: "done",
      outcome: "failed",
      counts: { marked: 1 },
      message: `Step 2 of 2 failed: ${UNEXPECTED_ERROR}`,
    });
    expect(lockRecord(fakes).run).toBe("");

    fakes.sheet(FINANCE).throwOnTab = null;
    expect((await events(app, await startRun(app))).at(-1)).toMatchObject({
      outcome: "finished",
      counts: { marked: 1 },
    });
  });

  it("refuses a start that doesn't come from the app's own page", async () => {
    const { app, fakes } = build();
    await twoMonths(fakes.sheet(FINANCE));

    const res = await app.request("/api/runs", {
      method: "POST",
      headers: { host: HOST, cookie: `books-token=${TOKEN}`, "content-type": "application/json" },
      body: JSON.stringify({ kind: "mark-no-receipt" }),
    });

    expect(res.status).toBe(403);
    expect(fakes.sheet(FINANCE).writes).toEqual([]);
    expect(fakes.sheet(TOOL).writes).toEqual([]);
  });

  it("answers 404 with what happened for a run it doesn't know, as after a restart", async () => {
    const { app } = build();

    const res = await get(app, "/api/runs/20261102-100000-abcdef/events");

    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "The app restarted during the run.", problemId: expect.any(String) });
  });
});

describe("while any run holds the lock (stories 14 and 18)", () => {
  it("shows the lock as held with the banner, and keeps the months readable", async () => {
    const { app, fakes } = build();
    await twoMonths(fakes.sheet(FINANCE));
    plantSupport(fakes);

    expect(await (await get(app, "/api/lock")).json()).toEqual({
      state: "held",
      ours: false,
      banner:
        "A run is going on another Mac: Fill categories, started by Support S (support@example.org) at 09:55 on 02.11.2026. 1 of 1: Fill categories. You can look around; changes wait until it finishes.",
    });
    expect((await get(app, "/api/months")).status).toBe(200);
  });

  it.each([
    ["free", false],
    ["held", true],
  ])("writes nothing anywhere on launch or on any GET, with the lock %s", async (_state, held) => {
    const { app, fakes } = build();
    await twoMonths(fakes.sheet(FINANCE));
    if (held) plantSupport(fakes);
    const toolWrites = fakes.sheet(TOOL).writes.length;

    await Promise.resolve(app.request(`/?token=${TOKEN}`, { headers: { host: HOST } }));
    const { items } = (await (await get(app, "/api/months")).json()) as MonthsView;
    const paths = [
      "/",
      "/api/months",
      `/api/items/${items.open[0]!.id}`,
      "/api/items/closed?month=2026-01",
      `/api/lines/${encodeURIComponent(items.open[0]!.line!.key!)}`,
      "/api/lock",
      "/api/runs/current",
      "/api/log",
      "/api/log/runs/none",
      "/api/undo/last-run",
      "/api/undo/changes/none",
      "/api/rules",
      "/api/claude/status",
    ];
    for (const path of paths) await get(app, path);

    expect([fakes.sheet(FINANCE).writes, fakes.sheet(FINANCE).batches]).toEqual([[], []]);
    expect([fakes.sheet(TOOL).writes.length, fakes.sheet(TOOL).batches]).toEqual([toolWrites, []]);
    // Nothing in Drive besides the two spreadsheets build() placed.
    expect([fakes.drive.files.filter((f) => ![TOOL, FINANCE].includes(f.id)), fakes.gmail.modified]).toEqual([[], []]);
  });

  it("says the lock can't be read when the tool spreadsheet has no Run lock tab, and refuses a start", async () => {
    const fakes = fakePorts(PROGRAM, { now: new Date("2026-11-02T09:00:00.000Z") });
    const { app } = build({ fakes });
    fakes.sheet(TOOL).tabs = fakes.sheet(TOOL).tabs.filter((t) => t.title !== RUN_LOCK_TAB);

    expect(await (await get(app, "/api/lock")).json()).toEqual({
      state: "unavailable",
      message: "The tool spreadsheet has no Run lock tab. Ask support to run tool-setup.",
      problemId: expect.any(String),
    });
    expect((await post(app, "/api/runs", { kind: "mark-no-receipt" })).status).toBe(422);
  });
});

// #52b step 10 (§2.9): the app's run writes through the path, under the lock's run ID, Via app.
describe("the app's run on the write path", () => {
  const ADMIN = "Demo admin (admin@example.org)";
  const kinds = async (fakes: FakePorts, toolFolder: string) => (await logRows(fakes, toolFolder)).map((r) => r.Kind);

  it("logs each marked cell under the lock's run ID, Via app and the signed-in person, one Change per row", async () => {
    const { app, fakes, toolFolder } = build();
    await twoMonths(fakes.sheet(FINANCE));

    const runId = await startRun(app);
    await events(app, runId);

    const rows = await logRows(fakes, toolFolder);
    expect(rows.map((r) => r.Kind)).toEqual([
      "log made",
      "run started",
      "cell",
      "cell",
      "cell",
      "cell",
      "run finished",
    ]);
    for (const row of rows.slice(1)) expect(row).toMatchObject({ Run: runId, Via: "app", Person: ADMIN });
    expect(rows[1]!.Why).toBe("Mark rows that need no receipt");
    expect(rows.at(-1)!.Why).toBe("Marked 2 rows");
    const cells = rows.filter((r) => r.Kind === "cell");
    expect(cells.map((r) => [r.Tab, r.Change])).toEqual([
      ["(1) January 2026", `${runId}-1`],
      ["(1) January 2026", `${runId}-1`],
      ["(2) February 2026", `${runId}-2`],
      ["(2) February 2026", `${runId}-2`],
    ]);
  });

  it("writes run started and run finished when it marks nothing (Q15 (b))", async () => {
    const { app, fakes, toolFolder } = build();
    await fakes.sheet(FINANCE).addMonth("(1) January 2026", [line("06.01.2026", "Fiktiv Books", "€13.00")]);

    await events(app, await startRun(app));

    expect(await kinds(fakes, toolFolder)).toEqual(["log made", "run started", "run finished"]);
  });

  it("has no run finished row when a step fails; the cells it was writing are logged first (Q1)", async () => {
    const { app, fakes, toolFolder } = build();
    await twoMonths(fakes.sheet(FINANCE));
    fakes.sheet(FINANCE).throwOnTab = "(2) February 2026";

    expect((await events(app, await startRun(app))).at(-1)).toMatchObject({ outcome: "failed" });

    // February's two rows are in the log though Sheets refused them: undo checks a cell before it acts (#55).
    expect(await kinds(fakes, toolFolder)).toEqual(["log made", "run started", "cell", "cell", "cell", "cell"]);
  });

  it("has no run finished row when the admin stops it", async () => {
    const { app, fakes, toolFolder } = build();
    await threeMonths(fakes.sheet(FINANCE));
    const { reached, release } = holdFirstWrite(fakes.sheet(FINANCE));

    const runId = await startRun(app);
    await reached;
    await post(app, `/api/runs/${runId}/stop`);
    release();

    expect((await events(app, runId)).at(-1)).toMatchObject({ outcome: "stopped" });
    expect((await kinds(fakes, toolFolder)).at(-1)).toBe("cell");
  });

  it("still finishes, with a line saying so, when its run finished row can't be logged", async () => {
    const { app, fakes, toolFolder } = build();
    await twoMonths(fakes.sheet(FINANCE));
    const runId = await startRun(app);
    await events(app, runId);
    // A second run, whose third append (run started, March's cells, run finished) fails.
    const log = fakes.sheet((await fakes.drive.findSpreadsheet(toolFolder, "Log 2026"))!);
    const append = log.batchUpdate.bind(log);
    let appends = 0;
    log.batchUpdate = async (requests) => {
      if (++appends === 3) throw new Error("Sheets is down");
      return append(requests);
    };
    await fakes.sheet(FINANCE).addMonth("(3) March 2026", [line("05.03.2026", "Demo Bank", "€4.40", "Bank Fees")]);

    const got = await events(app, await startRun(app));

    expect(got.at(-1)).toMatchObject({ type: "done", outcome: "finished" });
    expect(got.filter((e) => e.type === "line").at(-1)).toEqual({
      type: "line",
      text: `${FINISH_NOT_LOGGED}: ${UNEXPECTED_ERROR}`,
    });
    expect(lockRecord(fakes).run).toBe("");
  });

  it("fails its first step, writing nothing, when the log can't be reached", async () => {
    const { app, fakes } = build();
    await twoMonths(fakes.sheet(FINANCE));
    fakes.drive.parentOf = async () => {
      throw new Error("Drive is down"); // The Tool folder can't be found.
    };

    const done = (await events(app, await startRun(app))).at(-1);

    expect(done).toMatchObject({ outcome: "failed" });
    expect(done!.message).toBe(`Step 1 of 2 failed: ${UNEXPECTED_ERROR}`);
    expect(fakes.sheet(FINANCE).writes).toEqual([]);
    expect(lockRecord(fakes).run).toBe("");
  });
});

describe("a run's folder on this Mac", () => {
  it("is the app's working folder, for a run's steps and for its preview's", async () => {
    const given: string[] = [];
    const { app } = build({
      workFolder: "/demo/data/cache",
      runKinds: {
        "saves-files": {
          what: "A demo run",
          usesAmazon: false,
          steps: async ({ workFolder }) => {
            given.push(`run ${workFolder}`);
            return [];
          },
          preview: async ({ workFolder }) => {
            given.push(`preview ${workFolder}`);
            return [];
          },
          finished: () => "Done",
        },
      },
    });

    for (const more of [{}, { preview: true }]) {
      const res = await post(app, "/api/runs", { kind: "saves-files", ...more });
      expect(res.status).toBe(202);
      await events(app, ((await res.json()) as { runId: string }).runId);
    }

    expect(given).toEqual(["run /demo/data/cache", "preview /demo/data/cache"]);
  });
});

// A preview of the run, so it can be tried on the test copy before a live run.
describe("a preview of the run", () => {
  it("runs one step per month tab, says what it would mark, and counts under the same key", async () => {
    const { app, fakes } = build();
    await twoMonths(fakes.sheet(FINANCE));

    const started = await post(app, "/api/runs", { kind: "mark-no-receipt", preview: true });

    expect(started.status).toBe(202);
    const { runId } = (await started.json()) as { runId: string };
    expect(await events(app, runId)).toEqual([
      { type: "step", n: 1, of: 2, name: "Previewing (1) January 2026" },
      { type: "line", text: "(1) January 2026: would mark 1 row" },
      { type: "step", n: 2, of: 2, name: "Previewing (2) February 2026" },
      { type: "line", text: "(2) February 2026: would mark 1 row" },
      { type: "done", outcome: "finished", counts: { marked: 2 }, preview: true },
    ]);
    expect(await (await get(app, "/api/runs/current")).json()).toEqual({
      runId,
      kind: "mark-no-receipt",
      what: "Mark rows that need no receipt (preview)",
      state: "done",
      step: { n: 2, of: 2, name: "Previewing (2) February 2026" },
      outcome: "finished",
      message: null,
      problemId: null,
      preview: true,
    });
  });

  it("counts what a live run on the same rows marks", async () => {
    const preview = build();
    const live = build();
    await threeMonths(preview.fakes.sheet(FINANCE));
    await threeMonths(live.fakes.sheet(FINANCE));

    const previewed = (await events(preview.app, await startRun(preview.app, { preview: true }))).at(-1);
    const marked = (await events(live.app, await startRun(live.app))).at(-1);
    // And a live run after the preview, on the preview's own sheet.
    const after = (await events(preview.app, await startRun(preview.app))).at(-1);

    expect(previewed).toMatchObject({ outcome: "finished", counts: { marked: 3 }, preview: true });
    expect(marked).toEqual({ type: "done", outcome: "finished", counts: { marked: 3 } });
    expect(after).toEqual(marked);
  });

  it("writes nothing to the finance sheet, Drive, Gmail or the log; it only takes and releases the lock", async () => {
    const { app, fakes } = build();
    await twoMonths(fakes.sheet(FINANCE));
    const toolWrites = fakes.sheet(TOOL).writes.length;
    const before = grids(fakes.sheet(FINANCE));

    const runId = await startRun(app, { preview: true });
    await events(app, runId);

    expect([fakes.sheet(FINANCE).writes, fakes.sheet(FINANCE).batches]).toEqual([[], []]);
    expect(grids(fakes.sheet(FINANCE))).toEqual(before);
    // The tool spreadsheet: the lock taken under the preview's run ID and released, and nothing else.
    const lockWrites = fakes.sheet(TOOL).writes.slice(toolWrites);
    expect(lockWrites.length).toBeGreaterThan(0);
    expect(new Set(lockWrites.map((w) => w.title))).toEqual(new Set([RUN_LOCK_TAB]));
    expect(lockWrites.some((w) => w.writes.some((c) => c.value.kind === "text" && c.value.text === runId))).toBe(true);
    expect(fakes.sheet(TOOL).batches).toEqual([]);
    expect(lockRecord(fakes).run).toBe("");
    // No log made, so no run started, run finished or Change rows; and nothing in Gmail.
    expect([fakes.drive.files.filter((f) => ![TOOL, FINANCE].includes(f.id)), fakes.gmail.modified]).toEqual([[], []]);
  });

  it("writes no log rows when the log already exists", async () => {
    const { app, fakes, toolFolder } = build();
    await twoMonths(fakes.sheet(FINANCE));
    await events(app, await startRun(app));
    const rows = (await logRows(fakes, toolFolder)).length;
    await fakes.sheet(FINANCE).addMonth("(3) March 2026", [line("05.03.2026", "Demo Bank", "€4.40", "Bank Fees")]);

    const done = (await events(app, await startRun(app, { preview: true }))).at(-1);

    expect(done).toMatchObject({ counts: { marked: 1 }, preview: true });
    expect((await logRows(fakes, toolFolder)).length).toBe(rows);
    expect(fakes.sheet(FINANCE).cellAt("(3) March 2026", 1, 5).text).toBe("");
  });

  it.each([false, "true", 1, null, {}])("refuses preview %j with 422 and starts nothing", async (preview) => {
    const { app, fakes } = build();
    await twoMonths(fakes.sheet(FINANCE));
    const toolWrites = fakes.sheet(TOOL).writes.length;

    const res = await post(app, "/api/runs", { kind: "mark-no-receipt", preview });

    expect(res.status).toBe(422);
    expect(await res.json()).toEqual({ error: "preview must be true when given" });
    expect(fakes.sheet(TOOL).writes.length).toBe(toolWrites);
    expect(fakes.sheet(FINANCE).writes).toEqual([]);
    expect(await (await get(app, "/api/runs/current")).json()).toBeNull();
  });

  it("refuses a preview of a kind that has none with 422, and starts nothing", async () => {
    const { app, fakes } = build({
      runKinds: {
        "no-preview": { what: "A demo run", usesAmazon: false, steps: async () => [], finished: () => "Done" },
      },
    });
    const toolWrites = fakes.sheet(TOOL).writes.length;

    const res = await post(app, "/api/runs", { kind: "no-preview", preview: true });

    expect(res.status).toBe(422);
    expect(await res.json()).toEqual({ error: "A demo run has no preview" });
    expect(fakes.sheet(TOOL).writes.length).toBe(toolWrites);
    expect(await (await get(app, "/api/runs/current")).json()).toBeNull();
  });

  it("fails a preview step that tries to write, before the write reaches the sheet, and logs nothing", async () => {
    const { app, fakes } = build({
      runKinds: {
        "writes-in-preview": {
          what: "A demo run",
          usesAmazon: false,
          steps: async () => [],
          finished: () => "Done",
          preview: async ({ sheets }) => [
            {
              name: "Writing anyway",
              run: async () => {
                const [tab] = await sheets.listTabs();
                await sheets.writeCells(tab!.sheetId, [{ row: 1, col: 5, value: { kind: "text", text: "N/A" } }]);
              },
            },
          ],
        },
      },
    });
    await twoMonths(fakes.sheet(FINANCE));

    const res = await post(app, "/api/runs", { kind: "writes-in-preview", preview: true });
    const done = (await events(app, ((await res.json()) as { runId: string }).runId)).at(-1);

    expect(done).toEqual({
      type: "done",
      outcome: "failed",
      counts: {},
      message: `Step 1 of 1 failed: ${PREVIEW_WRITE}`,
      preview: true,
    });
    expect([fakes.sheet(FINANCE).writes, fakes.sheet(FINANCE).batches]).toEqual([[], []]);
    expect(fakes.drive.files.filter((f) => ![TOOL, FINANCE].includes(f.id))).toEqual([]);
    expect(lockRecord(fakes).run).toBe("");
  });

  // This Mac's own process is running here, so the app's own run holds the lock (build()'s Mac reads as restarted).
  const alive = { thisMac: { host: "Admin-Mac#aaaabbbb", pid: 4242, processAlive: () => true } };

  it("is refused with 409 while a live run holds the lock", async () => {
    const { app, fakes } = build(alive);
    await twoMonths(fakes.sheet(FINANCE));
    const { reached, release } = holdFirstWrite(fakes.sheet(FINANCE));
    const runId = await startRun(app);
    await reached;

    const res = await post(app, "/api/runs", { kind: "mark-no-receipt", preview: true });
    release();

    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toMatch(/^A run is going: Mark rows that need no receipt,/);
    expect((await events(app, runId)).at(-1)).toEqual({ type: "done", outcome: "finished", counts: { marked: 2 } });
  });

  it("holds the lock, so a live run is refused with 409 while a preview goes", async () => {
    const { app, fakes } = build(alive);
    await twoMonths(fakes.sheet(FINANCE));
    const { reached, release } = holdFirstRead(fakes.sheet(FINANCE), "(1) January 2026");
    const runId = await startRun(app, { preview: true });
    await reached;

    const res = await post(app, "/api/runs", { kind: "mark-no-receipt" });
    release();

    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toMatch(
      /^A run is going: Mark rows that need no receipt \(preview\),/,
    );
    expect((await events(app, runId)).at(-1)).toMatchObject({ outcome: "finished", preview: true });
    expect(fakes.sheet(FINANCE).writes).toEqual([]);
  });

  it("stops after a step when asked, and still writes nothing", async () => {
    const { app, fakes } = build();
    await threeMonths(fakes.sheet(FINANCE));
    const { reached, release } = holdFirstRead(fakes.sheet(FINANCE), "(1) January 2026");
    const runId = await startRun(app, { preview: true });
    await reached;

    expect((await post(app, `/api/runs/${runId}/stop`)).status).toBe(202);
    release();

    expect((await events(app, runId)).at(-1)).toMatchObject({
      outcome: "stopped",
      counts: { marked: 1 },
      preview: true,
    });
    expect(fakes.sheet(FINANCE).writes).toEqual([]);
    expect(lockRecord(fakes).run).toBe("");
  });
});

const SUPPORT_RUN = "20261102-095500-cccccc";

/** Support's command-line run, refreshed a minute ago, from another Mac. */
function plantSupport(fakes: FakePorts): void {
  fakes.sheet(TOOL).tab(RUN_LOCK_TAB).grid[1] = [
    SUPPORT_RUN,
    "Support S (support@example.org)",
    "CLI fill-categories",
    "Fill categories",
    "2026-11-02T09:55:00+00:00",
    "2026-11-02T08:59:00.000Z",
    "1 of 1: Fill categories",
    "Support-Mac#sssstttt:101",
  ].map((t) => cell(t));
}

async function startRun(app: App, more: { preview?: true } = {}): Promise<string> {
  const res = await post(app, "/api/runs", { kind: "mark-no-receipt", ...more });
  if (res.status !== 202) throw new Error(`start answered ${res.status}: ${await res.text()}`);
  return ((await res.json()) as { runId: string }).runId;
}

/** Holds the sheet's first write: `reached` resolves when the run gets there, and `release` lets it go on. */
function holdFirstWrite(sheet: FakeSheets): { reached: Promise<void>; release: () => void } {
  let release = (): void => {};
  const gate = new Promise<void>((resolve) => (release = resolve));
  let arrive = (): void => {};
  const reached = new Promise<void>((resolve) => (arrive = resolve));
  const writeCells = sheet.writeCells.bind(sheet);
  sheet.writeCells = async (sheetId, writes) => {
    if (sheet.writes.length === 0) {
      arrive();
      await gate;
    }
    return writeCells(sheetId, writes);
  };
  return { reached, release };
}

/** Holds the sheet's first full read of `tab`: as holdFirstWrite, for a preview, which only reads. */
function holdFirstRead(sheet: FakeSheets, tab: string): { reached: Promise<void>; release: () => void } {
  let release = (): void => {};
  const gate = new Promise<void>((resolve) => (release = resolve));
  let arrive = (): void => {};
  const reached = new Promise<void>((resolve) => (arrive = resolve));
  const readCells = sheet.readCells.bind(sheet);
  let held = false;
  sheet.readCells = async (title, range) => {
    if (!held && title === tab && range === undefined) {
      held = true;
      arrive();
      await gate;
    }
    return readCells(title, range);
  };
  return { reached, release };
}

async function threeMonths(sheet: FakeSheets): Promise<void> {
  await twoMonths(sheet);
  await sheet.addMonth("(3) March 2026", [line("05.03.2026", "Demo Bank", "€4.40", "Bank Fees")]);
}

/** Every cell a set of writeCells calls wrote, as "tab sheetId:row:col". */
function cellsWritten(writes: FakeSheets["writes"]): string[] {
  return writes.flatMap((w) => w.writes.map((c) => `${w.title}:${c.row}:${c.col}`));
}

function grids(sheet: FakeSheets): string[][][] {
  return sheet.tabs.map((t) => t.grid.map((r) => r.map((c) => c.text)));
}
