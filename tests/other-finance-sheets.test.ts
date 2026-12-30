// The program's other finance sheets, such as another year's: config.json's otherSpreadsheetIds. Each check that protects
// production's sheet protects them too. Nothing here reaches Google or reads the real config. Synthetic IDs only.

import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import {
  checkLiveSpreadsheet,
  isProductionSheet,
  parseConfig,
  REPO_ROOT,
  resolveSpreadsheet,
} from "../src/shared/config";
import { launchFromDataFolder } from "../src/shared/program";
import { checkLiveTargets } from "../src/tools/amazon-receipts/sheet-rows";

const THIS_YEAR = "demo-sheet-this-year";
const NEXT_YEAR = "demo-sheet-next-year";
const LAST_YEAR = "demo-sheet-last-year";
const TEST_COPY = "demo-test-copy";

/** The config of the folder that works on this year's sheet. */
const RAW = {
  spreadsheetId: THIS_YEAR,
  testSpreadsheetId: TEST_COPY,
  otherSpreadsheetIds: [NEXT_YEAR, LAST_YEAR],
  sharedDriveName: "Made-up shared drive",
  testDriveFolder: "TEST",
  yearFolderTemplate: "{year} Demo Finances",
  monthFolderTemplate: "({n}) {month} {year} Receipts",
  vendorName: "Some vendor",
  reportsDir: "/nowhere/reports",
  toolSpreadsheetId: "demo-tool",
  testToolSpreadsheetId: "demo-tool-test",
};

describe("otherSpreadsheetIds in config.json", () => {
  const parse = (over: Record<string, unknown>) => parseConfig({ ...RAW, ...over });

  it("reads the list, and none when it's absent, null or empty", () => {
    expect(parse({}).otherSpreadsheetIds).toEqual([NEXT_YEAR, LAST_YEAR]);
    for (const none of [undefined, null, []])
      expect(parse({ otherSpreadsheetIds: none }).otherSpreadsheetIds).toEqual([]);
  });

  it.each([
    ["one ID that isn't in a list", NEXT_YEAR],
    ["an object", { "2027": NEXT_YEAR }],
    ["a blank text", [NEXT_YEAR, " "]],
    ["an empty text", [""]],
    ["a number", [7]],
    ["null", [null]],
    // Each of these would never equal a sheet's ID, so it would protect nothing.
    ["an ID with a space round it", [`${NEXT_YEAR} `]],
    ["a sheet's link", [`https://docs.google.com/spreadsheets/d/${NEXT_YEAR}/edit`]],
  ])("refuses %s", (_, value) => {
    expect(() => parse({ otherSpreadsheetIds: value })).toThrow(
      'config: "otherSpreadsheetIds" must be a list of spreadsheet IDs, each the long ID in the sheet URL, or absent',
    );
  });

  it.each(["spreadsheetId", "testSpreadsheetId", "toolSpreadsheetId", "testToolSpreadsheetId"] as const)(
    "refuses the ID that is %s, naming the key and not the ID",
    (key) => {
      const listed = () => parse({ otherSpreadsheetIds: [NEXT_YEAR, RAW[key]] });
      expect(listed).toThrow(`config: "otherSpreadsheetIds" must not list "${key}"`);
      expect(listed).not.toThrow(RAW[key]);
    },
  );

  it("the installed app's launch program knows no other sheet: it never reads config.json", () => {
    expect(launchFromDataFolder("demo-tool").otherSpreadsheetIds).toEqual([]);
  });
});

