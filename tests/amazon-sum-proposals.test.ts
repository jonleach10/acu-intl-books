import { describe, expect, it } from "vitest";
import type { AmazonTransaction } from "../src/tools/amazon-receipts/amazon/transactions";
import type { DocumentChoice, OrderDocument, SheetRow } from "../src/tools/amazon-receipts/match";
import {
  type ChargeEntry,
  type CombinationGroup,
  proposeCombinations,
} from "../src/tools/amazon-receipts/sum-proposals";

// Synthetic data only: invented order numbers, invoice ids and amounts.
const O1 = "302-0000000-0000001";
const O2 = "302-0000000-0000002";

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

function charge(cents: number, orderIds: string[] = [O1], day = 8): AmazonTransaction {
  return {
    date: { year: 2026, month: 7, day },
    amountCents: -cents,
    kind: "charge",
    orderIds,
    descriptor: "AMZN Mktp DE",
    paymentMethod: "x",
  };
}

function inv(id: string, totalCents: number | null, orderId = O1): OrderDocument {
  return { id, orderId, kind: "invoice", totalCents };
}

const ambiguous = (documents: OrderDocument[]): DocumentChoice => ({
  kind: "ambiguous-invoice",
  candidates: documents.filter((d) => d.kind === "invoice"),
});

/** An open charge whose choice today is ambiguous-invoice. */
function open(rowIndex: number, cents: number, documents: OrderDocument[], orderIds: string[] = [O1]): ChargeEntry {
  return {
    row: { ...row(rowIndex), amountCents: cents },
    transaction: charge(cents, orderIds),
    documents,
    choice: ambiguous(documents),
    open: true,
  };
}

/** Each option as, per charge in group order, its invoice ids. */
const optionIds = (group: CombinationGroup) =>
  group.outcome.kind === "proposal"
    ? group.outcome.options.map((o) => o.charges.map((c) => c.invoices.map((i) => i.id)))
    : [];

describe("proposeCombinations: one charge", () => {
  it("proposes the one set of invoices whose totals add up to the charge, and lists the rest as not on any charge", () => {
    const docs = [inv("a", 1000), inv("b", 2615), inv("c", 300)];
    const [group] = proposeCombinations([open(3, 3615, docs)]);
    expect(group!.outcome.kind).toBe("proposal");
    expect(optionIds(group!)).toEqual([[["a", "b"]]]);
    expect(group!.outcome.kind === "proposal" && group!.outcome.options[0]!.leftover.map((i) => i.id)).toEqual(["c"]);
  });

  it("proposes nothing when no set adds up to the cent, and shows how far the invoices are from the charge", () => {
    const docs = [inv("a", 1000), inv("b", 2616), inv("c", 300)];
    const [group] = proposeCombinations([open(3, 3615, docs)]);
    expect(group!.outcome).toEqual({ kind: "none", chargedCents: 3615, invoicedCents: 3916 });
  });

  it("lists a €0.00 invoice as not on any charge rather than as a second option", () => {
    // A free replacement's invoice z totals €0.00.
    const docs = [inv("a", 1000), inv("b", 2615), inv("z", 0)];
    const [group] = proposeCombinations([open(3, 3615, docs)]);
    expect(optionIds(group!)).toEqual([[["a", "b"]]]);
    expect(group!.outcome.kind === "proposal" && group!.outcome.options[0]!.leftover.map((i) => i.id)).toEqual(["z"]);
  });

  it("gives every set that fits as an option, fewest invoices first, then by invoice id", () => {
    const docs = [inv("d", 500), inv("c", 1500), inv("b", 2000), inv("a", 1000), inv("e", 2500)];
    const [group] = proposeCombinations([open(3, 2500, docs)]);
    expect(optionIds(group!)).toEqual([[["e"]], [["a", "c"]], [["b", "d"]]]);
  });

  it("gives up to 5 options, and leaves more than 5 with a person", () => {
    const five = [inv("a", 100), inv("b", 100), inv("c", 100), inv("d", 100), inv("e", 100)];
    expect(optionIds(proposeCombinations([open(3, 400, five)])[0]!)).toHaveLength(5);
    const six = [...five, inv("f", 100)];
    expect(proposeCombinations([open(3, 500, six)])[0]!.outcome).toEqual({ kind: "too-many-options" });
  });

  it("leaves a group of more than 10 invoices with a person", () => {
    const docs = Array.from({ length: 11 }, (_, n) => inv(`i${String(n).padStart(2, "0")}`, 1000 + n));
    expect(proposeCombinations([open(3, 2001, docs)])[0]!.outcome).toEqual({ kind: "too-many-invoices", invoices: 11 });
    expect(proposeCombinations([open(3, 2001, docs.slice(0, 10))])[0]!.outcome.kind).toBe("proposal");
  });
});

