// demo:setup (#338): the sandbox's demo world written to a Drive and a new finance sheet, on the in-memory fakes. The
// same run on the Google stand-in in My Drive mode is tests/demo-setup-stand-in.test.ts. Synthetic data only: every
// value comes from the sandbox's generator.

import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { type DemoSetupOptions, type DemoSetupPorts, runDemoSetup } from "../scripts/demo-setup/run";
import { runDemoSettingsUpdate } from "../scripts/demo-setup/update";
import { DEMO_BLANK_FORM_NAME, DEMO_DETAILS, demoBlankForm } from "../src/sandbox/demo-data/details";
import { generateDemoData } from "../src/sandbox/demo-data/generate";
import { loadSheet } from "../src/sandbox/demo-data/load";
import { MemoryDisk } from "../src/sandbox/fakes/disk";
import { FakeInboxDrive } from "../src/sandbox/fakes/drive";
import { FakeSheets } from "../src/sandbox/fakes/sheets";
import { fillTemplate, parseConfig } from "../src/shared/config";
import { readFinanceSheets } from "../src/shared/finance-sheets/list";
import { type Program, programFromConfig } from "../src/shared/program";
import { SETTINGS } from "../src/shared/settings";
import { EMPTY_CELL } from "../src/shared/sheet-cells";
import { parseMonthTab } from "../src/shared/tabs";
import { runImport } from "../src/tools/import-bank-statement/run";
import { runToolSetup } from "../src/tools/tool-setup/run";

const DEMO_CONFIG = {
  spreadsheetId: "demo-not-production",
  testDriveFolder: "Check",
  yearFolderTemplate: "{year} Demo Finances",
  monthFolderTemplate: "({n}) {month} {year} Receipts",
  vendorName: "Some vendor",
  reportsDir: "/reports",
  receiptsInboxFolder: "Receipts inbox",
};
/** My Drive mode (#337): a made-up folder name. */
const PROGRAM: Program = programFromConfig(
  parseConfig({ ...DEMO_CONFIG, myDriveFolderName: "Made-up demo folder" }, "demo program"),
);
/** The same program in shared-drive mode, which production uses. */
const SHARED_PROGRAM: Program = programFromConfig(
  parseConfig({ ...DEMO_CONFIG, sharedDriveName: "Made-up shared drive" }, "shared program"),
);

const LOCAL = "/demo-setup/local";
const SHEET_MIME = "application/vnd.google-apps.spreadsheet";

function setUp() {
  const disk = new MemoryDisk();
  const drive = new FakeInboxDrive(disk);
  const lines: string[] = [];
  const ports: DemoSetupPorts = {
    drive,
    openSheets: async (id) => {
      if (!drive.spreadsheets.has(id)) throw new Error(`No spreadsheet ${id}`);
      return drive.spreadsheets.sheet(id);
    },
    writeFile: disk.writeFile,
    log: (line) => void lines.push(line),
  };
  const run = (opts: Partial<DemoSetupOptions> = {}, p: DemoSetupPorts = ports) =>
    runDemoSetup(p, {
      production: false,
      dryRun: false,
      seed: 1,
      program: PROGRAM,
      localDir: LOCAL,
      ...opts,
    });
  const folder = (parentId: string, name: string) =>
    drive.folders.find((f) => f.parentId === parentId && f.name === name);
  return { disk, drive, ports, run, folder, lines };
}

/** Every port call, by name, through to the real fakes. */
function recording(ports: DemoSetupPorts): { ports: DemoSetupPorts; calls: string[] } {
  const calls: string[] = [];
  const watch = <T extends object>(target: T, name: string): T =>
    new Proxy(target, {
      get(t, prop, receiver) {
        const value = Reflect.get(t, prop, receiver);
        if (typeof value !== "function") return value;
        return (...args: unknown[]) => {
          calls.push(`${name}.${String(prop)}`);
          return (value as (...a: unknown[]) => unknown).apply(t, args);
        };
      },
    });
  return {
    calls,
    ports: {
      drive: watch(ports.drive, "drive"),
      openSheets: async (id) => watch(await ports.openSheets(id), "sheets"),
      writeFile: async (path, bytes) => {
        calls.push("disk.writeFile");
        return ports.writeFile(path, bytes);
      },
      log: ports.log,
    },
  };
}

