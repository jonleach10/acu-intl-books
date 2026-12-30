// First run (#78, 78d, plan 78 §4.4): sign in to Google, pick the tool spreadsheet, Amazon offered once. The pure
// parts on made-up values, and Seam 1: the app's HTTP API in-process on the fake ports and FakeSetup, a made-up data
// folder. Nothing signs in to Google or opens a browser. Synthetic data only.

import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { runInteractiveAuth, SCOPES } from "../src/shared/google/auth";
import type { SetupView, ToolSpreadsheetList } from "../src/app/api";
import { createApp, type AppOptions } from "../src/app/server/app";
import { memoryAssets } from "../src/app/server/assets";
import { AuthError } from "../src/shared/google-errors";
import {
  AppSetup,
  type DriveFileSearch,
  type DriveSearchFile,
  type FoundSpreadsheet,
  parsePickedFile,
  pickedFileText,
  searchToolSpreadsheets,
  SETUP_TEXT,
  type SetupPorts,
  setupStep,
  sheetIdFromLink,
  TOOL_SPREADSHEET_SUFFIX,
  toolSpreadsheetChoices,
} from "../src/app/server/setup";
import { FAKE_TOKEN_TEXT, FakeSetup } from "../src/sandbox/fakes/setup";
import { fakePorts, type FakePorts } from "../src/sandbox/fakes/ports";
import { FakeAmazonSession } from "../src/sandbox/fakes/amazon-session";
import { cell } from "../src/sandbox/fakes/sheets";
import { parseConfig, resolveToolSpreadsheet } from "../src/shared/config";
import { FINANCE_SHEETS_TAB, readFinanceSheets } from "../src/shared/finance-sheets/list";
import { financeSheetsTarget } from "../src/shared/finance-sheets/open";
import { launchFromDataFolder, type Program, programFromConfig, programFromSettings } from "../src/shared/program";
import { readSettings, SETTINGS, SETTINGS_TAB, settingValuesFrom } from "../src/shared/settings";
import { runToolSetup, toolSpreadsheetName } from "../src/tools/tool-setup/run";
import { DEMO_SETTINGS, fillSettings, listSheets } from "./helpers/settings";

describe("launchFromDataFolder (the installed app's launch program, Q7 (a))", () => {
  it("knows only the picked tool spreadsheet, as both production's and the test copy's", () => {
    const launch = launchFromDataFolder("demo-tool-picked");

    expect(resolveToolSpreadsheet(launch, { production: true })).toMatchObject({
      id: "demo-tool-picked",
      isProduction: true,
    });
    expect(resolveToolSpreadsheet(launch, { production: false })).toMatchObject({
      id: "demo-tool-picked",
      isProduction: false,
    });
  });

  it("holds nothing from config.json: no finance sheet, reports folder, alias file or Amazon store", () => {
    const launch = launchFromDataFolder("demo-tool-picked");

    expect(launch.spreadsheetId).toBe("");
    expect(launch.testSpreadsheetId).toBeNull();
    expect(launch.reportsDir).toBe("");
    expect(launch.vendorAliasesFile).toBe("");
    expect(launch.amazonStore).toBeNull();
    expect(launchFromDataFolder(null).toolSpreadsheetId).toBeNull();
  });

  it("gives the listed finance sheets, from either kind of Settings, and none before any list was read", async () => {
    for (const [testFolder, finance, production] of [
      ["", "demo-finance-sheet", true],
      ["Demo test", "demo-test-copy", false],
    ] as const) {
      const fakes = fakePorts(PROGRAM);
      await fillSettings(fakes, "demo-tool-picked", PROGRAM, { "Test folder": testFolder });
      await listSheets(fakes, "demo-tool-picked", [2026, finance]);
      const tool = fakes.sheet("demo-tool-picked");
      const read = readSettings(await tool.readCells(SETTINGS_TAB));
      const list = readFinanceSheets(await tool.readCells(FINANCE_SHEETS_TAB));
      const launch = launchFromDataFolder("demo-tool-picked");
      const program = programFromSettings(read, launch, resolveToolSpreadsheet(launch, { production }), list);

      expect(financeSheetsTarget(program, { production }).sheets).toMatchObject([
        { year: 2026, target: { id: finance, isProduction: production } },
      ]);
      for (const without of [launch, launchFromDataFolder(null)])
        expect(financeSheetsTarget(without, { production }).sheets).toEqual([]);
    }
  });
});

