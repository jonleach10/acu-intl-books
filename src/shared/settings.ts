// The tool spreadsheet's Settings tab (ADR 0001): one program's settings, one row each, filled in once by
// support. Pure: the set-up step writes the rows below, and readSettings reads the tab back into values the
// program is made from (programFromSettings in program.ts).
//
// Three columns: Setting (matched by name, case and spaces ignored, never by row), Value (written as a person
// would, read by the setting's type) and What it is (one sentence for the person filling it in; ignored on read).
// A missing or unreadable setting is an error, and a writing run refuses to start while there is one. A
// setting this version doesn't know is a warning and is ignored, so an older CLI can read what a newer app wrote.

import { FORMATS } from "../tools/import-bank-statement/bank-format";
import { scrubBankIds } from "./bank-ids";
import type { SpreadsheetTarget } from "./config";
import { type CalendarDate, fromSheetsSerial, tryParseDate } from "./dates";
import { FIRST_ITEM_LABELS, ITEM_LABELS_SETTING, labelsIn } from "./items/labels";
import type { Program } from "./program";
import {
  DATE_FORMATS,
  type DateFormat,
  formatMoneyIn,
  type MoneyFormat,
  parseMoneyFormat,
  tryParseMoneyIn,
} from "./program-format";
import { ruleTextProblem } from "./rules/text-check";
import { type CellInfo, findHeader } from "./sheet-cells";

/** The tab's name in the tool spreadsheet. */
export const SETTINGS_TAB = "Settings";
export const SETTINGS_HEADERS = ["Setting", "Value", "What it is"] as const;
/** The setting the vendor rules end with: what a payment in gets when none of them decides it. */
export const OTHER_CREDITS_SETTING = "Other credits category";

/** The Categories tab: one row per Category, turned off and never deleted. */
export const CATEGORIES_TAB = "Categories";
export const CATEGORIES_HEADERS = ["Category", "Used for", "No receipt needed because", "Turned off on"] as const;

/** Every setting's value as read. Null: left blank, which only the settings that may stay blank allow. */
export interface SettingValues {
  programName: string;
  legalName: string;
  /** Null only in My Drive mode, where config.json's My Drive folder takes its place and it stays blank. */
  sharedDrive: string | null;
  yearFolder: string;
  monthFolder: string;
  /** Folder names separated by "/", with no spaces around them. */
  receiptsInbox: string;
  duplicatesFolder: string;
  personalCardsFolder: string;
  bankStatementsFolder: string;
  testFolder: string | null;
  emailLabel: string;
  bankFormat: string;
  /** Upper case. */
  currency: string;
  moneyFormat: MoneyFormat;
  dateFormat: DateFormat;
  receiptWindowAfterDays: number;
  invoiceWindowBeforeDays: number;
  invoiceWindowAfterDays: number;
  amazonMatchWindowDays: number;
  personalCards: string[];
  waitForReceiptDays: number;
  waitForBankDays: number;
  waitForClaudeDays: number;
  /** The labels an item can be given, in the setting's order. */
  itemLabels: string[];
  formLimitCents: number;
  signer: string;
  attendeeTerms: string | null;
  /** The blank form's Drive file ID. */
  blankForm: string;
  supportName: string;
  supportEmail: string;
  amazonStore: string | null;
  amazonVendorName: string | null;
  amazonCategory: string | null;
  cashWithdrawalCategory: string;
  otherCreditsCategory: string;
}

/** How a setting's Value is read. */
export type SettingKind =
  | "text"
  | "drive file"
  | "year template"
  | "month template"
  | "folder path"
  | "bank format"
  | "currency"
  | "money format"
  | "date format"
  | "days"
  | "cards"
  | "labels"
  | "money"
  | "email"
  | "host";

