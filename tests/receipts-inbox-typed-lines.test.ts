// Bank identifiers in what a person types for a record's cover, when a line break falls inside one: the plan is refused,
// or no line of the cover holds four of its digits in a row. Read from the planned cover, so the split into lines is
// tested with the scrub. Every identifier is made up here, and the words round one hold no number of two digits or more.

import { describe, expect, it } from "vitest";
import { parseDate } from "../src/shared/dates";
import { parseMoneyFormat } from "../src/shared/program-format";
import { planRecord, type RecordPlan } from "../src/tools/receipts-inbox/record-plan";
import { forAll, type Gen } from "./helpers/property";

function plan(lines: readonly string[], vendor = "Example Kiosk"): RecordPlan {
  return planRecord({
    kind: "cash-payment",
    payment: { from: "cash-details", vendor, amountCents: 840, date: parseDate("03.12.2026") },
    lines,
    attachments: { attachments: [], refused: [], warnings: [] },
    today: parseDate("22.12.2026"),
    program: {
      programName: "Example Program",
      legalName: "Example Program GmbH",
      moneyFormat: parseMoneyFormat("€1,234.56")!,
      dateFormat: "DD.MM.YYYY",
    },
  });
}

const planned = (
  lines: readonly string[],
  vendor?: string,
): { vendor: string; lines: string[]; warnings: string[] } => {
  const p = plan(lines, vendor);
  if (!p.ok) throw new Error(`Refused: ${p.why}`);
  return { vendor: p.spec.vendor, lines: p.spec.lines, warnings: p.warnings };
};

const why = (lines: readonly string[], vendor?: string): string => {
  const p = plan(lines, vendor);
  return p.ok ? `Planned: ${[p.spec.vendor, ...p.spec.lines].join(" | ")}` : p.why;
};

const LEFT_OUT = ["Bank details were left out of the record's text."];
const READ_AS = "together read as bank details, such as an account or card number.";
const linesRefused = (which: string): string =>
  `Lines ${which} ${READ_AS} Take those out. If they are other numbers, put a word between them.`;
const VENDOR_REFUSED = `The lines of the vendor's name ${READ_AS.slice(0, -1)}. Write the name without them.`;

const inGroups = (text: string, size = 4): string => text.replace(new RegExp(`.{${size}}(?=.)`, "g"), "$& ");
const at = (text: string, places: readonly number[], brk: string): string =>
  [...text].map((c, i) => (places.includes(i) ? brk + c : c)).join("");

const IBAN = "DE00876543218765432187";
const DIGITS = IBAN.slice(4);
const GROUPED = inGroups(IBAN);
const CREDITOR_ID = `DE00ZZZ0${DIGITS.slice(0, 10)}`;
const CARD = inGroups(DIGITS.slice(0, 16));
const ACCOUNT = DIGITS.slice(0, 8);
// Built here, because the real-data guard refuses the shape of an identifier in a file unless it starts with DE00.
const EIGHT = CARD.slice(0, 9);
const LABEL = "Kontonummer: ";
const FRENCH = `FR00 ${CARD.slice(0, 14)} 0A01 3M02 606`;

