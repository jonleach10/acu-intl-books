// The wall between a test copy and production's finance sheets, through the app's HTTP API on the fakes: on a test copy the
// app opens a listed sheet only when Drive says it is in the test folder. Every way into a finance sheet meets it, and
// the ways come from the app's own route table, so a new one fails here until it is placed. Made-up data only.

import { describe, expect, it } from "vitest";
import type { MonthsView } from "../src/app/api";
import { RUN_KINDS } from "../src/app/server/runs";
import { googleDown } from "../src/sandbox/fakes/google-down";
import { cell } from "../src/sandbox/fakes/sheets";
import { checkTestCopy, notChecked, notInTestFolder } from "../src/shared/finance-sheets/test-copy";
import { SETTINGS_TAB } from "../src/shared/settings";
import { demoFakes, FINANCE, get, lockRecord, post, PROGRAM, readLog, TOOL } from "./helpers/app-context";
import {
  json,
  launch,
  type Launched,
  type On,
  OPENS_FINISHED,
  OPENS_NONE,
  PICK,
  WAYS,
  worked,
  worldOf,
} from "./helpers/finance-sheet-ways";
import { bank } from "./helpers/line-app";
import { countRequests } from "./helpers/requests";
import { fillSettings, listSheets, placeTestCopies } from "./helpers/settings";

const YEAR_FOLDER = "2026 Demo Finances";
const NEXT = "demo-2027";
const NAME = "The finance sheet for 2026";

/** Moves a sheet's Drive file to a folder, by the folder names from the drive's root. */
function move({ fakes: { drive } }: On, id: string, path: readonly string[]): void {
  const folderId = drive.addPath(path);
  Object.assign(
    drive.files.find((f) => f.id === id)!,
    { folderId, parents: [folderId] },
  );
}

describe("every way into a finance sheet", () => {
  it("is one of these: each route of the app opens one, or opens none", async () => {
    const routes = new Set(
      launch(demoFakes())
        .app.routes.filter((r) => r.method !== "ALL")
        .map((r) => `${r.method} ${r.path}`),
    );
    const placed = [
      ...new Set([...Object.keys(WAYS).map((way) => way.split(",")[0]!), PICK, ...OPENS_FINISHED, ...OPENS_NONE]),
    ];
    expect([...routes].sort()).toEqual(placed.sort());
    // Each kind of run opens the sheets the same way (AppRuns.start). These five are started above.
    expect(Object.keys(RUN_KINDS).sort()).toEqual([
      "bring-in-receipts",
      "finish-last-import",
      "import-bank-file",
      "mark-no-receipt",
      "undo-last-run",
    ]);
  });

  it.each(Object.keys(WAYS))("opens it in the test folder, and nothing outside it: %s", async (way) => {
    const good = await worldOf(way);
    const send = await WAYS[way]!(good);
    const inPlace = launch(good);
    await send(inPlace.app);
    expect(inPlace.opened).toContain(FINANCE);

    const bad = await worldOf(way);
    const again = await WAYS[way]!(bad);
    move(bad, FINANCE, [YEAR_FOLDER]);
    const sheet = bad.fakes.sheet(FINANCE);
    sheet.reads.clear();
    const before = structuredClone([sheet.tabs.map((t) => [t.title, t.grid]), sheet.writes, sheet.batches]);
    const logged = (await readLog(bad.fakes, bad.toolFolder)).rows.length;
    const outside = launch(bad);
    const res = await again(outside.app);

    expect(outside.opened).not.toContain(FINANCE);
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect([sheet.tabs.map((t) => [t.title, t.grid]), sheet.writes, sheet.batches]).toEqual(before);
    expect(sheet.reads.size).toBe(0);
    expect((await readLog(bad.fakes, bad.toolFolder)).rows).toHaveLength(logged);
    expect(lockRecord(bad.fakes).run).toBe("");
  });

  it("also when a tool spreadsheet is picked: the pick goes on, and the months say what is wrong with the sheet", async () => {
    const built = await worked();
    const pick = (to: Launched) => post(to.app, "/api/setup/tool-spreadsheet", { id: TOOL });
    const inPlace = launch(built);
    expect((await pick(inPlace)).status).toBe(200);
    expect(inPlace.opened).toContain(FINANCE);

    move(built, FINANCE, [YEAR_FOLDER]);
    const outside = launch(built);
    expect((await pick(outside)).status).toBe(200);
    expect((await get(outside.app, "/api/months")).status).toBe(502);
    expect(outside.opened).not.toContain(FINANCE);
  });

  it("isn't any other route", async () => {
    const built = await worked();
    const { app, opened } = launch(built);
    for (const route of OPENS_NONE) {
      const [method, path] = route.split(" ") as [string, string];
      const to = path.replace(":id", "demo").replace("*", "demo");
      await (method === "GET" ? get(app, to) : post(app, to));
    }
    expect(opened).not.toContain(FINANCE);
    expect(opened).toContain(TOOL);
  });

  it("also with the ports a route, a run or a click is given, for one sheet by itself", async () => {
    const built = await worked();
    move(built, FINANCE, [YEAR_FOLDER]);
    const { ctx, opened } = launch(built);
    const { program } = await ctx.settings.read({ fresh: true });
    const deps = ctx.runDeps(program);
    const logged = deps.logged({ runId: "20261102-090000-abcdef", person: "Demo", why: "Demo", holdsLock: false });
    for (const ports of [ctx.portsFor(program), deps.unlogged, logged])
      for (const target of [deps.finance, ...deps.targets().financeSheets.map((s) => s.target)])
        await expect(ports.openSheets(target)).rejects.toThrow(notInTestFolder(NAME));
    expect(opened).not.toContain(FINANCE);
  });
});

