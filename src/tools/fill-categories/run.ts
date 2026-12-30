// The fill-categories run: the bank CSV text in as an option, the month tabs through a sheet port, the
// Category and Tag writes out through the same port, and the report out as a result. The caller reads the
// files, checks the live target, names the report (fillCategoriesReportName) and writes it.

import { maskIban } from "../../shared/bank-ids";
import { formatDate, fromSheetsSerial, tryParseDate } from "../../shared/dates";
import type { Sheets } from "../../shared/google/sheets";
import { tryParseMoney } from "../../shared/money";
import { moneyInTeller, type OpenTool, readRecord } from "../../shared/payment-side";
import { APP_NAME } from "../../shared/app-name";
import { MarkdownReport } from "../../shared/report";
import { type CellWrite, findHeader } from "../../shared/sheet-cells";
import { parseMonthTab } from "../../shared/tabs";
import { type ChangeKeys, NO_KEYS } from "../../shared/write-path/changes";
import type { AliasTable } from "../import-bank-statement/aliases";
import { detectFormat } from "../import-bank-statement/bank-format";
import {
  planCategories,
  planTags,
  sheetHistory,
  type CategoryDecision,
  type CategoryRow,
  type TagDecision,
  type TagRow,
} from "./plan";

const COLUMNS = ["Date", "Vendor", "Amount", "Category"] as const;

export type FillCategoriesSheetsPort = Pick<Sheets, "listTabs" | "readCells" | "writeCells">;

export interface FillCategoriesPorts {
  /** Opens the sheet. Called only once the bank CSV has parsed, so a wrong file fails before sign-in. */
  openSheets: () => Promise<FillCategoriesSheetsPort>;
  /**
   * Opens the tool spreadsheet, when the program has one: the import record is read there once it has been copied, and
   * from the sheet before that. Only read.
   */
  openTool?: OpenTool;
  log: (line: string) => void;
  /** On the write path, each filled row's cells are one Change; none for a dry run. */
  keys?: ChangeKeys;
  /** The run lock's: asked before each tab's writes. Once true, the tabs left aren't written, nor counted as filled. */
  shouldStop?: () => boolean;
}

/** A filled row's Why in the log: where its Category, or else its Tag, came from. */
const CATEGORY_WHY: Record<Extract<CategoryDecision, { status: "fill" }>["source"], string> = {
  bank: "Category from the bank booking's alias",
  "vendor name": "Category from the vendor's alias",
  "sheet history": "Category the sheet usually gives this vendor",
};
const TAG_WHY: Record<TagDecision["source"], string> = {
  bank: "Tag from the bank booking's alias",
  "vendor name": "Tag from the vendor's alias",
};

export interface FillCategoriesOptions {
  /** The bank CSV's base name, for the log and the report, which show it with the IBAN masked. */
  fileName: string;
  /** The bank CSV's text. */
  text: string;
  aliases: AliasTable;
  /** config.vendorName: the Amazon vendor, for the bank rule. */
  vendorName: string;
  /** Bank bookings pair with sheet rows at most this many days apart. */
  maxDays: number;
  dryRun: boolean;
  sheetLabel: string;
  /** YYYY-MM-DD, for the report. */
  today: string;
}

/** A sheet row with an empty Category, where it is and how the sheet shows it. */
export type EmptyCategoryRow = CategoryRow & {
  sheetId: number;
  categoryCol: number;
  dateText: string;
  amountText: string;
};

/** A sheet row with an empty Tag, where it is and how the sheet shows it. */
export type EmptyTagRow = TagRow & { sheetId: number; tagCol: number; dateText: string; amountText: string };

export interface FillCategoriesResult {
  /** One per row in `empty`, in the same order. */
  decisions: CategoryDecision[];
  empty: EmptyCategoryRow[];
  /** Only the rows that get a Tag. */
  tagDecisions: TagDecision<EmptyTagRow>[];
  emptyTags: EmptyTagRow[];
  skippedTabs: string[];
  /** The report, its Summary ending with the log's rows when the run was logged. */
  report: (logRows?: readonly [string, number][]) => MarkdownReport;
}

