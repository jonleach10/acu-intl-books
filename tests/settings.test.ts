// The tool spreadsheet's Settings tab (#51): the rows the set-up step writes, reading them back, and the program
// they make. Synthetic values only.

import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { cell } from "../src/sandbox/fakes/sheets";
import { storeState } from "../src/shared/amazon/session";
import { parseConfig, resolveDriveTarget, resolveToolSpreadsheet } from "../src/shared/config";
import type { FinanceSheet } from "../src/shared/finance-sheets/list";
import {
  financeSheetsErrors,
  type ListRead,
  NO_FINANCE_SHEETS_TAB,
  programFromConfig,
  programFromSettings,
  settingsErrors,
} from "../src/shared/program";
import { formatDateFor, formatMoneyFor, parseMoneyFormat } from "../src/shared/program-format";
import { toSheetsSerial } from "../src/shared/dates";
import {
  CATEGORIES_HEADERS,
  readCategories,
  readDateCell,
  readSettings,
  SETTINGS,
  SETTINGS_HEADERS,
  SETTINGS_TAB,
  settingValuesFrom,
  settingsRows,
} from "../src/shared/settings";
import type { CellInfo } from "../src/shared/sheet-cells";

/** An absolute path as this platform spells it (on Windows, with the drive), which parseConfig keeps as it is. */
const ALIASES = resolve("/demo/aliases.json");

/** The CLI's config on this Mac until cutover: synthetic, of today's shape, with both tool spreadsheet IDs. */
const CONFIG = parseConfig({
  spreadsheetId: "demo-production-sheet",
  testSpreadsheetId: "demo-finance-sheet_1",
  sharedDriveName: "Old drive name",
  testDriveFolder: "OLD TEST",
  yearFolderTemplate: "{year} Old Finances",
  monthFolderTemplate: "({n}) {month} {year} Old",
  vendorName: "Old vendor",
  legalName: "Old Learning Ltd",
  reportsDir: "/demo/reports",
  vendorAliasesFile: ALIASES,
  toolSpreadsheetId: "demo-tool-production",
  testToolSpreadsheetId: "demo-tool-test",
});
const TEST_TOOL = resolveToolSpreadsheet(CONFIG, {});
const PRODUCTION_TOOL = resolveToolSpreadsheet(CONFIG, { production: true });

/** A list of finance sheets, as read. */
const listOf = (...sheets: [year: number, spreadsheetId: string][]): { ok: true; list: FinanceSheet[] } => ({
  ok: true,
  list: sheets.map(([year, spreadsheetId]) => ({ year, spreadsheetId, finishedOn: null })),
});
const LIST = listOf([2026, "demo-finance-sheet_1"]);
/** The program, with this list unless another is given. */
const programOf = (
  read: Parameters<typeof programFromSettings>[0],
  config: Parameters<typeof programFromSettings>[1],
  tool: Parameters<typeof programFromSettings>[2],
  list: ListRead = LIST,
) => programFromSettings(read, config, tool, list);

/** A filled-in Settings tab of a made-up program in another currency. */
const FILLED: [string, string][] = [
  ["Program name", "Demo Programme"],
  ["Legal name", "Demo Learning Ltd"],
  ["Shared drive", "Demo drive"],
  ["Year folder", "{year} Demo Finances"],
  ["Month folder", "({n}) {month} {year} Receipts"],
  ["Receipts inbox", "Scans / To file"],
  ["Duplicates folder", "Copies"],
  ["Personal cards folder", "Private cards"],
  ["Bank statements folder", "Bank exports"],
  ["Test folder", "TEST"],
  ["Email label", "Receipts"],
  ["Bank format", "commerzbank"],
  ["Currency", "chf"],
  ["Money format", "1'234.56 Fr."],
  ["Date format", "DD/MM/YYYY"],
  ["Receipt window (days after)", "4"],
  ["Invoice window (days before)", "10"],
  ["Invoice window (days after)", "45"],
  ["Amazon match window (days)", "2"],
  ["Personal cards", "0007, 0042"],
  ["Wait for a receipt (days)", "8"],
  ["Wait for the bank (days)", "6"],
  ["Wait for Claude (days)", "2"],
  ["Missing Receipt Form limit", "1'000.00 Fr."],
  ["Signer", "The Director"],
  ["Attendee terms", "Everyone listed attended."],
  ["Blank form", "https://drive.google.com/file/d/demo-blank-form_2/view?usp=sharing"],
  ["Support name", "Demo Support"],
  ["Support email", "support@example.org"],
  ["Amazon store", "www.amazon.example"],
  ["Amazon vendor name", "Amazon"],
  ["Amazon category", "Supplies"],
  ["Cash withdrawal category", "Cash out"],
  ["Other credits category", "Other income"],
  ["Item labels", "Ask the Office, Later"],
];

