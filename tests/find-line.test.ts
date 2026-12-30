// findLines: the bank line a receipt belongs to, from its text. Made-up receipts of many shapes, and
// what each must give: the line, how it was found, the answer and the reading. Synthetic data only.

import { describe, expect, it } from "vitest";
import { type CalendarDate, formatDate, parseDate } from "../src/shared/dates";
import { formatMoney } from "../src/shared/money";
import {
  type FindLineContext,
  findLines,
  type FoundLines,
  LINE_ANSWERS,
  type LineAnswer,
} from "../src/shared/reading/free/find-line";
import { type BankLine, type Look, pointsOf } from "../src/shared/reading/free/line-look";
import { validateManifest } from "../src/tools/receipts-inbox/manifest";
import { fileEdges } from "./helpers/source-imports";

const TODAY = parseDate("02.11.2026");
const context: FindLineContext = {
  rules: [
    { match: "BB BACKWAREN", vendor: "Beispiel Bäckerei" },
    { match: "KAUFMUSTER", vendor: "Kaufmuster" },
  ],
  personalCards: ["0007"],
  today: TODAY,
  oldestYear: null,
};

/** A card payment, booked the day after it was made. */
function card(vendor: string, day: string, cents: number, time = "12:31:05", over: Partial<BankLine> = {}): BankLine {
  const date = parseDate(day);
  return {
    vendor,
    counterparty: vendor.toUpperCase(),
    booked: { ...date, day: date.day + 1 },
    amountCents: cents,
    foreignCents: null,
    bought: { date, time },
    texts: [],
    filled: false,
    ...over,
  };
}

/** A direct debit: the bank gives no day it was bought, and a purpose with the invoice's number. */
function debit(vendor: string, booked: string, cents: number, purpose: string): BankLine {
  return { ...card(vendor, booked, cents), booked: parseDate(booked), bought: null, texts: [purpose, ""] };
}

const BAKERY = card("Beispiel Bäckerei", "05.10.2026", 1340);
/** Other lines, none of which shares an amount or a day with a receipt below by design. */
const OTHERS = [
  card("Kaufmuster", "02.10.2026", 3388, "09:15:40"),
  card("Muster Café", "07.10.2026", 1850, "16:02:44"),
  card("Beispiel Bäckerei", "12.10.2026", 990, "08:00:10"),
  debit("Musterwerke", "15.10.2026", 8400, "Rechnung MW-2026-1010 Strom"),
];

const find = (text: string | string[], lines: readonly BankLine[] = [BAKERY, ...OTHERS]): FoundLines<BankLine> =>
  findLines([{ id: "a", pages: [typeof text === "string" ? text : text.join("\n")] }], lines, context)[0]!;

const look = (over: Partial<Look> = {}): Look => ({
  amount: "none",
  date: "none",
  vendor: "none",
  minute: false,
  reference: false,
  ...over,
});

describe("the points", () => {
  it.each<[Partial<Look>, number]>([
    [{}, 0],
    [{ amount: "total" }, 4],
    [{ amount: "printed" }, 3],
    [{ amount: "slip" }, 2],
    [{ date: "bought" }, 2],
    [{ date: "near-booking" }, 2],
    [{ date: "day-off" }, 1],
    [{ date: "weeks" }, 0.5],
    [{ date: "no-date" }, 0.5],
    [{ vendor: "name" }, 2],
    [{ vendor: "word" }, 1.5],
    [{ reference: true }, 2],
    [{ date: "bought", minute: true }, 3],
    // The minute says nothing on another day.
    [{ date: "day-off", minute: true }, 1],
    [{ amount: "total", date: "bought", vendor: "name", minute: true, reference: true }, 11],
  ])("%j gives %d", (over, points) => {
    expect(pointsOf(look(over))).toBe(points);
  });
});

