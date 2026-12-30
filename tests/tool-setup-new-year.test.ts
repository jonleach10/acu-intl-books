// tool-setup in January (#403): the test copy's Tool folder is still under last year, so it is found as the folder of
// the tool spreadsheet config.json names, not by this year's name. The real entry point, runToolSetup and Drive wrapper
// run on the Google stand-in, with only the date faked. The config and the run lock are mocked: nothing here signs in,
// reaches Google or reads the real config. Synthetic data only.

import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { OAuth2Client } from "google-auth-library";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseConfig } from "../src/shared/config";
import { startGoogleStandIn, type GoogleStandIn } from "./google-stand-in";
import "./helpers/google-loaded";

const mocks = vi.hoisted(() => ({
  config: null as unknown,
  auth: null as unknown,
  google: null as unknown,
  /** What the run lock gives the run: no run ID, so nothing is logged, unless a test takes the lock. */
  run: { runId: null as string | null, person: null as string | null, lockLine: "not taken in this test" },
}));

vi.mock("../src/shared/config", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/shared/config")>()),
  loadConfig: () => mocks.config,
}));

vi.mock("../src/shared/run-lock/real", () => ({
  cliRunLocked: (_config: unknown, _opts: unknown, body: (run: unknown) => Promise<unknown>) =>
    body({ ...mocks.run, shouldStop: () => false }),
}));

vi.mock("../src/shared/real-ports", async (importOriginal) => {
  const real = await importOriginal<typeof import("../src/shared/real-ports")>();
  return {
    ...real,
    realPorts: (program: Parameters<typeof real.realPorts>[0]) =>
      real.realPorts(program, async () => mocks.auth as OAuth2Client, { google: mocks.google as { rootUrl: string } }),
  };
});

const FOLDER = "Finance tool (test copy)";
const SHEET = `${FOLDER} – settings and state`;

let standIn: GoogleStandIn;
let reportsDir: string;
let errors: unknown[];
const savedArgv = process.argv;

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2027-01-04T10:00:00"));
  vi.resetModules();
  const auth = new OAuth2Client({ clientId: "stand-in", clientSecret: "stand-in" });
  auth.setCredentials({ access_token: "stand-in-token", expiry_date: Date.now() + 3_600_000 });
  standIn = await startGoogleStandIn({ driveName: "Demo drive" });
  reportsDir = mkdtempSync(join(tmpdir(), "tool-setup-new-year-"));
  Object.assign(mocks, { auth, google: standIn.target });
  Object.assign(mocks.run, { runId: null, person: null });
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
async function toolSetup(ids: { toolSpreadsheetId?: string; testToolSpreadsheetId?: string }, ...flags: string[]) {
  mocks.config = parseConfig({
    spreadsheetId: "demo-finance-sheet",
    testSpreadsheetId: "demo-test-copy",
    sharedDriveName: "Demo drive",
    testDriveFolder: "Demo test",
    yearFolderTemplate: "{year} Demo Finances",
    monthFolderTemplate: "({n}) {month} {year} Receipts",
    vendorName: "Amazon",
    reportsDir,
    ...ids,
  });
  process.argv = [savedArgv[0]!, "tool-setup", ...flags];
  await import("../src/tools/tool-setup/index");
}

/** The test copy's Tool folder and tool spreadsheet, made in a year. */
async function setUpIn(year: number): Promise<{ folder: string; id: string }> {
  const folder = standIn.drive.addPath([`${year} Demo Finances`, "Demo test", FOLDER]);
  return { folder, id: await standIn.drive.createSpreadsheet(folder, SHEET) };
}

/** Each Drive request, as its method, its path and its query. */
const driveCalls = (): string[] =>
  standIn.requests
    .filter((r) => r.path.startsWith("/drive/"))
    .map((r) => [r.method, r.path, new URLSearchParams(r.query).get("q")].filter((s) => s !== null).join(" "));

const folderLookUps = (): string[] =>
  driveCalls().filter((c) => c.includes("mimeType = 'application/vnd.google-apps.folder'"));

const report = (): string => {
  const files = readdirSync(reportsDir);
  expect(files).toHaveLength(1);
  return readFileSync(join(reportsDir, files[0]!), "utf8");
};

