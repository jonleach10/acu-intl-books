// A run refuses the wrong tool spreadsheet before it takes the lock (#432): what tells production's from the test
// copy's, what a rename does, and what the check reads. On the fakes, except the count of Google requests, which is on
// the Google stand-in. tests/every-tool-right-spreadsheet.test.ts runs every tool. Synthetic data only.

import { OAuth2Client } from "google-auth-library";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app/server/app";
import { memoryAssets } from "../src/app/server/assets";
import { AppRuns, RUN_KINDS } from "../src/app/server/runs";
import { FakeClock } from "../src/sandbox/fakes/clock";
import { FakeMacText } from "../src/sandbox/fakes/mac-text";
import { fakePorts, type FakePorts } from "../src/sandbox/fakes/ports";
import { memoryScanDisk } from "../src/sandbox/fakes/scan-disk";
import { FakeSetup } from "../src/sandbox/fakes/setup";
import { cell, FakeSheets, headerRow } from "../src/sandbox/fakes/sheets";
import { parseConfig, receiptsInboxPath, resolveDriveTarget } from "../src/shared/config";
import { ITEM_COLUMNS, ITEMS_TAB } from "../src/shared/items/line";
import { launchFromDataFolder, type Program, programFromConfig } from "../src/shared/program";
import { realPorts } from "../src/shared/real-ports";
import { type LockPorts, takeLock } from "../src/shared/run-lock/lock";
import { type Claimant, RUN_LOCK_HEADERS, RUN_LOCK_TAB } from "../src/shared/run-lock/record";
import { SETTINGS_TAB } from "../src/shared/settings";
import { type Whose, whoseByName, whoseBySettings } from "../src/shared/tool-spreadsheet";
import { startGoogleStandIn } from "./google-stand-in";
import { fillSettings, listSheets } from "./helpers/settings";

const NOW = new Date("2026-12-22T10:00:00.000Z");
const PRODUCTION_NAME = "Finance tool – settings and state";
const TEST_COPY_NAME = "Finance tool (test copy) – settings and state";

/** A Settings tab's cells holding only these settings. */
const settings = (values: Record<string, string>) =>
  [["Setting", "Value", "What it is"], ...Object.entries(values).map(([k, v]) => [k, v, ""])].map((row) =>
    row.map((text) => cell(text)),
  );
const PRODUCTION_SETTINGS = { "Shared drive": "Demo drive", "Test folder": "" };
const TEST_COPY_SETTINGS = { "Shared drive": "Demo drive", "Test folder": "Demo test" };

describe("whose a tool spreadsheet is, by its name", () => {
  it.each<[string, Whose | null]>([
    [PRODUCTION_NAME, "production"],
    [TEST_COPY_NAME, "test copy"],
    // tool-setup's --folder-name, and the demo environment's own folder names.
    ["Books – settings and state", "production"],
    ["Books (test copy) – settings and state", "test copy"],
    [`${TEST_COPY_NAME} `, "test copy"],
    [`Copy of ${TEST_COPY_NAME}`, "test copy"],
    // Renamed: the name doesn't say.
    ["Finance tool (test copy)", null],
    ["Finance tool (test copy) - settings and state", null],
    ["Our finance tool", null],
    ["", null],
  ])("%j: %s", (name, whose) => {
    expect(whoseByName(name)).toBe(whose);
  });
});

describe("whose a tool spreadsheet is, by its Settings", () => {
  it.each<[string, Record<string, string>, Whose | null]>([
    ["a Test folder is the test copy's", TEST_COPY_SETTINGS, "test copy"],
    ["a blank one is production's once the Shared drive is filled in", PRODUCTION_SETTINGS, "production"],
    ["a blank one says nothing before that", { "Shared drive": "", "Test folder": "" }, null],
    ["a Finance sheet left from before the list says nothing", { "Finance sheet": "demo", "Test folder": "" }, null],
    ["no rows say nothing", {}, null],
  ])("%s", (_what, values, whose) => {
    expect(whoseBySettings(settings(values))).toBe(whose);
  });

  it("an empty tab says nothing, and neither does a Test folder in two rows", () => {
    expect(whoseBySettings([])).toBeNull();
    const twice = [...settings(PRODUCTION_SETTINGS), ...settings({ "Test folder": "Demo test" }).slice(1)];
    expect(whoseBySettings(twice)).toBeNull();
  });
});

