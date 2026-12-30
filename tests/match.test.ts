import { describe, expect, it } from "vitest";
import type { CalendarDate } from "../src/shared/dates";
import type { AmazonTransaction } from "../src/tools/amazon-receipts/amazon/transactions";
import {
  chooseDocument,
  matchRows,
  shareEqualDocuments,
  sharedInvoiceGaps,
  summaryForLeftoverCharge,
  type DocumentChoice,
  type OrderDocument,
  type RowDecision,
  type SheetRow,
} from "../src/tools/amazon-receipts/match";

// Synthetic data only. Dates default to June 2026 unless a month is given.
function date(day: number, month = 6, year = 2026): CalendarDate {
  return { year, month, day };
}

let nextRowIndex = 0;

function sheetRow(o: Partial<SheetRow> & { day?: number; month?: number } = {}): SheetRow {
  const month = o.month ?? 6;
  return {
    tab: o.tab ?? `(${month}) Month 2026`,
    rowIndex: o.rowIndex ?? nextRowIndex++,
    tabYear: o.tabYear ?? 2026,
    tabMonth: o.tabMonth ?? month,
    date: o.date === undefined ? date(o.day ?? 8, month) : o.date,
    amountCents: o.amountCents ?? 8316,
    category: o.category ?? "House Items",
    hasReceipt: o.hasReceipt ?? false,
    orderId: o.orderId ?? null,
  };
}

function charge(o: Partial<AmazonTransaction> & { day?: number; month?: number; cents?: number } = {}): AmazonTransaction {
  return {
    date: o.date ?? date(o.day ?? 8, o.month ?? 6),
    amountCents: o.amountCents ?? -(o.cents ?? 8316),
    kind: o.kind ?? "charge",
    orderIds: o.orderIds ?? ["302-0000000-0000001"],
    descriptor: o.descriptor ?? "AMZN Mktp DE",
    paymentMethod: o.paymentMethod ?? "COMMERZBANK AG •••000",
  };
}

function refund(o: Partial<AmazonTransaction> & { day?: number; month?: number; cents?: number } = {}): AmazonTransaction {
  return charge({ ...o, kind: "refund", amountCents: o.amountCents ?? o.cents ?? 1235 });
}

function refundRow(o: Partial<SheetRow> & { day?: number; month?: number } = {}): SheetRow {
  return sheetRow({ category: "refund", amountCents: 1235, ...o });
}

function matchedTx(decision: RowDecision | undefined): AmazonTransaction | undefined {
  return decision?.status === "matched" ? decision.transaction : undefined;
}

describe("matchRows: window and exact match", () => {
  it("matches on the same day and at both edges of the window, but not 4 days before or 1 day after", () => {
    const cases: Array<[number, "matched" | "unmatched"]> = [
      [10, "matched"], // same day
      [7, "matched"], // 3 days before
      [6, "unmatched"], // 4 days before
      [11, "unmatched"], // 1 day after
    ];
    for (const [txDay, status] of cases) {
      const row = sheetRow({ day: 10 });
      const [decision] = matchRows([row], [charge({ day: txDay })], 3);
      expect(decision!.status, `transaction on day ${txDay}`).toBe(status);
    }
  });

  it("marks a single exact match as unique", () => {
    const t = charge({ day: 9 });
    const [decision] = matchRows([sheetRow({ day: 10 })], [t], 3);
    expect(decision).toMatchObject({ status: "matched", how: "unique" });
    expect(matchedTx(decision)).toBe(t);
  });

  it("does not match a different amount", () => {
    const [decision] = matchRows([sheetRow({ day: 10 })], [charge({ day: 10, cents: 8317 })], 3);
    expect(decision!.status).toBe("unmatched");
  });

  it("works across a month boundary", () => {
    const row = sheetRow({ day: 2, month: 7 });
    const [decision] = matchRows([row], [charge({ day: 30, month: 6 })], 3);
    expect(decision!.status).toBe("matched");
  });

  it("uses the window it is given", () => {
    const row = sheetRow({ day: 10 });
    const t = charge({ day: 5 });
    expect(matchRows([row], [t], 3)[0]!.status).toBe("unmatched");
    expect(matchRows([row], [t], 5)[0]!.status).toBe("matched");
  });
});

describe("matchRows: kind", () => {
  it("never lets a refund row take a charge, or a charge row take a refund", () => {
    const decisions = matchRows(
      [refundRow({ day: 10 }), sheetRow({ day: 10, amountCents: 1235 })],
      [charge({ day: 10, cents: 1235 })],
      3,
    );
    expect(decisions[0]!.status).toBe("unmatched");
    expect(decisions[1]!.status).toBe("matched");

    const other = matchRows([sheetRow({ day: 10, amountCents: 1235 })], [refund({ day: 10 })], 3);
    expect(other[0]!.status).toBe("unmatched");
  });

  it("treats the refund category case-insensitively and trimmed", () => {
    const [decision] = matchRows([refundRow({ day: 10, category: " Refund " })], [refund({ day: 9 })], 3);
    expect(decision!.status).toBe("matched");
  });
});