/** The tab's cells: a title row, the header, then the given rows (row 3 onwards). */
function tab(rows: [string, string][], header = ["Setting", "Value", "What it is"]): CellInfo[][] {
  return [
    [cell("Settings for the tool")],
    header.map((h) => cell(h)),
    ...rows.map(([k, v]) => [cell(k), cell(v), cell("Some help.")]),
  ];
}

/** Each setting's key in the values, by name. */
const SETTING_KEYS: Record<string, string> = Object.fromEntries(SETTINGS.map((s) => [s.name, s.key]));

/** FILLED with one setting's value replaced. */
function withValue(name: string, value: string): [string, string][] {
  return FILLED.map(([k, v]) => [k, k === name ? value : v]);
}

/** The settings, in order, as the plan's §4.1 lists them. */
const PLAN_SETTINGS = [
  "Program name",
  "Legal name",
  "Shared drive",
  "Year folder",
  "Month folder",
  "Receipts inbox",
  "Duplicates folder",
  "Personal cards folder",
  "Bank statements folder",
  "Test folder",
  "Email label",
  "Bank format",
  "Currency",
  "Money format",
  "Date format",
  "Receipt window (days after)",
  "Invoice window (days before)",
  "Invoice window (days after)",
  "Amazon match window (days)",
  "Personal cards",
  "Wait for a receipt (days)",
  "Wait for the bank (days)",
  "Wait for Claude (days)",
  "Missing Receipt Form limit",
  "Signer",
  "Attendee terms",
  "Blank form",
  "Support name",
  "Support email",
  "Amazon store",
  "Amazon vendor name",
  "Amazon category",
  "Cash withdrawal category",
  "Other credits category",
  "Item labels",
];

describe("the rows the set-up step writes", () => {
  it("is a Settings tab with the three headers, then one row per setting, only the item labels with a Value, and What it is filled", () => {
    expect(SETTINGS_TAB).toBe("Settings");
    const rows = settingsRows();
    expect(rows[0]).toEqual(["Setting", "Value", "What it is"]);
    expect(SETTINGS_HEADERS).toEqual(["Setting", "Value", "What it is"]);
    expect(rows.slice(1).map((r) => r[0])).toEqual(PLAN_SETTINGS);
    for (const [name, value, what] of rows.slice(1)) {
      expect(value, name).toBe(name === "Item labels" ? "Ask Someone, Waiting for the Vendor" : "");
      expect(what, name).toMatch(/^[A-Z].*\.$/);
      // "for example" or "such as", never "e.g.", "i.e." or "etc.".
      expect(what, name).not.toMatch(/\b(e\.g|i\.e|etc)\./);
    }
  });
});

