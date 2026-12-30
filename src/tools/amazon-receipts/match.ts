// The matching engine: pure functions that pair sheet rows with Amazon transactions and pick the
// document to attach. No file, network, browser or Google access.
//
// Identical transactions are real (see amazon/transactions.ts), so a transaction is identified by its
// index in the input array, never by its content, and nothing is ever deduplicated.

import { type CalendarDate, compareDates, daysBetween } from "../../shared/dates";
import type { AmazonTransaction } from "./amazon/transactions";

export interface SheetRow {
  tab: string; // "(2) February 2026"
  rowIndex: number; // 0-based row in the tab, for the report
  tabYear: number; // from the tab title
  tabMonth: number; // 1-12
  date: CalendarDate | null;
  amountCents: number; // positive
  category: string; // raw cell text
  hasReceipt: boolean; // Receipt cell already filled
  orderId: string | null; // Reference column (Phase 9); null on older rows
}

export type RowDecision =
  | { status: "skip"; reason: "bad-date"; row: SheetRow }
  | { status: "matched"; row: SheetRow; transaction: AmazonTransaction; how: "unique" | "identical-group" }
  | { status: "unmatched"; row: SheetRow }
  | { status: "ambiguous"; row: SheetRow; candidates: AmazonTransaction[] };

/** One decision per row, in input order. Rows that already have a receipt get decisions too. */
export function matchRows(rows: readonly SheetRow[], transactions: readonly AmazonTransaction[], windowDays: number): RowDecision[] {
  const decisions: Array<RowDecision | undefined> = rows.map((row) =>
    hasBadDate(row) ? { status: "skip", reason: "bad-date", row } : undefined,
  );

  // Candidate transaction indexes per row that still needs a decision. Sets keep removal cheap.
  const candidates = new Map<number, Set<number>>();
  rows.forEach((row, r) => {
    if (decisions[r]) return;
    const found = new Set<number>();
    transactions.forEach((tx, t) => {
      if (isCandidate(row, tx, windowDays)) found.add(t);
    });
    candidates.set(r, found);
  });

  const assign = (r: number, t: number, how: "unique" | "identical-group"): void => {
    decisions[r] = { status: "matched", row: rows[r]!, transaction: transactions[t]!, how };
    candidates.delete(r);
    for (const others of candidates.values()) others.delete(t);
  };

  for (;;) {
    while (uniquePass(candidates, assign)) {
      // Keep going until nothing changes.
    }
    if (!groupPass(rows, transactions, candidates, assign)) break;
  }

  rows.forEach((row, r) => {
    if (decisions[r]) return;
    const left = [...candidates.get(r)!].sort((a, b) => a - b);
    decisions[r] =
      left.length === 0
        ? { status: "unmatched", row }
        : { status: "ambiguous", row, candidates: left.map((t) => transactions[t]!) };
  });

  return decisions as RowDecision[];
}

export function hasBadDate(row: SheetRow): boolean {
  return row.date === null || row.date.year !== row.tabYear || row.date.month !== row.tabMonth;
}

function isRefundRow(row: SheetRow): boolean {
  return row.category.trim().toLowerCase() === "refund";
}

function isCandidate(row: SheetRow, tx: AmazonTransaction, windowDays: number): boolean {
  if (tx.kind !== (isRefundRow(row) ? "refund" : "charge")) return false;
  if (Math.abs(tx.amountCents) !== row.amountCents) return false;
  // The order ID from the bank import identifies the charge on its own; the bank books it days later.
  if (row.orderId !== null) return tx.orderIds.includes(row.orderId);
  const daysBefore = daysBetween(tx.date, row.date!);
  return daysBefore >= 0 && daysBefore <= windowDays;
}

type Assign = (row: number, transaction: number, how: "unique" | "identical-group") => void;

/** Assigns at most one row: one with a single candidate that no other row has as its only candidate. */
function uniquePass(candidates: Map<number, Set<number>>, assign: Assign): boolean {
  const soleCount = new Map<number, number>();
  for (const set of candidates.values()) {
    if (set.size === 1) {
      const t = [...set][0]!;
      soleCount.set(t, (soleCount.get(t) ?? 0) + 1);
    }
  }
  for (const [r, set] of candidates) {
    if (set.size !== 1) continue;
    const t = [...set][0]!;
    if (soleCount.get(t) === 1) {
      assign(r, t, "unique");
      return true;
    }
  }
  return false;
}

