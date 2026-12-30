// npm run demo:setup -- [--seed <n>] [--dry-run] [--update-settings]
//
// Writes the sandbox's demo world for one seed (1 unless given) to the demo environment: a test account's own My Drive
// folder. For that environment only: it refuses shared-drive mode and --production before it signs in. It prints the
// IDs for the config.json of the checkout signed in as that account and never writes config.json itself. The
// bank export, the scans and the blank form are written to a folder in the reports folder first, as Drive's upload
// reads from disk. With --update-settings it makes no new world: it brings an existing one's Settings up to date,
// filling only empty rows (update.ts). The logic is in run.ts and update.ts.

import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { loadConfig } from "../../src/shared/config";
import { AuthError } from "../../src/shared/google-errors";
import { programFromConfig } from "../../src/shared/program";
import { realPorts } from "../../src/shared/real-ports";
import { checkDemoSetupAllowed, type DemoSetupPorts, runDemoSetup } from "./run";
import { runDemoSettingsUpdate } from "./update";

try {
  const { values: args } = parseArgs({
    options: {
      seed: { type: "string", default: "1" },
      "dry-run": { type: "boolean", default: false },
      "update-settings": { type: "boolean", default: false },
      production: { type: "boolean", default: false },
    },
  });
  if (!/^\d+$/.test(args.seed!) || !Number.isSafeInteger(Number(args.seed))) {
    throw new Error(`--seed must be a whole number from 0, not "${args.seed}"`);
  }
  const seed = Number(args.seed);
  const dryRun = args["dry-run"]!;
  const production = args.production!;
  const updateSettings = args["update-settings"]!;

  const program = programFromConfig(loadConfig());
  // My Drive mode is config.json's myDriveFolderName; realPorts opens that folder from the same program.
  const folder = checkDemoSetupAllowed({ program, production });
  const what = updateSettings ? "demo:setup's Settings update" : "demo:setup";
  console.log(`${dryRun ? "DRY RUN — " : ""}${what}, seed ${seed}, in the My Drive folder "${folder}"`);

  const real = realPorts(program);
  const ports: DemoSetupPorts = {
    drive: await real.openDrive(),
    openSheets: (id) => real.openSheets({ id, isProduction: false, label: `demo sheet ${id}` }),
    writeFile: async (path, bytes) => {
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, bytes);
    },
    log: (line) => console.log(line),
  };
  const opts = { production, dryRun, seed, program, localDir: join(program.reportsDir, `demo-setup-seed-${seed}`) };

  if (updateSettings) {
    const result = await runDemoSettingsUpdate(ports, opts);
    const would = dryRun ? "Would " : "";
    const made = result.foldersMade.length;
    console.log(`\n${would}${dryRun ? "make" : "Made"} ${made} folder path${made === 1 ? "" : "s"}.`);
    console.log(
      result.blankForm === null
        ? "The Blank form row is filled already."
        : result.blankForm.uploaded
          ? `${would}${dryRun ? "upload" : "Uploaded"} the blank form.`
          : "The blank form is there already.",
    );
    const filled = result.valuesFilled.length;
    const names = filled > 0 ? `: ${result.valuesFilled.join(", ")}` : "";
    console.log(`${would}${dryRun ? "fill" : "Filled"} ${filled} Settings row${filled === 1 ? "" : "s"}${names}.`);
    const sheets = result.financeSheetAdded === null ? 0 : 1;
    console.log(`${would}${dryRun ? "add" : "Added"} ${sheets} Finance sheets row${sheets === 1 ? "" : "s"}.`);
    const categories = result.categoriesAdded.length;
    console.log(`${would}${dryRun ? "add" : "Added"} ${categories} Categories row${categories === 1 ? "" : "s"}.`);
    console.log(`${would}${dryRun ? "import" : "Imported"} ${result.rulesImported} vendor, credit and tag rules.`);
    console.log(`${result.settingsLeft.length} Settings rows left to fill in.`);
    for (const line of result.settingsLeft) console.log(`  ${line}`);
    if (result.settingsLeft.length > 0) process.exitCode = 1;
  } else {
    const result = await runDemoSetup(ports, opts);
    const made = dryRun ? "Would make" : "Made";
    console.log(
      `\n${made} ${result.folders.length} folder paths, the finance sheet "${result.financeSheet.name}" and the tool spreadsheet.`,
    );
    console.log(
      dryRun
        ? `Would import the bank export and upload ${result.uploads.length} files and the blank form.`
        : `Imported ${result.imported} rows and uploaded ${result.uploads.length} files and the blank form.`,
    );
    if (!dryRun) {
      console.log(`\nFor the demo environment's config.json:\n${JSON.stringify(result.config, null, 2)}`);
      console.log('Leave "spreadsheetId" as it is: My Drive mode refuses --production, so no tool opens it.');
    }
  }
} catch (err) {
  console.error(err instanceof AuthError || err instanceof Error ? err.message : err);
  process.exitCode = 1;
}
