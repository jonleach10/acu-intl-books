// The duplicate-scan report text. Pure: a scan result in, Markdown out.
// Function declarations throughout, so the entry file can call them wherever it sits in the module.

import { formatMoney } from "../../shared/money";
import { APP_NAME } from "../../shared/app-name";
import { MarkdownReport } from "../../shared/report";
import { type Copy, type DuplicateScan, type Guess, type RowRef, type Unlinked, type UnlinkedCategory, cashSummary } from "./scan";

export interface ReportHeader {
  today: string;
  sheetLabel: string;
  driveLabel: string;
  folderCount: number;
  /** The cash-balance report's unaccounted figure and what it is made of, shown next to the cash candidates' total. */
  cashUnaccounted?: { cents: number; from: string };
}

function rowsText(rows: readonly RowRef[]): string {
  return rows.length === 0 ? "none" : rows.map((r) => `${r.tab} row ${r.row}`).join("; ");
}

function copyRows(copies: readonly Copy[]): string[][] {
  return copies.map((c) => [c.folder, c.name, rowsText(c.linkedRows)]);
}

function laterText(g: Guess): string {
  return g.dayGap === undefined ? "" : `, ${g.dayGap} ${g.dayGap === 1 ? "day" : "days"} later`;
}

function guessText(g: Guess): string {
  if (g.receipt === "empty") return `${g.tab} row ${g.row} (Receipt empty${laterText(g)})`;
  return `${g.tab} row ${g.row} (Receipt holds ${g.otherFile ?? "another file"}${laterText(g)})`;
}

const GROUPS: { category: UnlinkedCategory; title: string; text: string }[] = [
  { category: "combined-part", title: "Parts of a combined PDF", text: "A (1)/(2) scan whose combined file is linked. The scan is a left-over part and can go." },
  {
    category: "spare",
    title: "Spare copies",
    text: "A row with this amount and the same date, or booked up to 5 days later (a card payment), already holds another receipt, so the file is probably a spare.",
  },
  {
    category: "missing-chip",
    title: "Likely missing chip",
    text: "A row with this amount and the same date, or booked up to 5 days later (a card payment), has an empty Receipt cell. The chip may be missing.",
  },
  { category: "no-row", title: "No row found", text: "No row in that month's tab has this amount, on the same date or up to 5 days later, and the file is not a cash candidate. The last column says why." },
];

function unlinkedRows(items: readonly Unlinked[], category: UnlinkedCategory): string[][] {
  return items.map((u) => {
    if (category === "combined-part") return [u.folder, u.name, u.combinedInto ?? ""];
    if (category === "no-row") return [u.folder, u.name, u.note ?? ""];
    return [u.folder, u.name, u.guesses.map(guessText).join("; ")];
  });
}

function cashText(u: Unlinked): string {
  const m = u.cash!.match;
  if (m === null) return "Not on the Cash tab";
  const apart = m.dayGap === 0 ? "" : `, ${m.dayGap} ${m.dayGap === 1 ? "day" : "days"} apart`;
  const holds = m.receipt === "empty" ? "Receipt empty" : `Receipt holds ${m.otherFile ?? "another file"}`;
  return `On the Cash tab: Cash row ${m.row}, ${m.date} (${holds}${apart})`;
}

/** The "Possibly paid in cash" group: no bank row fits, so the Cash tab is checked. */
function cashGroup(report: MarkdownReport, items: readonly Unlinked[], unaccounted: ReportHeader["cashUnaccounted"]): void {
  const sum = cashSummary(items);
  report
    .heading(3, `Possibly paid in cash (${sum.onTab.length + sum.notOnTab.length})`)
    .paragraph(
      "No row has this amount, on the same date or up to 5 days later. The file may be a cash payment, so the Cash tab is checked: a payment with the same amount and a date within 3 days. A file can also be a card payment missing from the bank import.",
    )
    .table(
      ["Folder", "Name", "Amount", "Date", "Cash tab"],
      [...sum.onTab, ...sum.notOnTab].map((u) => [u.folder, u.name, formatMoney(u.cash!.amountCents), u.cash!.date, cashText(u)]),
    )
    .paragraph(
      `Total ${formatMoney(sum.totalCents)}. On the Cash tab, which links another file or none: ${formatMoney(sum.onTabCents)}. Not on the Cash tab: ${formatMoney(sum.notOnTabCents)}. Copies of one name count once.`,
    );
  if (unaccounted !== undefined) {
    report.paragraph(
      `For comparison, the cash balance has unaccounted ${formatMoney(unaccounted.cents)} (cash ${unaccounted.from}).`,
    );
  }
}

export function buildReport(r: DuplicateScan, h: ReportHeader): MarkdownReport {
  const report = new MarkdownReport()
    .heading(1, `${APP_NAME}: Duplicate scan`)
    .paragraph(`${h.today}. Sheet: ${h.sheetLabel}. Drive: ${h.driveLabel}. ${h.folderCount} month folders. Read-only: nothing was written.`);
  if (r.skippedTabs.length > 0) report.heading(2, "Tabs skipped").bullets(r.skippedTabs);

  report.heading(2, "Same content").paragraph(r.sameContent.length === 0 ? "None." : "Files with the same checksum, in different folders or twice in one. The last column says which copy a chip or link points to.");
  for (const g of r.sameContent) report.table(["Folder", "Name", "Pointed at by"], copyRows(g.copies));

  report.heading(2, "Same name stem").paragraph(r.sameStem.length === 0 ? "None." : "The same name once any (n) suffix is removed, but different content. These may be two receipts for one charge.");
  for (const g of r.sameStem) report.table(["Folder", "Name", "Pointed at by"], copyRows(g.copies));

  report.heading(2, "Not linked").paragraph(r.unlinked.length === 0 ? "None." : `${r.unlinked.length} files in month folders that no cell's chip or link points at, in groups. The guess is a row in that month's tab with the same amount and the same date or a bank date up to 5 days later.`);
  for (const g of GROUPS) {
    const items = r.unlinked.filter((u) => u.category === g.category && (g.category !== "no-row" || u.cash === undefined));
    if (g.category === "no-row") {
      const cash = r.unlinked.filter((u) => u.category === "no-row" && u.cash !== undefined);
      if (cash.length > 0) cashGroup(report, cash, h.cashUnaccounted);
    }
    if (items.length === 0) continue;
    const headers = g.category === "combined-part" ? ["Folder", "Name", "Combined file"] : g.category === "no-row" ? ["Folder", "Name", "Why"] : ["Folder", "Name", "Row it might belong to"];
    report.heading(3, `${g.title} (${items.length})`).paragraph(g.text).table(headers, unlinkedRows(items, g.category));
  }

  report.heading(2, "Linked twice").paragraph(r.linkedTwice.length === 0 ? "None." : "One file that two or more rows point at. This is allowed (shared order confirmations); confirm each.");
  report.table(["File", "Rows"], r.linkedTwice.map((l) => [l.name ?? `(not in the scanned folders) ${l.id}`, rowsText(l.rows)]));
  return report;
}
