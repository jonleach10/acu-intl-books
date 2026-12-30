// tool-setup's entry point hands runToolSetup config.json's drive names as its driveRoot, so in My Drive mode the
// Settings check doesn't ask for a Shared drive and a missing folder's message names the My Drive folder. The
// config, the run lock and the real ports are mocked, and runToolSetup records its options, then stops the run:
// nothing here signs in, reaches Google, takes a lock or reads the real config.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseConfig, type Config } from "../src/shared/config";
import { planFinanceSheet } from "../src/tools/tool-setup/finance-sheets";
import type { ToolSetupOptions, ToolSetupPorts } from "../src/tools/tool-setup/run";

const STOPPED = "runToolSetup reached: options recorded";

const mocks = vi.hoisted(() => ({
  config: null as unknown,
  options: [] as unknown[],
  ports: [] as unknown[],
  /** The spreadsheets the run would open, as config.json names them. */
  opened: [] as unknown[],
}));

vi.mock("../src/shared/config", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/shared/config")>()),
  loadConfig: () => mocks.config,
}));

vi.mock("../src/shared/run-lock/real", () => ({
  cliRunLocked: (_config: unknown, _opts: unknown, body: (run: unknown) => Promise<unknown>) =>
    body({ runId: null, person: null, lockLine: "not taken in this test" }),
}));

vi.mock("../src/shared/real-ports", () => ({
  realPorts: () => ({
    openDrive: async () => ({}),
    openSheets: async (target: unknown) => {
      mocks.opened.push(target);
      return {};
    },
  }),
}));

vi.mock("../src/tools/tool-setup/run", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/tools/tool-setup/run")>()),
  runToolSetup: async (ports: unknown, opts: unknown) => {
    mocks.ports.push(ports);
    mocks.options.push(opts);
    throw new Error("runToolSetup reached: options recorded");
  },
}));

const BASE = {
  spreadsheetId: "demo-finance-sheet",
  testSpreadsheetId: "demo-test-copy",
  toolSpreadsheetId: "demo-tool",
  testToolSpreadsheetId: "demo-tool-test",
  testDriveFolder: "Demo test",
  yearFolderTemplate: "{year} Demo Finances",
  monthFolderTemplate: "({n}) {month} {year} Receipts",
  vendorName: "Amazon",
  legalName: "Demo Program GmbH",
  reportsDir: "/demo/reports-unused-by-this-test",
};

const savedArgv = process.argv;
let errors: unknown[];
beforeEach(() => {
  vi.resetModules();
  mocks.options = [];
  mocks.ports = [];
  mocks.opened = [];
  errors = [];
  vi.spyOn(console, "error").mockImplementation((m: unknown) => void errors.push(m));
  vi.spyOn(console, "log").mockImplementation(() => undefined);
});
afterEach(() => {
  process.argv = savedArgv;
  process.exitCode = undefined;
  vi.restoreAllMocks();
});

async function driveRootFor(config: Config): Promise<ToolSetupOptions["driveRoot"]> {
  mocks.config = config;
  process.argv = [savedArgv[0]!, "tool-setup", "--dry-run"];
  await import("../src/tools/tool-setup/index");
  expect(errors).toEqual([STOPPED]);
  expect(mocks.options).toHaveLength(1);
  const { driveRoot } = mocks.options[0] as ToolSetupOptions;
  return { sharedDriveName: driveRoot.sharedDriveName, myDriveFolderName: driveRoot.myDriveFolderName };
}

it("passes config.json's My Drive folder to runToolSetup as its driveRoot", async () => {
  const driveRoot = await driveRootFor(parseConfig({ ...BASE, myDriveFolderName: "Demo finances" }));

  expect(driveRoot).toEqual({ sharedDriveName: "", myDriveFolderName: "Demo finances" });
});

it.each([
  ["the test copy", [], { id: "demo-test-copy", isProduction: false }],
  ["production's finance sheet", ["--production"], { id: "demo-finance-sheet", isProduction: true }],
])("with --from-config, takes the Categories from %s", async (_what, flags, sheet) => {
  mocks.config = parseConfig({ ...BASE, sharedDriveName: "Demo drive" });
  process.argv = [savedArgv[0]!, "tool-setup", "--dry-run", "--from-config", ...flags];
  await import("../src/tools/tool-setup/index");
  expect(errors).toEqual([STOPPED]);

  const { categoriesFrom, financeSheetFrom } = mocks.ports[0] as ToolSetupPorts;
  // The finance sheet is opened only once the tab turns out to be empty.
  expect(mocks.opened).toEqual([]);
  await categoriesFrom!.openFinanceSheet();

  expect(mocks.opened).toEqual([expect.objectContaining(sheet)]);
  expect(categoriesFrom!.program).toMatchObject({
    cashWithdrawalCategory: "CASH WITHDRAW",
    amazonCategory: "House Items",
  });
  // Its year's row in the Finance sheets tab is the same sheet's.
  expect(financeSheetFrom!.spreadsheetId).toBe(sheet.id);
  await financeSheetFrom!.openFinanceSheet();
  expect(mocks.opened[1]).toMatchObject(sheet);
});

