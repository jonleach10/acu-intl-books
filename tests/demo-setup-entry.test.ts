// demo:setup's entry point (#338) refuses before it signs in: with --production, and in shared-drive mode. In My Drive
// mode (config.json's myDriveFolderName, #337) it gets as far as signing in. The configs are made-up ones and sign-in
// is mocked to fail with a marker, so a run the checks let through stops there. Nothing here reaches Google or reads
// the real config.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import "./helpers/google-loaded";

const BASE = {
  spreadsheetId: "demo-not-production",
  testDriveFolder: "Check",
  yearFolderTemplate: "{year} Demo Finances",
  monthFolderTemplate: "({n}) {month} {year} Receipts",
  vendorName: "Some vendor",
  reportsDir: "/nowhere/reports",
};
const SHARED_DRIVE = { ...BASE, sharedDriveName: "Made-up shared drive" };
const MY_DRIVE = { ...BASE, myDriveFolderName: "Made-up demo folder" };

const mocks = vi.hoisted(() => ({
  config: {} as Record<string, unknown>,
  getAuthClient: vi.fn(async (): Promise<never> => {
    throw new Error("sign-in reached: the checks let this run through");
  }),
}));

vi.mock("../src/shared/google/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/shared/google/auth")>()),
  getAuthClient: mocks.getAuthClient,
}));

vi.mock("../src/shared/config", async (importOriginal) => {
  const real = await importOriginal<typeof import("../src/shared/config")>();
  return { ...real, loadConfig: () => real.parseConfig(mocks.config) };
});

const savedArgv = process.argv;
let errors: unknown[];
let logs: unknown[];
beforeEach(() => {
  vi.resetModules();
  mocks.getAuthClient.mockClear();
  mocks.config = SHARED_DRIVE;
  errors = [];
  logs = [];
  vi.spyOn(console, "error").mockImplementation((m: unknown) => void errors.push(m));
  vi.spyOn(console, "log").mockImplementation((m: unknown) => void logs.push(m));
});
afterEach(() => {
  process.argv = savedArgv;
  process.exitCode = undefined;
  vi.restoreAllMocks();
});

async function runEntry(...flags: string[]): Promise<void> {
  process.argv = [savedArgv[0]!, "demo-setup", ...flags];
  await import("../scripts/demo-setup/index");
}

it("refuses --production before it signs in, in shared-drive mode and in My Drive mode", async () => {
  await runEntry("--production");
  expect(errors).toEqual([expect.stringMatching(/never runs with --production/)]);

  vi.resetModules();
  mocks.config = MY_DRIVE;
  await runEntry("--production");

  expect(errors).toEqual([
    expect.stringMatching(/never runs with --production/),
    expect.stringMatching(/never runs with --production/),
  ]);
  expect(mocks.getAuthClient).not.toHaveBeenCalled();
  expect(process.exitCode).toBe(1);
});

it("refuses a config in shared-drive mode before it signs in", async () => {
  await runEntry("--dry-run");

  expect(errors).toEqual([expect.stringMatching(/only in My Drive mode \("myDriveFolderName" in config\.json\)/)]);
  expect(mocks.getAuthClient).not.toHaveBeenCalled();
  expect(process.exitCode).toBe(1);
});

it("refuses a seed that isn't a whole number", async () => {
  mocks.config = MY_DRIVE;
  await runEntry("--seed", "1.5");

  expect(errors).toEqual([expect.stringMatching(/--seed must be a whole number/)]);
  expect(mocks.getAuthClient).not.toHaveBeenCalled();
});

it("in My Drive mode, gets as far as signing in, naming the folder", async () => {
  mocks.config = MY_DRIVE;
  await runEntry("--dry-run", "--seed", "2");

  expect(logs).toEqual(['DRY RUN — demo:setup, seed 2, in the My Drive folder "Made-up demo folder"']);
  expect(errors).toEqual(["sign-in reached: the checks let this run through"]);
  expect(mocks.getAuthClient).toHaveBeenCalledTimes(1);
  expect(process.exitCode).toBe(1);
});

it("the Settings update refuses --production and shared-drive mode before it signs in", async () => {
  await runEntry("--update-settings", "--dry-run");
  vi.resetModules();
  mocks.config = MY_DRIVE;
  await runEntry("--update-settings", "--production");

  expect(errors).toEqual([
    expect.stringMatching(/only in My Drive mode/),
    expect.stringMatching(/never runs with --production/),
  ]);
  expect(mocks.getAuthClient).not.toHaveBeenCalled();
  expect(process.exitCode).toBe(1);
});

it("the Settings update, in My Drive mode, gets as far as signing in, naming itself and the folder", async () => {
  mocks.config = MY_DRIVE;
  await runEntry("--update-settings", "--dry-run");

  expect(logs).toEqual([
    `DRY RUN — demo:setup's Settings update, seed 1, in the My Drive folder "Made-up demo folder"`,
  ]);
  expect(errors).toEqual(["sign-in reached: the checks let this run through"]);
  expect(mocks.getAuthClient).toHaveBeenCalledTimes(1);
});
