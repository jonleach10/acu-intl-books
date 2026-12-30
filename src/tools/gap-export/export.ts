// Builds the data for the page of receipt gaps: one row per missing receipt (gaps) and per-month
// counts (months), from the month tabs, the planner's groups and the plan files. Pure, apart from
// writeGapExport. The JSON shape and key order are what the page reads: keep them as they are.

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { scrubBankIds } from "../../shared/bank-ids";
import { type CalendarDate, fromSheetsSerial, MONTH_NAMES, tryParseDate } from "../../shared/dates";
import { type CellInfo, findHeader } from "../../shared/sheet-cells";
import { tryParseMoney } from "../../shared/money";
import { isMarkOutdated } from "../../shared/no-receipt";
import { moneyInTeller, type TellMoneyIn } from "../../shared/payment-side";
import { parseMonthTab } from "../../shared/tabs";

export interface PlannerGroup {
  id: string;
  kind: string;
  title: string;
  /** [month, sheet row, ...]; only the first two are used. */
  rows: [number, number, ...unknown[]][];
}
export interface PlannerGaps {
  kinds: Record<string, { name: string }>;
  groups: PlannerGroup[];
}
export interface Plan {
  plan?: string;
  status?: string;
  rowNotes?: Record<string, string>;
}
export interface TabCells {
  title: string;
  cells: CellInfo[][];
}
export interface GapRow {
  key: string;
  month: number;
  monthName: string;
  row: number;
  date: string;
  vendor: string;
  amount: number;
  category: string;
  details: string;
  group: string;
  kind: string;
  status: string;
  note: string;
  plan: string;
  // New fields go last: the dashboard reads by key order.
  /** Survives row renumbering: r-<YYYY-MM-DD>-<vendor slug>-<cents>, -2, -3 for identical rows. */
  itemId: string;
  ticked: boolean;
  tickedBy: string;
  tickedAt: string;
  tickNote: string;
  /** Marked on the checklist: no receipt can be found, so this row needs a Missing Receipt Declaration. */
  declaration: boolean;
}
export type MonthState = "done" | "waiting" | "needs you";
export interface MonthTally {
  month: number;
  monthName: string;
  rows: number;
  withReceipt: number;
  noReceiptNeeded: number;
  missing: number;
  missingAmount: number;
  /** Missing rows that are ticked. */
  ticked: number;
  state: MonthState;
}
/** One tick document from the checklist page's database. */
export interface Tick {
  done: boolean;
  by: string;
  at: string;
  note?: string;
  /** The row's Missing Receipt Declaration mark; independent of `done`. */
  declaration?: boolean;
}
export interface GapExport {
  gaps: GapRow[];
  months: MonthTally[];
  /** Ids of ticks that match no gap row: the receipt has arrived since. Not written to the JSON files. */
  closedTicks: string[];
}
export interface ChecklistItem {
  id: string;
  kind: "receipt";
  month: number;
  monthName: string;
  row: number;
  date: string;
  vendor: string;
  amount: number;
  category: string;
  status: string;
  note: string;
}
export interface Checklist {
  generatedAt: string;
  items: ChecklistItem[];
}

const NOT_GROUPED = "Not grouped yet";
const REQUIRED = ["Date", "Vendor", "Amount", "Receipt"] as const;

/** An Amount in cents. A credit written "plus €5.00" is negative; "-€5.00" stays negative. */
function signedCents(text: string): number | null {
  const credit = /^\s*plus\b/i.test(text);
  const cents = tryParseMoney(text.replace(/^\s*plus\b\s*/i, "").replace(/^\+\s*/, ""));
  return cents !== null && credit ? -cents : cents;
}

/** The same in euros (a number). Text that is not an amount counts as 0. */
export function euros(text: string): number {
  return (signedCents(text) ?? 0) / 100;
}

/** Lowercase letters and digits, hyphens between words, at most 30 characters. */
export function itemSlug(vendor: string): string {
  const slug = vendor
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+/, "")
    .slice(0, 30)
    .replace(/-+$/, "");
  return slug || "unknown";
}

/** The id without the -2, -3 counter. A credit has "cr" before the cents so it never clashes with a charge. */
function baseItemId(month: number, date: string, vendor: string, amount: number): string {
  const when = tryParseDate(date);
  const day = when
    ? `${when.year}-${String(when.month).padStart(2, "0")}-${String(when.day).padStart(2, "0")}`
    : `m${month}`;
  const cents = Math.round(Math.abs(amount) * 100);
  return `r-${day}-${itemSlug(vendor)}-${amount < 0 ? "cr" : ""}${cents}`;
}

