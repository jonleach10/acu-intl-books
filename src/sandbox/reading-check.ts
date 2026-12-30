// Step 7's run of the app's reading step (docs/sandbox.md, The run) on the inbox as `pull` left it, from each document's own
// text. The two faint scans have none, and the fake of the Mac's reader finds none on them either. The bank's export is
// read from a Drive of its own, as the app's import keeps it, since step 3's import keeps none. Nothing of it is stored: the
// fake reader still fills the manifest. Demo data only.

import { bankStatementsPath, type DriveTarget } from "../shared/config";
import { parseDate } from "../shared/dates";
import type { SheetsPorts } from "../shared/ports";
import type { Program } from "../shared/program";
import { startSteps } from "../shared/run-steps";
import { KeptExports } from "../tools/import-bank-statement/kept-exports";
import type { Manifest } from "../tools/receipts-inbox/manifest";
import { readingStep, type ReadingStepResult } from "../tools/receipts-inbox/reading-step";
import type { DemoData } from "./demo-data/types";
import type { MemoryDisk } from "./fakes/disk";
import { FakeInboxDrive } from "./fakes/drive";
import { FakeMacText } from "./fakes/mac-text";
import { memoryScanDisk } from "./fakes/scan-disk";
import { FakeScanStore } from "./fakes/scan-store";

export interface ReadingRun {
  result: ReadingStepResult;
  /** What it said, in one line: "14 receipts read, 11 with a bank line, 3 to look at". */
  said: string;
}

export async function runReading(
  manifest: Manifest,
  { aliases, bank, config }: Pick<DemoData, "aliases" | "bank" | "config">,
  { program, target }: { program: Program; target: DriveTarget },
  { sheets, disk }: { sheets: Pick<SheetsPorts, "listTabs" | "readTabs">; disk: MemoryDisk },
): Promise<ReadingRun> {
  const drive = new FakeInboxDrive();
  const folder = drive.addPath(bankStatementsPath(program, target, config.year, program.bankStatementsFolder!));
  drive.putFile(folder, bank.fileName, new TextEncoder().encode(bank.text), "text/csv");

  const said: string[] = [];
  const given: ReadingStepResult[] = [];
  const step = readingStep(
    {
      scans: new FakeScanStore(manifest),
      mac: new FakeMacText(),
      disk: memoryScanDisk(disk),
      sheets: [sheets],
      bank: new KeptExports(drive, { program, target }),
    },
    {
      program,
      rules: aliases.vendors,
      arrived: new Map(),
      stored: [],
      today: parseDate(config.today),
      // The cycle's own `file` comes after it.
      fileStepFollows: true,
    },
    async (result) => void given.push(result),
  );
  const { outcome, message } = await startSteps([step], {
    lock: { step: async () => "held" },
    emit: (event) => {
      if (event.type === "line") said.push(event.text);
    },
  }).done;
  if (outcome !== "finished") throw new Error(`The reading step didn't finish: ${message}`);
  return { result: given[0]!, said: said.join(", ") };
}
