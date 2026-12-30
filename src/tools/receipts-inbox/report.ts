// The Markdown reports of the receipts-inbox `file`, `mark-no-receipt`, `label-email`, `pull` and `pull-email`
// runs, and their file names.
// Pure: no file access (the caller supplies the existence check and writes the file).

import { formatDate } from "../../shared/dates";
import { formatMoney } from "../../shared/money";
import { APP_NAME } from "../../shared/app-name";
import { MarkdownReport } from "../../shared/report";
import { type LabelEmailResult, type LabelPlan, UNREADABLE_LABEL } from "./label-email";
import type { NoReceiptMark } from "./no-receipt";
import type { PullResult } from "./pull";
import type { PullEmailResult } from "./pull-email";
import type { MatchHow } from "./match";
import type { InboxRunResult, NeedsYouKind } from "./run";
import type { InboxSheetRow } from "./rows";

export interface ReportContext {
  /** YYYY-MM-DD */
  date: string;
  sheetLabel: string;
  driveLabel: string;
}

const KIND_TITLES: Record<NeedsYouKind, string> = {
  ambiguous: "Several possible rows",
  "tip?": "Tip? Same vendor, higher charge",
  "vendor-disagrees": "Invoice or transfer: the vendor does not agree",
  clash: "Two receipts for one row",
  "target-invalid": "Named row is not an open row",
  undone: "Taken off this row by an undo",
  "personal-card?": "Personal card?",
  "copy?": "Possible copy: already on the sheet",
  "confirm?": "One row fits: confirm it",
  "line-gone": "The named row is gone",
  "rescan?": "Rescan? Already on the sheet",
  duplicate: "Duplicate scan",
  unreadable: "Unreadable scan",
  unread: "Not read yet",
  "part-unread": "A part has no reading",
  "not-a-pdf": "Not a PDF",
  "sheet-skip": "Skipped by the sheet check",
  error: "Error",
};

/** The Filed table's How: the rule that placed each filing. */
const HOW_WORDS: Record<MatchHow, string> = {
  target: "named by you",
  vendor: "amount and vendor",
  unique: "amount",
  "purchase-date": "the bank's purchase date",
  twin: "twins",
};

/** The Summary row and section of the waiting entries not in the test inbox. */
export const NOT_IN_TEST_INBOX = "Not in the test inbox (production's manifest)";

/** `<prefix>-<date>[-dry-run][-test-copy].md`, with -2, -3 and so on until the name is free. */
export function reportFileName(
  prefix: string,
  date: string,
  flags: { dryRun: boolean; testCopy: boolean },
  exists: (fileName: string) => boolean,
): string {
  const base = `${prefix}-${date}${flags.dryRun ? "-dry-run" : ""}${flags.testCopy ? "-test-copy" : ""}`;
  let name = `${base}.md`;
  for (let n = 2; exists(name); n++) name = `${base}-${n}.md`;
  return name;
}

/** A logged run's Summary rows, `Log rows` and `Refused (filled cell)` (`runLogged`); none on a dry run. */
type LogRows = readonly (readonly [string, number])[];