describe("readSettings", () => {
  it("reads every setting of a filled-in tab, by name and type, with no problems", () => {
    const read = readSettings(tab(FILLED));
    expect(read.problems).toEqual([]);
    expect(read.values).toEqual({
      programName: "Demo Programme",
      legalName: "Demo Learning Ltd",
      sharedDrive: "Demo drive",
      yearFolder: "{year} Demo Finances",
      monthFolder: "({n}) {month} {year} Receipts",
      receiptsInbox: "Scans/To file",
      duplicatesFolder: "Copies",
      personalCardsFolder: "Private cards",
      bankStatementsFolder: "Bank exports",
      testFolder: "TEST",
      emailLabel: "Receipts",
      bankFormat: "commerzbank",
      currency: "CHF",
      moneyFormat: parseMoneyFormat("1'234.56 Fr."),
      dateFormat: "DD/MM/YYYY",
      receiptWindowAfterDays: 4,
      invoiceWindowBeforeDays: 10,
      invoiceWindowAfterDays: 45,
      amazonMatchWindowDays: 2,
      personalCards: ["0007", "0042"],
      waitForReceiptDays: 8,
      waitForBankDays: 6,
      waitForClaudeDays: 2,
      itemLabels: ["Ask the Office", "Later"],
      formLimitCents: 100000,
      signer: "The Director",
      attendeeTerms: "Everyone listed attended.",
      blankForm: "demo-blank-form_2",
      supportName: "Demo Support",
      supportEmail: "support@example.org",
      amazonStore: "www.amazon.example",
      amazonVendorName: "Amazon",
      amazonCategory: "Supplies",
      cashWithdrawalCategory: "Cash out",
      otherCreditsCategory: "Other income",
    });
  });

  /** The sheet row FILLED puts a setting on: the title and header rows come first. */
  const rowOf = (name: string): number => FILLED.findIndex(([k]) => k === name) + 3;

  it("matches a setting by name whatever its case and spacing, never by row", () => {
    const shuffled = [...FILLED]
      .reverse()
      .map(([k, v]): [string, string] => [`  ${k.toUpperCase().replaceAll(" ", "   ")} `, v]);
    const read = readSettings(tab(shuffled));
    expect(read.problems).toEqual([]);
    expect(read.values).toEqual(readSettings(tab(FILLED)).values);
  });

  it.each([
    ["Blank form", "https://example.org/file/d/abc/view", "neither a Drive link nor a Drive file ID"],
    ["Year folder", "Demo Finances", "has no {year}"],
    ["Month folder", "{year} Receipts", "neither {n} nor {month}"],
    ["Receipts inbox", "Scans//To file", "an empty folder name between slashes"],
    ["Bank format", "otherbank", "isn't a bank format the import reads. It reads commerzbank"],
    ["Currency", "Euro", "three-letter currency code"],
    ["Date format", "D.M.YYYY", "isn't one of DD.MM.YYYY, DD/MM/YYYY, MM/DD/YYYY, YYYY-MM-DD"],
    ["Receipt window (days after)", "-1", "isn't a whole number of days"],
    ["Invoice window (days after)", "4.5", "isn't a whole number of days"],
    ["Personal cards", "0007, 123", "Personal cards: Each card must be its last four digits"],
    ["Personal cards", "00071", "Personal cards: Each card must be its last four digits"],
    ["Missing Receipt Form limit", "€100.00", "isn't an amount in the Money format"],
    ["Missing Receipt Form limit", "-5.00 Fr.", "isn't an amount in the Money format"],
    // #88: the limit is read as the tools read money, so no space after a minus.
    ["Missing Receipt Form limit", "- 5.00 Fr.", "isn't an amount in the Money format"],
    ["Support email", "support at example.org", "isn't an email address"],
    ["Amazon store", "https://www.amazon.example/", "isn't a web address"],
  ])("refuses %s %j, naming its row and the setting", (name, value, why) => {
    const read = readSettings(tab(withValue(name, value)));
    expect(read.problems).toHaveLength(1);
    const [problem] = read.problems;
    expect(problem).toMatchObject({ level: "error", row: rowOf(name), setting: name });
    expect(problem!.message).toContain(`Row ${rowOf(name)}, ${name}: `);
    expect(problem!.message).toContain(why);
    expect(read.values).not.toHaveProperty(SETTING_KEYS[name]!);
  });

  it.each([["Blank form", "https://docs.google.com/document/u/1/d/demo-blank-form_2/edit", "demo-blank-form_2"]])(
    "reads %s from a link copied while signed in to a second account (/u/1/)",
    (name, link, id) => {
      const read = readSettings(tab(withValue(name, link)));
      expect(read.problems).toEqual([]);
      expect(read.values[SETTING_KEYS[name] as keyof typeof read.values]).toBe(id);
    },
  );

  it("reads the Missing Receipt Form limit in the program's own money", () => {
    const limit = (format: string, value: string) =>
      readSettings(
        tab(withValue("Money format", format).map(([k, v]) => [k, k === "Missing Receipt Form limit" ? value : v])),
      ).values.formLimitCents;
    expect(limit("€1,234.56", "€100.00")).toBe(10000);
    expect(limit("1.234,56 €", "100,00 €")).toBe(10000);
    expect(limit("1.234,56 €", "1.000 €")).toBe(100000);
    expect(limit("1 234,56 Ŧ", "2 500,5 Ŧ")).toBe(250050);
  });

  it("reads the limit as the tools read money: a CSV's outer quotes are stripped (#88)", () => {
    const limit = (value: string) =>
      readSettings(
        tab(
          withValue("Money format", "€1,234.56").map(([k, v]) => [k, k === "Missing Receipt Form limit" ? value : v]),
        ),
      ).values.formLimitCents;
    expect(limit('"€100.00"')).toBe(10000);
    expect(limit("- 5")).toBeUndefined();
  });

  it("refuses a Money format with _ or /, saying they can't go in receipt file names (#88)", () => {
    for (const bad of ["€_1,234.56", "1,234.56 a/b"]) {
      const read = readSettings(tab(withValue("Money format", bad)));
      expect(read.problems[0]!.message).toBe(
        `Row ${rowOf("Money format")}, Money format: ${JSON.stringify(bad)} can't hold "_" or "/", because amounts go into receipt file names.`,
      );
    }
  });

  it("can't read the limit while the Money format is wrong, and says so", () => {
    for (const bad of ["Swiss francs", "€1,234", "1.234.56 €"]) {
      const read = readSettings(tab(withValue("Money format", bad)));
      expect(read.problems.map((p) => [p.row, p.setting])).toEqual([
        [rowOf("Money format"), "Money format"],
        [rowOf("Missing Receipt Form limit"), "Missing Receipt Form limit"],
      ]);
      expect(read.problems[0]!.message).toBe(
        `Row ${rowOf("Money format")}, Money format: ${JSON.stringify(bad)} isn't 1234.56 written as money, such as €1,234.56 or 1.234,56 €.`,
      );
      expect(read.problems[1]!.message).toBe(
        `Row ${rowOf("Missing Receipt Form limit")}, Missing Receipt Form limit: It can't be read until Money format is filled in correctly.`,
      );
    }
  });

  it("names a required setting left blank, or with no row at all", () => {
    const blank = readSettings(tab(withValue("Signer", "")));
    expect(blank.problems).toEqual([
      {
        level: "error",
        row: rowOf("Signer"),
        setting: "Signer",
        message: `Row ${rowOf("Signer")}, Signer: Fill in its Value.`,
      },
    ]);
    const gone = readSettings(tab(FILLED.filter(([k]) => k !== "Currency")));
    expect(gone.problems).toEqual([
      { level: "error", row: null, setting: "Currency", message: "Currency has no row: Add it with its Value." },
    ]);
  });

  it("lets the optional settings stay blank", () => {
    const blanks = FILLED.map(([k, v]): [string, string] =>
      [
        "Test folder",
        "Personal cards",
        "Attendee terms",
        "Amazon store",
        "Amazon vendor name",
        "Amazon category",
      ].includes(k)
        ? [k, ""]
        : [k, v],
    );
    const read = readSettings(tab(blanks));
    expect(read.problems).toEqual([]);
    expect(read.values).toMatchObject({
      testFolder: null,
      personalCards: [],
      attendeeTerms: null,
      amazonStore: null,
      amazonVendorName: null,
      amazonCategory: null,
    });
  });

  it("needs Amazon's vendor name and category once an Amazon store is filled in", () => {
    const read = readSettings(
      tab(withValue("Amazon category", "").map(([k, v]): [string, string] => [k, k === "Amazon vendor name" ? "" : v])),
    );
    expect(read.problems.map((p) => [p.setting, p.level])).toEqual([
      ["Amazon vendor name", "error"],
      ["Amazon category", "error"],
    ]);
  });

  it("keeps and ignores a setting it doesn't know, with a warning", () => {
    const read = readSettings(tab([...FILLED, ["Favourite colour", "green"], ["", "stray value"]]));
    expect(read.problems).toEqual([
      {
        level: "warning",
        row: FILLED.length + 3,
        setting: "Favourite colour",
        message: `Row ${FILLED.length + 3}, Favourite colour: not a setting this version knows; it is ignored.`,
      },
      {
        level: "warning",
        row: FILLED.length + 4,
        setting: null,
        message: `Row ${FILLED.length + 4} has a value but no setting; it is ignored.`,
      },
    ]);
    expect(read.values).toEqual(readSettings(tab(FILLED)).values);
  });

  it("warns of a Finance sheet row left from before the list, and ignores it, whatever it holds", () => {
    for (const value of ["https://docs.google.com/spreadsheets/d/demo-old-sheet/edit", "two words", ""]) {
      const read = readSettings(tab([["Finance sheet", value], ...FILLED]));
      expect(read.problems).toEqual([
        {
          level: "warning",
          row: 3,
          setting: "Finance sheet",
          message: "Row 3, Finance sheet: not a setting this version knows; it is ignored.",
        },
      ]);
      expect(read.values).toEqual(readSettings(tab(FILLED)).values);
      expect(programOf(read, CONFIG, TEST_TOOL).financeSheets).toEqual(LIST.list);
    }
  });

  it("refuses a setting in two rows, naming both, and reads neither", () => {
    const read = readSettings(tab([...FILLED, ["currency", "EUR"]]));
    expect(read.problems).toEqual([
      {
        level: "error",
        row: FILLED.length + 3,
        setting: "Currency",
        message: `Currency is in rows ${rowOf("Currency")} and ${FILLED.length + 3}: Keep one.`,
      },
    ]);
    expect(read.values).not.toHaveProperty("currency");
  });

  it("refuses a tab without its header row", () => {
    const read = readSettings(tab(FILLED, ["Name", "Value", "What it is"]));
    expect(read.values).toEqual({});
    expect(read.problems).toEqual([
      {
        level: "error",
        row: null,
        setting: null,
        message: "The Settings tab has no header row with Setting and Value in its first 10 rows.",
      },
    ]);
  });
});