describe("setupStep", () => {
  it("asks for Google first, then the pick, then Amazon once, then is ready", () => {
    expect(setupStep({ google: "unchecked", picked: "x", amazonOffer: true })).toBe("google");
    expect(setupStep({ google: "signed-out", picked: "x", amazonOffer: false })).toBe("google");
    expect(setupStep({ google: "signing-in", picked: null, amazonOffer: false })).toBe("google");
    expect(setupStep({ google: "signed-in", picked: null, amazonOffer: true })).toBe("pick");
    expect(setupStep({ google: "signed-in", picked: "x", amazonOffer: true })).toBe("amazon");
    expect(setupStep({ google: "signed-in", picked: "x", amazonOffer: false })).toBe("ready");
  });
});

describe("toolSpreadsheetChoices (Q8 (a))", () => {
  const found = (id: string, folder: string, name = `${folder}${TOOL_SPREADSHEET_SUFFIX}`): FoundSpreadsheet => ({
    id,
    name,
    folder,
  });

  it("names them as tool-setup does", () => {
    expect(toolSpreadsheetName("Demo tool")).toBe(`Demo tool${TOOL_SPREADSHEET_SUFFIX}`);
    expect(toolSpreadsheetName("Demo tool (test copy)")).toBe(`Demo tool (test copy)${TOOL_SPREADSHEET_SUFFIX}`);
  });

  it("lists production's first, then the test copies marked, each by name, and preselects the one production", () => {
    const choices = toolSpreadsheetChoices(
      [found("t2", "Zeta tool (test copy)"), found("p1", "Demo tool"), found("t1", "Demo tool (test copy)")],
      () => true,
    );

    expect(choices).toEqual([
      {
        id: "p1",
        name: `Demo tool${TOOL_SPREADSHEET_SUFFIX}`,
        folder: "Demo tool",
        testCopy: false,
        preselected: true,
      },
      {
        id: "t1",
        name: `Demo tool (test copy)${TOOL_SPREADSHEET_SUFFIX}`,
        folder: "Demo tool (test copy)",
        testCopy: true,
        preselected: false,
      },
      {
        id: "t2",
        name: `Zeta tool (test copy)${TOOL_SPREADSHEET_SUFFIX}`,
        folder: "Zeta tool (test copy)",
        testCopy: true,
        preselected: false,
      },
    ]);
  });

  it("preselects nothing when there are two production candidates, or none", () => {
    const two = toolSpreadsheetChoices([found("p1", "Demo tool"), found("p2", "Other tool")], () => true);
    const none = toolSpreadsheetChoices([found("t1", "Demo tool (test copy)")], () => true);

    expect([...two, ...none].some((c) => c.preselected)).toBe(false);
  });

  it("leaves out a spreadsheet not named like a tool spreadsheet, or with no Settings tab", () => {
    const choices = toolSpreadsheetChoices(
      [
        found("p1", "Demo tool"),
        found("x1", "Demo tool", "Demo tool settings and state notes"),
        found("x2", "Demo tool", `Copy of Demo tool${TOOL_SPREADSHEET_SUFFIX} (old)`),
        found("p2", "Bare tool"),
      ],
      (id) => id !== "p2",
    );

    expect(choices.map((c) => c.id)).toEqual(["p1"]);
  });
});

describe("searchToolSpreadsheets (the Drive search, on a fake Drive)", () => {
  /** A made-up Drive: `files` are what the search lists, `folders` the folder names `get` gives (absent: it fails). */
  function fakeDrive(files: DriveSearchFile[], folders: Record<string, string>) {
    const listed: unknown[] = [];
    const got: string[] = [];
    const drive: DriveFileSearch = {
      async list(params) {
        listed.push(params);
        return { data: { files } };
      },
      async get(params) {
        got.push(params.fileId);
        const name = folders[params.fileId];
        if (name === undefined) throw new Error("File not found.");
        return { data: { name } };
      },
    };
    return { drive, listed, got };
  }

  it("asks for spreadsheets named with 'settings', not trashed, in every drive, one page of 100", async () => {
    const { drive, listed } = fakeDrive([], {});

    expect(await searchToolSpreadsheets(drive)).toEqual([]);

    expect(listed).toEqual([
      {
        q: "name contains 'settings' and mimeType = 'application/vnd.google-apps.spreadsheet' and trashed = false",
        corpora: "allDrives",
        includeItemsFromAllDrives: true,
        supportsAllDrives: true,
        fields: "files(id,name,parents)",
        pageSize: 100,
      },
    ]);
  });

  it("names each by its first parent folder, asking Drive once a folder", async () => {
    const { drive, got } = fakeDrive(
      [
        { id: "demo-a", name: `Demo tool${TOOL_SPREADSHEET_SUFFIX}`, parents: ["folder-1", "folder-2"] },
        { id: "demo-b", name: "Demo settings notes", parents: ["folder-1"] },
        { id: "demo-c", name: `Other tool${TOOL_SPREADSHEET_SUFFIX}`, parents: ["folder-2"] },
      ],
      { "folder-1": "Demo tool", "folder-2": "Other tool" },
    );

    expect(await searchToolSpreadsheets(drive)).toEqual([
      { id: "demo-a", name: `Demo tool${TOOL_SPREADSHEET_SUFFIX}`, folder: "Demo tool" },
      { id: "demo-b", name: "Demo settings notes", folder: "Demo tool" },
      { id: "demo-c", name: `Other tool${TOOL_SPREADSHEET_SUFFIX}`, folder: "Other tool" },
    ]);
    expect(got.sort()).toEqual(["folder-1", "folder-2"]);
  });

  it("gives a blank folder when there is no parent or Drive can't name it, and skips a file with no ID", async () => {
    const { drive } = fakeDrive(
      [
        { id: "demo-a", name: "A settings", parents: null },
        { id: "demo-b", name: "B settings", parents: ["folder-gone"] },
        { id: null, name: "C settings", parents: [] },
        { id: "demo-d", name: null },
      ],
      {},
    );

    expect(await searchToolSpreadsheets(drive)).toEqual([
      { id: "demo-a", name: "A settings", folder: "" },
      { id: "demo-b", name: "B settings", folder: "" },
      { id: "demo-d", name: "", folder: "" },
    ]);
  });

  it("answers no files when Drive's answer has none", async () => {
    const drive: DriveFileSearch = {
      list: async () => ({ data: {} }),
      get: async () => ({ data: {} }),
    };
    expect(await searchToolSpreadsheets(drive)).toEqual([]);
  });
});