describe("a receipt whose line is there", () => {
  it("is suggested its line, with how it was found and what it reads as", () => {
    const text = [
      "Beispiel Bäckerei",
      "Musterweg 1, 12345 Musterstadt",
      "05.10.2026 12:31",
      "2 Brote 13,40",
      "Summe 13,40 EUR",
      "girocard **** 4321",
    ];
    const { id, answer, lines } = find(text);
    expect([id, answer]).toEqual(["a", "suggested"]);
    expect(lines[0]).toEqual({
      line: BAKERY,
      points: 9,
      look: { amount: "total", date: "bought", vendor: "name", minute: true, reference: false },
      reading: {
        vendor: "Beispiel Bäckerei",
        date: parseDate("05.10.2026"),
        amountCents: 1340,
        paidCents: null,
        kind: "receipt",
        paidBy: "card",
        card: "4321",
      },
    });
    // The caller's own line, so it can tell which row it is.
    expect(lines[0]!.line).toBe(BAKERY);
  });

  const HEAD = "Beispiel Bäckerei";
  const DAY = "05.10.2026";
  it.each<[string, string[]]>([
    ["a total with the mark before", [HEAD, DAY, "Gesamtbetrag € 13,40"]],
    ["a total with the mark after", [HEAD, DAY, "Zu zahlen: 13,40 €"]],
    ["a total on the line below its word", [HEAD, DAY, "SUMME", "13,40"]],
    ["a total with a point", [HEAD, DAY, "Total EUR 13.40"]],
    ["a total beside a card's name", [HEAD, DAY, "Mastercard 13,40"]],
    ["a tax table around it", [HEAD, DAY, "Summe 13,40", "Netto 12,52 MwSt 7% 0,88"]],
    ["a short year", [HEAD, "05.10.26", "Summe 13,40"]],
    ["a German month", [HEAD, "5. Oktober 2026", "Summe 13,40"]],
    ["a short German month", [HEAD, "05 Okt 2026", "Summe 13,40"]],
    ["an English date", [HEAD, "October 5, 2026", "Total 13.40"]],
    ["an ISO date", [HEAD, "2026-10-05", "Summe 13,40"]],
    ["an American date", [HEAD, "10/05/2026", "Total 13.40"]],
    ["a day with no year", [HEAD, "Montag, 05.10.", "Summe 13,40"]],
    ["a name in capitals with the umlaut written out", ["BEISPIEL BAECKEREI GMBH", DAY, "Summe 13,40"]],
    ["a name with the umlaut dropped", ["Beispiel Backerei", DAY, "Summe 13,40"]],
    ["the bank's name for it", ["BB Backwaren", DAY, "Summe 13,40"]],
    ["one word of its name", ["Bäckerei am Markt", DAY, "Summe 13,40"]],
    ["one word of its name, its last letter misread", ["Die Backerel", DAY, "Summe 13,40"]],
    ["one word of its name, its first letter misread", ["Die Hackerei", DAY, "Summe 13,40"]],
    ["no word for the total, the name and the day and minute", [HEAD, `${DAY} 12:32`, "Brot 13,40", "Marken 20,00"]],
  ])("finds it from %s", (_, text) => {
    const { answer, lines } = find(text);
    expect([answer, lines[0]?.line]).toEqual(["suggested", BAKERY]);
  });

  it.each<[string, string]>([
    ["O for 0", "Summe 13,4O"],
    ["l for 1", "Summe l3,40"],
    ["a space for the comma", "Summe 13 40 EUR"],
    ["a space after the comma", "Summe 13, 40"],
  ])("finds it with a slip of the reader: %s", (_, total) => {
    const { answer, lines } = find(["Beispiel Bäckerei", "05.10.2026 12:31", total]);
    expect([answer, lines[0]!.line, lines[0]!.look.amount]).toEqual(["suggested", BAKERY, "slip"]);
    expect(lines[0]!.reading.amountCents).toBe(1340);
  });

  it("offers it, and doesn't suggest it, when the comma is lost altogether", () => {
    const { answer, lines } = find(["Beispiel Bäckerei", "05.10.2026 12:31", "Summe 1340"]);
    expect([answer, lines[0]!.line, lines[0]!.look.amount]).toEqual(["not-yet", BAKERY, "none"]);
  });

  it("isn't misled by a price that is another line's amount", () => {
    const { answer, lines } = find([
      "Beispiel Bäckerei",
      "05.10.2026",
      "Torte 18,50",
      "Rabatt -4,30",
      "Summe 13,40",
      "Punktestand 33,88",
    ]);
    expect([answer, lines[0]!.line]).toEqual(["suggested", BAKERY]);
  });

  it("finds a payment in another currency by its amount in that currency, and reads it as what the bank took", () => {
    const hotel = card("Example Hotel", "20.10.2026", 9245, "18:00:00", { foreignCents: 10000 });
    const { answer, lines } = find(["Example Hotel", "October 20, 2026", "Total $100.00"], [hotel, ...OTHERS]);
    expect([answer, lines[0]!.line, lines[0]!.look.amount]).toEqual(["suggested", hotel, "total"]);
    expect(lines[0]!.reading).toMatchObject({ amountCents: 9245, paidCents: null });
  });

  it("finds an invoice by its number, whatever day the bank took it", () => {
    const { answer, lines } = find([
      "Rechnungsnummer MW-2026-1010",
      "Rechnungsdatum 20.09.2026",
      "Musterwerke",
      "Gesamtbetrag 84,00 €",
      "Der Betrag wird per Lastschrift eingezogen.",
    ]);
    expect([answer, lines[0]!.line, lines[0]!.look]).toEqual([
      "suggested",
      OTHERS[3],
      { amount: "total", date: "weeks", vendor: "name", minute: false, reference: true },
    ]);
    expect(lines[0]!.reading).toMatchObject({
      date: parseDate("20.09.2026"),
      kind: "invoice",
      paidBy: "transfer",
      card: null,
    });
  });

  it("counts a number two lines have for neither", () => {
    const [first, second] = ["15.09.2026", "15.10.2026"].map((d) => debit("Musterwerke", d, 8400, "Kunde K-778812"));
    const text = ["Musterwerke", "Kunde K-778812", "15.10.2026", "Summe 84,00"];
    const { answer, lines } = find(text, [first!, second!]);
    expect([answer, lines[0]!.line, lines[0]!.look.reference]).toEqual(["suggested", second, false]);
  });

  it("takes an amount in a line's Details for no reference number", () => {
    const text = ["Muster Café", "13.10.2026", "Summe 120,00"];
    const texts = ["Receipt €116.00; charge €120.00: tip"];
    const [before, own] = [
      card("Muster Café", "15.09.2026", 12000, "18:02:44", { texts, filled: true }),
      card("Muster Café", "13.10.2026", 12000),
    ];
    expect(find(text, [before]).lines[0]!.look.reference).toBe(false);
    expect(find(text, [before, own])).toMatchObject({ answer: "suggested", lines: [{ line: own }, { line: before }] });
  });

  it("takes a word of three vendors for a town, not a name", () => {
    const lines = ["Druck Musterstadt", "Garten Musterstadt", "Taxi Musterstadt"].map((v, i) =>
      card(v, `0${i + 1}.10.2026`, 1000 + i),
    );
    expect(find(["Musterstadt", "Summe 10,00"], lines).lines[0]!.look.vendor).toBe("none");
    expect(find(["Musterstadt", "Summe 10,00"], lines.slice(0, 2)).lines[0]!.look.vendor).toBe("word");
  });
});

