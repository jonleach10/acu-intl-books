// The cash balance, pure: the cash withdrawn (month tabs) against the cash paid out (Cash tab) and the
// cash receipts still waiting in the receipts-inbox manifest. No Google calls; the caller reads the cells.
//
// Cash tab (no header row): A Date, B Vendor, C Amount, D Category, E Details, F running balance, G receipt.
// A row's kind is the app's (cash-book/layout.ts): a withdrawal, a payment, the card fee inside a withdrawal's bank amount, or
// a new year's opening row with the cash carried over. The fee is cash the bank kept, so it accounts for cash as a payment does.

import { scrubBankIds } from "../../shared/bank-ids";
import { type CalendarDate, formatDate, fromSheetsSerial, tryParseDate } from "../../shared/dates";
import { type CellInfo, findHeader, isCellEmpty } from "../../shared/sheet-cells";
import { bankWithdrawals as withdrawalsIn, unreadWithdrawals } from "../../shared/cash-book/allocate";
import { feesOnCashTab } from "../../shared/cash-book/fees";
import { type CashLineKind, cashLineKind } from "../../shared/cash-book/layout";
import { readCashAmount, readCashBook, unreadCashLines, unreadOpeningLines } from "../../shared/cash-book/read";
import { parseMonthTab } from "../../shared/tabs";
import { type ManifestEntry, readingOf } from "../receipts-inbox/manifest";

const WITHDRAW = "cash withdraw";
const PROGRAM = { cashWithdrawalCategory: WITHDRAW };
const MONTH_COLUMNS = ["Date", "Vendor", "Amount", "Category"] as const;

export interface CashBalanceInput {
  /** The whole Cash tab. */
  cashCells: readonly (readonly CellInfo[])[];
  /** The month tabs, each with its title and cells. */
  monthTabs: readonly { title: string; cells: readonly (readonly CellInfo[])[] }[];
  manifest: readonly ManifestEntry[];
}

export interface MonthLine {
  year: number;
  month: number;
  /** Month-tab CASH WITHDRAW rows, absolute amounts. */
  withdrawnCents: number;
  /** Cash tab payments dated in the month. */
  paymentsCents: number;
  /** Unfiled cash receipts in the manifest dated in the month. */
  waitingCents: number;
  /** What the Cash tab's rows up to the end of the month add up to, as its balance column does. */
  balanceCents: number;
}

export interface CashBalance {
  months: MonthLine[];
  /** Month-tab withdrawals with no Cash tab withdrawal of the same date and amount. `row` is as the sheet shows it. */
  missingOnCashTab: { tab: string; row: number; date: string; amountCents: number }[];
  /** Cash tab withdrawals with no month-tab withdrawal of the same date and amount. */
  missingOnMonthTabs: { row: number; date: string; amountCents: number }[];
  paymentsWithoutReceipt: { row: number; date: string; vendor: string; amountCents: number }[];
  /** Card fee rows of the Cash tab that fit no withdrawal: the balances count them, and the totals don't. */
  feesLeftOver: { row: number; date: string; vendor: string; amountCents: number }[];
  totals: {
    /** The opening row's: cash the year before still had. */
    carriedOverCents: number;
    withdrawnCents: number;
    accountedCents: number;
    /** The card fees with a row on the Cash tab that fits a withdrawal, as the app counts them (`feesOnCashTab`). */
    feesCents: number;
    waitingCents: number;
    unaccountedCents: number;
  };
  balanceMismatches: { row: number; shownCents: number | null; expectedCents: number }[];
  /** Withdrawals, payments, card fees and opening rows whose amount is there and can't be read: no figure has them. */
  unreadAmounts: { tab: string; row: number; date: string; vendor: string; shows: string }[];
  skippedTabs: string[];
}

interface CashRow {
  row: number; // 1-based
  date: CalendarDate | null;
  vendor: string;
  amountCents: number;
  kind: CashLineKind;
  shownBalance: number | null;
  hasReceipt: boolean;
}

interface Withdrawal {
  tab: string;
  row: number;
  date: CalendarDate | null;
  amountCents: number;
}

