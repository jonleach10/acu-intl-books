import { describe, expect, it } from "vitest";
import { parseConfig, resolveDriveTarget } from "../src/shared/config";
import { type Program, programFromConfig } from "../src/shared/program";
import { sharingTargets } from "../src/tools/sharing-check/targets";

// Made-up IDs and folder names only.
const config = parseConfig({
  spreadsheetId: "sheet-prod",
  testSpreadsheetId: "sheet-test",
  sharedDriveName: "Example Drive",
  testDriveFolder: "Test copy",
  yearFolderTemplate: "{year} Finance",
  monthFolderTemplate: "{month} {year}",
  vendorName: "Example Shop",
  reportsDir: "/reports",
  receiptsInboxFolder: "Inbox",
  toolSpreadsheetId: "tool-prod",
  testToolSpreadsheetId: "tool-test",
});
const program: Program = { ...programFromConfig(config), bankStatementsFolder: "Bank statements" };
const production = resolveDriveTarget(program, { production: true });
const testCopy = resolveDriveTarget(program, { production: false });

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

describe("sharingTargets: production", () => {
  const plan = sharingTargets(program, production, 2026);

  it("lists the drive, the finance sheet, the year folder, each month, the inbox, Bank statements and the tool's places", () => {
    expect(plan.places.map((p) => [p.kind, p.label, p.find])).toEqual([
      ["drive", "Shared drive Example Drive", { by: "drive" }],
      ["spreadsheet", "Spreadsheet (PRODUCTION)", { by: "id", id: "sheet-prod" }],
      ["year", "2026 Finance", { by: "path", path: ["2026 Finance"] }],
      ...MONTHS.map((m) => ["month", `${m} 2026`, { by: "path", path: ["2026 Finance", `${m} 2026`] }]),
      ["inbox", "Inbox 2026 Finance / Inbox", { by: "path", path: ["2026 Finance", "Inbox"] }],
      ["bank-statements", "2026 Finance / Bank statements", { by: "path", path: ["2026 Finance", "Bank statements"] }],
      ["tool-folder", "Tool folder", { by: "parent", of: "tool-prod" }],
      ["tool-spreadsheet", "PRODUCTION tool spreadsheet", { by: "id", id: "tool-prod" }],
      ["log", "Log 2026", { by: "name-in-parent", of: "tool-prod", name: "Log 2026" }],
    ]);
    expect(plan.skipped).toEqual([]);
  });

  it("skips a missing month folder quietly and notes every other missing place", () => {
    expect(plan.places.filter((p) => p.whenMissing === "skip").map((p) => p.kind)).toEqual(MONTHS.map(() => "month"));
    expect(plan.places.filter((p) => p.whenMissing === "note")).toHaveLength(8);
  });
});

describe("sharingTargets: the test copy", () => {
  const plan = sharingTargets(program, testCopy, 2026);

  it("lists the test copy's own places, with the test folder in place of the year folder", () => {
    expect(plan.places.map((p) => [p.kind, p.label, p.find])).toEqual([
      ["drive", "Shared drive Example Drive", { by: "drive" }],
      ["spreadsheet", "Spreadsheet (test copy sheet-test)", { by: "id", id: "sheet-test" }],
      ["test-folder", "2026 Finance / Test copy", { by: "path", path: ["2026 Finance", "Test copy"] }],
      ...MONTHS.map((m) => ["month", `${m} 2026`, { by: "path", path: ["2026 Finance", "Test copy", `${m} 2026`] }]),
      ["inbox", "Inbox 2026 Finance / Test copy / Inbox", { by: "path", path: ["2026 Finance", "Test copy", "Inbox"] }],
      [
        "bank-statements",
        "2026 Finance / Test copy / Bank statements",
        { by: "path", path: ["2026 Finance", "Test copy", "Bank statements"] },
      ],
      ["tool-folder", "Tool folder", { by: "parent", of: "tool-test" }],
      ["tool-spreadsheet", "test tool spreadsheet tool-test", { by: "id", id: "tool-test" }],
      ["log", "Log 2026", { by: "name-in-parent", of: "tool-test", name: "Log 2026" }],
    ]);
    expect(plan.skipped).toEqual([]);
  });

  it("never names production's year folder, finance sheet or tool spreadsheet", () => {
    const finds = plan.places.map((p) => JSON.stringify(p.find));
    expect(finds).not.toContain(JSON.stringify({ by: "path", path: ["2026 Finance"] }));
    expect(finds.join()).not.toContain("sheet-prod");
    expect(finds.join()).not.toContain("tool-prod");
    expect(plan.places.map((p) => p.kind)).not.toContain("year");
  });

  it("checks no finance sheet when the program names no test copy, rather than production's", () => {
    const noTestSheet = sharingTargets({ ...program, testSpreadsheetId: null }, testCopy, 2026);
    expect(noTestSheet.places.map((p) => p.kind)).not.toContain("spreadsheet");
    expect(JSON.stringify(noTestSheet.places)).not.toContain("sheet-prod");
    expect(noTestSheet.skipped).toEqual(["No test copy of the finance sheet is set, so it wasn't checked."]);
  });
});

describe("sharingTargets: settings not set", () => {
  it("leaves out Bank statements when the setting is empty, and says so", () => {
    const plan = sharingTargets({ ...program, bankStatementsFolder: null }, production, 2026);
    expect(plan.places.map((p) => p.kind)).not.toContain("bank-statements");
    expect(plan.skipped).toEqual(["No Bank statements folder is set, so it wasn't checked."]);
  });

  it("leaves out the Tool folder, the tool spreadsheet and the log when there's no tool spreadsheet, and says so", () => {
    const plan = sharingTargets({ ...program, testToolSpreadsheetId: null }, testCopy, 2026);
    expect(plan.places.map((p) => p.kind).filter((k) => k.startsWith("tool") || k === "log")).toEqual([]);
    expect(plan.skipped).toEqual([
      "No tool spreadsheet is set, so the Tool folder, the tool spreadsheet and the log weren't checked.",
    ]);
  });

  it("reads the year's log by the year asked for", () => {
    const plan = sharingTargets(program, production, 2027);
    expect(plan.places.find((p) => p.kind === "log")?.find).toEqual({
      by: "name-in-parent",
      of: "tool-prod",
      name: "Log 2027",
    });
  });
});

describe("sharingTargets: My Drive mode (#337)", () => {
  it("labels the drive as the My Drive folder that takes the shared drive's place, never a blank shared drive", () => {
    const myDrive: Program = { ...program, sharedDriveName: "", myDriveFolderName: "Example folder" };
    expect(sharingTargets(myDrive, testCopy, 2026).places[0]).toMatchObject({
      kind: "drive",
      label: "My Drive folder Example folder",
      find: { by: "drive" },
    });
  });
});