describe("two payments to one vendor on one day", () => {
  const MORNING = card("Muster Café", "13.10.2026", 1850, "09:31:05");
  const EVENING = card("Muster Café", "13.10.2026", 1850, "18:02:44");

  it("the minute tells them apart", () => {
    const { answer, lines } = find(["Muster Café", "13.10.2026 18:03", "Summe 18,50"], [MORNING, EVENING]);
    expect([answer, lines[0]!.line]).toEqual(["suggested", EVENING]);
  });

  it("without the minute neither is suggested, and both are offered", () => {
    const { answer, lines } = find(["Muster Café", "13.10.2026", "Summe 18,50"], [MORNING, EVENING]);
    expect(answer).toBe("as-good");
    expect(lines.map((l) => l.line)).toEqual([MORNING, EVENING]);
  });

  it("the one with no receipt yet is offered first", () => {
    const filled = { ...MORNING, filled: true };
    const { answer, lines } = find(["Muster Café", "13.10.2026", "Summe 18,50"], [filled, EVENING]);
    expect([answer, lines.map((l) => l.line)]).toEqual(["as-good", [EVENING, filled]]);
  });
});

describe("a receipt whose line isn't there, or is taken", () => {
  const RECEIPT = ["Beispiel Bäckerei", "05.10.2026 12:31", "Summe 13,40", "girocard"];

  it("a filled line that fits best says that it may be a copy, and is named", () => {
    const filled = { ...BAKERY, filled: true };
    const { answer, lines } = find(RECEIPT, [...OTHERS, filled]);
    expect([answer, lines[0]!.line]).toEqual(["copy", filled]);
    expect(LINE_ANSWERS[answer]).toMatch(/^It may be a copy/);
  });

  it("with no line at 7 points it may not be at the bank yet, and the best four are offered", () => {
    const near = [
      card("Beispiel Bäckerei", "05.10.2026", 1111),
      card("Beispiel Bäckerei", "06.10.2026", 1112),
      card("Beispiel Bäckerei", "20.10.2026", 1113),
      card("Beispiel Bäckerei", "21.10.2026", 1114),
      card("Beispiel Bäckerei", "22.10.2026", 1115),
    ];
    const { answer, lines } = find(RECEIPT, [...near].reverse());
    expect(answer).toBe("not-yet");
    expect(LINE_ANSWERS[answer]).toBe("It may not be at the bank yet.");
    expect(lines).toHaveLength(4);
    expect(lines.slice(0, 2).map((l) => [l.line, l.points])).toEqual([
      [near[0], 5],
      [near[1], 3],
    ]);
  });

  it("another vendor's line of the same amount and day isn't enough", () => {
    const stranger = card("Beispielbahn", "05.10.2026", 1340, "18:00:00");
    expect(find(RECEIPT, [stranger])).toMatchObject({ answer: "not-yet", lines: [{ line: stranger, points: 6 }] });
  });

  it("is suggested at 7 points and not at 6.5", () => {
    // The amount, the vendor's name and, as the date, only its week: 6.5. A price in place of the total and the day: 7.
    expect(find(["Beispiel Bäckerei", "20.09.2026", "Summe 13,40"])).toMatchObject({
      answer: "not-yet",
      lines: [{ points: 6.5 }, {}],
    });
    expect(find(["Beispiel Bäckerei", "05.10.2026", "Brot 13,40", "Marken 20,00"])).toMatchObject({
      answer: "suggested",
      lines: [{ points: 7 }, {}],
    });
  });

  it("offers no line that nothing speaks for", () => {
    expect(find(["Fiktiv Grill", "Summe 7,77"])).toEqual({ id: "a", answer: "not-yet", lines: [] });
    expect(find(RECEIPT, [])).toEqual({ id: "a", answer: "not-yet", lines: [] });
  });

  it("never finds an Amazon row or money in", () => {
    const lines = (["amazon", "money-in"] as const).map((targetOnly) => ({ ...BAKERY, targetOnly }));
    expect(find(RECEIPT, lines).lines).toEqual([]);
  });
});