describe("proposeCombinations: several charges of one order", () => {
  it("solves them together: each charge its own set, no invoice twice", () => {
    // Alone, the €30.00 charge could take a+b or c; together only one way fits both charges.
    const docs = [inv("a", 1000), inv("b", 2000), inv("c", 3000), inv("d", 1500)];
    const groups = proposeCombinations([open(3, 3000, docs), open(5, 2500, docs)]);
    expect(groups).toHaveLength(1);
    expect(groups[0]!.charges.map((c) => c.row.rowIndex)).toEqual([3, 5]);
    expect(optionIds(groups[0]!)).toEqual([[["c"], ["a", "d"]]]);
    expect(groups[0]!.outcome.kind === "proposal" && groups[0]!.outcome.options[0]!.leftover.map((i) => i.id)).toEqual([
      "b",
    ]);
  });

  it("gives the ways that fit as options", () => {
    const docs = [inv("a", 1000), inv("b", 2000), inv("c", 3000), inv("d", 2000)];
    const [group] = proposeCombinations([open(3, 3000, docs), open(5, 5000, docs)]);
    // Every way uses all four invoices, so they sort by the first charge's invoice ids.
    expect(optionIds(group!)).toEqual([
      [
        ["a", "b"],
        ["c", "d"],
      ],
      [
        ["a", "d"],
        ["b", "c"],
      ],
      [["c"], ["a", "b", "d"]],
    ]);
  });

  it("proposes nothing when no way covers every charge exactly", () => {
    const docs = [inv("a", 1000), inv("b", 2000), inv("c", 3000)];
    const [group] = proposeCombinations([open(3, 3000, docs), open(5, 2500, docs)]);
    expect(group!.outcome).toEqual({ kind: "none", chargedCents: 5500, invoicedCents: 6000 });
  });

  it("takes only invoices of the charge's own orders", () => {
    // Both charges list O1; only the second also lists O2, so only it may use O2's invoice.
    const o1 = [inv("a", 1000), inv("b", 2000)];
    const o2 = [inv("z", 1000, O2)];
    const [group] = proposeCombinations([open(3, 1000, o1), open(5, 3000, [...o1, ...o2], [O1, O2])]);
    expect(group!.orderIds).toEqual([O1, O2]);
    expect(optionIds(group!)).toEqual([[["a"], ["b", "z"]]]);
  });

  it("keeps charges of different orders apart", () => {
    const groups = proposeCombinations([
      open(3, 3000, [inv("a", 1000), inv("b", 2000)]),
      open(5, 700, [inv("y", 300, O2), inv("z", 400, O2)], [O2]),
    ]);
    expect(groups.map((g) => g.orderIds)).toEqual([[O1], [O2]]);
    expect(groups.map(optionIds)).toEqual([[[["a", "b"]]], [[["y", "z"]]]]);
  });
});

describe("proposeCombinations: one invoice over several charges", () => {
  it("proposes the same invoice for each charge when the charges add up to its total", () => {
    // Two charges of €20.00 and €15.00 paid one €35.00 invoice; the €12.00 one is the third charge's.
    const docs = [inv("s", 3500), inv("t", 1200)];
    const [group] = proposeCombinations([open(3, 2000, docs), open(4, 1500, docs), open(5, 1200, docs)]);
    expect(optionIds(group!)).toEqual([[["s"], ["s"], ["t"]]]);
    expect(group!.outcome.kind === "proposal" && group!.outcome.options[0]!.leftover).toEqual([]);
  });

  it("proposes nothing when the charges fall short of the invoice, and shows the gap", () => {
    const docs = [inv("s", 3600), inv("t", 1200)];
    const [group] = proposeCombinations([open(3, 2000, docs), open(4, 1500, docs)]);
    expect(group!.outcome).toEqual({ kind: "none", chargedCents: 3500, invoicedCents: 4800 });
  });

  it("shares an invoice only among charges whose orders list it", () => {
    // Both charges list O1, so they are one group; only the second also lists O2, whose invoice s is.
    const t = inv("t", 2000);
    const s = inv("s", 3500, O2);
    const [group] = proposeCombinations([open(3, 2000, [t]), open(4, 1500, [t, s], [O1, O2])]);
    expect(group!.outcome).toEqual({ kind: "none", chargedCents: 3500, invoicedCents: 5500 });
  });
});

