// The cash-balance run: the month tabs and the Cash tab in through a sheet port, the manifest through a
// loader, and the report out as a result. Read-only. The caller wires the sheet and the manifest file, names
// the report (cashBalanceReportName) and writes it.

import { MONTH_NAMES } from "../../shared/dates";
import type { Sheets } from "../../shared/google/sheets";
import { formatMoney } from "../../shared/money";
import { APP_NAME } from "../../shared/app-name";
import { MarkdownReport } from "../../shared/report";
import { parseMonthTab } from "../../shared/tabs";
import type { Manifest } from "../receipts-inbox/manifest";
import { type CashBalance, planCashBalance, unaccountedFrom } from "./balance";

const CASH_TAB = "Cash";

export type CashBalanceSheetsPort = Pick<Sheets, "listTabs" | "readCells">;

export interface CashBalancePorts {
  sheets: CashBalanceSheetsPort;
  /** The receipts-inbox manifest; read after the sheet. */
  loadManifest: () => Manifest;
}

export interface CashBalanceOptions {
  sheetLabel: string;
  /** YYYY-MM-DD, for the report. */
  today: string;
}

export interface CashBalanceRun {
  balance: CashBalance;
  report: MarkdownReport;
}

export async function runCashBalance(ports: CashBalancePorts, opts: CashBalanceOptions): Promise<CashBalanceRun> {
  const { sheets } = ports;
  const tabs = (await sheets.listTabs()).filter((t) => parseMonthTab(t.title)).sort((a, b) => a.index - b.index);
  const cashCells = await sheets.readCells(CASH_TAB);
  const monthTabs = [];
  for (const tab of tabs) monthTabs.push({ title: tab.title, cells: await sheets.readCells(tab.title) });
  const manifest = ports.loadManifest();

  const balance = planCashBalance({ cashCells, monthTabs, manifest: manifest.entries });
  return { balance, report: buildReport(balance, opts) };
}

/** "cash-balance-<date>[-test-copy].md", numbered from -2 when the name is taken. */
export function cashBalanceReportName(
  today: string,
  flags: { testCopy: boolean },
  exists: (name: string) => boolean,
): string {
  const base = `cash-balance-${today}${flags.testCopy ? "-test-copy" : ""}`;
  let name = `${base}.md`;
  for (let n = 2; exists(name); n++) name = `${base}-${n}.md`;
  return name;
}

function buildReport(r: CashBalance, opts: CashBalanceOptions): MarkdownReport {
  const { totals } = r;
  const unread = r.unreadAmounts.length;
  // A tab with no such row has the report it always had.
  const [carried, fees] = [totals.carriedOverCents > 0, totals.feesCents > 0];
  const report = new MarkdownReport()
    .heading(1, `${APP_NAME}: Cash balance`)
    .paragraph(`${opts.today}. Sheet: ${opts.sheetLabel}. Read-only: nothing was written to the sheet.`)
    .heading(2, "Headline")
    .paragraph(
      totals.unaccountedCents === 0
        ? unread === 0
          ? "The cash withdrawn is fully accounted for."
          : "The cash withdrawn is accounted for by the amounts that can be read."
        : `Unaccounted cash: ${formatMoney(totals.unaccountedCents)} (${unaccountedFrom(totals)}).`,
    )
    .heading(2, "Totals")
    .table(
      ["Item", "Amount"],
      [
        ...(carried ? [["Carried over (Cash tab)", formatMoney(totals.carriedOverCents)]] : []),
        ["Withdrawn (month tabs)", formatMoney(totals.withdrawnCents)],
        ["Accounted for (Cash tab payments)", formatMoney(totals.accountedCents)],
        ...(fees ? [["Card fees (Cash tab)", formatMoney(totals.feesCents)]] : []),
        ["Waiting in the manifest", formatMoney(totals.waitingCents)],
        ["Unaccounted", formatMoney(totals.unaccountedCents)],
      ],
    );
  if (unread > 0) {
    report
      .heading(2, "Amounts that can't be read")
      .paragraph("No figure in this report has these. Fix each amount in the sheet and run this again.")
      .table(
        ["Tab", "Row", "Date", "Vendor", "Shows"],
        r.unreadAmounts.map((u) => [u.tab, u.row, u.date, u.vendor, u.shows]),
      );
  }
  if (r.skippedTabs.length > 0) report.heading(2, "Tabs skipped").bullets(r.skippedTabs);

  report.heading(2, "Per month").table(
    ["Month", "Withdrawn", "Cash payments", "Receipts waiting", "Balance at month end"],
    r.months.map((m) => [
      `${MONTH_NAMES[m.month - 1]} ${m.year}`,
      formatMoney(m.withdrawnCents),
      formatMoney(m.paymentsCents),
      formatMoney(m.waitingCents),
      formatMoney(m.balanceCents),
    ]),
  );

  report.heading(2, "Withdrawals check");
  const noGap = r.missingOnCashTab.length === 0 && r.missingOnMonthTabs.length === 0;
  report.paragraph(noGap ? "Every withdrawal has its partner." : "Matched by date and amount.");
  report.table(
    ["Month-tab withdrawal with no Cash tab partner: tab", "Row", "Date", "Amount"],
    r.missingOnCashTab.map((w) => [w.tab, w.row, w.date, formatMoney(w.amountCents)]),
  );
  report.table(
    ["Cash tab withdrawal with no month-tab partner: Cash row", "Date", "Amount"],
    r.missingOnMonthTabs.map((w) => [w.row, w.date, formatMoney(w.amountCents)]),
  );

  // As above: only a tab with such a row has the section.
  if (r.feesLeftOver.length > 0)
    report
      .heading(2, "Card fees that fit no withdrawal")
      .paragraph(
        "No withdrawal has the fee's date, the fee is as large as one that has, or another fee row was taken for it. The totals leave these out, and the balances count them.",
      )
      .table(
        ["Cash row", "Date", "Vendor", "Amount"],
        r.feesLeftOver.map((f) => [f.row, f.date, f.vendor, formatMoney(f.amountCents)]),
      );

  report
    .heading(2, "Payments without a receipt")
    .paragraph(r.paymentsWithoutReceipt.length === 0 ? "None." : "Cash tab payment rows with an empty receipt cell.");
  report.table(
    ["Cash row", "Date", "Vendor", "Amount"],
    r.paymentsWithoutReceipt.map((p) => [p.row, p.date, p.vendor, formatMoney(p.amountCents)]),
  );

  report
    .heading(2, "Balance check")
    .paragraph(
      r.balanceMismatches.length === 0
        ? "The balance column agrees with the amounts."
        : "Rows where the balance column differs from the balance recomputed from the amounts.",
    );
  report.table(
    ["Cash row", "Shown", "Expected"],
    r.balanceMismatches.map((b) => [
      b.row,
      b.shownCents === null ? "(empty)" : formatMoney(b.shownCents),
      formatMoney(b.expectedCents),
    ]),
  );
  return report;
}
