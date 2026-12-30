// A year's log whose making stopped part-way: the next run finishes it, and never a file that holds anything else. The
// run is stopped at each call to Google while the log is made, before Google did it and after with the answer lost.
// On the fakes; synthetic data.

import { describe, expect, it } from "vitest";
import { type FakePorts, fakePorts } from "../src/sandbox/fakes/ports";
import { cell, type FakeSheets, headerRow } from "../src/sandbox/fakes/sheets";
import type { SpreadsheetTarget } from "../src/shared/config";
import { buildLogRow, LOG_COLUMNS, LOG_TAB, type LogEntry } from "../src/shared/log/format";
import { LogStore } from "../src/shared/log/store";
import type { Ports } from "../src/shared/ports";
import type { CliRun } from "../src/shared/run-lock/cli";
import { withCliRunLock } from "../src/shared/run-lock/cli";
import { RUN_LOCK_HEADERS, RUN_LOCK_TAB } from "../src/shared/run-lock/record";
import type { CellInfo } from "../src/shared/sheet-cells";
import { logRun, logsMade, runLogged } from "../src/shared/write-path/cli";
import { withLog } from "../src/shared/write-path/run";
import { DEMO_PERSON, DEMO_PROGRAM, demoContext, logRows, toolSpreadsheetIn } from "./helpers/log-rows";

const FINANCE: SpreadsheetTarget = { id: "demo-test-copy", isProduction: false, label: "the test copy" };
const OCTOBER = "(10) October 2026";
const HEADER = [...LOG_COLUMNS];

const locked = (runId: string): CliRun => ({
  lockLine: `taken (run ${runId})`,
  shouldStop: () => false,
  runId,
  person: DEMO_PERSON,
});
const FIRST = locked("20261114-152005-aaaaaa");
const NEXT = locked("20261114-153005-bbbbbb");

async function setUp() {
  const fakes = fakePorts(DEMO_PROGRAM, { now: new Date("2026-11-14T14:20:05.000Z"), person: DEMO_PERSON });
  const { toolFolder, tool } = await toolSpreadsheetIn(fakes);
  await fakes
    .sheet(FINANCE.id)
    .addMonth(OCTOBER, [[cell("01.10.2026"), cell("Demo Bank"), cell("€4.40"), cell(""), cell(""), cell("")]]);
  return { fakes, toolFolder, tool };
}
type World = Awaited<ReturnType<typeof setUp>>;

/** A run that marks the one bank line, through the write path as every writing tool goes. */
function run(w: World, as: CliRun, ports: Ports = w.fakes) {
  const logging = logRun(ports, as, {
    via: "CLI receipts-inbox mark-no-receipt",
    why: "Mark rows that need no receipt",
    dryRun: false,
    toolSpreadsheet: w.tool,
    version: "0.1.0",
    offsetMinutes: () => 60,
  });
  return runLogged(
    logging,
    async (p) => {
      const sheet = await p.openSheets(FINANCE);
      const tab = (await sheet.listTabs()).find((t) => t.title === OCTOBER)!;
      await sheet.writeCells(tab.sheetId, [{ row: 1, col: 5, value: { kind: "text", text: "N/A" } }]);
    },
    () => "Marked 1 row",
  ).then(({ log }) => ({ log, made: logging.logged!.logsMade() }));
}

/**
 * The ports of a run that stops at its nth call to Google: before Google did it, or after with the answer lost. Nothing
 * after it reaches Google either. `calls` names each call made.
 */
function stopping(fakes: FakePorts, at: number, when: "before" | "after"): { ports: Ports; calls: string[] } {
  const calls: string[] = [];
  const watched = <T extends object>(port: T, name: string): T =>
    new Proxy(port, {
      get(target, key) {
        const value = Reflect.get(target, key) as unknown;
        if (typeof value !== "function") return value;
        return async (...args: unknown[]) => {
          calls.push(`${name}.${String(key)}`);
          if (calls.length > at || (calls.length === at && when === "before")) throw new Error("socket hang up");
          const answer: unknown = await (value as (...a: unknown[]) => unknown).apply(target, args);
          if (calls.length === at) throw new Error("socket hang up");
          return answer;
        };
      },
    });
  const ports: Ports = {
    ...fakes,
    openDrive: async () => watched(fakes.drive, "drive"),
    openSheets: async (target) => watched(fakes.sheet(target.id), target.id === FINANCE.id ? "finance" : "log"),
  };
  return { ports, calls };
}