/** Ports that record any touch at all, and do nothing. */
function untouchable(): { ports: DemoSetupPorts; touched: string[] } {
  const touched: string[] = [];
  const trap = (name: string) =>
    new Proxy({} as never, {
      get(_t, prop) {
        touched.push(`${name}.${String(prop)}`);
        return () => Promise.reject(new Error("touched"));
      },
    });
  return {
    touched,
    ports: {
      drive: trap("drive"),
      openSheets: async () => {
        touched.push("openSheets");
        return trap("sheets");
      },
      writeFile: async () => void touched.push("writeFile"),
      log: () => {},
    },
  };
}

const WRITES = new Set([
  "drive.createFolder",
  "drive.createSpreadsheet",
  "drive.upload",
  "sheets.batchUpdate",
  "sheets.writeCells",
  "sheets.addTab",
  "disk.writeFile",
]);

/**
 * The Settings rows tool-setup's own validation says are left to fill in, read the way `tool-setup --dry-run` reads
 * them: its run function over the same Drive, filling nothing.
 */
async function settingsLeft(ports: DemoSetupPorts, year: number): Promise<string[]> {
  const check = await runToolSetup(
    { drive: ports.drive, openSheets: ports.openSheets },
    {
      dryRun: true,
      production: false,
      folderName: "Finance tool",
      parentPath: [fillTemplate(PROGRAM.yearFolderTemplate, year, 1), PROGRAM.testDriveFolder!],
      fromConfig: null,
      knownId: null,
      driveRoot: PROGRAM,
    },
  );
  return check.settings.filter((p) => p.level === "error").map((p) => p.message);
}

/** The demo program's own settings, which demo:setup fills from the generator's demo values. */
const DEMO_SETTINGS = SETTINGS.filter((s) => s.key in DEMO_DETAILS || s.key === "blankForm").map((s) => s.name);

/** A Settings tab's Value by setting name. */
function settingValue(sheet: FakeSheets, name: string): string | undefined {
  return sheet.tab("Settings").grid.find((r) => r[0]?.text === name)?.[1]?.text;
}

/**
 * The demo world as the first demo:setup left it, before it filled the demo program's own settings: no Bank
 * statements folder, no blank form, and those Values blank.
 */
function asFirstVersionLeftIt(drive: FakeInboxDrive, toolId: string): void {
  drive.folders = drive.folders.filter((f) => f.name !== DEMO_DETAILS.bankStatementsFolder);
  drive.files = drive.files.filter((f) => f.name !== DEMO_BLANK_FORM_NAME);
  for (const row of drive.spreadsheets.sheet(toolId).tab("Settings").grid) {
    if (DEMO_SETTINGS.includes(row[0]?.text ?? "")) row[1] = EMPTY_CELL;
  }
}

/** A month tab's rows as text, header included. */
function monthTexts(sheet: FakeSheets): Record<string, string[][]> {
  return Object.fromEntries(
    sheet.tabs.filter((t) => parseMonthTab(t.title)).map((t) => [t.title, t.grid.map((r) => r.map((c) => c.text))]),
  );
}

describe("runDemoSetup refuses before any Google call", () => {
  it("in shared-drive mode: it never writes into a shared drive", async () => {
    const { ports, touched } = untouchable();
    const { run } = setUp();

    await expect(run({ program: SHARED_PROGRAM }, ports)).rejects.toThrow(/only in My Drive mode/);
    expect(touched).toEqual([]);
  });

  it("with --production, in either mode", async () => {
    const { ports, touched } = untouchable();
    const { run } = setUp();

    await expect(run({ production: true }, ports)).rejects.toThrow(/--production/);
    await expect(run({ program: SHARED_PROGRAM, production: true }, ports)).rejects.toThrow(/--production/);
    expect(touched).toEqual([]);
  });
});

