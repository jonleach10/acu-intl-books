// Paper receipts and labelled records: the PDF, its checksum and what the fake reader answers for it.

import { createHash } from "node:crypto";
import { type CalendarDate, formatDate } from "../../shared/dates";
import { formatMoney } from "../../shared/money";
import { receiptBaseName } from "../../tools/amazon-receipts/naming";
import type { RawReading } from "../../tools/receipts-inbox/manifest";
import { buildRecordPdf, parseRecordSpec, type RecordProgram } from "../../tools/receipts-inbox/record";
import { type Vendor, dmy, germanAmount } from "./bookings";
import { type PdfPage, TILL, demoPdf, withFixedDates } from "./pdf";
import type { DemoRecord } from "./types";

/** A payment a till receipt shows. */
export interface Purchase {
  vendor: Vendor;
  date: CalendarDate;
  /** HH:MM:SS. */
  time: string;
  /** Positive. */
  cents: number;
  paidBy: "card" | "cash" | "transfer";
  /** The receipt prints its amount in whole euros, "45,-". The cents must be none. */
  wholeEuros?: true;
  /** The card's last four digits, when the receipt shows them. */
  card?: string;
}

export function md5(bytes: Uint8Array): string {
  return createHash("md5").update(bytes).digest("hex");
}

/** What a careful reader takes off the receipt. */
export function readingOf(p: Purchase): RawReading {
  return {
    vendor: p.vendor.name,
    amount: formatMoney(p.cents),
    date: formatDate(p.date),
    kind: "receipt",
    paidBy: p.paidBy,
    ...(p.card ? { card: p.card } : {}),
  };
}

/** The amount as the receipt prints it: "24,50", or "45,-". */
function printed(p: Purchase): string {
  return p.wholeEuros ? germanAmount(p.cents).replace(/,00$/, ",-") : germanAmount(p.cents);
}

/** One till receipt page. A faint one is printed too pale to read. */
export function tillPage(p: Purchase, faint = false): PdfPage {
  return {
    size: TILL,
    faint,
    lines: [
      { text: p.vendor.name, bold: true, size: 11 },
      { text: `${p.vendor.street}, Musterstadt` },
      { text: "" },
      { text: `${dmy(p.date)}  ${p.time.slice(0, 5)}` },
      { text: `Einkauf  ${printed(p)} EUR` },
      { text: `SUMME EUR  ${printed(p)}`, bold: true },
      {
        text:
          p.paidBy === "cash"
            ? "Bar"
            : p.paidBy === "transfer"
              ? "Bezahlt per Überweisung"
              : `Kartenzahlung${p.card ? `  Karte **** ${p.card}` : ""}`,
      },
      { text: "" },
      { text: "Vielen Dank für Ihren Einkauf" },
    ],
  };
}

export function tillReceipt(p: Purchase, faint = false): Promise<Uint8Array> {
  return demoPdf(`Receipt ${p.vendor.name} ${dmy(p.date)}`, [tillPage(p, faint)]);
}

/**
 * A cash payment with no vendor receipt, recorded with the real record builder, so its cover says the
 * program prepared it and that the vendor issued no document. The reading is what `record` stores.
 */
export async function cashRecord(
  spec: Record<string, unknown>,
  today: CalendarDate,
  program: RecordProgram,
): Promise<{ record: DemoRecord; reading: RawReading }> {
  const parsed = parseRecordSpec(spec);
  const bytes = await withFixedDates(await buildRecordPdf(parsed, [], today, program));
  const name = receiptBaseName(parsed.vendor, parsed.amountCents, parsed.date);
  return {
    record: { name, spec, bytes, md5: md5(bytes) },
    reading: {
      vendor: parsed.vendor,
      amount: formatMoney(parsed.amountCents),
      date: formatDate(parsed.date),
      kind: "receipt",
      paidBy: parsed.paidBy,
    },
  };
}
