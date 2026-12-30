// Reads the item lines off a downloaded Amazon document, shares its discount over the items, and
// writes the short items note for the Details cell. Pure: text in, values out.
//
// Two layouts are read, the ones parse.ts reads a total from:
// - Amazon's German invoice. After the header "Bestellinformationen … Zwischensumme (inkl. USt.)" each item
//   is its name over one or more lines, an "ASIN: …" line, and a row
//   "<qty> <net unit> € <VAT>% <gross unit> € <gross line> €". Then fee rows "<label> <net> € <gross> € <gross> €":
//   "Versandkosten" (an item when not 0,00), "Aktionsrabatt" (a discount, negative), and a row
//   "Finanziert von Amazon -1,00 €" (the share Amazon paid, also a discount; on some invoices it follows the
//   VAT box, even on the next page). One PDF can bundle several invoices; each starts on its own page
//   ("Rechnungsnummer <no>" / "Zahlbetrag <amount> €"), and a second page of the same invoice repeats only the
//   number. Zahlbetrag is gross items plus shipping minus discounts. A seller's receipt (Quittung) has a table
//   "Beschreibung Menge Zwischensumme" with rows "<qty> <line> €" and "<label> <amount> €"; the name of an item
//   can also end on the same line as its row, and the VAT can carry a footnote "7% (1)".
// - The printable order summary (English): the totals block, then per item an optional quantity line, the
//   name, "Sold by: …", some notes, and the unit price "€10.00" (times the quantity). "Promotion Applied: -€5.00"
//   is the discount; "Postage & Packing" is an item when not €0.00.
// The gross of an item is its line total, so the discount is shared over those. Anything else, or any document
// whose items minus discount differ from the total parseDocumentTotal reads, returns null: no wrong items.
// Not read (null): credit notes (parseDocumentTotal cannot read their total), the sellers' own layouts, with
// "Endsumme" or "Rechnungsbetrag", and summaries whose item prices include import charges.

import { formatMoney, tryParseMoney } from "../../../shared/money";
import { AMAZON_INVOICE, germanMoney, parseDocumentTotal } from "./parse";
import { extractText } from "unpdf";

export interface DocumentItem {
  name: string;
  quantity: number;
  /** The line total including VAT, before any discount. */
  grossCents: number;
}

export interface DocumentItems {
  items: DocumentItem[];
  /** Everything taken off the items: promotions and the share Amazon financed. Items minus this is the total. */
  discountCents: number;
}

export interface ChargeItem extends DocumentItem {
  /** This item's share of the document's discount (splitDiscount). */
  discountShareCents: number;
}

const M = String.raw`-?\d{1,3}(?:\.\d{3})*,\d{2}`;
// Full table: "<qty> <net> € <VAT>% [(<footnote>)] <gross unit> € <gross line> €". The last line of a name
// can come first on the same line, so a prefix is allowed.
const ITEM_ROW = new RegExp(String.raw`^(?:(.+?)\s+)?(\d+) ${M} € \d+(?:,\d+)? ?%(?: \(\d+\))? ${M} € (${M}) €$`);
// Receipt table ("Beschreibung Menge Zwischensumme"): "<qty> <line> €".
const RECEIPT_ITEM_ROW = new RegExp(String.raw`^(\d+) (${M}) €$`);
// A fee or discount row: a label of words only, then three amounts (full table) or one (receipt table).
const FEE_ROW = new RegExp(String.raw`^([A-Za-zäöüÄÖÜß\- ]+?)(?: ${M} €){0,2} (${M}) €$`);
const FUNDED_ROW = new RegExp(String.raw`^Finanziert von Amazon (${M}) €$`);
const DISCOUNT_LABEL = /rabatt|promotion|gutschein/i;
const NOTE_LINE = /^(?:ASIN|SKU): /;

/** The PDF's items, or null when the layout is unknown or the items do not add up to the total. */
export async function readDocumentItems(pdf: Uint8Array): Promise<DocumentItems | null> {
  const { text } = await extractText(new Uint8Array(pdf), { mergePages: false });
  return parseDocumentItems(text);
}

/** The items from the PDF's text, one string per page. */
export function parseDocumentItems(pages: readonly string[]): DocumentItems | null {
  const total = parseDocumentTotal(pages);
  if (total === null) return null;

  const text = pages.join("\n");
  const isInvoice = text.matchAll(AMAZON_INVOICE).next().done === false;
  const parsed = isInvoice ? parseInvoices(pages) : /(?:Total for this Order|Grand Total):/.test(text) ? parseSummary(text) : null;
  if (!parsed || parsed.items.length === 0) return null;
  return grossOf(parsed.items) - parsed.discountCents === total ? parsed : null;
}

function grossOf(items: readonly { grossCents: number }[]): number {
  return items.reduce((sum, i) => sum + i.grossCents, 0);
}