// The receipt's own payment isn't at the bank yet, and the one line there is another's that has 7 points or more.
describe("a line that something on the receipt speaks against", () => {
  const HEAD = "Beispiel Bäckerei";
  const lastMonth = card(HEAD, "05.09.2026", 1340);

  it.each<[string, string[], BankLine]>([
    ["yesterday's of the same price", ["06.10.2026 08:02", "Summe 13,40"], BAKERY],
    ["tomorrow's of the same price", ["04.10.2026 08:02", "Summe 13,40"], BAKERY],
    ["one of what a single thing cost", ["05.10.2026", "Brot 13,40", "Torte 9,00", "Summe 22,40"], BAKERY],
    ["one of what the time looks like", ["05.10.2026 13.40 Uhr", "Summe 22,40"], BAKERY],
    ["the purchase a stamp takes back", ["05.10.2026", "*** STORNO ***", "Summe 13,40"], BAKERY],
    ["the purchase a line takes back", ["05.10.2026", "Rückerstattung 13,40", "Danke"], BAKERY],
    ["the purchase a minus takes back", ["05.10.2026", "Summe -13,40"], BAKERY],
    ["last month's", ["Rechnungsdatum 05.10.2026", "Zeitraum 05.09.2026 - 05.10.2026", "Summe 13,40"], lastMonth],
    ["last month's, in English", ["Date of issue October 5, 2026", "Sep 5 - Oct 5, 2026", "Total 13.40"], lastMonth],
    [
      "last month's, the day below its label",
      ["Rechnungsdatum", "05.10.2026", "ab 05.09.2026", "Summe 13,40"],
      lastMonth,
    ],
    ["next year's", ["Rechnungsdatum 05.10.2025", "Laufzeit bis 05.10.2026", "Summe 13,40"], BAKERY],
  ])("isn't suggested, and is offered: %s", (_, text, line) => {
    const found = find([HEAD, ...text], [line]);
    expect(found).toMatchObject({ answer: "not-yet", lines: [{ line }] });
    expect(found.lines[0]!.points).toBeGreaterThanOrEqual(7);
    // Nor is the receipt called a copy of the other's.
    expect(find([HEAD, ...text], [{ ...line, filled: true }]).answer).toBe("not-yet");
  });

  it.each<[string, string[]]>([
    ["billed the next day, with no time", ["06.10.2026", "Summe 13,40"]],
    ["a day off, at the bank's minute", ["06.10.2026 12:31", "Summe 13,40"]],
    ["a voucher", ["05.10.2026", "Summe 23,40", "Gutschein 10,00", "Mastercard 13,40"]],
    ["a voucher, what was paid on the line below", ["05.10.2026", "Summe 23,40", "Mastercard", "13,40"]],
    ["a voucher, paid by a card with no points", ["05.10.2026", "Summe 23,40", "Maestro 13,40"]],
    ["the same, what was paid on the line below", ["05.10.2026", "Summe 23,40", "Maestro", "13,40"]],
    ["a tip", ["05.10.2026", "Summe 11,20", "Betrag 13,40"]],
    ["a total misread on one of two lines", ["05.10.2026", "Summe 73,40", "Zahlbetrag EUR", "Betrag 13,40"]],
    ["a bill before its discount", ["05.10.2026", "Total 23,40", "Zwischensumme 13,40"]],
    ["one thing taken off the bill", ["05.10.2026", "Storno 2,50", "Summe 13,40"]],
    ["the terms in the small print", ["05.10.2026", "Summe 13,40", "Refund policy", "Kostenlose Stornierung"]],
    ["more on its terms", ["05.10.2026", "Summe 13,40", "Eine Erstattung ist nur mit Bon möglich"]],
    ["a due date", ["Invoice date October 5, 2026", "Due date January 5, 2026", "Total 13.40"]],
    ["a next bill", ["05.10.2026", "Next billing date 02.01.2026", "Summe 13,40"]],
    ["a payment shown as a minus", ["05.10.2026", "Summe 13,40", "Bezahlt -13,40"]],
  ])("is suggested still: %s", (_, text) => {
    expect(find([HEAD, ...text], [BAKERY])).toMatchObject({ answer: "suggested", lines: [{ line: BAKERY }] });
  });

  it("a day off isn't suggested at a vendor paid the same again and again, with no time either", () => {
    const text = [HEAD, "06.10.2026", "Summe 13,40"];
    expect(find(text, [BAKERY, card(HEAD, "20.09.2026", 1340)])).toMatchObject({
      answer: "not-yet",
      lines: [{ line: BAKERY }, {}],
    });
    // Another vendor's payment of that amount says nothing.
    expect(find(text, [BAKERY, card("Kaufmuster", "20.09.2026", 1340)]).answer).toBe("suggested");
  });

  it("a reference number only that line has says more than days that are far off", () => {
    const text = ["Musterwerke", "Rechnungsdatum 02.05.2026", "Summe 13,40"];
    const line = debit("Musterwerke", "07.09.2026", 1340, "Rechnung MW-778812");
    expect(find([...text, "MW-778812"], [line])).toMatchObject({ answer: "suggested", lines: [{ line }] });
    expect(find(text, [line]).answer).toBe("not-yet");
  });

  it("is offered beside one as good, and both are named so", () => {
    const text = [HEAD, "Rechnungsdatum 05.10.2026", "Zeitraum 05.09.2026 - 05.10.2026", "Summe 13,40"];
    expect(find(text, [lastMonth, BAKERY]).answer).toBe("as-good");
  });
});