export interface SettingSpec {
  /** As column A shows it. */
  name: string;
  key: keyof SettingValues;
  kind: SettingKind;
  /**
   * True: needed; false: may stay blank; "with Amazon": needed when Amazon store is filled; "with a shared drive":
   * needed in shared-drive mode, and blank in My Drive mode, where config.json names the drive alone.
   */
  required: boolean | "with Amazon" | "with a shared drive";
  /** The sentence the set-up step writes in What it is. */
  what: string;
  /** The Value the set-up step gives a row it adds; blank when absent. A row that is there keeps its own, blank too. */
  startsAs?: string;
}

const spec = (
  name: string,
  key: keyof SettingValues,
  kind: SettingKind,
  required: SettingSpec["required"],
  what: string,
  startsAs?: string,
): SettingSpec => ({ name, key, kind, required, what, ...(startsAs === undefined ? {} : { startsAs }) });

/** Every setting, in the order the set-up step writes them. */
export const SETTINGS: readonly SettingSpec[] = [
  spec("Program name", "programName", "text", true, "The program's name, as its labelled records show it."),
  spec(
    "Legal name",
    "legalName",
    "text",
    true,
    "The legal entity that makes the program's labelled records and forms.",
  ),
  spec(
    "Shared drive",
    "sharedDrive",
    "text",
    "with a shared drive",
    "The shared drive that holds the receipts, by its exact name.",
  ),
  spec(
    "Year folder",
    "yearFolder",
    "year template",
    true,
    "The year folder's name, with {year} for the year, such as {year} Finances.",
  ),
  spec(
    "Month folder",
    "monthFolder",
    "month template",
    true,
    "A month folder's name, with {n} for the month's number, {month} for its English name and {year}.",
  ),
  spec(
    "Receipts inbox",
    "receiptsInbox",
    "folder path",
    true,
    "The folder in the year folder where scans wait to be filed; separate nested folders with /.",
  ),
  spec(
    "Duplicates folder",
    "duplicatesFolder",
    "text",
    true,
    "The folder in the year folder where copies of receipts already filed go.",
  ),
  spec(
    "Personal cards folder",
    "personalCardsFolder",
    "text",
    true,
    "The folder beside the receipts inbox for receipts paid with a personal card.",
  ),
  spec(
    "Bank statements folder",
    "bankStatementsFolder",
    "text",
    true,
    "The folder that keeps every imported bank export unchanged.",
  ),
  spec(
    "Test folder",
    "testFolder",
    "text",
    false,
    "On the test copy only: the folder in the year folder that holds its month folders and inbox. Blank in the finance sheet's settings.",
  ),
  spec("Email label", "emailLabel", "text", true, "The Gmail label emailed receipts wait under."),
  spec("Bank format", "bankFormat", "bank format", true, "The bank's export format, such as commerzbank."),
  spec("Currency", "currency", "currency", true, "The account's currency, as its three-letter code, such as EUR."),
  spec(
    "Money format",
    "moneyFormat",
    "money format",
    true,
    "The number 1234.56 written the way the finance sheet shows money, such as €1,234.56 or 1.234,56 €.",
  ),
  spec(
    "Date format",
    "dateFormat",
    "date format",
    true,
    "How screens show dates: DD.MM.YYYY, DD/MM/YYYY, MM/DD/YYYY or YYYY-MM-DD.",
  ),
  spec(
    "Receipt window (days after)",
    "receiptWindowAfterDays",
    "days",
    true,
    "A receipt matches a bank line dated from its own date to this many days later.",
  ),
  spec(
    "Invoice window (days before)",
    "invoiceWindowBeforeDays",
    "days",
    true,
    "An invoice matches a bank line dated up to this many days before it.",
  ),
  spec(
    "Invoice window (days after)",
    "invoiceWindowAfterDays",
    "days",
    true,
    "An invoice matches a bank line dated up to this many days after it.",
  ),
  spec(
    "Amazon match window (days)",
    "amazonMatchWindowDays",
    "days",
    true,
    "An Amazon charge may be dated up to this many days before its bank line.",
  ),
  spec(
    "Personal cards",
    "personalCards",
    "cards",
    false,
    "The last four digits of each personal card, separated by commas. Their receipts are never filed on a guess.",
  ),
  spec(
    "Wait for a receipt (days)",
    "waitForReceiptDays",
    "days",
    true,
    "Days a payment waits for its receipt before it needs you.",
  ),
  spec(
    "Wait for the bank (days)",
    "waitForBankDays",
    "days",
    true,
    "Days a receipt waits for its bank line before it needs you.",
  ),
  spec(
    "Wait for Claude (days)",
    "waitForClaudeDays",
    "days",
    true,
    "Days a scan waits to be read before it needs you.",
  ),
  spec(
    "Missing Receipt Form limit",
    "formLimitCents",
    "money",
    true,
    "The largest payment a Missing Receipt Form may stand in for, in the Money format.",
  ),
  spec("Signer", "signer", "text", true, "The person who signs the program's forms."),
  spec("Attendee terms", "attendeeTerms", "text", false, "The wording a form uses for who attended. Blank for none."),
  spec("Blank form", "blankForm", "drive file", true, "The blank Missing Receipt Form's link or Drive file ID."),
  spec("Support name", "supportName", "text", true, "Who to call for help with the tool."),
  spec("Support email", "supportEmail", "email", true, "Support's email address."),
  spec(
    "Amazon store",
    "amazonStore",
    "host",
    false,
    "The Amazon store's address, such as www.amazon.de. Blank when the program doesn't buy from Amazon.",
  ),
  spec(
    "Amazon vendor name",
    "amazonVendorName",
    "text",
    "with Amazon",
    "The Vendor the finance sheet gives Amazon's bank lines.",
  ),
  spec("Amazon category", "amazonCategory", "text", "with Amazon", "The Category Amazon purchases get."),
  spec("Cash withdrawal category", "cashWithdrawalCategory", "text", true, "The Category a cash withdrawal gets."),
  spec(
    OTHER_CREDITS_SETTING,
    "otherCreditsCategory",
    "text",
    true,
    "The Category a payment in gets when no vendor rule or credit rule gives it one.",
  ),
  spec(
    ITEM_LABELS_SETTING,
    "itemLabels",
    "labels",
    true,
    "The labels an item that needs attention can be given, separated by commas.",
    FIRST_ITEM_LABELS,
  ),
];

