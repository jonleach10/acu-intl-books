// tool-setup (#51, door 1): the Tool folder, the tool spreadsheet and its registered tabs, on the fakes.
// Synthetic data only.

import { describe, expect, it } from "vitest";
import { fakePorts } from "../src/sandbox/fakes/ports";
import { cell } from "../src/sandbox/fakes/sheets";
import { ITEM_COLUMNS } from "../src/shared/items/line";
import { SETTINGS, settingValuesFrom } from "../src/shared/settings";
import type { SpreadsheetTarget } from "../src/shared/config";
import type { CliRun } from "../src/shared/run-lock/cli";
import { logRun, logsMade, runLogged } from "../src/shared/write-path/cli";
import { buildToolSetupReport, toolSetupSummaryLine } from "../src/tools/tool-setup/report";
import { runToolSetup, type ToolSetupOptions } from "../src/tools/tool-setup/run";
import { logRows } from "./helpers/log-rows";
import { TEST_PROGRAM } from "./helpers/program";

const SHEET_MIME = "application/vnd.google-apps.spreadsheet";

function setUp() {
  const ports = fakePorts(TEST_PROGRAM);
  const testFolder = ports.drive.addPath(["2026 Demo Finances", "TEST"]);
  const run = (opts: Partial<ToolSetupOptions> = {}) =>
    runToolSetup(
      { drive: ports.drive, openSheets: async (id) => ports.sheet(id) },
      {
        dryRun: false,
        production: false,
        folderName: "Finance tool",
        parentPath: ["2026 Demo Finances", "TEST"],
        fromConfig: null,
        knownId: null,
        driveRoot: TEST_PROGRAM,
        ...opts,
      },
    );
  const text = (id: string, tab: string) =>
    ports
      .sheet(id)
      .tab(tab)
      .grid.map((r) => r.map((c) => c.text));
  return { ports, testFolder, run, text };
}

describe("runToolSetup: a first set-up on the test copy", () => {
  it("makes the test Tool folder inside the test folder, its spreadsheet, and every tab: Settings, Categories, Run lock and Needs attention", async () => {
    const { ports, testFolder, run, text } = setUp();

    const result = await run();

    const folder = ports.drive.folders.find((f) => f.name === "Finance tool (test copy)")!;
    expect(folder.parentId).toBe(testFolder);
    const files = ports.drive.files.filter((f) => f.folderId === folder.id);
    expect(files.map((f) => [f.name, f.mimeType])).toEqual([
      ["Finance tool (test copy) – settings and state", SHEET_MIME],
    ]);
    const id = files[0]!.id;
    expect(result.spreadsheet).toEqual({ name: "Finance tool (test copy) – settings and state", id, created: true });
    expect(result.folder.created).toBe(true);
    expect(ports.sheet(id).titles()).toEqual([
      "Settings",
      "Finance sheets",
      "Categories",
      "Run lock",
      "Needs attention",
      "Vendors",
      "Credits",
      "Tags",
    ]);
    expect(text(id, "Settings")).toEqual([
      ["Setting", "Value", "What it is"],
      ...SETTINGS.map((s) => [s.name, s.startsAs ?? "", s.what]),
    ]);
    expect(text(id, "Categories")).toEqual([["Category", "Used for", "No receipt needed because", "Turned off on"]]);
    expect(result.tabsAdded).toEqual([
      "Settings",
      "Finance sheets",
      "Categories",
      "Run lock",
      "Needs attention",
      "Vendors",
      "Credits",
      "Tags",
    ]);
    expect(result.rowsAdded).toHaveLength(SETTINGS.length);
  });

  it("leaves every required setting to fill in when nothing comes from config.json", async () => {
    const { run } = setUp();
    const result = await run();
    expect(result.valuesFilled).toEqual([]);
    const toFill = result.settings.filter((p) => p.level === "error").map((p) => p.setting);
    expect(toFill).toContain("Shared drive");
    expect(toFill).toContain("Signer");
    expect(toFill).not.toContain("Test folder");
  });

  it("with values from config.json, fills them in and leaves the rest blank", async () => {
    const { run, text } = setUp();
    const result = await run({ fromConfig: { "Shared drive": "Demo drive", "Test folder": "TEST", Signer: "" } });
    const id = result.spreadsheet.id!;
    const rows = text(id, "Settings");
    expect(rows.find((r) => r[0] === "Shared drive")![1]).toBe("Demo drive");
    expect(rows.find((r) => r[0] === "Test folder")![1]).toBe("TEST");
    expect(rows.find((r) => r[0] === "Signer")![1]).toBe("");
    expect(result.valuesFilled).toEqual(["Shared drive", "Test folder"]);
    expect(result.settings.map((p) => p.setting)).not.toContain("Shared drive");
  });

  it("in My Drive mode (#337), doesn't ask for the Shared drive, which config.json's My Drive folder replaces", async () => {
    const { run } = setUp();
    const shared = await run();
    expect(shared.settings.map((p) => p.setting)).toContain("Shared drive");
    const myDrive = await run({ driveRoot: { sharedDriveName: "", myDriveFolderName: "Demo finances" } });
    expect(myDrive.settings.map((p) => p.setting)).not.toContain("Shared drive");
  });
});