describe("matchRows: bad dates", () => {
  it("skips a null date and a date outside the tab's month, and they take no transactions", () => {
    const t = charge({ day: 8 });
    const rows = [
      sheetRow({ date: null }),
      sheetRow({ date: date(8, 5) }), // May date in a June tab
      sheetRow({ date: date(8, 6, 2025) }), // right month, wrong year
      sheetRow({ day: 8 }),
    ];
    const decisions = matchRows(rows, [t], 3);
    expect(decisions.map((d) => d.status)).toEqual(["skip", "skip", "skip", "matched"]);
    expect(decisions[0]).toMatchObject({ status: "skip", reason: "bad-date" });
    expect(matchedTx(decisions[3])).toBe(t);
  });

  it("lets a bad-date row not block a good row from a unique match", () => {
    const decisions = matchRows([sheetRow({ date: null }), sheetRow({ day: 8 })], [charge({ day: 8 })], 3);
    expect(decisions[1]).toMatchObject({ status: "matched", how: "unique" });
  });
});

describe("matchRows: filled rows", () => {
  it("lets a filled row keep its charge from an empty row with the same amount nearby", () => {
    const t1 = charge({ day: 9 });
    const t2 = charge({ day: 11 });
    const filled = sheetRow({ day: 10, hasReceipt: true }); // only t1 is 0-3 days before
    const empty = sheetRow({ day: 12 }); // t1 and t2 are both in reach
    const [f, e] = matchRows([empty, filled], [t1, t2], 3).reverse();
    expect(matchedTx(f)).toBe(t1);
    expect(matchedTx(e)).toBe(t2);
  });

  it("gives a decision to filled rows too", () => {
    const [decision] = matchRows([sheetRow({ day: 10, hasReceipt: true })], [charge({ day: 10 })], 3);
    expect(decision!.status).toBe("matched");
  });
});

describe("matchRows: unique pass", () => {
  it("cascades: A has only T1, B has T1 and T2, so A gets T1 and B gets T2", () => {
    const t1 = charge({ day: 6 });
    const t2 = charge({ day: 9 });
    const a = sheetRow({ day: 6 }); // only t1 (t2 is after it)
    const b = sheetRow({ day: 9 }); // t1 is 3 days before, t2 same day
    const decisions = matchRows([b, a], [t1, t2], 3);
    expect(decisions[0]).toMatchObject({ status: "matched", how: "unique" });
    expect(matchedTx(decisions[0])).toBe(t2);
    expect(decisions[1]).toMatchObject({ status: "matched", how: "unique" });
    expect(matchedTx(decisions[1])).toBe(t1);
  });

  it("does not assign when two rows both have the same single candidate", () => {
    const decisions = matchRows([sheetRow({ day: 8 }), sheetRow({ day: 8 })], [charge({ day: 8 })], 3);
    expect(decisions.map((d) => d.status)).toEqual(["ambiguous", "ambiguous"]);
  });
});

describe("matchRows: identical groups", () => {
  it("assigns four identical rows to four identical charges in date order", () => {
    const rows = [0, 1, 2, 3].map(() => sheetRow({ day: 8 }));
    const txs = [charge({ day: 8 }), charge({ day: 6 }), charge({ day: 7 }), charge({ day: 6 })];
    const decisions = matchRows(rows, txs, 3);
    expect(decisions.every((d) => d.status === "matched" && d.how === "identical-group")).toBe(true);
    // Transactions sorted by (date, input index): 6 (idx 1), 6 (idx 3), 7 (idx 2), 8 (idx 0).
    expect(decisions.map(matchedTx)).toEqual([txs[1], txs[3], txs[2], txs[0]]);
  });

  it("orders the rows of a group by date, then tab, then row index", () => {
    const txs = [charge({ day: 6 }), charge({ day: 7 }), charge({ day: 8 })];
    const late = sheetRow({ day: 9, rowIndex: 1 });
    const early = sheetRow({ day: 8, rowIndex: 5 });
    const earlySame = sheetRow({ day: 8, rowIndex: 2 });
    const decisions = matchRows([late, early, earlySame], txs, 3);
    expect(matchedTx(decisions[2])).toBe(txs[0]); // earliest row, lowest row index
    expect(matchedTx(decisions[1])).toBe(txs[1]);
    expect(matchedTx(decisions[0])).toBe(txs[2]);
  });

  it("marks a group with more rows than transactions ambiguous", () => {
    const rows = [sheetRow({ day: 8 }), sheetRow({ day: 8 }), sheetRow({ day: 8 })];
    const txs = [charge({ day: 8 }), charge({ day: 7 })];
    const decisions = matchRows(rows, txs, 3);
    expect(decisions.map((d) => d.status)).toEqual(["ambiguous", "ambiguous", "ambiguous"]);
    for (const d of decisions) {
      if (d.status === "ambiguous") expect(d.candidates).toHaveLength(2);
    }
  });

  it("does not assign a group when a row cannot reach every transaction", () => {
    // Rows on 8 and 11; transactions on 6 and 10. The row on 8 cannot take the one on 10.
    const rows = [sheetRow({ day: 8 }), sheetRow({ day: 11 })];
    const txs = [charge({ day: 6 }), charge({ day: 10 })];
    const decisions = matchRows(rows, txs, 3);
    // Row 8 has only the tx on 6, so it is unique; row 11 then gets the tx on 10.
    expect(decisions.map((d) => d.status)).toEqual(["matched", "matched"]);

    const rows2 = [sheetRow({ day: 8 }), sheetRow({ day: 9 }), sheetRow({ day: 11 })];
    const txs2 = [charge({ day: 6 }), charge({ day: 8 }), charge({ day: 10 })];
    // Row 8 reaches 6 and 8; row 9 reaches 6 and 8; row 11 reaches 8 and 10. Three and three, but not all-to-all.
    expect(matchRows(rows2, txs2, 3).map((d) => d.status)).toEqual(["ambiguous", "ambiguous", "ambiguous"]);
  });

  it("assigns identical charges on the same day in input order", () => {
    const group = [sheetRow({ day: 8 }), sheetRow({ day: 8 })];
    const tA = charge({ day: 8 });
    const tB = charge({ day: 8 });
    const decisions = matchRows(group, [tA, tB], 3);
    expect(decisions.map((d) => d.status)).toEqual(["matched", "matched"]);
    expect(matchedTx(decisions[0])).toBe(tA);
    expect(matchedTx(decisions[1])).toBe(tB);
  });
});