const logFiles = (w: World, year = 2026) =>
  w.fakes.drive.files.filter((f) => f.folderId === w.toolFolder && f.name === `Log ${year}`);

const texts = (sheet: FakeSheets, tab = LOG_TAB) => sheet.tab(tab).grid.map((r) => r.map((c) => c.text));

/** The log is whole: one file, its one tab, the header and one `log made` row under it. */
function expectWhole(w: World): void {
  const files = logFiles(w);
  expect(files).toHaveLength(1);
  const sheet = w.fakes.sheet(files[0]!.id);
  expect(sheet.titles()).toEqual([LOG_TAB]);
  const [header, first, ...rest] = texts(sheet);
  expect(header).toEqual(HEADER);
  const kind = LOG_COLUMNS.indexOf("Kind");
  expect(first![kind]).toBe("log made");
  expect(first![LOG_COLUMNS.indexOf("What")]).toBe(`Log 2026 (${files[0]!.id})`);
  expect(rest.filter((r) => r[kind] === "log made" || r[0] === "Time")).toEqual([]);
}

/** Each call of a run that makes the year's log, up to the one that adds its `run started` row. */
const MAKING = [
  "drive.parentOf",
  "drive.findSpreadsheet",
  "drive.createSpreadsheet",
  "log.listTabs",
  "log.batchUpdate",
  "log.batchUpdate",
];

describe("a run stopped while it makes the year's log", () => {
  it("makes these calls to Google, in this order", async () => {
    const w = await setUp();
    const { ports, calls } = stopping(w.fakes, Infinity, "before");
    await run(w, FIRST, ports);
    expect(calls.slice(0, calls.indexOf("finance.listTabs"))).toEqual(MAKING);
  });

  describe.each(MAKING.map((call, i) => [i + 1, call] as const))("at call %i, %s", (at) => {
    it.each(["before", "after"] as const)("%s Google did it: the next run makes its changes", async (when) => {
      const w = await setUp();
      const { ports, calls } = stopping(w.fakes, at, when);
      await expect(run(w, FIRST, ports)).rejects.toThrow("socket hang up");
      expect(calls).toHaveLength(at);
      expect(w.fakes.sheet(FINANCE.id).writes).toEqual([]);

      await run(w, NEXT);

      expectWhole(w);
      expect(w.fakes.sheet(FINANCE.id).cellAt(OCTOBER, 1, 5).text).toBe("N/A");
      const rows = await logRows(w.fakes, w.toolFolder);
      expect(rows.filter((r) => r.Run === NEXT.runId && r.Kind !== "log made").map((r) => r.Kind)).toEqual([
        "run started",
        "cell",
        "run finished",
      ]);
    });
  });

  it("is finished also when the finishing is stopped, at each of its calls", async () => {
    for (const when of ["before", "after"] as const) {
      for (let at = 1; at <= 6; at++) {
        const w = await setUp();
        await expect(run(w, FIRST, stopping(w.fakes, 3, "after").ports)).rejects.toThrow();
        await expect(run(w, NEXT, stopping(w.fakes, at, when).ports)).rejects.toThrow("socket hang up");
        await run(w, locked("20261114-154005-cccccc"));
        expectWhole(w);
      }
    }
  });
});

const row = (over: Partial<LogEntry> = {}): string[] =>
  buildLogRow({
    time: new Date("2026-11-13T09:00:00.000Z"),
    offsetMinutes: 60,
    run: "20261113-100000-dddddd",
    person: DEMO_PERSON,
    why: "Fill categories",
    change: "",
    kind: "run started",
    where: "Tool spreadsheet",
    via: "CLI fill-categories",
    version: "0.1.0",
    ...over,
  });
const cells = (rows: readonly (readonly string[])[]): CellInfo[][] => rows.map((r) => r.map((t) => cell(t)));

type Tabs = Record<string, readonly (readonly string[])[]>;