export function planCashBalance(input: CashBalanceInput): CashBalance {
  const cashRows = parseCashTab(input.cashCells);
  const skippedTabs: string[] = [];
  const bankWithdrawals = input.monthTabs.flatMap((tab) => {
    try {
      return monthWithdrawals(tab);
    } catch (err) {
      skippedTabs.push(`${tab.title}: ${(err as Error).message}`);
      return [];
    }
  });
  const cashWithdrawals = cashRows.filter((r) => r.kind === "withdrawal");
  const payments = cashRows.filter((r) => r.kind === "payment");
  const waiting = waitingReceipts(input.manifest);

  // Pair withdrawals one to one by date and amount.
  const keyOf = (date: CalendarDate | null, cents: number) => `${date ? formatDate(date) : "?"}|${cents}`;
  const open = new Map<string, CashRow[]>();
  for (const r of cashWithdrawals) open.set(keyOf(r.date, r.amountCents), [...(open.get(keyOf(r.date, r.amountCents)) ?? []), r]);
  const missingOnCashTab: CashBalance["missingOnCashTab"] = [];
  for (const w of bankWithdrawals) {
    const partners = open.get(keyOf(w.date, w.amountCents));
    if (partners && partners.length > 0) partners.shift();
    else missingOnCashTab.push({ tab: w.tab, row: w.row, date: w.date ? formatDate(w.date) : "", amountCents: w.amountCents });
  }
  const missingOnMonthTabs = [...open.values()].flat().sort((a, b) => a.row - b.row).map((r) => ({ row: r.row, date: r.date ? formatDate(r.date) : "", amountCents: r.amountCents }));

  // Months: every month with a withdrawal, a payment or a waiting receipt.
  const byMonth = new Map<number, MonthLine>();
  const line = (year: number, month: number): MonthLine => {
    const key = year * 12 + month - 1;
    let l = byMonth.get(key);
    if (!l) byMonth.set(key, (l = { year, month, withdrawnCents: 0, paymentsCents: 0, waitingCents: 0, balanceCents: 0 }));
    return l;
  };
  for (const tab of input.monthTabs) {
    const parsed = parseMonthTab(tab.title);
    if (parsed && !skippedTabs.some((s) => s.startsWith(`${tab.title}:`))) line(parsed.year, parsed.month);
  }
  for (const w of bankWithdrawals) {
    const parsed = parseMonthTab(w.tab);
    if (parsed) line(parsed.year, parsed.month).withdrawnCents += w.amountCents;
  }
  for (const p of payments) if (p.date) line(p.date.year, p.date.month).paymentsCents += p.amountCents;
  for (const r of waiting) line(r.date.year, r.date.month).waitingCents += r.amountCents;
  for (const r of cashRows) if (r.date && r.kind !== "other") line(r.date.year, r.date.month);

  const months = [...byMonth.entries()].sort((a, b) => a[0] - b[0]).map(([, l]) => l);
  for (const l of months) {
    const through = l.year * 12 + l.month - 1;
    const upTo = (r: CashRow) => r.date !== null && r.date.year * 12 + r.date.month - 1 <= through;
    l.balanceCents = cashRows.filter(upTo).reduce((s, r) => s + SIGN[r.kind] * r.amountCents, 0);
  }

  const carriedOverCents = sum(cashRows.filter((r) => r.kind === "opening"));
  const withdrawnCents = bankWithdrawals.reduce((s, w) => s + w.amountCents, 0);
  const accountedCents = sum(payments);
  const waitingCents = waiting.reduce((s, r) => s + r.amountCents, 0);
  const onBank = withdrawalsIn({ monthTabs: input.monthTabs, program: PROGRAM });
  const { feeOf, leftOver } = feesOnCashTab(readCashBook(input.cashCells, PROGRAM), onBank);
  const feesCents = onBank.reduce((s, w) => s + feeOf(w), 0);
  const unaccountedCents = carriedOverCents + withdrawnCents - accountedCents - feesCents - waitingCents;

  return {
    months,
    missingOnCashTab,
    missingOnMonthTabs,
    paymentsWithoutReceipt: payments.filter((p) => !p.hasReceipt).map((p) => ({ row: p.row, date: p.date ? formatDate(p.date) : "", vendor: p.vendor, amountCents: p.amountCents })),
    feesLeftOver: leftOver.map((l) => ({ ...l, date: l.date ? formatDate(l.date) : "" })),
    totals: { carriedOverCents, withdrawnCents, accountedCents, feesCents, waitingCents, unaccountedCents },
    balanceMismatches: balanceMismatches(cashRows),
    unreadAmounts: [
      ...unreadWithdrawals({ monthTabs: input.monthTabs, program: PROGRAM }),
      ...[...unreadOpeningLines(input.cashCells, PROGRAM), ...unreadCashLines(input.cashCells, PROGRAM)].map((l) => ({ ...l, tab: "Cash" })),
    ].map(({ tab, row, date, vendor, shows }) => ({
      tab,
      row,
      date: date ? formatDate(date) : "",
      vendor: scrubBankIds(vendor),
      shows: scrubBankIds(shows),
    })),
    skippedTabs,
  };
}

