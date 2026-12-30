// demo:setup (#338) on the Google stand-in in My Drive mode (#337): acceptance criteria 2 and 4, through the ports the
// entry point builds (realPorts' openDrive, which opens the My Drive folder, and its real Drive and Sheets wrappers)
// over the stand-in's My Drive. The same runs on the in-memory fakes are in tests/demo-setup.test.ts. Synthetic data
// only: a made-up folder name and the sandbox's own generator.

import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { OAuth2Client } from "google-auth-library";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type DemoSetupOptions, type DemoSetupPorts, runDemoSetup } from "../scripts/demo-setup/run";
import { runDemoSettingsUpdate } from "../scripts/demo-setup/update";
import { DEMO_BLANK_FORM_NAME, DEMO_DETAILS } from "../src/sandbox/demo-data/details";
import { generateDemoData } from "../src/sandbox/demo-data/generate";
import { fillTemplate, parseConfig } from "../src/shared/config";
import { readFinanceSheets } from "../src/shared/finance-sheets/list";
import { type Program, programFromConfig } from "../src/shared/program";
import { realPorts } from "../src/shared/real-ports";
import { readCategories, SETTINGS } from "../src/shared/settings";
import { EMPTY_CELL } from "../src/shared/sheet-cells";
import { parseMonthTab } from "../src/shared/tabs";
import { runToolSetup } from "../src/tools/tool-setup/run";
import { startGoogleStandIn, type GoogleStandIn } from "./google-stand-in";

const FOLDER = "Made-up demo folder";
const PROGRAM: Program = programFromConfig(
  parseConfig({
    spreadsheetId: "demo-not-production",
    myDriveFolderName: FOLDER,
    testDriveFolder: "Check",
    yearFolderTemplate: "{year} Demo Finances",
    monthFolderTemplate: "({n}) {month} {year} Receipts",
    vendorName: "Some vendor",
    reportsDir: "/nowhere/reports",
    receiptsInboxFolder: "Receipts inbox",
  }),
);

const auth = new OAuth2Client({ clientId: "stand-in", clientSecret: "stand-in" });
auth.setCredentials({ access_token: "stand-in-token", expiry_date: Date.now() + 3_600_000 });

let standIn: GoogleStandIn;
let top: string;
let localDir: string;
beforeEach(async () => {
  standIn = await startGoogleStandIn({ space: "my-drive", pageLimit: 50 });
  top = standIn.drive.addPath([FOLDER]);
  localDir = mkdtempSync(join(tmpdir(), "demo-setup-stand-in-"));
});
afterEach(async () => {
  expect(standIn.refused, "the stand-in refused a call").toEqual([]);
  await standIn.stop();
});

/** The entry point's ports, with the stand-in for Google and a temporary folder for the local files. */
async function ports(): Promise<DemoSetupPorts> {
  const real = realPorts(PROGRAM, async () => auth, { google: standIn.target });
  return {
    drive: await real.openDrive(),
    openSheets: (id) => real.openSheets({ id, isProduction: false, label: `demo sheet ${id}` }),
    writeFile: async (path, bytes) => {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, bytes);
    },
    log: () => {},
  };
}

const run = async (opts: Partial<DemoSetupOptions> = {}) =>
  runDemoSetup(await ports(), { production: false, dryRun: false, seed: 1, program: PROGRAM, localDir, ...opts });

const update = async (opts: Partial<DemoSetupOptions> = {}) =>
  runDemoSettingsUpdate(await ports(), {
    production: false,
    dryRun: false,
    seed: 1,
    program: PROGRAM,
    localDir,
    ...opts,
  });

/** The settings config.json has no key for, which demo:setup fills from the generator's demo values. */
const DEMO_SETTINGS = SETTINGS.filter((s) => s.key in DEMO_DETAILS || s.key === "blankForm").map((s) => s.name);

/** The Settings rows tool-setup's own validation says are left to fill in, as `tool-setup --dry-run` reads them. */
async function settingsLeft(year: number): Promise<string[]> {
  const p = await ports();
  const check = await runToolSetup(
    { drive: p.drive, openSheets: p.openSheets },
    {
      dryRun: true,
      production: false,
      folderName: "Finance tool",
      parentPath: [fillTemplate(PROGRAM.yearFolderTemplate, year, 1), "Check"],
      fromConfig: null,
      knownId: null,
      driveRoot: PROGRAM,
    },
  );
  return check.settings.filter((s) => s.level === "error").map((s) => s.message);
}

/** The requests Google would count as writes: anything but a read. */
const writes = (s: GoogleStandIn) => s.requests.filter((r) => r.method !== "GET").map((r) => `${r.method} ${r.path}`);

const folderUnder = (parentId: string, name: string) =>
  standIn.drive.folders.find((f) => f.parentId === parentId && f.name === name);