const WHO: Claimant = {
  person: "Support S",
  via: "CLI demo",
  what: "A demo run",
  host: "Support-Mac#sssstttt",
  pid: 1,
};
const KEY = { production: "toolSpreadsheetId", "test copy": "testToolSpreadsheetId" } as const;

/** A tool spreadsheet with a Run lock tab, and Settings when given, that notes every call in order. */
function toolSheet(name: string, values: Record<string, string> | null) {
  const sheets = new FakeSheets();
  sheets.name = name;
  void sheets.addTab(RUN_LOCK_TAB, [headerRow([...RUN_LOCK_HEADERS])]);
  if (values !== null) void sheets.addTab(SETTINGS_TAB, settings(values));
  const calls: string[] = [];
  const noted: LockPorts["sheets"] = {
    overview: () => (calls.push("overview"), sheets.overview()),
    listTabs: () => (calls.push("listTabs"), sheets.listTabs()),
    readCells: (title, range) => (calls.push(`read ${title}`), sheets.readCells(title, range)),
    writeCells: (id, writes) => (calls.push("write"), sheets.writeCells(id, writes)),
  };
  const take = (whose: Whose | null) =>
    takeLock(
      { sheets: noted, whose, clock: new FakeClock(NOW), processAlive: () => false, randomHex: () => "000001" },
      WHO,
      { dateFormat: "DD.MM.YYYY" },
    );
  return { sheets, calls, take };
}

const LOCK_CALLS = ["overview", `read ${RUN_LOCK_TAB}`, "write", `read ${RUN_LOCK_TAB}`];

describe("taking the lock in a tool spreadsheet that still has its name", () => {
  it.each<[Whose, string]>([
    ["production", PRODUCTION_NAME],
    ["test copy", TEST_COPY_NAME],
  ])("%s's own: takes it, with Settings not filled in yet or with no Settings tab", async (whose, name) => {
    expect((await toolSheet(name, {}).take(whose)).kind).toBe("held");
    const { calls, take } = toolSheet(name, null);
    expect((await take(whose)).kind).toBe("held");
    expect(calls).toEqual(LOCK_CALLS);
  });

  it("the test copy's own: isn't asked its Settings", async () => {
    const { calls, take } = toolSheet(TEST_COPY_NAME, TEST_COPY_SETTINGS);
    expect((await take("test copy")).kind).toBe("held");
    expect(calls).toEqual(LOCK_CALLS);
  });

  it("production's own: is asked its Settings too, one read more", async () => {
    const { calls, take } = toolSheet(PRODUCTION_NAME, PRODUCTION_SETTINGS);
    expect((await take("production")).kind).toBe("held");
    expect(calls).toEqual(["overview", `read ${SETTINGS_TAB}`, ...LOCK_CALLS.slice(1)]);
  });

  it.each<[Whose, string, string]>([
    [
      "test copy",
      PRODUCTION_NAME,
      `config.json's "testToolSpreadsheetId" names production's tool spreadsheet, not the test copy's, going by its name. ` +
        `Nothing was written. Check that ID: it may be swapped with "toolSpreadsheetId". If the ID is right, rename the ` +
        `spreadsheet in Google Drive so its name ends in " (test copy) – settings and state". Then run again.`,
    ],
    [
      "production",
      TEST_COPY_NAME,
      `config.json's "toolSpreadsheetId" names the test copy's tool spreadsheet, not production's, going by its name. ` +
        `Nothing was written. Check that ID: it may be swapped with "testToolSpreadsheetId". If the ID is right, rename the ` +
        `spreadsheet in Google Drive so its name ends in " – settings and state", without "(test copy)". Then run again.`,
    ],
  ])("the other one's, for %s: refuses after one read, and says what to do", async (whose, name, message) => {
    const { calls, take } = toolSheet(name, null);
    await expect(take(whose)).rejects.toThrow(message);
    expect(calls).toEqual(["overview"]);
  });

  it("the wrong one is refused as the wrong one, even while another run holds its lock", async () => {
    const { sheets, take } = toolSheet(PRODUCTION_NAME, null);
    const at = NOW.toISOString();
    const held = ["demo-run", "Admin A", "app", "A run", at, at, "1 of 1", "Admin-Mac#aaaabbbb:2"];
    sheets.tab(RUN_LOCK_TAB).grid[1] = held.map((text) => cell(text));
    await expect(take("test copy")).rejects.toThrow("names production's tool spreadsheet");
  });
});