describe("a bank identifier over a line break is refused", () => {
  it.each([
    ["an IBAN in groups", `Paid to ${at(GROUPED, [15], "\n")} for tickets`],
    ["an IBAN in one piece, whose first part alone is left out", `Paid to ${at(IBAN, [17], "\n")} for tickets`],
    ["a creditor ID", at(CREDITOR_ID, [11], "\n")],
    ["a card number", at(CARD, [10], "\n")],
    ["an account number with no label", at(ACCOUNT, [4], "\n")],
    ["an account number under its label", "Kontonummer:\n123456"],
    ["a short account number after its label", `Paid to ${LABEL}876\n5432 for tickets`],
    ["a card in fours under a label, whose last group would stay", `Konto-Nr.\n${CARD} 876`],
    [
      "a number under a label that reads as a card without its spaces",
      `Konto-Nr.\n876 543 ${CARD.replaceAll(" ", "-")}`,
    ],
    // The first part reads as a whole IBAN or bank code by itself, and is left out: the rest would stay.
    ["an IBAN parted by spaced hyphens", `${GROUPED.slice(0, 18).replaceAll(" ", " - ")}\n5 - 4321 - 87`],
    ["a bank code parted by spaced hyphens", `BLZ ${EIGHT.replace(" ", " - ")}\n87 - 65432`],
    ["an IBAN by spaced hyphens, broken in its last groups", `${GROUPED.slice(0, 23).replaceAll(" ", " - ")}\n1 - 87`],
    ["an account number broken in its last groups", `Kontonr. ${EIGHT.slice(0, 8).replace(" ", "-")}\n1-87`],
    [
      "a card parted by spaced hyphens, after a label glued to a number",
      `Nr. 1234Konto ${at(CARD.replaceAll(" ", " - "), [2], "\n")}`,
    ],
    ["a mandate reference", `${["Mandatsreferenz:", "MREF-"].join(" ")}\n8765-43 for tickets`],
    ["a mandate reference under its label", "Mandatsreferenz:\nMREF-8765-43"],
    ["an IBAN with letters in the account", at(FRENCH, [25], "\n")],
    ["an IBAN in small letters, after its bank code", "nl00 abcd\n8765 4321 87 for tickets"],
    ["an IBAN in groups of five", at(inGroups(IBAN, 5), [12], "\n")],
  ])("%s", (_, text) => {
    expect(why([text])).toBe(linesRefused("1 and 2"));
    expect(why(text.split("\n"))).toBe(linesRefused("1 and 2"));
  });

  // The proof check's rows 18, 19 and 28 to 33.
  it.each([
    [".Thanks after a creditor ID", `${at(CREDITOR_ID, [11], "\n")}.Thanks`, "1 and 2"],
    [",thanks after a creditor ID", `${at(CREDITOR_ID, [11], "\n")},thanks`, "1 and 2"],
    [".9 after a creditor ID", `${at(CREDITOR_ID, [11], "\n")}.9`, "1 and 2"],
    ["9, before a creditor ID", `Nr 9,${at(CREDITOR_ID, [11], "\n")}`, "1 and 2"],
    ["9, before an IBAN", `Nr 9,${at(IBAN, [15], "\n")}`, "1 and 2"],
    [".Thanks after an IBAN", `Paid to ${at(IBAN, [15], "\n")}.Thanks`, "1 and 2"],
    [",thanks after an IBAN", `Paid to ${at(IBAN, [15], "\n")},thanks`, "1 and 2"],
    ["a full stop after an account number", `${LABEL}8765\n4321.`, "1 and 2"],
    ["an account number in groups, then a full stop", `${LABEL}87 654\n321.`, "1 and 2"],
    ["an IBAN in a quoted email", `> Please pay ${at(GROUPED, [15], "\n> ")} by Friday`, "1 and 2"],
    ["an Austrian IBAN in a quoted email", `> Please pay AT00 ${EIGHT}\n> ${EIGHT} by Friday`, "1 and 2"],
    ["a British IBAN in a quoted email", `> Please pay GB00 ABCD ${EIGHT}\n> 8765 43 by Friday`, "1 and 2"],
    ["a card number in a quoted email", "> card 8765 4321\n> 8765 4321", "1 and 2"],
    ["marks of a quote in a quote", "> > card 8765 4321\n> > | 8765 4321", "1 and 2"],
    ["five breaks in a creditor ID", "(DE00\nZZZ0\n8\n7654\n321\n87)", "1 to 6"],
    // Drawn by the property below, with other seeds.
    ["an IBAN whose pieces read as a year and quantities", "NL00 ABCD\n2032\n41\n38\n31", "1 to 5"],
    ["an IBAN in small letters cut after a letter in its account", "fr001 23412 34123 1234a\n92\n33\n31", "1 to 4"],
  ])("%s", (_, text, which) => {
    expect(why([text])).toBe(linesRefused(which));
    expect(why(text.split("\n"))).toBe(linesRefused(which));
  });

  it.each([
    ["CR", "\r"],
    ["CR LF", "\r\n"],
    ["U+2028", "\u2028"],
    ["U+2029", "\u2029"],
    ["a vertical tab", "\v"],
    ["a form feed", "\f"],
    ["a next-line character", "\u0085"],
    ["a zero-width space and a soft hyphen beside the break", "\u200B\u00AD\n\u2060"],
  ])("over %s, in a line and in the vendor", (_, brk) => {
    expect(why([`card ${at(CARD, [7], brk)}`])).toBe(linesRefused("1 and 2"));
    expect(why([], `Kiosk ${at(CARD, [7], brk)}`)).toBe(VENDOR_REFUSED);
  });

  it("in the vendor", () => {
    expect(why([], `Kiosk ${at(CREDITOR_ID, [12], "\n")}`)).toBe(VENDOR_REFUSED);
    expect(why([], "Kiosk 8765 4\n321 8765 4321")).toBe(VENDOR_REFUSED);
    expect(why([], `Kiosk GB00 ABCD ${at(EIGHT, [6], "\n")} 8765 43`)).toBe(VENDOR_REFUSED);
  });

  it("naming its lines only, with blank ones counted as the person sees them", () => {
    expect(why(["Two coffees", "", `Paid to ${at(GROUPED, [10, 20], "\n")} for tickets`, "and a cake"])).toBe(
      linesRefused("3 to 5"),
    );
    expect(why(["Two coffees\r\n\r\ncard 8765 4321\r\n\r\n8765 4321\r\nand a cake"])).toBe(linesRefused("3 to 5"));
  });

  it("after a whole one on the same line", () => {
    expect(why([`${GROUPED} ${at(GROUPED, [9], "\n")} and a cake`])).toBe(linesRefused("1 and 2"));
  });
});

