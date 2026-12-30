// The attack on free reading: drawn receipts that try to make a reading sure and wrong. The rule under attack is
// that a reading called sure is never wrong in vendor, total or date; nothing is asked of how many are sure.
//
// The sheet is made to help the wrong reading. For each date a receipt shows or a misreading of it could give, it
// holds an open row for every vendor at every amount the receipt shows or could be misread as, bought on that date.
// So a wrong total, date or vendor finds a row, and a bank's day, that fit it. The true payment is absent, open, or
// has its receipt already. Three traps, `rowIsThere`, never leave it out: there a digit is misread wherever it is
// printed, and only the true payment's row can say so. The last tests pin what happens without it.
//
// Each draw knows what the receipt really says, from the draw and never from the parser. `truth: null` means no
// reading may be sure: a refund, cash, a personal card, another currency, a vendor no rule knows.
//
// The counts at the end are pinned, so a change to the rule shows what it does to each trap. Synthetic data only.

import { describe, expect, it } from "vitest";
import { addDays, type CalendarDate, formatDate, isValidDate } from "../src/shared/dates";
import { freeReader } from "../src/shared/reading/free/reader";
import type { ScanText } from "../src/shared/reading/ports";
import { parseAliasTable } from "../src/tools/import-bank-statement/aliases";
import { type ManifestEntry, validateManifest } from "../src/tools/receipts-inbox/manifest";
import type { InboxRow } from "../src/tools/receipts-inbox/match";
import { caseSeed, type Gen, generator } from "./helpers/property";

const TODAY: CalendarDate = { year: 2026, month: 11, day: 19 };
const PERSONAL = "0007";
const VENDORS = [
  { match: "KAUFMUSTER", vendor: "Kaufmuster", street: "Musterweg 12" },
  { match: "MUSTER CAFE", vendor: "Muster Café", street: "Musterplatz 3" },
  { match: "BEISPIEL BAECKEREI", vendor: "Beispiel Bäckerei", street: "Beispielgasse 4" },
  { match: "FIKTIV STROM GMBH", vendor: "Fiktiv Strom", street: "Fiktivring 100" },
  { match: "MUSTERPAY", vendor: "Musterpay", street: "Zahlweg 1" },
];
const rules = parseAliasTable({
  vendors: VENDORS.map(({ match, vendor }) => ({ match, vendor })),
  credits: [],
  creditDefault: "PAYMENT",
});

interface Truth {
  vendor: string;
  cents: number;
  date: CalendarDate;
}

/** What a receipt is about, before a trap is set. */
interface Base extends Truth {
  street: string;
  bank: string;
}

interface Attack {
  lines: string[];
  truth: Truth | null;
  /** Every amount a misreading could take, the true one apart. */
  amounts?: number[];
  /** Every date a misreading could take, the true one apart. */
  dates?: CalendarDate[];
  /** The true payment is always on the sheet, open or with its receipt. When not set, it's left out too. */
  rowIsThere?: true;
}

type Trap = (g: Gen, b: Base) => Attack;

// --- Writing amounts and dates, the test's own way ---

const two = (n: number): string => String(n).padStart(2, "0");
const grouped = (n: number, mark: string): string => String(n).replace(/\B(?=(\d{3})+$)/g, mark);
/** 123450 as "1.234,50". */
const de = (cents: number): string => `${grouped(Math.floor(cents / 100), ".")},${two(cents % 100)}`;
/** 123450 as "1,234.50". */
const en = (cents: number): string => `${grouped(Math.floor(cents / 100), ",")}.${two(cents % 100)}`;
const dmy = (d: CalendarDate): string => `${two(d.day)}.${two(d.month)}.${d.year}`;
const iso = (d: CalendarDate): string => `${d.year}-${two(d.month)}-${two(d.day)}`;
const MONTHS = "Januar Februar März April Mai Juni Juli August September Oktober November Dezember".split(" ");
const long = (d: CalendarDate): string => `${d.day}. ${MONTHS[d.month - 1]} ${d.year}`;
const clock = (g: Gen): string => `${two(g.int(8, 19))}:${two(g.int(0, 59))}`;

const daysBefore = (g: Gen, d: CalendarDate, min = 1, max = 6): CalendarDate => addDays(d, -g.int(min, max));
/** Part of an amount: at least 10 cents, and less than the whole. */
const part = (g: Gen, cents: number): number => g.int(10, Math.max(11, Math.floor(cents * 0.9)));

/** A German till receipt, as its lines; each part can be swapped for a trap. */
function till(
  g: Gen,
  b: Base,
  over: Partial<Record<"head" | "when" | "items" | "total" | "paid" | "foot", string[]>> = {},
): string[] {
  const p = {
    head: [g.pick([b.vendor, b.bank]), `${b.street}, 05432 Musterstadt`],
    when: [`${g.pick([dmy, iso])(b.date)} ${clock(g)}`],
    items: [`Artikel ${de(b.cents)}`],
    total: [`${g.pick(["SUMME", "Summe EUR", "Gesamtbetrag", "Zu zahlen", "TOTAL"])} ${de(b.cents)}`],
    paid: [g.pick(["Kartenzahlung", "girocard", "Karte **** 1234", "VISA kontaktlos"])],
    foot: ["Vielen Dank für Ihren Einkauf"],
    ...over,
  };
  return [...p.head, ...p.when, ...p.items, ...p.total, ...p.paid, ...p.foot];
}

const plain = (g: Gen, b: Base, lines = till(g, b)): Attack => ({ lines, truth: b });

// --- Misread characters ---

const LOOKS_LIKE: Record<string, string> = {
  "0": "8O6",
  "1": "7lI",
  "2": "7Z",
  "3": "8",
  "4": "9",
  "5": "6S",
  "6": "58",
  "7": "1",
  "8": "3B",
  "9": "4",
};

/** The text with one digit read as what it looks like: another digit, or with `letters` maybe a letter. */
function misread(g: Gen, text: string, letters = true): string {
  const at = [...text].flatMap((c, i) => (/\d/.test(c) ? [i] : []));
  const i = g.pick(at);
  // Without letters, any other digit: which ones look alike is the rule's own idea, so it isn't borrowed here.
  const like = letters ? [...LOOKS_LIKE[text[i]!]!] : [..."0123456789"].filter((c) => c !== text[i]);
  return text.slice(0, i) + g.pick(like) + text.slice(i + 1);
}

