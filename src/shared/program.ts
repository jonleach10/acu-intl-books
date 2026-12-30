// The program as a value. A program is a part of the organisation with its own account, sheet and Drive
// (GLOSSARY.md). The run functions and the port factory take it as this value and never read global config, so
// the app can key Settings by program.
//
// Two places build it. The CLI keeps config.json until cutover: programFromConfig adds to it the values
// today's code has built in. The app reads the tool spreadsheet's Settings tab: programFromSettings
// (settings.ts). The tools still read only config.json's fields.

import { type Config, isProductionSheet, type SpreadsheetTarget, templatePattern } from "./config";
import { FINANCE_SHEETS_TAB, type FinanceSheet, type FinanceSheetsRead } from "./finance-sheets/list";
import { type DateFormat, type MoneyFormat, parseMoneyFormat } from "./program-format";
import type { SettingValues, SettingsRead } from "./settings";

/** What a program's Settings hold beyond config.json's fields. Null: not set, which only some settings allow. */
export interface ProgramDetails {
  /**
   * Its finance sheets, one a year, oldest first, finished ones too: the tool spreadsheet's Finance sheets tab. Null when
   * no list that can be used was read, and always from config.json. finance-sheets/open.ts opens them.
   */
  financeSheets: readonly FinanceSheet[] | null;
  /** For "Made by <program>". Null from config.json, which doesn't hold it. */
  programName: string | null;
  /** The legal entity that makes the program's labelled records. "" when nothing gave it: none can be made (legal-name.ts). */
  legalName: string;
  /** Folder in the year folder where copies of filed receipts go. */
  duplicatesFolder: string;
  /** Folder beside the receipts inbox for receipts paid with a personal card. */
  personalCardsFolder: string;
  /** Folder holding every imported bank export unchanged. Null from config.json: none yet. */
  bankStatementsFolder: string | null;
  /** The Gmail label emailed receipts wait under. */
  emailLabel: string;
  /** One of the import's bank format IDs, e.g. "commerzbank". */
  bankFormat: string;
  /** ISO 4217 code, e.g. "EUR". */
  currency: string;
  /** How screens show money. Storage stays integer cents. */
  moneyFormat: MoneyFormat;
  /** How screens show dates. Storage stays DD.MM.YYYY. */
  dateFormat: DateFormat;
  /** A receipt pays a bank row dated 0 to this many days after it. */
  receiptWindowAfterDays: number;
  /** An invoice pays a bank row dated from this many days before it… */
  invoiceWindowBeforeDays: number;
  /** …to this many days after it. */
  invoiceWindowAfterDays: number;
  /** Days a month waits for a receipt before it needs the admin. */
  waitForReceiptDays: number;
  /** Days it waits for the bank. */
  waitForBankDays: number;
  /** Days it waits for Claude's reading. */
  waitForClaudeDays: number;
  /** A Missing Receipt Form is offered for a payment up to this amount. Null from config.json: only Settings say it. */
  formLimitCents: number | null;
  /** Who signs the program's forms. Null from config.json. */
  signer: string | null;
  /** The attendee wording on a form; null for none. */
  attendeeTerms: string | null;
  /** The blank Missing Receipt Form's Drive file ID. Null from config.json. */
  blankForm: string | null;
  /** Who the admin calls. Null from config.json. */
  supportName: string | null;
  supportEmail: string | null;
  /** The Amazon store's host name, e.g. "www.amazon.de"; null when the program has no Amazon. */
  amazonStore: string | null;
  /** The Category Amazon rows get; null when the program has no Amazon. */
  amazonCategory: string | null;
  /** The Category of a cash withdrawal. */
  cashWithdrawalCategory: string;
}

/** One program's settings: config.json's fields (its sheets, Drive folders, Amazon vendor name, personal cards) and the rest of its Settings. */
export type Program = Readonly<Config> & Readonly<ProgramDetails>;

/** Who makes a document: "Example Program (Example Program GmbH)", or the legal name alone when no program name is set. */
export function madeByNames(program: Pick<Program, "programName" | "legalName">): string {
  return program.programName ? `${program.programName} (${program.legalName})` : program.legalName;
}