describe("a bank identifier on one line is left out", () => {
  it.each([
    ["an IBAN", IBAN],
    ["an IBAN in groups", GROUPED],
    ["a creditor ID", CREDITOR_ID],
    ["a card number", CARD],
    ["an account number", ACCOUNT],
    ["an IBAN with invisible characters in it", at(IBAN, [6, 13], "\u200B")],
  ])("%s, and the next line stays", (_, id) => {
    for (const next of ["2 coffees", "TICKETS FOR THE TOUR", "03.12.2026", "€1,234.56"]) {
      expect(planned([`Paid to ${id}`, next])).toMatchObject({ lines: ["Paid to …", next], warnings: LEFT_OUT });
    }
  });

  it("a line that shows an IBAN in odd groups or in small letters goes whole", () => {
    for (const id of [
      inGroups(IBAN, 5),
      IBAN.toLowerCase(),
      GROUPED.toLowerCase(),
      FRENCH.toLowerCase().replaceAll(" ", ""),
    ]) {
      expect(planned([`to ${id} for tickets`, "Two coffees"]).lines).toEqual(["…", "Two coffees"]);
    }
  });

  it("beside a mark the person typed, which stays", () => {
    expect(planned([`Tickets … to ${IBAN} …`, "… and a cake"]).lines).toEqual(["Tickets … to … …", "… and a cake"]);
  });

  it("and what a break cuts off it stays when that is two digits or fewer", () => {
    expect(planned([at(IBAN, [20], "\n")])).toMatchObject({ lines: ["…", "87"], warnings: LEFT_OUT });
  });
});