describe("runDemoSetup in My Drive mode, on the fakes", () => {
  it("makes the year folder, the test folder, the month folders and the receipts inbox under the drive's root", async () => {
    const { drive, run, folder } = setUp();
    const data = await generateDemoData({ seed: 1 });

    await run();

    const year = folder(drive.driveId, `${data.config.year} Demo Finances`)!;
    const test = folder(year.id, "Check")!;
    expect(test).toBeDefined();
    const months = data.config.months.map((m) =>
      folder(test.id, fillTemplate(PROGRAM.monthFolderTemplate, data.config.year, m)),
    );
    expect(months.every((m) => m !== undefined)).toBe(true);
    expect(folder(test.id, "Receipts inbox")).toBeDefined();
  });

  it("makes the finance sheet at the root, with the sandbox's starting tabs, and imports the bank export into it", async () => {
    const { drive, run } = setUp();
    const data = await generateDemoData({ seed: 1 });

    const result = await run();

    const file = drive.files.find((f) => f.folderId === drive.driveId && f.mimeType === SHEET_MIME)!;
    expect(file.name).toBe("Demo finances (test copy)");
    expect(result.financeSheet).toEqual({ name: file.name, id: file.id });
    const sheet = drive.spreadsheets.sheet(file.id);
    for (const tab of data.sheet.tabs) expect(sheet.titles()).toContain(tab.title);
    expect(result.imported).toBeGreaterThan(0);
    const importedRows = Object.values(monthTexts(sheet)).reduce((n, rows) => n + rows.length - 1, 0);
    expect(importedRows).toBe(result.imported);
  });

  it("sets up the tool spreadsheet through tool-setup, in the test folder, with the finance sheet in its list", async () => {
    const { drive, run, folder } = setUp();
    const data = await generateDemoData({ seed: 1 });

    const result = await run();

    const test = folder(folder(drive.driveId, `${data.config.year} Demo Finances`)!.id, "Check")!;
    const tool = folder(test.id, "Finance tool (test copy)")!;
    const file = drive.files.find((f) => f.folderId === tool.id)!;
    expect(result.toolSpreadsheet).toEqual({ name: file.name, id: file.id });
    expect(readFinanceSheets(drive.spreadsheets.sheet(file.id).tab("Finance sheets").grid)).toEqual({
      ok: true,
      list: [{ year: data.config.year, spreadsheetId: result.financeSheet.id, finishedOn: null }],
    });
  });

  it("uploads the sandbox's scans and record: inbox scans and the record to the inbox, batch scans to the folder above", async () => {
    const { drive, run, folder } = setUp();
    const data = await generateDemoData({ seed: 1 });

    await run();

    const test = folder(folder(drive.driveId, `${data.config.year} Demo Finances`)!.id, "Check")!;
    const inbox = folder(test.id, "Receipts inbox")!;
    const held = (folderId: string) =>
      drive.files
        .filter((f) => f.folderId === folderId && f.mimeType === "application/pdf")
        .map((f) => [f.name, f.md5Checksum]);
    const want = (files: { name: string; md5: string }[]) => files.map((f) => [f.name, f.md5]);
    expect(held(inbox.id)).toEqual(want([...data.scans.filter((s) => s.folder === "inbox"), ...data.records]));
    expect(held(test.id)).toEqual(want(data.scans.filter((s) => s.folder === "inbox-parent")));
  });

  it("keeps the bank export it imported as a local file, and prints the IDs for config.json", async () => {
    const { disk, run } = setUp();
    const data = await generateDemoData({ seed: 1 });

    const result = await run();

    // The bank's export starts with a byte order mark; the file keeps it.
    const kept = new TextDecoder("utf-8", { ignoreBOM: true }).decode(
      await disk.readFile(join(LOCAL, data.bank.fileName)),
    );
    expect(kept).toBe(data.bank.text);
    expect(result.config).toEqual({
      myDriveFolderName: "Made-up demo folder",
      testSpreadsheetId: result.financeSheet.id,
      testToolSpreadsheetId: result.toolSpreadsheet.id,
      testDriveFolder: "Check",
      vendorName: data.config.vendorName,
      matchWindowDays: data.config.matchWindowDays,
      personalCards: data.config.personalCards,
    });
  });

  it("refuses a second run, writing nothing, because the year folder is there", async () => {
    const { drive, run } = setUp();
    await run();
    const before = { folders: drive.folders.length, files: drive.files.length };

    await expect(run()).rejects.toThrow(/already holds/);
    expect({ folders: drive.folders.length, files: drive.files.length }).toEqual(before);
  });

  it("refuses when the root holds a finance sheet, even with no year folder", async () => {
    const { drive, run } = setUp();
    await drive.createSpreadsheet(drive.driveId, "Demo finances (test copy)");

    await expect(run()).rejects.toThrow(/already holds/);
    expect(drive.folders).toEqual([]);
  });
});

