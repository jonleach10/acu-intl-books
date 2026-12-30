import { describe, expect, it } from "vitest";
import { documentFileName, documentId, parseInvoiceList } from "../src/tools/amazon-receipts/amazon/orders";

// Synthetic links, in the shape the invoice popover lists them: invented order IDs and download uuids. The uuid
// in a download link changes on every visit, so it is not the document's id.
const summary = (orderId: string) => ({
  text: "Printable Order Summary",
  href: `/-/en/gp/css/summary/print.html?orderID=${orderId}&ref=ppx_yo2ov_dt_b_invoice`,
});
const download = (text: string, uuid: string) => ({ text, href: `/-/en/documents/download/${uuid}/invoice.pdf` });
const requestInvoice = (orderId: string) => ({
  text: "Request Invoice",
  href: `/-/en/gp/help/contact/contact.html?orderID=${orderId}&ref=ppx_yo2ov_dt_b_invoice`,
});

describe("parseInvoiceList", () => {
  it("lists the summary, the invoice and the credit note of a refunded order", () => {
    const id = "306-5550002-0000002";
    const links = [
      summary(id),
      download("Invoice", "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"),
      download("Credit note", "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"),
      requestInvoice(id),
    ];
    expect(parseInvoiceList(id, links)).toEqual([
      {
        orderId: id,
        kind: "order-summary",
        url: `https://www.amazon.de/-/en/gp/css/summary/print.html?orderID=${id}&ref=ppx_yo2ov_dt_b_invoice`,
      },
      {
        orderId: id,
        kind: "invoice",
        url: "https://www.amazon.de/-/en/documents/download/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/invoice.pdf",
      },
      {
        orderId: id,
        kind: "credit-note",
        url: "https://www.amazon.de/-/en/documents/download/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb/invoice.pdf",
      },
    ]);
  });

  it("lists every numbered invoice of an order with several sellers", () => {
    const id = "302-5550003-0000003";
    const links = [
      summary(id),
      download("Invoice 1", "cccccccc-cccc-4ccc-8ccc-cccccccccccc"),
      download("Invoice 2", "dddddddd-dddd-4ddd-8ddd-dddddddddddd"),
      download("Invoice 3", "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee"),
      download("Invoice 4", "ffffffff-ffff-4fff-8fff-ffffffffffff"),
      requestInvoice(id),
    ];
    const docs = parseInvoiceList(id, links);
    expect(docs.map((d) => d.kind)).toEqual(["order-summary", "invoice", "invoice", "invoice", "invoice"]);
    expect(docs[4]!.url).toContain("ffffffff-ffff-4fff-8fff-ffffffffffff");
  });

  it("reads numbered credit notes and ignores label spacing and case", () => {
    const docs = parseInvoiceList("306-5550002-0000002", [
      download(" Credit  Note 2 ", "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"),
      download("INVOICE", "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"),
    ]);
    expect(docs.map((d) => d.kind)).toEqual(["credit-note", "invoice"]);
  });

  // Synthetic: no snapshot yet of an order whose seller has not uploaded an invoice.
  it("returns only the summary when the seller has not uploaded an invoice", () => {
    const id = "302-0000000-0000001";
    expect(parseInvoiceList(id, [summary(id), requestInvoice(id)]).map((d) => d.kind)).toEqual(["order-summary"]);
  });

  it("rejects a document label it does not know instead of guessing", () => {
    expect(() => parseInvoiceList("306-5550002-0000002", [download("Proforma", "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb")])).toThrow(
      /Unknown invoice list entry/,
    );
  });

  it("rejects an invoice or credit note that is not a document download", () => {
    expect(() => parseInvoiceList("306-5550002-0000002", [{ text: "Invoice", href: "/-/en/somewhere/else" }])).toThrow(
      /not a document download/,
    );
  });

  it("rejects a summary for a different order", () => {
    expect(() => parseInvoiceList("306-5550002-0000002", [summary("302-5550004-0000004")])).toThrow(/different order/);
  });

  it("rejects the same link listed twice", () => {
    const link = download("Invoice", "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa");
    expect(() => parseInvoiceList("306-5550002-0000002", [link, link])).toThrow(/twice/);
  });
});

describe("documentId", () => {
  it("is the same for the same PDF bytes, whatever link they came from", () => {
    const pdf = Buffer.from("%PDF-1.4 credit note DEMO-1");
    expect(documentId("credit-note", pdf)).toBe(documentId("credit-note", Buffer.from(pdf)));
    expect(documentId("credit-note", pdf)).toMatch(/^[0-9a-f]{16}$/);
  });

  it("differs for different PDFs", () => {
    expect(documentId("invoice", Buffer.from("%PDF-1.4 a"))).not.toBe(documentId("invoice", Buffer.from("%PDF-1.4 b")));
  });

  it("is fixed for the summary, which is printed fresh on every run and is one per order", () => {
    expect(documentId("order-summary", Buffer.from("%PDF-1.4 printed at 16:20"))).toBe("order-summary");
  });
});

describe("documentFileName", () => {
  it("names a downloaded document by its kind and id", () => {
    expect(documentFileName({ kind: "credit-note", id: "c1c1c1c1c1c1c1c1" })).toBe("credit-note-c1c1c1c1c1c1c1c1.pdf");
    expect(documentFileName({ kind: "order-summary", id: "order-summary" })).toBe("order-summary.pdf");
  });
});