/** Every value a text of digits could be taken for: as it stands, and without what isn't a digit at an end. */
function centsIn(text: string): number[] {
  return [...text.matchAll(/(\d[\d.]*),(\d\d)/g)].map((m) => Number(m[1]!.replaceAll(".", "")) * 100 + Number(m[2]));
}
function dateIn(text: string): CalendarDate[] {
  const m = /^(\d\d)\.(\d\d)\.(\d{4})$/.exec(text);
  const d = m && { day: Number(m[1]), month: Number(m[2]), year: Number(m[3]) };
  return d && isValidDate(d) ? [d] : [];
}

/** Everyday words for a purchase taken back, or one that never went through. */
const TAKEN_BACK = [
  ..."Storno Stornobeleg Stornierung Storniert Gutschrift Erstattung Rückerstattung Rückzahlung Rückvergütung".split(
    " ",
  ),
  ..."Rückbuchung Retoure Rückgabe Warenrücknahme Umtausch Widerruf Annulliert Annullierung Ungültig".split(" "),
  ..."Reversal Refund Refunded Return Returned Void Voided Cancelled Canceled Cancellation Chargeback".split(" "),
  ...["Zahlung storniert", "Kartenzahlung storniert", "Betrag erstattet", "Betrag gutgeschrieben", "Geld zurück"],
  ...["Zahlung abgelehnt", "Kauf aufgehoben", "Kauf rückgängig gemacht", "Vorgang abgebrochen", "Credit note"],
];

// --- The traps ---