describe("programFromSettings", () => {
  const production = FILLED.map(([k, v]): [string, string] => [k, k === "Test folder" ? "" : v]);

  it("makes the test copy's program from the test tool spreadsheet: its sheets and folders, in its own money and dates", () => {
    const program = programOf(readSettings(tab(FILLED)), CONFIG, TEST_TOOL);
    expect(program).toMatchObject({
      spreadsheetId: "demo-production-sheet",
      financeSheets: LIST.list,
      sharedDriveName: "Demo drive",
      testDriveFolder: "TEST",
      yearFolderTemplate: "{year} Demo Finances",
      monthFolderTemplate: "({n}) {month} {year} Receipts",
      receiptsInboxFolder: "Scans/To file",
      vendorName: "Amazon",
      matchWindowDays: 2,
      personalCards: ["0007", "0042"],
      reportsDir: "/demo/reports",
      vendorAliasesFile: ALIASES,
      toolSpreadsheetId: "demo-tool-production",
      testToolSpreadsheetId: "demo-tool-test",
      programName: "Demo Programme",
      legalName: "Demo Learning Ltd",
      currency: "CHF",
      formLimitCents: 100000,
      amazonStore: "www.amazon.example",
      amazonCategory: "Supplies",
      cashWithdrawalCategory: "Cash out",
      blankForm: "demo-blank-form_2",
    });
    expect(resolveDriveTarget(program, {}).testFolder).toBe("TEST");
    expect(formatMoneyFor(program, -123456)).toBe("-1'234.56 Fr.");
    expect(formatDateFor(program, { year: 2026, month: 7, day: 5 })).toBe("05/07/2026");
  });

  it("makes production's program from production's tool spreadsheet, with its own sheets and no test folder", () => {
    const list = listOf([2026, "demo-production-sheet"], [2027, "demo-next-year-sheet"]);
    const program = programOf(readSettings(tab(production)), CONFIG, PRODUCTION_TOOL, list);
    expect(program).toMatchObject({ financeSheets: list.list, testDriveFolder: null });
  });

  it("refuses while Settings has an error, naming every one (writing runs refuse to start)", () => {
    const read = readSettings(tab(withValue("Currency", "Euro").filter(([k]) => k !== "Signer")));
    expect(() => programOf(read, CONFIG, TEST_TOOL)).toThrow(
      `The test tool spreadsheet demo-tool-test's Settings need fixing:\n` +
        `- Row ${15}, Currency: "Euro" isn't a three-letter currency code, such as EUR.\n` +
        "- Signer has no row: Add it with its Value.",
    );
  });

  it("goes ahead with warnings only", () => {
    const read = readSettings(tab([...FILLED, ["Favourite colour", "green"]]));
    expect(programOf(read, CONFIG, TEST_TOOL).currency).toBe("CHF");
  });

  it("refuses a Test folder in production's Settings, and none in the test copy's", () => {
    expect(() => programOf(readSettings(tab(FILLED)), CONFIG, PRODUCTION_TOOL)).toThrow(
      "Test folder must be blank in production's Settings",
    );
    expect(() => programOf(readSettings(tab(production)), CONFIG, TEST_TOOL)).toThrow(
      "Test folder must be filled in, in the test copy's Settings",
    );
  });

  it("refuses a Test folder named like a real year folder, as parseConfig does", () => {
    const read = readSettings(tab(withValue("Test folder", "2026 Demo Finances")));
    expect(() => programOf(read, CONFIG, TEST_TOOL)).toThrow("Test folder must not be named like a real year folder");
  });

  it("refuses with no list of finance sheets, and with what its reader found wrong, naming the tab once each", () => {
    const read = readSettings(tab(FILLED));
    expect(() => programOf(read, CONFIG, TEST_TOOL, null)).toThrow(NO_FINANCE_SHEETS_TAB);
    const wrong: ListRead = {
      ok: false,
      problems: [
        { row: 3, message: "Row 3, Year: Fill it in." },
        { row: null, message: "The Finance sheets tab has no open year. Call support." },
      ],
    };
    expect(financeSheetsErrors(wrong, CONFIG, TEST_TOOL)).toEqual([
      "Finance sheets: Row 3, Year: Fill it in.",
      "The Finance sheets tab has no open year. Call support.",
    ]);
  });

  it("refuses a test copy's list that names any production sheet config.json knows, a finished year's too", () => {
    const config = { ...CONFIG, otherSpreadsheetIds: ["demo-next-year-sheet", "demo-last-year-sheet"] };
    const read = readSettings(tab(FILLED));
    for (const own of ["demo-production-sheet", "demo-next-year-sheet", "demo-last-year-sheet"]) {
      const list = listOf([2026, "demo-finance-sheet_1"], [2027, own]);
      const message =
        "Finance sheets: The row for 2027 names production's finance sheet. The test copy's list must name test copies.";
      expect(financeSheetsErrors(list, config, TEST_TOOL)).toEqual([message]);
      expect(() => programOf(read, config, TEST_TOOL, list)).toThrow(message);
      list.list[1]!.finishedOn = { year: 2028, month: 3, day: 1 };
      expect(financeSheetsErrors(list, config, TEST_TOOL)).toEqual([message]);
      // Production's own list names them.
      expect(financeSheetsErrors(list, config, PRODUCTION_TOOL)).toEqual([]);
    }
  });

  it("keeps the other finance sheets in the program, so its own checks know them", () => {
    const config = { ...CONFIG, otherSpreadsheetIds: ["demo-next-year-sheet"] };
    const test = programOf(readSettings(tab(FILLED)), config, TEST_TOOL);
    expect(test.otherSpreadsheetIds).toEqual(["demo-next-year-sheet"]);
    const prod = programOf(readSettings(tab(production)), config, PRODUCTION_TOOL);
    expect(prod.otherSpreadsheetIds).toEqual(["demo-next-year-sheet"]);
  });

  it("refuses a list that names a tool spreadsheet, as parseConfig does: the finance sheet holds no tool state", () => {
    for (const toolId of ["demo-tool-test", "demo-tool-production"]) {
      for (const tool of [TEST_TOOL, PRODUCTION_TOOL]) {
        expect(financeSheetsErrors(listOf([2026, toolId]), CONFIG, tool)).toEqual([
          "Finance sheets: The row for 2026 names a tool spreadsheet. Name the finance sheet, which holds no tool state.",
        ]);
      }
    }
  });

  it("gives a program with no Amazon store no Amazon vendor name or category", () => {
    const noAmazon = FILLED.map(([k, v]): [string, string] => [
      k,
      k.startsWith("Amazon ") && k !== "Amazon match window (days)" ? "" : v,
    ]);
    const program = programOf(readSettings(tab(noAmazon)), CONFIG, TEST_TOOL);
    expect(program).toMatchObject({ amazonStore: null, amazonCategory: null, vendorName: "" });
  });

  it.each(["www.amazon.de", "amazon.de", "Amazon.DE"])(
    "gives a store the app reads when the Amazon store is %s, as the app's Amazon sign-in sees it (#69)",
    (store) => {
      const read = readSettings(tab(withValue("Amazon store", store)));
      expect(read.problems).toEqual([]);
      expect(storeState(programOf(read, CONFIG, TEST_TOOL).amazonStore)).toBe("supported");
    },
  );
});

