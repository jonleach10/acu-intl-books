// demo:setup (#338): writes the sandbox's demo world for one seed to a Drive and a new finance sheet, for the demo
// environment: a test account's own My Drive folder (#337). It runs only in My Drive mode and never with
// --production, and refuses both before any port call, so it can never write into the org's drive.
//
// Under the drive's root it makes the year folder, the test folder, the month folders the demo data covers, the
// receipts inbox and the Bank statements folder, from config.json's templates. At the root it uploads the demo blank
// form and makes the finance sheet with the sandbox's starting tabs (sheet.ts), then sets up the tool spreadsheet
// through tool-setup's run function, every Settings row filled, and imports the sandbox's bank export through the
// import's run function, so the sheet is filled the way production's is. Last it uploads the sandbox's scans and its
// record. It refuses a root that already holds a year folder or a finance sheet: starting again means a fresh folder,
// as the tools never delete. Every value comes from the sandbox's generator. A world made before demo:setup filled
// every Settings row is brought up to date by update.ts.

import { join } from "node:path";
import { DEMO_BLANK_FORM_NAME, DEMO_DETAILS, demoBlankForm } from "../../src/sandbox/demo-data/details";
import { generateDemoData } from "../../src/sandbox/demo-data/generate";
import type { DemoData, DemoFile } from "../../src/sandbox/demo-data/types";
import {
  fillTemplate,
  monthFolderPath,
  receiptsInboxPath,
  resolveDriveTarget,
  type SpreadsheetTarget,
} from "../../src/shared/config";
import type { SharedDrive } from "../../src/shared/google/drive";
import type { Sheets } from "../../src/shared/google/sheets";
import type { Program } from "../../src/shared/program";
import { settingValuesFrom } from "../../src/shared/settings";
import { runImport } from "../../src/tools/import-bank-statement/run";
import type { RulesSource } from "../../src/tools/tool-setup/rules";
import { runToolSetup, toolFolderName, toolSpreadsheetName } from "../../src/tools/tool-setup/run";
import { startingSheetRequests } from "./sheet";

export type DemoSetupDrive = Pick<
  SharedDrive,
  | "driveId"
  | "findFolder"
  | "createFolder"
  | "findSpreadsheet"
  | "createSpreadsheet"
  | "parentOf"
  | "listFiles"
  | "upload"
>;
export type DemoSetupSheets = Pick<
  Sheets,
  "listTabs" | "readCells" | "readValidation" | "writeCells" | "batchUpdate" | "addTab"
>;

export interface DemoSetupPorts {
  drive: DemoSetupDrive;
  openSheets: (spreadsheetId: string) => Promise<DemoSetupSheets>;
  /** Writes a local file, making its folder: Drive's upload reads a file from disk. */
  writeFile: (path: string, bytes: Uint8Array) => Promise<void>;
  log: (line: string) => void;
}

export interface DemoSetupOptions {
  production: boolean;
  dryRun: boolean;
  /** The sandbox's seed: a whole number from 0. */
  seed: number;
  /**
   * config.json's program: its folder templates, test folder and receipts inbox, and its `myDriveFolderName`, which
   * is My Drive mode (#337). The ports' Drive is the one realPorts opened from this same program.
   */
  program: Program;
  /** The local folder the bank export and the scans are written to before the import and the uploads. */
  localDir: string;
}

export interface DemoSetupResult {
  dryRun: boolean;
  seed: number;
  /** Folder paths from the root, made in order (a dry run: would make). */
  folders: string[][];
  /** The IDs are null in a dry run. */
  financeSheet: { name: string; id: string | null };
  toolSpreadsheet: { name: string; id: string | null };
  /** The demo blank form at the root, whose ID fills the Blank form setting. */
  blankForm: { name: string; id: string | null };
  /** Rows the import wrote; null in a dry run. */
  imported: number | null;
  uploads: { folder: string[]; name: string }[];
  /** The values for the demo environment's config.json. Its IDs are null in a dry run. */
  config: {
    /** My Drive mode's key, as config.json already has it: it names no shared drive. */
    myDriveFolderName: string;
    testSpreadsheetId: string | null;
    testToolSpreadsheetId: string | null;
    testDriveFolder: string;
    vendorName: string;
    matchWindowDays: number;
    personalCards: string[];
  };
}