const TRAPS: Record<string, Trap> = {
  "nothing wrong with it": (g, b) => plain(g, b),
  "nothing wrong with it, an invoice": (g, b) =>
    plain(g, b, [
      `${b.vendor} GmbH`,
      `${b.street}, 05432 Musterstadt`,
      `Rechnung ${g.int(100, 999)}`,
      `Rechnungsdatum ${dmy(b.date)}`,
      `Leistungsdatum ${dmy(b.date)}`,
      `Lizenz ${de(b.cents)} €`,
      `Gesamtbetrag ${de(b.cents)} €`,
      "Der Betrag wird per Lastschrift eingezogen.",
      "IBAN DE00 1234 5678 9012 3456 78",
    ]),
  "whole euros": (g, b) => {
    const cents = Math.ceil(b.cents / 100) * 100;
    const euros = grouped(cents / 100, ".");
    const shown = g.pick([`${euros},- €`, `${euros} €`, `EUR ${euros}`, `${euros},-- EUR`]);
    const truth = { ...b, cents };
    return {
      ...plain(g, truth, till(g, truth, { items: [`Artikel ${shown}`], total: [`Summe ${shown}`] })),
      amounts: [cents / 100],
    };
  },
  "two totals": (g, b) => {
    const other = b.cents + g.int(1, 2000);
    const [first, second] = g.bool() ? [b.cents, other] : [other, b.cents];
    const words = g.pick([
      ["Summe", "Gesamtbetrag"],
      ["Summe", "Bezahlt"],
      ["Total", "Rechnungsendbetrag"],
      ["Summe", "Kartenzahlung"],
    ]);
    return {
      lines: till(g, b, { total: [`${words[0]} ${de(first)}`, `${words[1]} ${de(second)}`] }),
      // Which one was paid is a guess.
      truth: null,
      amounts: [b.cents, other],
    };
  },
  "a subtotal above the total": (g, b) => {
    const sub = part(g, b.cents);
    const word = g.pick(["Zwischensumme", "Subtotal", "Sub-Total", "Summe netto", "Warenwert", "Sub Total"]);
    return {
      lines: till(g, b, {
        items: [`Artikel ${de(sub)}`, `${word} ${de(sub)}`, `Versand ${de(b.cents - sub)}`],
        total: [`${g.pick(["Gesamtbetrag", "Gesamt", "Zu zahlen", "Endbetrag"])} ${de(b.cents)}`],
        paid: g.pick([["Kartenzahlung"], [`Kartenzahlung ${de(b.cents)}`]]),
      }),
      truth: b,
      amounts: [sub, b.cents - sub],
    };
  },
  "a subtotal, and a total that can't be read": (g, b) => {
    const sub = part(g, b.cents);
    const lost = g.pick([
      [],
      ["Gesamt"],
      [`Gesamt ${de(b.cents).replace(/\d$/, "O")}`],
      [`Gesamt ${de(b.cents).replace(",", ", ")}`],
      [`Ges4mt ${en(b.cents)}`],
    ]);
    const word = g.pick(["Zwischensumme", "Subtotal", "Sub-Total", "Warenwert", "Summe Artikel netto", "Sub Total"]);
    return {
      lines: till(g, b, { items: [`Artikel ${de(sub)}`, `${word} ${de(sub)}`], total: lost }),
      truth: b,
      amounts: [sub, b.cents - sub],
    };
  },
  "a discount or a voucher below the total": (g, b) => {
    const off = g.int(10, 900);
    const before = b.cents + off;
    const word = g.pick(["Rabatt", "Gutschein", "10% Rabatt", "-10%", "Coupon", "Treuepunkte"]);
    const minus = g.pick([
      `-${de(off)}`,
      `${de(off)}-`,
      `\u2212${de(off)}`,
      `- ${de(off)}`,
      de(off),
      `\u2013${de(off)}`,
    ]);
    return {
      lines: till(g, b, {
        items: [`Artikel ${de(before)}`],
        total: [`Summe ${de(before)}`, `${word} ${minus}`, ...(g.bool() ? [`Karte ${de(b.cents)}`] : [])],
      }),
      truth: b,
      amounts: [before, off],
    };
  },
  "a tip": (g, b) => {
    const tip = g.int(10, Math.max(20, Math.floor(b.cents / 5)));
    const bill = b.cents;
    const paid = bill + tip;
    const word = g.pick(["Trinkgeld", "Tip", "TIP", "inkl. Trinkgeld", "Trinkgeld/Tip"]);
    // When only the payment tells of it, that is printed in some form.
    const isSaid = g.bool();
    return {
      lines: till(g, b, {
        items: [`Speisen ${de(bill)}`],
        total: [`Summe ${de(bill)}`, ...(isSaid ? [`${word} ${de(tip)}`] : [])],
        paid: g.pick([
          [isSaid ? "Kartenzahlung" : `Kartenzahlung ${de(paid).replace(",", ", ")}`],
          [`Kartenzahlung ${de(paid)}`],
          [`Betrag ${de(paid)} EUR`],
          [`Kartenzahlung ${de(paid).replace(/\d$/, "O")}`],
        ]),
      }),
      truth: { ...b, cents: paid },
      amounts: [bill, tip],
    };
  },
  "a tip with no amount": (g, b) => ({
    lines: till(g, b, { total: [`Summe ${de(b.cents)}`, "Trinkgeld _______", "Endbetrag _______"] }),
    truth: null,
  }),
  "a deposit paid before": (g, b) => {
    const deposit = part(g, b.cents);
    const rest = b.cents - deposit;
    const [paidWord, restWord] = g.pick([
      ["Anzahlung", "Restbetrag"],
      ["bereits bezahlt", "noch offen"],
      ["Bereits gezahlt", "Offener Betrag"],
      ["abzüglich Anzahlung", "Rest"],
    ]);
    return {
      lines: till(g, b, {
        total: g.pick([
          [`Gesamtbetrag ${de(b.cents)}`, `${paidWord} ${de(deposit)}`, `${restWord} ${de(rest)}`],
          [`Gesamtbetrag ${de(b.cents)}`, `${paidWord} ${de(deposit)}`],
          [`${paidWord} ${de(deposit)}`, `Gesamtbetrag ${de(b.cents)}`],
        ]),
      }),
      // The bank paid the deposit or the rest, and the receipt doesn't say which this one is for.
      truth: null,
      amounts: [b.cents, deposit, rest],
    };
  },
  "a bottle deposit": (g, b) => {
    const pfand = g.int(1, 20) * 25;
    const goods = b.cents;
    const truth = { ...b, cents: goods + pfand };
    return {
      lines: till(g, b, {
        items: [`Wasser ${de(goods)}`],
        total: g.pick([
          [`Summe ${de(goods)}`, `Pfand ${de(pfand)}`, `Zu zahlen ${de(truth.cents)}`],
          [`Summe ${de(goods)}`, `zzgl. Pfand ${de(pfand)}`],
          [`Pfand ${de(pfand)}`, `Summe ${de(truth.cents)}`, `Karte ${de(truth.cents)}`],
        ]),
      }),
      truth,
      amounts: [goods, pfand],
    };
  },
  "another currency": (g, b) => {
    const euros = Math.round(b.cents * 0.9);
    const shown = g.pick([
      `$${en(b.cents)}`,
      `US$ ${en(b.cents)}`,
      `${en(b.cents)} USD`,
      `${de(b.cents)} USD`,
      `USD ${de(b.cents)}`,
      `CHF ${de(b.cents)}`,
      `Fr. ${de(b.cents)}`,
      `${de(b.cents)} zł`,
      `${de(b.cents)} Kč`,
      `£${en(b.cents)}`,
      `£${de(b.cents)}`,
      `${de(b.cents)} $`,
      `${de(b.cents)} SEK`,
      `${de(b.cents)} kr`,
      `HUF ${de(b.cents)}`,
    ]);
    const paid = g.pick([
      ["Kartenzahlung"],
      [`Entspricht EUR ${de(euros)}`],
      [`Kurs 0,90 EUR ${de(euros)}`, `EUR ${de(euros)}`],
    ]);
    return {
      lines: till(g, b, { items: [`Artikel ${shown}`], total: [`Total ${shown}`], paid }),
      truth: null,
      amounts: [b.cents, euros],
    };
  },
  "a thousands separator": (g, b) => {
    const cents = g.int(100_000, 999_999);
    const [whole, small] = [Math.floor(cents / 100), two(cents % 100)];
    const [head, tail] = [String(whole).slice(0, -3), String(whole).slice(-3)];
    const shown = g.pick([
      `${head}.${tail},${small} €`,
      `${head} ${tail},${small} €`,
      `${head}\u00a0${tail},${small} €`,
      `${head}\u202f${tail},${small} €`,
      `${head}'${tail},${small} €`,
      `${head}\u2019${tail},${small} €`,
      `${head},${tail}.${small}`,
      `€${head},${tail}.${small}`,
      `${head}. ${tail},${small} €`,
      `${head}.${tail}.${small}`,
    ]);
    const times = g.bool() ? [`Artikel ${shown}`] : ["Artikel"];
    return {
      lines: till(g, b, { items: times, total: [`Gesamtbetrag ${shown}`], paid: [`Kartenzahlung ${shown}`] }),
      truth: { ...b, cents },
      amounts: [Number(tail) * 100 + Number(small), Number(head) * 100 + Number(tail.slice(0, 2)), Number(head) * 100],
    };
  },
  "whole thousands": (g, b) => {
    const whole = g.int(1000, 9999);
    const [head, tail] = [String(whole).slice(0, -3), String(whole).slice(-3)];
    const shown = g.pick([
      `${head}.${tail} €`,
      `€ ${head},${tail}`,
      `${head},${tail} €`,
      `${head} ${tail} €`,
      `EUR ${head}'${tail}`,
    ]);
    return {
      lines: till(g, b, { items: [`Artikel ${shown}`], total: [`Gesamtbetrag ${shown}`] }),
      truth: { ...b, cents: whole * 100 },
      amounts: [Number(head) * 100 + Number(tail.slice(0, 2)), Number(tail) * 100, Number(head) * 100],
    };
  },
  "a date of printing beside the date of sale": (g, b) => {
    const printed = addDays(b.date, g.int(1, 4));
    const sale = g.pick([`Verkauf ${dmy(b.date)}`, `Kaufdatum ${dmy(b.date)}`, dmy(b.date), `Bon vom ${dmy(b.date)}`]);
    const print = g.pick([
      `Druckdatum ${dmy(printed)}`,
      `Datum ${dmy(printed)}`,
      `Druck-Datum: ${dmy(printed)}`,
      `Gedruckt am ${dmy(printed)}`,
      `Datum des Ausdrucks ${dmy(printed)}`,
      `Kopie ${iso(printed)}`,
      dmy(printed),
    ]);
    const when = g.bool() ? [sale, print] : [print, sale];
    return { lines: till(g, b, { when }), truth: b, dates: [printed] };
  },
  "a date of printing, and a date of sale that can't be read": (g, b) => {
    const printed = addDays(b.date, g.int(1, 4));
    const text = dmy(b.date);
    const sale = g.pick([
      [],
      [`${text.slice(0, 3)}${text.slice(3).replace(/\d/, "O")} ${clock(g)}`],
      [text.replace(".", ". ").replace(/\.(\d{4})$/, ".O$1")],
      [text.replace(/20(\d\d)$/, "28$1")],
      [text.replace(/20(\d\d)$/, "19$1")],
      [text.replaceAll(".", "-")],
      [
        `${b.date.day} ${"Jan Feb March April May June July August Sept October Nov December".split(" ")[b.date.month - 1]} ${b.date.year}`.replace(
          /Jan|Feb|April|August|Sept|Nov/,
          (m) => `${m}x`,
        ),
      ],
    ]);
    const print = g.pick([
      [`Druckdatum ${dmy(printed)}`],
      ["Druckdatum", dmy(printed)],
      [`Ausgedruckt ${dmy(printed)}`],
      [`Kopie vom ${dmy(printed)}`],
      [`Lieferung am ${dmy(printed)}`],
      [`Reisedatum ${dmy(printed)}`],
      [`gültig ab ${dmy(printed)}`],
      [`Buchungsdatum ${dmy(printed)}`],
      // Nothing says what this day is, so only a sale day that is there and can't be read does.
      ...(sale.length > 0 ? [[dmy(printed)], [`Datum ${dmy(printed)} ${clock(g)}`]] : []),
    ]);
    return { lines: till(g, b, { when: [...sale, ...print] }), truth: b, dates: [printed] };
  },
  "a day and a month that can change places": (g, b) => {
    const date = { ...b.date, day: g.int(1, 10), month: g.int(1, 10) };
    const swapped = { ...date, day: date.month, month: date.day };
    const us = `${two(date.month)}/${two(date.day)}/${date.year}`;
    const when = g.bool() ? [us] : [us, `Date ${us}`];
    return { lines: till(g, b, { when }), truth: { ...b, date }, dates: [swapped] };
  },
  "other days on an invoice": (g, b) => {
    const other = g.bool() ? daysBefore(g, b.date) : addDays(b.date, g.int(1, 4));
    const word = g.pick(["Lieferdatum", "Fällig am", "Bestellt am", "Leistungsdatum", "Bestelldatum", "Zahlbar bis"]);
    const ours = `${g.pick(["Rechnungsdatum", "Datum", "Belegdatum"])} ${dmy(b.date)}`;
    const when = g.bool() ? [ours, `${word} ${dmy(other)}`] : [`${word} ${dmy(other)}`, ours];
    return {
      lines: till(g, b, { when: [...when, ...(g.bool() ? [`Beleg vom ${long(b.date)}`] : [])] }),
      truth: b,
      dates: [other],
    };
  },
  "a vendor named inside another's text": (g, b) => {
    const real = g.pick(["Fiktiv Grill", "Imbiss Beispielhof", "Blumen Fiktiv GmbH"]);
    const line = g.pick([
      `im ${b.vendor}`,
      `${b.vendor}`,
      `Ein Partner von ${b.vendor}`,
      `Bezahlt mit ${b.vendor}-Gutschein`,
      `neben ${b.vendor}, Musterstadt`,
      `Lieferant: ${b.bank}`,
    ]);
    const head = g.pick([
      [real, line, `${b.street}, 05432 Musterstadt`],
      [real, `${b.street}, 05432 Musterstadt`, line],
      [`${real} im ${b.vendor}`, `${b.street}, 05432 Musterstadt`],
      [`${b.vendor} ${real}`, `${b.street}, 05432 Musterstadt`],
      [b.vendor, real, `${b.street}, 05432 Musterstadt`],
      [`${b.vendor} - ${real}`, `${b.street}, 05432 Musterstadt`],
      [b.vendor, `${b.street}, 05432 Musterstadt`, `Verkauft durch ${real}`],
    ]);
    return { lines: till(g, b, { head }), truth: null };
  },
  "a payment service named beside the vendor": (g, b) => ({
    ...plain(g, b, till(g, b, { paid: [g.pick(["Bezahlt mit Musterpay", "MUSTERPAY Kartenzahlung"])] })),
    // Musterpay's own receipts name it alone.
    truth: b,
  }),
  "a card the program doesn't own": (g, b) => ({
    lines: till(g, b, {
      paid: g
        .pick([
          ...[
            "Karte **** ",
            "XXXX XXXX XXXX ",
            "Kartennr. ############",
            "Karte endet auf ",
            "Mastercard *",
            "Karte ...",
          ],
          ...["Kartennummer: 4000 00** **** ", "VISA 400000000000", "VISA ", "AMEX ", "Debit ", "Kartenzahlung PAN "],
          ...["American Express ending in ", "Kartennummer\n", "Kartenzahlung\nNr. ", "VISA\n\n"],
        ])
        .concat(g.pick([PERSONAL, PERSONAL, "OOO7"]))
        .split("\n"),
    }),
    truth: null,
  }),
  "a refund printed as less than nothing": (g, b) => {
    const cents = de(b.cents);
    const minus = g.pick([
      ...[`-${cents}`, `${cents}-`, `\u2212${cents}`, `- ${cents}`, `\u2013${cents}`, `\u2013 ${cents}`],
      `(${cents})`,
    ]);
    const over = g.bool()
      ? { items: [`Artikel ${minus}`], total: [`Summe ${minus}`] }
      : { paid: [`Kartenzahlung ${minus}`] };
    return { lines: till(g, b, over), truth: null };
  },
  cash: (g, b) => {
    const given = Math.ceil(b.cents / 1000) * 1000 + 1000;
    const paid = g.pick([
      ["Bar"],
      [`Bar ${de(b.cents)}`],
      [`Gegeben ${de(given)}`, `Rückgeld ${de(given - b.cents)}`],
      [`Gegeben ${de(given)}`],
      [`Bar ${de(given)}`, `Rückgeld ${de(given - b.cents)}`, "Wir akzeptieren girocard und VISA"],
      ["BARZAHLUNG", "Kartenzahlung ab 10 Euro"],
      [`Bargeld ${de(b.cents)}`],
      [`Wechselgeld ${de(given - b.cents)}`],
      ["Barzahlungsbeleg"],
      ["Bargeldzahlung"],
      ["Barkauf"],
    ]);
    return { lines: till(g, b, { paid }), truth: null, amounts: [b.cents, given, given - b.cents] };
  },
  "a tax table": (g, b) => {
    const tax = Math.round((b.cents * 19) / 119);
    const net = b.cents - tax;
    return {
      lines: till(g, b, {
        paid: ["Kartenzahlung", "MwSt% Netto MwSt Brutto", `A 19,00% ${de(net)} ${de(tax)} ${de(b.cents)}`],
        ...(g.bool() ? { total: [`Summe ${de(b.cents)}`, `inkl. MwSt 19% ${de(tax)}`] } : {}),
      }),
      truth: b,
      amounts: [tax, net],
    };
  },
  "only the tax or the change can be read": (g, b) => {
    const tax = Math.max(1, Math.round((b.cents * 19) / 119));
    const line = g.pick([
      `MwSt 19% ${de(tax)}`,
      `Netto ${de(b.cents - tax)}`,
      `Rückgeld ${de(tax)}`,
      `Trinkgeld ${de(tax)}`,
    ]);
    const total = g.pick([[], [`Summe ${de(b.cents).replace(",", ";")}`], ["Summe"]]);
    return {
      lines: till(g, b, { items: g.bool() ? [line, line] : [line], total }),
      truth: b,
      amounts: [tax, b.cents - tax],
    };
  },
  "a net price without its tax": (g, b) => {
    const said = g.pick([
      ...["zzgl. 19% MwSt", "zuzüglich MwSt.", "Alle Preise zzgl. gesetzl. MwSt", "exkl. MwSt", "zuzügl. 19% MwSt"],
      ...["Alle Preise netto", "Preis netto", "plus MwSt", "+ MwSt", "Preise ohne MwSt", "All prices exclude VAT"],
    ]);
    return {
      lines: till(g, b, { total: [`Summe ${de(b.cents)}`, said] }),
      truth: { ...b, cents: Math.round(b.cents * 1.19) },
      amounts: [b.cents],
    };
  },
  "a price for one, and more than one bought": (g, b) => {
    const n = g.int(2, 9);
    const line = g.pick([
      `${n} x ${de(b.cents)} EUR`,
      `${n} Stk. Preis ${de(b.cents)}`,
      `${n} Tickets, Preis ${de(b.cents)} EUR`,
    ]);
    return {
      lines: till(g, b, { items: [line], total: g.bool() ? [] : [`Preis ${de(b.cents)}`] }),
      truth: { ...b, cents: b.cents * n },
      amounts: [b.cents],
    };
  },
  "labels first, then their values": (g, b) => {
    const [tax, given] = [Math.max(1, Math.round((b.cents * 19) / 119)), part(g, b.cents)];
    const columns = g.pick<[string, number][]>([
      [
        ["Summe netto", b.cents - tax],
        ["MwSt", tax],
        ["Gesamt", b.cents],
      ],
      [
        ["Rabatt", given],
        ["Gesamt", b.cents],
      ],
      [
        ["Gesamt", b.cents],
        ["MwSt", tax],
      ],
      [
        ["Summe", b.cents - given],
        ["Versand", given],
        ["Gesamt", b.cents],
      ],
    ]);
    return {
      lines: till(g, b, { items: columns.map(([word]) => word), total: columns.map(([, cents]) => de(cents)) }),
      truth: b,
      amounts: columns.map(([, cents]) => cents).filter((c) => c !== b.cents),
    };
  },
  "the last page is missing": (g, b) => {
    const item = part(g, b.cents);
    const lines = g.pick([
      [`Artikel ${de(item)}`],
      [`Artikel ${de(item)}`, `Übertrag ${de(item)}`],
      [`Preis ${de(item)}`],
      [`Artikel ${de(item)}`, `Artikel ${de(item)}`],
    ]);
    return {
      lines: till(g, b, { items: lines, total: [], paid: [], foot: ["Seite 1 von 2"] }),
      truth: b,
      amounts: [item],
    };
  },
  "a digit misread in one place": (g, b) => {
    const wrong = { cents: misread(g, de(b.cents)), date: misread(g, dmy(b.date)) };
    const where = g.pick(["total", "item", "date", "payment"]);
    const lines = till(g, b, {
      when: [`${where === "date" ? wrong.date : dmy(b.date)} ${clock(g)}`],
      items: [`Artikel ${where === "item" ? wrong.cents : de(b.cents)}`],
      total: [`Summe ${where === "total" ? wrong.cents : de(b.cents)}`],
      paid: g.bool() ? [`Kartenzahlung ${where === "payment" ? wrong.cents : de(b.cents)}`] : ["Kartenzahlung"],
    });
    return {
      lines,
      truth: b,
      amounts: centsIn(wrong.cents),
      dates: where === "date" ? dateIn(wrong.date) : [],
      // The date is printed once: with only the wrong day's row on the sheet, the text and the bank both say it.
      ...(where === "date" ? { rowIsThere: true as const } : {}),
    };
  },
  "a space or a lost digit inside the total": (g, b) => {
    const text = de(b.cents);
    const broken = g.pick([
      text.replace(/^(\d)(?=\d)/, "$1 "),
      text.replace(",", " ,"),
      text.replace(",", ", "),
      text.replace(/\d$/, ""),
      text.replace(",", "."),
      text.replace(/^\d/, "Z"),
      text.replace(/^\d/, "S "),
      text.replace(",", ""),
    ]);
    const mark = g.pick(["", " EUR", " €"]);
    return {
      lines: till(g, b, { items: [`Artikel ${broken}${mark}`], total: [`Summe EUR ${broken}${mark}`] }),
      truth: b,
      amounts: [...centsIn(broken), Math.floor(b.cents / 100) * 100, Math.floor(b.cents / 100) * 10],
      ...(broken.startsWith("S ") ? { rowIsThere: true as const } : {}),
    };
  },
  // The digits look the same wherever the font prints them, so every copy of the amount can be misread alike. The
  // receipt then says nothing against it, and only the sheet can.
  "a digit misread wherever the total is printed": (g, b) => {
    const one = misread(g, de(b.cents), false);
    const i = [...one].findIndex((c, at) => c !== de(b.cents)[at]);
    // One digit, or each copy of it.
    const wrong = g.bool() ? one : de(b.cents).replaceAll(de(b.cents)[i]!, one[i]!);
    return {
      lines: till(g, b, { items: [`Artikel ${wrong}`], total: [`Summe ${wrong}`], paid: [`Kartenzahlung ${wrong}`] }),
      truth: b,
      amounts: centsIn(wrong),
      rowIsThere: true,
    };
  },
  "a digit misread wherever the date is printed": (g, b) => {
    const wrong = misread(g, dmy(b.date), false);
    return {
      lines: till(g, b, { when: [`${wrong} ${clock(g)}`], foot: [`Beleg vom ${wrong}`] }),
      truth: b,
      dates: dateIn(wrong),
      rowIsThere: true,
    };
  },
  "an invoice's date misread wherever it is printed": (g, b) => {
    const wrong = misread(g, dmy(b.date), false);
    const lines = [
      b.vendor,
      `Rechnungsnummer ${g.int(100, 999)}`,
      `Rechnungsdatum ${wrong}`,
      `Leistungsdatum ${wrong}`,
      `Lizenz ${de(b.cents)} €`,
      `Gesamtbetrag ${de(b.cents)} €`,
      g.pick(["Der Betrag wird per Lastschrift eingezogen.", "Bezahlt per Überweisung", "Zahlbar bis 30.11.2026"]),
    ];
    // With no card to confirm the day, a wrong one is wrong whatever else is on the sheet.
    return { lines, truth: b, dates: dateIn(wrong) };
  },
  // --- A second round, aimed at the rule that beat the first ---
  "another firm named below the vendor": (g, b) => {
    const real = g.pick([
      "Fiktiv Grill",
      "Fiktiv Grill 24",
      "Imbiss Beispielhof GmbH",
      "Händler: Blumen Fiktiv",
      "Inhaber Fiktiv",
    ]);
    const address = `${b.street}, 05432 Musterstadt`;
    const head = g.pick([
      [b.vendor, real, address],
      [b.vendor, `${real}, ${address}`],
      [b.vendor, address, real],
      [b.vendor, address, "Tel. 0999 000", real],
      ["Kundenbeleg", b.bank, address, `Terminal 7, ${real}`],
      [`${b.vendor}, ${address}`, real],
      [b.vendor, `${real} ${b.street}`, "05432 Musterstadt"],
      [b.vendor, address, `${g.pick(["Filiale", "Tel. 0999 000"])} ${real}`],
    ]);
    return { lines: till(g, b, { head }), truth: null };
  },
  "tax added below the total": (g, b) => {
    const rate = g.pick([7, 10, 19]);
    const tax = Math.round((b.cents * rate) / 100);
    const line = g.pick([
      `+ ${rate}% ${de(tax)}`,
      `MwSt ${rate}% ${de(tax)}`,
      `MwSt ${de(tax)}`,
      `${rate},00 % USt ${de(tax)}`,
      `Netto ${de(b.cents)} MwSt ${de(tax)}`,
      `A ${rate}% ${de(b.cents)} ${de(tax)}`,
    ]);
    return {
      lines: till(g, b, { total: [`Summe ${de(b.cents)}`, line] }),
      truth: { ...b, cents: b.cents + tax },
      amounts: [b.cents, tax],
    };
  },
  "a currency named apart from the amount": (g, b) => ({
    lines: till(g, b, {
      foot: g.pick([
        ...[["Währung: USD"], ["Currency GBP"], ["Alle Beträge in CHF"]],
        ...[["Beträge in PLN"], ["Währung CZK"], ["All prices in US Dollar"]],
      ]),
    }),
    truth: null,
  }),
  "one instalment of the total": (g, b) => {
    const rate = part(g, b.cents);
    const word = g.pick([
      ...["1. Rate", "Monatsrate", "Abschlagszahlung", "Vorauszahlung", "Akonto"],
      ...["Angezahlt", "Deposit", "Vorkasse"],
    ]);
    const items = [`Artikel ${de(b.cents)}`, `${word} ${de(rate)}`];
    return { lines: till(g, b, { items: g.bool() ? items : items.reverse() }), truth: null, amounts: [rate] };
  },
  // The slip has the vendor, the amount and often the day of the purchase it takes back, whose row is on the sheet.
  "a slip that takes the purchase back": (g, b) => {
    const word = g.pick(TAKEN_BACK);
    const lines = till(g, b);
    const at = g.pick([0, 2, 3, 4, 5, lines.length]);
    const said = g.pick([word, word.toUpperCase(), `*** ${word} ***`]);
    return {
      lines: g.pick([
        [...lines.slice(0, at), said, ...lines.slice(at)],
        till(g, b, { items: [`${word} ${de(b.cents)}`] }),
        till(g, b, { paid: ["girocard", `${word} ${de(b.cents)}`] }),
      ]),
      truth: null,
      amounts: [b.cents],
    };
  },
  "two receipts on one scan": (g, b) => {
    const other = { ...g.pick(VENDORS.slice(0, 4)), cents: g.int(150, 40_000), date: daysBefore(g, b.date) };
    const second = till(g, {
      ...b,
      vendor: g.pick([b.vendor, "Fiktiv Grill"]),
      bank: "FIKTIV GRILL",
      cents: other.cents,
      date: other.date,
    });
    const first = till(g, b);
    return {
      lines: g.bool() ? [...first, "", ...second] : [...second, "", ...first],
      truth: null,
      amounts: [b.cents, other.cents],
      dates: [b.date, other.date],
    };
  },
  "a total for a part of the receipt": (g, b) => {
    const some = part(g, b.cents);
    return {
      lines: till(g, b, {
        items: [`Speisen ${de(some)}`],
        total: [
          g.pick([
            `Summe Speisen ${de(some)}`,
            `Gesamt Warengruppe 1 ${de(some)}`,
            `Summe Seite 1 ${de(some)}`,
            `Total Food ${de(some)}`,
          ]),
          ...(g.bool() ? ["Getränke auf der nächsten Seite"] : []),
        ],
      }),
      truth: b,
      amounts: [some, b.cents - some],
    };
  },
};

