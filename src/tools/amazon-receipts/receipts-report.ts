// The Markdown report of an amazon-receipts run, and its file name. Pure: no file access (the caller
// supplies the existence check and writes the file).

import { formatDate } from "../../shared/dates";
import { APP_NAME } from "../../shared/app-name";
import { MarkdownReport } from "../../shared/report";
import { formatMoney } from "../../shared/money";
import { D01_ORDER_ID, orderDetailsUrl, orderSummaryUrl } from "./amazon/pages";
import type { AmazonTransaction } from "./amazon/transactions";
import type { OrderDocument } from "./match";
import type { FilledEntry, NeedsYou, NeedsYouKind, RunResult } from "./run";
import type { AmazonSheetRow } from "./sheet-rows";
import { type CombinationOutcome, MAX_INVOICES, MAX_OPTIONS } from "./sum-proposals";

export interface ReportContext {
  /** YYYY-MM-DD */
  date: string;
  sheetLabel: string;
  driveLabel: string;
}

const KIND_TITLES: Record<NeedsYouKind, string> = {
  "bad-date": "Bad date",
  "bad-amount": "Bad amount",
  unmatched: "No Amazon charge found",
  ambiguous: "Several possible charges",
  "ambiguous-invoice": "Several possible invoices",
  "no-document": "No document",
  "shared-total-unknown": "Shared invoice, total unreadable",
  error: "Error",
  "sheet-skip": "Skipped by the sheet check",
};

/** `amazon-receipts-<date>[-dry-run|-validate][-test-copy].md`, with -2, -3 and so on until the name is free. */
export function reportFileName(
  date: string,
  flags: { dryRun: boolean; testCopy: boolean; validate?: boolean },
  exists: (fileName: string) => boolean,
): string {
  const mode = flags.validate ? "-validate" : flags.dryRun ? "-dry-run" : "";
  const base = `amazon-receipts-${date}${mode}${flags.testCopy ? "-test-copy" : ""}`;
  let name = `${base}.md`;
  for (let n = 2; exists(name); n++) name = `${base}-${n}.md`;
  return name;
}

/** `logSummary`: a logged run's `Log rows` and `Refused (filled cell)` (`runLogged`), at the end of the Summary. */
export function buildReceiptsReport(
  result: RunResult,
  context: ReportContext,
  logSummary: readonly [string, number][] = [],
): MarkdownReport {
  const report = new MarkdownReport()
    .heading(1, `${APP_NAME}: Amazon receipts${result.dryRun ? " — DRY RUN" : ""}`)
    .paragraph(opening(result, context));
  if (result.fatal) report.paragraph(`Stopped: ${result.fatal}`);

  summary(report, result, logSummary);
  filledSection(report, result);
  itemsSection(report, result);
  needsYouSection(report, result);
  combinationsSection(report, result);
  flagsSection(report, result);

  report.heading(2, "Problems");
  if (result.problems.length === 0) report.paragraph("None.");
  else report.bullets(result.problems);
  return report;
}

function opening(result: RunResult, context: ReportContext): string {
  const { scope, window } = result;
  const scopeText = [scope.tab ? `Tab: ${scope.tab}` : "All month tabs", scope.since ? `since ${formatDate(scope.since)}` : null].filter(Boolean).join(", ");
  const windowText = window.start
    ? `collected from ${formatDate(window.start)}: ${window.transactions} transactions, match window ${window.matchWindowDays} days`
    : "nothing pending, so no transactions were collected";
  return (
    `${context.date}. Sheet: ${context.sheetLabel}. Drive: ${context.driveLabel}. ${scopeText}; ${windowText}. ` +
    (result.dryRun ? "Dry run: nothing uploaded or written." : "Every row below was written and re-checked.")
  );
}

function summary(report: MarkdownReport, result: RunResult, logSummary: readonly [string, number][]): void {
  const { counts } = result;
  const flagCount = flagGroups(result).reduce((sum, g) => sum + g.rows.length, 0);
  report.heading(2, "Summary").table(
    ["Item", "Count"],
    [
      [result.dryRun ? "Would fill" : "Filled", counts.filled],
      ["Reused files", counts.reusedFiles],
      [result.dryRun ? "New uploads (would upload)" : "New uploads", counts.newFiles],
      ["Filled rows left alone", counts.alreadyFilled],
      ...Object.entries(counts.needsYou).map(([kind, n]) => [`Needs you: ${KIND_TITLES[kind as NeedsYouKind].toLowerCase()}`, n as number]),
      ["Flags", flagCount],
      ["Problems", counts.problems],
      ...logSummary,
    ],
  );
}

