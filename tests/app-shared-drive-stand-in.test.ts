// The app when Settings' Shared drive names another drive that exists and that this account can see: the real app start,
// the real ports and the real Google wrappers, on two Google stand-ins behind one address. "Demo drive" is the
// program's: it holds the tool spreadsheet and its log. "Other drive" is empty. drives.list answers with both, a file is
// found by its ID whichever drive it is on, and files.list with a driveId is answered by that drive alone.
//
// How Google answers a search of one drive for a folder on another isn't known here, so each test of the wrong drive
// runs with both answers: an empty list, and a 404. Synthetic data only.

import { createServer, type Server } from "node:http";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { OAuth2Client } from "google-auth-library";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startApp } from "../src/app/server/start";
import { FakeSetup } from "../src/sandbox/fakes/setup";
import { cell, headerRow } from "../src/sandbox/fakes/sheets";
import { parseConfig } from "../src/shared/config";
import { notChecked } from "../src/shared/finance-sheets/test-copy";
import { buildLogRow } from "../src/shared/log/format";
import { LogStore } from "../src/shared/log/store";
import { launchFromDataFolder, type Program, programFromConfig } from "../src/shared/program";
import { realPorts } from "../src/shared/real-ports";
import { RUN_LOCK_HEADERS, RUN_LOCK_TAB } from "../src/shared/run-lock/record";
import { logRun } from "../src/shared/write-path/cli";
import { LEDGER_TAB } from "../src/tools/import-bank-statement/ledger";
import { type GoogleStandIn, startGoogleStandIn } from "./google-stand-in";
import { record } from "./helpers/bank-import";
import { fillSettings, placeTestCopies } from "./helpers/settings";

// Each run would wait two real seconds for the run lock. tests/app-start-stand-in.test.ts checks that it still asks to.
vi.mock("../src/shared/clock", async (importOriginal) =>
  (await import("./helpers/quick-clock")).withQuickClock(await importOriginal()),
);

const FINANCE = "demo-test-copy";
const TOOL = "demo-tool-test";
const OTHER_ID = "other-drive-id";
const YEAR = new Date().getFullYear();
const LOG = `Log ${YEAR}`;
const PLANTED = `${YEAR}0101-100000-aaaaaa`;
const TOOL_FOLDER = "Demo tool (test copy)";
const JANUARY = `(1) January ${YEAR}`;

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

/** What the run panel says: the setting to fix, in ticket #416's words. */
const TO_FIX =
  "Runs can't start until the tool spreadsheet's Settings are fixed. " +
  "Shared drive: the tool spreadsheet isn't on this drive.";

let home: GoogleStandIn;
let other: GoogleStandIn;
let front: Server;
let rootUrl: string;
let toolFolder: string;
/** How a search of Other drive answers for a folder that isn't on it. */
let foreignFolder: "an empty list" | "a 404";
/** What Drive refuses to say anything about, when it does. */
let driveDown: "the drives" | "the tool spreadsheet" | null;

