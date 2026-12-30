// Reads the gross total off a downloaded invoice, credit note or order summary.
//
// Three layouts are known:
// - Amazon's invoice layout, used by Amazon and most marketplace sellers. Each invoice's header
//   box has "Rechnungsnummer <no>" then "Zahlbetrag <amount> €", what was charged after any
//   "Finanziert von Amazon" share. One PDF can bundle several invoices of one payment, so the
//   total is the sum over its invoices. Zwischensumme and Gesamtpreis are not what was charged.
//   A seller's receipt (Quittung) has the same box with "Quittungsnummer" and is counted the same.
//   The box also names its seller ("Verkauft von <seller>"). An order from a seller abroad bundles the
//   goods (sold by the seller abroad) with the import fee ("Einfuhrgebühren", sold by Amazon EU) under
//   one invoice number: two amounts, each from its own named seller, so both count. One number with
//   two amounts and no two distinct named sellers is still unreadable.
// - A seller's own layout: "Endsumme EUR 20.00", which extracts reversed as
//   "20.00EUREndsumme".
// - Amazon's printable order summary (English): "Total for this Order: €11.90" for Prime,
//   "Grand Total:" for a physical order.
// Anything else returns null and the matcher decides.

import { extractText } from "unpdf";
import { tryParseMoney } from "../../../shared/money";

export const AMAZON_INVOICE =
  /(?:Rechnungs|Quittungs)nummer\s+(\S+)\s*\n\s*Zahlbetrag\s+(-?\d{1,3}(?:\.\d{3})*,\d{2})\s*€/g;
// The header box's seller, on one line. The address block's "Verkauft von" has the seller on the next line.
const SELLER = /Verkauft von[ \t]+([^\n]*\S)/g;
const ENDSUMME = /(\d+\.\d{2})\s*EUR\s*Endsumme|Endsumme\s*EUR\s*(\d+\.\d{2})/g;
const ORDER_SUMMARY = /(?:Total for this Order|Grand Total):\s*(€[\d,]+\.\d{2})/g;

/** The PDF's total in cents, or null when it cannot be read. */
export async function readDocumentTotal(pdf: Uint8Array): Promise<number | null> {
  // pdf.js may detach the buffer it is given, so pass a copy and leave the caller's intact.
  const { text } = await extractText(new Uint8Array(pdf), { mergePages: false });
  return parseDocumentTotal(text);
}

/** The total from the PDF's text, one string per page. */
export function parseDocumentTotal(pages: readonly string[]): number | null {
  const text = pages.join("\n");

  // Each invoice box: its number, its amount, and the seller named in the box above it, after the box before.
  const boxes = new Map<string, { seller: string | null; cents: number | null }[]>();
  let from = 0;
  for (const match of text.matchAll(AMAZON_INVOICE)) {
    const [, number, amount] = match;
    const sellers = [...text.slice(from, match.index).matchAll(SELLER)];
    const seller = sellers.at(-1)?.[1]!.trim() ?? null;
    from = match.index + match[0].length;
    const seen = boxes.get(number!) ?? [];
    seen.push({ seller, cents: germanMoney(amount!) });
    boxes.set(number!, seen);
  }
  if (boxes.size > 0) {
    let sum = 0;
    for (const seen of boxes.values()) {
      const cents = invoiceTotal(seen);
      if (cents === null) return null;
      sum += cents;
    }
    return sum;
  }

  return (
    single([...text.matchAll(ENDSUMME)].map((m) => tryParseMoney(m[1] ?? m[2]!))) ??
    single([...text.matchAll(ORDER_SUMMARY)].map((m) => tryParseMoney(m[1]!)))
  );
}

/**
 * One invoice number's total from its boxes. Boxes that all show one amount are the same invoice seen again:
 * counted once, whatever sellers they name, as before. (Goods equal to their import fee would read as half the
 * charge, which no single charge equals unless one is exactly that half, so it goes to a person.) Different
 * amounts count only when each comes from its own named seller, the goods and the import fee of one order:
 * then each seller's amount once. Anything else, or an unreadable amount, is null.
 */
function invoiceTotal(boxes: readonly { seller: string | null; cents: number | null }[]): number | null {
  if (boxes.some((b) => b.cents === null)) return null;
  const amounts = new Set(boxes.map((b) => b.cents!));
  if (amounts.size === 1) return [...amounts][0]!;

  const bySeller = new Map<string, number>();
  for (const { seller, cents } of boxes) {
    if (seller === null) return null;
    const seen = bySeller.get(seller);
    if (seen !== undefined && seen !== cents) return null;
    bySeller.set(seller, cents!);
  }
  const perSeller = [...bySeller.values()];
  // Three or more sellers, two of them with one amount: those two can't be told from one box seen twice.
  if (new Set(perSeller).size !== perSeller.length) return null;
  return perSeller.reduce((sum, c) => sum + c, 0);
}

/** "1.234,56" → cents. */
export function germanMoney(amount: string): number | null {
  return tryParseMoney(amount.replaceAll(".", "").replace(",", "."));
}

/** The one value all matches agree on; null for none, a disagreement or an unreadable amount. */
function single(values: readonly (number | null)[]): number | null {
  const distinct = new Set(values);
  return distinct.size === 1 ? [...distinct][0]! : null;
}
