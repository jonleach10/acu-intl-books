// --production in My Drive mode (#337, criterion 5): refused before any Google call, in every entry point that takes
// the flag. The refusal itself is checkProductionAllowed (tests/config.test.ts). Here: the app's start refuses on the
// stand-in with no request sent, and each tool entry point that parses --production reaches the refusal before its
// first Google call, read from its source. The entry points are found, not listed. Synthetic data only.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startApp } from "../src/app/server/start";
import { parseConfig, REPO_ROOT } from "../src/shared/config";
import { programFromConfig } from "../src/shared/program";
import { startGoogleStandIn, type GoogleStandIn } from "./google-stand-in";
import { sourceFiles } from "./helpers/source-imports";

const REFUSAL = /Refusing --production: config.json names "myDriveFolderName"/;

const MY_DRIVE_PROGRAM = programFromConfig(
  parseConfig({
    spreadsheetId: "demo-finance-sheet",
    testSpreadsheetId: "demo-test-copy",
    toolSpreadsheetId: "demo-tool",
    testToolSpreadsheetId: "demo-tool-test",
    myDriveFolderName: "Demo finances",
    testDriveFolder: "Demo test",
    yearFolderTemplate: "{year} Demo Finances",
    monthFolderTemplate: "({n}) {month} {year} Receipts",
    vendorName: "Amazon",
    reportsDir: "/demo/reports",
  }),
);

let standIn: GoogleStandIn | null = null;
afterEach(async () => {
  await standIn?.stop();
  standIn = null;
});

describe("the app's start", () => {
  it("refuses --production in My Drive mode before it listens or calls Google", async () => {
    standIn = await startGoogleStandIn({ space: "my-drive" });
    await expect(
      startApp({
        program: MY_DRIVE_PROGRAM,
        production: true,
        port: 0,
        screens: "/demo/screens",
        signIn: { oauthClient: "/demo/oauth-client.json", googleToken: "/demo/google-token.json" },
        appAmazonProfile: "/demo/amazon",
        workFolder: "/demo/downloads",
        problemReports: "/demo/problem-reports",
        signature: "/demo/signature.png",
        codeRoot: "/demo",
        log: () => {},
        google: standIn.target,
      }),
    ).rejects.toThrow(REFUSAL);
    expect(standIn.requests).toEqual([]);
  });
});

/** Calls that refuse --production in My Drive mode: checkProductionAllowed, or a resolver that calls it. */
const REFUSES = /\b(checkProductionAllowed|resolveSpreadsheet|toolSpreadsheetFor|resolveToolSpreadsheet)\(/g;
/** Calls that reach Google: a sign-in, the real ports, a wrapper's opener, or the run lock, which reads the tool spreadsheet. */
const REACHES_GOOGLE = /\b(getAuthClient|realPorts|cliRunLocked|SharedDrive\.open\w*|new Sheets|new Gmail)\(/g;

/** Where the first unconditional match starts; a call after `? ` runs only on one branch, so it doesn't count. */
function firstUnconditional(source: string, pattern: RegExp): number {
  for (const m of source.matchAll(pattern)) {
    if (!/\?\s*$/.test(source.slice(0, m.index))) return m.index;
  }
  return -1;
}

const entryPoints = sourceFiles("src/tools")
  .filter((path) => path.endsWith("/index.ts"))
  .filter((path) => /production: \{ type: "boolean"/.test(readFileSync(join(REPO_ROOT, path), "utf8")));

describe("each tool entry point that takes --production", () => {
  it("is found", () => {
    // A floor, not a list: a new command that takes the flag is tested without being added here.
    expect(entryPoints).toContain("src/tools/tool-setup/index.ts");
  });

  it.each(entryPoints)("%s reaches the refusal before its first Google call", (path) => {
    const source = readFileSync(join(REPO_ROOT, path), "utf8");
    const refusal = firstUnconditional(source, REFUSES);
    const google = firstUnconditional(source, REACHES_GOOGLE);
    expect(refusal, "no unconditional refusal").toBeGreaterThanOrEqual(0);
    expect(google, "no Google call found").toBeGreaterThanOrEqual(0);
    expect(refusal).toBeLessThan(google);
  });
});
