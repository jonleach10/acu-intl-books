// The sharing check as a run function on the Drive port: finds the program's places for the target
// (targets.ts), lists who can open each, and flags what looks wrong (flags.ts). Read only: it calls
// only reads, and the port has no method that changes sharing (tests/sharing-read-only.test.ts). The CLI and the
// sandbox call it.

import type { DriveTarget, SpreadsheetTarget } from "../../shared/config";
import type { DrivePorts } from "../../shared/ports";
import type { Program } from "../../shared/program";
import { checkSharing, type SharingFlag, type SharingTarget, TOOL_KINDS } from "./flags";
import { type SharingPlace, sharingTargets } from "./targets";

/** The Drive reads the check needs. */
export type SharingDrive = Pick<
  DrivePorts,
  "driveId" | "findFolder" | "findFolders" | "findSpreadsheet" | "parentOf" | "listPermissions"
>;

export interface SharingCheckOptions {
  program: Program;
  /** Production's folders with --production, else the test copy's. */
  target: DriveTarget;
  year: number;
  now: Date;
  /**
   * The email addresses that may open the Tool folder, the tool spreadsheet and the log: the admin's and
   * support's. Empty turns the Tool folder's people check off, and the result says so.
   */
  allowed: readonly string[];
  /** Another finance sheet to look at, read in place of the target's. */
  spreadsheet?: SpreadsheetTarget;
}

export interface SharingCheckResult {
  /** Each place read, with who can open it, in the order read. */
  targets: SharingTarget[];
  flags: SharingFlag[];
  toolPeopleChecked: boolean;
  /** A line for each place that wasn't read, and why: not found, or left out by the program's settings. */
  notChecked: string[];
  /** The finance sheet read, as the report names it: its label, or "none checked". */
  sheetLabel: string;
}

export async function runSharingCheck(drive: SharingDrive, opts: SharingCheckOptions): Promise<SharingCheckResult> {
  const plan = sharingTargets(opts.program, opts.target, opts.year, opts.spreadsheet);
  const targets: SharingTarget[] = [];
  const notFound: string[] = [];
  for (const place of plan.places) {
    const ids = await find(drive, place);
    if (ids.length === 0 && place.whenMissing === "note")
      notFound.push(`${place.label} wasn't found, so it wasn't checked.`);
    for (const id of ids)
      targets.push({ kind: place.kind, id, label: place.label, permissions: await drive.listPermissions(id) });
  }

  const { flags, toolPeopleChecked } = checkSharing(targets, opts.now, opts.allowed);
  const notChecked = [...notFound, ...plan.skipped];
  if (!toolPeopleChecked && targets.some((t) => TOOL_KINDS.has(t.kind)))
    notChecked.push("The Tool folder's people weren't checked: no admin or support address is set.");
  const sheetLabel = plan.sheet ? plan.sheet.label : "none checked";
  return { targets, flags, toolPeopleChecked, notChecked, sheetLabel };
}

/** The check's one line: "N places checked, M flags". */
export function sharingSummaryLine(result: SharingCheckResult): string {
  return `${result.targets.length} places checked, ${result.flags.length} flags`;
}

/** A place's ID, or none when it isn't there; each of a month's folders. Only reads: a missing folder is never made. */
async function find(drive: SharingDrive, { kind, find: lookup }: SharingPlace): Promise<string[]> {
  const one = (id: string | null): string[] => (id === null ? [] : [id]);
  switch (lookup.by) {
    case "drive":
      return [drive.driveId];
    case "id":
      return [lookup.id];
    case "parent":
      return [await drive.parentOf(lookup.of)];
    case "name-in-parent":
      return one(await drive.findSpreadsheet(await drive.parentOf(lookup.of), lookup.name));
    case "path": {
      let at: string | null = drive.driveId;
      for (const [i, name] of lookup.path.entries()) {
        // Two Macs can each make a month's. Any other that is there twice is an error.
        if (kind === "month" && i === lookup.path.length - 1) return drive.findFolders(at, name);
        at = await drive.findFolder(at, name);
        if (at === null) return [];
      }
      return [at];
    }
  }
}