describe("runDemoSetup --dry-run", () => {
  it("makes no write call, and says what it would make", async () => {
    const { ports: real } = setUp();
    const { ports, calls } = recording(real);
    const data = await generateDemoData({ seed: 1 });

    const result = await runDemoSetup(ports, {
      production: false,
      dryRun: true,
      seed: 1,
      program: PROGRAM,
      localDir: LOCAL,
    });

    expect(calls.filter((c) => WRITES.has(c))).toEqual([]);
    expect(calls.length).toBeGreaterThan(0);
    expect(result.financeSheet.id).toBeNull();
    expect(result.toolSpreadsheet.id).toBeNull();
    expect(result.imported).toBeNull();
    expect(result.uploads.map((u) => u.name)).toEqual([...data.scans, ...data.records].map((f) => f.name));
    // Each month, the inbox and the Bank statements folder.
    expect(result.folders.length).toBe(data.config.months.length + 2);
    expect(result.blankForm).toEqual({ name: DEMO_BLANK_FORM_NAME, id: null });
  });

  it("still refuses when the year folder is there", async () => {
    const { run } = setUp();
    await run();

    await expect(run({ dryRun: true })).rejects.toThrow(/already holds/);
  });
});

describe("the same seed gives the same demo world", () => {
  it("as the sandbox's own: the month tabs its loader and import make, and its file names", async () => {
    const { drive, run } = setUp();
    const data = await generateDemoData({ seed: 1 });
    const sandbox = new FakeSheets();
    await loadSheet(sandbox, data.sheet);
    await runImport(
      { sheets: sandbox, log: () => {} },
      {
        fileName: data.bank.fileName,
        text: data.bank.text,
        aliases: data.aliases,
        program: { ...PROGRAM, vendorName: data.config.vendorName },
        start: null,
        dryRun: false,
        target: { id: "sandbox-sheet", isProduction: false, label: "sandbox" },
        now: new Date(data.config.now),
      },
    );

    const result = await run();

    const made = drive.spreadsheets.sheet(result.financeSheet.id!);
    expect(made.titles()).toEqual(sandbox.titles());
    expect(monthTexts(made)).toEqual(monthTexts(sandbox));
    expect(made.tab("Import ledger").grid.map((r) => r.map((c) => c.text))).toEqual(
      sandbox.tab("Import ledger").grid.map((r) => r.map((c) => c.text)),
    );
    // The blank form first, at the root, for the Blank form setting; then the sandbox's scans and record.
    expect(drive.uploads.map((u) => u.name)).toEqual([
      DEMO_BLANK_FORM_NAME,
      ...[...data.scans, ...data.records].map((f) => f.name),
    ]);
  });

  it("twice over, and another seed gives another", async () => {
    const one = setUp();
    const two = setUp();
    const other = setUp();

    const a = await one.run();
    const b = await two.run();
    const c = await other.run({ seed: 2 });

    const texts = (s: ReturnType<typeof setUp>, id: string | null) => monthTexts(s.drive.spreadsheets.sheet(id!));
    expect(texts(two, b.financeSheet.id)).toEqual(texts(one, a.financeSheet.id));
    expect(two.drive.uploads.map((u) => u.name)).toEqual(one.drive.uploads.map((u) => u.name));
    expect(texts(other, c.financeSheet.id)).not.toEqual(texts(one, a.financeSheet.id));
  });
});

describe("every value comes from the sandbox's generator", () => {
  it("the bank export's IBANs are all made up (DE00)", async () => {
    const { disk, run } = setUp();
    const data = await generateDemoData({ seed: 1 });

    await run();

    const text = new TextDecoder().decode(await disk.readFile(join(LOCAL, data.bank.fileName)));
    const ibans = text.match(/\bDE\d{20}\b/g) ?? [];
    expect(ibans.length).toBeGreaterThan(0);
    expect(ibans.every((iban) => iban.startsWith("DE00"))).toBe(true);
  });

  it("no file of demo:setup reads a test fixture, the alias file or anything under downloads", () => {
    const dir = join(import.meta.dirname, "../scripts/demo-setup");
    for (const name of readdirSync(dir)) {
      const source = readFileSync(join(dir, name), "utf8");
      expect(source, name).not.toMatch(/fixtures|vendorAliasesFile|parseAliasTable|downloads/);
    }
  });

  it("the demo program's own settings are made up, and support's email is on a reserved domain", () => {
    expect(DEMO_SETTINGS).toHaveLength(8);
    expect(DEMO_DETAILS.supportEmail).toMatch(/@example\.(com|org|net)$/);
    expect(Object.values(DEMO_DETAILS).join(" ")).toMatch(/demo/i);
  });
});