/** The finance sheet's name, as the sandbox names its own. */
export const FINANCE_SHEET_NAME = "Demo finances (test copy)";
/** tool-setup's default Tool folder name. */
export const TOOL_FOLDER_NAME = "Finance tool";

/** One seed's demo world before any port call: the generator's data, and the names and paths it goes under. */
export interface DemoWorld {
  data: DemoData;
  /** config.json's program with the demo data's vendor, match window and cards, as the sandbox's tools see it. */
  demoProgram: Program;
  yearFolder: string;
  testFolder: string;
  inboxPath: string[];
  /** In the folder that holds the month folders, as sharing-check looks for it. */
  bankStatementsPath: string[];
}

export async function demoWorld(opts: Pick<DemoSetupOptions, "seed" | "program">): Promise<DemoWorld> {
  const target = resolveDriveTarget(opts.program, { production: false });
  const data = await generateDemoData({ seed: opts.seed });
  const { year } = data.config;
  const top = monthFolderPath(opts.program, target, year, 1).slice(0, -1);
  return {
    data,
    // The demo data's own vendor, match window and cards, so the tools treat its rows as the sandbox does.
    demoProgram: {
      ...opts.program,
      vendorName: data.config.vendorName,
      matchWindowDays: data.config.matchWindowDays,
      personalCards: data.config.personalCards,
    },
    yearFolder: fillTemplate(opts.program.yearFolderTemplate, year, 1),
    testFolder: target.testFolder!,
    inboxPath: receiptsInboxPath(opts.program, target, year),
    bankStatementsPath: [...top, DEMO_DETAILS.bankStatementsFolder],
  };
}

/**
 * Every Settings value for the demo world's tool spreadsheet, as tool-setup's --from-config writes them: config.json's
 * program with the demo data's values, the generator's made-up details for the settings config.json has no key for,
 * this finance sheet and this blank form.
 */
export function demoSettingValues(world: DemoWorld, financeId: string, blankFormId: string): Record<string, string> {
  return settingValuesFrom(
    { ...world.demoProgram, ...DEMO_DETAILS, blankForm: blankFormId, testSpreadsheetId: financeId },
    { isProduction: false },
  );
}

/**
 * The demo data's vendor rules, for the rule tabs: the rows its bank import uses, as the alias file has them.
 */
export function demoRules({ data }: DemoWorld): RulesSource {
  const now = new Date(data.config.now);
  return { table: data.aliases, today: { year: now.getFullYear(), month: now.getMonth() + 1, day: now.getDate() } };
}

/**
 * The demo blank form at the drive's root: the one there, else uploaded (a dry run: would be, with no ID). Its file is
 * written to `localDir` first, as Drive's upload reads from disk.
 */
export async function findOrUploadBlankForm(
  ports: Pick<DemoSetupPorts, "drive" | "writeFile" | "log">,
  opts: { localDir: string; dryRun: boolean },
): Promise<{ name: string; id: string | null; uploaded: boolean }> {
  const form = await demoBlankForm();
  const { drive } = ports;
  const there = (await drive.listFiles(drive.driveId)).find((f) => f.name === form.name);
  if (there) return { name: form.name, id: there.id, uploaded: false };
  if (opts.dryRun) return { name: form.name, id: null, uploaded: true };
  const localPath = join(opts.localDir, form.name);
  await ports.writeFile(localPath, form.bytes);
  const file = await drive.upload({ folderId: drive.driveId, name: form.name, localPath, mimeType: "application/pdf" });
  ports.log(`Uploaded ${form.name}`);
  return { name: form.name, id: file.id, uploaded: true };
}

