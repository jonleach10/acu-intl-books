// What a proposal's fingerprint is made from: proposalParts gives a group's charges and invoices in one fixed order.
// The same charges and invoices give the same parts, however they are listed and wherever their rows are now; a new
// invoice, a changed total, an unreadable total that becomes readable, or an invoice under another order gives others.
// Synthetic data only.

import { describe, expect, it } from "vitest";
import type { AmazonTransaction } from "../src/tools/amazon-receipts/amazon/transactions";
import type { OrderDocument, SheetRow } from "../src/tools/amazon-receipts/match";
import type { LoadedDocument } from "../src/tools/amazon-receipts/run";
import { type ChargeEntry, proposalParts, proposeCombinations } from "../src/tools/amazon-receipts/sum-proposals";
import { inv, O1, O2, O3, tx } from "./amazon-receipts-fakes";
import { forAll, type Gen } from "./helpers/property";

function row(rowIndex: number, day = 10): SheetRow {
  return {
    tab: "(7) July 2026",
    rowIndex,
    tabYear: 2026,
    tabMonth: 7,
    date: { year: 2026, month: 7, day },
    amountCents: 0,
    category: "",
    hasReceipt: false,
    orderId: null,
  };
}

function open<D extends OrderDocument>(
  of: SheetRow,
  transaction: AmazonTransaction,
  documents: D[],
): ChargeEntry<SheetRow, D> {
  return { row: of, transaction, documents, choice: { kind: "ambiguous-invoice", candidates: documents }, open: true };
}

/** The one group's parts, as a fingerprint would take them. */
function partsOf(entries: ChargeEntry[]): string {
  const groups = proposeCombinations(entries);
  expect(groups).toHaveLength(1);
  return JSON.stringify(proposalParts(groups[0]!));
}

describe("proposeCombinations' documents", () => {
  it("are the ones it was given, with their file and items, in every part of a group", () => {
    const items = { items: [{ name: "Kabel", quantity: 1, grossCents: 1000 }], discountCents: 0 };
    const documents: LoadedDocument[] = [
      inv(O1, "c", 300),
      inv(O1, "a", 1000, "invoice", items),
      inv(O1, "x", null),
      inv(O1, "b", 2615),
    ];
    const [c, a, x, b] = documents;
    const [group] = proposeCombinations([open(row(3), tx({ cents: 3615 }), documents)]);
    const { outcome } = group!;
    if (outcome.kind !== "proposal") throw new Error(outcome.kind);
    const [option] = outcome.options;
    // The very objects, so nothing on them can have been dropped; and typed, so the app can read the file.
    expect(option!.charges[0]!.invoices[0]).toBe(a);
    expect(option!.charges[0]!.invoices[1]).toBe(b);
    expect(option!.leftover[0]).toBe(c);
    expect(group!.unreadable[0]).toBe(x);
    expect(group!.invoices.map((i) => [i.id, i.localPath])).toEqual([a, b, c, x].map((i) => [i!.id, i!.localPath]));
  });

  it("are listed whole for a group with no proposal too", () => {
    const [none] = proposeCombinations([open(row(3), tx({ cents: 9999 }), [inv(O1, "b", 100), inv(O1, "a", null)])]);
    expect(none!.outcome.kind).toBe("none");
    expect(none!.invoices.map((i) => i.id)).toEqual(["a", "b"]);
    const eleven = Array.from({ length: 11 }, (_, n) => inv(O1, `i${n}`, 100 + n));
    const [many] = proposeCombinations([open(row(3), tx({ cents: 201 }), eleven)]);
    expect(many!.outcome.kind).toBe("too-many-invoices");
    expect(many!.invoices).toHaveLength(11);
  });
});