function filledSection(report: MarkdownReport, result: RunResult): void {
  report.heading(2, result.dryRun ? "Would fill" : "Filled");
  if (result.filled.length === 0) {
    report.paragraph("None.");
    return;
  }
  report.table(
    ["Tab", "Row", "Date", "Amount", "File", "New or reused", "Order", "Case", "Receipt", "Category set", "Note"],
    result.filled.map((f) => [
      f.row.tab,
      f.row.rowIndex + 1,
      dateOf(f.row),
      formatMoney(f.row.amountCents),
      f.file.name,
      f.fileStatus === "reused" ? "reused" : f.fileStatus === "uploaded" ? "new" : "new (would upload)",
      orderLink(f.orderId),
      f.case,
      f.receipt,
      f.categorySet ? "House Items" : "",
      f.note ?? "",
    ]),
  );
}

/** What each filled charge covers, one row per item. Only when some charge has items; shared invoices and unreadable ones have none. */
function itemsSection(report: MarkdownReport, result: RunResult): void {
  const withItems = result.filled.filter((f) => f.items && f.items.length > 0);
  if (withItems.length === 0) return;
  report
    .heading(2, "Items")
    .paragraph("The discount of each document is shared over its items in proportion to their gross amounts.")
    .table(
      ["Tab", "Row", "Charge", "Item", "Quantity", "Gross", "Discount share"],
      withItems.flatMap((f) =>
        f.items!.map((item) => [
          f.row.tab,
          f.row.rowIndex + 1,
          formatMoney(f.row.amountCents),
          item.name,
          item.quantity,
          formatMoney(item.grossCents),
          item.discountShareCents === 0 ? "" : formatMoney(-item.discountShareCents),
        ]),
      ),
    );
}

function needsYouSection(report: MarkdownReport, result: RunResult): void {
  report.heading(2, "Needs you");
  if (result.needsYou.length === 0) {
    report.paragraph("None.");
    return;
  }
  for (const kind of Object.keys(KIND_TITLES) as NeedsYouKind[]) {
    const items = result.needsYou.filter((n) => n.kind === kind);
    if (items.length === 0) continue;
    report.heading(3, KIND_TITLES[kind]).table(
      ["Tab", "Row", "Date", "Amount", "What was found"],
      items.map((n) => [n.row.tab, n.row.rowIndex + 1, n.row.dateText || formatMaybe(n.row), n.row.amountText || formatMoney(n.row.amountCents), found(n, result.window.matchWindowDays)]),
    );
  }
}

function found(n: NeedsYou, windowDays: number): string {
  switch (n.kind) {
    case "bad-date":
      return "Fix the date";
    case "bad-amount":
      return `Fix the amount "${n.row.amountText}"`;
    case "unmatched":
      return `No Amazon charge of this amount in the ${windowDays} days before the date`;
    case "ambiguous":
      return n.candidates.map(describeCharge).join("; ");
    case "ambiguous-invoice":
      return `${n.orderIds.map(orderLink).join(", ")}: ${n.candidates.map((c) => `${c.kind} ${c.id} ${c.totalCents === null ? "(total unreadable)" : formatMoney(c.totalCents)}`).join("; ")}`;
    case "no-document":
      return `No document for ${n.orderIds.map(orderLink).join(", ")}`;
    case "shared-total-unknown":
      return `One invoice covers ${n.charges} charges (${orderLink(n.orderId)}) but its total could not be read`;
    case "error":
      return n.message;
    case "sheet-skip":
      return `${n.reason}: ${n.found}${n.leftInDrive ? `. New file left in Drive: ${n.leftInDrive.name}` : ""}`;
  }
}

/** The proposal rule's groups, one subsection per group. Nothing in it was attached. */
function combinationsSection(report: MarkdownReport, result: RunResult): void {
  report.heading(2, "Proposed combinations");
  const groups = result.proposedCombinations;
  if (groups.length === 0) {
    report.paragraph("None.");
    return;
  }
  report.paragraph(
    `Invoices whose totals add up to a charge to the cent, from the orders the charge lists, up to ${MAX_INVOICES} invoices per group. ` +
      "Nothing was attached. Check each proposal against the order, and pick an option where there is more than one.",
  );
  for (const group of groups) {
    report.heading(3, `Order ${group.orderIds.map(orderLink).join(", ")}`);
    const notes: string[] = [];
    const { outcome } = group;
    if (outcome.kind === "proposal") {
      report.table(
        ["Option", "Tab", "Row", "Date", "Charge", "Invoices"],
        outcome.options.flatMap((option, n) => {
          const counts = new Map<OrderDocument, number>();
          for (const c of option.charges) for (const i of c.invoices) counts.set(i, (counts.get(i) ?? 0) + 1);
          return option.charges.map((c) => [n + 1, ...chargeCells(c, c.open), c.invoices.map((i) => `${describeInvoice(i)}${counts.get(i)! > 1 ? " (shared)" : ""}`).join(" + ")]);
        }),
      );
      outcome.options.forEach((option, n) => {
        if (option.leftover.length > 0) notes.push(`Option ${n + 1}, not on any charge: ${option.leftover.map(describeInvoice).join(", ")}`);
      });
    } else {
      report.paragraph(whyNone(outcome)).table(["Tab", "Row", "Date", "Charge"], group.charges.map((c) => chargeCells(c, c.open)));
    }
    if (group.unreadable.length > 0) notes.push(`Not used, total unreadable: ${group.unreadable.map((i) => `${i.kind} ${i.id}`).join(", ")}`);
    if (notes.length > 0) report.bullets(notes);
  }
}

