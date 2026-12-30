// Which places the sharing check reads, for production or the test copy. Pure: it says how
// to find each place, by path, ID or parent, and the caller looks them up. On the test copy the year folder is
// production's own, so the test folder stands in for it, and every other place is the test copy's.

import {
  bankStatementsPath,
  type DriveTarget,
  monthFolderPath,
  receiptsInboxPath,
  resolveSpreadsheet,
  type SpreadsheetTarget,
  toolSpreadsheetFor,
} from "../../shared/config";
import { logName } from "../../shared/log/format";
import type { Program } from "../../shared/program";
import type { TargetKind } from "./flags";

/** How to find a place. */
export type SharingLookup =
  /** The shared drive itself. */
  | { by: "drive" }
  /** A folder, by its names from the shared drive's root. */
  | { by: "path"; path: string[] }
  /** A spreadsheet, by its ID. */
  | { by: "id"; id: string }
  /** The folder holding this file: the Tool folder holds the tool spreadsheet. */
  | { by: "parent"; of: string }
  /** A spreadsheet by this exact name, in the folder holding this file: the year's log, beside the tool spreadsheet. */
  | { by: "name-in-parent"; of: string; name: string };

export interface SharingPlace {
  kind: TargetKind;
  label: string;
  find: SharingLookup;
  /** A month folder that doesn't exist yet is skipped quietly; any other missing place gets a line. */
  whenMissing: "skip" | "note";
}

export interface SharingPlan {
  places: SharingPlace[];
  /** The finance sheet read, or null when there's none to read. The one place that choice is made. */
  sheet: SpreadsheetTarget | null;
  /** A line for each place the program's settings leave out. */
  skipped: string[];
}

/** `spreadsheet`: another finance sheet to look at, read in place of the target's. */
export function sharingTargets(
  program: Program,
  driveTarget: DriveTarget,
  year: number,
  spreadsheet?: SpreadsheetTarget,
): SharingPlan {
  const production = driveTarget.isProduction;
  const places: SharingPlace[] = [];
  const skipped: string[] = [];
  const add = (kind: TargetKind, label: string, find: SharingLookup, whenMissing: "skip" | "note" = "note") =>
    places.push({ kind, label, find, whenMissing });

  // In My Drive mode a folder takes the shared drive's place.
  const root =
    program.myDriveFolderName === undefined
      ? `Shared drive ${program.sharedDriveName}`
      : `My Drive folder ${program.myDriveFolderName}`;
  add("drive", root, { by: "drive" });

  // resolveSpreadsheet falls back to production's sheet when there's no test copy; the check never does.
  const candidate = spreadsheet ?? resolveSpreadsheet(program, { production });
  const sheet = spreadsheet || candidate.isProduction === production ? candidate : null;
  if (sheet) add("spreadsheet", `Spreadsheet (${sheet.label})`, { by: "id", id: sheet.id });
  else skipped.push("No test copy of the finance sheet is set, so it wasn't checked.");

  // The month path without its month: the year folder, then the test folder on the test copy.
  const top = monthFolderPath(program, driveTarget, year, 1).slice(0, -1);
  add(driveTarget.testFolder ? "test-folder" : "year", top.join(" / "), { by: "path", path: top });

  for (let m = 1; m <= 12; m++) {
    const path = monthFolderPath(program, driveTarget, year, m);
    add("month", path.at(-1)!, { by: "path", path }, "skip");
  }

  const inbox = receiptsInboxPath(program, driveTarget, year);
  add("inbox", `Inbox ${inbox.join(" / ")}`, { by: "path", path: inbox });

  if (program.bankStatementsFolder) {
    const path = bankStatementsPath(program, driveTarget, year, program.bankStatementsFolder);
    add("bank-statements", path.join(" / "), { by: "path", path });
  } else {
    skipped.push("No Bank statements folder is set, so it wasn't checked.");
  }

  const tool = toolSpreadsheetFor(program, { production });
  if (tool) {
    add("tool-folder", "Tool folder", { by: "parent", of: tool.id });
    add("tool-spreadsheet", tool.label, { by: "id", id: tool.id });
    add("log", logName(year), { by: "name-in-parent", of: tool.id, name: logName(year) });
  } else {
    skipped.push("No tool spreadsheet is set, so the Tool folder, the tool spreadsheet and the log weren't checked.");
  }

  return { places, sheet, skipped };
}