interface Invoice {
  paidCents: number;
  items: DocumentItem[];
  discountCents: number;
}

function parseInvoices(pages: readonly string[]): DocumentItems | null {
  const invoices = new Map<string, Invoice>();
  for (const page of pages) {
    const heads = [...page.matchAll(AMAZON_INVOICE)];
    if (heads.length > 1) return null;
    let number: string | undefined;
    if (heads.length === 1) {
      number = heads[0]![1]!;
      const paidCents = germanMoney(heads[0]![2]!);
      if (paidCents === null || invoices.has(number)) return null;
      invoices.set(number, { paidCents, items: [], discountCents: 0 });
    } else {
      number = /(?:Rechnungs|Quittungs)nummer\s+(\S+)/.exec(page)?.[1];
    }
    const invoice = number === undefined ? undefined : invoices.get(number);
    if (invoice && !readTable(page, invoice)) return null;
  }

  const all = [...invoices.values()];
  if (all.some((i) => i.items.length === 0 || grossOf(i.items) - i.discountCents !== i.paidCents)) return null;
  return { items: all.flatMap((i) => i.items), discountCents: all.reduce((sum, i) => sum + i.discountCents, 0) };
}

/** Reads the item table on one page into `invoice`. False when a row has an amount it cannot read. */
function readTable(page: string, invoice: Invoice): boolean {
  const lines = page.split("\n").map((l) => l.trim());
  const full = lines.findLastIndex((l, i) => l === "(inkl. USt.)" && lines[i - 1] === "Zwischensumme");
  const receipt = full < 0 ? lines.findLastIndex((l) => l === "Beschreibung Menge Zwischensumme") : -1;
  const header = full >= 0 ? full : receipt;

  let name: string[] = [];
  const nameOf = (last = ""): string => [...name, last].join(" ").replace(/\s+/g, " ").trim() || "Artikel";
  // Past the table, only Amazon's financed share can still follow (after the VAT box, or on a later page).
  let tail = header < 0;
  for (const line of lines.slice(header + 1)) {
    if (!tail && /^USt\. % Zwischensumme$|^USt\. Gesamt|^Seite \d/.test(line)) tail = true;
    if (tail) {
      const funded = FUNDED_ROW.exec(line);
      const cents = funded ? germanMoney(funded[1]!) : 0;
      if (cents === null) return false;
      invoice.discountCents -= cents;
      continue;
    }
    if (line === "" || NOTE_LINE.test(line)) continue;

    const item = full >= 0 ? ITEM_ROW.exec(line) : RECEIPT_ITEM_ROW.exec(line);
    if (item) {
      const gross = germanMoney(item[full >= 0 ? 3 : 2]!);
      if (gross === null) return false;
      invoice.items.push({ name: nameOf(full >= 0 ? item[1] : ""), quantity: Number(item[full >= 0 ? 2 : 1]), grossCents: gross });
      name = [];
      continue;
    }

    const funded = FUNDED_ROW.exec(line);
    const fee = funded ? null : FEE_ROW.exec(line);
    if (funded || fee) {
      const cents = germanMoney(funded ? funded[1]! : fee![2]!);
      if (cents === null) return false;
      if (funded || DISCOUNT_LABEL.test(fee![1]!)) invoice.discountCents -= cents;
      else if (cents !== 0) invoice.items.push({ name: fee![1]!.trim(), quantity: 1, grossCents: cents });
      name = [];
      continue;
    }

    name.push(line);
  }
  return true;
}