describe("where the line is on numbers that aren't bank details", () => {
  it.each([
    [["12", "12", "12", "12", "12", "12"]],
    [["2024", "2025", "2026"]],
    [["2024 2025", "2026 2027"]],
    [["Season 2025", "2026", "3 people on 03.12.2026", "1234 steps"]],
    [["24", "12", "2026"]],
    [["Bill of 3 December 2026", "05432 Musterstadt"]],
    [["Dec 3, 2026", "1234 steps"]],
    [["2026-12-03", "2026-12-04"]],
    [["8.40", "12.50", "120.00", "1,234.56"]],
    [["€1200", "€850", "€40"]],
    [["2025", "2026", "850 EUR", "1.234,56 €"]],
    [["250 flyers", "300 flyers", "1200 stickers"]],
    [["Order 302-1234567-1234567", "2 tickets"]],
    [["Example Street 12", "05432 Musterstadt"]],
    [["Room AB12", "BOOK", "BLUE DOOR"]],
    [["Room AB12", "Book", "Blue door"]],
    [["ROOM 123", "BOOK NOW PLEASE"]],
    [["MUSEUM TOUR FOR 12", "PEOPLE AT MUSTERSTADT", "24 TICKETS"]],
    [["PAID 120 FOR 24 TICKETS", "AND 1200 FOR 100 PEOPLE"]],
    [["Room", "7", "3 Konto", "2 coffees"]],
  ])("stay as typed: %j", (typed) => {
    expect(planned(typed)).toMatchObject({ lines: typed, warnings: [] });
    expect(planned([typed.join("\n")])).toMatchObject({ lines: typed, warnings: [] });
  });

  // Eight digits or more in all, and one of them of three or more that isn't a year: an account number looks the same.
  it.each([
    [["Example Street 123", "05432 Musterstadt"]],
    [["Order 1234567", "2 tickets"]],
    [["1200", "850", "40"]],
    [["2026", "1234 steps"]],
  ])("are refused: %j, and pass with a word between them", (typed) => {
    expect(why(typed)).toBe(linesRefused(typed.length === 2 ? "1 and 2" : "1 to 3"));
    const parted = typed.map((line) => `${line} and`);
    expect(planned(parted).lines).toEqual(parted);
  });

  // Joined, these read as a card number in groups parted by dots: 4-6-5, and fours.
  it.each([
    [["8723.31", "1007.10", "543,07"]],
    [["10.12", "34.56", "78.90", "12.34", "56.78"]],
    [["1,234.56", "8723.31", "1007.10", "543.07"]],
  ])("stay as typed when every line is an amount with its cents: %j", (typed) => {
    expect(planned(typed)).toMatchObject({ lines: typed, warnings: [] });
    expect(planned([typed.join("\n")])).toMatchObject({ lines: typed, warnings: [] });
  });

  it("are refused when only some of the lines are amounts, or a label or a name holds them", () => {
    const dotted = [DIGITS.slice(0, 4), DIGITS.slice(4, 10), DIGITS.slice(10, 15)].join(".");
    expect(why([at(dotted, [7], "\n")])).toBe(linesRefused("1 and 2"));
    expect(why([`card ${at(dotted, [7, 14], "\n")}`])).toBe(linesRefused("1 to 3"));
    expect(why([`${at(dotted, [7, 14], "\n")} for tickets`])).toBe(linesRefused("1 to 3"));
    expect(why([`${at(CARD.replaceAll(" ", "."), [7], "\n")}`])).toBe(linesRefused("1 and 2"));
    expect(why([LABEL.trim(), "8765.43", "2187.65"])).toMatch(/^Lines 1 (?:and|to) \d /);
    expect(why(["BLZ", "4657.01", "51.80", "78.43"])).toMatch(/^Lines 1 (?:and|to) \d /);
    expect(why([], "8723.31\n1007.10\n543,07")).toBe(VENDOR_REFUSED);
  });

  // The rest of each reads as a card number by itself, and is left out: the first groups would stay.
  it.each(["-", "."])("are refused when a long number parted by %s is broken after its first groups", (mark) => {
    const groups = inGroups(DIGITS).split(" ");
    const broken = (first: number, all: string[]): string =>
      `${all.slice(0, first).join(mark)}${mark}\n${all.slice(first).join(mark)}`;
    expect(why([broken(1, groups)])).toBe(linesRefused("1 and 2"));
    expect(why([broken(1, [...groups.slice(0, 4), "876"])])).toBe(linesRefused("1 and 2"));
    expect(why([broken(2, ["DE00", ...groups])])).toBe(linesRefused("1 and 2"));
    expect(why([], `Kiosk ${broken(1, groups)}`)).toBe(VENDOR_REFUSED);
  });

  it("hide an account number only when each piece is one or two digits, or a year", () => {
    expect(planned(["87", "65", "43", "21"])).toMatchObject({ lines: ["87", "65", "43", "21"], warnings: [] });
    expect(planned(["2024", "2025"]).lines).toEqual(["2024", "2025"]);
    expect(why(["876", "543", "21"])).toBe(linesRefused("1 to 3"));
    expect(why([`${LABEL}2024`, "2025"])).toBe(linesRefused("1 and 2"));
    expect(why([`${EIGHT} 8765`, "2025"])).toBe(linesRefused("1 and 2"));
    expect(why(["Paid to DE", "00", ...inGroups(DIGITS, 2).split(" ")])).toBe(linesRefused("1 to 11"));
  });

  it("keep a vendor's name over two lines, as one", () => {
    expect(planned([], "Example\nKiosk 24")).toMatchObject({ vendor: "Example Kiosk 24", warnings: [] });
  });
});