describe("several receipts of one run", () => {
  const RECEIPT = "Beispiel Bäckerei\n05.10.2026 12:31\nSumme 13,40";
  const OTHER = "Kaufmuster\n02.10.2026\nSumme 33,88";
  const run = (...texts: string[]) =>
    findLines(
      texts.map((text, i) => ({ id: String(i), pages: [text] })),
      [BAKERY, ...OTHERS],
      context,
    );

  it("that want one line are none of them suggested it, and each says so", () => {
    const found = run(RECEIPT, OTHER, RECEIPT);
    expect(found.map((f) => [f.id, f.answer])).toEqual([
      ["0", "wanted-twice"],
      ["1", "suggested"],
      ["2", "wanted-twice"],
    ]);
    expect([found[0]!.lines[0]!.line, found[2]!.lines[0]!.line]).toEqual([BAKERY, BAKERY]);
  });

  it("a receipt that only offers the line doesn't stand in the way", () => {
    expect(run(RECEIPT, "Beispiel Bäckerei\nSumme 9,99").map((f) => f.answer)).toEqual(["suggested", "not-yet"]);
  });

  it("the pages of one receipt are read together", () => {
    const pages = ["Beispiel Bäckerei\n05.10.2026", "Summe 13,40"];
    expect(findLines([{ id: "a", pages }], [BAKERY], context)[0]!.answer).toBe("suggested");
  });
});