describe("proposeCombinations: the rest of the run", () => {
  const settled = (
    rowIndex: number,
    cents: number,
    documents: OrderDocument[],
    choice: DocumentChoice,
  ): ChargeEntry => ({
    row: { ...row(rowIndex), amountCents: cents },
    transaction: charge(cents),
    documents,
    choice,
    open: true,
  });

  it("never uses an invoice the run already chose for another charge, alone or combined", () => {
    const docs = [inv("a", 1000), inv("b", 2000), inv("c", 1000), inv("d", 500), inv("e", 500)];
    const groups = proposeCombinations([
      settled(1, 1000, docs, { kind: "document", document: docs[0]!, flag: null }),
      settled(2, 1000, docs, { kind: "combined", documents: [docs[3]!, docs[4]!] }),
      open(3, 3000, docs),
    ]);
    expect(groups).toHaveLength(1);
    expect(groups[0]!.charges.map((c) => c.row.rowIndex)).toEqual([3]);
    expect(optionIds(groups[0]!)).toEqual([[["b", "c"]]]);
  });

  it("lets a filled row's charge take its share, but proposes only when an open row is in the group", () => {
    const docs = [inv("a", 1000), inv("b", 2000), inv("c", 3000)];
    const filled: ChargeEntry = { ...open(1, 3000, docs), open: false };
    const [group] = proposeCombinations([filled, open(3, 3000, docs)]);
    expect(group!.charges.map((c) => [c.row.rowIndex, c.open])).toEqual([
      [1, false],
      [3, true],
    ]);
    expect(optionIds(group!)).toEqual([
      [["a", "b"], ["c"]],
      [["c"], ["a", "b"]],
    ]);
    expect(proposeCombinations([filled])).toEqual([]);
  });

  it("leaves refunds out", () => {
    const docs = [inv("a", 1000), inv("b", 2000)];
    const refund: ChargeEntry = {
      ...open(3, 3000, docs),
      transaction: { ...charge(3000), kind: "refund", amountCents: 3000 },
    };
    expect(proposeCombinations([refund])).toEqual([]);
  });

  it("leaves out an order with no invoices, only order summaries", () => {
    const summaries: OrderDocument[] = [
      { id: "order-summary", orderId: O1, kind: "order-summary", totalCents: null },
      { id: "order-summary", orderId: O2, kind: "order-summary", totalCents: null },
    ];
    const entry: ChargeEntry = {
      ...open(3, 3000, summaries, [O1, O2]),
      choice: { kind: "ambiguous-invoice", candidates: summaries },
    };
    expect(proposeCombinations([entry])).toEqual([]);
  });
});

describe("proposeCombinations: unreadable totals", () => {
  it("goes ahead without an invoice whose total is unreadable, and names it", () => {
    const docs = [inv("a", 1000), inv("b", 2615), inv("x", null)];
    const [group] = proposeCombinations([open(3, 3615, docs)]);
    expect(optionIds(group!)).toEqual([[["a", "b"]]]);
    expect(group!.unreadable.map((i) => i.id)).toEqual(["x"]);
    expect(group!.outcome.kind === "proposal" && group!.outcome.options[0]!.leftover).toEqual([]);
  });

  it("leaves the charge with a person when it can't be covered without the unreadable invoice", () => {
    const docs = [inv("a", 1000), inv("x", null)];
    const [group] = proposeCombinations([open(3, 3615, docs)]);
    expect(group!.outcome).toEqual({ kind: "none", chargedCents: 3615, invoicedCents: 1000 });
    expect(group!.unreadable.map((i) => i.id)).toEqual(["x"]);
  });

  it("counts an unreadable invoice toward the 10", () => {
    const docs = [...Array.from({ length: 10 }, (_, n) => inv(`i${n}`, 100 + n)), inv("x", null)];
    expect(proposeCombinations([open(3, 201, docs)])[0]!.outcome).toEqual({ kind: "too-many-invoices", invoices: 11 });
  });
});
