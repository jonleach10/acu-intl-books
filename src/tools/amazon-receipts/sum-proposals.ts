// The proposal rule for Amazon charges the run can't settle on its own: which invoices add up to
// a charge, to the cent. Pure: no file, network, browser or Google access. It only proposes; nothing
// here is attached or written, and a person confirms every proposal.

import { compareDates, formatDate } from "../../shared/dates";
import type { AmazonTransaction } from "./amazon/transactions";
import type { DocumentChoice, OrderDocument, SheetRow } from "./match";

/** At most this many invoices in a group; a bigger group stays with a person. */
export const MAX_INVOICES = 10;
/** At most this many options; more stays with a person. */
export const MAX_OPTIONS = 5;

// `D` is the documents' own type: a group holds the documents it was given, so a run's keep their file and items.

/** A charge with its row, every document of its orders, and the run's choice for it. */
export interface ChargeEntry<R extends SheetRow = SheetRow, D extends OrderDocument = OrderDocument> {
  row: R;
  transaction: AmazonTransaction;
  documents: readonly D[];
  choice: DocumentChoice;
  /** The row still needs a receipt. A filled row's charge still takes its share of the invoices. */
  open: boolean;
}

export interface ChargeSet<R extends SheetRow = SheetRow, D extends OrderDocument = OrderDocument> {
  row: R;
  transaction: AmazonTransaction;
  open: boolean;
  /** In id order. */
  invoices: D[];
}

export interface CombinationOption<R extends SheetRow = SheetRow, D extends OrderDocument = OrderDocument> {
  /** One per charge of the group, in group order. */
  charges: ChargeSet<R, D>[];
  /** Readable invoices of the group that no charge uses: "not on any charge". */
  leftover: D[];
}

export type CombinationOutcome<R extends SheetRow = SheetRow, D extends OrderDocument = OrderDocument> =
  | { kind: "proposal"; options: CombinationOption<R, D>[] }
  /** No set fits. The charges' sum and the sum of the readable invoices not already on another row, to show the gap. */
  | { kind: "none"; chargedCents: number; invoicedCents: number }
  | { kind: "too-many-options" }
  | { kind: "too-many-invoices"; invoices: number };

export interface CombinationGroup<R extends SheetRow = SheetRow, D extends OrderDocument = OrderDocument> {
  orderIds: string[];
  /** In row order. */
  charges: { row: R; transaction: AmazonTransaction; open: boolean }[];
  /** Invoices whose total couldn't be read: never part of a sum ("not used, total unreadable"). */
  unreadable: D[];
  outcome: CombinationOutcome<R, D>;
}

/** A group as the rule gives it, with every invoice it looked at, whatever came of them. */
export interface SolvedGroup<
  R extends SheetRow = SheetRow,
  D extends OrderDocument = OrderDocument,
> extends CombinationGroup<R, D> {
  /**
   * In id order, the unreadable ones too; none that another row uses. A PDF listed under several orders is here once
   * for each order it was read under, by order ID: a charge files the copy its own orders list (chosen-sets.ts).
   */
  invoices: D[];
}

/**
 * Charges whose choice is `ambiguous-invoice`, grouped by the orders they share, each group solved
 * as a whole. An invoice the run chose for any other charge (alone or combined) is never used. A
 * refund that falls back to the purchase invoice doesn't use it up. A group is reported only when it
 * has an open charge and at least one invoice. Groups in the order of their first charge. Refunds are
 * left out.
 */
export function proposeCombinations<R extends SheetRow, D extends OrderDocument>(
  entries: readonly ChargeEntry<R, D>[],
): SolvedGroup<R, D>[] {
  const taken = new Set(
    entries.flatMap(({ transaction, choice }) =>
      (transaction.kind !== "charge"
        ? []
        : choice.kind === "combined"
          ? choice.documents
          : choice.kind === "document" && choice.document.kind === "invoice"
            ? [choice.document]
            : []
      ).map((d) => d.id),
    ),
  );
  const unsettled = entries.filter((e) => e.choice.kind === "ambiguous-invoice" && e.transaction.kind === "charge");
  const groups: SolvedGroup<R, D>[] = [];
  for (const members of groupByOrder(unsettled)) {
    if (!members.some((m) => m.open)) continue;
    const listed = members.flatMap((m) => m.documents.filter((d) => d.kind === "invoice" && !taken.has(d.id)));
    const pool = byId(listed);
    if (pool.length === 0) continue;
    const readable = pool.filter((d) => d.totalCents !== null);
    groups.push({
      orderIds: [...new Set(members.flatMap((m) => m.transaction.orderIds))].sort(),
      charges: members.map((m) => ({ row: m.row, transaction: m.transaction, open: m.open })),
      invoices: byIdAndOrder(listed),
      unreadable: pool.filter((d) => d.totalCents === null),
      outcome:
        pool.length > MAX_INVOICES ? { kind: "too-many-invoices", invoices: pool.length } : solve(members, readable),
    });
  }
  return groups;
}