describe("cash and personal cards", () => {
  // The bank line fits at 8 points, with no minute: only how it was paid speaks against it.
  const HEAD = ["Beispiel Bäckerei", "05.10.2026", "Summe 13,40"];

  it.each<[LineAnswer, string, string[]]>([
    ["cash", "a word for cash", ["Bar"]],
    ["cash", "cash given and change", ["Gegeben 20,00", "Rückgeld 5,80"]],
    ["cash", "a till's cash line, with cards named at the foot", ["Geg. BAR EUR 20,00", "Kartenzahlung ab 10 EUR"]],
    ["cash", "change alone, with cards named at the foot", ["Rückgeld 5,80", "Wir nehmen Visa und girocard"]],
    ["cash", "English", ["Cash 20.00", "Change 5.80"]],
    ["cash", "a ticket paid in cash", ["Fahrkarte", "Bar bezahlt"]],
    ["cash", "a cash payment record", ["Paid by: cash"]],
    ["cash", "a sentence, with cards named at the foot", ["Betrag bar erhalten", "Wir nehmen Visa und girocard"]],
    ["personal-card", "a personal card's last four", ["Kartenzahlung", "Karte **** 0007"]],
    ["personal-card", "the same with letters for digits", ["Visa xxxx OOO7"]],
    ["personal-card", "a personal card beside a business one", ["Karte **** 0007", "Karte **** 4321"]],
  ])("%s: %s gives no line at all", (answer, _, lines) => {
    expect(find([...HEAD, ...lines])).toEqual({ id: "a", answer, lines: [] });
  });

  it.each<[string, string[]]>([
    ["cash of nothing beside a card", ["Bar 0,00", "EC 13,40"]],
    ["EC-Cash", ["EC-Cash 13,40"]],
    ["no change on a card", ["Gegeben Kreditkarte 13,40", "Rückgeld 0,00"]],
    ["a bar on the receipt", ["Müsli Bar 13,40", "Kreditkarte"]],
  ])("%s isn't cash", (_, lines) => {
    expect(find([...HEAD, ...lines]).answer).toBe("suggested");
  });

  describe("don't win against what only the bank's line has", () => {
    const TO_THE_MINUTE = ["Beispiel Bäckerei", "05.10.2026 12:32", "Summe 13,40"];
    const REFERENCE = "Beleg BB-778812";
    const referred = { ...BAKERY, texts: [REFERENCE] };

    it.each<[LineAnswer, string]>([
      ["cash", "Bar"],
      ["personal-card", "Karte **** 0007"],
    ])("%s: the minute or the reference", (answer, paid) => {
      expect(find([...TO_THE_MINUTE, paid])).toMatchObject({ answer: "suggested", lines: [{ line: BAKERY }, {}] });
      expect(find([...HEAD, REFERENCE, paid], [referred])).toMatchObject({
        answer: "suggested",
        lines: [{ line: referred }],
      });
      expect(find([...TO_THE_MINUTE, paid], [{ ...BAKERY, filled: true }]).answer).toBe("copy");
      // The minute of another day, a line below 7 points, and one the receipt speaks against say nothing.
      expect(find(["Beispiel Bäckerei", "06.10.2026 12:32", "Summe 13,40", paid]).answer).toBe(answer);
      expect(find(["Beispiel Bäckerei", "05.10.2026 12:32", "Summe 9,99", paid]).answer).toBe(answer);
      expect(find([...TO_THE_MINUTE, "STORNO", paid]).answer).toBe(answer);
    });

    it("the reading never has the personal card as the one that paid", () => {
      const cardOf = (...lines: string[]) => find([...TO_THE_MINUTE, ...lines]).lines[0]!.reading.card;
      expect(cardOf("Karte **** 0007")).toBeNull();
      expect(cardOf("Karte **** 0007", "Karte **** 4321")).toBe("4321");
    });
  });
});