describe("settingValuesFrom: the values the set-up step's --from-config fills", () => {
  const program = programFromConfig(CONFIG);
  /** Settings config.json can't give, and the made-up values a person would fill in. */
  const BY_HAND: Record<string, string> = {
    "Program name": "Demo Programme",
    "Bank statements folder": "Bank exports",
    "Missing Receipt Form limit": "€100.00",
    Signer: "The Director",
    "Blank form": "demo-blank-form_2",
    "Support name": "Demo Support",
    "Support email": "support@example.org",
    "Item labels": "Ask Someone",
    "Other credits category": "Other income",
  };

  it("writes the test copy's values as a person would", () => {
    const values = settingValuesFrom(program, TEST_TOOL);
    expect(values["Legal name"]).toBe("Old Learning Ltd");
    expect(values).toMatchObject({
      "Test folder": "OLD TEST",
      "Money format": "€1,234.56",
      "Date format": "DD.MM.YYYY",
      "Missing Receipt Form limit": "",
      "Receipt window (days after)": "5",
      "Amazon store": "www.amazon.de",
      "Amazon vendor name": "Old vendor",
      "Personal cards": "",
      "Attendee terms": "",
    });
    expect(Object.keys(values)).toEqual(SETTINGS.map((s) => s.name));
    expect(Object.keys(BY_HAND).every((name) => values[name] === "")).toBe(true);
  });

  it("writes no Test folder for production's, and names no finance sheet for either: the list does", () => {
    expect(settingValuesFrom(program, PRODUCTION_TOOL)["Test folder"]).toBe("");
    for (const tool of [TEST_TOOL, PRODUCTION_TOOL]) {
      const texts = Object.values(settingValuesFrom(program, tool));
      expect(texts).not.toContain("demo-production-sheet");
      expect(texts).not.toContain("demo-finance-sheet_1");
    }
  });

  it("reads back, once the rest is filled in by hand, as the same program", () => {
    const values = settingValuesFrom({ ...program, personalCards: ["0007", "0042"] }, TEST_TOOL);
    const unfilled = readSettings(tab(Object.entries(values)));
    expect(unfilled.problems.map((p) => p.setting).sort()).toEqual(Object.keys(BY_HAND).sort());

    const read = readSettings(tab(Object.entries({ ...values, ...BY_HAND })));
    expect(read.problems).toEqual([]);
    expect(programOf(read, CONFIG, TEST_TOOL)).toEqual({
      ...program,
      financeSheets: LIST.list,
      personalCards: ["0007", "0042"],
      programName: "Demo Programme",
      bankStatementsFolder: "Bank exports",
      formLimitCents: 10000,
      signer: "The Director",
      blankForm: "demo-blank-form_2",
      supportName: "Demo Support",
      supportEmail: "support@example.org",
    });
  });
});