/** The year's log file as somebody left it: these tabs, in this order. */
async function plant(w: World, tabs: Tabs, year = 2026): Promise<FakeSheets> {
  const id = await w.fakes.drive.createSpreadsheet(w.toolFolder, `Log ${year}`);
  const sheet = w.fakes.sheet(id);
  sheet.tabs = [];
  for (const [title, rows] of Object.entries(tabs)) await sheet.addTab(title, cells(rows));
  return sheet;
}

const everything = (sheet: FakeSheets) => structuredClone(sheet.tabs);

describe("the year's log file, by what is in it", () => {
  it.each<[string, Tabs]>([
    ["Google's one empty tab", { Sheet1: [] }],
    ["Google's empty tab in another language", { Tabellenblatt1: [] }],
    ["a tab whose cells are all empty", { Sheet1: [["", ""], [""]] }],
    ["an empty Log tab", { [LOG_TAB]: [] }],
    ["a Log tab with only the header", { [LOG_TAB]: [HEADER] }],
    ["the header, and blank rows under it", { [LOG_TAB]: [HEADER, ["", ""], []] }],
  ])("is finished with %s", async (_what, tabs) => {
    const w = await setUp();
    await plant(w, tabs);

    const { made } = await run(w, NEXT);

    expectWhole(w);
    expect(made).toBe(1);
    expect((await logRows(w.fakes, w.toolFolder)).map((r) => r.Kind)).toEqual([
      "log made",
      "run started",
      "cell",
      "run finished",
    ]);
  });

  it.each<[string, Tabs, string[]]>([
    ["several empty tabs: the first becomes the log", { Sheet1: [], Sheet2: [] }, [LOG_TAB, "Sheet2"]],
    ["an empty Log tab after an empty tab", { Sheet1: [], [LOG_TAB]: [] }, ["Sheet1", LOG_TAB]],
    ["an empty Log tab beside a tab of notes", { [LOG_TAB]: [], Notes: [["Call support"]] }, [LOG_TAB, "Notes"]],
    ["only the header beside a tab of notes", { [LOG_TAB]: [HEADER], Notes: [["x"]] }, [LOG_TAB, "Notes"]],
    ["only spaces under the header", { [LOG_TAB]: [HEADER, [" "]] }, [LOG_TAB]],
  ])("is finished with %s, and no tab is removed", async (_what, tabs, titles) => {
    const w = await setUp();
    const sheet = await plant(w, tabs);

    await run(w, NEXT);

    expect(sheet.titles()).toEqual(titles);
    expect(texts(sheet).slice(0, 1)).toEqual([HEADER]);
    expect((await logRows(w.fakes, w.toolFolder)).find((r) => r.Kind !== "")!.Kind).toBe("log made");
  });

  it("is finished in the first tab a person can see", async () => {
    const w = await setUp();
    const sheet = await plant(w, { Hidden: [], Sheet2: [] });
    sheet.tab("Hidden").hidden = true;

    await run(w, NEXT);

    expect(sheet.titles()).toEqual(["Hidden", LOG_TAB]);
  });

  it.each<[string, Tabs]>([
    ["no Log tab, and something in the one tab", { Sheet1: [["Shopping list"]] }],
    ["no Log tab, and something in the last tab", { Sheet1: [], Sheet2: [[], [], ["", "", "x"]] }],
    ["the log's rows under another tab name", { "Log old": [HEADER, row({ kind: "log made" }), row()] }],
    ["no Log tab, and only a space, under which Google would put the header", { Sheet1: [[" "]] }],
    ["no Log tab, and only a space in the last tab", { Sheet1: [], Sheet2: [[], ["", " "]] }],
  ])("is refused with %s, and nothing in it is changed", async (_what, tabs) => {
    const w = await setUp();
    const sheet = await plant(w, tabs);
    const before = everything(sheet);

    await expect(run(w, NEXT)).rejects.toThrow(/^The log \S+ has /);

    expect(everything(sheet)).toEqual(before);
    expect(sheet.batches).toEqual([]);
    expect(w.fakes.sheet(FINANCE.id).writes).toEqual([]);
    expect(logFiles(w)).toHaveLength(1);
  });

  it("is refused, in today's words first, when it has no Log tab and holds something", async () => {
    const w = await setUp();
    await plant(w, { Sheet1: [["Shopping list"]] });
    await expect(run(w, NEXT)).rejects.toThrow(`The log ${logFiles(w)[0]!.id} has no Log tab`);
  });

  it.each([{ Sheet1: [] }, { Sheet1: [], Sheet2: [] }] as Tabs[])(
    "is refused with no Log tab when a tab holds something that shows no text, such as a note or a chart: %j",
    async (tabs) => {
      const w = await setUp();
      const sheet = await plant(w, tabs);
      sheet.tabs.at(-1)!.unseen = true;

      await expect(run(w, NEXT)).rejects.toThrow(/^The log \S+ has /);
      expect(sheet.batches).toEqual([]);
    },
  );

  it.each<[string, Tabs]>([
    ["a whole log", { [LOG_TAB]: [HEADER, row({ kind: "log made" }), row()] }],
    ["a log with notes in a tab of their own", { [LOG_TAB]: [HEADER, row({ kind: "log made" })], Notes: [["x"]] }],
    ["a log whose header somebody changed", { [LOG_TAB]: [["When", ...HEADER.slice(1)], row({ kind: "log made" })] }],
    ["a log whose header somebody took out", { [LOG_TAB]: [row({ kind: "log made" }), row()] }],
    ["a log whose made row somebody cleared", { [LOG_TAB]: [HEADER, [], row()] }],
    ["a log with rows of a later version's kind", { [LOG_TAB]: [[...HEADER, "Later"], row().map((c) => c), []] }],
    ["the log's header with something else under it", { [LOG_TAB]: [HEADER, [], ["Milk"]] }],
    ["a header somebody changed, and nothing under it", { [LOG_TAB]: [["When", ...HEADER.slice(1)]] }],
    ["a header with a column more, and nothing under it", { [LOG_TAB]: [[...HEADER, "Later"]] }],
    ["a header further down, and nothing under it", { [LOG_TAB]: [[], HEADER] }],
    ["a Log tab with only a space: no header goes under it", { [LOG_TAB]: [[" "]] }],
    // Nothing of the log is left to see, so these can't be told from somebody's own text.
    ["a log whose rows somebody cut, with a title typed there", { [LOG_TAB]: [["Old rows are in Archive"]] }],
    [
      "a log with a space put after every text",
      { [LOG_TAB]: [HEADER, row({ kind: "log made" }), row()].map((r) => r.map((t) => `${t} `)) },
    ],
    [
      "a log without its first two columns and its header",
      { [LOG_TAB]: [row({ kind: "log made" }), row()].map((r) => r.slice(2)) },
    ],
    ["something far down in the Log tab", { [LOG_TAB]: [[], [], [], ["Milk"]] }],
  ])("is gone on with, as today, when it is %s", async (_what, tabs) => {
    const w = await setUp();
    const sheet = await plant(w, tabs);
    const before = texts(sheet);

    const { made } = await run(w, NEXT);

    expect(made).toBe(0);
    const after = texts(sheet);
    const filled = (rows: string[][]) => rows.filter((r) => r.some((t) => t !== ""));
    expect(filled(after).slice(0, filled(before).length)).toEqual(filled(before));
    const kind = LOG_COLUMNS.indexOf("Kind");
    expect(
      filled(after)
        .slice(-3)
        .map((r) => r[kind]),
    ).toEqual(["run started", "cell", "run finished"]);
  });

  it.each([{ [LOG_TAB]: [] }, { [LOG_TAB]: [HEADER] }] as Tabs[])(
    "is gone on with, as today, when its Log tab holds only what shows no text, a header apart: %j",
    async (tabs) => {
      const w = await setUp();
      const sheet = await plant(w, tabs);
      sheet.tab(LOG_TAB).unseen = true;

      expect((await run(w, NEXT)).made).toBe(0);

      const kinds = texts(sheet).map((r) => r[LOG_COLUMNS.indexOf("Kind")]);
      expect(kinds.slice(tabs[LOG_TAB]!.length)).toEqual(["run started", "cell", "run finished"]);
    },
  );

  it("is refused when there are two of the name, one of them half made", async () => {
    const w = await setUp();
    const half = await plant(w, { Sheet1: [] });
    const whole = await plant(w, { [LOG_TAB]: [HEADER, row({ kind: "log made" })] });

    await expect(run(w, NEXT)).rejects.toThrow('More than one spreadsheet named "Log 2026"');

    expect([half.batches, whole.batches]).toEqual([[], []]);
  });
});

