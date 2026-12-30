import { describe, expect, it } from "vitest";
import { primeReceiptLink } from "../src/tools/amazon-receipts/amazon/memberships";

describe("primeReceiptLink", () => {
  it("is the printable summary of the fee's D01- order, as an order summary", () => {
    expect(primeReceiptLink("D01-5550001-0000001")).toEqual({
      orderId: "D01-5550001-0000001",
      kind: "order-summary",
      url: "https://www.amazon.de/gp/css/summary/print.html?orderID=D01-5550001-0000001",
    });
  });

  it("rejects an order that is not a Prime or digital (D01-) order", () => {
    expect(() => primeReceiptLink("302-1234567-7654321")).toThrow(/Not a Prime/);
  });
});