describe("matchRows: identical refunds", () => {
  it("matches two €12.35 refund rows on 16.06 to two identical refunds on 14.06", () => {
    const txs = [refund({ day: 14, month: 6 }), refund({ day: 14, month: 6 })];
    const rows = [refundRow({ day: 16, month: 6 }), refundRow({ day: 16, month: 6 })];
    const decisions = matchRows(rows, txs, 3);
    expect(decisions.every((d) => d.status === "matched" && d.how === "identical-group")).toBe(true);
    expect(matchedTx(decisions[0])).toBe(txs[0]);
    expect(matchedTx(decisions[1])).toBe(txs[1]);
  });

  it("matches four €4.44 refunds on 05.12.2025 to four rows", () => {
    const txs = Array.from({ length: 4 }, () => refund({ date: date(5, 12, 2025), cents: 444 }));
    const rows = Array.from({ length: 4 }, () =>
      sheetRow({ date: date(6, 12, 2025), tabYear: 2025, tabMonth: 12, category: "Refund", amountCents: 444 }),
    );
    const decisions = matchRows(rows, txs, 3);
    expect(decisions.every((d) => d.status === "matched")).toBe(true);
    expect(new Set(decisions.map(matchedTx)).size).toBe(4);
  });

  it("leaves a single €12.35 refund row against two identical refunds ambiguous", () => {
    const txs = [refund({ day: 14, month: 6 }), refund({ day: 14, month: 6 })];
    const [decision] = matchRows([refundRow({ day: 16, month: 6 })], txs, 3);
    expect(decision!.status).toBe("ambiguous");
    if (decision!.status === "ambiguous") expect(decision!.candidates).toEqual(txs);
  });
});

describe("matchRows: order ID and multi-order transactions", () => {
  it("narrows candidates to transactions that list the row's order ID", () => {
    const a = charge({ day: 8, orderIds: ["302-1111111-1111111"] });
    const b = charge({ day: 8, orderIds: ["302-2222222-2222222"] });
    const [decision] = matchRows([sheetRow({ day: 8, orderId: "302-2222222-2222222" })], [a, b], 3);
    expect(decision).toMatchObject({ status: "matched", how: "unique" });
    expect(matchedTx(decision)).toBe(b);
  });

  it("is unmatched when no transaction lists the order ID", () => {
    const [decision] = matchRows([sheetRow({ day: 8, orderId: "302-9999999-9999999" })], [charge({ day: 8 })], 3);
    expect(decision!.status).toBe("unmatched");
  });

  it("matches a transaction that lists several orders on amount like any other", () => {
    const t = charge({ day: 8, orderIds: ["302-1111111-1111111", "302-2222222-2222222"] });
    expect(matchedTx(matchRows([sheetRow({ day: 8 })], [t], 3)[0])).toBe(t);
    expect(matchedTx(matchRows([sheetRow({ day: 8, orderId: "302-2222222-2222222" })], [t], 3)[0])).toBe(t);
  });

  it("matches on the order ID outside the window: bank booking dates lag the charge", () => {
    const t = charge({ day: 1, orderIds: ["302-2222222-2222222"] });
    const [decision] = matchRows([sheetRow({ day: 8, orderId: "302-2222222-2222222" })], [t], 3);
    expect(decision).toMatchObject({ status: "matched", how: "unique" });
    expect(matchedTx(decision)).toBe(t);
  });

  it("still needs the amount to agree when matching on the order ID", () => {
    const t = charge({ day: 1, cents: 999, orderIds: ["302-2222222-2222222"] });
    const [decision] = matchRows([sheetRow({ day: 8, orderId: "302-2222222-2222222" })], [t], 3);
    expect(decision!.status).toBe("unmatched");
  });

  it("keeps the window for rows without an order ID", () => {
    const [decision] = matchRows([sheetRow({ day: 8 })], [charge({ day: 1 })], 3);
    expect(decision!.status).toBe("unmatched");
  });
});