describe("a whole log", () => {
  it("is opened with as many calls as before, one read of the spreadsheet and one write", async () => {
    const w = await setUp();
    await run(w, FIRST);
    const { ports, calls } = stopping(w.fakes, Infinity, "before");

    await run(w, NEXT, ports);

    expect(calls.slice(0, calls.indexOf("finance.listTabs"))).toEqual([
      "drive.parentOf",
      "drive.findSpreadsheet",
      "log.contents",
      "log.batchUpdate",
    ]);
  });
});

describe("Drive's search doesn't show the file just made", () => {
  /** The run's ports: the create's answer is lost, and the search never shows a log. */
  function lost(w: World, createdFirst: boolean) {
    let creates = 0;
    const drive = new Proxy(w.fakes.drive, {
      get(target, key) {
        if (key === "findSpreadsheet") return async () => null;
        if (key === "createSpreadsheet") {
          return async (folder: string, name: string) => {
            creates++;
            if (createdFirst) await target.createSpreadsheet(folder, name);
            throw new Error("socket hang up");
          };
        }
        const value = Reflect.get(target, key) as unknown;
        return typeof value === "function" ? (value.bind(target) as unknown) : value;
      },
    });
    return { ports: { ...w.fakes, openDrive: async () => drive } as Ports, creates: () => creates };
  }

  it("the same run never makes a second one: it says that Google didn't answer", async () => {
    const w = await setUp();
    const { ports, creates } = lost(w, true);
    const logged = withLog(ports, demoContext(w.tool));

    await expect(logged.start()).rejects.toThrow("socket hang up");
    await expect(logged.start()).rejects.toThrow("Google didn't say whether it made Log 2026");

    expect(creates()).toBe(1);
    expect(logFiles(w)).toHaveLength(1);
  });

  it("the same run tries again after a refusal, since nothing was made", async () => {
    const w = await setUp();
    const create = w.fakes.drive.createSpreadsheet.bind(w.fakes.drive);
    w.fakes.drive.createSpreadsheet = async () => {
      w.fakes.drive.createSpreadsheet = create;
      throw Object.assign(new Error("Rate limit"), { status: 403 });
    };
    const logged = withLog(w.fakes, demoContext(w.tool));

    await expect(logged.start()).rejects.toThrow("Rate limit");
    await logged.start();

    expectWhole(w);
  });

  it("the same run finishes the file whose ID it was given, without the search", async () => {
    const w = await setUp();
    w.fakes.drive.findSpreadsheet = async () => null;
    const open = w.fakes.openSheets;
    let fail = true;
    const ports: Ports = {
      ...w.fakes,
      openSheets: async (target) => {
        if (fail && target.id === logFiles(w)[0]?.id) throw new Error("socket hang up");
        return open(target);
      },
    };
    const logged = withLog(ports, demoContext(w.tool));
    await expect(logged.start()).rejects.toThrow("socket hang up");
    fail = false;

    await logged.start();

    expectWhole(w);
    expect(logged.logsMade()).toBe(1);
  });
});