const WAITING_STATUSES = new Set(["Pending", "On hold"]);

function statusOf(note: string, plan: Plan | undefined, group: PlannerGroup | undefined): string {
  if (/^On hold/i.test(note)) return "On hold";
  if (/^Pending/i.test(note)) return "Pending";
  // The dashboard counts and orders rows by this exact text, so initials typed in small letters get their capitals, and any
  // other name stays as the note has it.
  const reviewer = /^Review with ((?:the )?[\p{L}\d]+)/iu.exec(note)?.[1];
  if (reviewer !== undefined)
    return `Review with ${/^\p{Ll}{2,3}$/u.test(reviewer) ? reviewer.toUpperCase() : reviewer}`;
  if (/^Decided/i.test(note)) return "Decided";
  if (!group) return "Not grouped";
  if (plan?.status === "none") return "No receipt needed?";
  return plan?.plan?.trim() ? "Planned" : "To plan";
}

/**
 * `ticks` (optional) are the checklist page's tick documents by item id. `tellMoneyIn` tells the payments in, which the
 * missing amount leaves out, by the import record when it was given one. A line nobody can tell counts: it may be a
 * payment out.
 */
export function buildGapExport(
  tabs: readonly TabCells[],
  planner: PlannerGaps,
  plans: ReadonlyMap<string, Plan>,
  ticks: ReadonlyMap<string, Tick> = new Map(),
  tellMoneyIn: TellMoneyIn = moneyInTeller([]),
): GapExport {
  const groupOf = new Map<string, PlannerGroup>();
  for (const g of planner.groups) for (const r of g.rows) groupOf.set(`${r[0]}-${r[1]}`, g);

  // Identical rows are counted over every data row, so a receipt arriving for the first twin keeps the second's id.
  const seen = new Map<string, number>();
  const gaps: GapRow[] = [];
  const months: MonthTally[] = [];
  for (const tab of tabs) {
    const parsed = parseMonthTab(tab.title);
    if (!parsed) continue;
    const { month } = parsed;
    const monthName = MONTH_NAMES[month - 1]!;

    let header;
    try {
      header = findHeader(
        tab.cells.map((r) => r.map((c) => c.text)),
        REQUIRED,
      );
    } catch (err) {
      throw new Error(`${tab.title}: ${(err as Error).message}`, { cause: err });
    }
    const headerTexts = tab.cells[header.rowIndex]!.map((c) => c.text.trim().replace(/\s+/g, " ").toLowerCase());
    const optional = (name: string): number => headerTexts.indexOf(name.toLowerCase());
    const col = header.columns;
    const cCategory = optional("Category");
    const cDetails = optional("Details");

    const firstOfTab = gaps.length;
    let missingCents = 0;
    const tally = { rows: 0, withReceipt: 0, noReceiptNeeded: 0, missing: 0 };
    tab.cells.forEach((row, i) => {
      if (i <= header.rowIndex) return;
      const text = (c: number): string => (c >= 0 ? (row[c]?.text ?? "").trim() : "");
      if (!text(col.Date!) && !text(col.Vendor!)) return;
      tally.rows++;
      const amount = euros(text(col.Amount!));
      const base = baseItemId(month, text(col.Date!), text(col.Vendor!), amount);
      const nth = (seen.get(base) ?? 0) + 1;
      seen.set(base, nth);
      const itemId = nth === 1 ? base : `${base}-${nth}`;
      const receipt = row[col.Receipt!];
      const receiptText = text(col.Receipt!);
      if (receipt?.chipUris.length || (receiptText && receiptText !== "N/A")) return void tally.withReceipt++;
      // A run's N/A goes by the Category it saw, so with another Category the receipt is missing all the same.
      if (receiptText === "N/A" && !isMarkOutdated(text(cCategory), text(cDetails)))
        return void tally.noReceiptNeeded++;
      tally.missing++;
      const cents = signedCents(text(col.Amount!));
      const moneyIn = tellMoneyIn({
        tab: tab.title,
        date: dateOf(row[col.Date!]),
        vendor: text(col.Vendor!),
        amountCents: cents === null ? null : Math.abs(cents),
        category: text(cCategory),
        showsIn: /^(\+|plus\b)/i.test(text(col.Amount!)),
      });
      if (moneyIn !== true) missingCents += Math.max(cents ?? 0, 0);
      const key = `${month}-${i + 1}`;
      const group = groupOf.get(key);
      const plan = group ? plans.get(group.id) : undefined;
      const note = plan?.rowNotes?.[key] ?? "";
      const kind = group ? planner.kinds[group.kind] : undefined;
      if (group && !kind)
        throw new Error(`Group ${group.id} has a kind "${group.kind}" that the planner does not list`);
      gaps.push({
        key,
        month,
        monthName,
        row: i + 1,
        date: text(col.Date!),
        vendor: text(col.Vendor!),
        amount,
        category: text(cCategory),
        details: scrubBankIds(text(cDetails)),
        group: group?.title ?? NOT_GROUPED,
        kind: kind?.name ?? NOT_GROUPED,
        status: statusOf(note, plan, group),
        note,
        plan: plan?.plan?.trim() ?? "",
        itemId,
        ...tickFields(ticks.get(itemId)),
        declaration: ticks.get(itemId)?.declaration === true,
      });
    });
    // This tab's own gaps: another year's tab has the same month number.
    const mine = gaps.slice(firstOfTab);
    const tickedCount = mine.filter((g) => g.ticked).length;
    const waiting = mine.every((g) => g.ticked || WAITING_STATUSES.has(g.status));
    const state: MonthState = tally.missing === 0 ? "done" : waiting ? "waiting" : "needs you";
    months.push({ month, monthName, ...tally, missingAmount: missingCents / 100, ticked: tickedCount, state });
  }
  const ids = new Set(gaps.map((g) => g.itemId));
  // Ticks on items added on the checklist page (x-<doc id>) are not sheet rows, so they never count as closed.
  return { gaps, months, closedTicks: [...ticks.keys()].filter((id) => !id.startsWith("x-") && !ids.has(id)) };
}

