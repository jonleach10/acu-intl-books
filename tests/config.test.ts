import { join, resolve, sep } from "node:path";
import { describe, expect, it } from "vitest";
import {
  checkProductionAllowed,
  checkLiveGmail,
  checkLiveSpreadsheet,
  fillTemplate,
  inboxYears,
  monthFolderPath,
  parseConfig,
  PATHS,
  receiptsInboxPath,
  REPO_ROOT,
  resolveDriveTarget,
  resolveSpreadsheet,
  resolveToolSpreadsheet,
  toolSpreadsheetFor,
} from "../src/shared/config";
import { parseDate } from "../src/shared/dates";

const VALID = {
  spreadsheetId: "abc123",
  sharedDriveName: "Demo drive",
  yearFolderTemplate: "{year} Demo Finances",
  monthFolderTemplate: "({n}) {month} {year} Receipts - Demo",
  vendorName: "Amazon",
  matchWindowDays: 3,
  reportsDir: "~/Demo/Reports",
};

describe("parseConfig", () => {
  it("accepts a valid config and expands ~", () => {
    const c = parseConfig(VALID);
    expect(c.spreadsheetId).toBe("abc123");
    expect(c.reportsDir).not.toContain("~");
    expect(c.reportsDir.endsWith(join("/Demo/Reports"))).toBe(true);
  });

  it("reads legalName, absent or blank meaning none, and refuses what isn't text", () => {
    expect(parseConfig(VALID)).not.toHaveProperty("legalName");
    expect(parseConfig({ ...VALID, legalName: "Example Program GmbH" }).legalName).toBe("Example Program GmbH");
    // A blank one must not stop the tools that never use it.
    for (const blank of ["", "  "]) expect(parseConfig({ ...VALID, legalName: blank })).not.toHaveProperty("legalName");
    for (const wrong of [null, 7])
      expect(() => parseConfig({ ...VALID, legalName: wrong })).toThrow('"legalName" must be a non-empty string');
  });

  it("defaults matchWindowDays to 3", () => {
    expect(parseConfig({ ...VALID, matchWindowDays: undefined }).matchWindowDays).toBe(3);
  });

  it("rejects the placeholder spreadsheet ID", () => {
    expect(() => parseConfig({ ...VALID, spreadsheetId: "PASTE_THE_ID_FROM_THE_SHEET_URL" })).toThrow(/spreadsheetId/);
  });

  it("rejects a test copy that is the production spreadsheet", () => {
    expect(() => parseConfig({ ...VALID, testSpreadsheetId: VALID.spreadsheetId })).toThrow(
      '"testSpreadsheetId" must not be the production spreadsheet',
    );
  });

  it("rejects missing or invalid fields", () => {
    expect(() => parseConfig({ ...VALID, vendorName: "" })).toThrow(/vendorName/);
    expect(() => parseConfig({ ...VALID, matchWindowDays: -1 })).toThrow(/matchWindowDays/);
    expect(() => parseConfig({ ...VALID, matchWindowDays: 1.5 })).toThrow(/matchWindowDays/);
  });

  it("reads testDriveFolder, absent meaning none", () => {
    expect(parseConfig(VALID).testDriveFolder).toBeNull();
    expect(parseConfig({ ...VALID, testDriveFolder: "Demo folder – TEST" }).testDriveFolder).toBe("Demo folder – TEST");
    expect(() => parseConfig({ ...VALID, testDriveFolder: " " })).toThrow(/testDriveFolder/);
  });

  it("rejects a testDriveFolder named like a real year folder", () => {
    expect(() => parseConfig({ ...VALID, testDriveFolder: "2026 Demo Finances" })).toThrow(/testDriveFolder/);
  });
});

