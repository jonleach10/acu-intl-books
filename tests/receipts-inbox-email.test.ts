import { describe, expect, it } from "vitest";
import { documentsOf, inboxName, parseMessage, printableHtml, uniqueInboxName, type GmailPart } from "../src/tools/receipts-inbox/email";

describe("uniqueInboxName", () => {
  it("keeps a name that is free", () => {
    expect(uniqueInboxName("Email 2026-08-26 Lieferix - Beleg.pdf", new Set(["other.pdf"]))).toBe("Email 2026-08-26 Lieferix - Beleg.pdf");
  });

  it("adds a space and the next free number before .pdf", () => {
    const taken = new Set(["a.pdf"]);
    expect(uniqueInboxName("a.pdf", taken)).toBe("a (2).pdf");
    taken.add("a (2).pdf");
    expect(uniqueInboxName("a.pdf", taken)).toBe("a (3).pdf");
  });

  it("does not change the set it is given", () => {
    const taken = new Set(["a.pdf"]);
    uniqueInboxName("a.pdf", taken);
    expect([...taken]).toEqual(["a.pdf"]);
  });

  it("adds the number at the end of a name with no .pdf", () => {
    expect(uniqueInboxName("a", new Set(["a"]))).toBe("a (2)");
  });
});

// Synthetic messages only. Gmail sends bodies base64url-encoded.
const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64url");
const headers = (over: Record<string, string> = {}) =>
  Object.entries({ From: "Netzmuster <rechnung@netzmuster.example>", To: "office@example.org", Subject: "Ihre Rechnung August", Date: "Wed, 26 Aug 2026 08:40:00 +0200", ...over }).map(
    ([name, value]) => ({ name, value }),
  );

const htmlPart: GmailPart = { mimeType: "text/html", body: { data: b64("<p>Betrag: 42,15 €</p>") } };
const textPart: GmailPart = { mimeType: "text/plain", body: { data: b64("Betrag: 42,15 EUR") } };
const pdfPart = (filename: string, attachmentId: string): GmailPart => ({ mimeType: "application/pdf", filename, body: { attachmentId, size: 1234 } });

describe("parseMessage", () => {
  it("reads the headers, prefers the HTML body, and lists PDF attachments in nested parts", () => {
    const payload: GmailPart = {
      mimeType: "multipart/mixed",
      headers: headers(),
      parts: [
        { mimeType: "multipart/alternative", parts: [textPart, htmlPart] },
        pdfPart("Rechnung_2026_08.pdf", "att-1"),
        { mimeType: "image/png", filename: "logo.png", body: { attachmentId: "att-2" } },
      ],
    };
    expect(parseMessage("m1", payload)).toEqual({
      id: "m1",
      from: "Netzmuster <rechnung@netzmuster.example>",
      to: "office@example.org",
      subject: "Ihre Rechnung August",
      date: { year: 2026, month: 8, day: 26 },
      dateText: "Wed, 26 Aug 2026 08:40:00 +0200",
      html: "<p>Betrag: 42,15 €</p>",
      text: "Betrag: 42,15 EUR",
      textPieces: [],
      pdfs: [{ filename: "Rechnung_2026_08.pdf", attachmentId: "att-1" }],
      pictures: [{ place: 1, filename: "logo.png", contentId: null, attachmentId: "att-2", data: null, size: null }],
      hasOtherAttachment: false,
    });
  });

  it("reads a text-only message with no parts, and a PDF whose type is octet-stream but named .pdf", () => {
    const plain = parseMessage("m2", { mimeType: "text/plain", headers: headers(), body: { data: b64("Schöne Grüße") } });
    expect(plain).toMatchObject({ html: null, text: "Schöne Grüße", pdfs: [] });

    const octet = parseMessage("m3", {
      mimeType: "multipart/mixed",
      headers: headers(),
      parts: [textPart, { mimeType: "application/octet-stream", filename: "Ticket.PDF", body: { attachmentId: "att-9" } }],
    });
    expect(octet.pdfs).toEqual([{ filename: "Ticket.PDF", attachmentId: "att-9" }]);
  });
});

describe("documentsOf and inboxName", () => {
  it("gives one document per PDF attachment, named for the sender, date and file", () => {
    const m = parseMessage("m1", { mimeType: "multipart/mixed", headers: headers(), parts: [htmlPart, pdfPart("Rechnung_2026_08.pdf", "a1"), pdfPart("AGB.pdf", "a2")] });
    const docs = documentsOf(m);
    expect(docs).toEqual([
      { part: 1, kind: "attachment", attachmentId: "a1", filename: "Rechnung_2026_08.pdf" },
      { part: 2, kind: "attachment", attachmentId: "a2", filename: "AGB.pdf" },
    ]);
    expect(inboxName(m, docs[0]!)).toBe("Email 2026-08-26 Netzmuster - Rechnung_2026_08.pdf");
  });

  it("prints the body when there is no PDF, named for the sender, date and subject", () => {
    const m = parseMessage("m2", { mimeType: "multipart/alternative", headers: headers({ From: "lieferix <info@lieferix.example>", Subject: "Order 12 / Bestellung 12" }), parts: [textPart, htmlPart] });
    const docs = documentsOf(m);
    expect(docs).toEqual([{ part: 1, kind: "body" }]);
    expect(inboxName(m, docs[0]!)).toBe("Email 2026-08-26 lieferix - Order 12 - Bestellung 12.pdf");
  });

  it("uses the address when the sender has no display name, and keeps names short", () => {
    const m = parseMessage("m3", { mimeType: "text/plain", headers: headers({ From: "noreply@flugmuster.example", Subject: "x".repeat(200) }), body: { data: b64("hi") } });
    const name = inboxName(m, documentsOf(m)[0]!);
    expect(name.startsWith("Email 2026-08-26 noreply@flugmuster.example - xxx")).toBe(true);
    expect(name.length).toBeLessThanOrEqual(120);
    expect(name.endsWith(".pdf")).toBe(true);
  });
});

describe("printableHtml", () => {
  it("puts From, To, Date and Subject above the email's HTML, escaped", () => {
    const m = parseMessage("m1", { mimeType: "text/html", headers: headers({ Subject: "Rechnung <August> & mehr" }), body: { data: b64("<p>Betrag</p>") } });
    const html = printableHtml(m);
    expect(html).toContain("Rechnung &lt;August&gt; &amp; mehr");
    expect(html).toContain("Netzmuster &lt;rechnung@netzmuster.example&gt;");
    expect(html).toContain("Wed, 26 Aug 2026 08:40:00 +0200");
    expect(html.indexOf("Rechnung &lt;August&gt;")).toBeLessThan(html.indexOf("<p>Betrag</p>"));
  });

  it("puts a text-only body in a pre block, escaped", () => {
    const m = parseMessage("m2", { mimeType: "text/plain", headers: headers(), body: { data: b64("Summe < 50 €") } });
    expect(printableHtml(m)).toContain("<pre>Summe &lt; 50 €</pre>");
  });
});
