// The Markdown report of an import-bank-statement run, and its file name. Pure: no file access
// (the caller supplies the existence check and writes the file). It holds no IBAN, card number or booking
// text: the result it is built from never carries them.

import { formatDate } from "../../shared/dates";
import { formatMoney } from "../../shared/money";
import { APP_NAME } from "../../shared/app-name";
import { MarkdownReport } from "../../shared/report";
import type { ImportedRow, ImportResult } from "./run";
import type { ReviewKind } from "./sheet-plan";

export interface ReportContext {
  /** YYYY-MM-DD */
  date: string;
  sheetLabel: string;
}

const REVIEW_TITLES: Record<ReviewKind, string> = {
  "amazon-no-order-id": "Amazon rows without an order ID",
  "several-order-ids": "Rows with several order IDs",
  "foreign-not-read": "Foreign-currency details not read",
  "out-of-order": "Rows out of date order",
  "possible-duplicate": "Possible hand-entered duplicates",
  "in-other-words": "Possible duplicates of an earlier import, in another booking text",
  "outside-validation": "Rows outside the Category dropdown range",
  "not-hidden": "Tabs that should be hidden",
  "no-tag-column": "Tabs with no Tag column, so no tag was written",
  "ledger-info": "Ledger notes",
};

/** `import-bank-statement-<date>[-dry-run][-test-copy].md`, with -2, -3 and so on until the name is free. */
export function reportFileName(
  date: string,
  flags: { dryRun: boolean; testCopy: boolean },
  exists: (fileName: string) => boolean,
): string {
  const base = `import-bank-statement-${date}${flags.dryRun ? "-dry-run" : ""}${flags.testCopy ? "-test-copy" : ""}`;
  let name = `${base}.md`;
  for (let n = 2; exists(name); n++) name = `${base}-${n}.md`;
  return name;
}

/** A logged run's Summary rows, `Log rows` and `Refused (filled cell)` (`runLogged`); none on a dry run. */
type LogRows = readonly (readonly [string, number])[];

export function buildImportReport(result: ImportResult, context: ReportContext, log: LogRows = []): MarkdownReport {
  const report = new MarkdownReport()
    .heading(1, `${APP_NAME}: bank statement import${result.dryRun ? " — DRY RUN" : ""}`)
    .paragraph(opening(result, context));
  if (result.fatal) report.paragraph(`Stopped: ${result.fatal}`);
  for (const warning of result.warnings) report.paragraph(`Warning: ${warning}`);

  summary(report, result, log);
  importedSection(report, result);
  newVendorsSection(report, result);
  creditsSection(report, result);
  exchangeSection(report, result);
  reviewSection(report, result);
  skippedSection(report, result);

  report.heading(2, "Problems");
  const problems = [...(result.fatal ? [result.fatal] : []), ...result.problems];
  if (problems.length === 0) report.paragraph("None.");
  else report.bullets(problems);
  return report;
}

function opening(result: ImportResult, context: ReportContext): string {
  const range = result.dateRange ? `${formatDate(result.dateRange.first)}–${formatDate(result.dateRange.last)}` : "no booked rows";
  const start = result.importStart ? `; import start ${formatDate(result.importStart)}` : "";
  return (
    `${context.date}. Sheet: ${context.sheetLabel}. Format: ${result.formatLabel ?? "unknown"}, account ${result.accountMasked ?? "unknown"}, ` +
    `file ${result.fileMasked}. Booking dates ${range}${start}. ` +
    (result.dryRun ? "Dry run: nothing written." : howWritten(result))
  );
}

function howWritten({ writes }: ImportResult): string {
  if (!writes) return "Every row below was written with its ledger entry in one batch and re-checked.";
  if (writes.record === "applied") return "Every row below was written, then its line in the import record, and both were re-checked.";
  return `The import stopped part-way. The rows below: ${writes.rows}. Their lines in the import record: ${writes.record}.`;
}

/** The import's counts in words: the console's closing line, and the log's `run finished` Why. */
export function importSummaryLine(result: ImportResult): string {
  return (
    `${result.dryRun ? "Would import" : "Imported"} ${result.imported.length} rows; ${result.skipped.alreadyImported} already imported; ` +
    `${result.review.length} to look at; ${result.problems.length} problems`
  );
}

/** The run's `run finished` words, or null when it stopped (`fatal`): a stopped run has no `run finished`. */
export function importRunFinished(result: ImportResult): string | null {
  return result.fatal ? null : importSummaryLine(result);
}