describe("matchRows: output shape", () => {
  it("returns one decision per row in input order and does not change its inputs", () => {
    const rows = [sheetRow({ day: 8 }), sheetRow({ date: null }), sheetRow({ day: 20, amountCents: 5 }), sheetRow({ day: 9 })];
    const txs = [charge({ day: 8 }), charge({ day: 9 })];
    const rowsBefore = structuredClone(rows);
    const txsBefore = structuredClone(txs);
    const decisions = matchRows(rows, txs, 3);
    expect(decisions.map((d) => d.row)).toEqual(rows);
    decisions.forEach((d, i) => expect(d.row).toBe(rows[i]));
    expect(rows).toEqual(rowsBefore);
    expect(txs).toEqual(txsBefore);
  });
});

function doc(o: Partial<OrderDocument> & { id: string }): OrderDocument {
  return { orderId: "302-0000000-0000001", kind: "invoice", totalCents: null, ...o };
}

function choiceKind(c: DocumentChoice): string {
  if (c.kind === "combined") return `combined:${c.documents.map((d) => d.id).join("+")}`;
  return c.kind === "document" ? `document:${c.document.id}:${String(c.flag)}` : c.kind;
}

describe("chooseDocument: charges", () => {
  const t = charge({ cents: 3615 });

  it("takes the one invoice, whatever its total", () => {
    expect(choiceKind(chooseDocument(t, [doc({ id: "i1", totalCents: 999 })]))).toBe("document:i1:null");
    expect(choiceKind(chooseDocument(t, [doc({ id: "i1" })]))).toBe("document:i1:null");
  });

  it("with several invoices takes the one whose total equals the charge", () => {
    const docs = [doc({ id: "i1", totalCents: 100 }), doc({ id: "i2", totalCents: 3615 }), doc({ id: "i3", totalCents: null })];
    expect(choiceKind(chooseDocument(t, docs))).toBe("document:i2:null");
  });

  it("is ambiguous with several invoices when none or two totals equal the charge", () => {
    const none = [doc({ id: "i1", totalCents: 100 }), doc({ id: "i2", totalCents: 200 })];
    const two = [doc({ id: "i1", totalCents: 3615 }), doc({ id: "i2", totalCents: 3615 }), doc({ id: "i3", totalCents: 5 })];
    for (const docs of [none, two]) {
      const choice = chooseDocument(t, docs);
      expect(choice.kind).toBe("ambiguous-invoice");
      if (choice.kind === "ambiguous-invoice") expect(choice.candidates).toEqual(docs);
    }
  });

  it("is ambiguous with several invoices whose totals are all unknown", () => {
    expect(chooseDocument(t, [doc({ id: "i1" }), doc({ id: "i2" })]).kind).toBe("ambiguous-invoice");
  });

  describe("combined", () => {
    it("combines the invoices when their readable totals sum exactly to the charge, in id order", () => {
      const choice = chooseDocument(t, [doc({ id: "i2", totalCents: 2615 }), doc({ id: "i1", totalCents: 1000 })]);
      expect(choice.kind).toBe("combined");
      expect(choiceKind(choice)).toBe("combined:i1+i2");
    });

    it("combines three invoices", () => {
      const docs = [doc({ id: "c", totalCents: 615 }), doc({ id: "a", totalCents: 1000 }), doc({ id: "b", totalCents: 2000 })];
      expect(choiceKind(chooseDocument(t, docs))).toBe("combined:a+b+c");
    });

    it("prefers the one invoice that fits alone", () => {
      const docs = [doc({ id: "i1", totalCents: 3615 }), doc({ id: "i2", totalCents: 0 })];
      expect(choiceKind(chooseDocument(t, docs))).toBe("document:i1:null");
    });

    it("does not combine when one total is unreadable, even if the others sum to the charge", () => {
      const docs = [doc({ id: "i1", totalCents: 1000 }), doc({ id: "i2", totalCents: 2615 }), doc({ id: "i3", totalCents: null })];
      expect(chooseDocument(t, docs).kind).toBe("ambiguous-invoice");
    });

    it("stays ambiguous when no set of the invoices sums to the charge", () => {
      const docs = [doc({ id: "i1", totalCents: 100 }), doc({ id: "i2", totalCents: 200 }), doc({ id: "i3", totalCents: 300 })];
      expect(chooseDocument(t, docs).kind).toBe("ambiguous-invoice");
    });

    it("stays ambiguous when only a subset sums to the charge", () => {
      const docs = [doc({ id: "i1", totalCents: 1000 }), doc({ id: "i2", totalCents: 2615 }), doc({ id: "i3", totalCents: 500 })];
      expect(chooseDocument(t, docs).kind).toBe("ambiguous-invoice");
    });

    it("sorts by id across orders and keeps each document's order ID", () => {
      const a = doc({ id: "i1", orderId: "302-0000000-0000002", totalCents: 1000 });
      const b = doc({ id: "i2", orderId: "302-0000000-0000001", totalCents: 2615 });
      const choice = chooseDocument(charge({ cents: 3615, orderIds: [a.orderId, b.orderId] }), [b, a]);
      expect(choice.kind === "combined" && choice.documents).toEqual([a, b]);
    });

    it("does not combine for a refund that falls back to the invoices", () => {
      const refundTx = refund({ cents: 3615 });
      const docs = [doc({ id: "i1", totalCents: 1000 }), doc({ id: "i2", totalCents: 2615 })];
      expect(chooseDocument(refundTx, docs).kind).toBe("ambiguous-invoice");
    });
  });

  it("ignores credit notes and summaries while an invoice exists", () => {
    const docs = [doc({ id: "c1", kind: "credit-note", totalCents: 3615 }), doc({ id: "s1", kind: "order-summary" }), doc({ id: "i1" })];
    expect(choiceKind(chooseDocument(t, docs))).toBe("document:i1:null");
  });

  it("falls back to the order summary, flagged, when there is no invoice", () => {
    const docs = [doc({ id: "s1", kind: "order-summary" }), doc({ id: "c1", kind: "credit-note" })];
    expect(choiceKind(chooseDocument(t, docs))).toBe("document:s1:no-seller-invoice");
  });

  it("has no document when there is nothing usable", () => {
    expect(chooseDocument(t, []).kind).toBe("no-document");
    expect(chooseDocument(t, [doc({ id: "c1", kind: "credit-note" })]).kind).toBe("no-document");
  });
});

