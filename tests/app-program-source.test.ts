// The app's program, read from the tool spreadsheet's Settings (#51 step 7, Q8). On the fakes; synthetic data.

import { describe, expect, it } from "vitest";
import { ProgramSource } from "../src/app/server/program-source";
import { parseConfig } from "../src/shared/config";
import { launchFromDataFolder, type Program, programFromConfig } from "../src/shared/program";
import { fakePorts, type FakePorts } from "../src/sandbox/fakes/ports";
import { cell } from "../src/sandbox/fakes/sheets";
import { fillSettings, listSheets, type ListRow } from "./helpers/settings";

const TOOL = "demo-tool-test";

const LAUNCH: Program = programFromConfig(
  parseConfig({
    spreadsheetId: "demo-finance-sheet",
    testSpreadsheetId: "demo-test-copy",
    testToolSpreadsheetId: TOOL,
    sharedDriveName: "Demo drive",
    testDriveFolder: "Demo test",
    yearFolderTemplate: "{year} Demo Finances",
    monthFolderTemplate: "({n}) {month} {year} Receipts",
    vendorName: "Amazon",
    reportsDir: "/demo/reports",
  }),
);

/** The list fillSettings gives: the test copy, for 2026. */
const ONE_YEAR = [{ year: 2026, spreadsheetId: "demo-test-copy", finishedOn: null }];

function source(fakes: FakePorts, launch: Program = LAUNCH): ProgramSource {
  return new ProgramSource({
    launch,
    production: false,
    open: async (target) => fakes.sheet(target.id),
    sharedDriveToFix: async () => null,
  });
}

describe("the read of the months right after a bank line's save", () => {
  const build = async () => {
    const fakes = fakePorts(LAUNCH);
    await fillSettings(fakes, TOOL, LAUNCH, { "Support name": "Before" });
    let now = 1_000_000;
    const src = new ProgramSource({
      launch: LAUNCH,
      production: false,
      open: async (target) => fakes.sheet(target.id),
      sharedDriveToFix: async () => null,
      now: () => now,
    });
    const rename = (name: string) =>
      void (fakes
        .sheet(TOOL)
        .tab("Settings")
        .grid.find((r) => r[0]!.text === "Support name")![1] = cell(name));
    const months = async () => (await src.read({ fresh: true, forMonths: true })).program.supportName;
    const later = (ms: number) => void (now += ms);
    return { src, rename, months, later };
  };

  it("takes the Settings the save has just read, once", async () => {
    const { src, rename, months } = await build();
    await src.read({ fresh: true });
    src.goodForMonths();
    rename("After");
    expect([await months(), await months()]).toEqual(["Before", "After"]);
  });

  it("takes them for 15 seconds from when the save asked for them", async () => {
    for (const [ms, name] of [
      [14_999, "Before"],
      [15_000, "After"],
    ] as const) {
      const { src, rename, months, later } = await build();
      await src.read({ fresh: true });
      later(5_000);
      src.goodForMonths();
      rename("After");
      later(ms - 5_000);
      expect([ms, await months()]).toEqual([ms, name]);
    }
  });

  it("reads them itself with no save before it, after another fresh read, and once the save is a while ago", async () => {
    const { src, rename, months, later } = await build();
    await src.read({ fresh: true });
    rename("One");
    expect(await months()).toBe("One");

    src.goodForMonths();
    rename("Two");
    // As Start does: never from what a save read.
    expect((await src.read({ fresh: true })).program.supportName).toBe("Two");
    rename("Three");
    expect(await months()).toBe("Three");

    src.goodForMonths();
    rename("Four");
    later(15_000);
    expect(await months()).toBe("Four");
  });
});