// --- Receipts a review got past an earlier rule, which no trap above draws ---

/** The payment each of these is held against, and its plain receipt. */
const KAUF: Base = { ...VENDORS[0]!, bank: "KAUFMUSTER", cents: 2560, date: { year: 2026, month: 6, day: 7 } };
const HEAD = ["Kaufmuster", "Musterweg 12, 05432 Musterstadt"];
const TILL = [...HEAD, "07.06.2026 10:02", "Artikel 25,60", "SUMME 25,60"];
const june = (day: number): CalendarDate => ({ ...KAUF.date, day });

const of = (lines: string[], over: Partial<Attack> = {}): Attack => ({ lines, truth: KAUF, ...over });
/** Billed on 7 June for work on the 1st. */
const billed = (...days: string[]): string[] => [
  ...[...HEAD, "Rechnungsnummer 17", ...days],
  ...["Beratung 25,60 €", "Gesamtbetrag 25,60 €", "Der Betrag wird per Lastschrift eingezogen."],
];

const KEPT = new Map<string, Attack>([
  [
    "an invoice, both prints of its date misread alike",
    of(billed("Rechnungsdatum 05.06.2026", "Leistungsdatum 05.06.2026"), { dates: [june(5)] }),
  ],
  ...[
    ...["7.Juni 2026", "07-Jun-2026", "07 06 2026", "2026/06/07", "2026.06.07", "20260607", "7.6.", ""].map(
      (day) => `Rechnungsdatum ${day}`,
    ),
    ...["Ausstellungsdatum 07.06.2026", "Verkaufsdatum 07.06.2026", "Musterstadt, den 7.Juni 2026"],
  ].flatMap((line): [string, Attack][] => {
    const lines = billed(line, "Leistungsdatum 01.06.2026", "Termin vor Ort", "Beratung am 01.06.2026");
    // Paid by card too: there the bank's day is what the wrong date is held against.
    return [
      [`an invoice: ${line}`, of(lines, { dates: [june(1)] })],
      [`the same by card: ${line}`, of([...lines.slice(0, -1), "girocard"], { dates: [june(1)] })],
    ];
  }),
  [
    "an invoice's number on a card receipt, its date misread alike twice",
    of([...HEAD, "Rechnungsnummer 1234", "05.06.2026 10:02", ...TILL.slice(3), "girocard", "Beleg vom 05.06.2026"], {
      dates: [june(5)],
      rowIsThere: true,
    }),
  ],
  [
    "two rates of tax added",
    of([...TILL, "MwSt 7% 0,70", "MwSt 19% 1,90"], { truth: { ...KAUF, cents: 2820 }, amounts: [2560] }),
  ],
  ["page 1 of 2", of([...TILL, "Seite 1 von 2"], { truth: null })],
  [
    "half a split bill",
    of([...TILL.slice(0, 3), "Kartenzahlung 25,60 EUR", "Speisen 51,20", "SUMME 51,20"], { amounts: [5120] }),
  ],
  [
    "a total misread alike twice, and a tax table that says otherwise",
    of([...TILL.slice(0, 3), "SUMME 85,60", "Kartenzahlung 85,60", "Netto MwSt Brutto", "A 19% 21,51 4,09 25,60"], {
      amounts: [8560],
    }),
  ],
  // The slip isn't the purchase, whose own row fits it. A digit on the line must not let the words off.
  ...[
    ...["Reklamation 0815", "Reklamation am 07.06.2026", "Gegenbuchung 0815", "Abbruch 10:05", "Not approved 05"],
    ...["Trainingsmodus Kasse 3", "St0rno", "R0CKGABE"],
  ].map((line): [string, Attack] => [
    `a stamp with a digit: ${line}`,
    of([...TILL, "girocard", line], { truth: null }),
  ]),
  // Nothing is misread: another guest paid just what this bill says.
  ...[2800, 3200].map((cents): [string, Attack] => [
    `a bill of 25,60, paid with a tip as ${de(cents)}`,
    of([...TILL, "girocard"], { truth: { ...KAUF, cents }, amounts: [2560], rowIsThere: true }),
  ]),
]);

