// tool-setup refuses a wrong spreadsheet before it takes the run lock or writes a log row (#410). The real entry
// point, run lock, write path, runToolSetup and Google wrappers run on the Google stand-in; the lock's clock is the
// fake one, so its two-second wait passes at once. The config is mocked: nothing here signs in, reaches Google or
// reads the real config. Synthetic data only.

import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { OAuth2Client } from "google-auth-library";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeClock } from "../src/sandbox/fakes/clock";
import { headerRow } from "../src/sandbox/fakes/sheets";
import { parseConfig, toolSpreadsheetFor, type Config } from "../src/shared/config";
import type { Program } from "../src/shared/program";
import { RUN_LOCK_HEADERS, RUN_LOCK_TAB } from "../src/shared/run-lock/record";
import { startGoogleStandIn, type GoogleStandIn } from "./google-stand-in";
import "./helpers/google-loaded";

const NOW = "2026-12-22T10:00:00";

const mocks = vi.hoisted(() => ({
  config: null as unknown,
  auth: null as unknown,
  google: null as unknown,
  clock: null as unknown,
}));

vi.mock("../src/shared/config", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/shared/config")>()),
  loadConfig: () => mocks.config,
}));

vi.mock("../src/shared/real-ports", async (importOriginal) => {
  const real = await importOriginal<typeof import("../src/shared/real-ports")>();
  return {
    ...real,
    realPorts: (program: Parameters<typeof real.realPorts>[0]) =>
      real.realPorts(program, async () => mocks.auth as OAuth2Client, { google: mocks.google as { rootUrl: string } }),
  };
});

// The run lock itself is the real one. Only its ports are the test's: the stand-in, the fake clock and a made-up person.
vi.mock("../src/shared/run-lock/real", async () => {
  const { withCliRunLock } = await import("../src/shared/run-lock/cli");
  const { realPorts } = await import("../src/shared/real-ports");
  return {
    cliRunLocked: (
      config: Config,
      opts: { tool: string; what: string; readOnly: boolean; production: boolean; lockIfPresent?: boolean },
      body: Parameters<typeof withCliRunLock>[2],
    ) => {
      const target = toolSpreadsheetFor(config, { production: opts.production });
      return withCliRunLock(
        {
          via: `CLI ${opts.tool}`,
          what: opts.what,
          readOnly: opts.readOnly,
          dateFormat: "DD.MM.YYYY",
          lockIfPresent: opts.lockIfPresent ?? false,
        },
        {
          toolSheet: target === null ? null : () => realPorts(config as Program).openSheets(target),
          whose: opts.production ? "production" : "test copy",
          whoAmI: async () => "Demo support (support@example.org)",
          clock: mocks.clock as FakeClock,
          thisMac: { host: "Demo-Mac", pid: 101, processAlive: () => false },
          log: () => undefined,
          warn: () => undefined,
          onInterrupt: () => () => undefined,
          fail: () => undefined,
          exit: () => undefined,
        },
        body,
      );
    },
  };
});

/** `looksIn`: how a refusal names the folder it looked in. The test copy looks in the known spreadsheet's own folder. */
const PRODUCTION = {
  flags: ["--production"],
  key: "toolSpreadsheetId",
  folder: "Finance tool",
  looksIn: '"Finance tool"',
};
const TEST_COPY = {
  flags: [],
  key: "testToolSpreadsheetId",
  folder: "Finance tool (test copy)",
  looksIn: "the folder it's in",
};
const sheetName = (folder: string): string => `${folder} – settings and state`;

let standIn: GoogleStandIn;
let errors: unknown[];
const savedArgv = process.argv;

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(NOW));
  vi.resetModules();
  const auth = new OAuth2Client({ clientId: "stand-in", clientSecret: "stand-in" });
  auth.setCredentials({ access_token: "stand-in-token", expiry_date: Date.now() + 3_600_000 });
  standIn = await startGoogleStandIn({ driveName: "Demo drive" });
  Object.assign(mocks, { auth, google: standIn.target, clock: new FakeClock(new Date(NOW)) });
  errors = [];
  vi.spyOn(console, "error").mockImplementation((m: unknown) => void errors.push(m));
  vi.spyOn(console, "log").mockImplementation(() => undefined);
});

afterEach(async () => {
  process.argv = savedArgv;
  process.exitCode = undefined;
  vi.useRealTimers();
  vi.restoreAllMocks();
  expect(standIn.refused, "the stand-in refused a call").toEqual([]);
  await standIn.stop();
});

/** Runs the entry point as typed, with the tool spreadsheet IDs config.json names. */
async function toolSetup(ids: { toolSpreadsheetId?: string; testToolSpreadsheetId?: string }, flags: string[]) {
  mocks.config = parseConfig({
    spreadsheetId: "demo-finance-sheet",
    testSpreadsheetId: "demo-test-copy",
    sharedDriveName: "Demo drive",
    testDriveFolder: "Demo test",
    yearFolderTemplate: "{year} Demo Finances",
    monthFolderTemplate: "({n}) {month} {year} Receipts",
    vendorName: "Amazon",
    reportsDir: mkdtempSync(join(tmpdir(), "tool-setup-refuses-first-")),
    ...ids,
  });
  process.argv = [savedArgv[0]!, "tool-setup", ...flags];
  await import("../src/tools/tool-setup/index");
}