export async function runFillCategories(
  ports: FillCategoriesPorts,
  opts: FillCategoriesOptions,
): Promise<FillCategoriesResult> {
  // The bank names its export after the account's IBAN: mask it as the import does.
  const fileMasked = maskIban(opts.fileName);
  const format = detectFormat(opts.text);
  const bank = format.parse(opts.text).booked;
  ports.log(`File: ${fileMasked} (${format.label}): ${bank.length} booked rows`);

  const sheets = await ports.openSheets();
  const allTabs = await sheets.listTabs();
  const tabs = allTabs.filter((t) => parseMonthTab(t.title)).sort((a, b) => a.index - b.index);
  const record = await readRecord(sheets, allTabs, ports.openTool);
  const tellMoneyIn = moneyInTeller(typeof record === "string" ? [] : (record ?? []));

  const filled: { vendor: string; category: string }[] = [];
  let empty: EmptyCategoryRow[] = [];
  const skippedTabs: string[] = [];
  const emptyTags: EmptyTagRow[] = [];
  for (const tab of tabs) {
    const cells = await sheets.readCells(tab.title);
    let header;
    try {
      header = findHeader(
        cells.map((r) => r.map((c) => c.text)),
        COLUMNS,
      );
    } catch (err) {
      skippedTabs.push(`${tab.title}: ${(err as Error).message}`);
      continue;
    }
    const col = header.columns;
    const tagCol = (cells[header.rowIndex] ?? []).findIndex((c) => c.text.trim().toLowerCase() === "tag");
    for (let rowIndex = header.rowIndex + 1; rowIndex < cells.length; rowIndex++) {
      const r = cells[rowIndex]!;
      const vendor = r[col.Vendor!]?.text.trim() ?? "";
      const amountText = r[col.Amount!]?.text ?? "";
      const cents = tryParseMoney(amountText);
      if (vendor === "" || cents === null) continue;
      if (tagCol !== -1 && (r[tagCol]?.text.trim() ?? "") === "") {
        const tagDate = r[col.Date!];
        emptyTags.push({
          tab: tab.title,
          rowIndex,
          date: tagDate
            ? (tryParseDate(tagDate.text) ??
              (tagDate.numberValue !== null ? fromSheetsSerial(tagDate.numberValue) : null))
            : null,
          amountCents: Math.abs(cents),
          vendor,
          sheetId: tab.sheetId,
          tagCol,
          dateText: tagDate?.text ?? "",
          amountText,
        });
      }
      const category = r[col.Category!]?.text.trim() ?? "";
      if (category !== "") {
        filled.push({ vendor, category });
        continue;
      }
      const dateCell = r[col.Date!];
      const line = {
        tab: tab.title,
        date: dateCell
          ? (tryParseDate(dateCell.text) ??
            (dateCell.numberValue !== null ? fromSheetsSerial(dateCell.numberValue) : null))
          : null,
        amountCents: Math.abs(cents),
        vendor,
      };
      empty.push({
        ...line,
        rowIndex,
        // An Amount with a "+" isn't read above, so no such row gets here: it is never filled.
        moneyIn: tellMoneyIn({ ...line, category, showsIn: false }),
        sheetId: tab.sheetId,
        categoryCol: col.Category!,
        dateText: dateCell?.text ?? "",
        amountText,
      });
    }
  }

  let decisions = planCategories(empty, bank, opts.aliases, opts.vendorName, sheetHistory(filled), opts.maxDays);
  let tagDecisions = planTags(emptyTags, bank, opts.aliases, opts.maxDays);

  if (!opts.dryRun) {
    const keys = ports.keys ?? NO_KEYS;
    // One Change per row: a row's Category and Tag go together, under the Category's Why if it has one.
    const assign = (tab: string, row: number, why: string) =>
      keys.assign(`fill-categories:${tab}:${row}`, why, { cells: [{ tab, row }] });
    for (const [n, tab] of tabs.entries()) {
      const writes: CellWrite[] = [];
      decisions.forEach((d, i) => {
        const r = empty[i]!;
        if (r.tab !== tab.title || d.status !== "fill") return;
        assign(r.tab, r.rowIndex, CATEGORY_WHY[d.source]);
        writes.push({ row: r.rowIndex, col: r.categoryCol, value: { kind: "text", text: d.category } });
      });
      for (const d of tagDecisions) {
        if (d.row.tab !== tab.title) continue;
        assign(d.row.tab, d.row.rowIndex, TAG_WHY[d.source]);
        writes.push({ row: d.row.rowIndex, col: d.row.tagCol, value: { kind: "text", text: d.tags.join(", ") } });
      }
      if (writes.length === 0) continue;
      if (ports.shouldStop?.()) {
        // The rows to fill from here on weren't filled: the report and the counts leave them out.
        const left = new Set(tabs.slice(n).map((t) => t.title));
        const made = decisions.map((d) => d.status !== "fill" || !left.has(d.row.tab));
        decisions = decisions.filter((_, i) => made[i]);
        empty = empty.filter((_, i) => made[i]);
        tagDecisions = tagDecisions.filter((d) => !left.has(d.row.tab));
        break;
      }
      await sheets.writeCells(tab.sheetId, writes);
    }
  }

  const report = (logRows: readonly [string, number][] = []) =>
    buildReport(decisions, empty, tagDecisions, emptyTags, {
      dryRun: opts.dryRun,
      sheetLabel: opts.sheetLabel,
      file: fileMasked,
      maxDays: opts.maxDays,
      skippedTabs,
      today: opts.today,
      logRows,
      record: record === null ? "none" : record === "unreadable" ? "unreadable" : "read",
    });
  return { decisions, empty, tagDecisions, emptyTags, skippedTabs, report };
}

/** The run's counts in plain words: the console's last line, and the log's `run finished` row. */
export function fillCategoriesSummaryLine(
  result: Pick<FillCategoriesResult, "decisions" | "tagDecisions">,
  dryRun: boolean,
): string {
  const fills = result.decisions.filter((d) => d.status === "fill").length;
  const tags = result.tagDecisions.length;
  return (
    `${dryRun ? "Would fill" : "Filled"} ${fills} ${fills === 1 ? "Category" : "Categories"} and ` +
    `${tags} ${tags === 1 ? "Tag" : "Tags"}; ${result.decisions.length - fills} need you`
  );
}

