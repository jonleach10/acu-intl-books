// Pure: gives month-tab rows the bank's purchase date and time from the Import ledger's Purchased column.
// A ledger row and a month row meet on tab, booking date, amount (the ledger keeps the sign, the tab
// doesn't) and vendor. A row gets a purchase date only when every ledger row with its key has the same
// Purchased; a clash, a blank Purchased or no ledger row at all gives none. A clash (the ledger rows of the
// key carry different Purchased values, a blank among them) is told apart from an unknown date (every
// Purchased blank, or no ledger row): the rows were bought on different days. The ledger is only read.

import { formatDate } from "../../shared/dates";
import type { PurchasedAt } from "../import-bank-statement/bank-format";
import type { LedgerRow } from "../import-bank-statement/ledger";
import type { InboxSheetRow } from "./rows";

/** A month row's identity: its tab and 0-based row. */
export function rowKey(row: Pick<InboxSheetRow, "tab" | "rowIndex">): string {
  return `${row.tab}\u0000${row.rowIndex}`;
}

/** Each row that gets a purchase date, by rowKey. */
export function purchaseDates(ledger: readonly LedgerRow[], rows: readonly InboxSheetRow[]): Map<string, PurchasedAt> {
  const result = new Map<string, PurchasedAt>();
  for (const [r, found] of ledgerPurchases(ledger, rows)) {
    const first = found[0];
    if (!first || !found.every((p) => p !== null && samePurchase(p, first))) continue;
    result.set(rowKey(r), first);
  }
  return result;
}

/**
 * Each row, by rowKey, whose ledger rows clash on Purchased: two different dates or times, or one filled and
 * one blank. Such a row has no purchase date, and its booking date isn't the day it was bought either.
 */
export function purchaseClashes(ledger: readonly LedgerRow[], rows: readonly InboxSheetRow[]): Set<string> {
  const result = new Set<string>();
  for (const [r, found] of ledgerPurchases(ledger, rows)) {
    const first = found.find((p) => p !== null);
    if (first && !found.every((p) => p !== null && samePurchase(p, first))) result.add(rowKey(r));
  }
  return result;
}

type RowPurchases = [InboxSheetRow, (PurchasedAt | null)[]];

/** Each dated row with the Purchased of every ledger row of its key (none when no ledger row has it). */
function ledgerPurchases(ledger: readonly LedgerRow[], rows: readonly InboxSheetRow[]): RowPurchases[] {
  const byKey = new Map<string, (PurchasedAt | null)[]>();
  for (const l of ledger) {
    if (l.bookingDate === null || l.amountCents === null || l.vendor === "") continue;
    const key = joinKey(l.tab, formatDate(l.bookingDate), Math.abs(l.amountCents), l.vendor);
    byKey.set(key, [...(byKey.get(key) ?? []), l.purchased]);
  }
  return rows.flatMap<RowPurchases>((r) =>
    r.date === null ? [] : [[r, byKey.get(joinKey(r.tab, formatDate(r.date), r.amountCents, r.vendor)) ?? []]],
  );
}

function joinKey(tab: string, date: string, cents: number, vendor: string): string {
  return [tab, date, cents, vendor.trim().toLowerCase()].join("\u0000");
}

function samePurchase(a: PurchasedAt, b: PurchasedAt): boolean {
  return formatDate(a.date) === formatDate(b.date) && a.time === b.time;
}