describe("--production in My Drive mode (#337, criterion 5)", () => {
  // Undefined reads as absent, as a key left out of config.json does.
  const NO_DRIVE = { ...VALID, sharedDriveName: undefined };
  const ALL = {
    testSpreadsheetId: "copy456",
    testDriveFolder: "TEST",
    toolSpreadsheetId: "tool-prod",
    testToolSpreadsheetId: "tool-test",
  };
  const myDrive = parseConfig({ ...NO_DRIVE, ...ALL, myDriveFolderName: "Demo finances" });
  const shared = parseConfig({ ...VALID, ...ALL });
  const REFUSAL =
    'Refusing --production: config.json names "myDriveFolderName", a My Drive folder for the demo environment only, which has no production.';

  it("checkProductionAllowed refuses it in My Drive mode, and allows it in shared-drive mode", () => {
    expect(() => checkProductionAllowed(myDrive, true)).toThrow(REFUSAL);
    expect(() => checkProductionAllowed(myDrive, false)).not.toThrow();
    expect(() => checkProductionAllowed(myDrive, undefined)).not.toThrow();
    expect(() => checkProductionAllowed(shared, true)).not.toThrow();
  });

  it("the spreadsheet resolvers every tool and the app call first refuse it, before anything opens", () => {
    expect(() => resolveSpreadsheet(myDrive, { production: true })).toThrow(REFUSAL);
    expect(() => resolveToolSpreadsheet(myDrive, { production: true })).toThrow(REFUSAL);
    expect(() => toolSpreadsheetFor(myDrive, { production: true })).toThrow(REFUSAL);
  });

  it("without --production, My Drive mode resolves the test copy's places as shared-drive mode does", () => {
    for (const config of [myDrive, shared]) {
      expect(resolveSpreadsheet(config, {}).id).toBe("copy456");
      expect(resolveToolSpreadsheet(config, {}).id).toBe("tool-test");
      expect(resolveDriveTarget(config, {}).testFolder).toBe("TEST");
    }
  });

  it("shared-drive mode resolves --production as before", () => {
    expect(resolveSpreadsheet(shared, { production: true }).isProduction).toBe(true);
    expect(resolveToolSpreadsheet(shared, { production: true }).id).toBe("tool-prod");
  });

  it("resolveDriveTarget doesn't refuse the real folders: a run may read them", () => {
    expect(resolveDriveTarget(myDrive, { production: true }).testFolder).toBeNull();
  });
});

describe("My Drive mode in config (#337)", () => {
  // Undefined reads as absent, as a key left out of config.json does.
  const NO_DRIVE = { ...VALID, sharedDriveName: undefined };
  const MY_DRIVE = { ...NO_DRIVE, myDriveFolderName: "Demo finances" };

  it("reads myDriveFolderName in place of sharedDriveName", () => {
    const c = parseConfig(MY_DRIVE);
    expect(c.myDriveFolderName).toBe("Demo finances");
    expect(c.sharedDriveName).toBe("");
  });

  it("leaves a shared-drive config without the key", () => {
    expect("myDriveFolderName" in parseConfig(VALID)).toBe(false);
  });

  it("refuses both keys together, naming them", () => {
    expect(() => parseConfig({ ...VALID, myDriveFolderName: "Demo finances" })).toThrow(
      'config: set "sharedDriveName" or "myDriveFolderName", not both',
    );
  });

  it("refuses neither key, naming them", () => {
    expect(() => parseConfig(NO_DRIVE)).toThrow(
      'config: set "sharedDriveName" (the shared drive) or "myDriveFolderName" (a My Drive folder, for the demo environment only)',
    );
  });

  it("refuses a blank or non-text name in either key", () => {
    expect(() => parseConfig({ ...VALID, sharedDriveName: " " })).toThrow(
      /"sharedDriveName" must be a non-empty string/,
    );
    expect(() => parseConfig({ ...MY_DRIVE, myDriveFolderName: "" })).toThrow(
      /"myDriveFolderName" must be a non-empty string/,
    );
    expect(() => parseConfig({ ...MY_DRIVE, myDriveFolderName: 7 })).toThrow(
      /"myDriveFolderName" must be a non-empty string/,
    );
  });
});

describe("resolveDriveTarget", () => {
  const withTest = parseConfig({ ...VALID, testDriveFolder: "Demo folder – TEST" });

  it("uses the test folder unless --production is passed", () => {
    expect(resolveDriveTarget(withTest, {})).toEqual({
      testFolder: "Demo folder – TEST",
      isProduction: false,
      label: "test folder Demo folder – TEST",
    });
    expect(resolveDriveTarget(withTest, { production: true })).toEqual({
      testFolder: null,
      isProduction: true,
      label: "PRODUCTION",
    });
  });

  it("refuses to fall back to the real folders when no test folder is configured", () => {
    expect(() => resolveDriveTarget(parseConfig(VALID), {})).toThrow(/testDriveFolder/);
    expect(resolveDriveTarget(parseConfig(VALID), { production: true }).isProduction).toBe(true);
  });
});