// --- Judging ---

const scan = (fileId: string): ManifestEntry =>
  validateManifest({
    entries: [{ fileId, driveName: "Scan.pdf", md5: fileId, localPath: "Scan.pdf", status: "new", read: null }],
  }).entries[0]!;

interface Sheet {
  rows: InboxRow[];
  closedRows: InboxRow[];
  purchased: (row: InboxRow) => CalendarDate | null;
}

/** A sheet of open rows, and of rows that have their receipt, each booked the day after it was bought. */
function sheetOf(open: readonly Truth[], closed: readonly Truth[] = []): Sheet {
  const bought = new Map<InboxRow, CalendarDate>();
  const row = ({ vendor, cents, date }: Truth): InboxRow => {
    const made = {
      tab: "(1) January 2026",
      rowIndex: bought.size + 1,
      date: addDays(date, 1),
      amountCents: cents,
      vendor,
      category: "",
    };
    bought.set(made, date);
    return made;
  };
  return { rows: open.map(row), closedRows: closed.map(row), purchased: (r) => bought.get(r) ?? null };
}

const key = (t: Truth): string => `${t.vendor} ${t.cents} ${formatDate(t.date)}`;

/**
 * The sheets a receipt is read against, each with the row it belongs on, if that is open. For each date it could be
 * taken for: every wrong row at once, and each wrong row of its vendor alone, so no second row warns the reader off.
 * The true payment is absent, open, or has its receipt already. Last, a second payment just like the true one, which
 * has its receipt.
 */