/** The Settings tab the set-up step adds: the header row, then each setting, its Value blank but for one that starts filled. */
export function settingsRows(): string[][] {
  return [[...SETTINGS_HEADERS], ...SETTINGS.map((s) => [s.name, s.startsAs ?? "", s.what])];
}

/**
 * Each setting's Value as a person would write it, from a program (the CLI's, from config.json), by setting name
 * in SETTINGS' order: what the set-up step's --from-config fills into blank Values. `tool` says whose Settings
 * they are: only the test copy's name a Test folder. "" where the program has no value. readSettings reads them back as
 * the same values.
 */
export function settingValuesFrom(
  program: Program,
  tool: Pick<SpreadsheetTarget, "isProduction">,
): Record<string, string> {
  const money = (cents: number): string => formatMoneyIn(program.moneyFormat, cents);
  const values: Record<keyof SettingValues, string | number | null> = {
    programName: program.programName,
    legalName: program.legalName,
    sharedDrive: program.sharedDriveName,
    yearFolder: program.yearFolderTemplate,
    monthFolder: program.monthFolderTemplate,
    receiptsInbox: program.receiptsInboxFolder,
    duplicatesFolder: program.duplicatesFolder,
    personalCardsFolder: program.personalCardsFolder,
    bankStatementsFolder: program.bankStatementsFolder,
    testFolder: tool.isProduction ? null : program.testDriveFolder,
    emailLabel: program.emailLabel,
    bankFormat: program.bankFormat,
    currency: program.currency,
    moneyFormat: money(123456),
    dateFormat: program.dateFormat,
    receiptWindowAfterDays: program.receiptWindowAfterDays,
    invoiceWindowBeforeDays: program.invoiceWindowBeforeDays,
    invoiceWindowAfterDays: program.invoiceWindowAfterDays,
    amazonMatchWindowDays: program.matchWindowDays,
    personalCards: program.personalCards.join(", "),
    waitForReceiptDays: program.waitForReceiptDays,
    waitForBankDays: program.waitForBankDays,
    waitForClaudeDays: program.waitForClaudeDays,
    // Never from a program: a row the set-up step adds starts with its own Value, and one left blank stays blank.
    itemLabels: null,
    // Never built in: a person fills it in.
    formLimitCents: program.formLimitCents === null ? null : money(program.formLimitCents),
    signer: program.signer,
    attendeeTerms: program.attendeeTerms,
    blankForm: program.blankForm,
    supportName: program.supportName,
    supportEmail: program.supportEmail,
    amazonStore: program.amazonStore,
    amazonVendorName: program.amazonStore ? program.vendorName : null,
    amazonCategory: program.amazonCategory,
    cashWithdrawalCategory: program.cashWithdrawalCategory,
    // Never from config.json: the rules import brings it from the alias file.
    otherCreditsCategory: null,
  };
  return Object.fromEntries(SETTINGS.map((s) => [s.name, String(values[s.key] ?? "")]));
}