describe("sheetIdFromLink (Paste a Link)", () => {
  it("takes the ID from a spreadsheet's link, as the address bar or Share gives it", () => {
    const id = "demo1234567890abcdefghij_-XYZ";
    for (const link of [
      `https://docs.google.com/spreadsheets/d/${id}/edit#gid=0`,
      `https://docs.google.com/spreadsheets/d/${id}/edit?usp=sharing`,
      `https://docs.google.com/spreadsheets/u/1/d/${id}/edit`,
      `  https://docs.google.com/spreadsheets/d/${id}  `,
    ])
      expect([link, sheetIdFromLink(link)]).toEqual([link, id]);
  });

  it("refuses a link to anything else", () => {
    for (const link of [
      "",
      "demo1234567890abcdefghij",
      "https://docs.google.com/document/d/demo1234567890abcdefghij/edit",
      "https://drive.google.com/drive/folders/demo1234567890abcdefghij",
      "https://docs.google.com.example.org/spreadsheets/d/demo1234567890abcdefghij/edit",
      "http://docs.google.com/spreadsheets/d/demo1234567890abcdefghij/edit",
      "https://docs.google.com/spreadsheets/d/short/edit",
    ])
      expect([link, sheetIdFromLink(link)]).toEqual([link, null]);
  });
});

describe("the data folder's tool-spreadsheet.json", () => {
  it("is { v: 1, id } and reads back", () => {
    expect(JSON.parse(pickedFileText("demo-tool-picked"))).toEqual({ v: 1, id: "demo-tool-picked" });
    expect(parsePickedFile(pickedFileText("demo-tool-picked"))).toBe("demo-tool-picked");
  });

  it("reads a missing, broken or unknown file as nothing picked", () => {
    for (const text of [null, "", "{", "[]", '{"v":1}', '{"v":2,"id":"x"}', '{"v":1,"id":""}', '{"v":1,"id":3}'])
      expect([text, parsePickedFile(text)]).toEqual([text, null]);
  });
});

// Seam 1: the routes, through createApp on the fake ports and FakeSetup.

const PORT = 4321;
const TOKEN = "made-at-launch-for-this-test";
const HOST = `127.0.0.1:${PORT}`;
const ORIGIN = `http://127.0.0.1:${PORT}`;

/** Made-up tool spreadsheets: production's, the test copy's, one whose Settings need fixing, one with none. */
const PROD_TOOL = "demo-tool-production";
const TEST_TOOL = "demo-tool-test-copy-made-up";
const BROKEN_TOOL = "demo-tool-broken";
const BARE_TOOL = "demo-tool-bare";

/** What the tests' Settings are filled from: the CLI's program shape, made up. */
const PROGRAM: Program = programFromConfig(
  parseConfig({
    spreadsheetId: "demo-finance-sheet",
    testSpreadsheetId: "demo-test-copy",
    sharedDriveName: "Demo drive",
    testDriveFolder: "Demo test",
    yearFolderTemplate: "{year} Demo Finances",
    monthFolderTemplate: "({n}) {month} {year} Receipts",
    vendorName: "Amazon",
    reportsDir: "/demo/reports",
  }),
);

