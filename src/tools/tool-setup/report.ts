// The tool-setup report. Pure: the run's result in, Markdown out. Its Summary holds counts only.

import { APP_NAME } from "../../shared/app-name";
import { MarkdownReport } from "../../shared/report";
import { VENDORS_TAB } from "../../shared/rules/tabs";
import { OTHER_CREDITS_SETTING } from "../../shared/settings";
import type { ToolSetupResult } from "./run";

export interface ToolSetupReportContext {
  /** YYYY-MM-DD. */
  today: string;
  /** Whose tool spreadsheet: production's or the test copy's. */
  label: string;
}

type Rules = NonNullable<ToolSetupResult["rules"]>;

/** The rules import's Summary rows; none without --import-rules. */
function rulesRows(rules: Rules | null): [string, number][] {
  if (rules === null) return [];
  return [
    ["Vendor rules imported", rules.vendors],
    ["Credit rules imported", rules.credits],
    ["Tag rules imported", rules.tags],
    ["Rules cut before a bank reference", rules.cut.length],
    ["Rules left out", rules.leftOut.length],
    ["Rules whose order matters", rules.orderMatters.length],
    [`${OTHER_CREDITS_SETTING} filled`, rules.otherCredits ? 1 : 0],
  ];
}

/** The rules a person has to look at, by their row or their place in the file: a rule's text may hold a bank reference. */
function addRules(report: MarkdownReport, rules: Rules, would: (done: string, dry: string) => string): void {
  const meanwhile = (row: number | undefined): string =>
    row === undefined ? "" : `. ${VENDORS_TAB} row ${row}, which is on, decides its lines meanwhile`;
  report.heading(2, "Vendor rules imported");
  if (rules.note !== null) report.paragraph(rules.note);
  for (const warning of rules.warnings) report.paragraph(warning);
  if (rules.cut.length > 0) {
    report
      .paragraph(
        `${would("Imported", "Would import")} turned off, because the bank text held a bank reference and was cut ` +
          "before it. Check each, and turn it on if what is left names only that vendor:",
      )
      .bullets(rules.cut.map((c) => `${c.tab} row ${c.row}${meanwhile(c.takenBy)}`));
  }
  if (rules.leftOut.length > 0) {
    report
      .paragraph("Not imported, by its place in the alias file's list, from 1:")
      .bullets(rules.leftOut.map((l) => `${l.tab} ${l.entry + 1}: ${l.why}${meanwhile(l.takenBy)}`));
  }
  if (rules.orderMatters.length > 0) {
    report
      .paragraph(
        "The app takes the longest bank text that fits, where the alias file takes the first. For these rows the two differ:",
      )
      .bullets(rules.orderMatters.map((o) => `${VENDORS_TAB} row ${o.longerRow} now comes before row ${o.shorterRow}`));
  }
}

/** tool-setup's counts in words: the console's closing line, and the log's `run finished` Why. */
export function toolSetupSummaryLine(r: ToolSetupResult): string {
  const toFill = r.settings.filter((p) => p.level === "error").length;
  const rules = r.rules && r.rules.vendors + r.rules.credits + r.rules.tags;
  return (
    `${r.dryRun ? "Would add" : "Added"} ${r.tabsAdded.length} tab(s), ${r.rowsAdded.length} Settings row(s), ` +
    `${r.financeSheetAdded === null ? 0 : 1} Finance sheets row(s) and ${r.categoriesAdded.length} Categories row(s); ` +
    (rules === null ? "" : `${rules} rule(s) from the alias file; `) +
    `${r.valuesFilled.length} value(s) filled from config.json; ${toFill} setting(s) left to fill in`
  );
}

/**
 * `log`: the Summary's log rows, last: `Logs made`, then on a logged run `Log rows` and `Refused (filled cell)`.
 */
export function buildToolSetupReport(
  r: ToolSetupResult,
  ctx: ToolSetupReportContext,
  log: readonly (readonly [string, number])[] = [],
): MarkdownReport {
  const toFill = r.settings.filter((p) => p.level === "error");
  const warnings = r.settings.filter((p) => p.level === "warning");
  const key = r.production ? "toolSpreadsheetId" : "testToolSpreadsheetId";
  const would = (done: string, dry: string): string => (r.dryRun ? dry : done);

  const report = new MarkdownReport()
    .heading(1, `${APP_NAME}: tool spreadsheet set-up${r.dryRun ? " — DRY RUN" : ""}`)
    .paragraph(`${ctx.today}. The ${ctx.label}'s tool spreadsheet.${r.dryRun ? " Dry run: nothing written." : ""}`)
    .heading(2, "Summary")
    .table(
      ["Item", "Count"],
      [
        ["Tool folder made", r.folder.created ? 1 : 0],
        ["Tool spreadsheet made", r.spreadsheet.created ? 1 : 0],
        ["Tabs added", r.tabsAdded.length],
        ["Settings rows added", r.rowsAdded.length],
        ["Settings values filled from config.json", r.valuesFilled.length],
        ["Settings left to fill in or fix", toFill.length],
        ["Settings warnings", warnings.length],
        ["Finance sheets rows added", r.financeSheetAdded === null ? 0 : 1],
        ["Categories rows added", r.categoriesAdded.length],
        ...rulesRows(r.rules),
        ["Problems", r.problems.length],
        ...log,
      ],
    )
    .heading(2, "Where it is")
    .bullets([
      `Tool folder: ${r.folder.name} (${r.folder.created ? would("made", "would be made") : "found"})`,
      `Tool spreadsheet: ${r.spreadsheet.name} (${r.spreadsheet.created ? would("made", "would be made") : "found"})`,
      r.spreadsheet.id === null
        ? "Its ID is known once a live run makes it."
        : `Its ID: ${r.spreadsheet.id}. Put it in config.json as "${key}".`,
    ]);

  report.heading(2, "Tabs added").paragraph(r.tabsAdded.length === 0 ? "None." : would("Added:", "Would add:"));
  report.bullets(r.tabsAdded);
  report
    .heading(2, "Settings values filled from config.json")
    .paragraph(r.valuesFilled.length === 0 ? "None." : would("Filled:", "Would fill:"));
  report.bullets(r.valuesFilled);
  report
    .heading(2, "Finance sheets rows added")
    .paragraph(
      r.financeSheetAdded === null
        ? "None."
        : `${would("Added", "Would add")}: ${r.financeSheetAdded}, with config.json's finance sheet.`,
    );
  report
    .heading(2, "Categories rows added")
    .paragraph(
      r.categoriesAdded.length === 0
        ? "None."
        : would("Added, from the finance sheet's dropdown:", "Would add, from the finance sheet's dropdown:"),
    );
  report.bullets(r.categoriesAdded);
  if (r.categoriesLeftOut.length > 0) {
    report
      .paragraph("Left out, because the same Category in other capitals or spaces has a row:")
      .bullets(r.categoriesLeftOut.map((c) => `${c.option} (the row is ${c.sameAs})`));
  }
  if (r.rules !== null) addRules(report, r.rules, would);
  report
    .heading(2, "Settings left to fill in or fix")
    .paragraph(toFill.length === 0 ? "None." : "Fill these in, in the Settings tab, by hand:");
  report.bullets(toFill.map((p) => p.message));
  if (warnings.length > 0) report.heading(2, "Settings warnings").bullets(warnings.map((p) => p.message));
  if (r.problems.length > 0) report.heading(2, "Problems").bullets(r.problems);
  return report;
}