/** "fill-categories-<date>[-dry-run][-test-copy].md", numbered from -2 when the name is taken. */
export function fillCategoriesReportName(
  today: string,
  flags: { dryRun: boolean; testCopy: boolean },
  exists: (name: string) => boolean,
): string {
  const base = `fill-categories-${today}${flags.dryRun ? "-dry-run" : ""}${flags.testCopy ? "-test-copy" : ""}`;
  let name = `${base}.md`;
  for (let n = 2; exists(name); n++) name = `${base}-${n}.md`;
  return name;
}

/** Why a row's direction is not known, by what was found of the import record. */
const NOT_KNOWN = {
  read: "Direction not known: the import record doesn't have the line, or has a payment in and one out that are alike. The line may be either, so nothing is filled: pick its Category.",
  none: "Direction not known: there is no import record to tell a payment in from one out, so nothing is filled: pick each Category.",
  unreadable:
    "Direction not known: the import record can't be read, since its columns aren't all there, so nothing is filled. Call support.",
} as const;

function buildReport(
  decisions: readonly CategoryDecision[],
  rows: readonly { dateText: string; amountText: string }[],
  tagDecisions: readonly TagDecision<EmptyTagRow>[],
  tagRows: readonly unknown[],
  context: {
    dryRun: boolean;
    sheetLabel: string;
    file: string;
    maxDays: number;
    skippedTabs: string[];
    today: string;
    logRows: readonly [string, number][];
    record: keyof typeof NOT_KNOWN;
  },
): MarkdownReport {
  const fills = decisions.flatMap((d, i) => (d.status === "fill" ? [{ d, i }] : []));
  const bySource = (s: string) => fills.filter(({ d }) => d.source === s).length;
  const where = (d: CategoryDecision, i: number) => [
    d.row.tab,
    d.row.rowIndex + 1,
    rows[i]!.dateText,
    d.row.vendor,
    rows[i]!.amountText,
  ];

  const report = new MarkdownReport()
    .heading(1, `${APP_NAME}: Category fill${context.dryRun ? " — DRY RUN" : ""}`)
    .paragraph(
      `${context.today}. Sheet: ${context.sheetLabel}. File: ${context.file}. Bank bookings paired at most ${context.maxDays} days apart.` +
        (context.dryRun ? " Dry run: nothing written." : ""),
    )
    .heading(2, "Summary")
    .table(
      ["Item", "Count"],
      [
        ["Empty Category", decisions.length],
        [context.dryRun ? "Would fill from the bank booking" : "Filled from the bank booking", bySource("bank")],
        [context.dryRun ? "Would fill from the vendor name" : "Filled from the vendor name", bySource("vendor name")],
        [
          context.dryRun ? "Would fill from the sheet's history" : "Filled from the sheet's history",
          bySource("sheet history"),
        ],
        ["Need you", decisions.length - fills.length],
        ["Empty Tag", tagRows.length],
        [context.dryRun ? "Would fill Tag" : "Filled Tag", tagDecisions.length],
        ...context.logRows,
      ],
    );
  if (context.skippedTabs.length > 0) report.heading(2, "Tabs skipped").bullets(context.skippedTabs);

  const needs = decisions.flatMap((d, i) =>
    d.status === "needs-you"
      ? [
          [
            ...where(d, i),
            d.booking?.counterparty ?? "",
            d.row.moneyIn === null ? "not known" : d.row.moneyIn ? "credit" : "debit",
          ],
        ]
      : [],
  );
  report
    .heading(2, "Need you")
    .paragraph(
      needs.length === 0 ? "None." : "No alias and no clear history: pick a Category, or add an alias and run again.",
    );
  if (decisions.some((d) => d.row.moneyIn === null)) report.paragraph(NOT_KNOWN[context.record]);
  report.table(["Tab", "Row", "Date", "Vendor", "Amount", "Bank counterparty", "Direction"], needs);

  report.heading(2, context.dryRun ? "Would fill" : "Filled").table(
    ["Tab", "Row", "Date", "Vendor", "Amount", "Category", "From", "Rule", "Bank date"],
    fills.map(({ d, i }) => [
      ...where(d, i),
      d.status === "fill" ? d.category : "",
      d.status === "fill" ? d.source : "",
      d.status === "fill" ? d.rule : "",
      d.booking ? formatDate(d.booking.bookingDate) : "",
    ]),
  );
  if (tagDecisions.length > 0) {
    report.heading(2, context.dryRun ? "Would fill Tag" : "Tags filled").table(
      ["Tab", "Row", "Date", "Vendor", "Amount", "Tag", "From"],
      tagDecisions.map((d) => [
        d.row.tab,
        d.row.rowIndex + 1,
        d.row.dateText,
        d.row.vendor,
        d.row.amountText,
        d.tags.join(", "),
        d.source,
      ]),
    );
  }
  return report;
}
