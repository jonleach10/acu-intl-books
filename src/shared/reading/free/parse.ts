// Free reading: the values a scan's own text shows, read mechanically. Pure: no I/O and no package. It reads values,
// and names what stands against them, and decides nothing (judge.ts decides whether a reading is sure). It returns no
// text, so no caller can log or store a piece of the scan by mistake, as blackout.ts does. Card digits are kept in
// `cards` only, for the stored reading's `card`; nothing logs or reports them.

import { bankDetailTriggers } from "../../blackout";
import type { CalendarDate } from "../../dates";
import type { AliasTable } from "../../../tools/import-bank-statement/aliases";
import { moneyTokens, printedAmounts, withoutMoney } from "./amounts";
import { showsOtherCurrency } from "./currency";
import { readDate, withoutDates } from "./dates";
import { readTotal } from "./totals";
import { readVendor } from "./vendors";
import { fold, wordPattern } from "./words";

/** What stands against the receipt as a whole, or against the one total, date or vendor found on it. */
export type ParseDoubt =
  /** It has a word for a sale taken back. */
  | "refund"
  /** It shows money in a currency other than the euro. */
  | "other-currency"
  | "total-unclear"
  | "date-unclear"
  | "vendor-unclear";

export interface FreeParse {
  /** Distinct totals in cents, positive. The reading is sure only with exactly one. */
  totals: number[];
  /** Distinct plausible dates: the one labelled date, else all of them, labelled first. */
  dates: CalendarDate[];
  /** Distinct vendor rules whose name or alias stands in the text, as the rule's `vendor`. */
  vendors: string[];
  /** Last fours shown after a masked card number, distinct. */
  cards: string[];
  /** A personal card's last four stands anywhere in the text, but in a date or an amount. */
  personalCard: boolean;
  /** From the words for how it was paid; none, or more than one kind, gives null. */
  paidBy: "card" | "cash" | "transfer" | null;
  /** "invoice" on the blackout's invoice words, or "Rechnung" with a transfer word or "fällig"; else "receipt". */
  kind: "receipt" | "invoice";
  /** Any one of them keeps the reading from being sure. */
  doubts: ParseDoubt[];
}

export interface FreeParseInput {
  rules: AliasTable;
  /** The program's personal cards' last fours. */
  personalCards: readonly string[];
  /** The run's day: a date after it, or before 1 January of last year or of an earlier `oldestYear`, isn't plausible. */
  today: CalendarDate;
  /** The oldest year of the program's finance sheets; null with no list. */
  oldestYear: number | null;
  /** The program's Amazon vendor (`vendorName`): its rule is never searched, since only a person names its rows. */
  amazonVendor: string;
}

/** The values on the scan's pages (one string per page). */
export function parseFreeReading(pages: readonly string[], input: FreeParseInput): FreeParse {
  const text = pages.join("\n\n");
  const rest = withoutDates(withoutMoney(text));
  const total = readTotal(text, rest);
  const date = readDate(text, input.today, input.oldestYear);
  const vendor = readVendor(text, input.rules.vendors, input.amazonVendor);
  const doubts: [boolean, ParseDoubt][] = [
    [isTakenBack(fold(text)), "refund"],
    [showsOtherCurrency(text), "other-currency"],
    [total.unclear, "total-unclear"],
    [date.unclear, "date-unclear"],
    [vendor.unclear, "vendor-unclear"],
  ];
  return {
    totals: total.totals,
    dates: date.dates,
    vendors: vendor.vendors,
    ...readPayment(text, input.personalCards, rest),
    doubts: doubts.flatMap(([holds, doubt]) => (holds ? [doubt] : [])),
  };
}

/**
 * How a receipt says it was paid, and whether it is a receipt or an invoice. `rest` is what is left of the text with
 * every date and amount taken out.
 */
export function readPayment(
  text: string,
  personalCards: readonly string[],
  rest = withoutDates(withoutMoney(text)),
): Pick<FreeParse, "cards" | "personalCard" | "paidBy" | "kind"> {
  const folded = fold(text);
  const cards = cardDigits(text);
  const transfer = TRANSFER_WORDS.some((w) => w.test(folded));
  const hasInvoiceWord = bankDetailTriggers(text).some((t) => t.kind === "invoice");
  return {
    cards,
    personalCard: [...rest.matchAll(LAST_FOUR)].some((m) =>
      personalCards.includes(m[1]!.replace(/\D/g, (c) => AS_DIGIT[c]!)),
    ),
    paidBy: paidByOf(folded, cards.length > 0, transfer),
    kind: hasInvoiceWord || (RECHNUNG.test(folded) && (transfer || DUE.test(folded))) ? "invoice" : "receipt",
  };
}