/** Production's tool spreadsheet and the test copy's, each with a Run lock tab, so a run on either takes the lock. */
async function bothSetUp(): Promise<{ production: string; testCopy: string }> {
  const make = async (path: string[], folder: string): Promise<string> => {
    const id = await standIn.drive.createSpreadsheet(standIn.drive.addPath([...path, folder]), sheetName(folder));
    await standIn.spreadsheets.sheet(id).addTab(RUN_LOCK_TAB, [headerRow([...RUN_LOCK_HEADERS])]);
    return id;
  };
  return {
    production: await make([], PRODUCTION.folder),
    testCopy: await make(["2026 Demo Finances", "Demo test"], TEST_COPY.folder),
  };
}

/** Every request that isn't a read: a lock record, a log, a log row, a tab or a cell. */
const writes = (): string[] => standIn.requests.filter((r) => r.method !== "GET").map((r) => `${r.method} ${r.path}`);

describe("a live run whose spreadsheet is the wrong one", () => {
  it.each([TEST_COPY, PRODUCTION])(
    "with the two IDs swapped in config.json, refuses before any write and names $key",
    async ({ flags, key }) => {
      const ids = await bothSetUp();
      const swapped = { toolSpreadsheetId: ids.testCopy, testToolSpreadsheetId: ids.production };

      await toolSetup(swapped, flags);

      expect(writes()).toEqual([]);
      expect(errors).toEqual([
        expect.stringContaining(
          `config.json's "${key}" names tool spreadsheet ${swapped[key as keyof typeof swapped]}`,
        ),
      ]);
      // The test copy's spreadsheet is in its folder, so the refusal can't say it's missing from there.
      expect(String(errors[0])).not.toContain(`in "${TEST_COPY.folder}"`);
      expect(process.exitCode).toBe(1);
    },
  );

  it.each([TEST_COPY, PRODUCTION])(
    "with the spreadsheet $key names renamed, refuses before any write",
    async ({ flags, key, folder, looksIn }) => {
      const ids = await bothSetUp();
      const id = key === "toolSpreadsheetId" ? ids.production : ids.testCopy;
      standIn.drive.files.find((f) => f.id === id)!.name = "Renamed by support";

      await toolSetup({ toolSpreadsheetId: ids.production, testToolSpreadsheetId: ids.testCopy }, flags);

      expect(writes()).toEqual([]);
      expect(errors).toEqual([
        `config.json's "${key}" names tool spreadsheet ${id}, but there is no "${sheetName(folder)}" in ${looksIn}. ` +
          "Check that ID. If it's right, give the spreadsheet that name again. If not, correct it or take it out of config.json. Then run again.",
      ]);
      expect(process.exitCode).toBe(1);
    },
  );
});

describe("a run that isn't refused", () => {
  it.each([TEST_COPY, PRODUCTION])("takes the lock on the spreadsheet $key names, and logs", async ({ flags, key }) => {
    const ids = await bothSetUp();
    const id = key === "toolSpreadsheetId" ? ids.production : ids.testCopy;

    await toolSetup({ toolSpreadsheetId: ids.production, testToolSpreadsheetId: ids.testCopy }, flags);

    expect(errors).toEqual([]);
    expect(process.exitCode).toBeUndefined();
    const other = id === ids.production ? ids.testCopy : ids.production;
    expect(writes()[0]).toContain(id);
    expect(writes().filter((w) => w.includes(other))).toEqual([]);
    const log = standIn.drive.files.find((f) => f.name === "Log 2026")!;
    expect(log.folderId).toBe(standIn.drive.files.find((f) => f.id === id)!.folderId);
    const rows = standIn.spreadsheets
      .sheet(log.id)
      .tab("Log")
      .grid.map((r) => r.map((c) => c.text));
    const kind = rows[0]!.indexOf("Kind");
    expect(rows[2]![kind]).toBe("run started");
    expect(rows.at(-1)![kind]).toBe("run finished");
  });

  it("on a first set-up, with no ID in config.json, makes the spreadsheet with no lock and no log", async () => {
    standIn.drive.addPath(["2026 Demo Finances", "Demo test"]);

    await toolSetup({}, []);

    expect(errors).toEqual([]);
    expect(standIn.drive.files.map((f) => f.name)).toEqual([sheetName(TEST_COPY.folder)]);
    expect(standIn.spreadsheets.sheet(standIn.drive.files[0]!.id).titles()).toEqual([
      "Settings",
      "Finance sheets",
      "Categories",
      RUN_LOCK_TAB,
      "Needs attention",
      "Vendors",
      "Credits",
      "Tags",
    ]);
  });
});