it("with no test copy in config.json, never gives production's sheet to the test copy's list", async () => {
  mocks.config = parseConfig({ ...BASE, testSpreadsheetId: undefined, sharedDriveName: "Demo drive" });
  process.argv = [savedArgv[0]!, "tool-setup", "--dry-run", "--from-config"];
  await import("../src/tools/tool-setup/index");
  expect(errors).toEqual([STOPPED]);
  const { financeSheetFrom } = mocks.ports[0] as ToolSetupPorts;
  expect(financeSheetFrom!.spreadsheetId).toBeNull();
  expect(await planFinanceSheet([], financeSheetFrom!)).toEqual({
    problems: [
      `The Finance sheets tab got no row: config.json has no "testSpreadsheetId", the test copy's finance sheet.`,
    ],
  });
  expect(mocks.opened).toEqual([]);
});

it("with --from-config, fills in config.json's legal name", async () => {
  mocks.config = parseConfig({ ...BASE, sharedDriveName: "Demo drive" });
  process.argv = [savedArgv[0]!, "tool-setup", "--dry-run", "--from-config"];
  await import("../src/tools/tool-setup/index");
  expect((mocks.options[0] as ToolSetupOptions).fromConfig).toMatchObject({ "Legal name": "Demo Program GmbH" });
});

describe("with no legalName in config.json", () => {
  const UNNAMED = { ...BASE, legalName: undefined, sharedDriveName: "Demo drive" };

  it.each([[["--dry-run"]], [[]], [["--production"]]])(
    "refuses --from-config before it reaches the run, and names the key (%j)",
    async (flags) => {
      mocks.config = parseConfig(UNNAMED);
      process.argv = [savedArgv[0]!, "tool-setup", "--from-config", ...flags];
      await import("../src/tools/tool-setup/index");
      expect(errors).toEqual([expect.stringMatching(/^No "legalName" in config\.json\. .*Nothing was written\.$/)]);
      expect([mocks.options, mocks.ports, mocks.opened, process.exitCode]).toEqual([[], [], [], 1]);
    },
  );

  it("still sets up without --from-config, which fills in no name", async () => {
    await driveRootFor(parseConfig(UNNAMED));
  });
});

it("without --from-config, gives runToolSetup no finance sheet to fill anything from", async () => {
  await driveRootFor(parseConfig({ ...BASE, sharedDriveName: "Demo drive" }));
  expect(mocks.ports[0]).not.toHaveProperty("categoriesFrom");
  expect(mocks.ports[0]).not.toHaveProperty("financeSheetFrom");
});

describe("--import-rules", () => {
  const folder = mkdtempSync(join(tmpdir(), "tool-setup-entry-"));
  afterAll(() => rmSync(folder, { recursive: true }));
  const start = async (text: string, flags: string[]) => {
    const vendorAliasesFile = join(folder, "aliases.json");
    writeFileSync(vendorAliasesFile, text);
    mocks.config = parseConfig({ ...BASE, sharedDriveName: "Demo drive", vendorAliasesFile });
    process.argv = [savedArgv[0]!, "tool-setup", "--dry-run", ...flags];
    await import("../src/tools/tool-setup/index");
  };
  const TABLE = {
    vendors: [{ match: "EXAMPLE BOOKS", vendor: "Example Books" }],
    credits: [],
    creditDefault: "Other income",
  };

  it("hands runToolSetup the alias file's rules and today, and without the flag nothing", async () => {
    await start(JSON.stringify(TABLE), ["--import-rules"]);
    const { rulesFrom } = mocks.ports[0] as ToolSetupPorts;
    expect(rulesFrom!.table).toEqual(TABLE);
    const { year, month, day } = rulesFrom!.today;
    expect(Math.abs(new Date(year, month - 1, day).getTime() - Date.now())).toBeLessThan(2 * 86_400_000);

    vi.resetModules();
    await start(JSON.stringify(TABLE), []);
    expect(mocks.ports[1]).not.toHaveProperty("rulesFrom");
  });

  it("stops before anything else when the file can't be read, and quotes none of it", async () => {
    await start(`{"vendors":[{"match": DE00123456781234567890"}]}`, ["--import-rules"]);
    expect(errors).toEqual(["The alias file isn't valid JSON. Correct it, then run again."]);
    expect([mocks.ports, process.exitCode]).toEqual([[], 1]);
  });
});

it("passes config.json's shared drive to runToolSetup as its driveRoot, with no My Drive folder", async () => {
  const driveRoot = await driveRootFor(parseConfig({ ...BASE, sharedDriveName: "Demo drive" }));

  expect(driveRoot).toEqual({ sharedDriveName: "Demo drive", myDriveFolderName: undefined });
});