/** Something wrong in the Settings tab. An error stops a writing run; a warning doesn't. */
export interface SettingsProblem {
  level: "error" | "warning";
  /** 1-based, as the sheet shows it; null when the setting has no row. */
  row: number | null;
  /** The setting's name; null for the tab as a whole. */
  setting: string | null;
  /** A sentence naming the row and the setting. */
  message: string;
}

export interface SettingsRead {
  /** Every setting that was read. A missing or unreadable one is absent, and has a problem. */
  values: Partial<SettingValues>;
  problems: SettingsProblem[];
}

const normalise = (s: string): string => s.trim().replace(/\s+/g, " ").toLowerCase();

/** Why the Shared drive setting must be blank in My Drive mode: as parseConfig refuses both keys, one place names it. */
const MY_DRIVE_CLEAR = "Clear its Value. config.json names a My Drive folder in its place.";

export interface ReadSettingsOptions {
  /** The bank formats a Bank format may name; the import's by default. */
  bankFormats?: readonly string[];
  /**
   * True when config.json names a My Drive folder: it takes the shared drive's place, so the Shared drive
   * setting must stay blank. config.json is the one place the mode and the folder are named.
   */
  myDriveMode?: boolean;
}

/** Reads the Settings tab's cells (as readCells returns them) into values. */
export function readSettings(cells: readonly (readonly CellInfo[])[], opts: ReadSettingsOptions = {}): SettingsRead {
  const bankFormats = opts.bankFormats ?? FORMATS.map((f) => f.id);
  const myDriveMode = opts.myDriveMode === true;
  const problems: SettingsProblem[] = [];
  const error = (row: number | null, setting: string | null, message: string): void =>
    void problems.push({ level: "error", row, setting, message });

  const text = cells.map((r) => r.map((c) => c.text));
  let header;
  try {
    header = findHeader(text, ["Setting", "Value"]);
  } catch {
    error(null, null, `The ${SETTINGS_TAB} tab has no header row with Setting and Value in its first 10 rows.`);
    return { values: {}, problems };
  }
  const keyCol = header.columns.Setting!;
  const valueCol = header.columns.Value!;

  // The rows by setting, refusing a setting that has two.
  const byName = new Map(SETTINGS.map((s) => [normalise(s.name), s]));
  const rows = new Map<SettingSpec, { row: number; value: string }>();
  for (let i = header.rowIndex + 1; i < text.length; i++) {
    const row = i + 1;
    const name = (text[i]![keyCol] ?? "").trim();
    const value = (text[i]![valueCol] ?? "").trim();
    if (name === "") {
      if (value !== "")
        problems.push({
          level: "warning",
          row,
          setting: null,
          message: `Row ${row} has a value but no setting; it is ignored.`,
        });
      continue;
    }
    const setting = byName.get(normalise(name));
    if (!setting) {
      problems.push({
        level: "warning",
        row,
        setting: name,
        message: `Row ${row}, ${name}: not a setting this version knows; it is ignored.`,
      });
      continue;
    }
    const earlier = rows.get(setting);
    if (earlier) {
      error(row, setting.name, `${setting.name} is in rows ${earlier.row} and ${row}: Keep one.`);
      continue;
    }
    rows.set(setting, { row, value });
  }
  const duplicated = new Set(problems.filter((p) => p.level === "error").map((p) => p.setting));

  const values: Partial<Record<keyof SettingValues, unknown>> = {};
  const amazon = (rows.get(SETTINGS.find((s) => s.key === "amazonStore")!)?.value ?? "") !== "";
  for (const setting of SETTINGS) {
    if (duplicated.has(setting.name)) continue;
    const found = rows.get(setting);
    const needed =
      setting.required === true ||
      (setting.required === "with Amazon" && amazon) ||
      (setting.required === "with a shared drive" && !myDriveMode);
    if (setting.required === "with a shared drive" && myDriveMode && found && found.value !== "") {
      error(found.row, setting.name, `Row ${found.row}, ${setting.name}: ${MY_DRIVE_CLEAR}`);
      continue;
    }
    if (!found || found.value === "") {
      if (needed) {
        error(
          found?.row ?? null,
          setting.name,
          found
            ? `Row ${found.row}, ${setting.name}: Fill in its Value.`
            : `${setting.name} has no row: Add it with its Value.`,
        );
      } else {
        values[setting.key] = setting.kind === "cards" ? [] : null;
      }
      continue;
    }
    const read = readValue(setting, found.value, {
      bankFormats,
      moneyFormat: values.moneyFormat as MoneyFormat | undefined,
    });
    if (read.ok) values[setting.key] = read.value;
    else error(found.row, setting.name, `Row ${found.row}, ${setting.name}: ${read.why}`);
  }
  return { values: values as Partial<SettingValues>, problems };
}