describe("runToolSetup: the Run lock tab (#53)", () => {
  it("adds Run lock with its header, an empty record row and the note for people on row 4", async () => {
    const { run, text } = setUp();

    const result = await run();

    const id = result.spreadsheet.id!;
    expect(result.tabsAdded).toContain("Run lock");
    expect(text(id, "Run lock")).toEqual([
      ["Run", "Person", "Via", "What", "Started", "Refreshed", "Step", "Process"],
      [],
      [],
      ["The tools keep row 2. Don't edit it while a run is going."],
    ]);
  });

  it("adds Run lock to a tool spreadsheet set up before it existed, and nothing on the next run", async () => {
    const { ports, run, text } = setUp();
    const id = (await run()).spreadsheet.id!;
    const sheet = ports.sheet(id);
    sheet.tabs = sheet.tabs.filter((t) => t.title !== "Run lock");

    expect((await run()).tabsAdded).toEqual(["Run lock"]);
    expect(text(id, "Run lock")[3]).toEqual(["The tools keep row 2. Don't edit it while a run is going."]);
    expect((await run()).tabsAdded).toEqual([]);
  });
});

describe("runToolSetup: running again", () => {
  it("finds what the first run made, adds nothing and writes nothing", async () => {
    const { ports, run } = setUp();
    const first = await run();
    const id = first.spreadsheet.id!;
    const writesBefore = ports.sheet(id).writes.length;
    const batchesBefore = ports.sheet(id).batches.length;
    const foldersBefore = ports.drive.folders.length;

    const second = await run();

    expect(second.folder.created).toBe(false);
    expect(second.spreadsheet).toEqual({ ...first.spreadsheet, created: false });
    expect(second.tabsAdded).toEqual([]);
    expect(second.rowsAdded).toEqual([]);
    expect(second.valuesFilled).toEqual([]);
    expect(ports.drive.folders).toHaveLength(foldersBefore);
    expect(ports.sheet(id).batches).toHaveLength(batchesBefore);
    expect(
      ports
        .sheet(id)
        .writes.slice(writesBefore)
        .flatMap((w) => w.writes),
    ).toEqual([]);
  });

  it("never writes over a filled Value, and fills only a blank one", async () => {
    const { ports, run, text } = setUp();
    const id = (await run()).spreadsheet.id!;
    const sheet = ports.sheet(id);
    const signerRow = text(id, "Settings").findIndex((r) => r[0] === "Signer");
    await sheet.writeCells(sheet.tab("Settings").sheetId, [
      { row: signerRow, col: 1, value: { kind: "text", text: "Typed by support" } },
    ]);

    const again = await run({ fromConfig: { Signer: "From config", "Support name": "Support" } });

    const rows = text(id, "Settings");
    expect(rows[signerRow]![1]).toBe("Typed by support");
    expect(rows.find((r) => r[0] === "Support name")![1]).toBe("Support");
    expect(again.valuesFilled).toEqual(["Support name"]);
  });

  it("leaves a blank Missing Receipt Form limit for a person to fill in, and one that is typed as it is", async () => {
    const LIMIT = "Missing Receipt Form limit";
    const fromConfig = settingValuesFrom(TEST_PROGRAM, { isProduction: false });
    const { ports, run, text } = setUp();
    const first = await run({ fromConfig });
    const id = first.spreadsheet.id!;
    const row = text(id, "Settings").findIndex((r) => r[0] === LIMIT);
    const left = (result: typeof first) =>
      buildToolSetupReport(result, { today: "2026-12-26", label: "test copy" })
        .toString()
        .split("## Settings left to fill in or fix")[1]!
        .split("\n## ")[0]!;

    // Both with the tab just made, and with its row there and blank.
    for (const result of [first, await run({ fromConfig })]) {
      expect(text(id, "Settings")[row]!.slice(0, 2)).toEqual([LIMIT, ""]);
      expect(result.valuesFilled).not.toContain(LIMIT);
      expect(result.settings).toContainEqual(expect.objectContaining({ level: "error", setting: LIMIT }));
      expect(left(result)).toContain(LIMIT);
    }

    ports.sheet(id).tab("Settings").grid[row]![1] = cell("€100.00");
    const typed = await run({ fromConfig });
    expect(text(id, "Settings")[row]![1]).toBe("€100.00");
    expect(typed.settings.map((p) => p.setting)).not.toContain(LIMIT);
    expect(left(typed)).not.toContain(LIMIT);
  });

  it.each([null, { Signer: "From config" }])(
    "adds the Item labels row with its two labels, and the items' tab, to a spreadsheet set up before them (from config: %j)",
    async (fromConfig) => {
      const { ports, run, text } = setUp();
      const id = (await run()).spreadsheet.id!;
      const sheet = ports.sheet(id);
      sheet.tabs = sheet.tabs.filter((t) => t.title !== "Needs attention");
      const settings = sheet.tab("Settings");
      settings.grid = settings.grid.filter((r) => r[0]?.text !== "Item labels");

      const result = await run({ fromConfig });

      expect([result.tabsAdded, result.rowsAdded]).toEqual([["Needs attention"], ["Item labels"]]);
      expect(text(id, "Settings").at(-1)!.slice(0, 2)).toEqual(["Item labels", "Ask Someone, Waiting for the Vendor"]);
      expect(text(id, "Needs attention")).toEqual([[...ITEM_COLUMNS]]);
      expect(result.settings.map((p) => p.setting)).not.toContain("Item labels");
      const again = await run({ fromConfig });
      expect([again.tabsAdded, again.rowsAdded, again.valuesFilled]).toEqual([[], [], []]);
    },
  );

  it.each(["", "Later"])(
    "leaves an Item labels row that says %j as it is, also with values from config",
    async (own) => {
      const { ports, run, text } = setUp();
      const id = (await run()).spreadsheet.id!;
      const row = text(id, "Settings").findIndex((r) => r[0] === "Item labels");
      ports.sheet(id).tab("Settings").grid[row]![1] = cell(own);

      const result = await run({ fromConfig: settingValuesFrom(TEST_PROGRAM, { isProduction: false }) });

      expect(text(id, "Settings")[row]![1]).toBe(own);
      expect(result.settings.some((p) => p.setting === "Item labels")).toBe(own === "");
    },
  );

  it("names the columns a tab's header has lost, and changes nothing there", async () => {
    const { ports, run, text } = setUp();
    const id = (await run()).spreadsheet.id!;
    expect((await run()).problems).toEqual([]);
    // A line somebody put above the header is no lost column.
    ports
      .sheet(id)
      .tab("Needs attention")
      .grid.unshift([cell("Kept by the tools")]);
    expect((await run()).problems).toEqual([]);
    const header = ports.sheet(id).tab("Needs attention").grid[1]!;
    header[ITEM_COLUMNS.indexOf("Label")] = cell("Lable");
    header[ITEM_COLUMNS.indexOf("Holds")] = cell("");
    const before = text(id, "Needs attention");

    const result = await run();

    expect(result.problems).toEqual([
      "The Needs attention tab's header has no Label, Holds. Add it by hand: the app can't read the tab.",
    ]);
    expect(text(id, "Needs attention")).toEqual(before);
  });

  it("adds a registered tab and a setting row the spreadsheet lacks, keeping what is there", async () => {
    const { ports, run, text } = setUp();
    const folder = ports.drive.addPath(["2026 Demo Finances", "TEST", "Finance tool (test copy)"]);
    const id = await ports.drive.createSpreadsheet(folder, "Finance tool (test copy) – settings and state");
    const sheet = ports.sheet(id);
    const tabId = sheet.tab("Sheet1").sheetId;
    await sheet.batchUpdate([
      { updateSheetProperties: { properties: { sheetId: tabId, title: "Settings" }, fields: "title" } },
    ]);
    await sheet.writeCells(tabId, [
      ...["Setting", "Value", "What it is"].map((t, col) => ({
        row: 0,
        col,
        value: { kind: "text" as const, text: t },
      })),
      { row: 1, col: 0, value: { kind: "text", text: "Program name" } },
      { row: 1, col: 1, value: { kind: "text", text: "Demo programme" } },
    ]);

    const result = await run();

    expect(result.spreadsheet).toEqual({ name: "Finance tool (test copy) – settings and state", id, created: false });
    expect(result.tabsAdded).toEqual([
      "Finance sheets",
      "Categories",
      "Run lock",
      "Needs attention",
      "Vendors",
      "Credits",
      "Tags",
    ]);
    expect(sheet.titles()).toEqual([
      "Settings",
      "Finance sheets",
      "Categories",
      "Run lock",
      "Needs attention",
      "Vendors",
      "Credits",
      "Tags",
    ]);
    const rows = text(id, "Settings");
    expect(rows[1]!.slice(0, 2)).toEqual(["Program name", "Demo programme"]);
    expect(result.rowsAdded).toEqual(SETTINGS.map((s) => s.name).filter((n) => n !== "Program name"));
    expect(rows).toHaveLength(SETTINGS.length + 1);
  });

  it("reports a tool spreadsheet other than the one config.json names in a dry run, and refuses it live", async () => {
    const { run } = setUp();
    const production = { production: true, parentPath: [] };
    const id = (await run(production)).spreadsheet.id!;
    expect((await run({ ...production, knownId: id })).problems).toEqual([]);
    const why = `config.json's "toolSpreadsheetId" names tool spreadsheet another-id, but the one in "Finance tool" is ${id}. Check which is right.`;
    expect((await run({ ...production, knownId: "another-id", dryRun: true })).problems).toEqual([why]);
    await expect(run({ ...production, knownId: "another-id" })).rejects.toThrow(why);
  });

  it("on the test copy, reports another spreadsheet of the name beside the one config.json names", async () => {
    const { ports, testFolder, run } = setUp();
    const knownId = (await run()).spreadsheet.id!;
    expect((await run({ knownId })).problems).toEqual([]);
    ports.drive.files.find((f) => f.id === knownId)!.name = "Renamed by support";
    const folder = (await ports.drive.findFolder(testFolder, "Finance tool (test copy)"))!;
    const other = await ports.drive.createSpreadsheet(folder, "Finance tool (test copy) – settings and state");
    expect((await run({ knownId, dryRun: true })).problems).toEqual([
      `config.json's "testToolSpreadsheetId" names tool spreadsheet ${knownId}, but the one in "Finance tool (test copy)" is ${other}. Check which is right.`,
    ]);
  });

  it("on the test copy, refuses an ID in config.json that Drive doesn't have, and makes nothing", async () => {
    const { ports, run } = setUp();
    const foldersBefore = ports.drive.folders.length;
    for (const dryRun of [true, false]) {
      await expect(run({ knownId: "another-id", dryRun })).rejects.toThrow(
        `config.json's "testToolSpreadsheetId" names tool spreadsheet another-id, but its folder wasn't found: File not found: another-id`,
      );
    }
    expect(ports.drive.folders).toHaveLength(foldersBefore);
    expect(ports.drive.files).toEqual([]);
  });
});