const digits = (g: Gen, length: number): string => Array.from({ length }, () => g.int(0, 9)).join("");

/** An identifier with the label it needs to be known by, if any. */
function drawIdentifier(g: Gen): { label: string; id: string } {
  const iban = (id: string): { label: string; id: string } => {
    const shown = g.pick([id, inGroups(id), inGroups(id), inGroups(id, 5)]);
    return { label: "", id: g.bool(0.2) ? shown.toLowerCase() : shown };
  };
  const kinds: (() => { label: string; id: string })[] = [
    () => iban(`DE00${digits(g, 18)}`),
    () => iban(`AT00${digits(g, 16)}`),
    () => iban(`NO00${digits(g, 11)}`),
    () => iban(`GB00ABCD${digits(g, 14)}`),
    () => iban(`NL00ABCD${digits(g, 10)}`),
    () => iban(`FR00${digits(g, 10)}${digits(g, 5)}A${digits(g, 5)}${digits(g, 2)}`),
    () => iban(`${g.pick(["DE", "AT", "NL"])}00ZZZ${digits(g, 11)}`),
    () => ({ label: "", id: inGroups(`DE00${digits(g, 18)}`).replaceAll(" ", " - ") }),
    () => ({ label: "", id: g.bool() ? inGroups(digits(g, 16)) : digits(g, 16) }),
    () => {
      const id = digits(g, g.int(8, 12));
      return { label: "", id: g.pick([id, inGroups(id, 3), inGroups(id, 4)]) };
    },
    () => {
      const id = digits(g, g.int(5, 10));
      const label = g.pick(["Kontonummer: ", "Konto ", "Kto. ", "Account number: ", "BLZ "]);
      return { label, id: g.pick([id, inGroups(id, 3), inGroups(id, 3).replaceAll(" ", " - ")]) };
    },
    () => ({
      label: g.pick(["Mandatsreferenz: ", "Mandate reference ", "Mandats-Ref. "]),
      id: g.pick([`MREF-${digits(g, 4)}-${digits(g, 2)}`, `M${digits(g, 6)}`, `AB/${digits(g, 5)}.${digits(g, 3)}`]),
    }),
  ];
  return g.pick(kinds)();
}

const KINDS_OF_BREAK = ["\n", "\r", "\r\n", "\n\n", "\u2028", "\u2029", "\v", "\f", "\u0085"];
const BEFORE_A_BREAK = ["", "", "", " ", "  \t", "\u00A0", "\u200B", "-", ".", ",", '"', ")"];
const AFTER_A_BREAK = ["", "", "", " ", "> ", ">", ">> ", "> > ", "| ", "- ", "* ", '"', "(", "„", "\u200B"];
const HEADS = ["", "Paid to ", "Nr 9,", "9.", "(", '"', "> ", "Paid to:", "to=", "PAID TO "];
const TAILS = ["", " for tickets", ".Thanks", ",thanks", ".9", ",9", ".", ")", '"', ";ok", "!ok", " FOR TICKETS", " |"];

interface Drawn {
  label: string;
  id: string;
  places: number[];
  text: string;
  as: "one entry" | "entries" | "vendor";
}

function drawBroken(g: Gen): Drawn {
  const { label, id } = drawIdentifier(g);
  const places = [...new Set(g.array(1, 4, () => g.int(1, id.length - 1)))].sort((a, b) => a - b);
  const broken = [...id]
    .map((c, i) =>
      places.includes(i) ? g.pick(BEFORE_A_BREAK) + g.pick(KINDS_OF_BREAK) + g.pick(AFTER_A_BREAK) + c : c,
    )
    .join("");
  const text = g.pick(HEADS) + label + broken + g.pick(TAILS);
  return { label, id, places, text, as: g.pick(["one entry", "entries", "vendor"]) };
}