function summary(report: MarkdownReport, result: ImportResult, log: LogRows): void {
  const { skipped } = result;
  report.heading(2, "Summary").table(
    ["Item", "Count"],
    [
      ["Rows in the file", result.rowsInFile],
      ["Pending rows skipped", skipped.pending.length],
      ["Before the import start", skipped.beforeStart],
      ["Already imported", skipped.alreadyImported],
      [result.dryRun ? "Would import" : "Imported", result.imported.length],
      ["New tabs", result.perTab.filter((t) => t.isNew).length],
      ...result.perTab.map((t) => [`${result.dryRun ? "Would append" : "Appended"} to ${t.tab}`, t.rows]),
      ["New vendors", result.newVendors.length],
      ["Credits", result.credits.length],
      ["Currency exchange", result.exchanges.length],
      ["Amazon rows with an order ID", result.amazon.withOrderId],
      ["Amazon rows without an order ID", result.amazon.withoutOrderId],
      ["Review items", result.review.length],
      ["Problems", result.problems.length + (result.fatal ? 1 : 0)],
      ...log,
    ],
  );
}

function importedSection(report: MarkdownReport, result: ImportResult): void {
  const notWritten = result.writes?.rows === "not known" ? "Not known whether written" : "Not written";
  const title = result.dryRun ? "Would import" : result.written || result.imported.length === 0 ? "Imported" : notWritten;
  report.heading(2, title);
  if (result.imported.length === 0) {
    report.paragraph("None.");
    return;
  }
  // The Tag column shows only when some row got a tag, so a run without tags reads as before.
  const showTag = result.imported.some((r) => r.tag !== "");
  for (const tab of result.perTab) {
    const marks = [tab.isNew ? "new tab" : null, tab.headerFixed ? "Reference header added" : null].filter(Boolean);
    report
      .heading(3, `${tab.tab}${marks.length > 0 ? ` (${marks.join(", ")})` : ""}`)
      .table(
        ["Row", "Date", "Vendor", "Amount", "Category", ...(showTag ? ["Tag"] : []), "Details", "Reference", "Rule"],
        result.imported
          .filter((r) => r.tab === tab.tab)
          .map((r) => [r.rowIndex + 1, formatDate(r.date), r.vendor, amount(r), r.category, ...(showTag ? [r.tag] : []), r.details, r.reference, r.rule]),
      );
  }
}

function amount(r: ImportedRow): string {
  return `${formatMoney(Math.abs(r.amountCents))} ${r.amountCents > 0 ? "credit" : "debit"}`;
}

function newVendorsSection(report: MarkdownReport, result: ImportResult): void {
  report.heading(2, "New vendors");
  if (result.newVendors.length === 0) {
    report.paragraph("None.");
    return;
  }
  report.paragraph("Counterparties with no alias, written to the sheet as they are. Add aliases for them in bulk.");
  report.table(
    ["Counterparty", "Rows", "Total", "Bank category", "First date"],
    result.newVendors.map((v) => [v.counterparty, v.count, formatMoney(v.totalCents), v.bankCategory ?? "", formatDate(v.firstDate)]),
  );
}

function creditsSection(report: MarkdownReport, result: ImportResult): void {
  report.heading(2, "Credits");
  if (result.credits.length === 0) {
    report.paragraph("None.");
    return;
  }
  report.table(
    ["Date", "Vendor", "Amount", "Category", "Rule", "Where"],
    result.credits.map((r) => [formatDate(r.date), r.vendor, formatMoney(r.amountCents), r.category, r.rule, `${r.tab} row ${r.rowIndex + 1}`]),
  );
}

function exchangeSection(report: MarkdownReport, result: ImportResult): void {
  report.heading(2, "Currency exchange");
  if (result.exchanges.length === 0) {
    report.paragraph("None.");
    return;
  }
  report.table(
    ["Date", "Vendor", "Amount", "Details", "Where"],
    result.exchanges.map((r) => [formatDate(r.date), r.vendor, formatMoney(r.amountCents), r.details, `${r.tab} row ${r.rowIndex + 1}`]),
  );
}

function reviewSection(report: MarkdownReport, result: ImportResult): void {
  report.heading(2, "Needs a look");
  if (result.review.length === 0) {
    report.paragraph("None.");
    return;
  }
  for (const kind of Object.keys(REVIEW_TITLES) as ReviewKind[]) {
    const items = result.review.filter((r) => r.kind === kind);
    if (items.length > 0) report.heading(3, REVIEW_TITLES[kind]).bullets(items.map((i) => i.text));
  }
}

function skippedSection(report: MarkdownReport, result: ImportResult): void {
  const { skipped } = result;
  report.heading(2, "Skipped");
  if (skipped.pending.length + skipped.alreadyImported + skipped.beforeStart + result.info.length === 0) {
    report.paragraph("None.");
    return;
  }
  if (skipped.pending.length > 0) {
    report.heading(3, "Pending rows").table(
      ["Authorised on", "Counterparty", "Amount"],
      skipped.pending.map((p) => [p.authorizedOn, p.counterparty, formatMoney(p.amountCents)]),
    );
  }
  if (skipped.alreadyImported > 0) {
    report
      .heading(3, "Already imported")
      .bullets(skipped.alreadyImportedByDate.map((d) => `${formatDate(d.date)}: ${d.count}`));
  }
  if (skipped.beforeStart > 0) report.paragraph(`${skipped.beforeStart} row(s) booked before the import start were left alone.`);
  report.bullets(result.info);
}