function chargeCells(c: { row: AmazonSheetRow; transaction: AmazonTransaction }, open: boolean): (string | number)[] {
  return [c.row.tab, open ? c.row.rowIndex + 1 : `${c.row.rowIndex + 1} (filled)`, dateOf(c.row), formatMoney(Math.abs(c.transaction.amountCents))];
}

function whyNone(outcome: Exclude<CombinationOutcome, { kind: "proposal" }>): string {
  switch (outcome.kind) {
    case "none":
      return (
        `No combination adds up to the cent. The charges come to ${formatMoney(outcome.chargedCents)} and the readable invoices not already on another row to ` +
        `${formatMoney(outcome.invoicedCents)}, a difference of ${formatMoney(Math.abs(outcome.invoicedCents - outcome.chargedCents))}.`
      );
    case "too-many-options":
      return `More than ${MAX_OPTIONS} combinations add up to the charges, so none is proposed.`;
    case "too-many-invoices":
      return `The orders have ${outcome.invoices} invoices, more than the ${MAX_INVOICES} the rule works with, so none is proposed.`;
  }
}

function describeInvoice(i: OrderDocument): string {
  return `${i.kind} ${i.id} ${i.totalCents === null ? "(total unreadable)" : formatMoney(i.totalCents)}`;
}

function describeCharge(tx: AmazonTransaction): string {
  return `${formatDate(tx.date)} ${formatMoney(Math.abs(tx.amountCents))} ${tx.orderIds.map(orderLink).join(", ")}`;
}

interface FlagGroup {
  title: string;
  rows: string[];
}

function flagGroups(result: RunResult): FlagGroup[] {
  const where = (f: FilledEntry) => `${f.row.tab} row ${f.row.rowIndex + 1}: ${orderLink(f.orderId)}`;
  const ofCase = (c: FilledEntry["case"]) => result.filled.filter((f) => f.case === c).map(where);
  return [
    { title: "Combined PDFs", rows: result.filled.filter((f) => f.case === "combined").map((f) => `${where(f)} → ${f.file.name}`) },
    { title: "No seller invoice", rows: ofCase("no-seller-invoice") },
    { title: "Refund fallback", rows: ofCase("refund-fallback") },
    { title: "Digital, not Prime", rows: ofCase("digital") },
    { title: "Hyperlink fallbacks", rows: result.filled.filter((f) => f.receipt === "hyperlink").map(where) },
    {
      title: "Notes not written",
      rows: result.filled.filter((f) => f.noteNotWritten).map((f) => `${f.row.tab} row ${f.row.rowIndex + 1}: Details already holds "${f.noteNotWritten!.found}", wanted "${f.noteNotWritten!.note}"`),
    },
    {
      title: "Left in Drive",
      rows: result.needsYou.flatMap((n) => (n.kind === "sheet-skip" && n.leftInDrive ? [`${n.leftInDrive.name} (${n.row.tab} row ${n.row.rowIndex + 1})`] : [])),
    },
  ].filter((g) => g.rows.length > 0);
}

function flagsSection(report: MarkdownReport, result: RunResult): void {
  report.heading(2, "Flags");
  const groups = flagGroups(result);
  const shared = result.flags.sharedInvoices;
  if (groups.length === 0 && shared.length === 0) {
    report.paragraph("None.");
    return;
  }
  if (shared.length > 0) {
    report.heading(3, "Shared invoices").table(
      ["Order", "File", "Total", "Charged", "Gap", "Charges"],
      shared.map((s) => [
        orderLink(s.orderId),
        s.file?.name ?? "",
        s.totalCents === null ? "unknown" : formatMoney(s.totalCents),
        formatMoney(s.chargedCents),
        s.gapCents === 0 ? formatMoney(0) : `**${s.gapCents === null ? "unknown" : formatMoney(s.gapCents)}**`,
        s.charges,
      ]),
    );
  }
  for (const g of groups) report.heading(3, g.title).bullets(g.rows);
}

function dateOf(row: AmazonSheetRow): string {
  return row.date ? formatDate(row.date) : row.dateText;
}

function formatMaybe(row: AmazonSheetRow): string {
  return row.date ? formatDate(row.date) : "(blank)";
}

/** An order as a Markdown link: its details page, or the printable summary for a D01- order. */
function orderLink(orderId: string): string {
  try {
    return `[${orderId}](${D01_ORDER_ID.test(orderId) ? orderSummaryUrl(orderId) : orderDetailsUrl(orderId)})`;
  } catch {
    return orderId;
  }
}