describe("chooseDocument: refunds", () => {
  const t = refund({ cents: 1235 });

  it("takes the credit note whose total equals the refund", () => {
    const docs = [doc({ id: "i1" }), doc({ id: "c1", kind: "credit-note", totalCents: 500 }), doc({ id: "c2", kind: "credit-note", totalCents: 1235 })];
    expect(choiceKind(chooseDocument(t, docs))).toBe("document:c2:null");
  });

  it("takes a lone credit note whose total is unreadable", () => {
    const docs = [doc({ id: "i1" }), doc({ id: "c1", kind: "credit-note", totalCents: null })];
    expect(choiceKind(chooseDocument(t, docs))).toBe("document:c1:null");
  });

  it("falls back to the original invoice, flagged, when no credit note fits", () => {
    expect(choiceKind(chooseDocument(t, [doc({ id: "i1" })]))).toBe("document:i1:refund-fallback");
    const wrongTotal = [doc({ id: "i1" }), doc({ id: "c1", kind: "credit-note", totalCents: 500 })];
    expect(choiceKind(chooseDocument(t, wrongTotal))).toBe("document:i1:refund-fallback");
  });

  it("keeps the charge rules in the fallback: several invoices pick by total, else ambiguous", () => {
    // The refund amount decides among the invoices, like a charge of the same size.
    const docs = [doc({ id: "i1", totalCents: 1235 }), doc({ id: "i2", totalCents: 2000 })];
    expect(choiceKind(chooseDocument(t, docs))).toBe("document:i1:refund-fallback");
    expect(chooseDocument(t, [doc({ id: "i1", totalCents: 1 }), doc({ id: "i2", totalCents: 2 })]).kind).toBe("ambiguous-invoice");
  });

  it("flags a summary used for a refund as refund-fallback", () => {
    expect(choiceKind(chooseDocument(t, [doc({ id: "s1", kind: "order-summary" })]))).toBe("document:s1:refund-fallback");
  });

  it("has no document when a refund has nothing at all", () => {
    expect(chooseDocument(t, []).kind).toBe("no-document");
  });
});

describe("chooseDocument: Prime and several orders", () => {
  it("returns prime by descriptor", () => {
    const t = charge({ descriptor: "AMZNPrime DE", orderIds: ["302-1111111-1111111"] });
    expect(chooseDocument(t, [doc({ id: "i1" })]).kind).toBe("prime");
  });

  it("returns prime when every order ID starts with D01-", () => {
    const t = charge({ orderIds: ["D01-1234567-1234567"] });
    expect(chooseDocument(t, []).kind).toBe("prime");
  });

  it("does not return prime when only some order IDs start with D01-", () => {
    const t = charge({ orderIds: ["D01-1234567-1234567", "302-1111111-1111111"] });
    expect(chooseDocument(t, [doc({ id: "i1" })]).kind).toBe("document");
  });

  it("picks across the invoices of all the transaction's orders", () => {
    const t = charge({ cents: 2500, orderIds: ["302-1111111-1111111", "302-2222222-2222222"] });
    const docs = [
      doc({ id: "i1", orderId: "302-1111111-1111111", totalCents: 1000 }),
      doc({ id: "i2", orderId: "302-2222222-2222222", totalCents: 2500 }),
    ];
    expect(choiceKind(chooseDocument(t, docs))).toBe("document:i2:null");
  });
});