describe("monthFolderPath", () => {
  const config = parseConfig({ ...VALID, testDriveFolder: "Demo folder – TEST" });

  it("puts the test folder inside the year folder, above the month folders", () => {
    expect(monthFolderPath(config, resolveDriveTarget(config, {}), 2026, 7)).toEqual([
      "2026 Demo Finances",
      "Demo folder – TEST",
      "(7) July 2026 Receipts - Demo",
    ]);
    expect(monthFolderPath(config, resolveDriveTarget(config, { production: true }), 2026, 12)).toEqual([
      "2026 Demo Finances",
      "(12) December 2026 Receipts - Demo",
    ]);
  });
});

describe("fillTemplate", () => {
  it("builds folder and tab names", () => {
    expect(fillTemplate("({n}) {month} {year} Receipts - Demo", 2026, 7)).toBe("(7) July 2026 Receipts - Demo");
    expect(fillTemplate("({n}) {month} {year}", 2026, 12)).toBe("(12) December 2026");
    expect(fillTemplate("{year} Demo Finances", 2027, 1)).toBe("2027 Demo Finances");
  });

  it("rejects month 0 and 13", () => {
    expect(() => fillTemplate("{month}", 2026, 0)).toThrow();
    expect(() => fillTemplate("{month}", 2026, 13)).toThrow();
  });
});

describe("vendorAliasesFile", () => {
  it("defaults to config/vendor-aliases.json under the repo root", () => {
    expect(parseConfig(VALID).vendorAliasesFile).toBe(join(REPO_ROOT, "config/vendor-aliases.json"));
  });

  it("resolves a relative path against the repo root and keeps an absolute one", () => {
    expect(parseConfig({ ...VALID, vendorAliasesFile: "other/aliases.json" }).vendorAliasesFile).toBe(
      join(REPO_ROOT, "other/aliases.json"),
    );
    // An absolute path as this platform spells it: on Windows, with the drive.
    const absolute = resolve("/etc/aliases.json");
    expect(parseConfig({ ...VALID, vendorAliasesFile: absolute }).vendorAliasesFile).toBe(absolute);
    expect(() => parseConfig({ ...VALID, vendorAliasesFile: " " })).toThrow(/vendorAliasesFile/);
  });
});

describe("personalCards", () => {
  it("defaults to none, and keeps the listed last four digits", () => {
    expect(parseConfig(VALID).personalCards).toEqual([]);
    expect(parseConfig({ ...VALID, personalCards: ["1111", "2222"] }).personalCards).toEqual(["1111", "2222"]);
  });

  it("rejects an entry that is not four digits, and a list that is not a list", () => {
    expect(() => parseConfig({ ...VALID, personalCards: ["111"] })).toThrow(/personalCards/);
    expect(() => parseConfig({ ...VALID, personalCards: ["abcd"] })).toThrow(/personalCards/);
    expect(() => parseConfig({ ...VALID, personalCards: "1111" })).toThrow(/personalCards/);
  });
});

describe("receiptsInboxFolder", () => {
  const test = { testFolder: "Demo folder – TEST", isProduction: false, label: "test folder" };
  const real = { testFolder: null, isProduction: true, label: "PRODUCTION" };

  it("defaults to Receipts inbox, and rejects a blank name", () => {
    expect(parseConfig(VALID).receiptsInboxFolder).toBe("Receipts inbox");
    expect(parseConfig({ ...VALID, receiptsInboxFolder: "Scans" }).receiptsInboxFolder).toBe("Scans");
    expect(() => parseConfig({ ...VALID, receiptsInboxFolder: " " })).toThrow(/receiptsInboxFolder/);
  });

  it("puts the inbox beside the month folders: in the test folder, or in the year folder", () => {
    const c = parseConfig(VALID);
    expect(receiptsInboxPath(c, test, 2026)).toEqual(["2026 Demo Finances", "Demo folder – TEST", "Receipts inbox"]);
    expect(receiptsInboxPath(c, real, 2026)).toEqual(["2026 Demo Finances", "Receipts inbox"]);
  });

  it("follows a nested inbox folder written with slashes", () => {
    const c = parseConfig({ ...VALID, receiptsInboxFolder: "Demo scans/Split" });
    expect(receiptsInboxPath(c, real, 2026)).toEqual(["2026 Demo Finances", "Demo scans", "Split"]);
  });
});