/** Which rows may take a Category: blank in Used for is both. */
export type CategoryUse = "debit" | "credit" | "both";

/** One row of the Categories tab, as read. */
export interface CategoryEntry {
  /** As the tab writes it, trimmed. */
  name: string;
  /** 1-based, as the sheet shows it. */
  row: number;
  usedFor: CategoryUse;
  /** Why a row of this Category needs no receipt; null when it needs one. */
  noReceiptBecause: string | null;
  /** Null while the Category is on. */
  turnedOffOn: CalendarDate | null;
}

/** Something wrong in the Categories tab. Every one is an error today; the level matches readSettings'. */
export interface CategoriesProblem {
  level: "error" | "warning";
  /** 1-based, as the sheet shows it; null for the tab as a whole. */
  row: number | null;
  /** The row's Category name; null when it has none. */
  category: string | null;
  /** A sentence naming the row. */
  message: string;
}

export interface CategoriesRead {
  /** Every readable row, in tab order, turned off or not. A row with a problem is left out, except a repeat's first. */
  categories: CategoryEntry[];
  problems: CategoriesProblem[];
}

const USED_FOR: Record<string, CategoryUse> = { "": "both", debit: "debit", credit: "credit", both: "both" };

/**
 * Reads the Categories tab's cells (as readCells returns them) by header name. An empty row is skipped. These are errors
 * naming the row: a blank name beside a filled cell, a name that holds a bank identifier or is in two rows (case and spaces
 * ignored), and an unreadable Used for or Turned off on.
 */