describe("demo:setup on the Google stand-in, in My Drive mode", () => {
  it("one run makes the folders, the finance sheet, the tool spreadsheet, the import and the inbox uploads, and a second run refuses because the year folder is there", async () => {
    const data = await generateDemoData({ seed: 1 });

    const result = await run();

    // The folders, under the My Drive folder: the year folder, the test folder, each month and the inbox.
    const year = folderUnder(top, `${data.config.year} Demo Finances`)!;
    const test = folderUnder(year.id, "Check")!;
    for (const m of data.config.months) {
      const name = fillTemplate(PROGRAM.monthFolderTemplate, data.config.year, m);
      expect(folderUnder(test.id, name), name).toBeDefined();
    }
    const inbox = folderUnder(test.id, "Receipts inbox")!;
    expect(inbox).toBeDefined();

    // The finance sheet at the folder's root, with the sandbox's tabs and dropdowns, and the import's rows.
    const finance = standIn.spreadsheets.sheet(result.financeSheet.id!);
    expect(standIn.drive.files.find((f) => f.id === result.financeSheet.id)?.folderId).toBe(top);
    for (const tab of data.sheet.tabs) expect(finance.titles()).toContain(tab.title);
    for (const tab of data.sheet.tabs.filter((t) => t.validation.ranges.length > 0)) {
      expect(await finance.readValidation(tab.title), tab.title).toMatchObject({ options: tab.validation.options });
    }
    const monthRows = finance.tabs
      .filter((t) => parseMonthTab(t.title))
      .reduce((n, t) => n + t.grid.filter((r) => r.some((c) => c.text !== "")).length - 1, 0);
    expect(result.imported).toBeGreaterThan(0);
    expect(monthRows).toBe(result.imported);

    // The tool spreadsheet, in the test folder, with the finance sheet in its list.
    const tool = standIn.drive.files.find((f) => f.id === result.toolSpreadsheet.id)!;
    expect(tool.folderId).toBe(folderUnder(test.id, "Finance tool (test copy)")!.id);
    expect(readFinanceSheets(standIn.spreadsheets.sheet(tool.id).tab("Finance sheets").grid)).toEqual({
      ok: true,
      list: [{ year: data.config.year, spreadsheetId: result.financeSheet.id, finishedOn: null }],
    });
    // Its Categories, read from the finance sheet's own dropdown through the real wrapper.
    const { validation } = data.sheet.tabs.find((t) => t.title === "Template")!;
    const read = readCategories(standIn.spreadsheets.sheet(tool.id).tab("Categories").grid);
    expect([read.problems, read.categories.map((c) => c.name)]).toEqual([[], validation.options]);

    // The uploads: inbox scans and the record to the inbox, batch scans to the folder above, as on the fakes.
    const pdfs = (folderId: string) =>
      standIn.drive.files.filter((f) => f.folderId === folderId && f.mimeType === "application/pdf").map((f) => f.name);
    expect(pdfs(inbox.id)).toEqual(
      [...data.scans.filter((s) => s.folder === "inbox"), ...data.records].map((f) => f.name),
    );
    expect(pdfs(test.id)).toEqual(data.scans.filter((s) => s.folder === "inbox-parent").map((f) => f.name));
    expect(standIn.requests.some((r) => r.path === "/upload/drive/v3/files")).toBe(true);

    // Every Drive list searched the user's corpora, never a shared drive.
    const lists = standIn.requests.filter((r) => r.method === "GET" && r.path === "/drive/v3/files");
    expect(lists.length).toBeGreaterThan(0);
    expect(lists.filter((r) => /corpora=(?!user)/.test(r.query) || r.query.includes("driveId="))).toEqual([]);

    const before = {
      folders: standIn.drive.folders.length,
      files: standIn.drive.files.length,
      writes: writes(standIn),
    };
    await expect(run()).rejects.toThrow(/already holds the year folder/);
    expect({
      folders: standIn.drive.folders.length,
      files: standIn.drive.files.length,
      writes: writes(standIn),
    }).toEqual(before);
  });

  it("a fresh run leaves no Settings row for tool-setup's own validation to ask for", async () => {
    const data = await generateDemoData({ seed: 1 });

    await run();

    expect(await settingsLeft(data.config.year)).toEqual([]);
  });

  it("the Settings update fills the rows the first demo:setup left empty, and is a no-op the second time", async () => {
    const data = await generateDemoData({ seed: 1 });
    const made = await run();
    // As the first demo:setup left the world: no Bank statements folder, no blank form, those Values blank.
    standIn.drive.folders = standIn.drive.folders.filter((f) => f.name !== DEMO_DETAILS.bankStatementsFolder);
    standIn.drive.files = standIn.drive.files.filter((f) => f.name !== DEMO_BLANK_FORM_NAME);
    for (const row of standIn.spreadsheets.sheet(made.toolSpreadsheet.id!).tab("Settings").grid) {
      if (DEMO_SETTINGS.includes(row[0]?.text ?? "")) row[1] = EMPTY_CELL;
    }
    expect(await settingsLeft(data.config.year)).toHaveLength(8);

    const first = await update();

    expect(first.valuesFilled).toEqual(DEMO_SETTINGS);
    expect(first.blankForm?.uploaded).toBe(true);
    expect(await settingsLeft(data.config.year)).toEqual([]);

    const before = writes(standIn);
    const second = await update();

    expect(second.valuesFilled).toEqual([]);
    expect(writes(standIn)).toEqual(before);
  });

  it("the Settings update's dry run makes no write call", async () => {
    await run();
    const before = writes(standIn);

    await update({ dryRun: true });

    expect(writes(standIn)).toEqual(before);
  });

  it("--dry-run makes no write call", async () => {
    const data = await generateDemoData({ seed: 1 });

    const result = await run({ dryRun: true });

    expect(writes(standIn)).toEqual([]);
    expect(standIn.requests.length).toBeGreaterThan(0);
    expect(standIn.drive.folders.map((f) => f.id)).toEqual([top]);
    expect(standIn.drive.files.filter((f) => f.mimeType !== "application/vnd.google-apps.folder")).toEqual([]);
    expect(result.uploads.map((u) => u.name)).toEqual([...data.scans, ...data.records].map((f) => f.name));
    expect(result.financeSheet.id).toBeNull();
  });
});
