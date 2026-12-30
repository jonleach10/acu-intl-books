import { describe, expect, it } from "vitest";
import {
  parseDisplayDate,
  parseEmbeddedTransactions,
  parseTransactionsResponse,
} from "../src/tools/amazon-receipts/amazon/transactions";

interface RowOptions {
  amount?: string;
  date?: string;
  orders?: string[];
  label?: "Charged" | "Refunded";
  type?: string;
  descriptor?: string;
  method?: string;
  prefix?: string;
  digits?: string;
}

function row(o: RowOptions = {}) {
  return {
    formattedAmount: o.amount ?? "-€21.36",
    formattedDate: o.date ?? "27 Mar 2026",
    orderData: (o.orders ?? ["306-5550005-0000005"]).map((id) => ({
      orderDisplayString: `Order #${id}`,
      orderDetailsUrl: `https://www.amazon.de/gp/css/summary/edit.html?orderID=${id}`,
    })),
    statementDescriptor: o.descriptor ?? "AMZN Mktp DE",
    statusInfo: {
      status: "Approved",
      label: o.label ?? "Charged",
      amountDetailsStatusType: o.type ?? (o.label === "Refunded" ? "Refund" : "Charge"),
    },
    paymentMethodDisplayStringData: {
      paymentMethodName: o.method ?? "COMMERZBANK AG",
      paymentMethodNumber: { prefix: o.prefix ?? "•••", lastDigits: o.digits ?? "000" },
    },
  };
}

function body(rows: unknown[], lastEvaluatedKey: string | null = null, responseCode = "success"): string {
  return JSON.stringify({
    type: "GetTransactions",
    responseCode,
    displayResponse: { transactionsList: rows, lastEvaluatedKey },
  });
}

describe("parseTransactionsResponse", () => {
  it("reads a charge as negative cents with its order, descriptor and card", () => {
    const { transactions } = parseTransactionsResponse(body([row()]));
    expect(transactions).toEqual([
      {
        date: { year: 2026, month: 3, day: 27 },
        amountCents: -2136,
        kind: "charge",
        orderIds: ["306-5550005-0000005"],
        descriptor: "AMZN Mktp DE",
        paymentMethod: "COMMERZBANK AG •••000",
      },
    ]);
  });

  it("reads a refund as positive cents", () => {
    const { transactions } = parseTransactionsResponse(
      body([row({ amount: "+€12.35", label: "Refunded", orders: ["306-5550002-0000002"], date: "14 Jun 2026" })]),
    );
    expect(transactions[0]).toMatchObject({ kind: "refund", amountCents: 1235, date: { year: 2026, month: 6, day: 14 } });
  });

  it("keeps identical rows as separate transactions", () => {
    const refund = row({ amount: "+€4.44", label: "Refunded", date: "12 May 2026" });
    expect(parseTransactionsResponse(body([refund, refund, refund])).transactions).toHaveLength(3);
  });

  it("reads amounts over a thousand that have no thousands separator", () => {
    const { transactions } = parseTransactionsResponse(body([row({ amount: "+€1234.56", label: "Refunded" })]));
    expect(transactions[0]!.amountCents).toBe(123_456);
  });

  it("reads a payment that covers several orders, and Prime and digital order IDs", () => {
    const { transactions } = parseTransactionsResponse(
      body([
        row({
          orders: ["028-5550007-0000007", "028-5550008-0000008", "028-5550009-0000009"],
          descriptor: "AMZ*Amazon.DE Payments",
          method: "MasterCard",
          prefix: "••••",
          digits: "0000",
        }),
        row({ orders: ["D01-5550001-0000001"], descriptor: "AMZNPrime DE" }),
      ]),
    );
    expect(transactions[0]!.orderIds).toHaveLength(3);
    expect(transactions[0]!.paymentMethod).toBe("MasterCard ••••0000");
    expect(transactions[1]!.orderIds).toEqual(["D01-5550001-0000001"]);
  });

  it("returns the key for the next page, and null on the last", () => {
    expect(parseTransactionsResponse(body([row()], "abc")).nextKey).toBe("abc");
    expect(parseTransactionsResponse(body([])).nextKey).toBeNull();
  });

  it("treats a missing key, as on Amazon's last page, as the end", () => {
    const last = JSON.stringify({ responseCode: "success", displayResponse: { transactionsList: [] } });
    expect(parseTransactionsResponse(last).nextKey).toBeNull();
  });

  it("rejects a response that did not succeed", () => {
    expect(() => parseTransactionsResponse(body([], null, "error"))).toThrow(/not a success/);
  });

  it("rejects a status it does not know instead of guessing", () => {
    expect(() => parseTransactionsResponse(body([row({ type: "Chargeback" })]))).toThrow(/unknown status/);
  });

  it("rejects a charge shown as a credit, or a refund shown as a debit", () => {
    expect(() => parseTransactionsResponse(body([row({ amount: "+€21.36" })]))).toThrow(/charge cannot be/);
    expect(() => parseTransactionsResponse(body([row({ amount: "-€21.36", label: "Refunded" })]))).toThrow(/refund cannot be/);
  });

  it("rejects an amount, order or row it cannot read", () => {
    expect(() => parseTransactionsResponse(body([row({ amount: "21,36 €" })]))).toThrow(/not an amount/);
    expect(() => parseTransactionsResponse(body([row({ orders: [] })]))).toThrow(/no order/);
    expect(() => parseTransactionsResponse(body(["nope"]))).toThrow(/object/);
  });
});

function nextData(rows: unknown[], hasMore: boolean, lastEvaluatedPageKey: string | null = "abc"): string {
  return JSON.stringify({
    props: {
      pageProps: {
        state: { transactionResponseState: { hasMore, lastEvaluatedPageKey, visibleTransactionResponse: { transactionList: rows } } },
      },
    },
  });
}

describe("parseEmbeddedTransactions", () => {
  it("reads the first page embedded in the transactions page", () => {
    const page = parseEmbeddedTransactions(nextData([row(), row({ amount: "+€12.35", label: "Refunded" })], true));
    expect(page.transactions.map((t) => t.kind)).toEqual(["charge", "refund"]);
    expect(page.nextKey).toBe("abc");
  });

  it("has no next page when hasMore is false, even with a key", () => {
    expect(parseEmbeddedTransactions(nextData([row()], false)).nextKey).toBeNull();
  });

  it("rejects page data without the transaction state", () => {
    expect(() => parseEmbeddedTransactions(JSON.stringify({ props: { pageProps: { state: {} } } }))).toThrow(
      /transactionResponseState/,
    );
  });
});

describe("parseDisplayDate", () => {
  it("reads Amazon's English dates, including Sept", () => {
    expect(parseDisplayDate("07 Feb 2026")).toEqual({ year: 2026, month: 2, day: 7 });
    expect(parseDisplayDate("17 Sept 2026")).toEqual({ year: 2026, month: 9, day: 17 });
    expect(parseDisplayDate("13 Nov 2025")).toEqual({ year: 2025, month: 11, day: 13 });
  });

  it("rejects other languages and impossible dates", () => {
    expect(() => parseDisplayDate("07 Februar 2026")).toThrow(/Not an Amazon transaction date/);
    expect(() => parseDisplayDate("31 Feb 2026")).toThrow(/Not an Amazon transaction date/);
    expect(() => parseDisplayDate("7.2.2026")).toThrow(/Not an Amazon transaction date/);
  });
});
