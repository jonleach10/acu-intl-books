// Finds data problems for support to fix by hand after the split. Nothing here changes data.

import { MONTH_NAMES, daysBetween, tryParseDate, type CalendarDate } from "../../shared/dates";
import { formatMoney, tryParseMoney } from "../../shared/money";
import { hasContent, type Grid, type Section } from "./sections";

export type IssueKind =
  | "blank-date"
  | "bad-date"
  | "wrong-month"
  | "bad-amount"
  | "possible-duplicate"
  | "receipt-in-details"
  | "receipt-amount"
  | "receipt-vendor"
  | "stray-value";

export interface Issue {
  month: number;
  /** 0-based row in the source tab. */
  sourceRow: number;
  kind: IssueKind;
  message: string;
}

export interface Columns {
  Date: number;
  Vendor: number;
  Amount: number;
  Category: number;
  Details: number;
  Receipt: number;
}

interface Entry {
  row: number;
  month: number;
  date: CalendarDate | null;
  dateText: string;
  vendor: string;
  cents: number | null;
  details: string;
  receipt: string;
}

const RECEIPT_NAME = /^(.+?)_(€[^_]+)_/;
const LOOKS_LIKE_FILE = /\.(pdfk?|jpe?g|png|heic)\b|_€\d/i;
const DUPLICATE_WINDOW_DAYS = 7;

export function findIssues(rows: Grid, headerRow: number, cols: Columns, sections: readonly Section[], year: number) {
  const six = Object.values(cols);
  const issues: Issue[] = [];
  const entries: Entry[] = [];

  for (const s of sections) {
    // Divider rows are deleted by the migration, so anything else on them would be lost.
    const strays = cellsOutside(rows[s.dividerRow], [cols.Date]);
    if (strays.length > 0) {
      issues.push({
        month: s.month,
        sourceRow: s.dividerRow,
        kind: "stray-value",
        message: `${MONTH_NAMES[s.month - 1]} divider row has extra values (${strays.join(", ")}); they will not be copied`,
      });
    }

    for (let r = s.start; r < s.end; r++) {
      const row = rows[r] ?? [];
      const strayCells = cellsOutside(row, six);
      if (strayCells.length > 0) {
        issues.push({
          month: s.month,
          sourceRow: r,
          kind: "stray-value",
          message: `Values outside the six columns: ${strayCells.join(", ")}`,
        });
      }
      if (!hasContent(row, six)) continue;

      const text = (c: number) => (row[c] ?? "").trim();
      const dateText = text(cols.Date);
      const entry: Entry = {
        row: r,
        month: s.month,
        date: tryParseDate(dateText),
        dateText,
        vendor: text(cols.Vendor),
        cents: tryParseMoney(text(cols.Amount)),
        details: text(cols.Details),
        receipt: text(cols.Receipt),
      };
      entries.push(entry);

      const add = (kind: IssueKind, message: string) => issues.push({ month: s.month, sourceRow: r, kind, message });

      if (!dateText) add("blank-date", "Date is blank");
      else if (!entry.date) add("bad-date", `Date "${dateText}" is not DD.MM.YYYY`);
      else if (entry.date.year !== year || entry.date.month !== s.month) {
        add("wrong-month", `Date ${dateText} is outside ${MONTH_NAMES[s.month - 1]} ${year}`);
      }

      if (entry.cents === null) add("bad-amount", `Amount "${text(cols.Amount)}" is not a number`);
      if (entry.details && LOOKS_LIKE_FILE.test(entry.details)) {
        add("receipt-in-details", `Details holds what looks like a receipt: ${entry.details}`);
      }
    }
  }

  issues.push(...receiptIssues(entries), ...duplicateIssues(entries, year));
  return issues.sort((a, b) => a.sourceRow - b.sourceRow || a.kind.localeCompare(b.kind));
}

function cellsOutside(row: readonly string[] | undefined, keep: readonly number[]): string[] {
  return (row ?? []).flatMap((v, c) =>
    !keep.includes(c) && v.trim() !== "" ? [`${columnLetter(c)}="${v.trim()}"`] : [],
  );
}