/** Assigns the first connected group that is square and fully connected. Returns whether it assigned one. */
function groupPass(
  rows: readonly SheetRow[],
  transactions: readonly AmazonTransaction[],
  candidates: Map<number, Set<number>>,
  assign: Assign,
): boolean {
  const seenRows = new Set<number>();
  for (const start of candidates.keys()) {
    if (seenRows.has(start)) continue;

    // Flood fill the component that holds this row.
    const groupRows: number[] = [];
    const groupTxs = new Set<number>();
    const queue = [start];
    seenRows.add(start);
    while (queue.length > 0) {
      const r = queue.pop()!;
      groupRows.push(r);
      for (const t of candidates.get(r)!) {
        if (groupTxs.has(t)) continue;
        groupTxs.add(t);
        for (const [other, set] of candidates) {
          if (!seenRows.has(other) && set.has(t)) {
            seenRows.add(other);
            queue.push(other);
          }
        }
      }
    }

    if (groupRows.length !== groupTxs.size) continue;
    if (!groupRows.every((r) => [...groupTxs].every((t) => candidates.get(r)!.has(t)))) continue;

    const sortedRows = [...groupRows].sort((a, b) => compareRows(rows[a]!, rows[b]!) || a - b);
    const sortedTxs = [...groupTxs].sort((a, b) => compareDates(transactions[a]!.date, transactions[b]!.date) || a - b);
    sortedRows.forEach((r, i) => assign(r, sortedTxs[i]!, "identical-group"));
    return true;
  }
  return false;
}

function compareRows(a: SheetRow, b: SheetRow): number {
  return compareDates(a.date!, b.date!) || (a.tab < b.tab ? -1 : a.tab > b.tab ? 1 : 0) || a.rowIndex - b.rowIndex;
}

export interface OrderDocument {
  id: string; // stable across runs: orders.ts documentId (a hash of the PDF), not the download URL's uuid
  orderId: string;
  kind: "invoice" | "credit-note" | "order-summary";
  totalCents: number | null; // gross total parsed from the PDF; null if unreadable
}

export type DocumentChoice =
  | { kind: "document"; document: OrderDocument; flag: null | "no-seller-invoice" | "refund-fallback" }
  /** Two or more invoices whose readable totals sum exactly to the charge: one merged PDF, parts in id order. */
  | { kind: "combined"; documents: OrderDocument[] }
  | { kind: "prime" } // memberships.ts supplies the invoice later
  | { kind: "ambiguous-invoice"; candidates: OrderDocument[] }
  | { kind: "no-document" };

const PRIME_DESCRIPTOR = "AMZNPrime DE";
const PRIME_ORDER_PREFIX = "D01-";

/** `documents` holds every document of every order in `transaction.orderIds`. */
export function chooseDocument(transaction: AmazonTransaction, documents: readonly OrderDocument[]): DocumentChoice {
  const isPrime =
    transaction.descriptor === PRIME_DESCRIPTOR ||
    (transaction.orderIds.length > 0 && transaction.orderIds.every((id) => id.startsWith(PRIME_ORDER_PREFIX)));
  if (isPrime) return { kind: "prime" };

  if (transaction.kind === "refund") {
    const amount = Math.abs(transaction.amountCents);
    const creditNotes = documents.filter((d) => d.kind === "credit-note");
    const fitting = creditNotes.filter((d) => d.totalCents === amount);
    if (fitting.length === 1) return { kind: "document", document: fitting[0]!, flag: null };
    if (creditNotes.length === 1 && creditNotes[0]!.totalCents === null) {
      return { kind: "document", document: creditNotes[0]!, flag: null };
    }
    const fallback = chooseForCharge(transaction, documents, false);
    return fallback.kind === "document" ? { ...fallback, flag: "refund-fallback" } : fallback;
  }

  return chooseForCharge(transaction, documents, true);
}

function chooseForCharge(transaction: AmazonTransaction, documents: readonly OrderDocument[], mayCombine: boolean): DocumentChoice {
  const invoices = documents.filter((d) => d.kind === "invoice");
  if (invoices.length === 1) return { kind: "document", document: invoices[0]!, flag: null };
  if (invoices.length > 1) {
    const amount = Math.abs(transaction.amountCents);
    const fitting = invoices.filter((d) => d.totalCents === amount);
    if (fitting.length === 1) return { kind: "document", document: fitting[0]!, flag: null };
    // One payment for several invoices (a split shipment): all of them, when every total is known and they add up.
    if (mayCombine && fitting.length === 0 && invoices.every((d) => d.totalCents !== null) && invoices.reduce((sum, d) => sum + d.totalCents!, 0) === amount) {
      return { kind: "combined", documents: [...invoices].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)) };
    }
    return { kind: "ambiguous-invoice", candidates: invoices };
  }

  // Several orders can each have a summary; picking one of them would be a guess.
  const summaries = documents.filter((d) => d.kind === "order-summary");
  if (summaries.length === 1) return { kind: "document", document: summaries[0]!, flag: "no-seller-invoice" };
  if (summaries.length > 1) return { kind: "ambiguous-invoice", candidates: summaries };
  return { kind: "no-document" };
}

