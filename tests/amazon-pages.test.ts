import { describe, expect, it } from "vitest";
import {
  AMAZON_ORIGIN,
  classifyAmazonUrl,
  invoicePopoverUrl,
  isOrderHistoryUrl,
  orderDetailsUrl,
  orderSummaryUrl,
  resolveSnapshotTarget,
  signInCookieStatus,
} from "../src/tools/amazon-receipts/amazon/pages";

describe("classifyAmazonUrl", () => {
  it("treats sign-in, 2FA and account-verification pages as signin", () => {
    expect(classifyAmazonUrl("https://www.amazon.de/ap/signin?openid.return_to=x")).toBe("signin");
    expect(classifyAmazonUrl("https://www.amazon.de/ap/mfa?arb=1")).toBe("signin");
    expect(classifyAmazonUrl("https://www.amazon.de/ap/cvf/request")).toBe("signin");
  });

  it("treats every /ap/ and /ax/ identity page as signin, including the claim flow after the email step", () => {
    expect(classifyAmazonUrl("https://www.amazon.de/ax/claim/auth?arb=1")).toBe("signin");
    expect(classifyAmazonUrl("https://www.amazon.de/ap/challenge")).toBe("signin");
    expect(classifyAmazonUrl("https://www.amazon.de/apps")).toBe("ok");
  });

  it("recognises the CAPTCHA page", () => {
    expect(classifyAmazonUrl("https://www.amazon.de/errors/validateCaptcha?amzn=x")).toBe("captcha");
  });

  it("accepts ordinary amazon.de pages", () => {
    expect(classifyAmazonUrl("https://www.amazon.de/gp/css/order-history")).toBe("ok");
    expect(classifyAmazonUrl("https://amazon.de/cpe/yourpayments/transactions")).toBe("ok");
  });

  it("calls other hosts foreign, including other Amazon stores", () => {
    expect(classifyAmazonUrl("https://www.amazon.com/gp/css/order-history")).toBe("foreign");
    expect(classifyAmazonUrl("https://evil.example/www.amazon.de/")).toBe("foreign");
    expect(classifyAmazonUrl("https://www.amazon.de.evil.example/")).toBe("foreign");
    expect(classifyAmazonUrl("about:blank")).toBe("foreign");
  });
});

describe("isOrderHistoryUrl", () => {
  it("matches the order history, old and new paths", () => {
    expect(isOrderHistoryUrl("https://www.amazon.de/gp/css/order-history?ref_=x")).toBe(true);
    expect(isOrderHistoryUrl("https://www.amazon.de/your-orders/orders")).toBe(true);
  });

  it("does not match other amazon.de pages or other hosts", () => {
    expect(isOrderHistoryUrl("https://www.amazon.de/")).toBe(false);
    expect(isOrderHistoryUrl("https://www.amazon.de/ax/claim/auth")).toBe(false);
    expect(isOrderHistoryUrl("https://www.amazon.com/gp/css/order-history")).toBe(false);
  });
});

describe("signInCookieStatus", () => {
  const cookie = (name: string, expires: number) => ({ name, domain: ".amazon.de", expires });

  it("is missing without the sign-in cookies", () => {
    expect(signInCookieStatus([cookie("session-id", 2e9), cookie("ubid-acbde", 2e9)])).toBe("missing");
  });

  it("is session-only when a sign-in cookie ends with the browser (expires -1)", () => {
    expect(signInCookieStatus([cookie("at-acbde", -1), cookie("x-acbde", 2e9)])).toBe("session-only");
  });

  it("is persistent when the sign-in cookies have an expiry date", () => {
    expect(signInCookieStatus([cookie("at-acbde", 2e9), cookie("x-acbde", 2e9)])).toBe("persistent");
  });

  it("ignores cookies from other domains", () => {
    expect(signInCookieStatus([{ name: "at-acbde", domain: ".example.com", expires: 2e9 }])).toBe("missing");
  });
});

describe("orderDetailsUrl", () => {
  it("builds the order details URL", () => {
    expect(orderDetailsUrl("302-1234567-7654321")).toBe(
      `${AMAZON_ORIGIN}/your-orders/order-details?orderID=302-1234567-7654321`,
    );
  });

  it("builds the invoice popover URL", () => {
    expect(invoicePopoverUrl("302-1234567-7654321")).toBe(
      `${AMAZON_ORIGIN}/your-orders/invoice/popover?orderId=302-1234567-7654321`,
    );
    expect(() => invoicePopoverUrl("nope")).toThrow(/order ID/);
  });

  it("rejects malformed order IDs", () => {
    expect(() => orderDetailsUrl("302-123-7654321")).toThrow(/order ID/);
    expect(() => orderDetailsUrl("302-1234567-7654321&x=1")).toThrow(/order ID/);
  });

  it("does not take Prime and digital (D01-) orders where only physical orders are known to work", () => {
    expect(() => orderDetailsUrl("D01-5550001-0000001")).toThrow(/order ID/);
    expect(() => invoicePopoverUrl("D01-5550001-0000001")).toThrow(/order ID/);
  });
});

describe("orderSummaryUrl", () => {
  it("builds the printable order summary URL for physical and D01- orders", () => {
    expect(orderSummaryUrl("302-1234567-7654321")).toBe(
      `${AMAZON_ORIGIN}/gp/css/summary/print.html?orderID=302-1234567-7654321`,
    );
    expect(orderSummaryUrl("D01-5550001-0000001")).toBe(
      `${AMAZON_ORIGIN}/gp/css/summary/print.html?orderID=D01-5550001-0000001`,
    );
  });

  it("rejects malformed order IDs", () => {
    expect(() => orderSummaryUrl("D02-5550001-0000001")).toThrow(/order ID/);
    expect(() => orderSummaryUrl("D01-5550001-0000001&x=1")).toThrow(/order ID/);
  });
});

describe("resolveSnapshotTarget", () => {
  it("resolves the page aliases", () => {
    expect(resolveSnapshotTarget("transactions")).toEqual({
      url: `${AMAZON_ORIGIN}/cpe/yourpayments/transactions`,
      name: "transactions",
    });
    expect(resolveSnapshotTarget("orders")).toEqual({ url: `${AMAZON_ORIGIN}/gp/css/order-history`, name: "orders" });
    expect(resolveSnapshotTarget("order:302-1234567-7654321")).toEqual({
      url: orderDetailsUrl("302-1234567-7654321"),
      name: "order-302-1234567-7654321",
    });
    expect(resolveSnapshotTarget("invoice:302-1234567-7654321")).toEqual({
      url: invoicePopoverUrl("302-1234567-7654321"),
      name: "invoice-302-1234567-7654321",
    });
  });

  it("accepts a full amazon.de URL and slugs its path for the name", () => {
    expect(resolveSnapshotTarget("https://www.amazon.de/gp/primecentral?ref_=x")).toEqual({
      url: "https://www.amazon.de/gp/primecentral?ref_=x",
      name: "gp-primecentral",
    });
  });

  it("refuses anything off amazon.de", () => {
    expect(() => resolveSnapshotTarget("https://www.amazon.com/gp/css/order-history")).toThrow(/amazon\.de/);
    expect(() => resolveSnapshotTarget("somewhere")).toThrow(/amazon\.de/);
  });
});