describe("shareEqualDocuments", () => {
  const order = "306-2222222-2222222";
  const invoice = doc({ id: "inv", orderId: order, totalCents: 2470 });
  const note = (id: string, totalCents: number | null = 1235, orderId = order) =>
    doc({ id, orderId, kind: "credit-note", totalCents });

  function entry(row: SheetRow, transaction: AmazonTransaction, documents: OrderDocument[]) {
    return { row, transaction, documents, choice: chooseDocument(transaction, documents) };
  }

  function refundEntry(day: number, documents: OrderDocument[], o: { cents?: number; orderId?: string } = {}) {
    const orderIds = [o.orderId ?? order];
    const cents = o.cents ?? 1235;
    return entry(refundRow({ day, amountCents: cents, orderId: orderIds[0] }), refund({ day, cents, orderIds }), documents);
  }

  const picked = (entries: ReturnType<typeof entry>[]) => shareEqualDocuments(entries).map(choiceKind);

  it("gives two same-total credit notes out one per refund, by row order and credit note id", () => {
    const docs = [invoice, note("c2"), note("c1")];
    const late = refundEntry(9, docs);
    const early = refundEntry(7, docs);
    expect(picked([late, early])).toEqual(["document:c2:null", "document:c1:null"]);
    // Same result however the entries are listed.
    expect(picked([early, late])).toEqual(["document:c1:null", "document:c2:null"]);
  });

  it("breaks a tie on bank date by tab, then row index", () => {
    const docs = [invoice, note("c1"), note("c2")];
    const second = refundEntry(7, docs);
    const first = refundEntry(7, docs);
    second.row.rowIndex = 5;
    first.row.rowIndex = 2;
    expect(picked([second, first])).toEqual(["document:c2:null", "document:c1:null"]);
  });

  it("keeps the fallback for the whole group when there are more refunds than credit notes", () => {
    const docs = [invoice, note("c1"), note("c2")];
    const entries = [refundEntry(7, docs), refundEntry(8, docs), refundEntry(9, docs)];
    expect(picked(entries)).toEqual(Array(3).fill("document:inv:refund-fallback"));
  });

  it("keeps the fallback when there are fewer refunds than credit notes", () => {
    const docs = [invoice, note("c1"), note("c2")];
    expect(picked([refundEntry(7, docs)])).toEqual(["document:inv:refund-fallback"]);
    expect(picked([refundEntry(7, docs)])).toEqual([choiceKind(chooseDocument(refund({ cents: 1235 }), docs))]);
  });

  it("does not let refunds of different amounts interfere", () => {
    const docs = [invoice, note("c1"), note("c2"), note("c3", 500)];
    const entries = [refundEntry(7, docs), refundEntry(8, docs), refundEntry(9, docs, { cents: 500 })];
    expect(picked(entries)).toEqual(["document:c1:null", "document:c2:null", "document:c3:null"]);
  });

  it("does not share credit notes between orders", () => {
    const other = "306-9999999-9999999";
    const docsA = [invoice, note("a1"), note("a2")];
    const docsB = [doc({ id: "invB", orderId: other }), note("b1", 1235, other), note("b2", 1235, other)];
    const entries = [refundEntry(7, docsA), refundEntry(8, docsB, { orderId: other }), refundEntry(9, docsA), refundEntry(10, docsB, { orderId: other })];
    expect(picked(entries)).toEqual(["document:a1:null", "document:b1:null", "document:a2:null", "document:b2:null"]);
  });

  it("leaves a single refund of one order and a group of another alone", () => {
    const docs = [invoice, note("c1"), note("c2")];
    const lone = refundEntry(7, [invoice, note("c1")], { orderId: "306-0000000-0000000" });
    expect(picked([lone, refundEntry(8, docs), refundEntry(9, docs)])).toEqual([
      "document:c1:null",
      "document:c1:null",
      "document:c2:null",
    ]);
  });

  it("leaves charges, Prime and rows without a document unchanged", () => {
    const docs = [invoice, note("c1"), note("c2")];
    const chargeEntry = entry(sheetRow({ day: 7, amountCents: 1235 }), charge({ cents: 1235 }), docs);
    const primeEntry = entry(sheetRow({ day: 7 }), charge({ descriptor: "AMZNPrime DE" }), docs);
    const bare = entry(refundRow({ day: 7 }), refund({ day: 7 }), []);
    const entries = [chargeEntry, primeEntry, bare, refundEntry(8, docs), refundEntry(9, docs)];
    const result = shareEqualDocuments(entries);
    expect(result[0]).toBe(chargeEntry.choice);
    expect(result[1]).toBe(primeEntry.choice);
    expect(result[2]).toBe(bare.choice);
    expect(result.slice(3).map(choiceKind)).toEqual(["document:c1:null", "document:c2:null"]);
  });

  it("returns the original choice object for rows it does not change", () => {
    const docs = [invoice, note("c1")];
    const e = refundEntry(7, docs);
    expect(shareEqualDocuments([e])[0]).toBe(e.choice);
  });

  describe("charges", () => {
    const inv = (id: string, totalCents: number | null = 8316, orderId = order) => doc({ id, orderId, totalCents });
    function chargeEntry(day: number, documents: OrderDocument[], o: { cents?: number; orderId?: string } = {}) {
      const orderIds = [o.orderId ?? order];
      const cents = o.cents ?? 8316;
      return entry(sheetRow({ day, amountCents: cents, orderId: orderIds[0] }), charge({ day, cents, orderIds }), documents);
    }

    it("gives same-total invoices of one order out one per same-amount charge, by row order and invoice id", () => {
      const docs = [inv("i3"), inv("i1"), inv("i4"), inv("i2")];
      const entries = [chargeEntry(9, docs), chargeEntry(7, docs), chargeEntry(8, docs), chargeEntry(6, docs)];
      expect(entries.map((e) => e.choice.kind)).toEqual(Array(4).fill("ambiguous-invoice"));
      expect(picked(entries)).toEqual(["document:i4:null", "document:i2:null", "document:i3:null", "document:i1:null"]);
    });

    it("leaves the charges to a person when the counts differ", () => {
      const docs = [inv("i1"), inv("i2"), inv("i3")];
      expect(picked([chargeEntry(7, docs), chargeEntry(8, docs)])).toEqual(Array(2).fill("ambiguous-invoice"));
    });

    it("never shares invoices whose total differs from the charge", () => {
      const docs = [inv("i1", 5000), inv("i2", 5000)];
      expect(picked([chargeEntry(7, docs), chargeEntry(8, docs)])).toEqual(Array(2).fill("ambiguous-invoice"));
    });
  });
});

