// The ledger-copy report. Pure: the run's result in, Markdown out. It holds counts, years and row numbers only, never
// anything of a line.

import { APP_NAME } from "../../shared/app-name";
import { MarkdownReport } from "../../shared/report";
import type { LedgerCopyResult } from "./run";

export interface LedgerCopyReportContext {
  /** YYYY-MM-DD. */
  today: string;
  /** Whose tool spreadsheet: production's or the test copy's. */
  label: string;
}

const copiedIn = (r: LedgerCopyResult): number => r.sheets.reduce((n, s) => n + s.copied, 0);
const recordsIn = (r: LedgerCopyResult): number => r.sheets.filter((s) => s.lines !== null).length;

/** The copy's counts in words: the console's closing line, and the log's `run finished` Why. */
export function ledgerCopySummaryLine(r: LedgerCopyResult): string {
  return (
    `${r.dryRun ? "Would copy" : "Copied"} ${copiedIn(r)} line(s) from ${recordsIn(r)} import record(s); ` +
    `${r.alreadyIn} already in the new one; ${r.refused.length + r.problems.length} problem(s)`
  );
}

/**
 * The finance sheets the copy went on without, for the console and the report; null when there are none. One with no month
 * tab may be a wrong ID in config.json, so it is named by its place there.
 */
export function ledgerCopyLeftOut({ leftOut }: LedgerCopyResult): string | null {
  if (leftOut.length === 0) return null;
  const which = leftOut.map(({ place, year }) =>
    year === null
      ? `the one in place ${place} of "otherSpreadsheetIds", which has no month tab, so check that its ID is right`
      : `${year}'s`,
  );
  return `config.json names ${leftOut.length} finance sheet(s) that aren't in the list. They have no import record, so there was nothing to copy from them: ${which.join("; ")}.`;
}

/** The run's `run finished` words, or null when it stopped: a stopped run has no `run finished`. */
export function ledgerCopyFinished(r: LedgerCopyResult): string | null {
  return ["refused", "not copied", "not known"].includes(r.outcome) ? null : ledgerCopySummaryLine(r);
}

const OUTCOME: Record<LedgerCopyResult["outcome"], string> = {
  refused: "Nothing was written.",
  "dry run": "Dry run: nothing written.",
  "nothing to copy": "The new import record has every line already, so nothing was written.",
  copied: "The lines were copied in one write.",
  "not copied": "The write was refused, so nothing was written.",
  "not known": "The write failed, and it isn't known whether it was made.",
};

/** `log`: the Summary's log rows, last. */
export function buildLedgerCopyReport(
  r: LedgerCopyResult,
  ctx: LedgerCopyReportContext,
  log: readonly (readonly [string, number])[] = [],
): MarkdownReport {
  const report = new MarkdownReport()
    .heading(1, `${APP_NAME}: import record copy${r.dryRun ? " — DRY RUN" : ""}`)
    .paragraph(`${ctx.today}. From the finance sheets into the ${ctx.label}'s tool spreadsheet. ${OUTCOME[r.outcome]}`)
    .heading(2, "Summary")
    .table(
      ["Item", "Count"],
      [
        ["Finance sheets in the list", r.sheets.length],
        ["Import records in them", recordsIn(r)],
        ["Lines in those records", r.sheets.reduce((n, s) => n + (s.lines ?? 0), 0)],
        ["Lines already in the new record", r.alreadyIn],
        ["Lines copied", copiedIn(r)],
        ["Copied lines with a bank identifier blanked", r.blanked],
        ["Lines only the new record has, left alone", r.onlyInNew],
        ["Rows with no fingerprint, not copied", r.strays],
        ["New record tabs made", r.isNewTab ? 1 : 0],
        ["Problems", r.refused.length + r.problems.length],
        ...log,
      ],
    )
    .heading(2, "The finance sheets' import records")
    .table(
      ["Year", "Lines", "Copied"],
      r.sheets.map((s) => [s.year, s.lines ?? "no import record", s.copied]),
    );
  if (r.sheets.length === 0) report.paragraph("None were read.");
  const leftOut = ledgerCopyLeftOut(r);
  if (leftOut !== null) report.paragraph(leftOut);
  report
    .heading(2, "Before and after go-live")
    .bullets([
      "Never import from the command line after the first import in the app. The records in the finance sheets don't get the app's lines, so the same bank line would go in twice.",
      "The hidden Import ledger tabs in the finance sheets were only read. Support removes them by hand after the first clean import in the app, and only once a new dry run of this copy finds 0 lines to copy and 0 problems.",
    ])
    .heading(2, "Problems");
  const toLookAt = [...r.refused, ...r.problems];
  return toLookAt.length === 0 ? report.paragraph("None.") : report.bullets(toLookAt);
}