const TOTALS_LINE = /^[A-Za-z][A-Za-z()' &-]*:? -?€[\d,]+\.\d{2}$/;
const PRICE_LINE = /^€[\d,]+\.\d{2}$/;
const QUANTITY_LINE = /^\d+$/;
const DELIVERY_LINE = /^(?:Delivered|Dispatched|Shipped|Arriving|Out for delivery|Not yet dispatched|Cancelled)\b/;
const DELIVERY_NOTE = /package|parcel|received|left|neighbo|door|garden|mailbox|secure|reception/i;

function parseSummary(text: string): DocumentItems | null {
  let lines = text.split("\n").map((l) => l.trim()).filter((l) => l !== "");
  const end = lines.indexOf("Back to top");
  if (end >= 0) lines = lines.slice(0, end);
  const totalsEnd = lines.findLastIndex((l) => TOTALS_LINE.test(l));
  if (totalsEnd < 0) return null;

  const postageItems: DocumentItem[] = [];
  let discountCents = 0;
  for (const line of lines.slice(0, totalsEnd + 1)) {
    const postage = /^Postage & Packing: (€[\d,]+\.\d{2})$/.exec(line);
    const promotion = /^Promotion Applied: (-?€[\d,]+\.\d{2})$/.exec(line);
    if (postage) {
      const cents = tryParseMoney(postage[1]!);
      if (cents === null) return null;
      if (cents !== 0) postageItems.push({ name: "Postage & Packing", quantity: 1, grossCents: cents });
    } else if (promotion) {
      const cents = tryParseMoney(promotion[1]!);
      if (cents === null) return null;
      discountCents -= cents;
    }
  }

  // An item: [delivery lines] [quantity] name lines, "Sold by: …", notes, then the unit price.
  const lineItems: DocumentItem[] = [];
  let before: string[] = [];
  let afterSoldBy = false;
  for (const line of lines.slice(totalsEnd + 1)) {
    if (afterSoldBy) {
      if (!PRICE_LINE.test(line)) continue;
      const unit = tryParseMoney(line);
      const last = lineItems.at(-1)!;
      if (unit === null) return null;
      last.grossCents = unit * last.quantity;
      afterSoldBy = false;
      continue;
    }
    if (line.startsWith("Sold by:")) {
      lineItems.push(nameOf(before));
      before = [];
      afterSoldBy = true;
    } else {
      before.push(line);
    }
  }
  if (afterSoldBy || lineItems.some((i) => i.name === "")) return null;
  return { items: [...lineItems, ...postageItems], discountCents };
}

/** The quantity and name from the lines before "Sold by:". Its price is filled in at the price line. */
function nameOf(before: readonly string[]): DocumentItem {
  const stop = before.findLastIndex((l) => QUANTITY_LINE.test(l) || DELIVERY_LINE.test(l));
  let quantity = 1;
  let name = before;
  if (stop >= 0) {
    name = before.slice(stop + 1);
    if (QUANTITY_LINE.test(before[stop]!)) quantity = Number(before[stop]);
    else if (name.length > 1 && DELIVERY_NOTE.test(name[0]!)) name = name.slice(1);
  }
  return { name: name.join(" ").replace(/\s+/g, " ").trim(), quantity, grossCents: 0 };
}

/**
 * Shares `discountCents` over the items in proportion to their gross amounts, in whole cents. Largest
 * remainders get the leftover cents (the earlier item on a tie), so the shares sum exactly to the
 * discount. A negative discount (a credit note) gives negative shares. Throws when there is a discount
 * and nothing to share it over.
 */
export function splitDiscount(items: readonly { grossCents: number }[], discountCents: number): number[] {
  if (discountCents === 0) return items.map(() => 0);
  const weights = items.map((i) => Math.abs(i.grossCents));
  const sum = weights.reduce((a, b) => a + b, 0);
  if (sum === 0) throw new Error(`A discount of ${discountCents} cents cannot be shared over ${items.length} items without an amount`);

  const discount = Math.abs(discountCents);
  const shares = weights.map((w) => Math.floor((discount * w) / sum));
  const order = weights
    .map((w, i) => ({ i, remainder: discount * w - shares[i]! * sum }))
    .sort((a, b) => b.remainder - a.remainder || a.i - b.i);
  let left = discount - shares.reduce((a, b) => a + b, 0);
  for (const { i } of order) {
    if (left === 0) break;
    shares[i]!++;
    left--;
  }
  return shares.map((s) => (discountCents < 0 ? -s : s));
}

/** The items with each one's discount share. */
export function chargeItems(document: DocumentItems): ChargeItem[] {
  const shares = splitDiscount(document.items, document.discountCents);
  return document.items.map((item, i) => ({ ...item, discountShareCents: shares[i]! }));
}

/** The items of several documents as one; null when any is unknown (or there are none). */
export function combineItems(parts: readonly (DocumentItems | null | undefined)[]): DocumentItems | null {
  if (parts.length === 0) return null;
  const known = parts.filter((p): p is DocumentItems => p != null);
  if (known.length !== parts.length) return null;
  return { items: known.flatMap((p) => p.items), discountCents: known.reduce((sum, p) => sum + p.discountCents, 0) };
}

const NOTE_LIMIT = 200;
const NAME_LIMIT = 40;

/** `Items: Kabel x2 22.22, Lampe 33.33 (-3.33)`: under 200 characters, ending in "…" when cut. Null for no items. */
export function itemsNote(document: DocumentItems): string | null {
  if (document.items.length === 0) return null;
  const plain = (cents: number): string => formatMoney(cents).replace("€", "");
  const shorten = (name: string): string => (name.length > NAME_LIMIT ? `${name.slice(0, NAME_LIMIT - 1).trimEnd()}…` : name);
  const parts = document.items.map((i) => `${shorten(i.name)}${i.quantity > 1 ? ` x${i.quantity}` : ""} ${plain(i.grossCents)}`);
  const discount = document.discountCents === 0 ? "" : ` (${plain(-document.discountCents)})`;
  const note = `Items: ${parts.join(", ")}${discount}`;
  return note.length < NOTE_LIMIT ? note : `${note.slice(0, NOTE_LIMIT - 2).trimEnd()}…`;
}