describe("the app's program from Settings", () => {
  it("reads the tool spreadsheet's Settings into the program", async () => {
    const fakes = fakePorts(LAUNCH);
    await fillSettings(fakes, TOOL, LAUNCH, {
      "Money format": "1.234,56 €",
      "Missing Receipt Form limit": "60,00 €",
      "Date format": "YYYY-MM-DD",
      "Support name": "Demo support",
    });

    const { program, problem } = await source(fakes).read({ fresh: true });

    expect(problem).toBeNull();
    expect(program.moneyFormat).toEqual({ prefix: "", suffix: " €", group: ".", decimal: "," });
    expect(program.dateFormat).toBe("YYYY-MM-DD");
    expect(program.supportName).toBe("Demo support");
  });

  // Q8: a writing run refuses and names the problem; read-only screens keep working on config.json's program.
  it.each<[string, (fakes: FakePorts) => Promise<unknown>, Program, string]>([
    [
      "there's no tool spreadsheet in config.json",
      async () => {},
      { ...LAUNCH, testToolSpreadsheetId: null },
      'No "testToolSpreadsheetId" in config.json.',
    ],
    [
      "the tool spreadsheet has no Settings tab",
      async (fakes) => {
        fakes.sheet(TOOL).name = "Demo tool (test copy) – settings and state";
        await fakes.sheet(TOOL).addTab("Run lock");
      },
      LAUNCH,
      "The tool spreadsheet has no Settings tab. Ask support to run tool-setup.",
    ],
    [
      "there's no list of finance sheets either while a required setting is blank",
      async (fakes) => {
        await fillSettings(fakes, TOOL, LAUNCH, { Signer: "" });
        await listSheets(fakes, TOOL);
      },
      LAUNCH,
      "Signer: Fill in its Value. The Finance sheets tab has no finance sheet. Call support.",
    ],
    [
      "Google can't read the tool spreadsheet",
      async (fakes) => {
        await fillSettings(fakes, TOOL, LAUNCH);
        fakes.sheet(TOOL).readCells = async () => {
          throw new Error("The service is currently unavailable.");
        };
      },
      LAUNCH,
      "Something went wrong while the app checked the tool spreadsheet.",
    ],
  ])("keeps config.json's program and names the problem when %s", async (_what, arrange, launch, problem) => {
    const fakes = fakePorts(launch);
    await arrange(fakes);

    const read = await source(fakes, launch).read({ fresh: true });

    expect(read.program).toBe(launch);
    expect(read.problem).toContain(problem);
  });

  it("keeps the shared drive and the folders the picked tool spreadsheet's Settings name while another setting needs fixing", async () => {
    const fakes = fakePorts(LAUNCH);
    await fillSettings(fakes, TOOL, LAUNCH, { Signer: "" });
    const src = new ProgramSource({
      launch: launchFromDataFolder(null),
      production: false,
      picked: () => TOOL,
      open: async (target) => fakes.sheet(target.id),
      sharedDriveToFix: async () => null,
    });

    const first = await src.read({ fresh: true });
    const second = await src.read({ fresh: true });

    expect(first.problem).toContain("Signer: Fill in its Value.");
    expect(first.program).toEqual({
      ...launchFromDataFolder(TOOL),
      sharedDriveName: "Demo drive",
      testDriveFolder: "Demo test",
      yearFolderTemplate: "{year} Demo Finances",
      financeSheets: ONE_YEAR,
    });
    // One object, so the app keeps one set of ports for it.
    expect(second.program).toBe(first.program);
  });

  it.each<[string, Record<string, string>, Partial<Program>]>([
    [
      "both when both can be read",
      { "Date format": "YYYY-MM-DD", "Money format": "1.234,56 €", "Missing Receipt Form limit": "60,00 €" },
      { dateFormat: "YYYY-MM-DD", moneyFormat: { prefix: "", suffix: " €", group: ".", decimal: "," } },
    ],
    [
      "the date's alone when the money's can't be read",
      { "Date format": "YYYY-MM-DD", "Money format": "euros" },
      { dateFormat: "YYYY-MM-DD" },
    ],
  ])(
    "keeps config.json's program with the Settings' own formats while another needs fixing: %s",
    async (_w, over, own) => {
      const fakes = fakePorts(LAUNCH);
      await fillSettings(fakes, TOOL, LAUNCH, { Signer: "", "Shared drive": "Another drive", ...over });
      const src = source(fakes);

      const first = await src.read({ fresh: true });
      const second = await src.read({ fresh: true });

      expect(first.problem).toContain("Signer: Fill in its Value.");
      expect(first.program).toEqual({ ...LAUNCH, financeSheets: ONE_YEAR, ...own });
      expect(second.program).toBe(first.program);
    },
  );

  it("says, in the admin's words, that runs wait for Settings, then each setting to fix", async () => {
    const fakes = fakePorts(LAUNCH);
    await fillSettings(fakes, TOOL, LAUNCH, { Signer: "", "Support email": "support" });

    const { problem } = await source(fakes).read({ fresh: true });

    expect(problem).toBe(
      "Runs can't start until the tool spreadsheet's Settings are fixed. Row 26, Signer: Fill in its Value. " +
        'Row 30, Support email: "support" isn\'t an email address.',
    );
  });
});