/**
 * Refunds of one order with the same amount, all facing the same several same-total credit notes, get
 * one credit note each: rows in compareRows order, credit notes by id. Charges likewise share an order's
 * same-total invoices (equal charges and equal invoices of one order are interchangeable).
 * Only when the counts are equal; otherwise the group keeps its per-row choice. Returns one choice per
 * entry, in input order. `documents` is what was passed to chooseDocument for that transaction.
 */
export function shareEqualDocuments(
  entries: readonly {
    row: SheetRow;
    transaction: AmazonTransaction;
    documents: readonly OrderDocument[];
    choice: DocumentChoice;
  }[],
): DocumentChoice[] {
  const result = entries.map((e) => e.choice);

  const groups = new Map<string, { entry: number; notes: OrderDocument[] }[]>();
  entries.forEach(({ transaction, documents, choice }, i) => {
    if (choice.kind === "prime" || transaction.orderIds.length === 0) return;
    const kind = transaction.kind === "refund" ? "credit-note" : "invoice";
    const amount = Math.abs(transaction.amountCents);
    const notes = documents.filter((d) => d.kind === kind && d.totalCents === amount).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    if (notes.length < 2) return;
    const key = JSON.stringify([transaction.kind, [...transaction.orderIds].sort(), amount, notes.map((n) => n.id)]);
    const group = groups.get(key) ?? [];
    group.push({ entry: i, notes });
    groups.set(key, group);
  });

  for (const group of groups.values()) {
    const notes = group[0]!.notes;
    if (group.length !== notes.length) continue;
    const sorted = [...group].sort((a, b) => compareRows(entries[a.entry]!.row, entries[b.entry]!.row) || a.entry - b.entry);
    sorted.forEach(({ entry }, n) => {
      result[entry] = { kind: "document", document: notes[n]!, flag: null };
    });
  }
  return result;
}

/**
 * A charge whose order has invoices but none that fits takes the order summary, flagged no-seller-invoice,
 * when every other bank charge of that order has its own invoice (one, or a combined set): the leftover
 * charge is what a seller never invoiced. Only a charge of a single order, only when the
 * order lists a summary, and only when every other charge of the order in `transactions` has a row here.
 * Two or more leftover charges in one order all stay with a person. Returns one choice per entry, in input
 * order; `choices` are the choices after shareEqualDocuments, `transactions` everything collected.
 */
export function summaryForLeftoverCharge(
  entries: readonly { transaction: AmazonTransaction; documents: readonly OrderDocument[]; choice: DocumentChoice }[],
  transactions: readonly AmazonTransaction[],
): DocumentChoice[] {
  const hasInvoice = (c: DocumentChoice): boolean => c.kind === "combined" || (c.kind === "document" && c.document.kind === "invoice");
  return entries.map(({ transaction, documents, choice }) => {
    if (choice.kind !== "ambiguous-invoice" || transaction.kind !== "charge" || transaction.orderIds.length !== 1) return choice;
    const orderId = transaction.orderIds[0]!;
    const summary = documents.find((d) => d.kind === "order-summary" && d.orderId === orderId);
    if (!summary) return choice;
    const others = transactions.filter((t) => t !== transaction && t.kind === "charge" && t.orderIds.includes(orderId));
    const covered = others.every((t) => entries.some((e) => e.transaction === t && hasInvoice(e.choice)));
    return covered ? { kind: "document", document: summary, flag: "no-seller-invoice" } : choice;
  });
}

export interface SharedInvoice {
  document: OrderDocument;
  rows: SheetRow[];
  chargedCents: number;
  gapCents: number | null;
}

/** Invoices chosen for two or more rows, with how far their charges fall short of the invoice total. */
export function sharedInvoiceGaps(
  choices: readonly { row: SheetRow; transaction: AmazonTransaction; choice: DocumentChoice }[],
): SharedInvoice[] {
  const groups = new Map<string, { document: OrderDocument; rows: SheetRow[]; chargedCents: number }>();
  for (const { row, transaction, choice } of choices) {
    if (choice.kind !== "document") continue;
    // Every order summary has the id "order-summary", so those are told apart by their order.
    const key = choice.document.kind === "order-summary" ? `${choice.document.orderId}/order-summary` : choice.document.id;
    const group = groups.get(key) ?? { document: choice.document, rows: [], chargedCents: 0 };
    group.rows.push(row);
    group.chargedCents += Math.abs(transaction.amountCents);
    groups.set(key, group);
  }

  return [...groups.values()]
    .filter((g) => g.rows.length >= 2)
    .map((g) => ({
      ...g,
      gapCents: g.document.totalCents === null ? null : g.document.totalCents - g.chargedCents,
    }))
    .sort((a, b) => earliest(a.rows) - earliest(b.rows));
}

/** Day number of the earliest dated row; rows without a date sort last. */
function earliest(rows: readonly SheetRow[]): number {
  let best = Infinity;
  for (const row of rows) {
    if (row.date) best = Math.min(best, compareDates(row.date, { year: 1970, month: 1, day: 1 }));
  }
  return best;
}