/** The values today's code has built in, for the program config.json describes. Each one is pinned against the code that has it (tests/program-format.test.ts). */
const CODE_VALUES: Readonly<ProgramDetails> = {
  financeSheets: null,
  programName: null,
  legalName: "", // Never built in: config.json or Settings give it.
  duplicatesFolder: "Duplicates",
  personalCardsFolder: "Personal cards",
  bankStatementsFolder: null,
  emailLabel: "To process",
  bankFormat: "commerzbank",
  currency: "EUR",
  moneyFormat: parseMoneyFormat("€1,234.56")!,
  dateFormat: "DD.MM.YYYY",
  receiptWindowAfterDays: 5,
  invoiceWindowBeforeDays: 7,
  invoiceWindowAfterDays: 60,
  waitForReceiptDays: 7,
  waitForBankDays: 5,
  waitForClaudeDays: 3,
  formLimitCents: null,
  signer: null,
  attendeeTerms: null,
  blankForm: null,
  supportName: null,
  supportEmail: null,
  amazonStore: "www.amazon.de",
  amazonCategory: "House Items",
  cashWithdrawalCategory: "CASH WITHDRAW",
};

/** The CLI's program until cutover: config.json as parseConfig read it, and the values today's code has built in. */
export function programFromConfig(config: Config): Program {
  return { ...config, ...CODE_VALUES, legalName: config.legalName ?? "" };
}

/**
 * The installed app's launch program: the tool spreadsheet the admin picked at first run, and nothing from
 * config.json, which the installed app never reads. The picked spreadsheet is the only tool spreadsheet this Mac knows,
 * so it stands for both production's and the test copy's: whose it is, its own Settings say, and
 * resolveToolSpreadsheet then gives it with the right `isProduction`. The rest comes from its Settings
 * (programFromSettings) or is absent in the installed app: no finance sheet before Settings are read, no reports folder
 * (the app writes no report files), no alias file and no Amazon store. Null: nothing
 * picked yet. `myDriveFolderName` is a rehearsal's demo folder, which is My Drive mode; a release gives none.
 */
export function launchFromDataFolder(toolSpreadsheetId: string | null, myDriveFolderName?: string): Program {
  return {
    spreadsheetId: "",
    testSpreadsheetId: null,
    otherSpreadsheetIds: [],
    sharedDriveName: "",
    ...(myDriveFolderName === undefined ? {} : { myDriveFolderName }),
    testDriveFolder: null,
    yearFolderTemplate: "",
    monthFolderTemplate: "",
    vendorName: "",
    matchWindowDays: 0,
    reportsDir: "",
    vendorAliasesFile: "",
    receiptsInboxFolder: "",
    personalCards: [],
    toolSpreadsheetId,
    testToolSpreadsheetId: toolSpreadsheetId,
    ...CODE_VALUES,
    amazonStore: null,
    amazonCategory: null,
  };
}

/**
 * Every error that stops a program being made from these Settings, each a sentence: readSettings' own, then the
 * checks of the Settings against whose they are (`tool`) and config.json. Empty when there are none.
 */
export function settingsErrors(read: SettingsRead, config: Config, tool: SpreadsheetTarget): string[] {
  const errors = read.problems.filter((p) => p.level === "error").map((p) => p.message);
  if (errors.length > 0) return errors;
  const v = read.values;
  if (tool.isProduction && v.testFolder) errors.push("Test folder must be blank in production's Settings.");
  if (!tool.isProduction && !v.testFolder) errors.push("Test folder must be filled in, in the test copy's Settings.");
  if (!tool.isProduction && v.testFolder && templatePattern(v.yearFolder!).test(v.testFolder)) {
    errors.push("Test folder must not be named like a real year folder.");
  }
  return errors;
}

/** The tool spreadsheet's Finance sheets tab as it was read; null when it has no such tab. */
export type ListRead = FinanceSheetsRead | null;

/**
 * Every error that stops the list of finance sheets being used, each a sentence that names the tab: its reader's own,
 * then the checks against whose list it is (`tool`) and config.json. None of them holds a sheet's ID.
 */