/**
 * What the unaccounted figure is made of: "withdrawn and carried over less the Cash tab payments, the card fees and the cash
 * receipts waiting in the manifest". It names cash carried over and card fees only where there are some.
 */
export function unaccountedFrom({ carriedOverCents, withdrawnCents, feesCents }: CashBalance["totals"]): string {
  const carried = carriedOverCents > 0 ? ["carried over"] : [];
  const cash = [...(withdrawnCents > 0 || carried.length === 0 ? ["withdrawn"] : []), ...carried].join(" and ");
  const less = `the Cash tab payments${feesCents > 0 ? ", the card fees" : ""} and the cash receipts waiting in the manifest`;
  return `${cash} less ${less}`;
}

function sum(rows: readonly CashRow[]): number {
  return rows.reduce((s, r) => s + r.amountCents, 0);
}

function parseCashTab(cells: readonly (readonly CellInfo[])[]): CashRow[] {
  const rows: CashRow[] = [];
  cells.forEach((r, i) => {
    const cents = readCashAmount(r[2]);
    if (cents === null || cents === "unreadable") return;
    const kind = cashLineKind(r[3]?.text ?? "", r[4]?.text ?? "", WITHDRAW);
    const dateCell = r[0];
    const shown = readCashAmount(r[5]);
    rows.push({
      row: i + 1,
      date: dateCell ? (tryParseDate(dateCell.text) ?? (dateCell.numberValue !== null ? fromSheetsSerial(dateCell.numberValue) : null)) : null,
      vendor: (r[1]?.text ?? "").trim(),
      amountCents: Math.abs(cents),
      kind,
      shownBalance: shown === "unreadable" ? null : shown,
      hasReceipt: !isCellEmpty(r[6]),
    });
  });
  return rows;
}

function monthWithdrawals(tab: { title: string; cells: readonly (readonly CellInfo[])[] }): Withdrawal[] {
  const header = findHeader(tab.cells.map((r) => r.map((c) => c.text)), MONTH_COLUMNS);
  const col = header.columns;
  const found: Withdrawal[] = [];
  for (let i = header.rowIndex + 1; i < tab.cells.length; i++) {
    const r = tab.cells[i]!;
    if ((r[col.Category!]?.text ?? "").trim().toLowerCase() !== WITHDRAW) continue;
    const cents = readCashAmount(r[col.Amount!]);
    if (cents === null || cents === "unreadable") continue;
    const dateCell = r[col.Date!];
    found.push({
      tab: tab.title,
      row: i + 1,
      date: dateCell ? (tryParseDate(dateCell.text) ?? (dateCell.numberValue !== null ? fromSheetsSerial(dateCell.numberValue) : null)) : null,
      amountCents: Math.abs(cents),
    });
  }
  return found;
}

/** Cash receipts not yet filed: read as paid in cash, status new, not a duplicate and not a part of another scan. */
function waitingReceipts(manifest: readonly ManifestEntry[]): { amountCents: number; date: CalendarDate }[] {
  const parts = new Set(manifest.flatMap((e) => e.parts ?? []));
  return manifest.flatMap((e) => {
    if (e.status !== "new" || e.duplicateOf !== undefined || parts.has(e.driveName)) return [];
    const reading = readingOf(e);
    return reading && reading.paidBy === "cash" ? [{ amountCents: reading.amountCents, date: reading.date }] : [];
  });
}

/** What each kind of row does to the running balance. */
const SIGN: Record<CashLineKind, 1 | -1 | 0> = { withdrawal: 1, opening: 1, payment: -1, fee: -1, other: 0 };

/** Recomputes the running balance from the Amounts (`SIGN`) and lists rows whose F differs. */
function balanceMismatches(rows: readonly CashRow[]): CashBalance["balanceMismatches"] {
  const out: CashBalance["balanceMismatches"] = [];
  let expected = 0;
  for (const r of rows) {
    expected += SIGN[r.kind] * r.amountCents;
    if (r.shownBalance !== expected) out.push({ row: r.row, shownCents: r.shownBalance, expectedCents: expected });
  }
  return out;
}