/** Two years listed. 2026's is always a test copy, so what stops the app is 2027's alone. */
async function twoYears(): Promise<On> {
  const on = demoFakes();
  await on.fakes.sheet(FINANCE).addMonth("(12) December 2026", [bank("30.12.2026", "Demo Bank", "€9.90")]);
  await on.fakes.sheet(NEXT).addMonth("(1) January 2027", [bank("04.01.2027", "Demo Bank", "€9.90")]);
  placeTestCopies(on.fakes.drive, PROGRAM, NEXT);
  await listSheets(on.fakes, TOOL, [2026, FINANCE], [2027, NEXT]);
  return on;
}

describe.each(["a checkout", "the installed app"] as const)("the test copy of %s", (how) => {
  const NAME_2027 = "The finance sheet for 2027";
  it.each<[string, (on: On) => void, string]>([
    [
      "is production's, beside its receipts' folders",
      (on) => move(on, NEXT, [YEAR_FOLDER]),
      notInTestFolder(NAME_2027),
    ],
    [
      "is in another folder of the year folder's",
      (on) => move(on, NEXT, [YEAR_FOLDER, "Archive"]),
      notInTestFolder(NAME_2027),
    ],
    [
      "is in a folder of the test folder's name elsewhere",
      (on) => move(on, NEXT, ["Demo test"]),
      notInTestFolder(NAME_2027),
    ],
    [
      "is on another drive",
      ({ fakes: { drive } }) =>
        Object.assign(
          drive.files.find((f) => f.id === NEXT)!,
          { parents: [] },
        ),
      notInTestFolder(NAME_2027),
    ],
    [
      "is one Drive can't say anything of",
      ({ fakes: { drive } }) => {
        const { getFile } = drive;
        drive.getFile = async (id) => {
          if (id === NEXT) throw googleDown(id);
          return getFile.call(drive, id);
        };
      },
      notChecked(NAME_2027),
    ],
  ])("opens and writes nothing, and says so, while a listed sheet %s", async (_where, put, says) => {
    const on = await twoYears();
    put(on);
    const { app, opened, served } = launch(on, how);

    const months = await get(app, "/api/months");
    expect([months.status, await months.json()]).toEqual([
      502,
      { error: says, problemId: expect.any(String) as string },
    ]);
    for (const body of [{}, { preview: true }]) {
      const start = await post(app, "/api/runs", { kind: "mark-no-receipt", ...body });
      expect([start.status, ((await start.json()) as { error: string }).error]).toEqual([502, says]);
    }

    expect(says).toMatch(/call support/i);
    expect(opened.filter((id) => id !== TOOL)).toEqual([]);
    for (const id of [FINANCE, NEXT]) {
      const { writes, batches, reads } = on.fakes.sheet(id);
      expect([writes, batches, reads.size]).toEqual([[], [], 0]);
    }
    expect(await on.fakes.drive.findSpreadsheet(on.toolFolder, "Log 2026")).toBeNull();
    expect(lockRecord(on.fakes).run).toBe("");
    expect(served.join("\n")).not.toContain(NEXT);
  });

  it("opens both once they are in a year's test folder, whichever year's", async () => {
    const on = await twoYears();
    move(on, NEXT, [YEAR_FOLDER]);
    const { app } = launch(on, how);
    expect((await get(app, "/api/months")).status).toBe(502);
    move(on, NEXT, ["2027 Demo Finances", "Demo test"]);
    expect((await json<MonthsView>(get(app, "/api/months"))).months).toHaveLength(2);
  });

  it("still shows its months while another setting needs fixing", async () => {
    const on = await twoYears();
    const signer = on.fakes
      .sheet(TOOL)
      .tab(SETTINGS_TAB)
      .grid.find((r) => r[0]?.text === "Signer")!;
    signer[1] = cell("");
    expect((await json<MonthsView>(get(launch(on, how).app, "/api/months"))).months).toHaveLength(2);
  });

  it("asks Drive of each sheet once a launch", async () => {
    const on = await twoYears();
    const { app } = launch(on, how);
    await get(app, "/api/lock");
    const asked: string[] = [];
    const { getFile } = on.fakes.drive;
    on.fakes.drive.getFile = (id) => {
      asked.push(id);
      return getFile.call(on.fakes.drive, id);
    };
    const read = async () => {
      asked.length = 0;
      await json(get(app, "/api/months"));
      return asked.filter((id) => id !== TOOL);
    };
    // The sheet, the test folder and the year's folder, for each of the two.
    expect(await read()).toHaveLength(6);
    expect(await read()).toEqual([]);
  });
});