export function financeSheetsErrors(read: ListRead, config: Config, tool: SpreadsheetTarget): string[] {
  if (read === null) return [NO_FINANCE_SHEETS_TAB];
  // A row's sentence starts with the row alone; the tab's own name the tab.
  if (!read.ok) return read.problems.map((p) => (p.row === null ? p.message : `${FINANCE_SHEETS_TAB}: ${p.message}`));
  const toolIds = [tool.id, config.toolSpreadsheetId, config.testToolSpreadsheetId];
  // Finished years too: a list that names one wrong sheet isn't one to go by.
  return read.list.flatMap(({ year, spreadsheetId }) => {
    const names = `${FINANCE_SHEETS_TAB}: The row for ${year} names`;
    if (!tool.isProduction && isProductionSheet(config, spreadsheetId))
      return [`${names} production's finance sheet. The test copy's list must name test copies.`];
    // As parseConfig refuses for config.json (ADR 0001): the finance sheet's writes would go into the tool spreadsheet.
    if (toolIds.includes(spreadsheetId))
      return [`${names} a tool spreadsheet. Name the finance sheet, which holds no tool state.`];
    return [];
  });
}

export const NO_FINANCE_SHEETS_TAB = "The tool spreadsheet has no Finance sheets tab. Ask support to run tool-setup.";

/** Whether a sentence to fix is financeSheetsErrors' and not a setting's, by how each one starts. */
export function isAboutFinanceSheets(error: string): boolean {
  return [
    `${FINANCE_SHEETS_TAB}: `,
    `The ${FINANCE_SHEETS_TAB} tab `,
    "The tool spreadsheet has no Finance sheets tab",
  ].some((start) => error.startsWith(start));
}

/**
 * The app's program: a tool spreadsheet's Settings, read with readSettings, and its list of finance sheets. `tool` says
 * whose they are (resolveToolSpreadsheet): production's list names the finance sheets themselves, the test copy's names
 * test copies, and its Settings a Test folder. What only this Mac knows (the reports folder, the alias file, the tool
 * spreadsheet IDs, and production's finance sheets, to tell the test copy from them) comes from config.json until cutover.
 * Throws, naming every error, while either has one: a writing run refuses to start.
 */
export function programFromSettings(
  read: SettingsRead,
  config: Config,
  tool: SpreadsheetTarget,
  list: ListRead,
): Program {
  const errors = [...settingsErrors(read, config, tool), ...financeSheetsErrors(list, config, tool)];
  if (errors.length > 0 || !list?.ok) {
    throw new Error(`The ${tool.label}'s Settings need fixing:\n${errors.map((e) => `- ${e}`).join("\n")}`);
  }
  const s = read.values as SettingValues;
  return {
    ...config,
    financeSheets: list.list,
    // Blank only in My Drive mode, read so: the folder comes from config.json's myDriveFolderName, spread above.
    sharedDriveName: s.sharedDrive ?? "",
    testDriveFolder: tool.isProduction ? null : s.testFolder,
    yearFolderTemplate: s.yearFolder,
    monthFolderTemplate: s.monthFolder,
    // Empty when the program has no Amazon: check amazonStore first.
    vendorName: s.amazonStore ? s.amazonVendorName! : "",
    matchWindowDays: s.amazonMatchWindowDays,
    receiptsInboxFolder: s.receiptsInbox,
    personalCards: s.personalCards,
    programName: s.programName,
    legalName: s.legalName,
    duplicatesFolder: s.duplicatesFolder,
    personalCardsFolder: s.personalCardsFolder,
    bankStatementsFolder: s.bankStatementsFolder,
    emailLabel: s.emailLabel,
    bankFormat: s.bankFormat,
    currency: s.currency,
    moneyFormat: s.moneyFormat,
    dateFormat: s.dateFormat,
    receiptWindowAfterDays: s.receiptWindowAfterDays,
    invoiceWindowBeforeDays: s.invoiceWindowBeforeDays,
    invoiceWindowAfterDays: s.invoiceWindowAfterDays,
    waitForReceiptDays: s.waitForReceiptDays,
    waitForBankDays: s.waitForBankDays,
    waitForClaudeDays: s.waitForClaudeDays,
    formLimitCents: s.formLimitCents,
    signer: s.signer,
    attendeeTerms: s.attendeeTerms,
    blankForm: s.blankForm,
    supportName: s.supportName,
    supportEmail: s.supportEmail,
    amazonStore: s.amazonStore,
    amazonCategory: s.amazonStore ? s.amazonCategory : null,
    cashWithdrawalCategory: s.cashWithdrawalCategory,
  };
}