describe("inboxYears", () => {
  const among =
    (...years: number[]) =>
    (year: number) =>
      years.includes(year);
  const all = () => true;

  it.each([
    ["22.12.2026", [2026]],
    ["31.12.2026", [2026]],
    ["01.01.2027", [2027, 2026]],
    ["04.01.2027", [2027, 2026]],
    ["31.03.2027", [2027, 2026]],
    ["01.04.2027", [2027]],
  ])("on %s, with every inbox there, gives %j", (day, years) => {
    expect(inboxYears(parseDate(day), all)).toEqual(years);
  });

  it.each(["04.01.2027", "01.04.2027", "31.12.2027"])(
    "on %s, while this year's inbox isn't made, gives last year's",
    (day) => {
      expect(inboxYears(parseDate(day), among(2025, 2026))).toEqual([2026]);
    },
  );

  it("leaves out last year when its inbox isn't there", () => {
    expect(inboxYears(parseDate("04.01.2027"), among(2025, 2027))).toEqual([2027]);
  });

  it("gives none when neither is there, never an older year", () => {
    expect(inboxYears(parseDate("04.01.2027"), among(2025))).toEqual([]);
    expect(inboxYears(parseDate("01.06.2027"), among(2025))).toEqual([]);
  });
});

describe("the tool spreadsheet IDs", () => {
  const BOTH = {
    ...VALID,
    testSpreadsheetId: "copy456",
    toolSpreadsheetId: "tool-prod",
    testToolSpreadsheetId: "tool-test",
  };

  it("are optional: a config of today's shape parses exactly as before, with both null", () => {
    const today = {
      ...VALID,
      testSpreadsheetId: "copy456",
      testDriveFolder: "TEST",
      receiptsInboxFolder: "Scans",
      personalCards: ["0007"],
    };
    const c = parseConfig(today);
    expect(c).toEqual({
      spreadsheetId: "abc123",
      testSpreadsheetId: "copy456",
      sharedDriveName: "Demo drive",
      testDriveFolder: "TEST",
      yearFolderTemplate: "{year} Demo Finances",
      monthFolderTemplate: "({n}) {month} {year} Receipts - Demo",
      vendorName: "Amazon",
      matchWindowDays: 3,
      reportsDir: c.reportsDir,
      vendorAliasesFile: join(REPO_ROOT, "config/vendor-aliases.json"),
      receiptsInboxFolder: "Scans",
      personalCards: ["0007"],
      otherSpreadsheetIds: [],
      toolSpreadsheetId: null,
      testToolSpreadsheetId: null,
    });
    expect(parseConfig({ ...today, toolSpreadsheetId: null, testToolSpreadsheetId: null })).toEqual(c);
  });

  it("reads both when given", () => {
    const c = parseConfig(BOTH);
    expect([c.toolSpreadsheetId, c.testToolSpreadsheetId]).toEqual(["tool-prod", "tool-test"]);
  });

  it("refuses a blank or non-text ID", () => {
    expect(() => parseConfig({ ...VALID, toolSpreadsheetId: " " })).toThrow(/"toolSpreadsheetId"/);
    expect(() => parseConfig({ ...VALID, testToolSpreadsheetId: 7 })).toThrow(/"testToolSpreadsheetId"/);
  });

  it("refuses the test copy's tool spreadsheet equal to production's", () => {
    expect(() => parseConfig({ ...BOTH, testToolSpreadsheetId: "tool-prod" })).toThrow(
      /"testToolSpreadsheetId" must not be the production tool spreadsheet/,
    );
  });

  it("refuses a tool spreadsheet that is a finance sheet", () => {
    expect(() => parseConfig({ ...BOTH, toolSpreadsheetId: "abc123" })).toThrow(
      /"toolSpreadsheetId" must not be a finance sheet/,
    );
    expect(() => parseConfig({ ...BOTH, testToolSpreadsheetId: "copy456" })).toThrow(
      /"testToolSpreadsheetId" must not be a finance sheet/,
    );
  });
});