/** Cash handed over, or change given back, which no card gets. */
const CASH = new Set("bar barzahlung cash bargeld rueckgeld ruckgeld wechselgeld change".split(" "));
/** What else may stand on a till's own line for it: "Gegeben Bar 20,00 EUR", "Paid in cash 20.00". */
const BESIDE_CASH = new Set("gegeben geg bezahlt gezahlt betrag zahlung in eur euro paid".split(" "));
/** The same as a phrase, with no amount beside it, a cash payment record's "Paid by: cash" among them. */
const PAID_CASH =
  /(?<!\p{L})(?:paid(?: (?:by|in|with))?:? cash|payment(?: method)?: cash|bar (?:bezahlt|gezahlt|erhalten))(?!\p{L})/u;
/** A card or an account that paid, beyond the words paidByOf goes by. "Fahrkarte" and "Speisekarte" are no card. */
const NOT_CASH = /(?<!\p{L})(?:karte|kredit|credit|debit|card|paypal|(?:ec|amex)(?!\p{L}))/u;

/**
 * True when the receipt says cash paid it. `paidBy` is null when a card is named too, as in a till's "Kartenzahlung ab
 * 10 EUR", so a line of its own that says cash and more than nothing decides; "EC-Cash" is a card.
 */
export function saysCash(text: string, paidBy: FreeParse["paidBy"]): boolean {
  const folded = fold(text);
  return (
    (paidBy === "cash" && !NOT_CASH.test(folded)) ||
    PAID_CASH.test(folded) ||
    folded.split(/\r?\n/).some((line) => {
      const words = line.match(/\p{L}+/gu) ?? [];
      return (
        words.some((w) => CASH.has(w)) &&
        words.every((w) => CASH.has(w) || BESIDE_CASH.has(w)) &&
        printedAmounts(line).some((a) => a.how !== "slip")
      );
    })
  );
}

// --- A sale taken back ---

/**
 * Such a slip has the vendor, the amount and often the day of the purchase it takes back, so its row fits and only
 * these words tell. Stems, so any form of the word is caught. A stamp of three words or fewer that isn't here is caught
 * with the total (totals.ts), since it isn't a known word.
 */
const TAKEN_BACK =
  /storn|erstatt|gutschr|gutgeschr|retour|widerruf|annul|ungueltig|ungultig|abgelehnt|aufgehoben|abgebroch|geloescht|geloscht|umtausch|(?<![bdt])r(?:ue|u)ck(?!geld|sack)|refund|return|revers|cancel|chargeback|declined|credit note|korrektur|(?<!\p{L})void/u;
/** The small print, "Umtausch nur mit Bon": the terms for bringing something back, on a line with no amount. */
const TERMS = /(?:umtausch|r(?:ue|u)ckgabe) (?:nur|innerhalb|binnen|ausgeschlossen)(?!\p{L})/u;

function isTakenBack(folded: string): boolean {
  return folded
    .split(/\r?\n/)
    .some((line) => TAKEN_BACK.test(moneyTokens(line).length > 0 ? line : line.replace(TERMS, " ")));
}

// --- Cards ---

/**
 * A last four right after a run of two or more mask marks, which may be split by spaces or dashes. The run has an end:
 * a line of thousands of stars would be read again from each one.
 */
const MASKED_CARD = /(?<![\p{L}\p{N}])(?:[*Xx•#][ -]?){2,40}(\d{4})(?!\p{N})/gu;

function cardDigits(text: string): string[] {
  return [...new Set([...text.matchAll(MASKED_CARD)].map((m) => m[1]!))];
}

/** Four characters on their own, or at the end of a mask or a long number: digits, or letters digits are misread as. */
const LAST_FOUR = /(?<![\p{L}\p{N}])(?:x+|\d{8,})?([\doilsbz]{4})(?![\p{L}\p{N}])/gu;
const AS_DIGIT: Record<string, string> = { o: "0", i: "1", l: "1", s: "5", b: "8", z: "2" };

// --- How paid, and kind ---

const CASH_WORDS = [wordPattern(["bar", "barzahlung", "bar bezahlt"])];
const CHANGE_GIVEN = [/gegeben/u, /rueckgeld|ruckgeld/u];
const CARD_WORDS = [/kartenzahlung|girocard|ec[- ]?karte|kontaktlos|mastercard|maestro/u, wordPattern(["visa"])];
const TRANSFER_WORDS = [/lastschrift|ueberweis|uberweis|eingezogen/u, wordPattern(["sepa"])];
const RECHNUNG = wordPattern(["rechnung"]);
const DUE = /faellig|fallig/u;

function paidByOf(folded: string, maskedCard: boolean, transfer: boolean): FreeParse["paidBy"] {
  const cash = CASH_WORDS.some((w) => w.test(folded)) || CHANGE_GIVEN.every((w) => w.test(folded));
  const card = maskedCard || CARD_WORDS.some((w) => w.test(folded));
  const found: [boolean, NonNullable<FreeParse["paidBy"]>][] = [
    [cash, "cash"],
    [card, "card"],
    [transfer, "transfer"],
  ];
  const kinds = found.filter(([hit]) => hit).map(([, kind]) => kind);
  return kinds.length === 1 ? kinds[0]! : null;
}