/** What a proposal is made from: its charges and its invoices, each in one fixed order. */
export interface ProposalParts {
  /** By date, amount and orders. `date` is Amazon's, `DD.MM.YYYY`; `amountCents` is positive; `orderIds` are sorted. */
  charges: { date: string; amountCents: number; orderIds: string[] }[];
  /** By id, then by the order that lists it, the ones on no charge and the unreadable ones (`totalCents` null) too. */
  invoices: { id: string; orderId: string; totalCents: number | null }[];
}

/**
 * The parts to make a fingerprint from, a whole group's or one charge's: the same charges and invoices give the same
 * parts, in whatever order they are listed. A new invoice, a changed total, an unreadable total that becomes readable,
 * or an invoice listed under another order, which can make it another charge's, gives others.
 * A charge is Amazon's, not its row, so a row that moved or got a receipt changes nothing here.
 */
export function proposalParts(group: {
  charges: readonly { transaction: AmazonTransaction }[];
  invoices: readonly OrderDocument[];
}): ProposalParts {
  return {
    charges: group.charges
      .map(({ transaction: t }) => ({ t, amountCents: Math.abs(t.amountCents), orderIds: [...t.orderIds].sort() }))
      .sort(
        (a, b) =>
          compareDates(a.t.date, b.t.date) ||
          a.amountCents - b.amountCents ||
          compareText(a.orderIds.join(), b.orderIds.join()),
      )
      .map(({ t, ...charge }) => ({ date: formatDate(t.date), ...charge })),
    invoices: byIdAndOrder(group.invoices).map(({ id, orderId, totalCents }) => ({ id, orderId, totalCents })),
  };
}

/** Charges linked through a shared order, each group in row order. */
function groupByOrder<R extends SheetRow, D extends OrderDocument>(
  entries: readonly ChargeEntry<R, D>[],
): ChargeEntry<R, D>[][] {
  const groups: ChargeEntry<R, D>[][] = [];
  for (const entry of entries) {
    const linked = groups.filter((g) =>
      g.some((m) => m.transaction.orderIds.some((id) => entry.transaction.orderIds.includes(id))),
    );
    const merged = [...linked.flat(), entry];
    for (const g of linked) groups.splice(groups.indexOf(g), 1);
    groups.push(merged);
  }
  return groups
    .map((g) => [...g].sort((a, b) => compareRows(a.row, b.row)))
    .sort((a, b) => compareRows(a[0]!.row, b[0]!.row));
}

function compareRows(a: SheetRow, b: SheetRow): number {
  return (
    (a.date && b.date ? compareDates(a.date, b.date) : 0) ||
    (a.tab < b.tab ? -1 : a.tab > b.tab ? 1 : 0) ||
    a.rowIndex - b.rowIndex
  );
}