describe("the list of finance sheets", () => {
  const NEXT = "demo-2027-copy";
  const TWO_YEARS: ListRow[] = [
    [2027, `https://docs.google.com/spreadsheets/d/${NEXT}/edit`],
    [2026, "demo-test-copy"],
  ];
  const listed = async (rows: readonly ListRow[], settings = {}, launch = LAUNCH) => {
    const fakes = fakePorts(launch);
    await fillSettings(fakes, TOOL, launch, settings);
    await listSheets(fakes, TOOL, ...rows);
    return { fakes, src: source(fakes, launch) };
  };

  it("is in the program, oldest year first, a finished year too, and the same list gives back the same program", async () => {
    const { fakes, src } = await listed([...TWO_YEARS, [2025, "demo-2025-copy", "01.03.2026"]]);

    const { program, problem } = await src.read({ fresh: true });

    expect(problem).toBeNull();
    expect(program.financeSheets).toEqual([
      { year: 2025, spreadsheetId: "demo-2025-copy", finishedOn: { year: 2026, month: 3, day: 1 } },
      ...ONE_YEAR,
      { year: 2027, spreadsheetId: NEXT, finishedOn: null },
    ]);
    expect((await src.read({ fresh: true })).program).toBe(program);

    await listSheets(fakes, TOOL, [2026, "demo-test-copy"]);
    const after = (await src.read({ fresh: true })).program;
    expect(after).not.toBe(program);
    expect(after.financeSheets).toEqual(ONE_YEAR);
  });

  it.each<[string, readonly ListRow[], string]>([
    [
      "with no open year",
      [[2026, "demo-test-copy", "01.03.2027"]],
      "The Finance sheets tab has no open year. Call support.",
    ],
    [
      "with an unreadable row",
      [
        [2026, "demo-test-copy"],
        ["", NEXT],
      ],
      "Finance sheets: Row 3, Year: Fill it in.",
    ],
    [
      "that names production's sheet",
      [
        [2026, "demo-test-copy"],
        [2027, "demo-finance-sheet"],
      ],
      "Finance sheets: The row for 2027 names production's finance sheet. The test copy's list must name test copies.",
    ],
  ])("%s is something to fix, and no sheet of it is in the program", async (_what, rows, sentence) => {
    const { src } = await listed(rows);

    const { program, problem, toFix } = await src.read({ fresh: true });

    expect(toFix).toEqual([sentence]);
    expect(problem).toBe(`Runs can't start until the tool spreadsheet's Settings are fixed. ${sentence}`);
    expect(program).toBe(LAUNCH);
  });

  it("that isn't there is something to fix", async () => {
    const { fakes, src } = await listed(TWO_YEARS);
    const tool = fakes.sheet(TOOL);
    tool.tabs = tool.tabs.filter((t) => t.title !== "Finance sheets");

    const { program, toFix } = await src.read({ fresh: true });

    expect(toFix).toEqual(["The tool spreadsheet has no Finance sheets tab. Ask support to run tool-setup."]);
    expect(program.financeSheets).toBeNull();
  });

  it("isn't used while Settings don't say whose it is", async () => {
    const open = async (testFolder: string, twice: boolean) => {
      const fakes = fakePorts(LAUNCH);
      await fillSettings(fakes, TOOL, LAUNCH, { "Test folder": testFolder });
      if (twice)
        fakes
          .sheet(TOOL)
          .tab("Settings")
          .grid.push([cell("Test folder"), cell("Demo test")]);
      const src = new ProgramSource({
        launch: launchFromDataFolder(null),
        production: false,
        picked: () => TOOL,
        open: async (target) => fakes.sheet(target.id),
        sharedDriveToFix: async () => null,
      });
      return (await src.read({ fresh: true })).program.financeSheets;
    };

    expect(await open("Demo test", false)).toEqual(ONE_YEAR);
    expect(await open("Demo test", true)).toBeNull();
  });

  it("stays the last one read when Google then can't give the tool spreadsheet, and not one found wrong since", async () => {
    const { fakes, src } = await listed(TWO_YEARS);
    const tool = fakes.sheet(TOOL);
    const { overview } = { overview: tool.overview.bind(tool) };
    const down = () => (tool.overview = () => Promise.reject(new Error("The service is currently unavailable.")));

    down();
    expect((await src.read({ fresh: true })).program.financeSheets).toBeNull();
    tool.overview = overview;
    const { program } = await src.read({ fresh: true });
    down();
    const without = await src.read({ fresh: true });
    expect(without.problem).toContain("Something went wrong while the app checked the tool spreadsheet.");
    expect(without.program.financeSheets).toEqual(program.financeSheets);

    tool.overview = overview;
    await listSheets(fakes, TOOL);
    await src.read({ fresh: true });
    down();
    expect((await src.read({ fresh: true })).program.financeSheets).toBeNull();
  });

  it("isn't the last one read once the tool spreadsheet has no Settings to say whose it is", async () => {
    const { fakes, src } = await listed(TWO_YEARS);
    expect((await src.read({ fresh: true })).program.financeSheets).toHaveLength(2);
    const tool = fakes.sheet(TOOL);
    tool.name = "Demo tool (test copy) – settings and state";
    tool.tabs = tool.tabs.filter((t) => t.title !== "Settings");

    const { program, problem } = await src.read({ fresh: true });

    expect(problem).toBe("The tool spreadsheet has no Settings tab. Ask support to run tool-setup.");
    expect(program.financeSheets).toBeNull();
  });
});