/** The known limit: with no label, every piece could be a quantity or a year. */
function couldBeQuantities({ label, id, places }: Drawn): boolean {
  const pieces = [0, ...places].map((from, n) => id.slice(from, places[n]).replace(/\s/g, ""));
  return label === "" && pieces.every((piece) => /^(?:\d{0,2}|(?:(?:19|20)\d\d)+)$/.test(piece));
}

describe("any bank identifier with one to four breaks in it", () => {
  it("is refused, or leaves no four of its digits in a row", { timeout: 60_000 }, () => {
    const count = { refused: 0, planned: 0, limit: 0 };
    forAll({ seed: 427, runs: 4_000 }, drawBroken, (drawn) => {
      const lines = drawn.as === "entries" ? drawn.text.split(/[\r\n\v\f\u0085\u2028\u2029]/) : [drawn.text];
      const p = drawn.as === "vendor" ? plan([], drawn.text.replaceAll("/", "-")) : plan(lines);
      if (!p.ok) {
        // Refused for this, and for nothing else.
        expect(p.why).toContain(READ_AS.slice(0, -1));
        count.refused++;
        return;
      }
      if (couldBeQuantities(drawn)) {
        count.limit++;
        return;
      }
      count.planned++;
      const cover = [p.spec.vendor, ...p.spec.lines].map((line) => line.replace(/(?<=\d)\s+(?=\d)/g, ""));
      expect(cover.filter((line) => /\d{4}/.test(line))).toEqual([]);
    });
    // Each way out is met, and the known limit is rare.
    expect(count.refused).toBeGreaterThan(2_000);
    expect(count.planned).toBeGreaterThan(20);
    expect(count.limit).toBeLessThan(40);
  });
});

const WORDS = [
  "Two coffees",
  "and a cake",
  "Tickets for the puppet show",
  "BLUE DOOR",
  "Museum, second floor",
  "Account",
];
const two = (n: number): string => String(n).padStart(2, "0");

function drawOrdinaryLine(g: Gen): string {
  const quantity = g.int(1, 99);
  const year = g.int(1990, 2039);
  const [day, month, cents] = [g.int(1, 28), g.int(1, 12), two(g.int(0, 99))];
  const euros = g.int(1, 9999).toLocaleString("en-US");
  return g.pick([
    g.pick(WORDS),
    String(quantity),
    `${quantity} coffees`,
    `Tour for ${quantity}`,
    String(year),
    `Season ${year}`,
    `${year} season`,
    `${two(day)}.${two(month)}.${year}`,
    `on ${two(day)}/${two(month)}/${year}`,
    `${year}-${two(month)}-${two(day)}`,
    `${day} December ${year}`,
    `Dec ${day}, ${year}`,
    `${two(day)}:${cents.replace(/^[6-9]/, "0")}`,
    `${quantity}.${cents}`,
    `€${euros}.${cents}`,
    `Paid €${euros}`,
    `${euros}.${cents} EUR`,
    `Order ${digits(g, 3)}-${digits(g, 7)}-${digits(g, 7)}`,
  ]);
}

describe("ordinary text", () => {
  const unchanged = (typed: string[]): void => {
    expect(planned(typed)).toMatchObject({ lines: typed, warnings: [] });
    expect(planned([typed.join("\n")])).toMatchObject({ lines: typed, warnings: [] });
  };

  it("is never changed or refused: words, quantities, years, dates, times, amounts and order numbers", () => {
    forAll({ seed: 428, runs: 1_000 }, (g) => g.array(1, 8, drawOrdinaryLine), unchanged);
  });

  it("is never changed or refused: a column of amounts with no currency", () => {
    const amount = (g: Gen): string => `${g.int(0, 9999)}${g.pick([".", ","])}${two(g.int(0, 99))}`;
    forAll({ seed: 429, runs: 500 }, (g) => g.array(1, 8, amount), unchanged);
  });

  // By vitest's own limit of 5 seconds.
  it.each([
    ["2,000 lines of words", Array.from({ length: 2_000 }, () => "Tickets for the puppet show in the big barn")],
    ["2,000 short numbers, one a line", Array.from({ length: 2_000 }, () => "12")],
    ["one line of 100,000 characters", ["Tickets 12 for ".repeat(6_667).trim()]],
  ])("doesn't hang on a large paste: %s", (_, typed) => {
    expect(planned(typed).lines).toEqual(typed);
  });
});