const FOUND: FoundSpreadsheet[] = [
  { id: TEST_TOOL, name: `Demo tool (test copy)${TOOL_SPREADSHEET_SUFFIX}`, folder: "Demo tool (test copy)" },
  { id: PROD_TOOL, name: `Demo tool${TOOL_SPREADSHEET_SUFFIX}`, folder: "Demo tool" },
  { id: BROKEN_TOOL, name: `Broken tool (test copy)${TOOL_SPREADSHEET_SUFFIX}`, folder: "Broken tool (test copy)" },
  { id: BARE_TOOL, name: `Bare tool${TOOL_SPREADSHEET_SUFFIX}`, folder: "Bare tool" },
];

async function plantToolSpreadsheets(fakes: FakePorts, amazonStore: string): Promise<void> {
  await fillSettings(fakes, PROD_TOOL, PROGRAM, { "Test folder": "", "Amazon store": amazonStore });
  await listSheets(fakes, PROD_TOOL, [2026, "demo-finance-sheet"]);
  await fillSettings(fakes, TEST_TOOL, PROGRAM, { "Amazon store": amazonStore });
  await fillSettings(fakes, BROKEN_TOOL, PROGRAM, { Signer: "" });
  await fakes.sheet(BARE_TOOL).addTab("Run lock");
}

/** The installed app on a made-up Mac: `token` and `picked` say what its data folder holds at launch. */
async function build(
  opts: { token?: boolean; picked?: string; amazonStore?: string; amazonSignedIn?: boolean } = {},
  app: Partial<AppOptions> = {},
) {
  const fakes = fakePorts(PROGRAM, {
    amazonSession: new FakeAmazonSession({ profile: opts.amazonSignedIn ? "persistent" : "none" }),
  });
  await plantToolSpreadsheets(fakes, opts.amazonStore ?? "");
  const opened: string[] = [];
  const ports: FakePorts = {
    ...fakes,
    openSheets: async (target) => {
      opened.push(target.id);
      return fakes.sheet(target.id);
    },
  };
  const setup = new FakeSetup({ token: opts.token ?? false, picked: opts.picked, found: FOUND });
  const log: string[] = [];
  return {
    setup,
    opened,
    log,
    app: createApp({
      token: TOKEN,
      workFolder: "/demo/downloads",
      port: PORT,
      person: { name: "the admin" },
      program: launchFromDataFolder(null),
      ports: () => ports,
      production: false,
      screens: memoryAssets({ "index.html": "<div id=root></div>" }),
      log: (line) => void log.push(line),
      thisMac: { host: "Admin-Mac#aaaabbbb", pid: 4242, processAlive: () => false },
      setup: { ports: setup, data: setup },
      ...app,
    }),
  };
}

type App = ReturnType<typeof createApp>;

/** Every answer's body, so the last test can look through all of them. */
const answers: string[] = [];

async function keep(answer: Response | Promise<Response>): Promise<Response> {
  const res = await answer;
  answers.push(await res.clone().text());
  return res;
}

const get = (app: App, path: string) =>
  keep(app.request(path, { headers: { host: HOST, cookie: `books-token=${TOKEN}` } }));