describe("whether the names Settings hold are known", () => {
  /** The installed app: which spreadsheet is picked can change, and Google can be away. */
  async function installed(settings: Record<string, string> = {}) {
    const fakes = fakePorts(LAUNCH);
    await fillSettings(fakes, TOOL, LAUNCH, settings);
    await fillSettings(fakes, "demo-tool-other", LAUNCH);
    const now = { picked: TOOL, down: false };
    const src = new ProgramSource({
      launch: launchFromDataFolder(null),
      production: false,
      picked: () => now.picked,
      open: async (target) => {
        if (now.down) throw new Error("The service is currently unavailable.");
        return fakes.sheet(target.id);
      },
      sharedDriveToFix: async () => null,
    });
    const known = async () => {
      await src.read({ fresh: true });
      return src.namesKnown();
    };
    return { src, now, known };
  }

  it("they are from the first read on, also while Google is away later", async () => {
    const { src, now, known } = await installed();
    expect(src.namesKnown()).toBe(false);
    now.down = true;
    expect(await known()).toBe(false);
    now.down = false;
    expect(await known()).toBe(true);
    now.down = true;
    expect(await known()).toBe(true);
  });

  it.each(["Program name", "Legal name", "Signer", "Support name"])("they aren't while %s is blank", async (name) => {
    expect(await (await installed({ [name]: "" })).known()).toBe(false);
  });

  it("they are while a setting that names nobody needs fixing", async () => {
    expect(await (await installed({ "Email label": "" })).known()).toBe(true);
  });

  it("they aren't after a change to another tool spreadsheet until its own Settings are read", async () => {
    const { src, now, known } = await installed();
    expect(await known()).toBe(true);
    now.picked = "demo-tool-other";
    expect(src.namesKnown()).toBe(false);
    now.down = true;
    expect(await known()).toBe(false);
    now.down = false;
    expect(await known()).toBe(true);
  });
});