export function buildInboxReport(result: InboxRunResult, context: ReportContext, log: LogRows = []): MarkdownReport {
  const { counts } = result;
  const report = new MarkdownReport()
    .heading(1, `${APP_NAME}: Receipts inbox${result.dryRun ? " — DRY RUN" : ""}`)
    .paragraph(
      `${context.date}. Sheet: ${context.sheetLabel}. Drive: ${context.driveLabel}. ` +
        (result.dryRun ? "Dry run: nothing moved or written." : "Every row below was written and re-checked.") +
        ` ${result.ledgerNote}`,
    )
    .heading(2, "Summary")
    .table(
      ["Item", "Count"],
      [
        [result.dryRun ? "Would file" : "Filed", counts.filed],
        ["Waiting for bank", counts.waiting],
        ["Paid in cash", counts.cash],
        ["Left out as duplicates", result.duplicates.length],
        ["Left out as discarded", result.discarded.length],
        ...(result.notInTestInbox ? [[NOT_IN_TEST_INBOX, counts.notInTestInbox]] : []),
        ["Filed in earlier runs", counts.alreadyFiled],
        ...Object.entries(counts.needsYou).map(([kind, n]) => [`Needs you: ${KIND_TITLES[kind as NeedsYouKind].toLowerCase()}`, n as number]),
        ["Rows still without a receipt", result.stillWithoutReceipt.length],
        ["Problems", counts.problems],
        ...log,
      ],
    );

  report.heading(2, result.dryRun ? "Would file" : "Filed");
  if (result.filed.length === 0) report.paragraph("None.");
  report.table(
    ["Tab", "Row", "Vendor", "Amount", "How", "File name", "Receipt", "Scans", "Note"],
    result.filed.map((f) => [
      f.row.tab,
      f.row.rowIndex + 1,
      f.row.vendor,
      formatMoney(f.row.amountCents),
      HOW_WORDS[f.how],
      f.name,
      f.receipt === "chip" ? "chip" : "hyperlink",
      f.scans.length === 0 ? f.driveName : `combined, ${f.pages} pages: ${f.scans.map((s) => `${s.driveName} → ${s.name}`).join("; ")}`,
      f.note ?? (f.noteNotWritten ? `Details already holds "${f.noteNotWritten.found}", wanted "${f.noteNotWritten.note}"` : ""),
    ]),
  );

  report.heading(2, "Needs you");
  if (result.needsYou.length === 0) report.paragraph("None.");
  for (const kind of Object.keys(KIND_TITLES) as NeedsYouKind[]) {
    const items = result.needsYou.filter((n) => n.kind === kind);
    if (items.length === 0) continue;
    report.heading(3, KIND_TITLES[kind]).table(
      ["File", "Read as", "What was found"],
      items.map((n) => [n.driveName, n.reading ? describeReading(n.reading) : "", `${n.message}${n.candidates.length > 0 ? `: ${n.candidates.map(describeRow).join("; ")}` : ""}`]),
    );
  }

  report.heading(2, "Waiting for bank").paragraph(
    result.waiting.length === 0
      ? "None."
      : "No bank row has this amount in the date window: paid some other way, or the bank import has not reached it yet. The file stays in the inbox.",
  );
  report.table(
    ["File", "Read as"],
    result.waiting.map((w) => [w.driveName, describeReading(w.reading)]),
  );

  report.heading(2, "Paid in cash").paragraph(
    result.cash.length === 0
      ? "None."
      : "Read as paid in cash: never filed by itself, and the file stays in the inbox. To file one, name its row (`target` in the manifest).",
  );
  report.table(
    ["File", "Read as"],
    result.cash.map((c) => [c.driveName, describeReading(c.reading)]),
  );

  report.heading(2, "Left out as duplicates").paragraph(
    result.duplicates.length === 0 ? "None." : "Marked duplicateOf in the manifest: never filed, and the file stays in the inbox.",
  );
  report.table(
    ["File", "Kept instead"],
    result.duplicates.map((d) => [d.driveName, d.keptAs]),
  );

  report.heading(2, "Left out as discarded").paragraph(
    result.discarded.length === 0 ? "None." : "Marked discarded in the manifest: reviewed and not for the sheet. Never filed, and the file stays in the inbox.",
  );
  report.table(
    ["File", "Reason"],
    result.discarded.map((d) => [d.driveName, d.reason]),
  );

  // On the test Drive folder only: the run files from a copy of production's manifest.
  if (result.notInTestInbox) {
    report.heading(2, NOT_IN_TEST_INBOX).paragraph(
      result.notInTestInbox.length === 0
        ? "None."
        : "Waiting in the manifest, but the file is not in the test inbox. The manifest is a copy of production's, so these files are waiting in production's inbox. Counted, not raised as errors. On production, a waiting file missing from the inbox is an error.",
    );
    report.table(
      ["File", "Not in the test inbox"],
      result.notInTestInbox.map((n) => [n.driveName, n.missing]),
    );
  }

  report.heading(2, "Rows still without a receipt").paragraph(
    result.stillWithoutReceipt.length === 0
      ? "None."
      : "Your to-scan list, by month. Amazon rows, rows with a receipt and rows that need none (bank fees, cash withdrawals, payments in) are left out.",
  );
  const byTab = new Map<string, InboxSheetRow[]>();
  for (const r of result.stillWithoutReceipt) byTab.set(r.tab, [...(byTab.get(r.tab) ?? []), r]);
  for (const [tab, rows] of byTab) {
    report.heading(3, tab).table(
      ["Row", "Date", "Vendor", "Amount", "Category"],
      rows.map((r) => [r.rowIndex + 1, r.dateText, r.vendor, r.amountText, r.category]),
    );
  }

  report.heading(2, "Problems");
  if (result.problems.length === 0) report.paragraph("None.");
  else report.bullets(result.problems);
  return report;
}

