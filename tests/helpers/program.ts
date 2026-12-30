// A made-up program for the tests: its folders match the paths the receipts-inbox and amazon-receipts tests
// build (YEAR_FOLDER, the "TEST" folder, "(6) June Receipts"). Synthetic data only.

import { parseConfig } from "../../src/shared/config";
import { type Program, programFromConfig } from "../../src/shared/program";

export const TEST_PROGRAM: Program = programFromConfig(
  parseConfig(
    {
      spreadsheetId: "production",
      testSpreadsheetId: "copy",
      sharedDriveName: "Test drive",
      testDriveFolder: "TEST",
      yearFolderTemplate: "{year} Demo Finances",
      monthFolderTemplate: "({n}) {month} Receipts",
      vendorName: "Amazon",
      reportsDir: "/reports",
      personalCards: ["1111"],
    },
    "test program",
  ),
);