// tests/app-shared-drive-stand-in.test.ts has the check itself, on the real wrappers.
describe("the Shared drive's check", () => {
  /** A source whose check answers `says`, and what it was asked. */
  async function checked(says: () => Promise<string | null>, settings: Record<string, string> = {}) {
    const fakes = fakePorts(LAUNCH);
    await fillSettings(fakes, TOOL, LAUNCH, { "Shared drive": "Another drive", ...settings });
    const asked: [string, string][] = [];
    const src = new ProgramSource({
      launch: LAUNCH,
      production: false,
      open: async (target) => fakes.sheet(target.id),
      sharedDriveToFix: (program, tool) => {
        asked.push([program.sharedDriveName, tool.id]);
        return says();
      },
    });
    return { src, asked };
  }

  it("is asked once each time Settings are read, of the drive they name, and not for the last good read", async () => {
    const { src, asked } = await checked(async () => null);

    await src.read({ fresh: true });
    await src.read({ fresh: false });
    expect(asked).toEqual([["Another drive", TOOL]]);

    await src.read({ fresh: true });
    expect(asked).toHaveLength(2);
  });

  it("isn't asked while another setting needs fixing", async () => {
    const { src, asked } = await checked(async () => null, { Signer: "" });
    expect((await src.read({ fresh: true })).problem).toContain("Signer");
    expect(asked).toEqual([]);
  });

  it("gives what it finds as a setting to fix, with Settings' own program, and asks again on the next read", async () => {
    const answers = ["Shared drive: Fix it.", null];
    const { src } = await checked(async () => answers.shift()!);

    const wrong = await src.read({ fresh: false });
    const fixed = await src.read({ fresh: false });

    expect(wrong).toMatchObject({
      problem: "Runs can't start until the tool spreadsheet's Settings are fixed. Shared drive: Fix it.",
      toFix: ["Shared drive: Fix it."],
      program: { sharedDriveName: "Another drive", signer: "The admin" },
    });
    expect(fixed.problem).toBeNull();
    expect(fixed.program).toBe(wrong.program);
  });

  it.each([
    [503, "The service is currently unavailable.", "The app couldn't reach Google."],
    // Google names the file it can't find by its ID, which is real data, so its own text is never the problem's.
    [404, `File not found: ${TOOL}.`, "Google says this account can't open the finance sheet or the Tool folder."],
    [undefined, `Odd: ${TOOL}.`, "Something went wrong while the app checked the tool spreadsheet."],
  ])("is a problem, but no setting to fix, when Drive answers %s: %s", async (status, error, problem) => {
    const { src } = await checked(async () => {
      throw Object.assign(new Error(error), { status });
    });

    const read = await src.read({ fresh: true });

    expect(read.problem).toBe(problem);
    expect(read.toFix).toBeUndefined();
    expect(read.program.signer).toBe("The admin");
  });
});

