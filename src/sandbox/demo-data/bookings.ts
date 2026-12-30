// The demo vendors and their bookings in the bank's wording, as the import's parser reads them
// (formats/commerzbank.ts): card payments, a pending card payment, direct debits, a transfer in, the
// account fee, currency exchanges and a cash withdrawal. Every vendor is plainly fictional. Pure.

import { type CalendarDate, addDays } from "../../shared/dates";
import { formatMoney } from "../../shared/money";
import type { AliasTable } from "../../tools/import-bank-statement/aliases";
import type { CsvBooking } from "./bank-csv";
import type { Random } from "./random";
import type { PlantedBooking } from "./types";

export const AMAZON = "Amazon";
const CITY = "MUSTERSTADT";
/** The bank's card field, as short as the parser allows: no card number at all. */
const CARD = "Karte Nr. 1";

export interface Vendor {
  /** How the bank names it: the alias `match`, and the start of the counterparty. */
  bank: string;
  /** The name the sheet shows, and a receipt's vendor. */
  name: string;
  category?: string;
  bankCategory: string;
  /** A usual purchase, in cents, for the filler rows. */
  typical: number;
  /** The street on its receipts. */
  street: string;
}

export const V = {
  market: {
    bank: "MUSTERMARKT",
    name: "Mustermarkt",
    category: "Groceries",
    bankCategory: "Food & groceries",
    typical: 2400,
    street: "Musterweg 1",
  },
  bakery: {
    bank: "BEISPIEL BAECKEREI",
    name: "Beispiel Bäckerei",
    category: "Groceries",
    bankCategory: "Food & groceries",
    typical: 850,
    street: "Beispielgasse 4",
  },
  office: {
    bank: "FIKTIV BUEROBEDARF",
    name: "Fiktiv Bürobedarf",
    category: "Office Supplies",
    bankCategory: "Shopping",
    typical: 3400,
    street: "Fiktivplatz 9",
  },
  // No Category: fill-categories decides, or a person.
  chemist: {
    bank: "BEISPIEL DROGERIE",
    name: "Beispiel Drogerie",
    bankCategory: "Shopping",
    typical: 1600,
    street: "Beispielgasse 17",
  },
  cafe: {
    bank: "MUSTER CAFE",
    name: "Muster Café",
    category: "Events",
    bankCategory: "Food & drink",
    typical: 1850,
    street: "Musterweg 22",
  },
  hardware: {
    bank: "FIKTIV BAUMARKT",
    name: "Fiktiv Baumarkt",
    category: "House Items",
    bankCategory: "Shopping",
    typical: 5430,
    street: "Fiktivring 3",
  },
  rail: {
    bank: "BEISPIELBAHN",
    name: "Beispielbahn",
    category: "Travel",
    bankCategory: "Transport",
    typical: 3890,
    street: "Bahnhofsplatz 1",
  },
  software: {
    bank: "FIKTIV SOFTWARE GMBH",
    name: "Fiktiv Software",
    category: "Software",
    bankCategory: "Software & IT",
    typical: 5900,
    street: "Fiktivallee 100",
  },
  utility: {
    bank: "MUSTER STADTWERKE",
    name: "Muster Stadtwerke",
    category: "Utilities",
    bankCategory: "Home & utilities",
    typical: 8400,
    street: "Musterwerkstraße 2",
  },
  fees: {
    bank: "Account management",
    name: "Account Management",
    category: "Bank Fees",
    bankCategory: "Fees",
    typical: 860,
    street: "",
  },
  atm: {
    bank: "BEISPIELBANK ATM",
    name: "Beispielbank ATM",
    category: "CASH WITHDRAW",
    bankCategory: "Cash",
    typical: 10000,
    street: "",
  },
  society: {
    bank: "FIKTIVER FOERDERVEREIN",
    name: "Fiktiver Förderverein",
    bankCategory: "Income",
    typical: 150000,
    street: "",
  },
  amazon: { bank: "AMAZON PAYMENTS EUROPE", name: AMAZON, bankCategory: "Shopping", typical: 2500, street: "" },
} satisfies Record<string, Vendor>;

/**
 * The office supplier's web shop: the bank names it apart from the shop, and its alias gives the vendor but no
 * Category. So the import leaves its rows' Category empty, and fill-categories fills it from the alias for the vendor
 * name (`V.office`'s). No other alias `match` starts with its `bank`, and its `bank` starts with none of theirs.
 */
