// Whose a tool spreadsheet is, production's or the test copy's, from the spreadsheet itself, so a run whose ID in
// config.json names the other one refuses before it takes the run lock there (run-lock/lock.ts).
//
// tool-setup names a tool spreadsheet `<Tool folder> – settings and state`, and the test copy's Tool folder ends in
// ` (test copy)`. The name comes with the tab list a run reads anyway, so a test copy that still has its name costs no
// further read. Any other name can be a renamed test copy's, so its Settings are read too, one read more: the test
// copy's name a Test folder, production's leave it blank. The Tool folder's own name isn't looked at.

import { readSettings } from "./settings";
import type { CellInfo } from "./sheet-cells";

/** How a tool spreadsheet's name ends. */
export const TOOL_SPREADSHEET_SUFFIX = " – settings and state";

/** How the test copy's Tool folder ends, and so what comes before the suffix in its spreadsheet's name. */
export const TEST_COPY_MARK = " (test copy)";

export function toolFolderName(folderName: string, production: boolean): string {
  return production ? folderName : `${folderName}${TEST_COPY_MARK}`;
}

export function toolSpreadsheetName(toolFolder: string): string {
  return `${toolFolder}${TOOL_SPREADSHEET_SUFFIX}`;
}

export type Whose = "production" | "test copy";

/** Whose tool spreadsheet has this name, or null when it isn't one tool-setup gives. Pure. */
export function whoseByName(name: string): Whose | null {
  const trimmed = name.trim();
  if (!trimmed.endsWith(TOOL_SPREADSHEET_SUFFIX)) return null;
  return trimmed.slice(0, -TOOL_SPREADSHEET_SUFFIX.length).endsWith(TEST_COPY_MARK) ? "test copy" : "production";
}

/**
 * Whose Settings these are, or null when they don't say. A blank Test folder means production's only once the Shared
 * drive is filled in: before that, the Settings are only waiting for their values. Pure.
 */
export function whoseBySettings(cells: readonly (readonly CellInfo[])[]): Whose | null {
  const { testFolder, sharedDrive } = readSettings(cells).values;
  if (testFolder) return "test copy";
  return testFolder === null && sharedDrive ? "production" : null;
}

/**
 * Why a run for `expected` must not use the tool spreadsheet of this name, or null when it's the right one. `settings`
 * reads its Settings tab's cells, null when it has none. It isn't asked when the name settles it: when the name is the
 * other one's, or carries the test copy's mark. A name without the mark may be a renamed test copy's, so a production
 * run asks Settings as well, and goes by the name only when they don't say.
 */
export async function wrongToolSpreadsheet(
  expected: Whose,
  name: string,
  settings: () => Promise<readonly (readonly CellInfo[])[] | null>,
): Promise<string | null> {
  const byName = whoseByName(name);
  if (byName !== null && byName !== expected) return otherOne(expected, "its name", renameIt(expected));
  if (byName === "test copy") return null;
  const cells = await settings();
  const whose = (cells === null ? null : whoseBySettings(cells)) ?? byName;
  if (whose === expected) return null;
  if (whose !== null) {
    // A filled Test folder stops a production run whatever the name, so a rename wouldn't help there.
    const fix = expected === "production" ? "clear the Test folder in its Settings" : renameIt(expected);
    return otherOne(expected, "the Test folder in its Settings", fix);
  }
  return (
    `config.json's "${KEY[expected]}" names a spreadsheet that can't be recognized as ${OWNER[expected]} tool ` +
    "spreadsheet: neither its name nor its Settings say whose it is. Nothing was written. Check that ID. " +
    ifRight(renameIt(expected))
  );
}

const KEY = { production: "toolSpreadsheetId", "test copy": "testToolSpreadsheetId" } as const;
const OWNER = { production: "production's", "test copy": "the test copy's" } as const;

function otherOne(expected: Whose, by: string, fix: string): string {
  const other = expected === "production" ? "test copy" : "production";
  return (
    `config.json's "${KEY[expected]}" names ${OWNER[other]} tool spreadsheet, not ${OWNER[expected]}, going by ${by}. ` +
    `Nothing was written. Check that ID: it may be swapped with "${KEY[other]}". ${ifRight(fix)}`
  );
}

/** What to do when the ID is right after all. */
const ifRight = (fix: string) => `If the ID is right, ${fix}. Then run again.`;

function renameIt(expected: Whose): string {
  const ending =
    expected === "production"
      ? `"${TOOL_SPREADSHEET_SUFFIX}", without "${TEST_COPY_MARK.trim()}"`
      : `"${TEST_COPY_MARK}${TOOL_SPREADSHEET_SUFFIX}"`;
  return `rename the spreadsheet in Google Drive so its name ends in ${ending}`;
}