/**
 * Throws unless demo:setup may run: My Drive mode (config.json names `myDriveFolderName`), and never --production.
 * Pure: it runs before any port call. Returns the My Drive folder's name.
 */
export function checkDemoSetupAllowed(opts: {
  program: Pick<Program, "myDriveFolderName">;
  production: boolean;
}): string {
  if (opts.production) {
    throw new Error("demo:setup never runs with --production: it writes only the demo environment");
  }
  const folder = opts.program.myDriveFolderName;
  if (folder === undefined) {
    throw new Error(
      'demo:setup runs only in My Drive mode ("myDriveFolderName" in config.json), so it never writes into a shared drive',
    );
  }
  return folder;
}

export async function runDemoSetup(ports: DemoSetupPorts, opts: DemoSetupOptions): Promise<DemoSetupResult> {
  const myDriveFolderName = checkDemoSetupAllowed(opts);
  const world = await demoWorld(opts);
  const { data, demoProgram, yearFolder, testFolder, inboxPath } = world;
  const target = resolveDriveTarget(opts.program, { production: false });
  const { year, months } = data.config;

  const { drive } = ports;
  const root = drive.driveId;
  const there = [
    (await drive.findFolder(root, yearFolder)) === null ? null : `the year folder "${yearFolder}"`,
    (await drive.findSpreadsheet(root, FINANCE_SHEET_NAME)) === null
      ? null
      : `the finance sheet "${FINANCE_SHEET_NAME}"`,
  ].filter((s) => s !== null);
  if (there.length > 0) {
    throw new Error(
      `The drive's root already holds ${there.join(" and ")}. demo:setup starts from an empty folder: use a fresh one, as the tools never delete.`,
    );
  }

  const folders = [
    ...months.map((month) => monthFolderPath(opts.program, target, year, month)),
    inboxPath,
    world.bankStatementsPath,
  ];
  const uploads = uploadsFor(data, inboxPath);
  const toolSheetName = toolSpreadsheetName(toolFolderName(TOOL_FOLDER_NAME, false));
  const result = (
    financeId: string | null,
    toolId: string | null,
    formId: string | null,
    imported: number | null,
  ): DemoSetupResult => ({
    dryRun: opts.dryRun,
    seed: opts.seed,
    folders,
    financeSheet: { name: FINANCE_SHEET_NAME, id: financeId },
    toolSpreadsheet: { name: toolSheetName, id: toolId },
    blankForm: { name: DEMO_BLANK_FORM_NAME, id: formId },
    imported,
    uploads: uploads.map(({ folder, file }) => ({ folder, name: file.name })),
    config: {
      myDriveFolderName,
      testSpreadsheetId: financeId,
      testToolSpreadsheetId: toolId,
      testDriveFolder: testFolder,
      vendorName: demoProgram.vendorName,
      matchWindowDays: demoProgram.matchWindowDays,
      personalCards: [...demoProgram.personalCards],
    },
  });
  if (opts.dryRun) return result(null, null, null, null);

  // The folders, each path walked from the root and made where it's missing, as resolveFolderPath with create does.
  const folderIds = new Map<string, string>();
  for (const path of folders) {
    const id = await makeFolderPath(drive, path);
    folderIds.set(path.join("/"), id);
    ports.log(`Folder: ${path.join(" / ")}`);
  }

  // The blank form, for the Blank form setting.
  const form = await findOrUploadBlankForm(ports, { localDir: opts.localDir, dryRun: false });

  // The finance sheet, with the sandbox's starting tabs.
  const financeId = await drive.createSpreadsheet(root, FINANCE_SHEET_NAME);
  const sheets = await ports.openSheets(financeId);
  await sheets.batchUpdate(startingSheetRequests(data.sheet, await sheets.listTabs()));
  ports.log(`Finance sheet: ${FINANCE_SHEET_NAME} (${data.sheet.tabs.length} tabs)`);
  const sheetTarget: SpreadsheetTarget = { id: financeId, isProduction: false, label: `demo sheet ${financeId}` };

  // The tool spreadsheet, as support's `tool-setup --from-config` makes it for the test copy, every setting filled.
  const withSheet: Program = { ...demoProgram, testSpreadsheetId: financeId };
  const setup = await runToolSetup(
    {
      drive,
      openSheets: ports.openSheets,
      categoriesFrom: { openFinanceSheet: () => ports.openSheets(financeId), program: withSheet },
      financeSheetFrom: { spreadsheetId: financeId, openFinanceSheet: () => ports.openSheets(financeId) },
      rulesFrom: demoRules(world),
    },
    {
      dryRun: false,
      production: false,
      folderName: TOOL_FOLDER_NAME,
      parentPath: [yearFolder, testFolder],
      fromConfig: demoSettingValues(world, financeId, form.id!),
      knownId: null,
      driveRoot: opts.program,
    },
  );
  if (setup.problems.length > 0) throw new Error(`tool-setup: ${setup.problems.join(" ")}`);
  // Every writing run refuses while a setting is wrong, so a demo world the check can't run in stops here.
  const unfilled = setup.settings.filter((p) => p.level === "error").map((p) => p.message);
  if (unfilled.length > 0) throw new Error(`The tool spreadsheet's Settings need fixing: ${unfilled.join(" ")}`);
  const toolId = setup.spreadsheet.id!;
  ports.log(`Tool spreadsheet: ${setup.spreadsheet.name}`);

  // The bank export, kept as a local file, then imported as the import's entry point imports it.
  await ports.writeFile(join(opts.localDir, data.bank.fileName), new TextEncoder().encode(data.bank.text));
  const imported = await runImport(
    { sheets, log: ports.log },
    {
      fileName: data.bank.fileName,
      text: data.bank.text,
      aliases: data.aliases,
      program: withSheet,
      start: null,
      dryRun: false,
      target: sheetTarget,
      now: new Date(data.config.now),
    },
  );
  if (imported.fatal) throw new Error(`The import stopped: ${imported.fatal}`);
  if (imported.problems.length > 0) throw new Error(`The import found problems: ${imported.problems.join(" ")}`);
  ports.log(`Imported ${imported.imported.length} rows`);

  // The scans and the record, each written locally, then uploaded.
  for (const { folder, file } of uploads) {
    const localPath = join(opts.localDir, "uploads", file.name);
    await ports.writeFile(localPath, file.bytes);
    await drive.upload({
      folderId: folderIds.get(folder.join("/")) ?? (await makeFolderPath(drive, folder)),
      name: file.name,
      localPath,
      mimeType: "application/pdf",
    });
    ports.log(`Uploaded ${file.name}`);
  }

  return result(financeId, toolId, form.id, imported.imported.length);
}

/** Each scan to the inbox, or a batch scan to the folder above it for `split`; the record to the inbox, as the sandbox loads them. */
function uploadsFor(data: DemoData, inboxPath: string[]): { folder: string[]; file: DemoFile }[] {
  const uploads = [
    ...data.scans.map((scan) => ({ folder: scan.folder === "inbox" ? inboxPath : inboxPath.slice(0, -1), file: scan })),
    ...data.records.map((record) => ({ folder: inboxPath, file: record })),
  ];
  const names = uploads.map((u) => u.file.name);
  const twice = names.filter((n, i) => names.indexOf(n) !== i);
  if (twice.length > 0) throw new Error(`The demo data names two files ${twice[0]}`);
  return uploads;
}

/** The folder at a path from the drive's root, making each missing one. */
export async function makeFolderPath(
  drive: Pick<DemoSetupDrive, "driveId" | "findFolder" | "createFolder">,
  path: readonly string[],
): Promise<string> {
  let parentId = drive.driveId;
  for (const name of path)
    parentId = (await drive.findFolder(parentId, name)) ?? (await drive.createFolder(parentId, name));
  return parentId;
}