export function buildNoReceiptReport(marks: readonly NoReceiptMark[], context: ReportContext & { dryRun: boolean }, log: LogRows = []): MarkdownReport {
  const report = new MarkdownReport()
    .heading(1, `${APP_NAME}: No-receipt rows${context.dryRun ? " — DRY RUN" : ""}`)
    .paragraph(
      `${context.date}. Sheet: ${context.sheetLabel}. ${context.dryRun ? "Dry run: nothing written." : ""} ` +
        `Bank fees, cash withdrawals and payments in with an empty Receipt get "N/A" there and the reason in Details.`,
    )
    .heading(2, "Summary")
    .table(
      ["Item", "Count"],
      [
        [context.dryRun ? "Would mark" : "Marked", marks.length],
        ["Details already filled, left alone", marks.filter((m) => !m.detailsWritten).length],
        ...log,
      ],
    );

  report.heading(2, context.dryRun ? "Would mark" : "Marked");
  if (marks.length === 0) report.paragraph("None.");
  report.table(
    ["Tab", "Row", "Date", "Vendor", "Amount", "Category", "Reason", "Details"],
    marks.map((m) => [m.tab, m.rowIndex + 1, m.dateText, m.vendor, m.amountText, m.category, m.reason, m.detailsWritten ? "written" : `left alone: "${m.detailsFound}"`]),
  );
  return report;
}

export function buildLabelEmailReport(result: LabelEmailResult, context: Pick<ReportContext, "date">, log: LogRows = []): MarkdownReport {
  const count = (state: LabelPlan["state"]) => result.emails.filter((e) => e.state === state).length;
  const report = new MarkdownReport()
    .heading(1, `${APP_NAME}: Gmail labels${result.dryRun ? " — DRY RUN" : ""}`)
    .paragraph(`${context.date}. ${result.dryRun ? "Dry run: no label changed." : "Only labels were changed: nothing was deleted or sent, and only personal-card emails were marked read."}`)
    .heading(2, "Summary")
    .table(
      ["Item", "Count"],
      [
        [result.dryRun ? "Would label" : "Labelled", count("labelled")],
        ["Already labelled, skipped", count("skipped")],
        [`${result.dryRun ? "Would set aside" : "Set aside"} in ${UNREADABLE_LABEL}`, count("set-aside")],
        ["Left alone, still open", count("open")],
        ["Labels created", result.created.length],
        ["Problems", result.problems.length],
        ...log,
      ],
    );

  report.heading(2, result.dryRun ? "Would label" : "Labelled");
  const labelled = result.emails.filter((e) => e.state === "labelled");
  if (labelled.length === 0) report.paragraph("None.");
  report.table(
    ["Message", "Add", "Remove", "Filed", "Discarded"],
    labelled.map((e) => [e.messageId, e.add.join(", "), e.remove.join(", "), e.filed, e.discarded]),
  );

  report.heading(2, `${result.dryRun ? "Would set aside" : "Set aside"}: an unreadable document`);
  const setAside = result.emails.filter((e) => e.state === "set-aside");
  if (setAside.length === 0) report.paragraph("None.");
  report.table(
    ["Message", "Unreadable"],
    setAside.map((e) => [e.messageId, e.unreadable.join(", ")]),
  );

  report.heading(2, "Left alone, still open");
  const open = result.emails.filter((e) => e.state === "open");
  if (open.length === 0) report.paragraph("None.");
  report.table(
    ["Message", "Still open"],
    open.map((e) => [e.messageId, e.open.join(", ")]),
  );

  report.heading(2, "Problems");
  if (result.problems.length === 0) report.paragraph("None.");
  else report.bullets(result.problems);
  return report;
}