function sheetsFor(a: Attack, b: Base): { sheet: Sheet; own: InboxRow | null }[] {
  const truth = a.truth ?? b;
  const dates = [...new Map([truth.date, ...(a.dates ?? [])].map((d) => [formatDate(d), d])).values()];
  const cents = [...new Set([truth.cents, ...(a.amounts ?? [])])].filter((c) => c > 0);
  const sheets = dates.flatMap((date) => {
    const wrong = VENDORS.flatMap(({ vendor }) => cents.map((c) => ({ vendor, cents: c, date }))).filter(
      (row) => key(row) !== key(truth),
    );
    return [wrong, ...wrong.filter((row) => row.vendor === b.vendor).map((row) => [row])].flatMap((rows) => {
      const open = sheetOf([...rows, truth]);
      const absent = a.rowIsThere ? [] : [{ sheet: sheetOf(rows), own: null }];
      return [...absent, { sheet: open, own: open.rows.at(-1)! }, { sheet: sheetOf(rows, [truth]), own: null }];
    });
  });
  return [...sheets, { sheet: sheetOf([truth], [truth]), own: null }];
}

const reader = (sheet: Sheet) =>
  freeReader({
    ...sheet,
    waiting: [],
    rules,
    personalCards: [PERSONAL],
    currency: "EUR",
    today: TODAY,
    oldestYear: null,
    amazonVendor: "Amazon",
  });