export const WEB_SHOP = {
  bank: "BUEROBEDARF FIKTIV ONLINE",
  name: V.office.name,
  bankCategory: "Shopping",
  typical: 3276,
  street: "",
} satisfies Vendor;

/** An exchange desk with a vendor rule that gives a Category. */
export const EXCHANGE_DESK = {
  bank: "FIKTIV WECHSELSTUBE",
  name: "Fiktiv Wechselstube",
  category: "Travel",
  bankCategory: "Other",
  typical: 18_500,
  street: "",
} satisfies Vendor;

/** An exchange desk with no vendor rule, so the sheet shows the bank's own name for it. */
export const UNRULED_EXCHANGE_DESK = {
  bank: "MUSTER SORTENKASSE",
  name: "MUSTER SORTENKASSE",
  bankCategory: "Other",
  typical: 6350,
  street: "",
} satisfies Vendor;

/** Vendors with receipts but never a bank row: paid with a personal card, in cash, or by a transfer not booked yet. */
export const OFF_ACCOUNT = {
  printer: { bank: "", name: "Fiktiv Druckerei", bankCategory: "", typical: 4720, street: "Fiktivstraße 12" },
  bookshop: { bank: "", name: "Muster Buchhandlung", bankCategory: "", typical: 2780, street: "Musterweg 40" },
  kiosk: { bank: "", name: "Beispiel Kiosk", bankCategory: "", typical: 2340, street: "Beispielgasse 2" },
  stall: { bank: "", name: "Muster Wochenmarkt", bankCategory: "", typical: 7660, street: "" },
  florist: { bank: "", name: "Muster Blumen", bankCategory: "", typical: 2450, street: "Musterplatz 5" },
  copyShop: { bank: "", name: "Beispiel Copyshop", bankCategory: "", typical: 3550, street: "Beispielgasse 9" },
} satisfies Record<string, Vendor>;

/** The Categories the sheet's dropdown offers: every alias Category, and the ones the tools write. */
export const CATEGORIES = [
  "Groceries",
  "Office Supplies",
  "House Items",
  "Software",
  "Travel",
  "Utilities",
  "Events",
  "Bank Fees",
  "CASH WITHDRAW",
  "PAYMENT",
  "refund",
];

export function aliasTable(): AliasTable {
  return {
    vendors: [
      ...Object.values(V).map((v: Vendor) => ({
        match: v.bank,
        vendor: v.name,
        ...(v.category ? { category: v.category } : {}),
      })),
      { match: EXCHANGE_DESK.bank, vendor: EXCHANGE_DESK.name, category: EXCHANGE_DESK.category },
      // Last, and with no Category: the by-name lookup finds the office entry first.
      { match: WEB_SHOP.bank, vendor: WEB_SHOP.name },
    ],
    credits: [
      { counterparty: "AMAZON", category: "refund" },
      { text: "Erstattung", category: "refund" },
    ],
    creditDefault: "PAYMENT",
  };
}

/** A booking as the generator plans it: the CSV line, and the Vendor the sheet will show. */
export interface Booking extends CsvBooking {
  vendor: string;
}

/** The booking as a planted case lists it. */
export function plantedBooking(b: Booking): PlantedBooking {
  const pending = b.bookingDate === null;
  const date = pending ? /authorized on (\d{2}\.\d{2}\.\d{4})/.exec(b.bookingText)![1]! : dmy(b.bookingDate!);
  return {
    date,
    vendor: b.vendor,
    amount: formatMoney(Math.abs(b.amountCents)),
    ...(pending ? { pending: true as const } : {}),
  };
}

export function card(
  v: Vendor,
  purchased: CalendarDate,
  time: string,
  bookedAfter: number,
  cents: number,
  reference = "",
): Booking {
  const booked = addDays(purchased, bookedAfter);
  return {
    bookingDate: booked,
    valueDate: booked,
    type: "Debit",
    bookingText: `${v.bank}${reference ? ` ${reference}` : `, ${CITY} DE`} ${CARD} Kartenzahlung Debit ${iso(purchased)} ${time}`,
    amountCents: cents,
    category: v.bankCategory,
    sender: "",
    recipient: reference ? v.bank : `${v.bank}, ${CITY} DE`,
    purpose: "",
    vendor: v.name,
  };
}