describe("runToolSetup: a dry run", () => {
  it("says what it would make and writes nothing", async () => {
    const { ports, run } = setUp();
    const foldersBefore = ports.drive.folders.length;

    const result = await run({ dryRun: true, fromConfig: { "Shared drive": "Demo drive" } });

    expect(result.folder).toEqual({ name: "Finance tool (test copy)", created: true });
    expect(result.spreadsheet).toEqual({
      name: "Finance tool (test copy) – settings and state",
      id: null,
      created: true,
    });
    expect(result.tabsAdded).toEqual([
      "Settings",
      "Finance sheets",
      "Categories",
      "Run lock",
      "Needs attention",
      "Vendors",
      "Credits",
      "Tags",
    ]);
    expect(result.rowsAdded).toHaveLength(SETTINGS.length);
    expect(result.valuesFilled).toEqual(["Shared drive"]);
    expect(ports.drive.folders).toHaveLength(foldersBefore);
    expect(ports.drive.files).toEqual([]);
    expect(ports.spreadsheets.ids()).toEqual([]);
  });
});

describe("runToolSetup: production and refusals", () => {
  it("makes production's Tool folder at the shared drive's root, without (test copy)", async () => {
    const { ports, run } = setUp();
    const result = await run({ production: true, parentPath: [] });
    const folder = ports.drive.folders.find((f) => f.name === "Finance tool")!;
    expect(folder.parentId).toBe(ports.drive.driveId);
    expect(result.spreadsheet.name).toBe("Finance tool – settings and state");
    expect(ports.drive.files.find((f) => f.id === result.spreadsheet.id)!.folderId).toBe(folder.id);
  });

  it("refuses when a folder on the way is missing, and makes nothing", async () => {
    const { ports, run } = setUp();
    await expect(run({ parentPath: ["2026 Demo Finances", "NOT THERE"] })).rejects.toThrow(
      'Folder "NOT THERE" not found in the shared drive "Test drive", under 2026 Demo Finances. Make it, then run again.',
    );
    expect(ports.drive.files).toEqual([]);
  });

  it("refuses two spreadsheets of the tool spreadsheet's name, and two Tool folders", async () => {
    const twoSheets = setUp();
    const folder = twoSheets.ports.drive.addPath(["2026 Demo Finances", "TEST", "Finance tool (test copy)"]);
    await twoSheets.ports.drive.createSpreadsheet(folder, "Finance tool (test copy) – settings and state");
    await twoSheets.ports.drive.createSpreadsheet(folder, "Finance tool (test copy) – settings and state");
    await expect(twoSheets.run()).rejects.toThrow("More than one spreadsheet named");

    const twoFolders = setUp();
    await twoFolders.ports.drive.createFolder(twoFolders.testFolder, "Finance tool (test copy)");
    await twoFolders.ports.drive.createFolder(twoFolders.testFolder, "Finance tool (test copy)");
    await expect(twoFolders.run()).rejects.toThrow("More than one folder named");
  });

  it("refuses to make a second tool spreadsheet when config.json names one it can't find by name", async () => {
    const { ports, run } = setUp();
    const knownId = (await run()).spreadsheet.id!;
    // Support renamed it in Drive; config.json still names it.
    ports.drive.files.find((f) => f.id === knownId)!.name = "Finance tool (test copy) – renamed";
    const filesBefore = ports.drive.files.length;

    const dry = await run({ knownId, dryRun: true });
    expect(dry.problems).toEqual([
      `config.json's "testToolSpreadsheetId" names tool spreadsheet ${knownId}, but there is no "Finance tool (test copy) – settings and state" in the folder it's in. Check that ID. If it's right, give the spreadsheet that name again. If not, correct it or take it out of config.json. Then run again.`,
    ]);
    await expect(run({ knownId })).rejects.toThrow(
      `config.json's "testToolSpreadsheetId" names tool spreadsheet ${knownId}`,
    );
    expect(ports.drive.files).toHaveLength(filesBefore);
  });
});

