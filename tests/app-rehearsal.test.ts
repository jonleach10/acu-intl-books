// The installed app on a rehearsal (#506): the launch program its rehearsal.json gives, the homes it starts in, and the
// tool spreadsheets it refuses, at the pick and after it. The pure parts, then Seam 1 on the in-memory fakes.
// Synthetic data only.

import { describe, expect, it } from "vitest";
import { createApp } from "../src/app/server/app";
import { memoryAssets } from "../src/app/server/assets";
import { ProgramSource } from "../src/app/server/program-source";
import {
  installedProgram,
  notTheDemoWorlds,
  parseRehearsal,
  REHEARSAL_NAME,
  rehearsalText,
} from "../src/app/server/rehearsal";
import { TOOL_SPREADSHEET_SUFFIX } from "../src/app/server/setup";
import { fakePorts, type FakePorts } from "../src/sandbox/fakes/ports";
import { FakeSetup } from "../src/sandbox/fakes/setup";
import { cell } from "../src/sandbox/fakes/sheets";
import { parseConfig } from "../src/shared/config";
import { launchFromDataFolder, type Program, programFromConfig } from "../src/shared/program";
import { SETTINGS_TAB } from "../src/shared/settings";
import { fillSettings } from "./helpers/settings";

const FOLDER = "Made-up demo folder";
const SUPPORT = "/Users/someone/Library/Application Support";
const HOME = `${SUPPORT}/ACU Intl Books Rehearsal`;
const TEXT = rehearsalText(FOLDER);

describe("rehearsal.json", () => {
  it("names the demo folder, and reads back", () => {
    expect(JSON.parse(TEXT)).toEqual({ v: 1, myDriveFolderName: FOLDER });
    expect(parseRehearsal(TEXT)).toBe(FOLDER);
    expect(parseRehearsal(rehearsalText('It\'s a "demo" \\ folder'))).toBe('It\'s a "demo" \\ folder');
  });

  it.each([
    "",
    "{",
    "null",
    "[]",
    "{}",
    '{"v":1}',
    '{"v":2,"myDriveFolderName":"Demo"}',
    '{"v":1,"myDriveFolderName":""}',
    '{"v":1,"myDriveFolderName":"  "}',
    '{"v":1,"myDriveFolderName":3}',
  ])("refuses %j, rather than start as a release would", (text) => {
    expect(() => parseRehearsal(text)).toThrow(/rehearsal\.json/);
  });
});

describe("the installed app's launch program", () => {
  it("is a release's own, unchanged, without rehearsal.json, whatever the home is called", () => {
    for (const home of [`${SUPPORT}/ACU Intl Books`, "/somewhere/else"])
      expect(JSON.stringify(installedProgram(home, null))).toBe(JSON.stringify(launchFromDataFolder(null)));
  });

  it("names the demo folder in place of the shared drive with it", () => {
    expect(installedProgram(HOME, TEXT)).toEqual({ ...launchFromDataFolder(null), myDriveFolderName: FOLDER });
    expect(installedProgram(`${HOME}/`, TEXT).myDriveFolderName).toBe(FOLDER);
  });

  it.each([`${SUPPORT}/ACU Intl Books`, `${SUPPORT}/ACU Intl Books/`, `${HOME}/data`, "/somewhere/else"])(
    "never starts in %s, which isn't a rehearsal's home",
    (home) => {
      expect(() => installedProgram(home, TEXT)).toThrow(/rehearsal.*ACU Intl Books Rehearsal/);
    },
  );

  it("has a home no release's scripts name", () => {
    expect(REHEARSAL_NAME).toBe("ACU Intl Books Rehearsal");
  });
});

const TOOL = "demo-tool-picked";
const TEST_NAME = `Finance tool (test copy)${TOOL_SPREADSHEET_SUFFIX}`;

/** The demo world's program, as demo:setup's config.json gives it: its Settings leave Shared drive blank. */
const DEMO: Program = programFromConfig(
  parseConfig({
    spreadsheetId: "demo-not-production",
    testSpreadsheetId: "demo-finance-sheet",
    myDriveFolderName: FOLDER,
    testDriveFolder: "Check",
    yearFolderTemplate: "{year} Demo Finances",
    monthFolderTemplate: "({n}) {month} {year} Receipts",
    vendorName: "Some vendor",
    reportsDir: "/demo/reports",
  }),
);

/** Whose the picked tool spreadsheet is, by what its Settings say beside the demo world's own. */
const PRODUCTIONS = { "Test folder": "", "Shared drive": "Demo drive" };
const TEST_COPYS = { "Shared drive": "Demo drive" };