describe("proposalParts", () => {
  const documents = [inv(O1, "b", 2615), inv(O1, "a", 1000), inv(O1, "x", null)];
  const charge = tx({ cents: 3615 });

  it("gives the charges and the invoices, each in one fixed order", () => {
    const later = tx({ day: 9, cents: 500, orderIds: [O2, O1] });
    const [group] = proposeCombinations([open(row(1), later, documents), open(row(2), charge, documents)]);
    expect(proposalParts(group!)).toEqual({
      charges: [
        { date: "08.07.2026", amountCents: 3615, orderIds: [O1] },
        { date: "09.07.2026", amountCents: 500, orderIds: [O1, O2] },
      ],
      invoices: [
        { id: "a", orderId: O1, totalCents: 1000 },
        { id: "b", orderId: O1, totalCents: 2615 },
        { id: "x", orderId: O1, totalCents: null },
      ],
    });
  });

  it("stays the same when the rows move, one gets a receipt, or a file is downloaded somewhere else", () => {
    const before = partsOf([open(row(3), charge, documents), open(row(4), tx({ day: 9, cents: 700 }), documents)]);
    const moved = documents.map((x) => ({ ...x, localPath: `/elsewhere/${x.id}.pdf` }));
    const after = partsOf([
      open(row(9), charge, moved),
      { ...open(row(7), tx({ day: 9, cents: 700 }), moved), open: false },
    ]);
    expect(after).toBe(before);
  });

  it.each([
    ["a new invoice", [...documents, inv(O1, "n", 4000)]],
    ["a new invoice that can't be read", [...documents, inv(O1, "n", null)]],
    ["a changed total", [inv(O1, "b", 2616), ...documents.slice(1)]],
    ["an unreadable total that becomes readable", [...documents.slice(0, 2), inv(O1, "x", 5)]],
    ["an unreadable total that reads as €0.00", [...documents.slice(0, 2), inv(O1, "x", 0)]],
    ["an invoice that is gone", documents.slice(0, 2)],
  ])("changes with %s", (_what, changed) => {
    expect(partsOf([open(row(3), charge, changed)])).not.toBe(partsOf([open(row(3), charge, documents)]));
  });

  it("changes with the charges: another amount, day or order, and one more of the same", () => {
    const own = partsOf([open(row(3), charge, documents)]);
    for (const other of [tx({ cents: 3616 }), tx({ day: 9, cents: 3615 }), tx({ cents: 3615, orderIds: [O1, O2] })])
      expect(partsOf([open(row(3), other, documents)])).not.toBe(own);
    expect(partsOf([open(row(3), charge, documents), open(row(4), charge, documents)])).not.toBe(own);
  });

  it("puts charges of one day and amount in the order of their orders", () => {
    const [one, two] = [tx({ cents: 500, orderIds: [O1, O3] }), tx({ cents: 500, orderIds: [O2, O1] })];
    const entries = [open(row(3), one, documents), open(row(4), two, documents)];
    const again = [open(row(3), two, documents), open(row(4), one, documents)];
    expect(partsOf(again)).toBe(partsOf(entries));
    expect(proposalParts(proposeCombinations(entries)[0]!).charges.map((c) => c.orderIds)).toEqual([
      [O1, O2],
      [O1, O3],
    ]);
  });

  it("changes when an order lists another charge's invoice instead, which gives other options", () => {
    // The first charge pays O1, the second both orders. The two €36.15 invoices change places between the orders.
    const group = (own: string, other: string): ChargeEntry[] => {
      const mine = [inv(O1, own, 3615), inv(O1, "z", 1)];
      return [
        open(row(3), charge, mine),
        open(row(4), tx({ day: 9, cents: 3615, orderIds: [O1, O2] }), [...mine, inv(O2, other, 3615)]),
      ];
    };
    const options = (entries: ChargeEntry[]) => {
      const { outcome } = proposeCombinations(entries)[0]!;
      if (outcome.kind !== "proposal") throw new Error(outcome.kind);
      return outcome.options.map((o) => o.charges.map((c) => c.invoices.map((i) => i.id)));
    };
    expect(options(group("p", "q"))).not.toEqual(options(group("q", "p")));
    expect(partsOf(group("p", "q"))).not.toBe(partsOf(group("q", "p")));
  });

  it("lists an invoice once for each order it was read under", () => {
    const both = [inv(O2, "a", 1000), inv(O1, "a", 1000), inv(O1, "b", 500)];
    const [group] = proposeCombinations([open(row(3), tx({ cents: 3615, orderIds: [O2, O1] }), both)]);
    expect(group!.invoices.map((i) => [i.id, i.orderId])).toEqual([
      ["a", O1],
      ["a", O2],
      ["b", O1],
    ]);
    expect(proposalParts(group!).invoices).toHaveLength(3);
    // The rule still counts it as one invoice.
    expect(group!.outcome).toMatchObject({ kind: "none", invoicedCents: 1500 });
  });

  it("doesn't depend on the order of its input, on drawn groups", () => {
    const shuffled = <T>(g: Gen, list: readonly T[]): T[] => {
      const rest = [...list];
      return list.map(() => rest.splice(g.int(0, rest.length - 1), 1)[0]!);
    };
    const drawn = (g: Gen) => {
      // Each invoice is listed under O1, and some under O2 and O3 too. Every charge pays O1, so they are one group.
      const invoices = g
        .array(1, 6, (h) => h.int(0, 3000))
        .flatMap((cents, n) =>
          [O1, O2, O3].filter((o) => o === O1 || g.bool(0.3)).map((o) => inv(o, `i${n}`, cents || null)),
        );
      const charges = g.array(1, 4, (h) =>
        tx({
          day: h.int(1, 3),
          cents: h.pick([500, h.int(1, 4000)]),
          orderIds: shuffled(
            h,
            [O1, O2, O3].filter((o) => o === O1 || h.bool(0.3)),
          ),
        }),
      );
      const entries = charges.map((t, n) => {
        const listed = invoices.filter((i) => t.orderIds.includes(i.orderId));
        return open(row(n + 1, g.int(4, 6)), t, shuffled(g, listed));
      });
      const [group] = proposeCombinations(entries);
      const mixed = {
        charges: shuffled(g, group!.charges).map((c) => ({
          ...c,
          transaction: { ...c.transaction, orderIds: shuffled(g, c.transaction.orderIds) },
        })),
        invoices: shuffled(g, group!.invoices),
      };
      return { parts: partsOf(entries), again: partsOf(shuffled(g, entries)), mixed: proposalParts(mixed) };
    };
    forAll({ seed: 4962, runs: 400 }, drawn, ({ parts, again, mixed }) => {
      expect(again).toBe(parts);
      expect(JSON.stringify(mixed)).toBe(parts);
    });
  });
});