describe("a listed sheet is production", () => {
  const config = parseConfig(RAW);

  it("isProductionSheet: the folder's own sheet and each listed one, never the test copy or an unknown sheet", () => {
    for (const id of [THIS_YEAR, NEXT_YEAR, LAST_YEAR]) expect(isProductionSheet(config, id), id).toBe(true);
    for (const id of [TEST_COPY, "demo-other", ""]) expect(isProductionSheet(config, id), id).toBe(false);
  });

  it("--spreadsheet with it is a production target, whose label says it isn't this folder's sheet", () => {
    expect(resolveSpreadsheet(config, { spreadsheet: NEXT_YEAR })).toEqual({
      id: NEXT_YEAR,
      isProduction: true,
      otherSheet: true,
      // No ID: the label goes into refusals and reports.
      label: "PRODUCTION (another finance sheet)",
    });
  });

  it("the other targets are as they were: production's own sheet, the test copy and an unknown sheet", () => {
    const without = parseConfig({ ...RAW, otherSpreadsheetIds: undefined });
    for (const opts of [{}, { production: true }, { spreadsheet: THIS_YEAR }, { spreadsheet: "demo-other" }]) {
      expect(resolveSpreadsheet(config, opts)).toStrictEqual(resolveSpreadsheet(without, opts));
    }
    expect(resolveSpreadsheet(config, { spreadsheet: THIS_YEAR })).toStrictEqual({
      id: THIS_YEAR,
      isProduction: true,
      label: "PRODUCTION",
    });
  });

  it("--production still picks this folder's sheet, and still refuses --spreadsheet with it", () => {
    expect(resolveSpreadsheet(config, { production: true }).id).toBe(THIS_YEAR);
    expect(() => resolveSpreadsheet(config, { spreadsheet: NEXT_YEAR, production: true })).toThrow(
      "Name a spreadsheet or use production, not both",
    );
  });

  // "Pass --production" is right for this folder's sheet and wrong here: the run would write to this folder's year.
  const ADVICE = 'Run it in the folder whose config.json has this sheet as "spreadsheetId".';

  it("a live run is refused, saying where to run it and never to pass --production; a dry run is allowed", () => {
    const target = resolveSpreadsheet(config, { spreadsheet: NEXT_YEAR });
    expect(() => checkLiveSpreadsheet(target, { dryRun: true, production: false })).not.toThrow();
    expect(() => checkLiveSpreadsheet(target, { dryRun: false, production: false })).toThrow(
      `Refusing to write to PRODUCTION without --production (target: ${target.label}). ${ADVICE}`,
    );
  });

  it("the check with a Drive target says the same, and refuses the real folders with it", () => {
    const sheet = resolveSpreadsheet(config, { spreadsheet: NEXT_YEAR });
    const drive = { testFolder: "TEST", isProduction: false, label: "test folder TEST" };
    const targets = { sheet, drive, production: false };
    expect(() => checkLiveTargets(targets, true)).not.toThrow();
    expect(() => checkLiveTargets(targets, false)).toThrow(
      `Refusing to write to PRODUCTION without --production (target: ${sheet.label}). ${ADVICE}`,
    );
    expect(() => checkLiveTargets({ ...targets, realFolders: true }, true)).toThrow(
      `The real month folders are for a sheet other than production. ${ADVICE}`,
    );
  });
});

describe("no check asks another way", () => {
  /** Every .ts file under a folder of the repo. */
  const sources = ["src", "scripts"].flatMap((folder) =>
    readdirSync(join(REPO_ROOT, folder), { recursive: true, withFileTypes: true })
      .filter((f) => f.isFile() && /\.tsx?$/.test(f.name))
      .map((f) => relative(REPO_ROOT, join(f.parentPath, f.name)).replaceAll("\\", "/")),
  );
  /** A comparison with a config's production ID, such as `id === config.spreadsheetId`. */
  const COMPARES = /[!=]==\s*\w+\.spreadsheetId\b|\w+\.spreadsheetId\s*[!=]==/;

  it("finds the one comparison with production's sheet, in config.ts", () => {
    const comparing = sources.filter((path) => COMPARES.test(readFileSync(join(REPO_ROOT, path), "utf8")));
    expect(comparing).toEqual(["src/shared/config.ts"]);
  });

  /** A parseArgs option named spreadsheet, however it is laid out. */
  const TAKES_SPREADSHEET = /\bspreadsheet["']?\s*:\s*\{\s*type\s*:/;

  // One that does could write to another year's sheet: it has to pick its target with resolveSpreadsheet, and be run here
  // against a listed sheet, before it is let through.
  it("no command takes --spreadsheet", () => {
    expect(TAKES_SPREADSHEET.test('options: { spreadsheet: { type: "string" } }')).toBe(true);
    expect(sources.filter((path) => TAKES_SPREADSHEET.test(readFileSync(join(REPO_ROOT, path), "utf8")))).toEqual([]);
  });
});