describe("Settings in My Drive mode (#337): config.json alone names the folder", () => {
  /** CONFIG in My Drive mode: a folder at the top of the test account's My Drive in place of the shared drive. */
  const MY_DRIVE_CONFIG = parseConfig({
    spreadsheetId: "demo-production-sheet",
    testSpreadsheetId: "demo-finance-sheet_1",
    myDriveFolderName: "Demo finances",
    testDriveFolder: "OLD TEST",
    yearFolderTemplate: "{year} Old Finances",
    monthFolderTemplate: "({n}) {month} {year} Old",
    vendorName: "Old vendor",
    legalName: "Old Learning Ltd",
    reportsDir: "/demo/reports",
    vendorAliasesFile: ALIASES,
    toolSpreadsheetId: "demo-tool-production",
    testToolSpreadsheetId: "demo-tool-test",
  });
  const program = programFromConfig(MY_DRIVE_CONFIG);
  const BY_HAND: Record<string, string> = {
    "Program name": "Demo Programme",
    "Bank statements folder": "Bank exports",
    "Missing Receipt Form limit": "€100.00",
    Signer: "The Director",
    "Blank form": "demo-blank-form_2",
    "Support name": "Demo Support",
    "Support email": "support@example.org",
    "Item labels": "Ask Someone",
    "Other credits category": "Other income",
  };
  const shared = (rows: [string, string][]) => rows.find(([k]) => k === "Shared drive");
  const sharedRow = FILLED.findIndex(([k]) => k === "Shared drive") + 3;

  it("--from-config leaves Shared drive blank, and the Settings it writes read back with no error", () => {
    const values = settingValuesFrom(program, TEST_TOOL);
    expect(values["Shared drive"]).toBe("");
    const read = readSettings(tab(Object.entries({ ...values, ...BY_HAND })), { myDriveMode: true });
    expect(read.problems).toEqual([]);
    expect(read.values.sharedDrive).toBeNull();
  });

  it("makes the app's program in My Drive mode: the folder from config.json, no shared drive", () => {
    const read = readSettings(tab(withValue("Shared drive", "")), { myDriveMode: true });
    expect(settingsErrors(read, MY_DRIVE_CONFIG, TEST_TOOL)).toEqual([]);
    expect(programOf(read, MY_DRIVE_CONFIG, TEST_TOOL)).toMatchObject({
      sharedDriveName: "",
      myDriveFolderName: "Demo finances",
    });
  });

  it("refuses a filled Shared drive, as parseConfig refuses both keys: one place names the drive", () => {
    expect(shared(FILLED)?.[1]).toBe("Demo drive");
    const read = readSettings(tab(FILLED), { myDriveMode: true });
    expect(read.problems).toEqual([
      {
        level: "error",
        row: sharedRow,
        setting: "Shared drive",
        message: `Row ${sharedRow}, Shared drive: Clear its Value. config.json names a My Drive folder in its place.`,
      },
    ]);
  });

  it("needs no Shared drive row at all", () => {
    const read = readSettings(tab(FILLED.filter(([k]) => k !== "Shared drive")), { myDriveMode: true });
    expect(read.problems).toEqual([]);
  });

  it("still needs Shared drive in shared-drive mode, production's", () => {
    expect(readSettings(tab(withValue("Shared drive", ""))).problems.map((p) => p.message)).toEqual([
      `Row ${sharedRow}, Shared drive: Fill in its Value.`,
    ]);
    expect(
      readSettings(tab(withValue("Shared drive", "")), { myDriveMode: false }).problems.map((p) => p.message),
    ).toEqual([`Row ${sharedRow}, Shared drive: Fill in its Value.`]);
  });
});