describe("runDemoSetup fills every Settings row", () => {
  it("a fresh run leaves none for tool-setup's own validation to ask for", async () => {
    const { ports, run } = setUp();
    const data = await generateDemoData({ seed: 1 });

    await run();

    expect(await settingsLeft(ports, data.config.year)).toEqual([]);
  });

  it("with the generator's demo values: the Bank statements folder it makes, and the blank form it uploads at the root", async () => {
    const { drive, run, folder } = setUp();
    const data = await generateDemoData({ seed: 1 });
    const form = await demoBlankForm();

    const result = await run();

    const test = folder(folder(drive.driveId, `${data.config.year} Demo Finances`)!.id, "Check")!;
    expect(folder(test.id, DEMO_DETAILS.bankStatementsFolder)).toBeDefined();
    expect(result.folders).toContainEqual([`${data.config.year} Demo Finances`, "Check", "Bank statements"]);
    const uploaded = drive.files.find((f) => f.folderId === drive.driveId && f.name === DEMO_BLANK_FORM_NAME)!;
    expect(uploaded.md5Checksum).toBe(form.md5);
    expect(result.blankForm).toEqual({ name: DEMO_BLANK_FORM_NAME, id: uploaded.id });

    const tool = drive.spreadsheets.sheet(result.toolSpreadsheet.id!);
    expect(settingValue(tool, "Program name")).toBe(DEMO_DETAILS.programName);
    expect(settingValue(tool, "Legal name")).toBe(DEMO_DETAILS.legalName);
    expect(settingValue(tool, "Bank statements folder")).toBe(DEMO_DETAILS.bankStatementsFolder);
    expect(settingValue(tool, "Signer")).toBe(DEMO_DETAILS.signer);
    expect(settingValue(tool, "Blank form")).toBe(uploaded.id);
    expect(settingValue(tool, "Support name")).toBe(DEMO_DETAILS.supportName);
    expect(settingValue(tool, "Support email")).toBe(DEMO_DETAILS.supportEmail);
  });

  it("the blank form is the same bytes every time, and says it is demo data", async () => {
    const a = await demoBlankForm();
    const b = await demoBlankForm();

    expect(b.md5).toBe(a.md5);
    expect(a.name).toBe(DEMO_BLANK_FORM_NAME);
    const pdf = await PDFDocument.load(a.bytes, { updateMetadata: false });
    expect(pdf.getProducer()).toBe("acu-intl-books sandbox demo data");
    expect(pdf.getTitle()).toMatch(/demo/i);
  });
});