export function buildPullReport(
  result: PullResult,
  context: Pick<ReportContext, "date" | "driveLabel"> & { dryRun: boolean },
  log: LogRows = [],
): MarkdownReport {
  const { dryRun } = context;
  const report = new MarkdownReport()
    .heading(1, `${APP_NAME}: Receipts inbox pull${dryRun ? " — DRY RUN" : ""}`)
    .paragraph(
      `${context.date}. Drive: ${context.driveLabel}. ` +
        (dryRun
          ? "Dry run: nothing downloaded, and the manifest is unchanged."
          : "Each new PDF was downloaded and added to the manifest as new and unread."),
    )
    .heading(2, "Summary")
    .table(
      ["Item", "Count"],
      [
        [dryRun ? "Would pull" : "Pulled", result.pulled.length],
        ["Entries in the manifest before the run", result.known],
        ["Not a PDF, scan it again", result.notPdf.length],
        ...log,
      ],
    );

  report.heading(2, dryRun ? "Would pull" : "Pulled");
  if (result.pulled.length === 0) report.paragraph("None.");
  report.table(
    ["File"],
    result.pulled.map((p) => [p.driveName]),
  );

  report.heading(2, "Not a PDF, scan it again");
  if (result.notPdf.length === 0) report.paragraph("None.");
  report.table(
    ["File", "Type"],
    result.notPdf.map((f) => [f.name, f.mimeType ?? "unknown type"]),
  );
  return report;
}

/** How a document came out of its email. */
export const PULLED_AS: Readonly<Record<PullEmailResult["pulled"][number]["kind"], string>> = {
  attachment: "PDF",
  photo: "photo",
  body: "printed",
};

/** What a pull left out of the emails, a line each. `label-email` reads the manifest alone, so it can't hold these back. */
export function leftOutLines(result: Pick<PullEmailResult, "leftOut" | "smallPictures" | "onlySmallPictures">): string[] {
  return [
    ...result.leftOut.map((id) => `${id}: has an attachment that isn't a PDF or a photo; label-email doesn't know of it`),
    ...(result.smallPictures > 0 ? [`Small pictures left out: ${result.smallPictures}`] : []),
    ...result.onlySmallPictures.map((email) => `Nothing but small pictures attached: ${email}`),
  ];
}

export function buildPullEmailReport(
  result: PullEmailResult,
  context: Pick<ReportContext, "date" | "driveLabel"> & { label: string | null; query: string | null },
  log: LogRows = [],
): MarkdownReport {
  const { dryRun, pulled } = result;
  const emails = new Set(pulled.map((p) => p.messageId)).size;
  const gmail = context.query !== null ? `search "${context.query}"` : `label "${context.label ?? ""}"`;
  const photos = pulled.filter((p) => p.kind === "photo").length;
  const report = new MarkdownReport()
    .heading(1, `${APP_NAME}: Receipts inbox pull-email${dryRun ? " — DRY RUN" : ""}`)
    .paragraph(
      `${context.date}. Gmail: ${gmail}. Drive: ${context.driveLabel}. ` +
        (dryRun
          ? "Dry run: nothing uploaded, and the manifest is unchanged. Only pictures were fetched, to see what they are."
          : "Gmail was only read. Each PDF went into the inbox and the manifest as new and unread."),
    )
    .heading(2, "Summary")
    .table(
      ["Item", "Count"],
      [
        [dryRun ? "PDFs it would pull" : "PDFs pulled", pulled.length],
        [dryRun ? "Emails it would pull" : "Emails pulled", emails],
        ["PDF attachments", pulled.filter((p) => p.kind === "attachment").length],
        ...(photos > 0 ? [["Photos", photos] as [string, number]] : []),
        ["Emails printed, no PDF attached", pulled.filter((p) => p.kind === "body").length],
        ["Emails already in the manifest", result.alreadyIn],
        ["Problems", result.problems.length],
        ...log,
      ],
    );

  report.heading(2, dryRun ? "Would pull" : "Pulled");
  if (pulled.length === 0) report.paragraph("None.");
  report.table(
    ["Date", "From", "Subject", "How", "In the inbox as"],
    pulled.map((p) => [p.dateText, p.from, p.subject, PULLED_AS[p.kind], p.driveName]),
  );

  const leftOut = leftOutLines(result);
  if (leftOut.length > 0) report.heading(2, "Left out").bullets(leftOut);

  report.heading(2, "Problems");
  if (result.problems.length === 0) report.paragraph("None.");
  else report.bullets(result.problems);
  return report;
}

