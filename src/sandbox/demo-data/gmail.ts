// Demo emails in the shape of a Gmail `users.messages.get` payload (format "full"), as pull-email reads
// them: one invoice with a PDF attachment, and one ticket confirmation with no attachment, which
// pull-email prints. Every address is under .example, which no real mail domain uses.

import { formatMoney } from "../../shared/money";
import { type GmailPart, documentsOf, inboxName, parseMessage } from "../../tools/receipts-inbox/email";
import type { RawReading } from "../../tools/receipts-inbox/manifest";
import { type Vendor, germanAmount } from "./bookings";
import { A4, demoPdf } from "./pdf";
import type { DemoDocument, DemoGmail, DemoMessage } from "./types";

const TO = "Admin <finance@books-demo.example>";

/** What an invoice prints. */
export interface InvoicePaper {
  vendor: Vendor;
  number: string;
  /** DD.MM.YYYY. */
  date: string;
  cents: number;
  line: string;
  /** Lines at the foot, such as the vendor's bank details. */
  foot?: string[];
}

/** An invoice that comes by email, with its Date header as Gmail gives it. */
export interface Invoice extends InvoicePaper {
  dateHeader: string;
  sender: string;
}

export interface Ticket {
  vendor: Vendor;
  date: string;
  dateHeader: string;
  cents: number;
  route: string;
  sender: string;
}

export async function demoGmail(
  label: string,
  invoice: Invoice,
  ticket: Ticket,
): Promise<{ gmail: DemoGmail; documents: DemoDocument[] }> {
  const pdf = await invoicePdf(invoice);
  const messages: DemoMessage[] = [
    {
      id: "demo-msg-0001",
      payload: {
        mimeType: "multipart/mixed",
        headers: headers(invoice.sender, `Ihre Rechnung ${invoice.number}`, invoice.dateHeader),
        parts: [
          html(
            `<p>Guten Tag,</p><p>anbei Ihre Rechnung ${invoice.number}. Der Betrag wird per Lastschrift eingezogen.</p>`,
          ),
          {
            mimeType: "application/pdf",
            filename: `Rechnung ${invoice.number}.pdf`,
            body: { attachmentId: "att-0001", size: pdf.length },
          },
        ],
      },
      attachments: { "att-0001": pdf },
    },
    {
      id: "demo-msg-0002",
      payload: {
        mimeType: "multipart/alternative",
        headers: headers(ticket.sender, `Ihre Fahrkarte ${ticket.route}`, ticket.dateHeader),
        parts: [
          {
            mimeType: "text/plain",
            body: {
              data: base64url(
                `Ihre Fahrkarte ${ticket.route}, ${ticket.date}. Preis ${germanAmount(ticket.cents)} EUR, bezahlt mit Karte.`,
              ),
            },
          },
          html(
            `<h1>${ticket.vendor.name}</h1><p>Ihre Fahrkarte ${ticket.route}</p><p>Reisedatum ${ticket.date}</p>` +
              `<p>Preis: ${germanAmount(ticket.cents)} EUR, bezahlt mit Karte</p><p>Demo data, made up for the ACU Int'l Books sandbox.</p>`,
          ),
        ],
      },
      attachments: {},
    },
  ];

  const readings: Record<string, RawReading> = {
    "demo-msg-0001": invoiceReading(invoice),
    "demo-msg-0002": {
      vendor: ticket.vendor.name,
      amount: formatMoney(ticket.cents),
      date: ticket.date,
      kind: "receipt",
      paidBy: "card",
    },
  };
  const documents = messages.flatMap((m) => {
    const message = parseMessage(m.id, m.payload);
    return documentsOf(message).map((doc): DemoDocument => ({
      name: inboxName(message, doc),
      source: "email",
      reading: readings[m.id]!,
      email: { messageId: m.id, part: doc.part },
    }));
  });
  return { gmail: { label, messages }, documents };
}

/** What a careful reader takes off an invoice paid by direct debit. */
export function invoiceReading(i: InvoicePaper): RawReading {
  return { vendor: i.vendor.name, amount: formatMoney(i.cents), date: i.date, kind: "invoice", paidBy: "transfer" };
}

export function invoicePdf(i: InvoicePaper): Promise<Uint8Array> {
  return demoPdf(`Rechnung ${i.number}`, [
    {
      size: A4,
      lines: [
        { text: `${i.vendor.name} GmbH`, bold: true, size: 16 },
        { text: `${i.vendor.street}, Musterstadt` },
        { text: "" },
        { text: `Rechnung ${i.number}`, bold: true, size: 13 },
        { text: `Rechnungsdatum ${i.date}` },
        { text: "" },
        { text: `${i.line}  ${germanAmount(i.cents)} €` },
        { text: `Gesamtbetrag  ${germanAmount(i.cents)} €`, bold: true },
        { text: "" },
        { text: "Der Betrag wird per Lastschrift von Ihrem Konto eingezogen." },
        ...(i.foot ?? []).map((text) => ({ text })),
      ],
    },
  ]);
}

function headers(from: string, subject: string, date: string): GmailPart["headers"] {
  return [
    { name: "From", value: from },
    { name: "To", value: TO },
    { name: "Subject", value: subject },
    { name: "Date", value: date },
  ];
}

function html(body: string): GmailPart {
  return { mimeType: "text/html", body: { data: base64url(`<!doctype html><meta charset="utf-8">${body}`) } };
}

function base64url(text: string): string {
  return Buffer.from(text, "utf8").toString("base64url");
}