describe("runToolSetup: running again after a run that stopped", () => {
  it("writes the header of a registered tab the stopped run added but left empty", async () => {
    const { ports, text } = setUp();
    let down = true;
    const runWith = () =>
      runToolSetup(
        {
          drive: ports.drive,
          openSheets: async (id) => {
            const sheet = ports.sheet(id);
            sheet.throwOnTab = down ? "Categories" : null;
            return sheet;
          },
        },
        {
          dryRun: false,
          production: false,
          folderName: "Finance tool",
          parentPath: ["2026 Demo Finances", "TEST"],
          fromConfig: null,
          knownId: null,
          driveRoot: TEST_PROGRAM,
        },
      );
    await expect(runWith()).rejects.toThrow("Sheets is down");
    const id = ports.spreadsheets.ids()[0]!;
    expect(ports.sheet(id).titles()).toEqual(["Settings", "Finance sheets", "Categories"]);

    down = false;
    await runWith();

    expect(ports.sheet(id).titles()).toEqual([
      "Settings",
      "Finance sheets",
      "Categories",
      "Run lock",
      "Needs attention",
      "Vendors",
      "Credits",
      "Tags",
    ]);
    expect(text(id, "Categories")).toEqual([["Category", "Used for", "No receipt needed because", "Turned off on"]]);
    expect(text(id, "Settings")[0]).toEqual(["Setting", "Value", "What it is"]);
  });

  it("takes over Google's empty first tab even when an earlier run made the spreadsheet", async () => {
    const { ports } = setUp();
    let opens = 0;
    const runWith = () =>
      runToolSetup(
        {
          drive: ports.drive,
          openSheets: async (id) => {
            opens++;
            if (opens === 1) throw new Error("Sheets is down");
            return ports.sheet(id);
          },
        },
        {
          dryRun: false,
          production: false,
          folderName: "Finance tool",
          parentPath: ["2026 Demo Finances", "TEST"],
          fromConfig: null,
          knownId: null,
          driveRoot: TEST_PROGRAM,
        },
      );
    await expect(runWith()).rejects.toThrow("Sheets is down");
    const id = ports.spreadsheets.ids()[0]!;

    await runWith();

    expect(ports.sheet(id).titles()).toEqual([
      "Settings",
      "Finance sheets",
      "Categories",
      "Run lock",
      "Needs attention",
      "Vendors",
      "Credits",
      "Tags",
    ]);
  });

  it("leaves a tab someone added by hand alone, beside the registered ones", async () => {
    const { ports, run } = setUp();
    const folder = ports.drive.addPath(["2026 Demo Finances", "TEST", "Finance tool (test copy)"]);
    const id = await ports.drive.createSpreadsheet(folder, "Finance tool (test copy) – settings and state");
    const sheet = ports.sheet(id);
    await sheet.writeCells(sheet.tab("Sheet1").sheetId, [{ row: 0, col: 0, value: { kind: "text", text: "Notes" } }]);

    await run();

    expect(sheet.titles()).toEqual([
      "Sheet1",
      "Settings",
      "Finance sheets",
      "Categories",
      "Run lock",
      "Needs attention",
      "Vendors",
      "Credits",
      "Tags",
    ]);
    expect(sheet.cellAt("Sheet1", 0, 0).text).toBe("Notes");
  });
});

