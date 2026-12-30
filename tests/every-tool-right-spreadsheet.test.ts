// Every tool that takes the run lock refuses the wrong tool spreadsheet before it takes it (#432). The tools are found
// by the code that starts them, so a new one is tested without being added here: one that needs arguments fails, since it
// never reaches the lock. Each real entry point runs as typed, with the real run lock, write path and Google wrappers on
// the Google stand-in; only the config, the sign-in, Google's address, the clock and Amazon's browser are the test's.
// Synthetic data only.

import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { OAuth2Client } from "google-auth-library";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeClock } from "../src/sandbox/fakes/clock";
import { cell, headerRow } from "../src/sandbox/fakes/sheets";
import { parseConfig } from "../src/shared/config";
import { LOCK_STOP_MESSAGE } from "../src/shared/run-lock/lock";
import { RUN_LOCK_HEADERS, RUN_LOCK_TAB } from "../src/shared/run-lock/record";
import { startGoogleStandIn, type GoogleStandIn } from "./google-stand-in";
import { importsOf, REPO_ROOT, resolveImport, sourceFiles } from "./helpers/source-imports";

const NOW = "2026-12-22T10:00:00";

/** The run lock's options, the object `cliRunLocked` takes second. */
const LOCK_OPTIONS = /\bcliRunLocked\s*\(\s*[\w.]+\s*,\s*\{((?:[^{}]|\$\{[^{}]*\})*)\}/;

const LOCK_FOLDER = "src/shared/run-lock/";
const outsideTheLock = [...sourceFiles("src"), ...sourceFiles("scripts")].filter((f) => !f.startsWith(LOCK_FOLDER));

const starters = outsideTheLock.flatMap((file) => {
  const source = readFileSync(join(REPO_ROOT, file), "utf8");
  if (!/\bcliRunLocked\s*\(/.test(source)) return [];
  return [
    {
      file,
      tool: /^src\/tools\/([^/]+)\/index\.ts$/.exec(file)?.[1] ?? null,
      readsOnly: /\breadOnly\s*:\s*true\b/.test(LOCK_OPTIONS.exec(source)?.[1] ?? ""),
      takesProduction: /\bproduction\s*:\s*\{\s*type\s*:/.test(source),
    },
  ];
});

const TEST_COPY = { flags: [] as string[], key: "testToolSpreadsheetId" } as const;
const PRODUCTION = { flags: ["--production"], key: "toolSpreadsheetId" } as const;

const CASES = starters
  .filter((s) => !s.readsOnly)
  .flatMap(({ tool, takesProduction }) =>
    [TEST_COPY, ...(takesProduction ? [PRODUCTION] : [])].map((side) => ({ tool: tool!, ...side })),
  );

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
vi.mock("../src/shared/google/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/shared/google/auth")>()),
  getAuthClient: async () => mocks.auth,
}));
vi.mock("../src/shared/google/clients", async (importOriginal) => {
  const real = await importOriginal<typeof import("../src/shared/google/clients")>();
  return {
    ...real,
    googleClients: (auth: OAuth2Client) => real.googleClients(auth, mocks.google as { rootUrl: string }),
  };
});
vi.mock("../src/shared/clock", () => ({ realClock: mocks.clock }));
vi.mock("../src/tools/amazon-receipts/amazon-port", () => ({
  createAmazonPort: () => ({ port: {}, close: async () => undefined }),
}));

let standIn: GoogleStandIn;
let errors: string[];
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
  vi.spyOn(console, "error").mockImplementation((m: unknown) => void errors.push(String(m)));
  vi.spyOn(console, "log").mockImplementation(() => undefined);
});

afterEach(async () => {
  process.argv = savedArgv;
  process.exitCode = undefined;
  vi.useRealTimers();
  vi.restoreAllMocks();
  await standIn.stop();
});

/** Both tool spreadsheets as tool-setup leaves them, each with its own Run lock tab. */
async function bothSetUp(): Promise<{ production: string; testCopy: string }> {
  const make = async (path: string[], folder: string): Promise<string> => {
    const id = await standIn.drive.createSpreadsheet(
      standIn.drive.addPath([...path, folder]),
      `${folder} – settings and state`,
    );
    await standIn.spreadsheets.sheet(id).addTab(RUN_LOCK_TAB, [headerRow([...RUN_LOCK_HEADERS])]);
    return id;
  };
  return {
    production: await make([], "Finance tool"),
    testCopy: await make(["2026 Demo Finances", "Demo test"], "Finance tool (test copy)"),
  };
}

