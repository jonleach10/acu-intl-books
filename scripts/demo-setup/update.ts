// demo:setup's Settings update (#338): brings an existing demo world's tool spreadsheet up to date, for a world made
// before demo:setup filled every Settings row. It runs only where demo:setup runs (My Drive mode, never --production),
// refusing both before any port call, and only on a demo world demo:setup made: the year folder, the finance sheet
// and the tool spreadsheet are there.
//
// It makes the Bank statements folder where it is missing, and uploads the demo blank form where it is missing and
// the Blank form row is empty, then fills Settings, an empty Categories tab and empty rule tabs
// through tool-setup's run function, with the finance sheet's row, which fills only empty cells and never writes over a filled one (invariant
// 4). It never deletes. A world already up to date gets no write call at all, so a second run is a no-op.

import { SETTINGS } from "../../src/shared/settings";
import {
  toolFolderName,
  type ToolSetupResult,
  toolSpreadsheetName,
  runToolSetup,
} from "../../src/tools/tool-setup/run";
import {
  checkDemoSetupAllowed,
  type DemoSetupDrive,
  type DemoSetupOptions,
  type DemoSetupPorts,
  demoRules,
  demoSettingValues,
  demoWorld,
  FINANCE_SHEET_NAME,
  findOrUploadBlankForm,
  makeFolderPath,
  TOOL_FOLDER_NAME,
} from "./run";

export interface DemoSettingsUpdateResult {
  dryRun: boolean;
  seed: number;
  toolSpreadsheet: { name: string; id: string };
  /** Folder paths from the root that were missing and were made (a dry run: would be). */
  foldersMade: string[][];
  /**
   * The demo blank form, for an empty Blank form row. `uploaded`: it wasn't there and was uploaded (a dry run: would
   * be, with no ID). Null when the row is filled already, so the form isn't looked for or uploaded.
   */
  blankForm: { name: string; id: string | null; uploaded: boolean } | null;
  /** Settings whose empty Value was filled (a dry run: would be), by name. */
  valuesFilled: string[];
  /** The year the finance sheet was given a row for in the Finance sheets tab (a dry run: would be); null for none. */
  financeSheetAdded: number | null;
  /** The rows an empty Categories tab was given (a dry run: would be), by name. */
  categoriesAdded: string[];
  /** How many vendor, credit and tag rules empty rule tabs were given (a dry run: would be). */
  rulesImported: number;
  /** What tool-setup's validation still asks for afterwards; empty when every writing run may start. */
  settingsLeft: string[];
}

/**
 * Stands in for the blank form's ID in a dry run, so the dry run fills what the live run will. A live run passes it
 * only when the Blank form row is filled, where tool-setup writes no value.
 */
const DRY_RUN_FORM_ID = "dry-run-blank-form";

/** The Settings row the demo blank form's ID fills. */
const BLANK_FORM_SETTING = SETTINGS.find((s) => s.key === "blankForm")!.name;

export async function runDemoSettingsUpdate(
  ports: DemoSetupPorts,
  opts: DemoSetupOptions,
): Promise<DemoSettingsUpdateResult> {
  checkDemoSetupAllowed(opts);
  const world = await demoWorld(opts);
  const { drive } = ports;
  const root = drive.driveId;

  // Only a demo world demo:setup made: its year folder and finance sheet at the root, its tool spreadsheet in the
  // test folder.
  const toolFolder = toolFolderName(TOOL_FOLDER_NAME, false);
  const toolName = toolSpreadsheetName(toolFolder);
  const financeId = await drive.findSpreadsheet(root, FINANCE_SHEET_NAME);
  const testId = await findFolderPath(drive, [world.yearFolder, world.testFolder]);
  const toolFolderId = testId === null ? null : await drive.findFolder(testId, toolFolder);
  const toolId = toolFolderId === null ? null : await drive.findSpreadsheet(toolFolderId, toolName);
  const missing = [
    financeId === null ? `the finance sheet "${FINANCE_SHEET_NAME}"` : null,
    testId === null ? `the folder "${world.yearFolder}/${world.testFolder}"` : null,
    testId !== null && toolId === null ? `the tool spreadsheet "${toolName}"` : null,
  ].filter((s) => s !== null);
  if (missing.length > 0) {
    throw new Error(
      `The drive's root holds no demo world: there is no ${missing.join(", no ")}. Make one with demo:setup first.`,
    );
  }

  const foldersMade: string[][] = [];
  if ((await findFolderPath(drive, world.bankStatementsPath)) === null) {
    if (!opts.dryRun) {
      await makeFolderPath(drive, world.bankStatementsPath);
      ports.log(`Folder: ${world.bankStatementsPath.join(" / ")}`);
    }
    foldersMade.push(world.bankStatementsPath);
  }
  // What tool-setup would fill, read first, so a world already up to date gets no write call.
  const setup = (dryRun: boolean, blankFormId: string) =>
    runToolSetup(
      {
        drive,
        openSheets: ports.openSheets,
        categoriesFrom: { openFinanceSheet: () => ports.openSheets(financeId!), program: world.demoProgram },
        financeSheetFrom: { spreadsheetId: financeId!, openFinanceSheet: () => ports.openSheets(financeId!) },
        rulesFrom: demoRules(world),
      },
      {
        dryRun,
        production: false,
        folderName: TOOL_FOLDER_NAME,
        parentPath: [world.yearFolder, world.testFolder],
        fromConfig: demoSettingValues(world, financeId!, blankFormId),
        knownId: toolId,
        driveRoot: opts.program,
      },
    );
  const plan = await setup(true, DRY_RUN_FORM_ID);
  // The demo form is looked for, and uploaded where it is missing, only when the Blank form row is empty: a filled
  // row keeps its own form, and an upload no row uses would be a file left over.
  const blankForm = plan.valuesFilled.includes(BLANK_FORM_SETTING)
    ? await findOrUploadBlankForm(ports, { localDir: opts.localDir, dryRun: opts.dryRun })
    : null;
  const changes =
    plan.tabsAdded.length +
    plan.rowsAdded.length +
    plan.valuesFilled.length +
    (plan.financeSheetAdded === null ? 0 : 1) +
    plan.categoriesAdded.length +
    rulesIn(plan);
  const done = opts.dryRun || changes === 0 ? plan : await setup(false, blankForm?.id ?? DRY_RUN_FORM_ID);
  if (done.problems.length > 0) throw new Error(`tool-setup: ${done.problems.join(" ")}`);
  for (const name of opts.dryRun ? [] : done.valuesFilled) ports.log(`Filled ${name}`);

  return {
    dryRun: opts.dryRun,
    seed: opts.seed,
    toolSpreadsheet: { name: toolName, id: toolId! },
    foldersMade,
    blankForm,
    valuesFilled: done.valuesFilled,
    financeSheetAdded: done.financeSheetAdded,
    categoriesAdded: done.categoriesAdded,
    rulesImported: rulesIn(done),
    settingsLeft: done.settings.filter((p) => p.level === "error").map((p) => p.message),
  };
}

const rulesIn = ({ rules }: ToolSetupResult): number => (rules ? rules.vendors + rules.credits + rules.tags : 0);

/** The folder at a path from the drive's root, or null where one is missing. */
async function findFolderPath(
  drive: Pick<DemoSetupDrive, "driveId" | "findFolder">,
  path: readonly string[],
): Promise<string | null> {
  let id: string | null = drive.driveId;
  for (const name of path) {
    id = await drive.findFolder(id, name);
    if (id === null) return null;
  }
  return id;
}