describe("when the app reads Settings", () => {
  /** A source whose tool spreadsheet counts its reads. */
  async function counted(): Promise<{ fakes: FakePorts; src: ProgramSource; reads: () => number }> {
    const fakes = fakePorts(LAUNCH);
    await fillSettings(fakes, TOOL, LAUNCH);
    let reads = 0;
    const src = new ProgramSource({
      launch: LAUNCH,
      production: false,
      open: async (target) => {
        const sheet = fakes.sheet(target.id);
        return {
          overview: () => sheet.overview(),
          readCells: (title, range) => {
            reads++;
            return sheet.readCells(title, range);
          },
        };
      },
      sharedDriveToFix: async () => null,
    });
    return { fakes, src, reads: () => reads };
  }

  it("gives the same program while Settings stay the same, so the app keeps its ports and Amazon session", async () => {
    const { src } = await counted();

    const first = await src.read({ fresh: true });
    const second = await src.read({ fresh: true });

    expect(second.program).toBe(first.program);
  });

  it("gives a new program once Settings change", async () => {
    const { fakes, src } = await counted();
    const first = await src.read({ fresh: true });
    const settings = (await fakes.sheet(TOOL).listTabs()).find((t) => t.title === "Settings")!;
    // Signer is row 26 on the sheet: 0-based 25, Value in column B.
    await fakes
      .sheet(TOOL)
      .writeCells(settings.sheetId, [{ row: 25, col: 1, value: { kind: "text", text: "Another signer" } }]);

    const second = await src.read({ fresh: true });

    expect(second.program).not.toBe(first.program);
    expect(second.program.signer).toBe("Another signer");
  });

  it("reads Google once, then answers from the last read until a fresh one is asked for", async () => {
    const { src, reads } = await counted();

    const first = await src.read({ fresh: false });
    const cached = await src.read({ fresh: false });
    // Settings, and the list of finance sheets.
    expect(reads()).toBe(2);
    expect(cached).toEqual(first);

    await src.read({ fresh: true });
    expect(reads()).toBe(4);
  });

  it("reads again while Settings need fixing, so a fix counts from the next request", async () => {
    const { fakes, src, reads } = await counted();
    const settings = (await fakes.sheet(TOOL).listTabs()).find((t) => t.title === "Settings")!;
    const signer = (text: string) =>
      fakes.sheet(TOOL).writeCells(settings.sheetId, [{ row: 25, col: 1, value: { kind: "text", text } }]);
    await signer("");
    expect((await src.read({ fresh: false })).problem).toContain("Signer");

    await signer("The admin");

    expect((await src.read({ fresh: false })).problem).toBeNull();
    expect(reads()).toBe(4);
  });

  it("gives the same program after a passing Google error, so the app builds no second set of ports", async () => {
    const { fakes, src } = await counted();
    const sheet = fakes.sheet(TOOL);
    const readCells = sheet.readCells.bind(sheet);
    let googleDown = false;
    sheet.readCells = async (title, range) => {
      if (googleDown) throw new Error("The service is currently unavailable.");
      return readCells(title, range);
    };

    const before = await src.read({ fresh: true });
    googleDown = true;
    expect((await src.read({ fresh: true })).problem).not.toBeNull();
    googleDown = false;
    const after = await src.read({ fresh: true });

    expect(after.problem).toBeNull();
    expect(after.program).toBe(before.program);
  });
});

describe("the tool spreadsheet as a Settings read found it", () => {
  const read = async (arrange: (fakes: FakePorts) => Promise<unknown>, launch = LAUNCH) => {
    const fakes = fakePorts(launch);
    await arrange(fakes);
    return (await source(fakes, launch).read({ fresh: true })).tool;
  };

  it("has its tabs and the item labels, and keeps them for the requests that don't read again", async () => {
    const fakes = fakePorts(LAUNCH);
    await fillSettings(fakes, TOOL, LAUNCH, { "Item labels": "Ask Someone" });
    await fakes.sheet(TOOL).addTab("Needs attention");
    const src = source(fakes);

    const first = (await src.read({ fresh: true })).tool;

    expect(first).toEqual({
      state: "seen",
      tabs: ["Settings", "Finance sheets", "Needs attention"],
      itemLabels: ["Ask Someone"],
    });
    expect((await src.read({ fresh: false })).tool).toBe(first);
  });

  it("is seen while a setting needs fixing, and with no Settings tab", async () => {
    expect(await read((fakes) => fillSettings(fakes, TOOL, LAUNCH, { Signer: "" }))).toMatchObject({ state: "seen" });
    const noSettings = await read(async (fakes) => {
      fakes.sheet(TOOL).name = "Demo tool (test copy) – settings and state";
      await fakes.sheet(TOOL).addTab("Needs attention");
    });
    expect(noSettings).toEqual({ state: "seen", tabs: ["Needs attention"], itemLabels: [] });
  });

  it("is unusable when it's the wrong one or Google can't read it, and none when nothing names one", async () => {
    const wrong = async (fakes: FakePorts) => {
      await fillSettings({ sheet: (id) => fakes.sheet(id) }, TOOL, LAUNCH, { "Test folder": "" });
      fakes.sheet(TOOL).name = "Demo tool – settings and state";
    };
    const down = async (fakes: FakePorts) => {
      fakes.sheet(TOOL).overview = async () => {
        throw new Error("The service is currently unavailable.");
      };
    };
    expect([await read(wrong), await read(down)]).toEqual([{ state: "unusable" }, { state: "unusable" }]);
    expect(await read(async () => {}, { ...LAUNCH, testToolSpreadsheetId: null })).toEqual({ state: "none" });
  });
});
