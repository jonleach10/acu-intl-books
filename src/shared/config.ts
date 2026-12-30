import { readFileSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { type CalendarDate, MONTH_NAMES } from "./dates";
import { PlainError } from "./plain-error";

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

export const PATHS = {
  config: join(REPO_ROOT, "config.json"),
  oauthClient: join(REPO_ROOT, ".secrets/oauth-client.json"),
  googleToken: join(REPO_ROOT, ".secrets/google-token.json"),
  /** Support's own Amazon profile, for ports that are given none. The app never opens it. */
  amazonProfile: join(REPO_ROOT, ".profiles/amazon"),
  /** The app's own profile on this Mac: the admin signs it in from the app. */
  appAmazonProfile: join(REPO_ROOT, ".profiles/amazon-app"),
  downloads: join(REPO_ROOT, "downloads"),
  /** Under npm run app, the reports the admin sent, and their errors' text. */
  problemReports: join(REPO_ROOT, "problem-reports"),
  /** Under npm run app, the picture of the signature on a Missing Receipt Form. The command line's spec names its own. */
  signature: join(REPO_ROOT, ".secrets/signature.png"),
} as const;

export interface Config {
  /** Production spreadsheet. */
  spreadsheetId: string;
  /** Copy used during development; tools target it unless --production is passed. */
  testSpreadsheetId: string | null;
  /**
   * The program's other finance sheets, such as another year's. They are production too (isProductionSheet): no tool
   * picks one by itself, and every check that protects production's sheet protects them. Empty when absent.
   */
  otherSpreadsheetIds: readonly string[];
  /** The shared drive the program's folders are in, found by exact name. Empty in My Drive mode. */
  sharedDriveName: string;
  /**
   * My Drive mode, for the demo world only (the demo environment, and a rehearsal of the installed app): a
   * folder at the top of the signed-in account's My Drive, found by exact name, stands in for the shared drive. Absent
   * in shared-drive mode, which production uses.
   * A config sets this or `sharedDriveName`, never both; with it, `--production` is refused (checkProductionAllowed).
   */
  myDriveFolderName?: string;
  /**
   * Folder inside each year folder that stands in for it during development: month folders are
   * created inside it. Tools use it unless --production is passed.
   */
  testDriveFolder: string | null;
  /** Folder under the shared drive root, e.g. "{year} Demo Finances". */
  yearFolderTemplate: string;
  /** Month folder under the year folder, e.g. "({n}) {month} {year} Receipts". */
  monthFolderTemplate: string;
  vendorName: string;
  /** A charge may be dated 0..matchWindowDays before the bank row. */
  matchWindowDays: number;
  /** Absolute path; "~" is expanded on load. */
  reportsDir: string;
  /** Absolute path of the vendor alias file for the bank import; relative paths resolve against the repo root. */
  vendorAliasesFile: string;
  /** Folder beside the month folders where scans wait to be filed (receipts-inbox). */
  receiptsInboxFolder: string;
  /** Last four digits of personal cards: their receipts file only on an exact match (receipts-inbox). */
  personalCards: string[];
  /** Production's tool spreadsheet (ADR 0001): Settings and tool state. Null until set up. */
  toolSpreadsheetId: string | null;
  /** The test copy's tool spreadsheet; used unless --production is passed. Null until set up. */
  testToolSpreadsheetId: string | null;
  /** The program's legal name, which records and forms name as their maker. Absent: none can be made (legal-name.ts). */
  legalName?: string;
}

export function loadConfig(path: string = PATHS.config): Config {
  if (!existsSync(path)) {
    throw new Error(`Missing ${path}. Copy config.example.json to config.json and fill in spreadsheetId.`);
  }
  return parseConfig(JSON.parse(readFileSync(path, "utf8")), path);
}

export function parseConfig(raw: unknown, source = "config"): Config {
  if (typeof raw !== "object" || raw === null) throw new Error(`${source}: expected a JSON object`);
  const r = raw as Record<string, unknown>;

  const str = (key: string): string => {
    const v = r[key];
    if (typeof v !== "string" || v.trim() === "") throw new Error(`${source}: "${key}" must be a non-empty string`);
    return v;
  };

  const matchWindowDays = r.matchWindowDays ?? 3;
  if (typeof matchWindowDays !== "number" || !Number.isInteger(matchWindowDays) || matchWindowDays < 0) {
    throw new Error(`${source}: "matchWindowDays" must be a non-negative integer`);
  }

  const spreadsheetId = str("spreadsheetId");
  if (spreadsheetId.startsWith("PASTE_"))
    throw new Error(`${source}: set "spreadsheetId" to the ID from the sheet URL`);

  const testSpreadsheetId = r.testSpreadsheetId ?? null;
  if (testSpreadsheetId !== null && (typeof testSpreadsheetId !== "string" || testSpreadsheetId.trim() === "")) {
    throw new Error(`${source}: "testSpreadsheetId" must be a non-empty string or absent`);
  }
  if (testSpreadsheetId === spreadsheetId) {
    throw new Error(`${source}: "testSpreadsheetId" must not be the production spreadsheet`);
  }

  const sharedDriveName = r.sharedDriveName === undefined ? null : str("sharedDriveName");
  const myDriveFolderName = r.myDriveFolderName === undefined ? null : str("myDriveFolderName");
  if (sharedDriveName !== null && myDriveFolderName !== null) {
    throw new Error(`${source}: set "sharedDriveName" or "myDriveFolderName", not both`);
  }
  if (sharedDriveName === null && myDriveFolderName === null) {
    throw new Error(
      `${source}: set "sharedDriveName" (the shared drive) or "myDriveFolderName" (a My Drive folder, for the demo environment only)`,
    );
  }

  // A blank one is none: only what makes a document or fills Settings needs it, and refuses by itself (legal-name.ts).
  const noLegalName = r.legalName === undefined || (typeof r.legalName === "string" && r.legalName.trim() === "");
  const legalName = noLegalName ? null : str("legalName");
  const yearFolderTemplate = str("yearFolderTemplate");
  const testDriveFolder = r.testDriveFolder ?? null;
  if (testDriveFolder !== null && (typeof testDriveFolder !== "string" || testDriveFolder.trim() === "")) {
    throw new Error(`${source}: "testDriveFolder" must be a non-empty string or absent`);
  }
  if (testDriveFolder !== null && templatePattern(yearFolderTemplate).test(testDriveFolder)) {
    throw new Error(`${source}: "testDriveFolder" must not be named like a real year folder`);
  }

  const vendorAliasesFile = r.vendorAliasesFile ?? "config/vendor-aliases.json";
  if (typeof vendorAliasesFile !== "string" || vendorAliasesFile.trim() === "") {
    throw new Error(`${source}: "vendorAliasesFile" must be a non-empty string or absent`);
  }

  const receiptsInboxFolder = r.receiptsInboxFolder ?? "Receipts inbox";
  if (typeof receiptsInboxFolder !== "string" || receiptsInboxFolder.trim() === "") {
    throw new Error(`${source}: "receiptsInboxFolder" must be a non-empty string or absent`);
  }

  const personalCards = r.personalCards ?? [];
  if (!Array.isArray(personalCards) || !personalCards.every((c) => typeof c === "string" && /^\d{4}$/.test(c))) {
    throw new Error(`${source}: "personalCards" must be a list of last four digits, like ["1111"], or absent`);
  }

  const optionalId = (key: string): string | null => {
    const v = r[key] ?? null;
    if (v !== null && (typeof v !== "string" || v.trim() === "")) {
      throw new Error(`${source}: "${key}" must be a non-empty string or absent`);
    }
    return v;
  };
  const toolSpreadsheetId = optionalId("toolSpreadsheetId");
  const testToolSpreadsheetId = optionalId("testToolSpreadsheetId");
  if (testToolSpreadsheetId !== null && testToolSpreadsheetId === toolSpreadsheetId) {
    throw new Error(`${source}: "testToolSpreadsheetId" must not be the production tool spreadsheet`);
  }
  for (const [key, id] of [
    ["toolSpreadsheetId", toolSpreadsheetId],
    ["testToolSpreadsheetId", testToolSpreadsheetId],
  ] as const) {
    if (id !== null && (id === spreadsheetId || id === testSpreadsheetId)) {
      throw new Error(`${source}: "${key}" must not be a finance sheet: the finance sheet holds no tool state`);
    }
  }

  // An entry that could never equal a sheet's ID, such as its link, would protect nothing, so it stops here.
  const otherSpreadsheetIds: unknown = r.otherSpreadsheetIds ?? [];
  if (!isListOfIds(otherSpreadsheetIds)) {
    throw new Error(
      `${source}: "otherSpreadsheetIds" must be a list of spreadsheet IDs, each the long ID in the sheet URL, or absent`,
    );
  }
  for (const [key, id] of [
    ["spreadsheetId", spreadsheetId],
    ["testSpreadsheetId", testSpreadsheetId],
    ["toolSpreadsheetId", toolSpreadsheetId],
    ["testToolSpreadsheetId", testToolSpreadsheetId],
  ] as const) {
    if (id !== null && otherSpreadsheetIds.includes(id)) {
      throw new Error(
        `${source}: "otherSpreadsheetIds" must not list "${key}": it is for the program's other finance sheets only`,
      );
    }
  }

  return {
    spreadsheetId,
    testSpreadsheetId,
    otherSpreadsheetIds,
    sharedDriveName: sharedDriveName ?? "",
    ...(myDriveFolderName === null ? {} : { myDriveFolderName }),
    testDriveFolder,
    yearFolderTemplate,
    monthFolderTemplate: str("monthFolderTemplate"),
    vendorName: str("vendorName"),
    matchWindowDays,
    reportsDir: expandHome(str("reportsDir")),
    vendorAliasesFile: resolve(REPO_ROOT, expandHome(vendorAliasesFile)),
    receiptsInboxFolder,
    personalCards: personalCards as string[],
    toolSpreadsheetId,
    testToolSpreadsheetId,
    ...(legalName === null ? {} : { legalName }),
  };
}

/** A list of texts that are each written as a spreadsheet's ID: letters, digits, "-" and "_". */
function isListOfIds(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((id) => typeof id === "string" && /^[\w-]+$/.test(id));
}

export interface SpreadsheetTarget {
  id: string;
  isProduction: boolean;
  /** Set when it's production's, but another of the program's finance sheets than the one --production picks here. */
  otherSheet?: true;
  label: string;
}

/**
 * Whether a finance sheet is production's: the config's own, or another of the program's, such as another year's. The
 * one place that is asked, so a check can't know one and miss the other.
 */
export function isProductionSheet(config: Pick<Config, "spreadsheetId" | "otherSpreadsheetIds">, id: string): boolean {
  return id === config.spreadsheetId || config.otherSpreadsheetIds.includes(id);
}

/** Where the program's folders are, for messages: its shared drive, or in My Drive mode the folder in its place. */
export function drivePlace(config: Pick<Config, "sharedDriveName" | "myDriveFolderName">): string {
  return config.myDriveFolderName === undefined
    ? `the shared drive "${config.sharedDriveName}"`
    : `the My Drive folder "${config.myDriveFolderName}"`;
}

/**
 * Throws on --production in My Drive mode: that mode is for the demo environment only, which has no
 * production. resolveSpreadsheet and toolSpreadsheetFor call it, and every tool and the app call one of them before
 * any Google call; an entry point that opens Drive before either calls it itself.
 */
export function checkProductionAllowed(config: Config, production: boolean | undefined): void {
  if (!production || config.myDriveFolderName === undefined) return;
  throw new PlainError(
    'Refusing --production: config.json names "myDriveFolderName", a My Drive folder for the demo environment only, which has no production.',
  );
}

/**
 * Which spreadsheet a tool works on: the one named in `spreadsheet`, else production with
 * --production, else the test copy when one is configured, else production.
 */
export function resolveSpreadsheet(
  config: Config,
  opts: { spreadsheet?: string; production?: boolean },
): SpreadsheetTarget {
  checkProductionAllowed(config, opts.production);
  if (opts.spreadsheet && opts.production) throw new Error("Name a spreadsheet or use production, not both");
  const id =
    opts.spreadsheet ??
    (opts.production || !config.testSpreadsheetId ? config.spreadsheetId : config.testSpreadsheetId);
  if (id === config.spreadsheetId) return { id, isProduction: true, label: "PRODUCTION" };
  // The label goes into refusals and reports, so like production's it holds no ID.
  if (isProductionSheet(config, id)) {
    return { id, isProduction: true, otherSheet: true, label: "PRODUCTION (another finance sheet)" };
  }
  return { id, isProduction: false, label: `test copy ${id}` };
}

/**
 * Which tool spreadsheet a run reads its Settings and tool state from: production's with --production, else the
 * test copy's, so --production picks both production spreadsheets (ADR 0001). Unlike the finance sheet, there is
 * no fallback to production: without the chosen ID it refuses.
 */
export function resolveToolSpreadsheet(config: Config, opts: { production?: boolean }): SpreadsheetTarget {
  const target = toolSpreadsheetFor(config, opts);
  if (target !== null) return target;
  if (opts.production)
    throw new PlainError('No "toolSpreadsheetId" in config.json. Set up the tool spreadsheet first.');
  throw new PlainError(
    'No "testToolSpreadsheetId" in config.json. Set up the test copy\'s tool spreadsheet, or pass --production.',
  );
}

/**
 * The tool spreadsheet for the run's target, as `resolveToolSpreadsheet` picks it, or null when config.json names
 * none: a run on that target isn't logged.
 */
export function toolSpreadsheetFor(config: Config, opts: { production?: boolean }): SpreadsheetTarget | null {
  checkProductionAllowed(config, opts.production);
  if (opts.production) {
    return config.toolSpreadsheetId
      ? { id: config.toolSpreadsheetId, isProduction: true, label: "PRODUCTION tool spreadsheet" }
      : null;
  }
  return config.testToolSpreadsheetId
    ? {
        id: config.testToolSpreadsheetId,
        isProduction: false,
        label: `test tool spreadsheet ${config.testToolSpreadsheetId}`,
      }
    : null;
}

/**
 * What a refusal says to do for another of the program's finance sheets (`otherSheet`). Never to pass --production:
 * here that picks this config's own sheet, so the run would write to the wrong year.
 */
export const RUN_WHERE_ITS_OWN = 'Run it in the folder whose config.json has this sheet as "spreadsheetId".';

/** Throws when a live run would write to production without --production. A dry run only reads. */
export function checkLiveSpreadsheet(target: SpreadsheetTarget, opts: { dryRun: boolean; production: boolean }): void {
  if (opts.dryRun || opts.production || !target.isProduction) return;
  throw new Error(
    `Refusing to write to PRODUCTION without --production (target: ${target.label}). ` +
      (target.otherSheet ? RUN_WHERE_ITS_OWN : "Add testSpreadsheetId to config.json or pass --production."),
  );
}

/**
 * Throws when a live run would change Gmail without --production. Gmail has no test copy: the signed-in mailbox
 * is production's, so only --production may change it. A dry run only reads.
 */
export function checkLiveGmail(opts: { dryRun: boolean; production: boolean }): void {
  if (opts.dryRun || opts.production) return;
  throw new Error(
    "Refusing to change Gmail without --production: Gmail has no test copy, so a live run changes production's mailbox. " +
      "Add --dry-run to see what would change, or pass --production.",
  );
}

export interface DriveTarget {
  /** Folder between the year folder and the month folders; null for the real folders. */
  testFolder: string | null;
  isProduction: boolean;
  label: string;
}

/**
 * Where receipts go: the real year folders with --production, else the test folder. Unlike the
 * spreadsheet, there is no fallback to production: without a test folder it refuses.
 */
export function resolveDriveTarget(config: Config, opts: { production?: boolean }): DriveTarget {
  if (opts.production) return { testFolder: null, isProduction: true, label: "PRODUCTION" };
  if (!config.testDriveFolder) {
    throw new PlainError('No "testDriveFolder" in config.json. Set one, or pass --production to use the real folders.');
  }
  return { testFolder: config.testDriveFolder, isProduction: false, label: `test folder ${config.testDriveFolder}` };
}

/**
 * Folder names from the shared drive root to a month's receipts folder. Everything stays inside the
 * year folder: the test folder sits there too, e.g. "2026 Demo Finances / <test> / (7) July …".
 */
export function monthFolderPath(config: Config, target: DriveTarget, year: number, month: number): string[] {
  return [
    fillTemplate(config.yearFolderTemplate, year, month),
    ...(target.testFolder ? [target.testFolder] : []),
    fillTemplate(config.monthFolderTemplate, year, month),
  ];
}

/**
 * Folder names from the shared drive root to the receipts inbox: beside the month folders, in the test folder too.
 * A nested inbox is written with slashes, e.g. "Demo scans/Pages".
 */
export function receiptsInboxPath(config: Config, target: DriveTarget, year: number): string[] {
  return [
    fillTemplate(config.yearFolderTemplate, year, 1),
    ...(target.testFolder ? [target.testFolder] : []),
    ...config.receiptsInboxFolder.split("/").map((name) => name.trim()),
  ];
}

/**
 * Folder names from the shared drive root to a year's Bank statements folder, `folder` in Settings: beside the month
 * folders, in the test folder too.
 */
export function bankStatementsPath(config: Config, target: DriveTarget, year: number, folder: string): string[] {
  return [...monthFolderPath(config, target, year, 1).slice(0, -1), folder];
}

/** The last month in which last year's inbox is still read: December's receipts are scanned until then. */
const LAST_YEAR_UNTIL_MONTH = 3;

/**
 * The years whose receipts inboxes a run reads, newest first: this year's, and last year's too from January to March
 * or while this year's isn't made yet. A year whose inbox doesn't exist is left out, so none may be left. Pure.
 */
export function inboxYears(today: CalendarDate, exists: (year: number) => boolean): number[] {
  const thisYear = exists(today.year) ? [today.year] : [];
  const readLast = today.month <= LAST_YEAR_UNTIL_MONTH || thisYear.length === 0;
  return readLast && exists(today.year - 1) ? [...thisYear, today.year - 1] : thisYear;
}

/** Fills {year}, {n} (month number) and {month} (English month name). */
export function fillTemplate(template: string, year: number, month: number): string {
  const name = MONTH_NAMES[month - 1];
  if (!name) throw new Error(`Month out of range: ${month}`);
  return template.replaceAll("{year}", String(year)).replaceAll("{n}", String(month)).replaceAll("{month}", name);
}

/** A template as a pattern any filled-in name matches, e.g. "{year} Demo Finances" → /^\d{4} Demo Finances$/. */
export function templatePattern(template: string): RegExp {
  const escaped = template.replace(/[.*+?^$()|[\]\\]/g, "\\$&");
  return new RegExp(
    `^${escaped.replaceAll("{year}", "\\d{4}").replaceAll("{n}", "\\d{1,2}").replaceAll("{month}", "[A-Za-z]+")}$`,
  );
}

function expandHome(p: string): string {
  return p === "~" || p.startsWith("~/") ? join(homedir(), p.slice(1)) : p;
}