describe("readCategories: the Categories tab (#88 §4.5, built by #66r)", () => {
  /** The tab's cells: the header in the given order, then the given rows (row 2 onwards). */
  function categories(rows: CellInfo[][], header: readonly string[] = CATEGORIES_HEADERS): CellInfo[][] {
    return [header.map((h) => cell(h)), ...rows];
  }
  const row = (...texts: string[]): CellInfo[] => texts.map((t) => cell(t));

  it("reads each row's name, Used for, no-receipt reason and turned-off date, in tab order", () => {
    const read = readCategories(
      categories([
        row("Supplies", "Debit", "", ""),
        row("Refunds", "credit", "", ""),
        row("Bank charges", "Both", "Bank charge", ""),
        row("Old travel", "", "", "05.11.2026"),
      ]),
    );
    expect(read.problems).toEqual([]);
    expect(read.categories).toEqual([
      { name: "Supplies", row: 2, usedFor: "debit", noReceiptBecause: null, turnedOffOn: null },
      { name: "Refunds", row: 3, usedFor: "credit", noReceiptBecause: null, turnedOffOn: null },
      { name: "Bank charges", row: 4, usedFor: "both", noReceiptBecause: "Bank charge", turnedOffOn: null },
      {
        name: "Old travel",
        row: 5,
        usedFor: "both",
        noReceiptBecause: null,
        turnedOffOn: { year: 2026, month: 11, day: 5 },
      },
    ]);
  });

  it("reads the columns by header name, in any order, and a date entered as a date", () => {
    const date = { year: 2026, month: 3, day: 1 };
    const read = readCategories(
      categories(
        [[cell("3/1/2026", toSheetsSerial(date)), cell(""), cell("Credit"), cell("Rent")]],
        ["Turned off on", "No receipt needed because", "Used for", "Category"],
      ),
    );
    expect(read.problems).toEqual([]);
    expect(read.categories).toEqual([
      { name: "Rent", row: 2, usedFor: "credit", noReceiptBecause: null, turnedOffOn: date },
    ]);
  });

  it("skips empty rows, and an empty tab has no Categories and no problems", () => {
    expect(readCategories(categories([row("", "", "", ""), row("Supplies", "", "", "")])).categories).toHaveLength(1);
    expect(readCategories(categories([]))).toEqual({ categories: [], problems: [] });
  });

  it("refuses a blank name beside a filled cell, naming the row", () => {
    const read = readCategories(categories([row("Supplies", "", "", ""), row("", "Debit", "", "")]));
    expect(read.categories.map((c) => c.name)).toEqual(["Supplies"]);
    expect(read.problems).toEqual([
      { level: "error", row: 3, category: null, message: "Row 3 has no Category name: Fill it in or clear the row." },
    ]);
  });

  it("refuses a name that holds a bank reference, naming the row and never the reference", () => {
    const read = readCategories(
      categories([row("Supplies", "", "", ""), row("Fees DE00123456781234567890", "", "", "")]),
    );
    expect(read.categories.map((c) => c.name)).toEqual(["Supplies"]);
    expect(read.problems).toEqual([
      {
        level: "error",
        row: 3,
        category: null,
        message: "Row 3, Category: It holds a bank reference. Use the name part only.",
      },
    ]);
  });

  it("refuses a Category in two rows, whatever its case and spacing, naming both rows and keeping the first", () => {
    const read = readCategories(categories([row("Supplies", "", "", ""), row(" supplies ", "Credit", "", "")]));
    expect(read.categories.map((c) => [c.name, c.row])).toEqual([["Supplies", 2]]);
    expect(read.problems).toEqual([
      { level: "error", row: 3, category: "supplies", message: "Supplies is in rows 2 and 3: Keep one." },
    ]);
  });

  it.each([
    [
      "Used for",
      row("Supplies", "Purchases", "", ""),
      `Row 2, Supplies: Used for "Purchases" isn't Debit, Credit or Both.`,
    ],
    [
      "Turned off on",
      row("Supplies", "", "", "2026-11-05"),
      `Row 2, Supplies: Turned off on "2026-11-05" isn't a date written DD.MM.YYYY.`,
    ],
  ])("refuses an unreadable %s, naming the row and the Category", (_column, cells, message) => {
    const read = readCategories(categories([cells]));
    expect(read.categories).toEqual([]);
    expect(read.problems).toEqual([{ level: "error", row: 2, category: "Supplies", message }]);
  });

  it.each([
    ["the year alone", "2026", 2026],
    ["a grouped number", "46,000", 46000],
    ["a decimal", "46000.5", 46000.5],
  ])("refuses a plain number in Turned off on (%s), though Sheets holds it as a number", (_what, text, value) => {
    expect(readDateCell(cell(text, value))).toBe("unreadable");
    const read = readCategories(categories([[cell("Old travel"), cell(""), cell(""), cell(text, value)]]));
    expect(read.categories).toEqual([]);
    expect(read.problems).toEqual([
      {
        level: "error",
        row: 2,
        category: "Old travel",
        message: `Row 2, Old travel: Turned off on ${JSON.stringify(text)} isn't a date written DD.MM.YYYY.`,
      },
    ]);
  });

  it("reads a date entered as a date in any format Sheets shows it in", () => {
    const date = { year: 2026, month: 3, day: 1 };
    for (const shown of ["1.3.2026", "3/1/2026", "2026-03-01", "1 Mar 2026"])
      expect(readDateCell(cell(shown, toSheetsSerial(date)))).toEqual(date);
  });

  it("refuses a tab without its header row", () => {
    expect(readCategories([row("Supplies", "Debit")])).toEqual({
      categories: [],
      problems: [
        {
          level: "error",
          row: null,
          category: null,
          message:
            "The Categories tab has no header row with Category, Used for, No receipt needed because and Turned off on in its first 10 rows.",
        },
      ],
    });
  });
});