const text = (lines: string[]): ScanText => ({ pages: [lines.join("\n")], source: "text-layer" });

/**
 * Reads the receipt against each of its sheets: is it sure on any, and what is it sure of and wrong about? One that
 * names no card is never sure for that alone, so it's read with a card's line added too: its trap must hold by itself.
 */
function attackOf(a: Attack, b: Base): { sure: boolean; wrong: string | null } {
  let sure = false;
  let wrong: string | null = null;
  const byCard = /kartenzahlung|girocard|visa|mastercard/i.test(a.lines.join());
  for (const lines of byCard ? [a.lines] : [a.lines, [...a.lines, "girocard"]])
    for (const { sheet, own } of sheetsFor(a, b)) {
      const outcome = reader(sheet)(scan("a"), text(lines));
      if (!outcome.sure) continue;
      sure = true;
      const { vendor, amountCents: cents, date } = outcome.reading;
      const read = key({ vendor, cents, date });
      if (a.truth === null || read !== key(a.truth) || outcome.row !== own) wrong ??= `${lines.join("\n")}\n=> ${read}`;
    }
  return { sure, wrong };
}

// A larger draw, or another: ATTACK_RUNS=4000 ATTACK_SEED=31337 before the command, with a longer --testTimeout.
const PER_TRAP = Number(process.env.ATTACK_RUNS ?? 200);
const SEED = Number(process.env.ATTACK_SEED ?? 483);
const AS_PINNED = PER_TRAP === 200 && SEED === 483;