describe("resolveToolSpreadsheet", () => {
  const both = parseConfig({
    ...VALID,
    testSpreadsheetId: "copy456",
    toolSpreadsheetId: "tool-prod",
    testToolSpreadsheetId: "tool-test",
  });

  it("picks production's with --production, else the test copy's", () => {
    expect(resolveToolSpreadsheet(both, { production: true })).toEqual({
      id: "tool-prod",
      isProduction: true,
      label: "PRODUCTION tool spreadsheet",
    });
    expect(resolveToolSpreadsheet(both, {})).toEqual({
      id: "tool-test",
      isProduction: false,
      label: "test tool spreadsheet tool-test",
    });
    expect(resolveToolSpreadsheet(both, { production: false }).id).toBe("tool-test");
  });

  it("goes with resolveSpreadsheet: --production picks both production spreadsheets, else both test ones", () => {
    for (const production of [true, false]) {
      expect(resolveToolSpreadsheet(both, { production }).isProduction).toBe(
        resolveSpreadsheet(both, { production }).isProduction,
      );
    }
  });

  it("never falls back to production's: without the test copy's ID it refuses", () => {
    const prodOnly = parseConfig({ ...VALID, toolSpreadsheetId: "tool-prod" });
    expect(() => resolveToolSpreadsheet(prodOnly, {})).toThrow(/No "testToolSpreadsheetId" in config.json/);
    expect(resolveToolSpreadsheet(prodOnly, { production: true }).id).toBe("tool-prod");
  });

  it("refuses --production without production's ID", () => {
    const testOnly = parseConfig({ ...VALID, testToolSpreadsheetId: "tool-test" });
    expect(() => resolveToolSpreadsheet(testOnly, { production: true })).toThrow(
      /No "toolSpreadsheetId" in config.json/,
    );
  });
});

describe("checkLiveSpreadsheet", () => {
  const production = { id: "p", isProduction: true, label: "PRODUCTION" };
  const copy = { id: "c", isProduction: false, label: "test copy c" };

  it("refuses a live production run without --production, with the Q15 wording", () => {
    expect(() => checkLiveSpreadsheet(production, { dryRun: false, production: false })).toThrow(
      "Refusing to write to PRODUCTION without --production (target: PRODUCTION). " +
        "Add testSpreadsheetId to config.json or pass --production.",
    );
  });

  it("allows a dry run, the test copy and --production", () => {
    expect(() => checkLiveSpreadsheet(production, { dryRun: true, production: false })).not.toThrow();
    expect(() => checkLiveSpreadsheet(copy, { dryRun: false, production: false })).not.toThrow();
    expect(() => checkLiveSpreadsheet(production, { dryRun: false, production: true })).not.toThrow();
  });
});

describe("checkLiveGmail (#218)", () => {
  it("refuses a live run without --production: Gmail has no test copy", () => {
    expect(() => checkLiveGmail({ dryRun: false, production: false })).toThrow(
      "Refusing to change Gmail without --production: Gmail has no test copy, so a live run changes production's mailbox. " +
        "Add --dry-run to see what would change, or pass --production.",
    );
  });

  it("allows a dry run, with or without --production", () => {
    expect(() => checkLiveGmail({ dryRun: true, production: false })).not.toThrow();
    expect(() => checkLiveGmail({ dryRun: true, production: true })).not.toThrow();
  });

  it("allows a live run with --production", () => {
    expect(() => checkLiveGmail({ dryRun: false, production: true })).not.toThrow();
  });
});

describe("the Amazon profiles (#69)", () => {
  it("keeps the app's profile apart from support's CLI profile, both under .profiles, neither inside the other", () => {
    const app = PATHS.appAmazonProfile;
    const cli = PATHS.amazonProfile;
    expect(app).toBe(join(REPO_ROOT, ".profiles/amazon-app"));
    expect(cli).toBe(join(REPO_ROOT, ".profiles/amazon"));
    expect(app.startsWith(`${cli}${sep}`)).toBe(false);
    expect(cli.startsWith(`${app}${sep}`)).toBe(false);
  });
});