describe("taking the lock in a tool spreadsheet a person renamed", () => {
  const RENAMED = "Our finance tool";

  it.each<[Whose, Record<string, string>]>([
    ["production", PRODUCTION_SETTINGS],
    ["test copy", TEST_COPY_SETTINGS],
  ])("%s's own: takes it, for one read of Settings", async (whose, values) => {
    const { calls, take } = toolSheet(RENAMED, values);
    expect((await take(whose)).kind).toBe("held");
    expect(calls).toEqual(["overview", `read ${SETTINGS_TAB}`, ...LOCK_CALLS.slice(1)]);
  });

  it.each<[Whose, Record<string, string>]>([
    ["production", TEST_COPY_SETTINGS],
    ["test copy", PRODUCTION_SETTINGS],
  ])("the other one's, for %s: refuses, going by its Settings", async (whose, values) => {
    const { sheets, take } = toolSheet(RENAMED, values);
    await expect(take(whose)).rejects.toThrow(
      new RegExp(`^config\\.json's "${KEY[whose]}" names .*, going by the Test folder in its Settings\\. `),
    );
    expect(sheets.writes).toEqual([]);
  });

  // Each keeps the ending but not the exact mark, so its name reads as production's.
  it.each([
    PRODUCTION_NAME,
    "Finance tool (Test copy) – settings and state",
    "Finance tool TEST – settings and state",
    "Finance tool (test copy) old – settings and state",
    "Finance tool (test copy)  – settings and state",
  ])("the test copy's, renamed %j: a production run refuses, and says what to do", async (name) => {
    const { sheets, calls, take } = toolSheet(name, TEST_COPY_SETTINGS);
    await expect(take("production")).rejects.toThrow(
      `config.json's "toolSpreadsheetId" names the test copy's tool spreadsheet, not production's, going by the Test ` +
        `folder in its Settings. Nothing was written. Check that ID: it may be swapped with "testToolSpreadsheetId". If ` +
        `the ID is right, clear the Test folder in its Settings. Then run again.`,
    );
    expect(calls).toEqual(["overview", `read ${SETTINGS_TAB}`]);

    // What the message says to do works.
    const row = sheets.tab(SETTINGS_TAB).grid.find((cells) => cells[0]!.text === "Test folder")!;
    row[1] = cell("");
    expect((await take("production")).kind).toBe("held");
  });

  it.each<[string, Record<string, string> | null]>([
    ["no Settings tab", null],
    ["Settings not filled in yet", { "Shared drive": "", "Test folder": "" }],
  ])("with %s: refuses, since nothing says whose it is, and says what to do", async (_what, values) => {
    const { sheets, take } = toolSheet(RENAMED, values);
    await expect(take("production")).rejects.toThrow(
      `config.json's "toolSpreadsheetId" names a spreadsheet that can't be recognized as production's tool spreadsheet: ` +
        `neither its name nor its Settings say whose it is. Nothing was written. Check that ID. If the ID is right, rename`,
    );
    expect(sheets.writes).toEqual([]);

    // What the message says to do works: the name decides first.
    sheets.name = PRODUCTION_NAME;
    expect((await take("production")).kind).toBe("held");
  });
});

