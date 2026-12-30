// Properties of the Amazon sum search (#37): every proposal adds up to its charges to the cent, never uses an
// invoice twice (but for the one invoice several charges share, whose total is theirs together), never uses an
// invoice another row took or one it can't read, and, for one charge, finds exactly the sets a brute-force search
// finds. Synthetic order numbers, invoice ids and amounts.

import { describe, expect, it } from "vitest";
import type { AmazonTransaction } from "../src/tools/amazon-receipts/amazon/transactions";
import type { DocumentChoice, OrderDocument, SheetRow } from "../src/tools/amazon-receipts/match";
import {
  type ChargeEntry,
  type ChargeSet,
  type CombinationGroup,
  MAX_INVOICES,
  MAX_OPTIONS,
  proposeCombinations,
} from "../src/tools/amazon-receipts/sum-proposals";
import { forAll, type Gen } from "./helpers/property";

const RUNS = 400;
const sum = (values: readonly number[]): number => values.reduce((s, v) => s + v, 0);
const orderId = (n: number): string => `302-0000000-000000${n}`;

function row(rowIndex: number, cents: number): SheetRow {
  return {
    tab: "(7) July 2026",
    rowIndex,
    tabYear: 2026,
    tabMonth: 7,
    date: { year: 2026, month: 7, day: 10 },
    amountCents: cents,
    category: "",
    hasReceipt: false,
    orderId: null,
  };
}

function transaction(cents: number, orderIds: string[], kind: AmazonTransaction["kind"] = "charge"): AmazonTransaction {
  return {
    date: { year: 2026, month: 7, day: 8 },
    amountCents: kind === "charge" ? -cents : cents,
    kind,
    orderIds,
    descriptor: "AMZN Mktp DE",
    paymentMethod: "x",
  };
}

const ambiguous = (documents: readonly OrderDocument[]): DocumentChoice => ({
  kind: "ambiguous-invoice",
  candidates: documents.filter((d) => d.kind === "invoice"),
});

/** Splits `cents` into up to `parts` positive amounts. */
function split(g: Gen, cents: number, parts: number): number[] {
  const out: number[] = [];
  let rest = cents;
  for (let i = 1; i < parts && rest > 1; i++) {
    const part = g.int(1, rest - 1);
    out.push(part);
    rest -= part;
  }
  return [...out, rest];
}

// ---- One charge, against a brute-force search ----

interface OneCharge {
  cents: number;
  invoices: OrderDocument[];
  /** Ids another row's choice took. */
  taken: string[];
}

function oneCharge(g: Gen): OneCharge {
  // Sometimes many equal halves of the charge: more sets fit than a person is shown.
  const halves = g.bool(0.15);
  const cents = halves ? 2 * g.int(50, 10_000) : g.int(100, 20_000);
  const planted = halves
    ? Array.from({ length: g.int(2, 6) }, () => cents / 2)
    : g.bool(0.7)
      ? split(g, cents, g.int(1, 3))
      : [];
  // Sometimes a second set of another size that fits: one invoice for two or more of the planted parts.
  const merged = planted.length > 1 && g.bool(0.4) ? [sum(planted.slice(0, g.int(2, planted.length)))] : [];
  const totals = [
    ...planted,
    ...merged,
    ...g.array(0, 9, (h) => h.pick([() => h.int(1, cents), () => h.int(1, 3 * cents), () => 0, () => null])()),
  ];
  const invoices = g
    .array(totals.length, totals.length, (h) => h.int(0, 1_000_000))
    .map((n, i) => ({
      id: `inv-${String(n).padStart(7, "0")}-${i}`,
      orderId: orderId(1),
      kind: "invoice" as const,
      totalCents: totals[i]!,
    }));
  const taken = invoices.filter(() => g.bool(0.1)).map((i) => i.id);
  return { cents, invoices, taken };
}

function entriesOf({ cents, invoices, taken }: OneCharge): ChargeEntry[] {
  const creditNote: OrderDocument = { id: "cn-1", orderId: orderId(1), kind: "credit-note", totalCents: cents };
  const documents = [...invoices, creditNote];
  const other: ChargeEntry[] =
    taken.length === 0
      ? []
      : [
          {
            row: row(9, 1),
            transaction: transaction(1, [orderId(1)]),
            documents,
            choice: { kind: "combined", documents: invoices.filter((i) => taken.includes(i.id)) },
            open: false,
          },
        ];
  return [
    {
      row: row(3, cents),
      transaction: transaction(cents, [orderId(1)]),
      documents,
      choice: ambiguous(documents),
      open: true,
    },
    ...other,
  ];
}

/** Every non-empty set of readable, non-zero invoices adding up to `cents`, as id lists in id order. */
function bruteForce(cents: number, invoices: readonly OrderDocument[]): string[][] {
  const items = invoices.filter((i) => i.totalCents !== null && i.totalCents > 0);
  const found: string[][] = [];
  for (let mask = 1; mask < 2 ** items.length; mask++) {
    const set = items.filter((_, b) => mask & (2 ** b));
    if (sum(set.map((i) => i.totalCents!)) === cents) found.push(set.map((i) => i.id).sort());
  }
  return found;
}