/** Another run's record in that spreadsheet's Run lock tab, refreshed just now: a run that gets there is refused. */
function holdLock(id: string): void {
  const at = new Date(NOW).toISOString();
  standIn.spreadsheets.sheet(id).tab(RUN_LOCK_TAB).grid[1] = [
    "20261222-100000-bbbbbb",
    "Demo admin",
    "app",
    `A run in ${id}`,
    at,
    at,
    "1 of 1",
    "Other-Mac:202",
  ].map((text) => cell(text));
}

/** Runs the tool's entry point as typed, with the tool spreadsheet IDs config.json names. */
async function start(
  tool: string,
  flags: readonly string[],
  ids: { toolSpreadsheetId: string; testToolSpreadsheetId: string },
): Promise<void> {
  mocks.config = parseConfig({
    spreadsheetId: "demo-finance-sheet",
    testSpreadsheetId: "demo-test-copy",
    sharedDriveName: "Demo drive",
    testDriveFolder: "Demo test",
    yearFolderTemplate: "{year} Demo Finances",
    monthFolderTemplate: "({n}) {month} {year} Receipts",
    vendorName: "Amazon",
    reportsDir: mkdtempSync(join(tmpdir(), "every-tool-right-spreadsheet-")),
    ...ids,
  });
  process.argv = [savedArgv[0]!, tool, ...flags];
  await import(`../src/tools/${tool}/index.ts`);
}

const writes = (): string[] => standIn.requests.filter((r) => r.method !== "GET").map((r) => `${r.method} ${r.path}`);

describe("the code that starts a locked run", () => {
  it("is a tool's entry point, every time", () => {
    expect(starters.filter((s) => s.tool === null)).toEqual([]);
    expect(CASES.length).toBeGreaterThan(0);
  });

  it("is otherwise only the app's: nothing else takes the lock itself", () => {
    const takers = outsideTheLock.filter((file) =>
      importsOf(readFileSync(join(REPO_ROOT, file), "utf8")).some(({ specifier, typeOnly }) => {
        const names = resolveImport(file, specifier);
        return !typeOnly && (names === `${LOCK_FOLDER}lock.ts` || names === `${LOCK_FOLDER}cli.ts`);
      }),
    );
    const takeIt = takers.filter((file) =>
      /\b(takeLock|withCliRunLock)\s*\(/.test(readFileSync(join(REPO_ROOT, file), "utf8")),
    );
    // A click takes it for the moment it makes a month's folder: `takeLock` refuses the wrong tool spreadsheet there too.
    expect(takeIt).toEqual(["src/app/server/file-receipt.ts", "src/app/server/runs.ts"]);
  });
});

describe.each(CASES)("$tool on the side $key names", ({ tool, flags, key }) => {
  it("reaches the run lock in the right spreadsheet", async () => {
    const ids = await bothSetUp();
    const right = key === "toolSpreadsheetId" ? ids.production : ids.testCopy;
    holdLock(right);

    await start(tool, flags, { toolSpreadsheetId: ids.production, testToolSpreadsheetId: ids.testCopy });

    expect(errors).toEqual([expect.stringContaining(`A run is going: A run in ${right}`)]);
  });

  it("stops before its first write when another run has the lock by its first step, and says so once", async () => {
    const ids = await bothSetUp();
    const right = key === "toolSpreadsheetId" ? ids.production : ids.testCopy;
    // The claim is written after the first read of the record and read back by the second. The first step is the third.
    let taken = -1;
    standIn.spreadsheets.sheet(right).onRead = (title, count) => {
      if (title !== RUN_LOCK_TAB || count !== 3) return;
      holdLock(right);
      taken = writes().length;
    };

    await start(tool, flags, { toolSpreadsheetId: ids.production, testToolSpreadsheetId: ids.testCopy });

    expect(taken).toBeGreaterThan(0);
    expect(writes()).toHaveLength(taken);
    expect(errors).toEqual([LOCK_STOP_MESSAGE.lost]);
    expect(process.exitCode).toBe(1);
    expect(standIn.spreadsheets.sheet(right).cellAt(RUN_LOCK_TAB, 1, 3).text).toBe(`A run in ${right}`);
  });

  it("with the two IDs swapped in config.json, refuses before any write and names the ID to look at", async () => {
    const ids = await bothSetUp();

    await start(tool, flags, { toolSpreadsheetId: ids.testCopy, testToolSpreadsheetId: ids.production });

    expect(writes()).toEqual([]);
    expect(errors).toEqual([expect.stringContaining(`config.json's "${key}" names `)]);
    expect(process.exitCode).toBe(1);
  });
});