describe("two writes of one run at once", () => {
  it.each([
    ["with no log yet", null],
    ["with a half-made log", { Sheet1: [] } as Tabs],
  ])("make or finish the year's log once (%s)", async (_what, tabs) => {
    const w = await setUp();
    if (tabs !== null) await plant(w, tabs);
    const logged = withLog(w.fakes, demoContext(w.tool));
    const drive = await logged.openDrive();

    await Promise.all(["October", "November"].map((name) => drive.createFolder(w.toolFolder, name)));

    expectWhole(w);
    expect(logged.logsMade()).toBe(1);
    expect((await logRows(w.fakes, w.toolFolder)).map((r) => r.Kind)).toEqual([
      "log made",
      "folder made",
      "folder made",
    ]);
  });
});

describe("what only reads", () => {
  const storeOf = (w: World) =>
    new LogStore({ drive: w.fakes.drive, openSpreadsheet: async (id) => w.fakes.sheet(id) }, w.tool.id);

  it.each<[string, Tabs]>([
    ["no Log tab yet", { Sheet1: [] }],
    ["an empty Log tab", { [LOG_TAB]: [] }],
    ["only the header", { [LOG_TAB]: [HEADER] }],
  ])("finds no rows in a half-made log with %s, and leaves it as it is", async (_what, tabs) => {
    const w = await setUp();
    const sheet = await plant(w, tabs);
    const before = everything(sheet);

    expect(await (await storeOf(w).find(2026))!.read()).toEqual([]);

    expect(everything(sheet)).toEqual(before);
  });

  it("still fails on a file that holds something else and has no Log tab", async () => {
    const w = await setUp();
    await plant(w, { Sheet1: [["Shopping list"]] });
    await expect(
      storeOf(w)
        .find(2026)
        .then((log) => log!.read()),
    ).rejects.toThrow("No tab Log");
  });

  it("still fails when a whole log can't be read, and never takes it for an empty one", async () => {
    const w = await setUp();
    const sheet = await plant(w, { [LOG_TAB]: [HEADER, row({ kind: "log made" })] });
    sheet.readCells = async () => {
      throw new Error("Sheets is down");
    };
    await expect(
      storeOf(w)
        .find(2026)
        .then((log) => log!.read()),
    ).rejects.toThrow("Sheets is down");
  });

  it.each<[string, Tabs | null, number]>([
    ["no log", null, 1],
    ["a half-made log", { Sheet1: [] }, 1],
    ["a whole log", { [LOG_TAB]: [HEADER, row({ kind: "log made" })] }, 0],
    ["a file a run refuses", { Sheet1: [["Shopping list"]] }, 0],
  ])("a dry run says how many logs a run would make (%s), and writes nothing", async (_what, tabs, count) => {
    const w = await setUp();
    if (tabs !== null) await plant(w, tabs);
    const files = structuredClone(w.fakes.drive.files);
    const written = w.fakes.spreadsheets.journal.length;
    const dry = { ...NEXT, runId: null, person: null };
    const logging = logRun(w.fakes, dry, {
      via: "CLI tool-setup",
      why: "Set up the tool spreadsheet",
      dryRun: true,
      toolSpreadsheet: w.tool,
      version: "0.1.0",
    });

    expect(await logsMade(logging, { dryRun: true, toolSpreadsheet: w.tool, year: 2026 })).toBe(count);

    expect(w.fakes.drive.files).toEqual(files);
    expect(w.fakes.spreadsheets.journal).toHaveLength(written);
  });
});