describe("the Amazon sum search: one charge", () => {
  it("proposes exactly the sets a brute-force search finds, or says none or too many", () => {
    forAll({ seed: 501, runs: RUNS }, oneCharge, (c) => {
      const pool = c.invoices.filter((i) => !c.taken.includes(i.id));
      const groups = proposeCombinations(entriesOf(c));
      if (pool.length === 0) {
        expect(groups).toEqual([]);
        return;
      }
      expect(groups).toHaveLength(1);
      const outcome = groups[0]!.outcome;
      const readable = pool.filter((i) => i.totalCents !== null);
      const expected = bruteForce(c.cents, readable);
      if (pool.length > MAX_INVOICES) expect(outcome).toEqual({ kind: "too-many-invoices", invoices: pool.length });
      else if (expected.length === 0) {
        expect(outcome).toEqual({
          kind: "none",
          chargedCents: c.cents,
          invoicedCents: sum(readable.map((i) => i.totalCents!)),
        });
      } else if (expected.length > MAX_OPTIONS) expect(outcome).toEqual({ kind: "too-many-options" });
      else {
        expect(outcome.kind).toBe("proposal");
        const got =
          outcome.kind === "proposal" ? outcome.options.map((o) => o.charges[0]!.invoices.map((i) => i.id)) : [];
        expect([...got].sort()).toEqual([...expected].sort());
      }
    });
  });

  it("lists every option's invoices in id order, and the options fewest invoices first", () => {
    forAll({ seed: 502, runs: RUNS }, oneCharge, (c) => {
      for (const group of proposeCombinations(entriesOf(c))) {
        if (group.outcome.kind !== "proposal") continue;
        const sets = group.outcome.options.map((o) => o.charges[0]!.invoices.map((i) => i.id));
        for (const ids of sets) expect(ids).toEqual([...ids].sort());
        const sizes = sets.map((s) => s.length);
        expect(sizes).toEqual([...sizes].sort((a, b) => a - b));
      }
    });
  });
});

// ---- Several charges sharing orders ----

function manyCharges(g: Gen): ChargeEntry[] {
  const orders = Array.from({ length: g.int(1, 3) }, (_, i) => orderId(i + 1));
  const charges = g.array(1, 4, (h) => ({
    cents: h.int(100, 10_000),
    orderIds: h.bool(0.8) ? [h.pick(orders)] : orders.slice(0, 2),
    kind: h.bool(0.9) ? ("charge" as const) : ("refund" as const),
    open: h.bool(0.85),
  }));
  // Sometimes the same amount as the charge before: equal invoices then fit either one, so a group has several
  // options, or more than the limit.
  for (let i = 1; i < charges.length; i++) if (g.bool(0.25)) charges[i]!.cents = charges[i - 1]!.cents;
  // Invoices planted from the charges (alone, split, one shared by two, or two sets that compete for one invoice),
  // plus noise.
  const totals: { orderId: string; total: number | null }[] = [];
  charges.forEach((c, i) => {
    const plant = g.pick(["alone", "split", "shared", "compete", "none"] as const);
    if (plant === "alone") totals.push({ orderId: c.orderIds[0]!, total: c.cents });
    if (plant === "split")
      for (const part of split(g, c.cents, 2)) totals.push({ orderId: c.orderIds[0]!, total: part });
    const partner = charges[i + 1];
    if (plant === "shared" && partner) totals.push({ orderId: c.orderIds[0]!, total: c.cents + partner.cents });
    // This charge is x + y and the next one y + z, on an order both have: each fits a set, but not both at once.
    const common = partner?.orderIds.find((id) => c.orderIds.includes(id));
    if (plant === "compete" && partner && common) {
      const y = g.int(1, Math.min(c.cents, partner.cents) - 1);
      for (const total of [c.cents - y, y, partner.cents - y]) totals.push({ orderId: common, total });
    }
  });
  for (let n = g.int(0, 3); n > 0; n--) {
    totals.push({ orderId: g.pick(orders), total: g.pick([() => g.int(1, 10_000), () => 0, () => null])() });
  }
  const invoices: OrderDocument[] = totals.map((t, i) => ({
    id: `inv-${String(g.int(0, 99)).padStart(2, "0")}-${i}`,
    orderId: t.orderId,
    kind: "invoice",
    totalCents: t.total,
  }));
  return charges.map((c, i) => {
    const documents = invoices.filter((d) => c.orderIds.includes(d.orderId));
    const settled = g.bool(0.15) && documents.length > 0;
    const choice: DocumentChoice = settled
      ? { kind: "document", document: g.pick(documents), flag: null }
      : ambiguous(documents);
    return {
      row: row(i + 2, c.cents),
      transaction: transaction(c.cents, c.orderIds, c.kind),
      documents,
      choice,
      open: c.open,
    };
  });
}