export function readCategories(cells: readonly (readonly CellInfo[])[]): CategoriesRead {
  const problems: CategoriesProblem[] = [];
  const error = (row: number | null, category: string | null, message: string): void =>
    void problems.push({ level: "error", row, category, message });

  const text = cells.map((r) => r.map((c) => c.text));
  let header;
  try {
    header = findHeader(text, CATEGORIES_HEADERS);
  } catch {
    const names = `${CATEGORIES_HEADERS.slice(0, -1).join(", ")} and ${CATEGORIES_HEADERS.at(-1)}`;
    error(null, null, `The ${CATEGORIES_TAB} tab has no header row with ${names} in its first 10 rows.`);
    return { categories: [], problems };
  }
  const col = header.columns;
  const at = (i: number, name: (typeof CATEGORIES_HEADERS)[number]): CellInfo | undefined => cells[i]![col[name]!];
  const textAt = (i: number, name: (typeof CATEGORIES_HEADERS)[number]): string => (at(i, name)?.text ?? "").trim();

  const categories: CategoryEntry[] = [];
  const seen = new Map<string, number>();
  for (let i = header.rowIndex + 1; i < cells.length; i++) {
    const row = i + 1;
    const name = textAt(i, "Category");
    if (name === "") {
      if (CATEGORIES_HEADERS.some((h) => textAt(i, h) !== ""))
        error(row, null, `Row ${row} has no Category name: Fill it in or clear the row.`);
      continue;
    }
    const bankId = ruleTextProblem(name);
    if (bankId !== null) {
      error(row, null, `Row ${row}, Category: ${bankId}`);
      continue;
    }
    const earlier = seen.get(normalise(name));
    if (earlier !== undefined) {
      error(
        row,
        name,
        `${categories.find((c) => c.row === earlier)!.name} is in rows ${earlier} and ${row}: Keep one.`,
      );
      continue;
    }
    const usedForText = textAt(i, "Used for");
    const usedFor = USED_FOR[usedForText.toLowerCase()];
    if (!usedFor) {
      error(
        row,
        name,
        `Row ${row}, ${name}: Used for ${JSON.stringify(scrubBankIds(usedForText))} isn't Debit, Credit or Both.`,
      );
      continue;
    }
    const off = readDateCell(at(i, "Turned off on"));
    if (off === "unreadable") {
      const shown = JSON.stringify(scrubBankIds(textAt(i, "Turned off on")));
      error(row, name, `Row ${row}, ${name}: Turned off on ${shown} isn't a date written DD.MM.YYYY.`);
      continue;
    }
    seen.set(normalise(name), row);
    const because = textAt(i, "No receipt needed because");
    categories.push({ name, row, usedFor, noReceiptBecause: because === "" ? null : because, turnedOffOn: off });
  }
  return { categories, problems };
}

/**
 * A date cell such as Turned off on: null when blank, the date when it is written DD.MM.YYYY or entered as a
 * date (a serial number), else "unreadable". A cell Sheets shows as a plain number, such as the year typed
 * alone, holds a number but isn't a date, so it is "unreadable" too.
 */
export function readDateCell(cell: CellInfo | undefined): CalendarDate | null | "unreadable" {
  const text = cell?.text.trim() ?? "";
  if (text === "" && (cell?.numberValue ?? null) === null) return null;
  const date = tryParseDate(text);
  if (date) return date;
  if (cell?.numberValue == null || PLAIN_NUMBER.test(text)) return "unreadable";
  return fromSheetsSerial(cell.numberValue);
}

/** A number as Sheets shows one: digits, perhaps grouped in threes, perhaps with decimals. */
const PLAIN_NUMBER = /^[+-]?(?:\d{1,3}(?:[.,\s]\d{3})+|\d+)(?:[.,]\d+)?$/;

type Read = { ok: true; value: unknown } | { ok: false; why: string };