/** A Date cell as `DD.MM.YYYY` text, else as the Sheets serial it holds; null when neither is a date. */
function dateOf(cell: CellInfo | undefined): CalendarDate | null {
  if (!cell) return null;
  return tryParseDate(cell.text.trim()) ?? (cell.numberValue !== null ? fromSheetsSerial(cell.numberValue) : null);
}

function tickFields(tick: Tick | undefined): Pick<GapRow, "ticked" | "tickedBy" | "tickedAt" | "tickNote"> {
  if (!tick?.done) return { ticked: false, tickedBy: "", tickedAt: "", tickNote: "" };
  return { ticked: true, tickedBy: tick.by, tickedAt: tick.at, tickNote: tick.note ?? "" };
}

/** The checklist page's items, one per gap row. Ticks live in the page's own database, not here. */
export function buildChecklist(gaps: readonly GapRow[], generatedAt: string): Checklist {
  return {
    generatedAt,
    items: gaps.map((g) => ({
      id: g.itemId,
      kind: "receipt",
      month: g.month,
      monthName: g.monthName,
      row: g.row,
      date: g.date,
      vendor: g.vendor,
      amount: g.amount,
      category: g.category,
      status: g.status,
      note: g.note,
    })),
  };
}

/** Throws when the out dir is the folder holding the planner's gaps.json. */
export function checkOutDir(outDir: string, plannerGapsPath: string): void {
  if (resolve(outDir) === dirname(resolve(plannerGapsPath))) {
    throw new Error(
      `The out dir ${outDir} holds the planner's gaps.json; pick another folder so the planner copy is not overwritten`,
    );
  }
}

/**
 * Writes gaps.json and months.json (and checklist.json when given), creating the out dir if needed.
 * Refuses the folder that holds the planner's gaps.json, so the export never overwrites the planner's copy.
 */
export function writeGapExport(outDir: string, plannerGapsPath: string, data: GapExport, checklist?: Checklist): void {
  checkOutDir(outDir, plannerGapsPath);
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, "gaps.json"), JSON.stringify(data.gaps, null, 1));
  writeFileSync(join(outDir, "months.json"), JSON.stringify(data.months, null, 1));
  if (checklist) writeFileSync(join(outDir, "checklist.json"), JSON.stringify(checklist, null, 1));
}