describe("the real Sheets client", () => {
  it("reads the name and the tabs in one request, and nothing else for the check", async () => {
    const standIn = await startGoogleStandIn({ driveName: "Demo drive" });
    try {
      const auth = new OAuth2Client({ clientId: "stand-in", clientSecret: "stand-in" });
      auth.setCredentials({ access_token: "stand-in-token", expiry_date: Date.now() + 3_600_000 });
      const id = await standIn.drive.createSpreadsheet(standIn.drive.addPath(["Finance tool"]), PRODUCTION_NAME);
      await standIn.spreadsheets.sheet(id).addTab(RUN_LOCK_TAB, [headerRow([...RUN_LOCK_HEADERS])]);
      const sheets = await realPorts(PROGRAM, async () => auth, { google: standIn.target }).openSheets({
        id,
        isProduction: true,
        label: "demo",
      });

      expect(await sheets.overview()).toEqual({ name: PRODUCTION_NAME, tabs: await sheets.listTabs() });
      expect(standIn.requests.map((r) => new URLSearchParams(r.query).get("fields"))).toEqual([
        "properties.title,sheets.properties(sheetId,title,index,hidden,gridProperties(rowCount,columnCount))",
        "sheets.properties(sheetId,title,index,hidden,gridProperties(rowCount,columnCount))",
      ]);

      const ports = { sheets, clock: new FakeClock(NOW), processAlive: () => false };
      standIn.requests.length = 0;
      await expect(takeLock({ ...ports, whose: "test copy" }, WHO, { dateFormat: "DD.MM.YYYY" })).rejects.toThrow(
        "names production's tool spreadsheet",
      );
      expect(standIn.requests.map((r) => r.method)).toEqual(["GET"]);

      standIn.requests.length = 0;
      expect((await takeLock({ ...ports, whose: "production" }, WHO, { dateFormat: "DD.MM.YYYY" })).kind).toBe("held");
      expect(standIn.requests.map((r) => r.method)).toEqual(["GET", "GET", "POST", "GET"]);
    } finally {
      await standIn.stop();
    }
  });
});

const PROGRAM: Program = programFromConfig(
  parseConfig({
    spreadsheetId: "demo-finance-sheet",
    testSpreadsheetId: "demo-test-copy",
    toolSpreadsheetId: "demo-tool",
    testToolSpreadsheetId: "demo-tool-test",
    sharedDriveName: "Demo drive",
    testDriveFolder: "Demo test",
    yearFolderTemplate: "{year} Demo Finances",
    monthFolderTemplate: "({n}) {month} {year} Receipts",
    vendorName: "Amazon",
    reportsDir: "/demo/reports",
  }),
);
const SWAPPED: Program = { ...PROGRAM, toolSpreadsheetId: "demo-tool-test", testToolSpreadsheetId: "demo-tool" };

/**
 * Both tool spreadsheets with their Settings, Run lock and Needs attention, the finance sheets with a month to mark, and
 * both receipts inboxes, empty.
 */
async function bothTools(): Promise<FakePorts> {
  const fakes = fakePorts(PROGRAM, { now: NOW });
  const place = async (id: string, path: string[], name: string, sheet: string, over: Record<string, string>) => {
    fakes.drive.placeSpreadsheet(fakes.drive.addPath(path), id, name);
    await fakes.sheet(id).addTab(RUN_LOCK_TAB, [headerRow([...RUN_LOCK_HEADERS])]);
    await fakes.sheet(id).addTab(ITEMS_TAB, [headerRow([...ITEM_COLUMNS])]);
    await fillSettings(fakes, id, PROGRAM, over);
    await listSheets(fakes, id, [2026, sheet]);
  };
  for (const production of [true, false])
    fakes.drive.addPath(receiptsInboxPath(PROGRAM, resolveDriveTarget(PROGRAM, { production }), NOW.getUTCFullYear()));
  const testFolder = ["2026 Demo Finances", "Demo test"];
  await place("demo-tool", ["Finance tool"], PRODUCTION_NAME, "demo-finance-sheet", PRODUCTION_SETTINGS);
  await place("demo-tool-test", testFolder, TEST_COPY_NAME, "demo-test-copy", TEST_COPY_SETTINGS);
  for (const id of ["demo-finance-sheet", "demo-test-copy"]) {
    await fakes
      .sheet(id)
      .addMonth("(1) January 2026", [
        ["05.01.2026", "Demo Bank", "€4.40", "Bank Fees", "", "", ""].map((text) => cell(text)),
      ]);
  }
  return fakes;
}