async function planted(settings: Record<string, string>, name = TEST_NAME): Promise<FakePorts> {
  const fakes = fakePorts(DEMO);
  await fillSettings(fakes, TOOL, DEMO, settings);
  // Its Drive file's name, which is the one the app reads.
  fakes.drive.files.find((f) => f.id === TOOL)!.name = name;
  return fakes;
}

describe("the tool spreadsheets a rehearsal may open", () => {
  const why = async (settings: Record<string, string>, name = TEST_NAME) => {
    const fakes = await planted(settings, name);
    return notTheDemoWorlds(name, await fakes.sheet(TOOL).readCells(SETTINGS_TAB));
  };

  it("takes the demo world's", async () => {
    expect(await why({})).toBeNull();
  });

  it("refuses production's, by its blank Test folder, whatever else its Settings say or lack", async () => {
    for (const settings of [PRODUCTIONS, { "Test folder": "" }, { ...PRODUCTIONS, Signer: "" }])
      expect(await why(settings)).toMatch(/^This is a rehearsal.*production's.*no Test folder/);
  });

  it("refuses one named as production's is, whatever its Settings say", async () => {
    expect(await why({}, `Finance tool${TOOL_SPREADSHEET_SUFFIX}`)).toMatch(/production's.*its name/);
    expect(notTheDemoWorlds(`Finance tool${TOOL_SPREADSHEET_SUFFIX}`, null)).toMatch(/production's.*its name/);
  });

  it("refuses the program's test copy, by its Shared drive, and never says to clear that", async () => {
    const refusal = await why(TEST_COPYS);

    expect(refusal).toMatch(/^This is a rehearsal.*name a shared drive/);
    expect(refusal).not.toMatch(/clear/i);
  });

  it("leaves Settings that say neither to the app's own check", async () => {
    expect(notTheDemoWorlds("Some spreadsheet", null)).toBeNull();
    expect(notTheDemoWorlds("Some spreadsheet", [[cell("Nothing"), cell("here")]])).toBeNull();
  });
});

describe("a rehearsal's program from Settings", () => {
  const source = (fakes: FakePorts, launch = installedProgram(HOME, TEXT)) =>
    new ProgramSource({
      launch,
      production: false,
      picked: () => TOOL,
      open: async (target) => fakes.sheet(target.id),
      sharedDriveToFix: async () => {
        throw new Error("A rehearsal has no shared drive to check.");
      },
    });

  it("keeps the demo folder, reads Shared drive blank as right, and is a test copy's", async () => {
    const src = source(await planted({}));
    const read = await src.read({ fresh: true });

    expect(read.problem).toBeNull();
    expect(read.program).toMatchObject({
      myDriveFolderName: FOLDER,
      sharedDriveName: "",
      testDriveFolder: "Check",
      financeSheets: [{ year: 2026, spreadsheetId: "demo-finance-sheet" }],
      testToolSpreadsheetId: TOOL,
    });
    expect(src.production()).toBe(false);
  });

  it.each([
    ["production's", PRODUCTIONS, /production's/],
    ["the test copy's", TEST_COPYS, /name a shared drive/],
  ])("refuses %s, and gives a program that names no spreadsheet at all", async (_whose, settings, why) => {
    const src = source(await planted(settings));
    const read = await src.read({ fresh: true });

    expect(read).toMatchObject({ problem: expect.stringMatching(why), refused: true, tool: { state: "unusable" } });
    expect(read.toFix).toBeUndefined();
    expect(read.program).toMatchObject({ toolSpreadsheetId: null, testToolSpreadsheetId: null, spreadsheetId: "" });
    expect([read.program.testSpreadsheetId, read.program.financeSheets]).toEqual([null, null]);
    expect(src.production()).toBe(false);
  });

  it("takes the demo world's again once its Settings are right, after a refusal or a setting to fix", async () => {
    const fakes = await planted(PRODUCTIONS);
    const src = source(fakes);
    const tab = fakes.sheet(TOOL).tab(SETTINGS_TAB);
    const row = (name: string) => tab.grid.find((r) => r[0]?.text === name)!;

    expect((await src.read({ fresh: true })).refused).toBe(true);
    row("Shared drive")[1] = cell("");
    row("Test folder")[1] = cell("Check");
    // A second Test folder row: Settings say neither, and nothing may take that for production's.
    tab.grid.push([cell("Test folder"), cell("Check"), cell("")]);
    expect((await src.read({ fresh: true })).problem).toMatch(/Test folder is in rows/);
    expect(src.production()).toBe(false);

    tab.grid.pop();
    expect((await src.read({ fresh: true })).problem).toBeNull();
  });

  it("without rehearsal.json, production's Settings are taken as before, and the test copy's", async () => {
    for (const [settings, production] of [
      [PRODUCTIONS, true],
      [TEST_COPYS, false],
    ] as const) {
      const fakes = await planted(settings);
      const src = new ProgramSource({
        launch: installedProgram(`${SUPPORT}/ACU Intl Books`, null),
        production: false,
        picked: () => TOOL,
        open: async (target) => fakes.sheet(target.id),
        sharedDriveToFix: async () => null,
      });

      const read = await src.read({ fresh: true });
      expect([read.problem, src.production()]).toEqual([null, production]);
      expect("myDriveFolderName" in read.program).toBe(false);
    }
  });
});

describe("a rehearsal's first run", () => {
  const PORT = 4321;
  const TOKEN = "made-at-launch-for-this-test";

  async function app(settings: Record<string, string>, picked?: string, name = TEST_NAME) {
    const fakes = await planted(settings, name);
    const opened: string[] = [];
    const log: string[] = [];
    const setup = new FakeSetup({
      token: true,
      picked,
      found: [{ id: TOOL, name: TEST_NAME, folder: "Finance tool" }],
    });
    const ports: FakePorts = {
      ...fakes,
      openSheets: async (target) => {
        opened.push(target.id);
        return fakes.sheet(target.id);
      },
    };
    const served = createApp({
      token: TOKEN,
      workFolder: "/demo/cache",
      port: PORT,
      person: { name: "support" },
      program: installedProgram(HOME, TEXT),
      ports: () => ports,
      production: false,
      screens: memoryAssets({ "index.html": "<div id=root></div>" }),
      log: (line) => void log.push(line),
      thisMac: { host: "Support-Mac#aaaabbbb", pid: 4242, processAlive: () => false },
      setup: { ports: setup, data: setup },
    });
    const headers = { host: `127.0.0.1:${PORT}`, cookie: `books-token=${TOKEN}` };
    return {
      setup,
      opened,
      log,
      get: (path: string) => served.request(path, { headers }),
      post: (path: string, body: unknown) =>
        served.request(path, {
          method: "POST",
          headers: { ...headers, origin: `http://127.0.0.1:${PORT}`, "content-type": "application/json" },
          body: JSON.stringify(body),
        }),
    };
  }

  it("keeps a pick of the demo world's tool spreadsheet", async () => {
    const { post, setup } = await app({});

    expect((await post("/api/setup/tool-spreadsheet", { id: TOOL })).status).toBe(200);
    expect(setup.readPicked()).toBe(TOOL);
  });

  it.each([
    ["production's", PRODUCTIONS, /production's/],
    ["the test copy's", TEST_COPYS, /name a shared drive/],
  ])("refuses %s with the whole reason, asks nobody to fix it, and keeps nothing", async (_whose, settings, why) => {
    const { post, setup, log } = await app(settings);

    const answer = await post("/api/setup/tool-spreadsheet", { id: TOOL });
    const { error } = (await answer.json()) as { error: string };

    expect(answer.status).toBe(422);
    expect(error).toMatch(/^This is a rehearsal/);
    expect(error).toMatch(why);
    expect(error).not.toMatch(/fix/i);
    expect(setup.readPicked()).toBeNull();
    expect(log.join("\n")).not.toContain(TOOL);
  });

  // By its name too, with Settings that nothing else would stop: only the refusal keeps those from being opened.
  it.each([
    ["Settings", PRODUCTIONS, TEST_NAME],
    ["name", {}, `Finance tool${TOOL_SPREADSHEET_SUFFIX}`],
  ])("opens nothing past the Settings of production's, by its %s, when picked already", async (_by, settings, name) => {
    const { get, post, opened } = await app(settings, TOOL, name);

    for (const path of ["/api/months", "/api/lock", "/api/items/closed", "/api/log", "/api/rules"]) await get(path);
    const started = await post("/api/runs", { kind: "mark-no-receipt" });

    expect(started.status).toBeGreaterThanOrEqual(400);
    // The tool spreadsheet is opened to read whose it is, and what its finance sheet's name says is never opened.
    expect(new Set(opened.filter((id) => id !== ""))).toEqual(new Set([TOOL]));
  });
});