const post = (app: App, path: string, body: unknown = {}) =>
  keep(
    app.request(path, {
      method: "POST",
      headers: { host: HOST, cookie: `books-token=${TOKEN}`, origin: ORIGIN, "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  );

const view = async (app: App): Promise<SetupView> => (await (await get(app, "/api/setup")).json()) as SetupView;

/** Signs in through the routes: Sign In to Google, then the sign-in finishes in the admin's browser. */
async function signIn(app: App, setup: FakeSetup): Promise<void> {
  expect((await post(app, "/api/setup/google")).status).toBe(202);
  setup.finishSignIn();
  await expect.poll(() => view(app)).toEqual({ step: "pick", account: "admin@example.org" });
}

describe("first run: no Google sign-in on this Mac", () => {
  it("answers every /api/* route but setup, About and Quit with 409, and the screen is setup", async () => {
    const { app } = await build();

    expect(await view(app)).toEqual({ step: "google", state: "signed-out", again: false, failed: false });
    for (const path of [
      "/api/months",
      "/api/runs/lock",
      "/api/amazon",
      "/api/claude/status",
      "/api/setup/tool-spreadsheets",
    ]) {
      const res = await get(app, path);
      expect([path, res.status, await res.json()]).toEqual([path, 409, { error: "Sign in to Google first." }]);
    }
    expect((await post(app, "/api/runs", { kind: "mark-no-receipt" })).status).toBe(409);
    expect((await get(app, "/api/about")).status).toBe(200);
    expect((await get(app, "/")).status).toBe(200);
  });

  it("signs in in the admin's browser, polls until it finishes, and the token lands in the data folder", async () => {
    const { app, setup } = await build();

    const started = await post(app, "/api/setup/google");
    expect(started.status).toBe(202);
    expect(await started.json()).toEqual({ step: "google", state: "signing-in", url: setup.signInUrl });
    expect(await view(app)).toEqual({ step: "google", state: "signing-in", url: setup.signInUrl });
    expect(setup.files.has("google-token.json")).toBe(false);

    setup.finishSignIn();

    await expect.poll(() => view(app)).toEqual({ step: "pick", account: "admin@example.org" });
    expect(setup.files.get("google-token.json")).toBe(FAKE_TOKEN_TEXT);
    expect(setup.signIns).toBe(1);
  });

  it("starts one sign-in however often Sign In is sent while it is open", async () => {
    const { app, setup } = await build();

    await post(app, "/api/setup/google");
    await post(app, "/api/setup/google");

    expect(setup.signIns).toBe(1);
  });

  it("goes back to Sign In on Cancel, and says so when a sign-in didn't finish", async () => {
    const { app, setup } = await build();

    await post(app, "/api/setup/google");
    const cancelled = await post(app, "/api/setup/google/cancel");
    expect(cancelled.status).toBe(202);
    expect(await cancelled.json()).toEqual({ step: "google", state: "signed-out", again: false, failed: false });

    await post(app, "/api/setup/google");
    setup.failSignIn("Timed out waiting for the Google sign-in.");
    await expect
      .poll(() => view(app))
      .toEqual({ step: "google", state: "signed-out", again: false, failed: "unfinished" });
  });

  it("signs nobody in from a page of Google's that is finished after Cancel", async () => {
    const { app, setup } = await build();
    await post(app, "/api/setup/google");
    const cancelled = await (await post(app, "/api/setup/google/cancel")).json();
    setup.finishSignIn();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(await view(app)).toEqual(cancelled);
    expect(setup.files.has("google-token.json")).toBe(false);
  });

  it("asks to sign in again when Google refuses this Mac's token", async () => {
    const { app, setup } = await build({ token: true, picked: TEST_TOOL });
    setup.google = "refused";

    expect(await view(app)).toEqual({ step: "google", state: "signed-out", again: true, failed: false });
    expect((await get(app, "/api/months")).status).toBe(409);
  });

  it("says when Google can't be reached, and checks again on the next read", async () => {
    const { app, setup, log } = await build({ token: true, picked: TEST_TOOL });
    setup.google = "down";

    expect(await view(app)).toEqual({ step: "google", state: "unreachable" });
    expect(log.join("\n")).toMatch(/ENOTFOUND/);

    setup.google = "up";
    expect(await view(app)).toEqual({ step: "ready" });
  });

  it("stays signed in when a cancelled sign-in times out after a later one finished", async () => {
    let token = false;
    let picked: string | null = PROD_TOOL;
    const attempts: { finish: () => void; fail: (e: Error) => void }[] = [];
    const ports: SetupPorts = {
      async checkSignIn() {
        if (!token) throw new AuthError("No Google token yet.");
      },
      signIn() {
        return new Promise<void>((resolve, reject) => {
          attempts.push({
            finish: () => {
              token = true;
              resolve();
            },
            fail: reject,
          });
        });
      },
      async findToolSpreadsheets() {
        return [];
      },
    };
    const setup = new AppSetup({
      ports,
      data: {
        hasToken: () => token,
        readPicked: () => picked,
        writePicked: (id) => void (picked = id),
        keepSignIn: () => {},
        hasKeptSignIn: () => false,
        restoreSignIn: () => false,
        forgetKeptSignIn: () => {},
      },
      financeSheetShut: async () => false,
      settingsOf: async () => ({ program: launchFromDataFolder(null), problem: null, tool: { state: "none" } }),
      hasSettingsTab: async () => true,
      picked: async () => ({ program: launchFromDataFolder(null), amazonSignedOut: false }),
      amazonSignIn: async () => {},
      signedIn: () => {},
      whoIsSignedIn: async () => "Demo admin (admin@example.org)",
      whyKeepTool: async () => null,
      log: () => {},
      errorLine: () => "",
    });

    await setup.signIn(); // Google's page opens
    await setup.cancel(); // Cancel, but Google's page stays open
    await setup.signIn(); // a second sign-in
    attempts[1]!.finish();
    await new Promise((r) => setTimeout(r, 0));
    expect(await setup.blocked()).toBeNull();

    attempts[0]!.fail(new AuthError("Timed out waiting for the Google sign-in.")); // five minutes on
    await new Promise((r) => setTimeout(r, 0));

    expect(await setup.blocked()).not.toBe(SETUP_TEXT.signInFirst);
    expect((await setup.view()).step).toBe("ready");
  });
});

describe("first run: picking the tool spreadsheet", () => {
  it("answers the other routes with 409 until one is picked", async () => {
    const { app, setup } = await build();
    await signIn(app, setup);

    const res = await get(app, "/api/months");
    expect([res.status, await res.json()]).toEqual([409, { error: "Pick the tool spreadsheet first." }]);
  });

  it("lists and picks on a Mac already signed in, with no read of the setup step first (a reload on the pick)", async () => {
    const listed = await build({ token: true });
    expect((await get(listed.app, "/api/setup/tool-spreadsheets")).status).toBe(200);
    const picked = await build({ token: true });
    expect((await post(picked.app, "/api/setup/tool-spreadsheet", { id: TEST_TOOL })).status).toBe(200);
  });

  it("lists them by name and folder, production's first, the test copy marked, the one production preselected", async () => {
    const { app, setup } = await build();
    await signIn(app, setup);

    const res = await get(app, "/api/setup/tool-spreadsheets");
    const list = (await res.json()) as ToolSpreadsheetList;

    expect(res.status).toBe(200);
    expect(list.choices.map((c) => [c.id, c.folder, c.testCopy, c.preselected])).toEqual([
      [PROD_TOOL, "Demo tool", false, true],
      [BROKEN_TOOL, "Broken tool (test copy)", true, false],
      [TEST_TOOL, "Demo tool (test copy)", true, false],
    ]);
  });

  it("says why when Google Drive can't be searched", async () => {
    const { app, setup } = await build();
    await signIn(app, setup);
    setup.drive = "down";

    const res = await get(app, "/api/setup/tool-spreadsheets");
    expect(res.status).toBe(502);
    expect(((await res.json()) as { error: string }).error).toMatch(/Couldn't look for tool spreadsheets/);
  });

  it("says how to sign in when the sign-in is withdrawn on the pick, for the list and for a pick", async () => {
    const withdrawn = () => Promise.reject(new AuthError("Google token was revoked or has expired."));
    const ports: FakePorts = { ...fakePorts(PROGRAM), openSheets: withdrawn };
    const { app, setup } = await build({ token: true }, { ports: () => ports });
    setup.findToolSpreadsheets = withdrawn;

    const list = await get(app, "/api/setup/tool-spreadsheets");
    const pick = await post(app, "/api/setup/tool-spreadsheet", { id: TEST_TOOL });

    // The pick has no Quit: only a button that is there helps.
    const error =
      "The app isn't signed in to Google any more. Click Use Another Account, then sign in to Google again. You can choose the same account.";
    expect([list.status, await list.json(), pick.status, await pick.json()]).toEqual([502, { error }, 422, { error }]);
    expect(setup.files.has("tool-spreadsheet.json")).toBe(false);
  });

  it("keeps a pick with good Settings, and the months screen reads its finance sheet", async () => {
    const { app, setup, opened } = await build();
    await signIn(app, setup);

    const res = await post(app, "/api/setup/tool-spreadsheet", { id: TEST_TOOL });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ step: "ready" });
    expect(setup.files.get("tool-spreadsheet.json")).toBe(pickedFileText(TEST_TOOL));
    const months = await get(app, "/api/months");
    expect(months.status).toBe(200);
    expect(opened.at(-1)).toBe("demo-test-copy");
  });

  it("keeps nothing and names the setting when the Settings need fixing", async () => {
    const { app, setup } = await build();
    await signIn(app, setup);

    const res = await post(app, "/api/setup/tool-spreadsheet", { id: BROKEN_TOOL });

    expect(res.status).toBe(422);
    expect(((await res.json()) as { error: string }).error).toMatch(
      /^This tool spreadsheet's Settings need fixing.*Signer/,
    );
    expect(setup.files.has("tool-spreadsheet.json")).toBe(false);
    expect(await view(app)).toEqual({ step: "pick", account: "admin@example.org" });
  });

  it("keeps nothing from a spreadsheet with no Settings tab, or one it can't open", async () => {
    const { app, setup } = await build();
    await signIn(app, setup);

    const bare = await post(app, "/api/setup/tool-spreadsheet", { id: BARE_TOOL });
    expect(bare.status).toBe(422);
    expect(((await bare.json()) as { error: string }).error).toMatch(/no Settings tab/);

    const missing = await post(app, "/api/setup/tool-spreadsheet", { id: "demo-no-such-sheet" });
    expect(missing.status).toBe(422);
    expect(setup.files.has("tool-spreadsheet.json")).toBe(false);
  });

  it("logs why a pick was refused without the spreadsheet's ID, which is real data", async () => {
    const { app, setup, log } = await build();
    await signIn(app, setup);

    for (const id of [BROKEN_TOOL, BARE_TOOL, "demo-no-such-sheet"]) {
      expect((await post(app, "/api/setup/tool-spreadsheet", { id })).status).toBe(422);
    }

    const picking = log.filter((line) => line.startsWith("Picking a tool spreadsheet: "));
    expect(picking).toHaveLength(3);
    for (const id of [BROKEN_TOOL, BARE_TOOL, "demo-no-such-sheet"]) {
      expect(log.join("\n")).not.toContain(id);
    }
  });

  it("takes a pasted link's ID, and refuses a link to anything else", async () => {
    const { app, setup } = await build();
    await signIn(app, setup);

    const wrong = await post(app, "/api/setup/tool-spreadsheet", {
      link: "https://docs.google.com/document/d/demo1234567890abcdefghij/edit",
    });
    expect(wrong.status).toBe(400);
    expect(((await wrong.json()) as { error: string }).error).toMatch(/isn't a link to a Google spreadsheet/);
    expect((await post(app, "/api/setup/tool-spreadsheet", {})).status).toBe(400);

    const pasted = await post(app, "/api/setup/tool-spreadsheet", {
      link: `https://docs.google.com/spreadsheets/d/${TEST_TOOL}/edit#gid=0`,
    });
    expect(pasted.status).toBe(200);
    expect(setup.files.get("tool-spreadsheet.json")).toBe(pickedFileText(TEST_TOOL));
  });

  it("reads the test copy from a test copy's Settings, and the finance sheet from production's (Q7 (a))", async () => {
    for (const [tool, finance, sheet] of [
      [TEST_TOOL, "demo-test-copy", "test copy"],
      [PROD_TOOL, "demo-finance-sheet", "finance sheet"],
    ] as const) {
      const { app, opened } = await build({ token: true, picked: tool });

      expect(await view(app)).toEqual({ step: "ready" });
      const months = await get(app, "/api/months");
      expect([tool, months.status, ((await months.json()) as { sheet: string }).sheet]).toEqual([tool, 200, sheet]);
      expect(opened.at(-1)).toBe(finance);
    }
  });

  it("starts ready when this Mac already signed in and picked: a relaunch asks nothing", async () => {
    const { app, setup } = await build({ token: true, picked: PROD_TOOL });

    expect(await view(app)).toEqual({ step: "ready" });
    expect(setup.signIns).toBe(0);
  });
});

describe("first run on the tool spreadsheet that tool-setup made", () => {
  // What support types by hand, or imports with the rules. A new setting that needs a value fails here first.
  const BY_HAND = [
    "Program name",
    "Bank statements folder",
    "Missing Receipt Form limit",
    "Signer",
    "Blank form",
    "Support name",
    "Support email",
    "Other credits category",
  ];

  it("refuses it until support has filled in what config.json doesn't hold, then starts on its finance sheet", async () => {
    const program: Program = { ...PROGRAM, legalName: "Demo Program GmbH" };
    const fakes = fakePorts(program);
    // Tool-setup reads the finance sheet's year from its month tabs, and lists it.
    const withMonths = fakePorts(program).sheet(program.spreadsheetId);
    await withMonths.addTab("(1) January 2026");
    const made = await runToolSetup(
      {
        drive: fakes.drive,
        openSheets: async (id) => fakes.sheet(id),
        financeSheetFrom: { spreadsheetId: program.spreadsheetId, openFinanceSheet: async () => withMonths },
      },
      {
        dryRun: false,
        production: true,
        folderName: "Finance tool",
        parentPath: [],
        fromConfig: settingValuesFrom(program, { isProduction: true }),
        knownId: null,
        driveRoot: program,
      },
    );
    const id = made.spreadsheet.id!;
    const { app, setup } = await build({ token: true }, { ports: () => fakes });
    setup.found = [{ id, name: made.spreadsheet.name, folder: made.folder.name }];
    const { choices } = (await (await get(app, "/api/setup/tool-spreadsheets")).json()) as ToolSpreadsheetList;
    expect(choices).toMatchObject([{ id, testCopy: false, preselected: true }]);

    const early = await post(app, "/api/setup/tool-spreadsheet", { id });
    const { error } = (await early.json()) as { error: string };
    expect([early.status, setup.readPicked()]).toEqual([422, null]);
    expect(SETTINGS.map((s) => s.name).filter((name) => error.includes(`, ${name}: `))).toEqual(BY_HAND);

    const { grid } = fakes.sheet(id).tab(SETTINGS_TAB);
    for (const name of BY_HAND) grid.find((r) => r[0]?.text === name)![1] = cell(DEMO_SETTINGS[name]!);
    expect((await post(app, "/api/setup/tool-spreadsheet", { id })).status).toBe(200);
    expect(setup.readPicked()).toBe(id);
    const months = await get(app, "/api/months");
    expect([months.status, await months.json()]).toEqual([200, expect.objectContaining({ sheet: "finance sheet" })]);
  });
});

describe("first run: Amazon, offered once", () => {
  it("offers Amazon's sign-in after the pick when the Settings name a store and it's signed out; Later is fine", async () => {
    const { app, setup } = await build({ amazonStore: "www.amazon.de" });
    await signIn(app, setup);

    const picked = await post(app, "/api/setup/tool-spreadsheet", { id: TEST_TOOL });
    expect(await picked.json()).toEqual({ step: "amazon", store: "www.amazon.de" });
    expect((await get(app, "/api/months")).status).toBe(200);

    const later = await post(app, "/api/setup/amazon", { signIn: false });
    expect(await later.json()).toEqual({ step: "ready" });
    expect(await view(app)).toEqual({ step: "ready" });
  });

  it("opens the Amazon window on Sign In to Amazon (#69), then is ready", async () => {
    const { app, setup } = await build({ amazonStore: "www.amazon.de" });
    await signIn(app, setup);
    await post(app, "/api/setup/tool-spreadsheet", { id: TEST_TOOL });

    const res = await post(app, "/api/setup/amazon", { signIn: true });

    expect(await res.json()).toEqual({ step: "ready" });
    const amazon = (await (await get(app, "/api/amazon")).json()) as { state: string };
    expect(amazon.state).toBe("signing-in");
  });

  it("doesn't offer it with no store, when already signed in, or on a later launch", async () => {
    for (const opts of [{}, { amazonStore: "www.amazon.de", amazonSignedIn: true }]) {
      const { app, setup } = await build(opts);
      await signIn(app, setup);
      expect(await (await post(app, "/api/setup/tool-spreadsheet", { id: TEST_TOOL })).json()).toEqual({
        step: "ready",
      });
    }
    const relaunch = await build({ token: true, picked: TEST_TOOL, amazonStore: "www.amazon.de" });
    expect(await view(relaunch.app)).toEqual({ step: "ready" });
  });
});

describe("npm run app, from a checkout", () => {
  it("has no first run: setup is ready and nothing is held back", async () => {
    const { app } = await build({}, { setup: undefined, program: { ...PROGRAM, testToolSpreadsheetId: TEST_TOOL } });

    expect(await view(app)).toEqual({ step: "ready", checkout: true });
    expect((await post(app, "/api/setup/google")).status).toBe(409);
    expect((await get(app, "/api/months")).status).toBe(200);
  });
});

describe("runInteractiveAuth's link (the real loopback flow, no Google contact)", () => {
  it("gives the sign-in page's address to onUrl, with the same scopes, and saves nothing when the sign-in is refused", async () => {
    const dir = mkdtempSync(join(tmpdir(), "books-setup-auth-"));
    try {
      const client = join(dir, "oauth-client.json");
      writeFileSync(
        client,
        JSON.stringify({ installed: { client_id: "made-up.apps.example", client_secret: "made-up-secret" } }),
      );
      const token = join(dir, "data", "google-token.json");
      const urls: string[] = [];
      const done = runInteractiveAuth(
        { oauthClient: client, googleToken: token },
        { onUrl: (url) => urls.push(url) },
      ).then(
        () => null,
        (err: unknown) => err,
      );
      await expect.poll(() => urls.length).toBe(1);

      const page = new URL(urls[0]!);
      expect(page.searchParams.get("scope")).toBe(SCOPES.join(" "));
      expect(page.searchParams.get("client_id")).toBe("made-up.apps.example");
      expect(urls[0]).not.toContain("made-up-secret");
      // The admin says no on Google's page: Google sends the browser back to the loopback address with an error.
      const back = new URL(page.searchParams.get("redirect_uri")!);
      back.searchParams.set("error", "access_denied");
      back.searchParams.set("state", page.searchParams.get("state")!);
      await fetch(back);

      expect(String(await done)).toBe("AuthError: Google sign-in failed: access_denied");
      expect(existsSync(token)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("what first run's answers hold", () => {
  it("never holds the token or the OAuth client's secret", () => {
    expect(answers.length).toBeGreaterThan(30);
    for (const body of answers) {
      expect(body).not.toContain("sandbox-refresh-token");
      expect(body).not.toContain("sandbox-access-token");
      expect(body).not.toContain("client_secret");
    }
  });
});