const HOST = "127.0.0.1:4321";
const HEADERS = {
  host: HOST,
  cookie: "books-token=demo-token",
  origin: `http://${HOST}`,
  "content-type": "application/json",
};

/** The app, from config.json's program, or installed with `picked` as its tool spreadsheet. */
function appOn(fakes: FakePorts, program: Program, production: boolean, picked?: string) {
  const firstRun = picked === undefined ? null : new FakeSetup({ token: true, picked });
  const app = createApp({
    token: "demo-token",
    workFolder: "/demo/downloads",
    port: 4321,
    person: { name: "the admin" },
    program: picked === undefined ? program : launchFromDataFolder(null),
    ports: () => fakes,
    production,
    screens: memoryAssets({ "index.html": "<div id=root></div>" }),
    log: () => undefined,
    receiptsOnThisMac: { mac: new FakeMacText(), disk: memoryScanDisk(fakes.disk) },
    thisMac: { host: "Admin-Mac#aaaabbbb", pid: 4242, processAlive: () => false },
    ...(firstRun === null ? {} : { setup: { ports: firstRun, data: firstRun } }),
  });
  const get = async (path: string) => (await app.request(path, { headers: HEADERS })).json();
  const start = async (body: unknown, path = "/api/runs") => {
    const res = await app.request(path, { method: "POST", headers: HEADERS, body: JSON.stringify(body) });
    return { status: res.status, body: (await res.json()) as { error?: string; runId?: string } };
  };
  const end = async (runId: string) => (await app.request(`/api/runs/${runId}/events`, { headers: HEADERS })).text();
  const importFile = async (text: string) => {
    const body = new FormData();
    body.set("file", new File([text], "export.csv", { type: "text/csv" }));
    body.set("digest", "any");
    // The form sets its own content type.
    const headers = { host: HOST, cookie: HEADERS.cookie, origin: HEADERS.origin };
    const res = await app.request("/api/import", { method: "POST", headers, body });
    return { status: res.status, body: (await res.json()) as { error?: string; preview?: { kind?: string } } };
  };
  return { get, start, end, importFile };
}

/**
 * Every kind of run POST /api/runs starts, live and, when it has one, its preview: a dry run that takes the lock. A kind
 * that takes parameters has an address of its own, and its own test below.
 */
const STARTED_BY_NAME = Object.entries(RUN_KINDS).filter(([, def]) => def.takesParams !== true);
const APP_RUNS = STARTED_BY_NAME.flatMap(([kind, def]) => [
  { kind },
  ...(def.preview === undefined ? [] : [{ kind, preview: true }]),
]);