// Each command's counts in words: the console's closing line, and the log's `run finished` Why.

export function fileSummaryLine(
  result: Pick<
    InboxRunResult,
    "dryRun" | "filed" | "waiting" | "cash" | "needsYou" | "duplicates" | "discarded" | "problems" | "notInTestInbox"
  >,
): string {
  const { dryRun } = result;
  const notInTest = result.notInTestInbox ? `${result.notInTestInbox.length} not in the test inbox (production's manifest); ` : "";
  return (
    `${dryRun ? "Would file" : "Filed"} ${result.filed.length}; ${result.waiting.length} waiting for the bank; ` +
    `${result.cash.length} paid in cash; ` +
    `${result.needsYou.length} need you; ${result.duplicates.length} duplicates and ${result.discarded.length} discarded left out; ` +
    `${notInTest}${result.problems.length} problems`
  );
}

/**
 * `file`'s counts as JSON: its keys stay as they were. `personal` and `onSheet` count the scans listed
 * as "Personal card?" and as a possible copy (not moved), and `cash` the scans paid in cash. Nothing in the
 * repo reads it.
 */
export function fileSummaryJson(
  result: Pick<InboxRunResult, "filed" | "waiting" | "cash" | "needsYou" | "problems">,
): Record<"filed" | "waiting" | "onSheet" | "personal" | "cash" | "needsYou" | "errors" | "problems", number> {
  const kind = (k: NeedsYouKind) => result.needsYou.filter((n) => n.kind === k).length;
  return {
    filed: result.filed.length,
    waiting: result.waiting.length,
    onSheet: kind("copy?"),
    personal: kind("personal-card?"),
    cash: result.cash.length,
    needsYou: result.needsYou.length,
    errors: kind("error"),
    problems: result.problems.length,
  };
}

export function noReceiptSummaryLine(marks: readonly NoReceiptMark[], dryRun: boolean): string {
  return `${dryRun ? "Would mark" : "Marked"} ${marks.length} rows; ${marks.filter((m) => !m.detailsWritten).length} kept their Details`;
}

export function labelEmailSummaryLine(result: LabelEmailResult): string {
  const count = (state: LabelPlan["state"]) => result.emails.filter((e) => e.state === state).length;
  const { dryRun } = result;
  return `${dryRun ? "Would label" : "Labelled"} ${count("labelled")} emails; ${count("skipped")} already labelled; ${count("set-aside")} ${dryRun ? "would be set aside" : "set aside"} in ${UNREADABLE_LABEL}; ${count("open")} left alone, still open; ${result.problems.length} problems`;
}

export function pullSummaryLine(result: PullResult, dryRun: boolean): string {
  return `${dryRun ? "Would pull" : "Pulled"} ${result.pulled.length} new PDFs; ${result.known} already in the manifest`;
}

export function pullEmailSummaryLine(result: PullEmailResult): string {
  const emails = new Set(result.pulled.map((p) => p.messageId)).size;
  return `${result.dryRun ? "Would pull" : "Pulled"} ${result.pulled.length} PDFs from ${emails} emails; ${result.alreadyIn} emails already in the manifest; ${result.problems.length} problems`;
}

function describeReading(r: { vendor: string; amountCents: number; date: { year: number; month: number; day: number }; kind: string }): string {
  return `${r.vendor} ${formatMoney(r.amountCents)} ${formatDate(r.date)} (${r.kind})`;
}

function describeRow(r: InboxSheetRow): string {
  return `${r.tab} row ${r.rowIndex + 1}: ${r.dateText} ${r.vendor} ${r.amountText}`;
}