export function pendingCard(v: Vendor, authorised: CalendarDate, time: string, cents: number): Booking {
  return {
    bookingDate: null,
    valueDate: null,
    type: "Debit",
    bookingText: `${v.bank}/${CITY} authorized on ${dmy(authorised)}, ${time}`,
    amountCents: cents,
    category: "",
    sender: "",
    recipient: `${v.bank} ${CITY}`,
    purpose: "",
    vendor: v.name,
  };
}

export function directDebit(
  v: Vendor,
  booked: CalendarDate,
  cents: number,
  reference: string,
  purpose: string,
): Booking {
  return {
    bookingDate: booked,
    valueDate: booked,
    type: "Debit",
    bookingText: `${v.bank} SEPA-CORE-DIRECT DEBIT ${purpose} End-To-End Reference: ${reference}`,
    amountCents: cents,
    category: v.bankCategory,
    sender: "",
    recipient: v.bank,
    purpose,
    vendor: v.name,
  };
}

/** Money in. The sender's name is its counterparty; `suffix` follows the alias match ("E.V."). */
export function transferIn(v: Vendor, booked: CalendarDate, cents: number, purpose: string, suffix = ""): Booking {
  const sender = suffix ? `${v.bank} ${suffix}` : v.bank;
  return {
    bookingDate: booked,
    valueDate: booked,
    type: "Transfer",
    bookingText: `${sender} ${purpose} End-To-End Reference: NOTPROVIDED`,
    amountCents: cents,
    category: v.bankCategory,
    sender,
    recipient: "",
    purpose,
    vendor: v.name,
  };
}

export function bankFee(booked: CalendarDate, cents: number): Booking {
  return {
    bookingDate: booked,
    valueDate: booked,
    type: "Interest/charges",
    bookingText: `${V.fees.bank} fee ${pad(booked.month)}/${booked.year}`,
    amountCents: cents,
    category: V.fees.bankCategory,
    sender: "",
    recipient: "",
    purpose: "",
    vendor: V.fees.name,
  };
}

/** Foreign cash bought (a negative amount) or sold back; `foreignCents` is the dollars it was for. */
export function currencyExchange(v: Vendor, booked: CalendarDate, cents: number, foreignCents: number): Booking {
  const out = cents < 0;
  return {
    bookingDate: booked,
    valueDate: booked,
    type: "Foreign currencies & precious metals",
    bookingText: `${out ? "Verkauf" : "Ankauf"} von Sorten Währungen: ${germanAmount(foreignCents)} USD`,
    amountCents: cents,
    category: v.bankCategory,
    sender: out ? "" : v.bank,
    recipient: out ? v.bank : "",
    purpose: "",
    vendor: v.name,
  };
}

/** A withdrawal with no card fee, so the month tab and the Cash tab show the same amount. */
export function cashWithdrawal(booked: CalendarDate, cents: number, time: string): Booking {
  return {
    bookingDate: booked,
    valueDate: booked,
    type: "Cash deposit/withdrawal",
    bookingText: `${V.atm.bank} ${CITY} ${CARD} Bargeldauszahlung Debit ${iso(booked)} ${time} Bargeldauszahlung: ${germanAmount(cents)} EUR`,
    amountCents: cents,
    category: V.atm.bankCategory,
    sender: "",
    recipient: `${V.atm.bank} ${CITY}`,
    purpose: "",
    vendor: V.atm.name,
  };
}

// Text without locale.

export function pad(n: number, width = 2): string {
  return String(n).padStart(width, "0");
}

export function iso({ year, month, day }: CalendarDate): string {
  return `${year}-${pad(month)}-${pad(day)}`;
}

export function dmy({ year, month, day }: CalendarDate): string {
  return `${pad(day)}.${pad(month)}.${year}`;
}

export function clock(random: Random): string {
  return `${pad(random.int(8, 19))}:${pad(random.int(0, 59))}:${pad(random.int(0, 59))}`;
}

/** "100,00": an amount as German documents and the bank's texts write it. */
export function germanAmount(cents: number): string {
  return `${Math.floor(Math.abs(cents) / 100)},${pad(Math.abs(cents) % 100)}`;
}