beforeEach(async () => {
  foreignFolder = "an empty list";
  driveDown = null;
  home = await startGoogleStandIn({ driveName: "Demo drive" });
  other = await startGoogleStandIn({ driveName: "Other drive" });
  Object.assign(other.drive, { driveId: OTHER_ID });

  front = createServer((req, res) => {
    void (async () => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk as Buffer);
      const url = new URL(req.url!, "http://front");
      const ask = (to: GoogleStandIn) =>
        fetch(`${to.target.rootUrl.replace(/\/$/, "")}${req.url}`, {
          method: req.method!,
          headers: {
            authorization: String(req.headers.authorization ?? ""),
            "content-type": String(req.headers["content-type"] ?? "application/json"),
          },
          ...(chunks.length === 0 ? {} : { body: Buffer.concat(chunks) }),
        });
      const json = { "content-type": "application/json; charset=UTF-8" };
      const fail = (code: number, message: string) =>
        res.writeHead(code, json).end(JSON.stringify({ error: { code, message, errors: [{ message }] } }));
      const asksFor: Record<string, string> = {
        "/drive/v3/drives": "the drives",
        [`/drive/v3/files/${TOOL}`]: "the tool spreadsheet",
      };
      if (driveDown !== null && asksFor[url.pathname] === driveDown) {
        fail(403, "Drive can't say right now");
        return;
      }
      if (url.pathname === "/drive/v3/drives") {
        const both = await Promise.all(
          [home, other].map(async (s) => (await ask(s)).json() as Promise<{ drives: [] }>),
        );
        res.writeHead(200, json).end(JSON.stringify({ drives: both.flatMap((b) => b.drives) }));
        return;
      }
      const onOther = url.searchParams.get("driveId") === OTHER_ID;
      const folder = /^'([^']+)' in parents/.exec(url.searchParams.get("q") ?? "")?.[1];
      if (onOther && foreignFolder === "a 404" && home.drive.folders.some((f) => f.id === folder)) {
        fail(404, "File not found: .");
        return;
      }
      const answer = await ask(onOther ? other : home);
      res.writeHead(answer.status, json).end(Buffer.from(await answer.arrayBuffer()));
    })();
  });
  await new Promise<void>((resolve) => front.listen(0, "127.0.0.1", resolve));
  rootUrl = `http://127.0.0.1:${(front.address() as AddressInfo).port}/`;

  toolFolder = home.drive.addPath([`${YEAR} Demo Finances`, "Demo test", TOOL_FOLDER]);
  home.drive.placeSpreadsheet(toolFolder, TOOL, `${TOOL_FOLDER} – settings and state`);
  placeTestCopies(home.drive, PROGRAM, FINANCE);
  await home.spreadsheets.sheet(TOOL).addTab(RUN_LOCK_TAB, [headerRow([...RUN_LOCK_HEADERS])]);
  await home.spreadsheets
    .sheet(FINANCE)
    .addMonth(JANUARY, [[`05.01.${YEAR}`, "Demo Bank", "€4.40", "Bank Fees", "", ""].map((text) => cell(text))]);
  const store = new LogStore({ drive: home.drive, openSpreadsheet: async (id) => home.spreadsheets.sheet(id) }, TOOL);
  await store.open(YEAR, () =>
    buildLogRow({
      time: new Date(`${YEAR}-01-01T09:00:00Z`),
      offsetMinutes: 60,
      run: PLANTED,
      person: "Support S (support@example.org)",
      why: "Fill categories",
      change: "",
      kind: "run started",
      where: "Tool spreadsheet",
      via: "CLI fill-categories",
      version: "0.1.0",
    }),
  );
});

afterEach(async () => {
  expect([home.refused, other.refused], "a stand-in refused a call").toEqual([[], []]);
  await new Promise<void>((resolve) => {
    front.closeAllConnections();
    front.close(() => resolve());
  });
  await home.stop();
  await other.stop();
});