function solve<R extends SheetRow, D extends OrderDocument>(
  charges: readonly ChargeEntry<R, D>[],
  invoices: readonly D[],
): CombinationOutcome<R, D> {
  const solutions: D[][][] = [];
  const amounts = charges.map((c) => Math.abs(c.transaction.amountCents));
  // Only the invoices of the charge's own orders.
  const eligible = charges.map((c) => new Set(c.documents.map((d) => d.id)));
  const assigned: (D[] | null)[] = charges.map(() => null);
  const used = new Set<D>();

  const search = (): void => {
    if (solutions.length > MAX_OPTIONS) return;
    const c = assigned.indexOf(null);
    if (c === -1) {
      solutions.push(assigned.map((set) => set!));
      return;
    }
    const free = invoices.filter((i) => !used.has(i) && eligible[c]!.has(i.id));
    // The charge's own set of invoices.
    for (const set of subsetsSumming(free, amounts[c]!)) {
      set.forEach((i) => used.add(i));
      assigned[c] = set;
      search();
      assigned[c] = null;
      set.forEach((i) => used.delete(i));
    }
    // Or one invoice shared with later charges that, with this one, add up to its total (gap 0).
    for (const shared of free) {
      const rest = shared.totalCents! - amounts[c]!;
      if (rest <= 0) continue;
      const others = assigned.flatMap((set, o) => (set === null && o !== c && eligible[o]!.has(shared.id) ? [o] : []));
      for (const partners of subsetsOf(others, (o) => amounts[o]!, rest)) {
        used.add(shared);
        for (const o of [c, ...partners]) assigned[o] = [shared];
        search();
        for (const o of [c, ...partners]) assigned[o] = null;
        used.delete(shared);
      }
    }
  };
  search();

  if (solutions.length === 0) {
    return { kind: "none", chargedCents: sum(amounts), invoicedCents: sum(invoices.map((i) => i.totalCents!)) };
  }
  if (solutions.length > MAX_OPTIONS) return { kind: "too-many-options" };
  const options = solutions.map((sets) => {
    const usedHere = new Set(sets.flat());
    return {
      charges: sets.map((set, c) => ({
        row: charges[c]!.row,
        transaction: charges[c]!.transaction,
        open: charges[c]!.open,
        invoices: set,
      })),
      leftover: invoices.filter((i) => !usedHere.has(i)),
    };
  });
  return { kind: "proposal", options: options.sort(compareOptions) };
}

/** Every set of readable invoices (in id order) whose totals add up to `target`. */
function subsetsSumming<D extends OrderDocument>(invoices: readonly D[], target: number): D[][] {
  return subsetsOf(invoices, (i) => i.totalCents!, target);
}

/**
 * Every non-empty subset of `items`, in their order, whose amounts add up to `target`. Amounts are
 * never negative. An item of 0 is never picked: it would repeat every set that fits, so a €0.00
 * invoice ends up "not on any charge".
 */
function subsetsOf<T>(items: readonly T[], amount: (item: T) => number, target: number): T[][] {
  const found: T[][] = [];
  const walk = (from: number, picked: T[], total: number): void => {
    if (total === target && picked.length > 0) found.push([...picked]);
    for (let i = from; i < items.length; i++) {
      const cents = amount(items[i]!);
      if (cents === 0 || total + cents > target) continue;
      picked.push(items[i]!);
      walk(i + 1, picked, total + cents);
      picked.pop();
    }
  };
  walk(0, [], 0);
  return found;
}

/** Fewest invoices first, then by the invoice ids, charge by charge. */
function compareOptions(a: CombinationOption, b: CombinationOption): number {
  const count = (o: CombinationOption) => new Set(o.charges.flatMap((c) => c.invoices)).size;
  const ids = (o: CombinationOption) => o.charges.map((c) => c.invoices.map((i) => i.id));
  return count(a) - count(b) || compareIds(ids(a), ids(b));
}

function compareIds(a: string[][], b: string[][]): number {
  for (let c = 0; c < a.length; c++) {
    const x = a[c]!;
    const y = b[c]!;
    for (let i = 0; i < Math.min(x.length, y.length); i++) {
      if (x[i] !== y[i]) return x[i]! < y[i]! ? -1 : 1;
    }
    if (x.length !== y.length) return x.length - y.length;
  }
  return 0;
}

/** One document per id (a bundled PDF can be listed under several orders), in id order. */
function byId<D extends OrderDocument>(documents: readonly D[]): D[] {
  const seen = new Map<string, D>();
  for (const d of documents) if (!seen.has(d.id)) seen.set(d.id, d);
  return [...seen.values()].sort((a, b) => compareText(a.id, b.id));
}

/** One document per id and order, in that order. */
function byIdAndOrder<D extends OrderDocument>(documents: readonly D[]): D[] {
  const seen = new Map(documents.map((d) => [`${d.id}\u0000${d.orderId}`, d]));
  return [...seen.values()].sort((a, b) => compareText(a.id, b.id) || compareText(a.orderId, b.orderId));
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function sum(values: readonly number[]): number {
  return values.reduce((total, v) => total + v, 0);
}