describe("summaryForLeftoverCharge", () => {
  // Five charges of one order, four with their own invoice, one (54.00) with none,
  // and a leftover 11.50 invoice that is part of it.
  const order = "306-3333333-3333333";
  const inv = (id: string, totalCents: number | null, orderId = order) => doc({ id, orderId, totalCents });
  const summary = (orderId = order) => doc({ id: "order-summary", orderId, kind: "order-summary" });
  const orderDocs = [inv("a", 1450), inv("b", 1450), inv("c", 2300), inv("d", 3800), inv("f", 1150), summary()];

  function entry(transaction: AmazonTransaction, documents: OrderDocument[]) {
    const row = sheetRow({ date: transaction.date, amountCents: Math.abs(transaction.amountCents), orderId: transaction.orderIds[0] ?? null });
    return { row, transaction, documents, choice: chooseDocument(transaction, documents) };
  }

  /** Charges and entries for the order; `skip` leaves a charge without a row. */
  function setup(o: { docs?: OrderDocument[]; extra?: AmazonTransaction[]; skip?: number[] } = {}) {
    const docs = o.docs ?? orderDocs;
    const transactions = [
      charge({ day: 3, month: 7, cents: 1450, orderIds: [order] }),
      charge({ day: 3, month: 7, cents: 1450, orderIds: [order] }),
      charge({ day: 8, month: 7, cents: 2300, orderIds: [order] }),
      charge({ day: 10, month: 7, cents: 3800, orderIds: [order] }),
      charge({ day: 10, month: 7, cents: 5400, orderIds: [order] }),
      ...(o.extra ?? []),
    ];
    const entries = transactions.filter((_, i) => !(o.skip ?? []).includes(i)).map((t) => entry(t, docs));
    const shared = shareEqualDocuments(entries);
    const withShared = entries.map((e, i) => ({ ...e, choice: shared[i]! }));
    return { transactions, entries: withShared };
  }

  const leftoverOf = (s: ReturnType<typeof setup>) => s.entries.find((e) => e.transaction.amountCents === -5400)!;
  const resultFor = (s: ReturnType<typeof setup>) => {
    const result = summaryForLeftoverCharge(s.entries, s.transactions);
    return result[s.entries.indexOf(leftoverOf(s))]!;
  };

  it("gives the one charge without an invoice the order summary, flagged, when every other charge has one", () => {
    const s = setup();
    expect(leftoverOf(s).choice.kind).toBe("ambiguous-invoice");
    expect(choiceKind(resultFor(s))).toBe("document:order-summary:no-seller-invoice");
  });

  it("returns the original choice object for every other row", () => {
    const s = setup();
    const result = summaryForLeftoverCharge(s.entries, s.transactions);
    s.entries.forEach((e, i) => {
      if (e !== leftoverOf(s)) expect(result[i]).toBe(e.choice);
    });
  });

  it("counts a combined set as an invoice", () => {
    // 40.00 has no single invoice, but the order's two invoices add up to it; 60.00 has none.
    const docs = [inv("a1", 3000), inv("a2", 1000), summary()];
    const transactions = [charge({ cents: 4000, orderIds: [order] }), charge({ cents: 6000, orderIds: [order] })];
    const entries = transactions.map((t) => entry(t, docs));
    expect(entries.map((e) => e.choice.kind)).toEqual(["combined", "ambiguous-invoice"]);
    expect(choiceKind(summaryForLeftoverCharge(entries, transactions)[1]!)).toBe("document:order-summary:no-seller-invoice");
  });

  it("leaves the charge to a person when another charge of the order has no row on the sheet", () => {
    const s = setup({ skip: [3] });
    expect(resultFor(s).kind).toBe("ambiguous-invoice");
  });

  it("leaves both to a person when two charges of the order have no invoice", () => {
    const s = setup({ extra: [charge({ day: 14, month: 7, cents: 870, orderIds: [order] })] });
    const result = summaryForLeftoverCharge(s.entries, s.transactions);
    expect(result.map((c) => c.kind).filter((k) => k !== "document")).toEqual(["ambiguous-invoice", "ambiguous-invoice"]);
  });

  it("leaves the charge to a person when the order lists no summary", () => {
    const s = setup({ docs: orderDocs.filter((d) => d.kind !== "order-summary") });
    expect(resultFor(s).kind).toBe("ambiguous-invoice");
  });

  it("does not count another charge that only has the order summary as having an invoice", () => {
    const transactions = [charge({ cents: 1000, orderIds: [order] }), charge({ cents: 2000, orderIds: [order] })];
    const entries = transactions.map((t) => entry(t, [inv("a", 1), inv("b", 2), summary()]));
    entries[0]!.choice = { kind: "document", document: summary(), flag: "no-seller-invoice" };
    expect(summaryForLeftoverCharge(entries, transactions)[1]!.kind).toBe("ambiguous-invoice");
  });

  it("ignores refunds of the order and charges of other orders", () => {
    const other = "306-9999999-9999999";
    const s = setup({
      extra: [refund({ day: 15, month: 7, cents: 1450, orderIds: [order] }), charge({ day: 6, month: 7, cents: 3970, orderIds: [other] })],
    });
    expect(choiceKind(resultFor(s))).toBe("document:order-summary:no-seller-invoice");
  });

  it("leaves a charge that covers several orders to a person", () => {
    const other = "306-9999999-9999999";
    const t = charge({ cents: 6000, orderIds: [order, other] });
    const e = entry(t, [inv("a", 1), inv("b", 2), summary(), summary(other)]);
    expect(summaryForLeftoverCharge([e], [t])[0]).toBe(e.choice);
  });

  it("leaves refunds that are ambiguous alone", () => {
    const t = refund({ cents: 6000, orderIds: [order] });
    const e = entry(t, [inv("a", 1), inv("b", 2), summary()]);
    expect(e.choice.kind).toBe("ambiguous-invoice");
    expect(summaryForLeftoverCharge([e], [t])[0]).toBe(e.choice);
  });
});