describe("the reading", () => {
  const HEAD = ["Beispiel Bäckerei", "05.10.2026 12:31"];
  const readingOf = (lines: string[], over: Partial<BankLine> = {}) =>
    find([...HEAD, ...lines], [{ ...BAKERY, ...over }]).lines[0]!.reading;

  it.each<[string, string[], number, number | null]>([
    ["a tip the receipt shows", ["Summe 11,20", "Trinkgeld 2,20", "Kartenzahlung 13,40"], 1120, 1340],
    ["a tip it doesn't show", ["Summe 11,20"], 1120, 1340],
    ["a tip its own total holds", ["Summe 11,20", "Trinkgeld 2,20", "Gesamt 13,40"], 1340, null],
    ["a voucher", ["Summe 23,40", "Gutschein 10,00", "Mastercard 13,40"], 2340, 1340],
    ["a subtotal and a tax", ["Zwischensumme 12,52", "MwSt 0,88", "Visa 13,40"], 1340, null],
    ["a tax total", ["Total VAT 2.14", "Paid 13.40"], 1340, null],
    ["a small sum of some other kind", ["Gesamt 3,00", "Visa 13,40"], 1340, null],
    ["two other totals", ["Summe 11,20", "Gesamt 12,25", "Visa 13,40"], 1340, null],
    ["no word for a total", ["Brot 13,40"], 1340, null],
  ])("%s: the total, and what the bank took when it is another", (_, lines, amountCents, paidCents) => {
    expect(readingOf(lines)).toMatchObject({ amountCents, paidCents });
  });

  it.each<[string, string[], Partial<BankLine>, string]>([
    ["the bank's day, when it is printed", ["05.10.2026", "Druck 07.10.2026"], {}, "05.10.2026"],
    ["the receipt's one date", ["Rechnungsdatum 20.09.2026", "Fällig 04.10.2026"], {}, "20.09.2026"],
    ["the nearest date of several", ["01.10.2026", "20.09.2026"], {}, "01.10.2026"],
    ["the receipt's one date, however far it is from the line's", ["12.07.2026"], {}, "12.07.2026"],
    ["the receipt's one date, also of another year", ["05.10.2025"], {}, "05.10.2025"],
    ["the nearest day of a form that isn't sure to be a date", ["01.10. an", "20.09. ab"], {}, "01.10.2026"],
    ["the line's own date, with none that fits", ["01.03.2026", "02.03.2026"], {}, "06.10.2026"],
    ["the line's own date, with none, and not the day the bank says the card was used", [], {}, "06.10.2026"],
  ])("takes as its date %s", (_, dates, over, day) => {
    const { lines } = find(["Beispiel Bäckerei", "Summe 13,40", ...dates], [{ ...BAKERY, ...over }]);
    expect(formatDate(lines[0]!.reading.date)).toBe(day);
  });

  it("never takes a day after today", () => {
    const late = card("Beispiel Bäckerei", "01.11.2026", 1340);
    const { lines } = find(["Beispiel Bäckerei", "Summe 13,40", "Gültig bis 05.11.2026"], [late]);
    expect(formatDate(lines[0]!.reading.date)).toBe("02.11.2026");
  });

  it("names no card when the text shows several", () => {
    expect(readingOf(["Summe 13,40", "Karte **** 4321", "Karte **** 8765"]).card).toBeNull();
  });

  it("is one the manifest takes", () => {
    const { vendor, date, amountCents, kind, paidBy, card: last } = readingOf(["Summe 13,40", "Karte **** 4321"]);
    const read = {
      vendor,
      amount: formatMoney(amountCents),
      date: formatDate(date),
      kind,
      paidBy,
      ...(last === null ? {} : { card: last }),
    };
    const entry = { fileId: "f", driveName: "Scan.pdf", md5: "m", localPath: "Scan.pdf", status: "new", read };
    expect(validateManifest({ entries: [entry] }).entries[0]!.read).toEqual(read);
  });
});

