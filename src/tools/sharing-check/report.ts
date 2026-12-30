// The sharing-check report: flags first, then who can open each folder. Names and email addresses
// appear in it, which is fine because it stays on this machine.

import type { DriveTarget } from "../../shared/config";
import { APP_NAME } from "../../shared/app-name";
import { MarkdownReport } from "../../shared/report";
import { describeWho, type SharingFlag, type SharingTarget } from "./flags";
import type { SharingCheckResult } from "./run";

/**
 * The report for a check's result, as the CLI and the sandbox write it. Production's first line doesn't name its
 * folders; only the test copy's does.
 */
export function sharingCheckReport(
  result: SharingCheckResult,
  context: { date: string; target: DriveTarget },
): MarkdownReport {
  return buildSharingReport(result.targets, result.flags, {
    date: context.date,
    sheetLabel: result.sheetLabel,
    driveLabel: context.target.isProduction ? undefined : context.target.label,
    notChecked: result.notChecked,
  });
}

export function buildSharingReport(
  targets: readonly SharingTarget[],
  flags: readonly SharingFlag[],
  context: {
    date: string;
    sheetLabel: string;
    /** Whose folders were read: production's or the test copy's. */
    driveLabel?: string;
    /** A line for each place that wasn't read, and why. */
    notChecked?: readonly string[];
  },
): MarkdownReport {
  const folders = context.driveLabel ? ` Folders: ${context.driveLabel}.` : "";
  const report = new MarkdownReport()
    .heading(1, `${APP_NAME}: sharing check`)
    .paragraph(
      `${context.date}. Spreadsheet: ${context.sheetLabel}.${folders} Read only: nothing in Drive or the sheet was changed.`,
    )
    .heading(2, "Flags");
  if (flags.length === 0) report.paragraph("No flags.");
  report.table(
    ["Flag", "Where", "Who", "Detail"],
    flags.map((f) => [f.kind, f.target, f.who, f.message]),
  );
  if (context.notChecked && context.notChecked.length > 0) report.heading(2, "Not checked").bullets(context.notChecked);

  report.heading(2, "Who can open what");
  for (const t of targets) {
    report.heading(3, `${t.label} (${t.kind})`);
    if (t.permissions.length === 0) report.paragraph("No permissions listed.");
    report.table(
      ["Who", "Role", "Access", "Expires"],
      t.permissions.map((p) => [describeWho(p), p.role, p.inherited ? "inherited" : "direct", p.expirationTime ?? ""]),
    );
  }
  return report;
}