describe.each([false, true])("the app from config.json, with production %s", (production) => {
  const key = production ? "toolSpreadsheetId" : "testToolSpreadsheetId";

  it.each(APP_RUNS)("with the two IDs swapped, refuses $kind (preview: $preview) and writes nothing", async (body) => {
    const fakes = await bothTools();
    const app = appOn(fakes, SWAPPED, production);

    const started = await app.start(body);

    expect(started.status).toBe(422);
    expect(started.body.error).toContain(`config.json's "${key}" names `);
    // The run panel says the same, so the wrong Settings are never called ones to fix.
    const { error: message } = started.body;
    expect(await app.get("/api/lock")).toEqual({ state: "unavailable", message, problemId: expect.any(String) });
    expect(fakes.spreadsheets.journal).toEqual([]);
  });

  it.each(APP_RUNS)("with the right IDs, runs $kind (preview: $preview)", async (body) => {
    const fakes = await bothTools();
    const app = appOn(fakes, PROGRAM, production);

    const started = await app.start(body);

    expect(started).toMatchObject({ status: 202 });
    expect(await app.end(started.body.runId!)).toContain('"outcome":"finished"');
  });

  it("refuses a bank import with the two IDs swapped, and gets to its own check with the right ones", async () => {
    const wrong = await bothTools();
    const refused = await appOn(wrong, SWAPPED, production).importFile("");
    expect([refused.status, refused.body.error]).toEqual([
      422,
      expect.stringContaining(`config.json's "${key}" names `),
    ]);
    expect(wrong.spreadsheets.journal).toEqual([]);
    // No rule tabs here, so the check stops it: it was reached.
    const checked = await appOn(await bothTools(), PROGRAM, production).importFile("");
    expect(checked).toMatchObject({ status: 409, body: { preview: { kind: "rules-not-ready" } } });
  });

  it("refuses Undo Last Run with the two IDs swapped, and undoes the run with the right ones", async () => {
    const undo = "/api/undo/last-run";
    const wrong = await bothTools();
    const refused = await appOn(wrong, SWAPPED, production).start({ digest: "" }, undo);
    expect([refused.status, refused.body.error]).toEqual([
      422,
      expect.stringContaining(`config.json's "${key}" names `),
    ]);
    expect(wrong.spreadsheets.journal).toEqual([]);

    const app = appOn(await bothTools(), PROGRAM, production);
    await app.end((await app.start({ kind: "mark-no-receipt" })).body.runId!);
    const { digest } = (await app.get(undo)) as { digest: string };
    const started = await app.start({ digest }, undo);
    expect(started.status).toBe(202);
    expect(await app.end(started.body.runId!)).toContain('"undone":1');
  });

  it("refuses at the lock too, when nothing before it did", async () => {
    const fakes = await bothTools();
    const wrong = fakes.sheet(production ? "demo-tool-test" : "demo-tool");
    const unused = async (): Promise<never> => Promise.reject(new Error("not reached"));
    const notReached = (): never => {
      throw new Error("not reached");
    };

    const result = await new AppRuns().start("mark-no-receipt", {
      lock: async () => ({
        sheets: wrong,
        whose: production ? "production" : "test copy",
        clock: fakes.clock,
        processAlive: () => false,
      }),
      claimant: async () => WHO,
      logged: notReached,
      findLog: unused,
      unlogged: { openSheets: unused, openDrive: unused, openGmail: unused, now: notReached },
      program: PROGRAM,
      finance: { id: "demo-test-copy", isProduction: production, label: "demo" },
      withOpened: { id: "demo-test-copy", isProduction: production, label: "demo", sheets: [] },
      targets: notReached,
      amazon: unused,
      workFolder: "/demo/downloads",
      receiptsOnThisMac: null,
      dateFormat: "DD.MM.YYYY",
    });

    expect(result).toEqual({
      status: 422,
      error: expect.stringContaining(`config.json's "${key}" names `),
      problemId: expect.any(String),
    });
    expect(fakes.spreadsheets.journal).toEqual([]);
  });
});

describe("the installed app, which has no config.json", () => {
  // Its Settings say whose the picked one is, so no name stops it, not even one that says otherwise.
  it.each([
    ["demo-tool", "Our finance tool"],
    ["demo-tool", TEST_COPY_NAME],
    ["demo-tool-test", "Our finance tool"],
    ["demo-tool-test", PRODUCTION_NAME],
  ])("runs on the one tool spreadsheet picked, %s, named %j", async (id, name) => {
    const fakes = await bothTools();
    fakes.drive.files.find((f) => f.id === id)!.name = name;
    const app = appOn(fakes, PROGRAM, false, id);

    const started = await app.start({ kind: "mark-no-receipt" });

    expect(started).toMatchObject({ status: 202 });
    expect(await app.end(started.body.runId!)).toContain('"outcome":"finished"');
  });
});
