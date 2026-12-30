// A made-up Amazon recording in replay format version 1 (src/tools/amazon-receipts/replay-port.ts), as
// its recordingPort would save it: one transactions file, one orders file per order, and the
// documents' PDFs. The invoices are in the German layout the total reader knows, so each PDF shows the
// total its recording gives; credit notes read as no total, as the real reader leaves them.

import type { CalendarDate } from "../../shared/dates";
import type { DocumentItems } from "../../tools/amazon-receipts/invoices/items";
import { RECORDING_VERSION } from "../../tools/amazon-receipts/replay-port";
import { dmy, germanAmount } from "./bookings";
import { md5 } from "./documents";
import { A4, demoPdf } from "./pdf";

/** The bank statement descriptor and the card Amazon shows for a charge. */
const DESCRIPTOR = "AMZN Mktp DE";
const PAYMENT_METHOD = "Firmenkarte •••000";

export interface AmazonDoc {
  id: string;
  kind: "invoice" | "credit-note";
  number: string;
  seller: string;
  date: CalendarDate;
  /**
   * For an invoice, the items and the discount; its total is what they come to. An invoice without them shows no
   * amount, so its total can't be read. A credit note has `refund`.
   */
  items?: DocumentItems;
  refundCents?: number;
}

export interface AmazonOrder {
  orderId: string;
  documents: AmazonDoc[];
}

export interface AmazonTx {
  date: CalendarDate;
  /** Signed as the bank sees it: a charge negative, a refund positive. */
  amountCents: number;
  orderId: string;
}

/** The recording's files by path inside the recording folder. */
export async function amazonRecording(
  since: CalendarDate,
  transactions: readonly AmazonTx[],
  orders: readonly AmazonOrder[],
): Promise<Record<string, Uint8Array>> {
  const files: Record<string, Uint8Array> = {};
  const json = (name: string, body: object): void => {
    files[name] = new TextEncoder().encode(JSON.stringify({ version: RECORDING_VERSION, ...body }, null, 2));
  };

  json(`transactions-${isoDate(since)}.json`, {
    call: "collectTransactions",
    since,
    transactions: transactions.map((t) => ({
      date: t.date,
      amountCents: t.amountCents,
      kind: t.amountCents < 0 ? "charge" : "refund",
      orderIds: [t.orderId],
      descriptor: DESCRIPTOR,
      paymentMethod: PAYMENT_METHOD,
    })),
  });

  for (const order of orders) {
    const documents = [];
    for (const doc of order.documents) {
      const bytes = await documentPdf(order.orderId, doc);
      const file = `documents/${safe(order.orderId)}__${safe(doc.id)}.pdf`;
      files[file] = bytes;
      documents.push({
        id: doc.id,
        orderId: order.orderId,
        kind: doc.kind,
        totalCents: doc.items ? totalOf(doc.items) : null,
        md5: md5(bytes),
        items: doc.items ?? null,
        file,
      });
    }
    json(`orders-${safe(order.orderId)}.json`, { call: "loadOrderDocuments", orderId: order.orderId, documents });
  }
  return Object.fromEntries(Object.entries(files).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

export function totalOf(items: DocumentItems): number {
  return items.items.reduce((sum, i) => sum + i.grossCents, 0) - items.discountCents;
}

function documentPdf(orderId: string, doc: AmazonDoc): Promise<Uint8Array> {
  const head = [
    { text: doc.kind === "invoice" ? "Rechnung" : "Gutschrift", bold: true, size: 16 },
    { text: `Verkauft von ${doc.seller}` },
    { text: `Bestellnummer ${orderId}` },
    { text: `Datum ${dmy(doc.date)}` },
    { text: "" },
  ];
  if (doc.kind === "credit-note") {
    return demoPdf(`Gutschrift ${doc.number}`, [
      {
        size: A4,
        lines: [
          ...head,
          { text: `Gutschriftsnummer ${doc.number}` },
          { text: `Erstattet ${germanAmount(doc.refundCents!)} €`, bold: true },
        ],
      },
    ]);
  }
  const items = doc.items;
  if (!items) {
    return demoPdf(`Rechnung ${doc.number}`, [
      {
        size: A4,
        lines: [
          ...head,
          { text: `Rechnungsnummer ${doc.number}` },
          { text: "Der Betrag steht in der Versandbestätigung.", bold: true },
        ],
      },
    ]);
  }
  return demoPdf(`Rechnung ${doc.number}`, [
    {
      size: A4,
      lines: [
        ...head,
        { text: `Rechnungsnummer ${doc.number}` },
        { text: `Zahlbetrag ${germanAmount(totalOf(items))} €`, bold: true },
        { text: "" },
        ...items.items.map((i) => ({ text: `${i.quantity} x ${i.name}  ${germanAmount(i.grossCents)} €` })),
        ...(items.discountCents > 0 ? [{ text: `Aktionsrabatt  -${germanAmount(items.discountCents)} €` }] : []),
      ],
    },
  ]);
}

/** As replay-port.ts names files: anything but letters, digits and "-" becomes "_". */
function safe(text: string): string {
  return text.replace(/[^A-Za-z0-9-]/g, "_");
}

function isoDate({ year, month, day }: CalendarDate): string {
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}