export function columnLetter(col: number): string {
  let s = "";
  for (let n = col + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}

/** Receipt filename amount or vendor that does not fit the row. Shared invoices whose rows add up are fine. */
function receiptIssues(entries: readonly Entry[]): Issue[] {
  const byReceipt = new Map<string, Entry[]>();
  for (const e of entries) if (e.receipt) byReceipt.set(e.receipt, [...(byReceipt.get(e.receipt) ?? []), e]);

  const issues: Issue[] = [];
  for (const e of entries) {
    const m = RECEIPT_NAME.exec(e.receipt);
    if (!m) continue;
    const [, fileVendor = "", fileAmount = ""] = m;

    if (!vendorsMatch(e.vendor, fileVendor)) {
      issues.push({
        month: e.month,
        sourceRow: e.row,
        kind: "receipt-vendor",
        message: `Receipt ${e.receipt} names "${fileVendor}" but the vendor is "${e.vendor}"`,
      });
    }

    const fileCents = sumAmounts(fileAmount);
    if (fileCents === null || e.cents === null || fileCents === e.cents) continue;
    const shared = byReceipt.get(e.receipt)!;
    const total = shared.reduce((sum, s) => sum + (s.cents ?? 0), 0);
    if (shared.length > 1 && total === fileCents) continue;

    issues.push({
      month: e.month,
      sourceRow: e.row,
      kind: "receipt-amount",
      message:
        `Receipt ${e.receipt} says ${formatMoney(fileCents)}, row is ${formatMoney(e.cents)}` +
        (shared.length > 1 ? ` (file is on ${shared.length} rows totalling ${formatMoney(total)})` : ""),
    });
  }
  return issues;
}

/** "€17.10+€2.50" → 1960. */
function sumAmounts(text: string): number | null {
  let total = 0;
  for (const part of text.split("+")) {
    const cents = tryParseMoney(part);
    if (cents === null) return null;
    total += cents;
  }
  return total;
}

/** Loose match: "Blumen Beispiel OHG" ~ "BlumenBeispiel", "Werkstatt Fiktiv" ~ "Fiktivladen", "XY.EXAMPLE" ~ "X&Y". */
export function vendorsMatch(vendor: string, fileVendor: string): boolean {
  const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9äöüß]/g, "");
  const v = norm(vendor);
  const f = norm(fileVendor);
  if (!v || !f) return true;
  if (v.includes(f) || f.includes(v)) return true;
  const tokens = vendor
    .toLowerCase()
    .split(/[^a-z0-9äöüß]+/)
    .filter((t) => t.length >= 4);
  return tokens.some((t) => f.includes(t));
}

/**
 * Two patterns:
 * - the same date and amount on several rows (unless every row has its own receipt for that amount,
 *   which is how genuine repeat purchases look);
 * - a row with a blank or out-of-month date whose amount appears on a dated row within a week of its month.
 */
function duplicateIssues(entries: readonly Entry[], year: number): Issue[] {
  const issues: Issue[] = [];
  const label = (e: Entry) => `${MONTH_NAMES[e.month - 1]} row ${e.row + 1} (${e.vendor || "no vendor"})`;

  const reported = new Set<Entry>();
  const groups = new Map<string, Entry[]>();
  for (const e of entries) {
    if (!e.date || e.cents === null) continue;
    const key = `${e.dateText}|${e.cents}`;
    groups.set(key, [...(groups.get(key) ?? []), e]);
  }
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    const receipts = group.map((e) => e.receipt);
    const allOwnReceipts =
      receipts.every((r) => r !== "") &&
      new Set(receipts).size === receipts.length &&
      group.every((e) => sumAmounts(RECEIPT_NAME.exec(e.receipt)?.[2] ?? "") === e.cents);
    if (allOwnReceipts) continue;

    group.forEach((e) => reported.add(e));
    const first = group[0]!;
    const vendors = [...new Set(group.map((e) => e.vendor))];
    issues.push({
      month: first.month,
      sourceRow: first.row,
      kind: "possible-duplicate",
      message:
        `${group.length} rows on ${first.dateText} for ${formatMoney(first.cents!)} (${vendors.join(" / ")}): ` +
        `source rows ${group
          .slice(0, 10)
          .map((e) => e.row + 1)
          .join(", ")}${group.length > 10 ? ", …" : ""}`,
    });
  }

  for (const e of entries) {
    if (e.cents === null || reported.has(e)) continue;
    const outOfMonth = !e.date || e.date.year !== year || e.date.month !== e.month;
    if (!outOfMonth) continue;
    const monthStart = { year, month: e.month, day: 1 };
    const nextMonthStart = e.month === 12 ? { year: year + 1, month: 1, day: 1 } : { year, month: e.month + 1, day: 1 };
    const candidates = entries.filter(
      (o) =>
        o !== e &&
        o.cents === e.cents &&
        o.date !== null &&
        daysBetween(monthStart, o.date) >= -DUPLICATE_WINDOW_DAYS &&
        daysBetween(o.date, nextMonthStart) >= -DUPLICATE_WINDOW_DAYS,
    );
    if (candidates.length === 0) continue;
    issues.push({
      month: e.month,
      sourceRow: e.row,
      kind: "possible-duplicate",
      message:
        `${e.vendor || "Row"} ${formatMoney(e.cents)} (date "${e.dateText || "blank"}") may duplicate ` +
        candidates.slice(0, 3).map(label).join(", ") +
        (candidates.length > 3 ? ` and ${candidates.length - 3} more` : ""),
    });
  }
  return issues;
}