// #52b step 9 (§2.8): tool-setup on the write path, once the tool spreadsheet and its Run lock tab exist.
describe("runToolSetup on the write path", () => {
  const RUN = "20261115-100000-a1b2c3";
  const locked: CliRun = {
    lockLine: `taken (run ${RUN})`,
    shouldStop: () => false,
    runId: RUN,
    person: "The admin (admin@example.org)",
  };

  async function setUpLogged() {
    const w = setUp();
    const id = (await w.run()).spreadsheet.id!;
    const tool: SpreadsheetTarget = { id, isProduction: false, label: "the test tool spreadsheet" };
    const toolFolder = (await w.ports.drive.parentOf(id))!;
    const logged = (opts: Partial<ToolSetupOptions> = {}, run: CliRun = locked, dryRun = false) => {
      const logging = logRun(w.ports, run, {
        via: "CLI tool-setup",
        why: "Set up the tool spreadsheet",
        dryRun,
        toolSpreadsheet: tool,
        version: "0.1.0",
        offsetMinutes: () => 60,
      });
      return runLogged(
        logging,
        async (ports, keys) =>
          runToolSetup(
            { drive: await ports.openDrive(), openSheets: (sid) => ports.openSheets({ ...tool, id: sid }), keys },
            {
              dryRun,
              production: false,
              folderName: "Finance tool",
              parentPath: ["2026 Demo Finances", "TEST"],
              fromConfig: null,
              knownId: id,
              driveRoot: TEST_PROGRAM,
              ...opts,
            },
          ),
        toolSetupSummaryLine,
      ).then((out) => ({ ...out, logging }));
    };
    return { ...w, id, tool, toolFolder, logged };
  }

  it("logs a tab it adds with its header as one Change, and each Settings value it fills as its own, all on the tool spreadsheet", async () => {
    const w = await setUpLogged();
    const sheet = w.ports.sheet(w.id);
    sheet.tabs = sheet.tabs.filter((t) => t.title !== "Categories");
    const [first, second] = [SETTINGS[0]!.name, SETTINGS[1]!.name];

    const { result } = await w.logged({ fromConfig: { [first]: "Demo value 1", [second]: "Demo value 2" } });

    expect(result.tabsAdded).toEqual(["Categories"]);
    expect(result.valuesFilled).toEqual([first, second]);
    const rows = (await logRows(w.ports, w.toolFolder)).filter(
      (r) => r.Run === RUN && !["log made", "run started", "run finished"].includes(r.Kind ?? ""),
    );
    expect(new Set(rows.map((r) => r.Where))).toEqual(new Set(["Tool spreadsheet"]));
    const tab = rows.filter((r) => r.Tab === "Categories");
    expect(tab[0]!.Kind).toBe("tab added");
    expect(new Set(tab.map((r) => [r.Change, r.Why].join(" ")))).toEqual(new Set([`${RUN}-1 A tab the tool needs`]));
    const values = rows.filter((r) => r.Tab === "Settings");
    expect(values.map((r) => [r["New value"], r.Why, r.Change])).toEqual([
      ["Demo value 1", "Filled from config.json", `${RUN}-2`],
      ["Demo value 2", "Filled from config.json", `${RUN}-3`],
    ]);
  });

  it("logs a Settings row it adds as A setting the tool needs", async () => {
    const w = await setUpLogged();
    const settings = w.ports.sheet(w.id).tab("Settings");
    const last = settings.grid.length - 1;
    const name = settings.grid[last]![0]!.text;
    settings.grid = settings.grid.slice(0, last);

    const { result } = await w.logged();

    expect(result.rowsAdded).toEqual([name]);
    const rows = (await logRows(w.ports, w.toolFolder)).filter((r) => r.Tab === "Settings");
    expect(new Set(rows.map((r) => r.Why))).toEqual(new Set(["A setting the tool needs"]));
    expect(new Set(rows.map((r) => r.Change))).toEqual(new Set([`${RUN}-1`]));
  });

  it("a run that changes nothing logs its two run rows, and makes the year's log once", async () => {
    const w = await setUpLogged();
    const { logging, log } = await w.logged();
    expect(log.summaryRows).toEqual([
      ["Log rows", 2],
      ["Refused (filled cell)", 0],
    ]);
    expect(await logsMade(logging, { dryRun: false, toolSpreadsheet: w.tool, year: 2026 })).toBe(1);
    const again = await w.logged({}, { ...locked, runId: "20261115-110000-d4e5f6" });
    expect(await logsMade(again.logging, { dryRun: false, toolSpreadsheet: w.tool, year: 2026 })).toBe(0);
  });

  it("a dry run's Logs made is 1 while the year has no log and 0 once it has, and it writes nothing", async () => {
    const w = await setUpLogged();
    const dry = await w.logged({}, { ...locked, runId: null, person: null }, true);
    expect(await logsMade(dry.logging, { dryRun: true, toolSpreadsheet: w.tool, year: 2026 })).toBe(1);
    expect(await logRows(w.ports, w.toolFolder)).toEqual([]);

    await w.logged();
    expect(await logsMade(dry.logging, { dryRun: true, toolSpreadsheet: w.tool, year: 2026 })).toBe(0);
  });

  it("never renames a spare tab under the lock: with only Run lock left, it adds the others as new tabs", async () => {
    const w = await setUpLogged();
    const sheet = w.ports.sheet(w.id);
    sheet.tabs = sheet.tabs.filter((t) => t.title === "Run lock");
    const batchesBefore = sheet.batches.length;

    const { result } = await w.logged();

    expect(result.tabsAdded).toEqual([
      "Settings",
      "Finance sheets",
      "Categories",
      "Needs attention",
      "Vendors",
      "Credits",
      "Tags",
    ]);
    expect(sheet.batches).toHaveLength(batchesBefore);
    const added = (await logRows(w.ports, w.toolFolder)).filter((r) => r.Kind === "tab added");
    expect(added.map((r) => [r.Tab, r.Change])).toEqual([
      ["Settings", `${RUN}-1`],
      ["Finance sheets", `${RUN}-2`],
      ["Categories", `${RUN}-3`],
      ["Needs attention", `${RUN}-4`],
      ["Vendors", `${RUN}-5`],
      ["Credits", `${RUN}-6`],
      ["Tags", `${RUN}-7`],
    ]);
  });

  it("a first set-up that took no lock isn't logged, and says so", async () => {
    const w = await setUpLogged();
    const { log, logging } = await w.logged({}, { ...locked, runId: null, person: null });
    expect(log.notes).toEqual(["Not logged: this run took no run lock"]);
    expect(await logsMade(logging, { dryRun: false, toolSpreadsheet: w.tool, year: 2026 })).toBe(0);
  });
});