/** Ids no ambiguous charge may use: invoices another charge's choice took. */
function takenIds(entries: readonly ChargeEntry[]): Set<string> {
  return new Set(
    entries.flatMap((e) =>
      e.transaction.kind !== "charge"
        ? []
        : e.choice.kind === "document" && e.choice.document.kind === "invoice"
          ? [e.choice.document.id]
          : e.choice.kind === "combined"
            ? e.choice.documents.map((d) => d.id)
            : [],
    ),
  );
}

function eachOption(
  groups: readonly CombinationGroup[],
  check: (
    option: Extract<CombinationGroup["outcome"], { kind: "proposal" }>["options"][number],
    group: CombinationGroup,
  ) => void,
): void {
  for (const group of groups)
    if (group.outcome.kind === "proposal") for (const o of group.outcome.options) check(o, group);
}

describe("the Amazon sum search: charges sharing orders", () => {
  it("gives each charge of the group a set that adds up to it, or one invoice shared with others that adds up to them together", () => {
    forAll({ seed: 511, runs: RUNS }, manyCharges, (entries) => {
      eachOption(proposeCombinations(entries), (option, group) => {
        expect(option.charges.map((c) => c.row)).toEqual(group.charges.map((c) => c.row));
        for (const c of option.charges) {
          const cents = Math.abs(c.transaction.amountCents);
          expect(c.invoices.length).toBeGreaterThan(0);
          const sharers = option.charges.filter((o) => o.invoices.includes(c.invoices[0]!));
          if (sharers.length > 1) {
            expect(c.invoices).toHaveLength(1);
            expect(c.invoices[0]!.totalCents).toBe(sum(sharers.map((s) => Math.abs(s.transaction.amountCents))));
          } else {
            expect(sum(c.invoices.map((i) => i.totalCents!))).toBe(cents);
          }
        }
      });
    });
  });

  it("never uses an invoice twice, except the one shared invoice, and lists the rest as not on any charge", () => {
    forAll({ seed: 512, runs: RUNS }, manyCharges, (entries) => {
      const taken = takenIds(entries);
      eachOption(proposeCombinations(entries), (option, group) => {
        // The group's invoices: its charges' own, one per id, less those another row took.
        const rows = new Set(group.charges.map((c) => c.row));
        const pool = new Map(
          entries
            .filter((e) => rows.has(e.row))
            .flatMap((e) => e.documents)
            .filter((d) => d.kind === "invoice" && !taken.has(d.id))
            .map((d) => [d.id, d]),
        );
        const readable = [...pool.values()].filter((d) => d.totalCents !== null).map((d) => d.id);
        const holders = new Map<string, ChargeSet[]>();
        for (const c of option.charges) {
          const ids = c.invoices.map((i) => i.id);
          expect(new Set(ids).size).toBe(ids.length);
          for (const id of ids) holders.set(id, [...(holders.get(id) ?? []), c]);
        }
        for (const [id, sharers] of holders) {
          expect(readable).toContain(id);
          if (sharers.length > 1) {
            for (const c of sharers) expect(c.invoices).toHaveLength(1);
            expect(pool.get(id)!.totalCents).toBe(sum(sharers.map((s) => Math.abs(s.transaction.amountCents))));
          }
        }
        // The rest: every readable invoice of the group that no charge uses, and the unreadable ones apart.
        const leftover = option.leftover.map((i) => i.id);
        expect([...leftover].sort()).toEqual(readable.filter((id) => !holders.has(id)).sort());
        expect(group.unreadable.map((d) => d.id).sort()).toEqual(
          [...pool.values()]
            .filter((d) => d.totalCents === null)
            .map((d) => d.id)
            .sort(),
        );
      });
    });
  });

  it("uses only invoices of the charge's own orders, never one another row took, never an unreadable one", () => {
    forAll({ seed: 513, runs: RUNS }, manyCharges, (entries) => {
      const taken = takenIds(entries);
      eachOption(proposeCombinations(entries), (option) => {
        for (const c of option.charges) {
          for (const i of c.invoices) {
            expect(i.kind).toBe("invoice");
            expect(i.totalCents).not.toBeNull();
            expect(taken.has(i.id)).toBe(false);
            expect(c.transaction.orderIds).toContain(i.orderId);
          }
        }
      });
    });
  });

  it("proposes distinct options, at most the limit, only for groups with an open charge and only for charges", () => {
    forAll({ seed: 514, runs: RUNS }, manyCharges, (entries) => {
      for (const group of proposeCombinations(entries)) {
        expect(group.charges.some((c) => c.open)).toBe(true);
        expect(group.charges.every((c) => c.transaction.kind === "charge")).toBe(true);
        if (group.outcome.kind !== "proposal") continue;
        const keys = group.outcome.options.map((o) =>
          JSON.stringify(o.charges.map((c) => c.invoices.map((i) => i.id))),
        );
        expect(new Set(keys).size).toBe(keys.length);
        expect(keys.length).toBeLessThanOrEqual(MAX_OPTIONS);
      }
    });
  });
});
