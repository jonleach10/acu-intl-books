// npm run tool-setup -- [--dry-run] [--from-config] [--import-rules] [--folder-name <name>] [--production]
//
// Sets up the program's tool spreadsheet (#51, ADR 0001). Without --production: the test copy's, in the folder that
// holds the spreadsheet config.json names, or, before it names one, in a "<name> (test copy)" folder inside this year's
// test Drive folder. With --production: production's, in a "<name>" folder at the shared drive's root. Makes what is
// missing (the folder, the spreadsheet, each tab and each Settings row) and keeps what is there; --from-config fills
// blank Settings values from config.json, adds its finance sheet's year to the Finance sheets tab, and fills an empty
// Categories tab from that sheet's Category dropdown. It only reads the finance sheet, and is refused while config.json
// has no "legalName", which Settings need. --import-rules fills the Vendors,
// Credits and Tags tabs from the alias file, once: only while all three have no rule. It never writes over a filled cell.
// Prints the spreadsheet's ID for config.json. Writes a report, in dry runs too.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import {
  fillTemplate,
  loadConfig,
  resolveDriveTarget,
  resolveSpreadsheet,
  toolSpreadsheetFor,
} from "../../shared/config";
import { AuthError } from "../../shared/google-errors";
import { checkLegalName } from "../../shared/legal-name";
import { programFromConfig } from "../../shared/program";
import { realPorts } from "../../shared/real-ports";
import { todayIso } from "../../shared/report";
import { cliRunLocked } from "../../shared/run-lock/real";
import { settingValuesFrom } from "../../shared/settings";
import { VERSION } from "../../shared/version";
import { addLogSection, logRun, logsMade, runLogged } from "../../shared/write-path/cli";

import { buildToolSetupReport, toolSetupSummaryLine } from "./report";
import { aliasTableFrom } from "./rules";
import { refuseWrongSpreadsheet, runToolSetup, type ToolSetupOptions } from "./run";

const DEFAULT_FOLDER_NAME = "Finance tool";

try {
  const { values: args } = parseArgs({
    options: {
      "dry-run": { type: "boolean", default: false },
      "from-config": { type: "boolean", default: false },
      "import-rules": { type: "boolean", default: false },
      "folder-name": { type: "string", default: DEFAULT_FOLDER_NAME },
      production: { type: "boolean", default: false },
    },
  });
  const dryRun = args["dry-run"]!;
  const production = args.production!;
  const folderName = args["folder-name"]!.trim();
  if (folderName === "") throw new Error("--folder-name must not be empty");

  const program = programFromConfig(loadConfig());
  // Before anything is read or written: Settings would be left with a blank Legal name, and no run could start.
  if (args["from-config"]) checkLegalName(program);
  const drive = resolveDriveTarget(program, { production });
  const label = production ? "PRODUCTION" : "test copy";
  const parentPath = drive.testFolder
    ? [fillTemplate(program.yearFolderTemplate, new Date().getFullYear(), 1), drive.testFolder]
    : [];
  console.log(`${dryRun ? "DRY RUN — " : ""}Tool spreadsheet: ${label}`);

  const what = "Set up the tool spreadsheet";
  const toolSpreadsheet = toolSpreadsheetFor(program, { production });
  const setup: ToolSetupOptions = {
    dryRun,
    production,
    folderName,
    parentPath,
    fromConfig: args["from-config"] ? settingValuesFrom(program, { isProduction: production }) : null,
    knownId: production ? program.toolSpreadsheetId : program.testToolSpreadsheetId,
    driveRoot: program,
  };
  const finance = () => resolveSpreadsheet(program, { production });
  // Read before anything else, so a file that can't be read stops the run with nothing locked or written.
  const now = new Date();
  const rulesFrom = args["import-rules"]
    ? {
        table: aliasTableFrom(readFileSync(program.vendorAliasesFile, "utf8")),
        today: { year: now.getFullYear(), month: now.getMonth() + 1, day: now.getDate() },
      }
    : null;
  await refuseWrongSpreadsheet(realPorts(program).openDrive, setup);
  // It makes the Run lock tab, so it takes the lock only once the tab is there; until then it isn't logged (Q14 (a)).
  const { result, reportPath } = await cliRunLocked(
    program,
    { tool: "tool-setup", what, readOnly: dryRun, production, lockIfPresent: true },
    async (run) => {
      const logging = logRun(realPorts(program), run, {
        via: "CLI tool-setup",
        why: what,
        dryRun,
        toolSpreadsheet,
        version: VERSION,
      });
      const { result, log } = await runLogged(
        logging,
        async (ports, keys) =>
          runToolSetup(
            {
              drive: await ports.openDrive(),
              openSheets: (id) =>
                ports.openSheets({ id, isProduction: production, label: `${label} tool spreadsheet` }),
              ...(args["from-config"]
                ? {
                    categoriesFrom: { openFinanceSheet: () => ports.openSheets(finance()), program },
                    financeSheetFrom: {
                      // Without a test sheet it falls back to production's, for tools that only read.
                      spreadsheetId: finance().isProduction === production ? finance().id : null,
                      openFinanceSheet: () => ports.openSheets(finance()),
                    },
                  }
                : {}),
              ...(rulesFrom ? { rulesFrom } : {}),
              keys,
              shouldStop: run.shouldStop,
            },
            setup,
          ),
        toolSetupSummaryLine,
      );
      const made = await logsMade(logging, { dryRun, toolSpreadsheet, year: new Date().getFullYear() });
      const today = todayIso();
      const base = `tool-setup-${today}${dryRun ? "-dry-run" : ""}${production ? "" : "-test-copy"}`;
      let name = `${base}.md`;
      for (let n = 2; existsSync(join(program.reportsDir, name)); n++) name = `${base}-${n}.md`;
      const report = addLogSection(
        buildToolSetupReport(result, { today, label }, [["Logs made", made], ...log.summaryRows]),
        log,
      ).paragraph(`Run lock: ${run.lockLine}`);
      return { result, reportPath: report.write(program.reportsDir, name) };
    },
  );

  console.log(`\n${toolSetupSummaryLine(result)}`);
  if (result.spreadsheet.id !== null) {
    console.log(
      `Tool spreadsheet ID: ${result.spreadsheet.id} (config.json: "${production ? "toolSpreadsheetId" : "testToolSpreadsheetId"}")`,
    );
  }
  for (const p of result.problems) console.log(`PROBLEM: ${p}`);
  console.log(`Report: ${reportPath}`);
  if (result.problems.length > 0) process.exitCode = 1;
} catch (err) {
  console.error(err instanceof AuthError || err instanceof Error ? err.message : err);
  process.exitCode = 1;
}
