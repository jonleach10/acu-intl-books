// Free reading: a sure reading in the manifest's reading shape, unchanged (so the manifest
// format, door 5, is untouched). Pure. Its note is a fixed phrase saying where the text came from, never text
// from the scan; only a person opening the manifest reads it.

import { formatDate } from "../../dates";
import { formatMoney } from "../../money";
import type { RawReading } from "../../../tools/receipts-inbox/manifest";
import type { SureReading } from "./judge";

/** Where the scan's text came from: its own text layer, or Drive's OCR. */
export type TextSource = "text-layer" | "ocr";

export const FREE_READING_NOTES: Record<TextSource, string> = {
  "text-layer": "Read from its own text",
  ocr: "Read from Drive's OCR text",
};

export function toRawReading(reading: SureReading, source: TextSource): RawReading {
  return {
    vendor: reading.vendor,
    amount: formatMoney(reading.amountCents),
    date: formatDate(reading.date),
    kind: "receipt",
    paidBy: "card",
    ...(reading.card !== null ? { card: reading.card } : {}),
    note: FREE_READING_NOTES[source],
  };
}