function readValue(
  setting: SettingSpec,
  value: string,
  context: { bankFormats: readonly string[]; moneyFormat: MoneyFormat | undefined },
): Read {
  const ok = (v: unknown): Read => ({ ok: true, value: v });
  const no = (why: string): Read => ({ ok: false, why });
  const shown = JSON.stringify(value);
  switch (setting.kind) {
    case "text":
      return ok(value);
    case "drive file": {
      const id = googleId(value, [
        /\/(?:file|document|spreadsheets|presentation)\/(?:u\/\d+\/)?d\/([\w-]+)/,
        /[?&]id=([\w-]+)/,
      ]);
      return id ? ok(id) : no(`${shown} is neither a Drive link nor a Drive file ID.`);
    }
    case "year template":
      return value.includes("{year}") ? ok(value) : no(`${shown} has no {year}, so every year would share one folder.`);
    case "month template":
      return value.includes("{n}") || value.includes("{month}")
        ? ok(value)
        : no(`${shown} has neither {n} nor {month}, so every month would share one folder.`);
    case "folder path": {
      const parts = value.split("/").map((p) => p.trim());
      return parts.every((p) => p !== "")
        ? ok(parts.join("/"))
        : no(`${shown} has an empty folder name between slashes.`);
    }
    case "bank format":
      return context.bankFormats.includes(value)
        ? ok(value)
        : no(`${shown} isn't a bank format the import reads. It reads ${context.bankFormats.join(", ")}.`);
    case "currency":
      return /^[a-z]{3}$/i.test(value)
        ? ok(value.toUpperCase())
        : no(`${shown} isn't a three-letter currency code, such as EUR.`);
    case "money format": {
      const format = parseMoneyFormat(value);
      if (format) return ok(format);
      return /[_/]/.test(value) && parseMoneyFormat(value.replace(/[_/]/g, "")) !== null
        ? no(`${shown} can't hold "_" or "/", because amounts go into receipt file names.`)
        : no(`${shown} isn't 1234.56 written as money, such as €1,234.56 or 1.234,56 €.`);
    }
    case "date format": {
      const format = DATE_FORMATS.find((f) => f === value.toUpperCase());
      return format ? ok(format) : no(`${shown} isn't one of ${DATE_FORMATS.join(", ")}.`);
    }
    case "days":
      return /^\d+$/.test(value) ? ok(Number(value)) : no(`${shown} isn't a whole number of days.`);
    case "cards": {
      const cards = value.split(",").map((c) => c.trim());
      return cards.every((c) => /^\d{4}$/.test(c))
        ? ok(cards)
        : no("Each card must be its last four digits, separated by commas.");
    }
    case "labels": {
      const labels = labelsIn(value);
      return labels.length > 0 ? ok(labels) : no("It has no label between its commas.");
    }
    case "money": {
      if (!context.moneyFormat) return no("It can't be read until Money format is filled in correctly.");
      const cents = tryParseMoneyIn(context.moneyFormat, value);
      return cents !== null && cents >= 0 ? ok(cents) : no(`${shown} isn't an amount in the Money format.`);
    }
    case "email":
      return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value) ? ok(value) : no(`${shown} isn't an email address.`);
    case "host":
      return /^[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(value)
        ? ok(value.toLowerCase())
        : no(`${shown} isn't a web address such as www.amazon.de (leave out https:// and any path).`);
  }
}

/** The spreadsheet ID in a cell's trimmed text: a Google Sheets link's, or the text itself when it is a bare ID. */
export function spreadsheetIdOf(value: string): string | null {
  return googleId(value, [/docs\.google\.com\/spreadsheets\/(?:u\/\d+\/)?d\/([\w-]+)/]);
}

/**
 * A Google file ID from a link matching one of the patterns, or the value itself when it is a bare ID. A link
 * copied while signed in to a second Google account has /u/<n>/ before /d/; the patterns allow it.
 */
function googleId(value: string, links: readonly RegExp[]): string | null {
  if (/^[\w-]+$/.test(value)) return value;
  for (const link of links) {
    const m = link.exec(value);
    if (m?.[1] && /^https:\/\/(docs|drive)\.google\.com\//.test(value)) return m[1];
  }
  return null;
}