describe("production", () => {
  it("is asked nothing more: no finance sheet of its is looked for in Drive", async () => {
    const { fakes, toolFolder } = demoFakes();
    const tool = fakes.sheet(TOOL);
    tool.tabs = tool.tabs.filter((t) => t.title !== SETTINGS_TAB);
    await fillSettings(fakes, TOOL, PROGRAM, { "Test folder": "" });
    move({ fakes, toolFolder }, FINANCE, [YEAR_FOLDER]);
    await fakes.sheet(FINANCE).addMonth("(10) October 2026", [bank("03.10.2026", "Demo Bank", "€9.90")]);
    const { names } = countRequests(fakes, { [TOOL]: "tool", [FINANCE]: "finance" });

    expect((await json<MonthsView>(get(launch({ fakes, toolFolder }).app, "/api/months"))).months).toHaveLength(1);

    expect(names).toEqual([
      "tool overview",
      "tool readCells Settings",
      "tool readCells Finance sheets",
      "drive open",
      `drive driveOf ${TOOL}`,
      // It also says that the sheet has no import record of its own, since the tool spreadsheet has none.
      "finance listTabs",
      "finance readTabs",
    ]);
  });
});

describe("the demo's own folder in My Drive", () => {
  const places = { myDriveFolderName: "Demo", testDriveFolder: null, yearFolderTemplate: "" };
  const parents: Record<string, string[]> = {
    sheet: ["root"],
    deep: ["folder"],
    folder: ["root"],
    production: ["drive"],
  };
  const drive = async () => ({
    driveId: "root",
    getFile: async (id: string) => ({ id, name: id, webViewLink: "", appProperties: {}, parents: parents[id] }),
  });

  it.each(["sheet", "deep"])("holds a test copy: %s", async (id) => {
    await expect(checkTestCopy(drive, { id, name: NAME }, places)).resolves.toBeUndefined();
  });

  it("holds no sheet of a shared drive", async () => {
    await expect(checkTestCopy(drive, { id: "production", name: NAME }, places)).rejects.toThrow(notInTestFolder(NAME));
  });

  it("isn't found by a program with no test folder", async () => {
    const none = { testDriveFolder: null, yearFolderTemplate: "{year}" };
    await expect(checkTestCopy(drive, { id: "deep", name: NAME }, none)).rejects.toThrow(notInTestFolder(NAME));
  });
});