describe("sharedInvoiceGaps", () => {
  const invoice = doc({ id: "inv-11807", totalCents: 11_807 });

  function chosen(row: SheetRow, transaction: AmazonTransaction, document: OrderDocument = invoice) {
    return { row, transaction, choice: { kind: "document", document, flag: null } satisfies DocumentChoice };
  }

  it("reports a gap of 0 when the charges add up to the invoice total", () => {
    const r1 = sheetRow({ day: 11, month: 5, amountCents: 7450 });
    const r2 = sheetRow({ day: 12, month: 5, amountCents: 4357 });
    const result = sharedInvoiceGaps([
      chosen(r1, charge({ day: 11, month: 5, cents: 7450 })),
      chosen(r2, charge({ day: 12, month: 5, cents: 4357 })),
    ]);
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({ document: invoice, rows: [r1, r2], chargedCents: 11_807, gapCents: 0 });
  });

  it("reports a positive gap when a charge is still pending", () => {
    const result = sharedInvoiceGaps([
      chosen(sheetRow({ day: 11, month: 5 }), charge({ cents: 7450 })),
      chosen(sheetRow({ day: 12, month: 5 }), charge({ cents: 3000 })),
    ]);
    expect(result[0]).toMatchObject({ chargedCents: 10_450, gapCents: 1357 });
  });

  it("reports a null gap when the invoice total is unknown", () => {
    const unknown = doc({ id: "inv-x", totalCents: null });
    const result = sharedInvoiceGaps([
      chosen(sheetRow({ day: 11, month: 5 }), charge({ cents: 7450 }), unknown),
      chosen(sheetRow({ day: 12, month: 5 }), charge({ cents: 3000 }), unknown),
    ]);
    expect(result[0]).toMatchObject({ chargedCents: 10_450, gapCents: null });
  });

  it("ignores invoices used by one row and choices that are not documents", () => {
    const result = sharedInvoiceGaps([
      chosen(sheetRow({ day: 11, month: 5 }), charge({ cents: 7450 })),
      chosen(sheetRow({ day: 12, month: 5 }), charge({ cents: 3000 }), doc({ id: "other", totalCents: 3000 })),
      { row: sheetRow({ day: 13, month: 5 }), transaction: charge(), choice: { kind: "prime" } },
      { row: sheetRow({ day: 14, month: 5 }), transaction: charge(), choice: { kind: "no-document" } },
    ]);
    expect(result).toEqual([]);
  });

  it("keeps the order summaries of different orders apart, and still groups one invoice id", () => {
    const summary = (orderId: string) => doc({ id: "order-summary", kind: "order-summary", orderId, totalCents: 1000 });
    const a = summary("302-0000000-0000001");
    const b = summary("302-0000000-0000002");
    const apart = sharedInvoiceGaps([
      chosen(sheetRow({ day: 11, month: 5 }), charge({ cents: 500 }), a),
      chosen(sheetRow({ day: 12, month: 5 }), charge({ cents: 500 }), b),
    ]);
    expect(apart).toEqual([]);

    const same = sharedInvoiceGaps([
      chosen(sheetRow({ day: 11, month: 5 }), charge({ cents: 500 }), a),
      chosen(sheetRow({ day: 12, month: 5 }), charge({ cents: 500 }), a),
    ]);
    expect(same).toHaveLength(1);
  });

  it("sums refund amounts as absolute values and sorts groups by earliest row date", () => {
    const later = doc({ id: "later", totalCents: 1000 });
    const earlier = doc({ id: "earlier", totalCents: 1000 });
    const result = sharedInvoiceGaps([
      chosen(sheetRow({ day: 20, month: 5 }), charge({ cents: 550 }), later),
      chosen(sheetRow({ day: 21, month: 5 }), charge({ cents: 450 }), later),
      chosen(sheetRow({ day: 6, month: 5 }), refund({ cents: 350 }), earlier),
      chosen(sheetRow({ day: 7, month: 5 }), refund({ cents: 650 }), earlier),
    ]);
    expect(result.map((s) => s.document.id)).toEqual(["earlier", "later"]);
    expect(result[0]).toMatchObject({ chargedCents: 1000, gapCents: 0 });
  });
});