/** Starts an app with these Settings over good ones: the installed app, its tool spreadsheet picked, or `npm run app`. */
async function launch(
  settings: Record<string, string>,
  opts: { as?: "installed" | "npm run app"; firstRun?: boolean } = {},
) {
  await fillSettings({ sheet: (id) => home.spreadsheets.sheet(id) }, TOOL, PROGRAM, settings);
  const dir = mkdtempSync(join(tmpdir(), "app-shared-drive-"));
  const oauthClient = join(dir, "oauth-client.json");
  const googleToken = join(dir, "google-token.json");
  writeFileSync(oauthClient, JSON.stringify({ installed: { client_id: "stand-in", client_secret: "stand-in" } }));
  writeFileSync(
    googleToken,
    JSON.stringify({ access_token: "stand-in", refresh_token: "stand-in", expiry_date: Date.now() + 3_600_000 }),
  );
  const screens = join(dir, "screens");
  mkdirSync(screens);
  writeFileSync(join(screens, "index.html"), "<!doctype html><title>Demo screens</title>");
  const setup = new FakeSetup({ token: true, ...(opts.firstRun ? {} : { picked: TOOL }) });
  const log: string[] = [];
  const link = await startApp({
    ...(opts.as === "npm run app"
      ? { program: PROGRAM }
      : { program: launchFromDataFolder(null), setup: { ports: setup, data: setup } }),
    production: false,
    port: 0,
    screens,
    signIn: { oauthClient, googleToken },
    appAmazonProfile: join(dir, "amazon"),
    workFolder: join(dir, "downloads"),
    problemReports: join(dir, "problem-reports"),
    signature: join(dir, "signature.png"),
    codeRoot: dir,
    log: (l) => void log.push(l),
    google: { rootUrl, tokenUrl: `${rootUrl}token` },
  });
  const origin = new URL(link).origin;
  const cookie = (await fetch(link, { redirect: "manual" })).headers.get("set-cookie")?.split(";")[0] ?? "";
  const get = (path: string) => fetch(`${origin}${path}`, { headers: { cookie } });
  const post = (path: string, body: unknown) =>
    fetch(`${origin}${path}`, {
      method: "POST",
      headers: { cookie, origin, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  return { get, post, log, setup };
}

type App = Awaited<ReturnType<typeof launch>>;

/** A route's status and JSON. */
const said = async (res: Response): Promise<[number, unknown]> => [res.status, await res.json()];

/** Starts Mark rows that need no receipt, and gives its done event. */
async function run(app: App): Promise<{ outcome: string; message?: string }> {
  const started = await app.post("/api/runs", { kind: "mark-no-receipt" });
  expect(started.status).toBe(202);
  const { runId } = (await started.json()) as { runId: string };
  const text = await (await app.get(`/api/runs/${runId}/events`)).text();
  const last = text
    .split("\n")
    .filter((l) => l.startsWith("data: "))
    .at(-1)!;
  return JSON.parse(last.slice("data: ".length)) as { outcome: string; message?: string };
}

/** The settings tab's Value for one setting, changed as support changes it in Google Sheets. */
function change(setting: string, value: string): void {
  const tab = home.spreadsheets.sheet(TOOL).tabs.find((t) => t.grid[0]?.[0]?.text === "Setting")!;
  tab.grid.find((r) => r[0]?.text === setting)![1] = cell(value);
}

const logs = () => home.drive.files.filter((f) => f.folderId === toolFolder && f.name === LOG);

/** Everything the two drives hold. */
const everything = () =>
  structuredClone({
    files: [home, other].map((s) => s.drive.files),
    folders: [home, other].map((s) => s.drive.folders),
    sheets: [TOOL, FINANCE, ...logs().map((f) => f.id)].map((id) =>
      home.spreadsheets.sheet(id).tabs.map((t) => [t.title, t.grid]),
    ),
  });

/** Every request that wasn't a read, to either drive. */
const writes = () => [...home.requests, ...other.requests].filter((r) => r.method !== "GET" && r.path !== "/token");

describe("Shared drive names the tool spreadsheet's own drive", () => {
  it("is no setting to fix: a run finishes in the year's one log, which lists it", async () => {
    const app = await launch({});

    expect(await said(await app.get("/api/lock"))).toEqual([200, { state: "free" }]);
    expect(await run(app)).toMatchObject({ outcome: "finished" });

    expect(logs()).toHaveLength(1);
    const { entries } = (await (await app.get("/api/log")).json()) as { entries: { id: string }[] };
    expect(entries.map((e) => e.id)).toEqual([expect.any(String), PLANTED]);
    expect(app.log).toEqual([]);
  });

  it("asks Drive for one file each time Settings are read, and nothing between", async () => {
    const app = await launch({});
    const drive = () => home.requests.filter((r) => r.path.startsWith("/drive/")).map((r) => r.path);
    const during = async (path: string) => {
      const before = drive().length;
      await app.get(path);
      return drive().slice(before);
    };
    // The drive is opened by its name, then asked for the one file.
    const check = ["/drive/v3/drives", `/drive/v3/files/${TOOL}`];

    // Once a launch, a test copy's finance sheet is looked for in the test folder too.
    const testFolder = await home.drive.parentOf(FINANCE);
    const yearFolder = await home.drive.parentOf(testFolder);
    const once = ["/drive/v3/drives", ...[FINANCE, testFolder, yearFolder].map((id) => `/drive/v3/files/${id}`)];
    expect(await during("/api/months")).toEqual([...check, ...once]);
    expect(await during("/api/lock")).toEqual([]);
    expect(await during("/api/runs/current")).toEqual([]);
    expect(await during("/api/months")).toEqual(check);
  });
});

describe("Shared drive names a drive this account doesn't see (#632)", () => {
  it("doesn't hold support's change of the tool spreadsheet back, with an import record there, and writes nothing", async () => {
    await home.spreadsheets.sheet(TOOL).addTab(LEDGER_TAB, record());
    const app = await launch({ "Shared drive": "A drive for others" });
    const before = everything();

    const [status, setup] = await said(await app.post("/api/setup/tool-spreadsheet/change", {}));

    expect([status, setup]).toEqual([200, expect.objectContaining({ step: "pick", changing: true })]);
    expect(writes()).toEqual([]);
    expect(everything()).toEqual(before);
  });

  it("one it does see, and that isn't the tool spreadsheet's, is the setting to fix first", async () => {
    await home.spreadsheets.sheet(TOOL).addTab(LEDGER_TAB, record());
    const app = await launch({ "Shared drive": "Other drive" });

    expect(await said(await app.post("/api/setup/tool-spreadsheet/change", {}))).toEqual([409, { error: TO_FIX }]);
  });
});

describe.each(["an empty list", "a 404"] as const)(
  "Shared drive names another drive, and a search there for the Tool folder answers %s",
  (answer) => {
    beforeEach(() => void (foreignFolder = answer));

    it.each(["installed", "npm run app"] as const)(
      "is a setting to fix (%s): no run or preview starts, and nothing is written",
      async (as) => {
        const app = await launch({ "Shared drive": "Other drive" }, { as });
        const before = everything();

        expect(await said(await app.get("/api/lock"))).toEqual([
          200,
          { state: "unavailable", message: TO_FIX, problemId: expect.any(String) },
        ]);
        expect(await said(await app.post("/api/runs", { kind: "mark-no-receipt" }))).toEqual([
          422,
          { error: TO_FIX, problemId: expect.any(String) },
        ]);
        expect(await said(await app.post("/api/runs", { kind: "mark-no-receipt", preview: true }))).toEqual([
          422,
          { error: TO_FIX, problemId: expect.any(String) },
        ]);

        expect(writes()).toEqual([]);
        expect(everything()).toEqual(before);
      },
    );

    // On that drive the finance sheet can't be found in the test folder, so nothing says it isn't production's.
    it("names the setting in the problem support gets, and shows no months of a test copy", async () => {
      const app = await launch({ "Shared drive": "Other drive" });

      const months = await app.get("/api/months");
      const { problemId } = (await (await app.get("/api/lock")).json()) as { problemId: string };

      expect(await said(months)).toEqual([
        502,
        { error: notChecked("The finance sheet for 2026"), problemId: expect.any(String) },
      ]);
      expect(await said(await app.get(`/api/problems/${problemId}`))).toEqual([
        200,
        expect.objectContaining({ title: "Runs can't start", stuck: "Settings need fixing: Shared drive." }),
      ]);
    });

    it("refuses a run after the setting is changed under an app that was fine", async () => {
      const app = await launch({});
      expect(await said(await app.get("/api/lock"))).toEqual([200, { state: "free" }]);

      change("Shared drive", "Other drive");

      expect(await said(await app.post("/api/runs", { kind: "mark-no-receipt" }))).toEqual([
        422,
        { error: TO_FIX, problemId: expect.any(String) },
      ]);
      expect(writes()).toEqual([]);
    });

    it("runs again as soon as it is corrected, with no restart, in the one log", async () => {
      const app = await launch({ "Shared drive": "Other drive" });
      expect((await app.post("/api/runs", { kind: "mark-no-receipt" })).status).toBe(422);

      change("Shared drive", "Demo drive");

      expect(await said(await app.get("/api/lock"))).toEqual([200, { state: "free" }]);
      expect(await run(app)).toMatchObject({ outcome: "finished" });
      expect(logs()).toHaveLength(1);
      expect(home.spreadsheets.sheet(FINANCE).cellAt(JANUARY, 1, 5).text).toBe("N/A");
    });

    it("isn't picked at first run, and says what to fix", async () => {
      const app = await launch({ "Shared drive": "Other drive" }, { firstRun: true });

      expect(await said(await app.post("/api/setup/tool-spreadsheet", { id: TOOL }))).toEqual([
        422,
        {
          error:
            "This tool spreadsheet's Settings need fixing first, so it wasn't picked. Ask support to fix: " +
            "Shared drive: the tool spreadsheet isn't on this drive.",
        },
      ]);
      expect(app.setup.readPicked()).toBeNull();
    });

    it.each<[string, Record<string, string>]>([
      ["alone", {}],
      ["with Signer to fix too", { Signer: "" }],
    ])("isn't an empty list of runs (%s)", async (_what, more) => {
      const app = await launch({ "Shared drive": "Other drive", ...more });
      expect(await said(await app.get("/api/log"))).toEqual([
        502,
        { error: expect.any(String), problemId: expect.any(String) },
      ]);
    });
  },
);

describe("Shared drive names no drive there is", () => {
  it("starts no run, since a test copy's finance sheet can't be looked for, and nothing is logged or marked", async () => {
    const app = await launch({ "Shared drive": "No such drive" });

    expect(await said(await app.get("/api/lock"))).toEqual([200, { state: "free" }]);
    expect(await said(await app.post("/api/runs", { kind: "mark-no-receipt" }))).toEqual([
      502,
      { error: notChecked("The finance sheet for 2026"), problemId: expect.any(String) },
    ]);

    expect(logs()).toHaveLength(1);
    expect(home.spreadsheets.sheet(FINANCE).cellAt(JANUARY, 1, 5).text).toBe("");
    expect(await said(await app.get("/api/log"))).toEqual([
      502,
      { error: expect.any(String), problemId: expect.any(String) },
    ]);
  });
});

describe("Drive can't say which drive the tool spreadsheet is on", () => {
  it.each(["the drives", "the tool spreadsheet"] as const)(
    "starts no run until it can (asked for %s)",
    async (what) => {
      driveDown = what;
      const app = await launch({ "Shared drive": "Other drive" });

      expect(await said(await app.post("/api/runs", { kind: "mark-no-receipt" }))).toEqual([
        422,
        {
          error: "Google says this account can't open the finance sheet or the Tool folder.",
          problemId: expect.any(String),
        },
      ]);
      // Nor does it show a test copy's months: its finance sheet can't be looked for in the test folder.
      expect((await app.get("/api/months")).status).toBe(502);
      expect(writes()).toEqual([]);

      driveDown = null;
      expect(await said(await app.get("/api/lock"))).toEqual([
        200,
        { state: "unavailable", message: TO_FIX, problemId: expect.any(String) },
      ]);
      change("Shared drive", "Demo drive");
      expect(await run(app)).toMatchObject({ outcome: "finished" });
    },
  );
});

describe("a second log of one year is there already", () => {
  it("says that support has to remove one, and names the folder that holds them", async () => {
    home.drive.placeSpreadsheet(toolFolder, "a-second-log", LOG);
    const app = await launch({});

    expect(await run(app)).toMatchObject({
      outcome: "failed",
      message:
        `Step 1 of 1 failed: The folder "${TOOL_FOLDER}" holds more than one log named "${LOG}". ` +
        "Support has to remove one before a run can start.",
    });
    expect(home.spreadsheets.sheet(FINANCE).cellAt(JANUARY, 1, 5).text).toBe("");
  });
});

// The command-line tools take the drive's name from config.json, and #416 leaves them as they were.
describe("a command-line run, whose config.json names the drive", () => {
  /** A live CLI run's log on the real wrappers, as every writing tool opens it (logRun). */
  async function cliRun(program: Program): Promise<void> {
    const auth = new OAuth2Client({ clientId: "stand-in", clientSecret: "stand-in" });
    auth.setCredentials({ access_token: "stand-in", expiry_date: Date.now() + 3_600_000 });
    const { logged } = logRun(
      realPorts(program, async () => auth, { google: { rootUrl, tokenUrl: `${rootUrl}token` } }),
      { runId: `${YEAR}0102-100000-bbbbbb`, person: "Support S (support@example.org)" } as Parameters<typeof logRun>[1],
      {
        via: "CLI tool-setup",
        why: "Set up the tool spreadsheet",
        dryRun: false,
        toolSpreadsheet: { id: TOOL, isProduction: false, label: "the test tool spreadsheet" },
        version: "0.1.0",
      },
    );
    await logged!.start();
  }

  it("still makes a second log when it names another drive", async () => {
    await cliRun({ ...PROGRAM, sharedDriveName: "Other drive" });
    expect(logs()).toHaveLength(2);
  });

  it("still says in its own words that two logs have one name", async () => {
    home.drive.placeSpreadsheet(toolFolder, "a-second-log", LOG);
    await expect(cliRun(PROGRAM)).rejects.toThrow(`More than one spreadsheet named "${LOG}" in the same folder`);
  });
});