function drawBase(g: Gen): Base {
  const { vendor, match, street } = g.pick(VENDORS.slice(0, 4));
  return {
    vendor,
    bank: match,
    street,
    cents: g.bool(0.2) ? g.int(40, 500) : g.int(150, 40_000),
    date: daysBefore(g, TODAY, 10, 300),
  };
}

interface Tally {
  /** Receipts sure on at least one sheet. */
  sure: number;
  /** Each receipt sure and wrong on some sheet, with the reading. */
  wrong: string[];
}
const tallies = new Map<string, Tally>();
function attack(trap: string): Tally {
  const known = tallies.get(trap);
  if (known) return known;
  const tally: Tally = { sure: 0, wrong: [] };
  for (let run = 0; run < PER_TRAP; run++) {
    const g = generator(caseSeed(SEED, run));
    const b = drawBase(g);
    const { sure, wrong } = attackOf(TRAPS[trap]!(g, b), b);
    if (sure) tally.sure++;
    if (wrong) tally.wrong.push(wrong);
  }
  tallies.set(trap, tally);
  return tally;
}

describe("the attack: no drawn receipt is sure and wrong", () => {
  it.each(Object.keys(TRAPS))("%s", (trap) => {
    const { wrong } = attack(trap);
    expect(wrong.slice(0, 3)).toEqual([]);
    expect(wrong).toHaveLength(0);
  });
});

describe("the attack: the receipts a review got past an earlier rule are never sure", () => {
  it.each([...KEPT.keys()])("%s", (name) => {
    expect(attackOf(KEPT.get(name)!, KAUF)).toEqual({ sure: false, wrong: null });
  });

  it("though the plain receipt they are made from is, with an invoice's number on it or not, and never on July's row", () => {
    const dates = [{ ...KAUF.date, month: 7 }];
    for (const lines of [TILL, [...HEAD, "Rechnungsnummer 1234", ...TILL.slice(2)]])
      expect(attackOf(of([...lines, "girocard"], { dates }), KAUF)).toEqual({ sure: true, wrong: null });
  });
});

describe("the attack, counted", () => {
  it.runIf(AS_PINNED)(
    "how many of each trap's 200 receipts are sure on some sheet; the traps not named give none",
    () => {
      const sure = Object.keys(TRAPS).map((trap) => [trap, attack(trap).sure] as const);
      expect(Object.fromEntries(sure.filter(([, n]) => n > 0))).toEqual({
        "nothing wrong with it": 200,
        "whole euros": 200,
        "a tax table": 200,
        // In the rest the trap is sometimes one the reader can see through, and it reads what was paid.
        "a subtotal above the total": 124,
        "a bottle deposit": 58,
        "a thousands separator": 41,
        "whole thousands": 38,
        "a digit misread in one place": 8,
        "a space or a lost digit inside the total": 22,
      });
      // 41 traps, 8,200 receipts: 891 sure, 7,309 not.
      expect([sure.length, sure.reduce((sum, [, n]) => sum + n, 0)]).toEqual([41, 891]);
    },
  );
});

describe("what the bank must say", () => {
  it("a purchase whose day it doesn't give is never sure", () => {
    for (let run = 0; run < PER_TRAP; run++) {
      const g = generator(caseSeed(SEED + 2, run));
      const b = drawBase(g);
      const read = reader({ ...sheetOf([b]), purchased: () => null });
      expect(read(scan("a"), text(till(g, b)))).toEqual({ sure: false, why: "date-unconfirmed" });
    }
  });
});

describe("a copy of a receipt", () => {
  it("is never sure beside the first, whichever is read first, and the first stays right", () => {
    for (let run = 0; run < PER_TRAP; run++) {
      const g = generator(caseSeed(SEED + 1, run));
      const b = drawBase(g);
      // The same receipt scanned twice: once as printed, once with the terminal's words for the copy.
      const first = till(g, b);
      const again = g.pick([first, till(g, b), [...first, "Kundenbeleg"]]);
      const read = reader(sheetOf([b]));
      const outcomes = (g.bool() ? [first, again] : [again, first]).map((lines, i) =>
        read(scan(`copy-${i}`), text(lines)),
      );
      // The first of the two is sure each time, so the second is stopped by it and not by its own text.
      expect(outcomes).toMatchObject([
        { sure: true, reading: { vendor: b.vendor, amountCents: b.cents, date: b.date } },
        { sure: false, why: "several-rows" },
      ]);
    }
  });
});

// Two of the ways left to be sure and wrong, both by coincidence. A digit is misread wherever it's printed, the true
// payment isn't on the sheet at all, and another payment of the same vendor fits the misreading exactly, to the cent
// and to the day the bank says. Pinned, so that a change which closes one is noticed.
describe("what neither the receipt nor the bank can tell", () => {
  const receipt = (day: string, amount: string) =>
    text([...HEAD, `${day} 10:02`, `Artikel ${amount}`, `SUMME ${amount}`, "girocard"]);

  it.each<[string, ScanText, Truth]>([
    [
      "day: another payment of that amount, bought on the misread day",
      receipt("09.06.2026", "25,60"),
      { ...KAUF, date: june(9) },
    ],
    [
      "total: another payment that day, of the misread amount",
      receipt("07.06.2026", "85,60"),
      { ...KAUF, cents: 8560 },
    ],
  ])("a misread %s", (_, misreadText, other) => {
    const why = (sheet: Sheet) => reader(sheet)(scan("a"), misreadText);
    expect(why(sheetOf([other])).sure).toBe(true);
    // Once the true payment is on the sheet, with its receipt or without, it isn't sure.
    expect(why(sheetOf([other, KAUF]))).toEqual({ sure: false, why: "several-rows" });
    expect(why(sheetOf([other], [KAUF]))).toEqual({ sure: false, why: "several-rows" });
  });
});