describe("the test copy, in January, with its Tool folder under last year", () => {
  it.each([["--dry-run"], []])(
    "finds it by the known spreadsheet, and makes no folder or spreadsheet (%s)",
    async (...flags) => {
      const { id } = await setUpIn(2026);
      const [folders, files] = [standIn.drive.folders.length, standIn.drive.files.length];

      await toolSetup({ testToolSpreadsheetId: id }, ...flags);

      expect(errors).toEqual([]);
      expect(process.exitCode).toBeUndefined();
      expect(standIn.drive.folders).toHaveLength(folders);
      expect(standIn.drive.files).toHaveLength(files);
      expect(folderLookUps().filter((c) => c.includes("2027"))).toEqual([]);
      expect(report()).toMatch(/Tool folder made \| 0/);
      expect(report()).toContain(`Its ID: ${id}.`);
      expect(standIn.spreadsheets.sheet(id).titles()).toEqual(
        flags.length > 0
          ? ["Sheet1"]
          : ["Settings", "Finance sheets", "Categories", "Run lock", "Needs attention", "Vendors", "Credits", "Tags"],
      );
    },
  );

  it("on a logged run, makes only the new year's log, beside the spreadsheet", async () => {
    const { folder, id } = await setUpIn(2026);
    // A run takes the lock, and so is logged, only once the Run lock tab is there.
    await standIn.spreadsheets.sheet(id).addTab("Run lock");
    const folders = standIn.drive.folders.length;
    Object.assign(mocks.run, { runId: "20270104-100000-a1b2c3", person: "Demo admin (admin@example.org)" });

    await toolSetup({ testToolSpreadsheetId: id });

    expect(errors).toEqual([]);
    expect(standIn.drive.folders).toHaveLength(folders);
    expect(standIn.drive.files.map((f) => [f.name, f.folderId])).toEqual([
      [SHEET, folder],
      ["Log 2027", folder],
    ]);
  });

  it("still refuses when the known spreadsheet has another name, and writes nothing", async () => {
    const { id } = await setUpIn(2026);
    standIn.drive.files.find((f) => f.id === id)!.name = "Renamed by support";

    await toolSetup({ testToolSpreadsheetId: id });

    expect(errors).toEqual([
      `config.json's "testToolSpreadsheetId" names tool spreadsheet ${id}, but there is no "${SHEET}" in the folder it's in. Check that ID. If it's right, give the spreadsheet that name again. If not, correct it or take it out of config.json. Then run again.`,
    ]);
    expect(process.exitCode).toBe(1);
    expect(standIn.requests.filter((r) => r.method !== "GET")).toEqual([]);
  });

  it("refuses production's tool spreadsheet named as the test copy's, and writes nothing", async () => {
    const folder = standIn.drive.addPath(["Finance tool"]);
    const id = await standIn.drive.createSpreadsheet(folder, "Finance tool – settings and state");

    await toolSetup({ testToolSpreadsheetId: id });

    expect(errors).toEqual([expect.stringContaining(`there is no "${SHEET}" in the folder it's in`)]);
    expect(process.exitCode).toBe(1);
    expect(standIn.requests.filter((r) => r.method !== "GET")).toEqual([]);
  });

  it("with no known ID, looks in the current year's test folder, as before", async () => {
    await setUpIn(2026);
    await toolSetup({});
    expect(errors).toEqual([
      'Folder "2027 Demo Finances" not found in the shared drive "Demo drive". Make it, then run again.',
    ]);
  });
});

describe("with --production, the Drive calls", () => {
  const lookUps = [
    "GET /drive/v3/drives name = 'Demo drive'",
    "GET /drive/v3/files 'drive' in parents and name = 'Finance tool' and mimeType = 'application/vnd.google-apps.folder' and trashed = false",
  ];

  it("find the Tool folder by name at the root, then the spreadsheet in it, before the lock and again under it, with a known ID", async () => {
    const folder = standIn.drive.addPath(["Finance tool"]);
    const id = await standIn.drive.createSpreadsheet(folder, "Finance tool – settings and state");

    await toolSetup({ toolSpreadsheetId: id, testToolSpreadsheetId: "demo-tool-test" }, "--production");

    expect(errors).toEqual([]);
    const once = [
      ...lookUps,
      `GET /drive/v3/files '${folder}' in parents and name = 'Finance tool – settings and state' and mimeType = 'application/vnd.google-apps.spreadsheet' and trashed = false`,
    ];
    expect(driveCalls()).toEqual([...once, ...once]);
  });

  it("make both at the root on a first set-up, with no known ID", async () => {
    await toolSetup({ testToolSpreadsheetId: "demo-tool-test" }, "--production");

    expect(errors).toEqual([]);
    expect(driveCalls()).toEqual([...lookUps, "POST /drive/v3/files", "POST /drive/v3/files"]);
    expect(standIn.drive.folders.map((f) => [f.name, f.parentId])).toEqual([["Finance tool", "drive"]]);
  });
});