describe("what it gives back", () => {
  it("holds nothing of the text but the reading's own values", () => {
    const { lines, ...rest } = find([
      "Beispiel Bäckerei",
      "Kasse: Frau Beispiel",
      "05.10.2026",
      "Summe 13,40",
      "IBAN DE00 1234 5678 9012 3456 78",
    ]);
    const said = JSON.stringify([rest, lines.map(({ look: l, reading, points }) => ({ l, reading, points }))]);
    expect(said).not.toMatch(/Kasse|Frau|DE00|IBAN|Summe/);
  });

  it("leaves the lines it is given as they were", () => {
    const lines = [BAKERY, ...OTHERS];
    const before = structuredClone(lines);
    find("Beispiel Bäckerei\n05.10.2026\nSumme 13,40", lines);
    expect(lines).toEqual(before);
  });
});

describe("a year's lines", () => {
  it("takes under a second for 100 receipts against 1,200 lines, and finds each its own", () => {
    const day = (i: number): CalendarDate => ({ year: 2026, month: 1 + (i % 10), day: 1 + (i % 27) });
    // 300 vendors, each a name of its own of letters only.
    const letters = (i: number): string => [...String(i)].map((d) => "bdfgklmnpr"[Number(d)]).join("a");
    const lines = Array.from({ length: 1200 }, (_, i) =>
      card(`Beispiel${letters(1000 + (i % 300))} Handel`, formatDate(day(i)), 1000 + i * 7, "12:31:05", {
        texts: [`Rechnung RE-${70000 + i}`],
      }),
    );
    const receipts = lines.slice(0, 100).map((l, i) => {
      const items = Array.from(
        { length: 80 },
        (_, k) => `Musterartikel Nummer ${letters(k)} ${k + 1},${10 + (k % 90)}`,
      );
      const total = `Summe ${formatMoney(l.amountCents).slice(1).replace(".", ",")}`;
      return { id: String(i), pages: [[l.vendor, formatDate(l.bought!.date), ...items, total].join("\n")] };
    });
    // The processor's time, not the clock's, which a busy Mac stretches.
    const start = process.cpuUsage();
    const found = findLines(receipts, lines, context);
    const { user, system } = process.cpuUsage(start);
    expect(found.filter((f, i) => f.answer === "suggested" && f.lines[0]!.line === lines[i])).toHaveLength(100);
    expect((user + system) / 1000).toBeLessThan(1000);
  });
});

// A scan's text is a stranger's. Read again from each star, or each group, these took from ten seconds to minutes.
describe("a text made to take long", () => {
  const LONG = 200_000;
  it.each<[string, string]>([
    ["stars", "*"],
    ["stars and spaces", "* "],
    ["groups of three set off by spaces", "111 "],
    ["groups of three set off by apostrophes", "111'"],
    ["lines that name a total", "Summe 1,10\n"],
    ["empty lines", `${" ".repeat(9)}\n`],
    ["digits", "1"],
    ["one space after another", " "],
  ])("is read in a few seconds at most: %s", { timeout: 60_000 }, (_, piece) => {
    const start = process.cpuUsage();
    find(piece.repeat(LONG / piece.length));
    const { user, system } = process.cpuUsage(start);
    expect((user + system) / 1000).toBeLessThan(4000);
  });
});

describe("who reaches it", () => {
  it("only the sandbox, the modules that know a receipt's line, and its page, which has the answers' words", () => {
    const FOLDER = "src/shared/reading/free/";
    const importers = [...fileEdges("src").edges, ...fileEdges("scripts").edges]
      .filter((e) => [`${FOLDER}find-line.ts`, `${FOLDER}line-look.ts`].includes(e.to))
      .map((e) => e.from)
      .filter((f) => !f.startsWith(FOLDER));
    const inbox = "src/tools/receipts-inbox";
    expect([...new Set(importers)].sort()).toEqual([
      "src/app/server/receipt-page.ts",
      "src/sandbox/free-check.ts",
      `${inbox}/known-receipts.ts`,
      `${inbox}/receipt-look.ts`,
      `${inbox}/sheet-lines.ts`,
    ]);
  });
});