describe("runDemoSettingsUpdate brings an existing demo world's Settings up to date", () => {
  const update = (ports: DemoSetupPorts, opts: Partial<DemoSetupOptions> = {}) =>
    runDemoSettingsUpdate(ports, {
      production: false,
      dryRun: false,
      seed: 1,
      program: PROGRAM,
      localDir: LOCAL,
      ...opts,
    });

  it("refuses before any Google call in shared-drive mode and with --production", async () => {
    const { ports, touched } = untouchable();

    await expect(update(ports, { program: SHARED_PROGRAM })).rejects.toThrow(/only in My Drive mode/);
    await expect(update(ports, { production: true })).rejects.toThrow(/--production/);
    await expect(update(ports, { program: SHARED_PROGRAM, production: true })).rejects.toThrow(/--production/);
    expect(touched).toEqual([]);
  });

  it("refuses a folder that holds no demo world, writing nothing", async () => {
    const { ports: real, drive } = setUp();
    const { ports, calls } = recording(real);

    await expect(update(ports)).rejects.toThrow(/no demo world/);
    expect(calls.filter((c) => WRITES.has(c))).toEqual([]);
    expect(drive.folders).toEqual([]);
  });

  it("fills the empty rows the first demo:setup left, making the Bank statements folder and uploading the blank form", async () => {
    const { ports, run, drive, folder } = setUp();
    const data = await generateDemoData({ seed: 1 });
    const made = await run();
    asFirstVersionLeftIt(drive, made.toolSpreadsheet.id!);
    expect((await settingsLeft(ports, data.config.year)).length).toBe(8);

    const result = await update(ports);

    expect(result.valuesFilled).toEqual(DEMO_SETTINGS);
    expect(result.settingsLeft).toEqual([]);
    expect(await settingsLeft(ports, data.config.year)).toEqual([]);
    const test = folder(folder(drive.driveId, `${data.config.year} Demo Finances`)!.id, "Check")!;
    expect(folder(test.id, "Bank statements")).toBeDefined();
    expect(result.foldersMade).toEqual([[`${data.config.year} Demo Finances`, "Check", "Bank statements"]]);
    const form = drive.files.find((f) => f.folderId === drive.driveId && f.name === DEMO_BLANK_FORM_NAME)!;
    expect(result.blankForm).toEqual({ name: DEMO_BLANK_FORM_NAME, id: form.id, uploaded: true });
    expect(settingValue(drive.spreadsheets.sheet(made.toolSpreadsheet.id!), "Blank form")).toBe(form.id);
  });

  it("never writes over a filled row", async () => {
    const { ports, run, drive } = setUp();
    const made = await run();
    asFirstVersionLeftIt(drive, made.toolSpreadsheet.id!);
    const tool = drive.spreadsheets.sheet(made.toolSpreadsheet.id!);
    const signer = tool.tab("Settings").grid.find((r) => r[0]?.text === "Signer")!;
    signer[1] = { ...EMPTY_CELL, text: "Someone the admin typed" };

    const result = await update(ports);

    expect(settingValue(tool, "Signer")).toBe("Someone the admin typed");
    expect(result.valuesFilled).toEqual(DEMO_SETTINGS.filter((n) => n !== "Signer"));
  });

  it("uploads no blank form when the Blank form row is filled already, even with no demo form at the root", async () => {
    const { ports: real, run, drive } = setUp();
    const made = await run();
    // The admin keeps the form elsewhere: the Blank form row holds another file's ID, and the demo form is gone.
    drive.files = drive.files.filter((f) => f.name !== DEMO_BLANK_FORM_NAME);
    const tool = drive.spreadsheets.sheet(made.toolSpreadsheet.id!);
    const formRow = tool.tab("Settings").grid.find((r) => r[0]?.text === "Blank form")!;
    formRow[1] = { ...EMPTY_CELL, text: "admins-own-form-id" };
    const filesBefore = drive.files.length;
    const { ports, calls } = recording(real);

    const result = await update(ports);

    expect(calls.filter((c) => WRITES.has(c))).toEqual([]);
    expect(drive.files.length).toBe(filesBefore);
    expect(result.valuesFilled).toEqual([]);
    expect(result.blankForm).toBeNull();
    expect(settingValue(tool, "Blank form")).toBe("admins-own-form-id");
  });

  it("fills the Categories tab of a world made before demo:setup did, and nothing else", async () => {
    const { ports: real, run, drive } = setUp();
    const made = await run();
    const categories = drive.spreadsheets.sheet(made.toolSpreadsheet.id!).tab("Categories");
    const filled = structuredClone(categories.grid);
    expect(filled.length).toBeGreaterThan(1);
    categories.grid = [filled[0]!];
    const { ports, calls } = recording(real);

    const result = await update(ports);

    expect(categories.grid.map((r) => r.map((c) => c.text))).toEqual(filled.map((r) => r.map((c) => c.text)));
    expect(result.categoriesAdded).toEqual(filled.slice(1).map((r) => r[0]!.text));
    expect(result.valuesFilled).toEqual([]);
    expect(calls.filter((c) => WRITES.has(c) && c !== "sheets.writeCells")).toEqual([]);
  });

  it("is a no-op the second time: no write call at all", async () => {
    const { ports: real, run, drive } = setUp();
    const made = await run();
    asFirstVersionLeftIt(drive, made.toolSpreadsheet.id!);
    await update(real);
    const { ports, calls } = recording(real);

    const result = await update(ports);

    expect(calls.filter((c) => WRITES.has(c))).toEqual([]);
    expect(result.valuesFilled).toEqual([]);
    expect(result.foldersMade).toEqual([]);
    expect(result.blankForm).toBeNull();
    expect(result.settingsLeft).toEqual([]);
  });

  it("is a no-op on a world a fresh run made", async () => {
    const { ports: real, run } = setUp();
    await run();
    const { ports, calls } = recording(real);

    const result = await update(ports);

    expect(calls.filter((c) => WRITES.has(c))).toEqual([]);
    expect(result.valuesFilled).toEqual([]);
  });

  it("--dry-run makes no write call, and says what it would fill", async () => {
    const { ports: real, run, drive } = setUp();
    const made = await run();
    asFirstVersionLeftIt(drive, made.toolSpreadsheet.id!);
    const { ports, calls } = recording(real);

    const result = await update(ports, { dryRun: true });

    expect(calls.filter((c) => WRITES.has(c))).toEqual([]);
    expect(result.valuesFilled).toEqual(DEMO_SETTINGS);
    expect(result.settingsLeft).toEqual([]);
    expect(result.foldersMade).toEqual([[expect.any(String), "Check", "Bank statements"]]);
    expect(result.blankForm).toEqual({ name: DEMO_BLANK_FORM_NAME, id: null, uploaded: true });
  });
});