describe("two runs", () => {
  it("can't both finish it: the one without the run lock is refused before it looks for the log", async () => {
    const w = await setUp();
    const half = await plant(w, { Sheet1: [] });
    const toolSheet = w.fakes.sheet(w.tool.id);
    await toolSheet.addTab(RUN_LOCK_TAB, [headerRow([...RUN_LOCK_HEADERS])]);
    /** A command-line run from this Mac, which only sees its own process. */
    const from = (host: string, body: (as: CliRun) => Promise<unknown>) =>
      withCliRunLock(
        { via: "CLI fill-categories", what: "Fill categories", readOnly: false, dateFormat: "DD.MM.YYYY" },
        {
          toolSheet: async () => toolSheet,
          whose: "test copy",
          whoAmI: async () => DEMO_PERSON,
          clock: w.fakes.clock,
          thisMac: { host, pid: 101, processAlive: () => true },
          log: () => {},
          warn: () => {},
          onInterrupt: () => () => {},
          fail: () => {},
          exit: () => {},
        },
        body,
      );
    const other = stopping(w.fakes, Infinity, "before");

    await from("Admin-Mac", async (as) => {
      await expect(from("Support-Mac", (second) => run(w, second, other.ports))).rejects.toThrow("A run is going");
      expect(half.batches).toEqual([]);
      await run(w, as);
    });

    expect(other.calls).toEqual([]);
    expectWhole(w);
  });
});
