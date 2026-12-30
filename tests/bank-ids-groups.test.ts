// The groupings of an account or card number that the shared scrub (src/shared/bank-ids.ts) knows beside plain groups
// of four, and the ordinary numbers beside them that it leaves alone. Every number is put together at run time from
// made-up digits: the real-data guard refuses a file that holds one whole.

import { describe, expect, it } from "vitest";
import { diffFindings } from "../scripts/guard/diff";
import { shapesIn } from "../scripts/guard/shapes";
import {
  findGluedLabels,
  findIbanShapes,
  findLowerCaseIbanShapes,
  findNumberShapes,
  findUnsureIbanShapes,
  maskIban,
  scrubBankIds,
  scrubGoogleId,
  scrubReportText,
} from "../src/shared/bank-ids";
import { bankDetailTriggers, cleanForReading, routeScan } from "../src/shared/blackout";
import { buildLogRow, LOG_COLUMNS } from "../src/shared/log/format";
import { cleanWords } from "../src/shared/problem-report/gate";
import { cpuTime } from "./helpers/cpu-time";
import { forAll, type Gen } from "./helpers/property";

const NBSP = "\u00a0";
const NARROW = "\u202f";
const NB_HYPHEN = "\u2011";
const EN_DASH = "\u2013";
/** The same as scanned text has them: two spaces, a tab, a hyphen with a space on each side. */
const WIDE = ["  ", NBSP + NBSP, "\t", " - ", ` ${EN_DASH} `];
/** Everything that may stand between a card's groups. */
const MARKS = [" ", "-", ".", NBSP, NARROW, NB_HYPHEN, EN_DASH, ...WIDE];
const named = (mark: string): string =>
  [...mark].map((c) => `U+${c.codePointAt(0)!.toString(16).padStart(4, "0")}`).join(" ");

/** Made-up digits in groups of these sizes: 1234, 567890, 12345 and so on. */
function grouped(sizes: readonly number[], mark: string): string {
  let at = 0;
  return sizes.map((size) => Array.from({ length: size }, () => String(++at % 10)).join("")).join(mark);
}

/** A label and the first groups of the number it names. */
const KONTO = `Konto ${grouped([3, 3], " ")}`;

/** The synthetic German IBAN, in groups of four parted by the mark. */
const iban = (mark: string): string => ["DE00", "1234", "5678", "0000", "0098", "76"].join(mark);

const CARDS: [string, number[]][] = [
  ["American Express, 4-6-5", [4, 6, 5]],
  ["4-6-4", [4, 6, 4]],
  ["4-4-5", [4, 4, 5]],
  ["four groups of four", [4, 4, 4, 4]],
  ["fifteen digits in fours", [4, 4, 4, 3]],
  ["nineteen digits in fours", [4, 4, 4, 4, 3]],
];

describe("a card number in its other groupings", () => {
  for (const [name, sizes] of CARDS) {
    for (const mark of MARKS) {
      // Groups of four parted by plain spaces are the rule there already was; it leaves a last short group.
      if (mark === " " && sizes.length > 3) continue;
      it(`leaves out ${name}, parted by ${named(mark)}`, () => {
        const card = grouped(sizes, mark);
        for (const scrub of [scrubBankIds, scrubGoogleId, scrubReportText]) {
          expect(scrub(`Karte ${card} gezahlt`)).toBe("Karte … gezahlt");
          expect(scrub(`Karte ${card}.`)).toBe("Karte ….");
          expect(scrub(`Karte ${card}, 12.10.2026`)).toBe("Karte …, 12.10.2026");
          expect(scrub(card)).toBe("…");
        }
      });
    }
  }

  it("finds one with a date or a number right after a comma, as a table's line has them", () => {
    for (const mark of MARKS) {
      expect(scrubBankIds(`${grouped([4, 6, 5], mark)},12.10.2026`)).toBe("…,12.10.2026");
      if (!/\s$/.test(mark)) {
        expect(scrubBankIds(`${grouped([4, 6, 5], mark)},12,EUR`)).toBe("…,12,EUR");
      }
    }
  });

  it("leaves no end of one parted by spaces after another number", () => {
    for (const sizes of [
      [4, 6, 5],
      [4, 6, 4],
    ]) {
      const card = grouped(sizes, " ");
      expect(scrubBankIds(`Beleg 4711 ${card} EUR`)).toBe("Beleg 4711 … EUR");
      expect(scrubBankIds(`2026 ${card}`)).toBe("2026 …");
      // One that starts like a year isn't looked for by its groups: the plain rule for fours takes the number with it.
      expect(scrubBankIds(`Beleg 4711 20${card.slice(2)} EUR`)).toBe("Beleg … EUR");
    }
    expect(scrubBankIds(`20${grouped([4, 4, 5], " ").slice(2)}`)).toBe("…");
    // An amount stays as it was.
    expect(scrubBankIds(`4711 ${grouped([4, 6], " ")} 1234,50 EUR`)).toBe("…90 1234,50 EUR");
    expect(scrubBankIds(["4711", "1234", "567890", "1234", "5678", "9012"].join(" "))).toBe("4711 …");
  });

  it("goes whole before two more numbers: an expiry date and a code, a receipt and a trace number, a phone number", () => {
    const sizes = [
      [4, 4, 4, 4],
      [4, 6, 5],
      [4, 6, 4],
      [4, 4, 5],
    ];
    for (const mark of MARKS) {
      for (const size of sizes) {
        for (const tail of ["1226 001234", "4011 001234", "0999 123456", "05432 123456"]) {
          const card = size.map((n) => "7".repeat(n)).join(mark);
          const scrubbed = scrubBankIds(`Karte ${card} ${tail}`);
          // The plain rule for fours takes the numbers after a card in plain fours with it, as it always did.
          if (mark === " " && size.length === 4) expect(scrubbed).toMatch(/^Karte …[^7]*$/);
          else expect(scrubbed, named(mark)).toBe(`Karte … ${tail}`);
        }
      }
    }
  });

  it("keeps the date, the amount or the count after one in plain fours", () => {
    for (const next of ["12.10.2026", "45,00 EUR", "17 Uhr", "12/28"]) {
      expect(scrubBankIds(`Karte ${grouped([4, 4, 4, 4], " ")} ${next}`)).toBe(`Karte … ${next}`);
    }
  });

  it("goes whole after a receipt and a trace number, which read as a card's start with its first group", () => {
    for (const mark of MARKS) {
      for (const sizes of [
        [4, 6, 5],
        [4, 6, 4],
        [4, 4, 5],
        [4, 4, 4, 4],
      ]) {
        const card = sizes.map((n) => "7".repeat(n)).join(mark);
        // The six digits before the first group end in four too, and start a card in fours.
        expect(scrubBankIds(["123456", "4711", card].join(mark)), `${sizes.join("-")}, ${named(mark)}`).not.toContain(
          "777",
        );
        expect(scrubBankIds(["4711", "123456", card].join(mark)), `${sizes.join("-")}, ${named(mark)}`).not.toContain(
          "7777",
        );
      }
    }
  });

  it("finds one glued to a word or after a date", () => {
    const card = grouped([4, 4, 4, 4], "-");
    expect(scrubBankIds(`Visa${card}`)).toBe("Visa…");
    expect(scrubBankIds(`2026-10-12-${card}.pdf`)).toBe("2026-10-12-….pdf");
    // A year right before it by the same mark goes with it: a card that starts like a year would leak otherwise.
    expect(scrubBankIds(`2026-${card}.pdf`)).toBe("….pdf");
  });

  it("takes no next column with one in wide groups, and none after numbers that aren't a card without it", () => {
    for (const mark of WIDE) {
      // One that ends like a phone number's area code goes whole too, before another number.
      for (const sizes of [
        ["1234", "5678", "9012"],
        ["1234", "567890"],
      ]) {
        expect(scrubBankIds(`Karte ${[...sizes, "0870"].join(mark)} 123456`)).toBe("Karte … 123456");
      }
      for (const next of ["2026-10-12", "12.10.2026", "14:05", "45,00 EUR", "1234.50", "12 Oct 2026", "0999-123456"]) {
        for (const [, sizes] of CARDS) {
          expect(scrubBankIds(`Karte ${grouped(sizes, mark)}${mark}${next}`)).toBe(`Karte …${mark}${next}`);
        }
        for (const sizes of [
          [4, 6],
          [4, 4, 4],
        ]) {
          const row = `${grouped(sizes, mark)}${mark}${next}`;
          expect(scrubBankIds(row)).toBe(row);
        }
      }
    }
  });

  it("finds one after a number with 00 in it that stands beside one a label took: it dials no country", () => {
    expect(scrubBankIds(`KTO ${grouped([7], "")}/0016${NBSP}${grouped([4, 6, 4], " ")}`)).toBe(`KTO …/0016${NBSP}…`);
  });

  it("leaves out one in narrow groups also when a card in wide groups runs into it", () => {
    for (const mark of WIDE) {
      for (const sizes of [
        [4, 6],
        [4, 4, 4, 4],
      ]) {
        const text = `${grouped(sizes, mark)}${mark}13${grouped([4, 4, 4, 4], "-")}`;
        expect(scrubBankIds(text), text).not.toMatch(/\d{4}$/);
      }
    }
  });
});

describe("a long number joined to groups", () => {
  /** What is left of the digits in a text, for a number whose own digits are all of one kind. */
  const left = (text: string, digit: string): number => text.split(digit).length - 1;
  const CLEANED: [string, (text: string) => string][] = [
    ["the scrub", scrubBankIds],
    ["a report", scrubReportText],
    [
      "the text sent for reading",
      (text) => {
        const cleaned = cleanForReading(`Musterfirma GmbH\nRef ${text}\nSumme 12,00 EUR`);
        return "held" in cleaned ? "" : cleaned.text;
      },
    ],
    [
      "the problem report's words",
      (text) => {
        const cleaned = cleanWords(`It showed ${text} twice`, []);
        return cleaned.ok ? cleaned.words : "";
      },
    ],
  ];

  it.each(CLEANED)(
    "goes whole in %s: before a card's fours, a year with its day and time, and after an IBAN's",
    (_, clean) => {
      // From eight digits, which the long-run rule knows, to eleven: cut into by four, what stays is too short for it.
      for (const mark of MARKS.filter((m) => m !== " ")) {
        for (const length of [8, 9, 10, 11, 12, 16]) {
          const long = "7".repeat(length);
          for (const text of [
            [long, "4321", "5689", "9012"],
            [long, "2026", "1012", "1405"],
            ["DE00", "1234", "5689", "0000", long],
          ])
            expect(left(clean(text.join(mark)), "7"), `${length} digits, ${named(mark)}`).toBe(0);
        }
      }
    },
  );

  it("goes whole wherever it is joined: drawn numbers, marks and groups", () => {
    const draw = (g: Gen) => {
      const groups = (n: number) => Array.from({ length: n }, () => g.pick(["4321", "5689", "2026", "1012", "0999"]));
      const parts = [...groups(g.int(0, 4)), "7".repeat(g.int(8, 14)), ...groups(g.int(0, 4))];
      return { text: parts.join(g.pick(MARKS)), start: g.pick(["", "Ref ", "Konto ", "DE00-", "12.10.2026 "]) };
    };
    forAll({ seed: 449, runs: 5000 }, draw, ({ start, text }) => {
      expect(left(scrubBankIds(start + text), "7")).toBe(0);
    });
  });
});

describe("an IBAN with a mark between its groups", () => {
  for (const mark of ["-", ".", NB_HYPHEN, EN_DASH, ...WIDE]) {
    it(`leaves it out whole, parted by ${named(mark)}`, () => {
      for (const scrub of [scrubBankIds, scrubGoogleId, scrubReportText]) {
        expect(scrub(`an ${iban(mark)} heute`)).toBe("an … heute");
        expect(scrub(`IBAN: ${iban(mark)}. Danke`)).toBe("IBAN: …. Danke");
      }
      expect(findIbanShapes(`an ${iban(mark)} heute`)).toBe(1);
      expect(findIbanShapes(`an ${iban(mark).toLowerCase()} heute`)).toBe(1);
    });
  }

  it("leaves out one with letters in its bank code, and the shortest, of fifteen characters", () => {
    const withBank = ["GB00", "MUST", ...grouped([4, 4, 4, 2], " ").split(" ")].join("-");
    expect(scrubBankIds(`to ${withBank} today`)).toBe("to … today");
    const shortest = ["NO00", ...grouped([4, 4, 3], " ").split(" ")].join("-");
    expect(scrubBankIds(`to ${shortest} today`)).toBe("to … today");
  });

  it("counts a German one with letters read for digits, parted by hyphens", () => {
    expect(findIbanShapes(`an DEOO-${iban("-").slice(5)}`)).toBe(1);
  });
});

describe("a labelled account number in groups", () => {
  it("leaves out the last group before a full stop", () => {
    expect(scrubBankIds(`Konto ${grouped([3, 3, 2], " ")}.`)).toBe("Konto ….");
    expect(scrubBankIds(`BLZ ${grouped([3, 3, 2], " ")}. Danke`)).toBe("BLZ …. Danke");
    expect(scrubBankIds(`Kontonummer: ${grouped([4, 3], " ")}.\nBetrag 5,00`)).toBe("Kontonummer: ….\nBetrag 5,00");
  });

  it("leaves out groups parted by hyphens, dots and no-break spaces", () => {
    for (const mark of MARKS) {
      expect(scrubBankIds(`Konto-Nr. ${grouped([3, 3, 2], mark)}, danke`)).toBe("Konto-Nr. …, danke");
      expect(scrubBankIds(`Account number: ${grouped([2, 3, 2], mark)}.`)).toBe("Account number: ….");
    }
  });

  it("keeps a date after the number, whole, short or with its month in words", () => {
    const number = grouped([7], "");
    for (const date of ["12.10.2026", "12.10.", "2.1.26", "12. Oktober 2026", "3. März", "1. Dez."]) {
      expect(scrubBankIds(`Konto ${number} ${date}`)).toBe(`Konto … ${date}`);
    }
    expect(scrubBankIds(`Konto ${number}-12.10.2026`)).toBe("Konto …-12.10.2026");
  });

  it("leaves out a last group that can't be a day, whatever follows its full stop", () => {
    const number = grouped([3, 3, 3], " ");
    for (const next of ["Mai war bezahlt", "Marken gekauft", "Janssen GmbH", "Decke bezahlt", "Mai-Rechnung"]) {
      expect(scrubBankIds(`Konto ${number}. ${next}`)).toBe(`Konto …. ${next}`);
      expect(scrubBankIds(`Konto ${number}.\n${next}`)).toBe(`Konto ….\n${next}`);
      expect(scrubBankIds(`BLZ ${grouped([3, 3, 2], " ")}. ${next}`)).toBe(`BLZ …. ${next}`);
    }
    expect(scrubBankIds(`Konto ${number}.\nOktober`)).toBe("Konto ….\nOktober");
  });

  it("leaves out a last group that could be a day, before a word that only starts like a month", () => {
    const words = ["Marken", "Janssen", "Decke", "Maier", "Junge", "Novum", "Augen", "Mai-Rechnung", "Seppel"];
    for (const next of [...words, "Marché", "10 Stück", "13. Etage", "10.50 EUR"]) {
      for (const day of ["3", "12", "31"]) {
        expect(scrubBankIds(`${KONTO} ${day}. ${next}`), next).toBe(`Konto …. ${next}`);
      }
    }
  });

  it("keeps a day before a month's own name, short form or number", () => {
    const months = ["Januar", "Jänner", "Feb.", "March", "Mrz", "Ma\u0308rz", "April", "Mai", "May", "Juni", "July"];
    for (const month of [...months, "Aug", "Sept.", "OKTOBER", "oktober", "Nov", "Dezember", "Dec", "10. 2026", "3."]) {
      for (const day of ["3", "03", "12", "31"]) {
        const date = `${day}. ${month}`;
        expect(scrubBankIds(`${KONTO} ${date}`), date).toBe(`Konto … ${date}`);
      }
    }
    expect(scrubBankIds(`${KONTO} 12.Oktober`)).toBe("Konto … 12.Oktober");
    expect(scrubBankIds(`${KONTO} 12. Mai-15. Juni`)).toBe("Konto … 12. Mai-15. Juni");
  });

  it("keeps an amount after the number", () => {
    expect(scrubBankIds(`${KONTO} 789.10 EUR`)).toBe("Konto … 789.10 EUR");
  });

  const LABELS = ["Kontonummer", "Konto-Nr.", "Kontonr.", "Konto-Nummer", "Kto.", "Kto. Nr.", "Kto.-Nr.", "Bankkonto"];
  it.each([...LABELS, "Girokonto", "Account no.", "Account number", "Sort code", "BLZ", "Bankleitzahl"])(
    "leaves out the number after %s, in its own case, in capitals and in small letters, by any mark",
    (label) => {
      for (const name of [label, label.toUpperCase(), label.toLowerCase()]) {
        for (const number of [grouped([7], ""), ...MARKS.map((mark) => grouped([3, 3, 2], mark))]) {
          expect(scrubBankIds(`Musterbank ${name}: ${number}, danke`)).toBe(`Musterbank ${name}: …, danke`);
          expect(scrubBankIds(`${name} ${number}`)).toBe(`${name} …`);
          expect(scrubBankIds(`${name} : ${number}`)).toBe(`${name} : …`);
          expect(findNumberShapes(`${name} ${number}`)).toBe(1);
        }
      }
    },
  );

  it("takes a card's groups after a label with what is joined to them, as it does without one", () => {
    for (const mark of MARKS) {
      for (const [, sizes] of CARDS) expect(scrubBankIds(`KONTONR. ${grouped(sizes, mark)}`)).toBe("KONTONR. …");
      // After a wide mark, a group that goes on with a dot reads as the next column.
      if (WIDE.includes(mark)) continue;
      expect(scrubBankIds(`KONTONR. ${grouped([4, 6, 5], mark)}.98765`)).toBe("KONTONR. …");
    }
  });

  const DATES = ["12.10.2026", "2026-10-12", "10/12/2026", "3. März", "12 Oct 2026", "31 Dezember"];
  const AMOUNTS = [
    "45,00 EUR",
    "1.234,50 €",
    "1,234.50",
    "1234.50",
    "1 234,50",
    "1 234.50",
    "1'234.50",
    "1,234,567.89",
  ];
  const PHONES_AND_ORDERS = ["0999-1234567", "0999 1234567", "0999 / 1234567", "302-1234567-1234567"];
  it.each([[[7]], [[4, 4]], [[4, 4, 4]], [[4, 4, 4, 4]]])(
    "keeps the next columns after a number in groups of %j: a date, a time, an amount, a phone or an order number",
    (sizes) => {
      for (const mark of WIDE) {
        for (const inner of [" ", "-", ".", mark]) {
          for (const next of [...DATES, "14:05", ...AMOUNTS, ...PHONES_AND_ORDERS]) {
            const row = [grouped(sizes, inner), next, "8,40"].join(mark);
            expect(scrubBankIds(`Konto ${row}`), row).toBe(`Konto ${["…", next, "8,40"].join(mark)}`);
          }
        }
      }
    },
  );

  it("keeps an amount one space after the number whole, but for one with a space in its thousands", () => {
    for (const label of ["Konto", "KTO", "Girokonto", "Account no."]) {
      for (const number of [
        grouped([7], ""),
        grouped([4, 4], " "),
        grouped([3, 3, 3], "-"),
        grouped([4, 4, 4, 4], " "),
      ]) {
        for (const amount of ["45,00 EUR", "8.40", "1.234,50", "1,234.50", "1'234.50", "1234,50", "12345,00"]) {
          expect(scrubBankIds(`${label} ${number} ${amount}`)).toBe(`${label} … ${amount}`);
        }
      }
      expect(scrubBankIds(`${label} ${grouped([7], "")} 1 234,50`)).toBe(`${label} … 1 234,50`);
      // The groups before the last could be the account's, so they go.
      expect(scrubBankIds(`${label} ${grouped([3, 3], " ")} 789,50`)).toBe(`${label} … 789,50`);
      expect(scrubBankIds(`${label} ${grouped([4, 7], " ")},50`)).toBe(`${label} …,50`);
    }
  });

  /** Gaps between groups as scanned text has them, in turn. */
  const UNEVEN = [
    "   |   ",
    "    |  ",
    "  |    ",
    "\t|   ",
    " | \t",
    "- |- ",
    " -| -",
    "- |-",
    "-| - ",
    "-|  -  ",
    " -|-",
    " –|  ",
  ];
  it.each(UNEVEN)("goes whole with the gaps %j, and takes no next column", (gaps) => {
    const [first, second] = gaps.split("|") as [string, string];
    for (const label of ["Konto", "KTO", "Spendenkonto:"]) {
      for (const [a, b, c] of [
        ["123", "456", "789"],
        ["1234", "5678", "90"],
        ["12", "345", "678"],
      ] as const) {
        const number = a + first + b + second + c;
        expect(scrubBankIds(`${label} ${number}, danke`)).toBe(`${label} …, danke`);
        for (const gap of ["  ", "   ", "\t", " - "]) {
          for (const next of [...DATES, "14:05", ...AMOUNTS, ...PHONES_AND_ORDERS]) {
            const text = `${label} ${number}${gap}${next}`;
            expect(scrubBankIds(text), text).toBe(`${label} …${gap}${next}`);
          }
        }
      }
    }
  });

  it("keeps a count in the next column after seven digits in one piece or more", () => {
    for (const gap of ["  ", "   ", "\t"]) {
      const row = ["2", "Stk", "8,40"].join(gap);
      for (const length of [7, 10]) {
        expect(scrubBankIds(`Konto ${"7".repeat(length)}${gap}${row}`)).toBe(`Konto …${gap}${row}`);
      }
    }
  });

  it("takes the last of its wide groups also when a date, a time or an amount stands one space after it", () => {
    for (const mark of WIDE) {
      for (const last of ["678", "5678", "0678"]) {
        for (const next of ["12.10.2026", "14:05", "3. März", "456,50 EUR", "45,00 EUR"]) {
          // These two read as one amount in thousands.
          if (last === "678" && next.startsWith("456")) continue;
          for (const first of [["1234"], ["1234", "5678", "9012"]]) {
            const text = `Konto ${[...first, last].join(mark)} ${next}`;
            expect(scrubBankIds(text), text).toMatch(/^Konto …(?!\D*\d?678)/);
          }
        }
      }
    }
  });

  it("knows a label whose words are parted by any mark, and one before a colon with any mark", () => {
    for (const mark of MARKS) {
      for (const words of ["Konto~Nr.", "KONTO~Nummer", "Kto.~Nr.", "Account~no.", "Sort~code"]) {
        const label = words.replace("~", mark);
        expect(scrubBankIds(`${label} ${grouped([7], "")}`), label).toBe(`${label} …`);
        expect(bankDetailTriggers(`${label} siehe unten`), label).toEqual([{ kind: "keyword" }]);
      }
      expect(scrubBankIds(`Konto-Nr.${mark}: ${grouped([7], "")}`)).toBe(`Konto-Nr.${mark}: …`);
    }
  });

  it("knows any word that ends in Konto right before a number, but not a discount", () => {
    for (const label of ["Spendenkonto", "Geschäftskonto:", "POSTBANKKONTO", "Treuhandkonto :", "Spendenkonto-Nr."]) {
      expect(scrubBankIds(`${label} ${grouped([3, 3, 1], " ")}`)).toBe(`${label} …`);
      expect(findNumberShapes(`${label} ${grouped([7], "")}`), label).toBe(1);
    }
    for (const line of ["Skonto 2 %", "2% SKONTO: 4,50 EUR", "Diskonto 3 %", "Spendenkonto der Musterbank 12"]) {
      expect(scrubBankIds(line)).toBe(line);
      expect(bankDetailTriggers(line)).toEqual([]);
    }
  });

  it("knows a discount's compounds from an account whose name ends in an s", () => {
    const seven = grouped([7], "");
    for (const discount of ["Kassenskonto", "Gesamtskonto", "BARSKONTO", "Lieferantenskonto", "Rechnungsskonto"]) {
      expect(scrubBankIds(`${discount} ${seven}`)).toBe(`${discount} ${seven}`);
    }
    const accounts = ["Erlöskonto", "Erlo\u0308skonto", "ERLÖSKONTO", "Vereinskonto", "Geschäftskonto", "Großkonto"];
    for (const account of [...accounts, "Abschlusskonto", "Gesamtkonto", "Sonderkonto", "Zahlungskonto"]) {
      expect(scrubBankIds(`${account} ${seven}`)).toBe(`${account} …`);
      expect(findNumberShapes(`${account} ${seven}`), account).toBe(1);
    }
  });

  /** What no bank account's number looks like. */
  const NO_ACCOUNTS = [
    ...["23,80 EUR", "5,00", "550.00", "1.234,50 EUR", "1,234.50", "1 234,50", "1'234.50", "12345,00"],
    ...["12.10.2026", "12.10.26", "2026-10-12", "10/31/2026", "12. Oktober", "3. März 2026", "12 Oct 2026", "14:05"],
  ];
  const NOT_BANK = ["Kundenkonto", "Punktekonto", "Treuekonto", "PRÄMIENKONTO", "Zeitkonto", "Mietkonto", "Sachkonto"];

  it("keeps an amount, a date and a time right after a word that ends in Konto, whatever account it is", () => {
    for (const word of [...NOT_BANK, "Girokonto", "Spendenkonto", "Erlöskonto"]) {
      for (const between of [" ", ": ", "\n", "  "]) {
        for (const value of NO_ACCOUNTS) {
          const line = `${word}${between}${value}`;
          expect(scrubBankIds(line)).toBe(line);
          expect(bankDetailTriggers(line), line).toEqual([]);
        }
      }
    }
  });

  it("keeps fewer than five digits after a word for an account that no bank keeps, and takes a longer number", () => {
    for (const word of NOT_BANK) {
      for (const value of [
        "1250",
        "1.250 Punkte",
        "12 Stempel",
        "12,5 Std",
        "3",
        "471 1",
        "4711  12.10.2026",
        "4711 45,00",
      ]) {
        expect(scrubBankIds(`${word} ${value}`)).toBe(`${word} ${value}`);
        expect(bankDetailTriggers(`${word}: ${value}`)).toEqual([]);
      }
      for (const mark of MARKS) {
        expect(scrubBankIds(`${word} ${grouped([4, 4], mark)}`)).toBe(`${word} …`);
        expect(scrubBankIds(`${word} ${grouped([1, 2, 2], mark)}`)).toBe(`${word} …`);
      }
      expect(scrubBankIds(`${word} ${grouped([5], "")} 45,00`)).toBe(`${word} … 45,00`);
    }
    // A bank's account can be that short, and so can one whose kind isn't known.
    for (const word of ["Spendenkonto", "Girokonto", "Musterkonto"]) {
      expect(scrubBankIds(`${word} 4711`)).toBe(`${word} …`);
    }
  });
});

describe("a bank label glued to the end of an IBAN", () => {
  const VALUES = [
    `BIC: ${["MUST", "DE00", "XXX"].join("")}`,
    `BLZ ${grouped([3, 3, 2], " ")}`,
    `Kontonummer: ${grouped([7], "")}`,
    `KTO\n${grouped([5], "")}`,
  ];

  it.each(["-", ".", " ", "", ...WIDE])("leaves the IBAN and the label's value out, parted by %j", (mark) => {
    for (const value of VALUES) {
      const text = `an ${iban(mark)}${value}`;
      expect(scrubBankIds(text), value).not.toMatch(/\d|MUST/);
      expect(bankDetailTriggers(text).length, value).toBeGreaterThan(0);
      const scan = `Musterfirma GmbH\nVielen Dank für Ihren Einkauf\nSumme 12,00 EUR\n${text}`;
      expect(routeScan([scan]), value).toEqual({ route: "hold", reason: "uncleaned" });
    }
  });

  it("isn't looked for inside an ID", () => {
    for (const id of ["1aB2c3kTo5F6g7H8i9J0kLmNoPqRsTuVw", "1aB2c3D4e5F6bLz8i9J0kLmNoPqRsTuVw"]) {
      expect(scrubGoogleId(id)).toBe(id);
    }
  });
});

/**
 * Numbers that aren't an account or a card. None has a shape that the scrub took before it knew the other groupings.
 * "~" stands for a hyphen where the real-data guard would take the line for a card.
 */
const ORDINARY = [
  // Dates and times.
  "12.10.2026",
  "2026-10-12",
  "12/10/2026",
  "2026-10-12T14:05:22+02:00",
  "14:05:33",
  "01.09.2026-30.09.2026",
  "2026-10-12_1405",
  "2026~1012~1405",
  "2026~1012~1405~22",
  "2023~2024~2025~2026",
  // Phone numbers.
  "+49 999 1234567",
  "0999/123456-12",
  "0151~2345~6789",
  "0045~1234~5678",
  "0049~1512~3456~789",
  "0049 151234 56789",
  "0999 123456 05432",
  "0999 123456 2026",
  "0049.151234.5678",
  "+49~1512~3456~7890",
  "+1-555-123-4567",
  "+1.555.123.4567",
  "138-1234-5678",
  "01.23.45.67.89",
  // Amazon's order, digital order, invoice and document numbers.
  "302-1234567-1234567",
  "D01-1234567-1234567",
  "DE00A1BCDEFGH",
  "INV-DE-2026-1234567",
  "3f2b1234~1234~4123~8123~1234abcd1234",
  "3F2B1234~1234~4123~8123~1234ABCD1234",
  // Amounts.
  "€1,234,567.89",
  "1.234.567,89 €",
  "1 234 567,89",
  "1'234'567.89 CHF",
  "1234,56",
  // Postcodes, house numbers, tickets, rows, receipts, versions and addresses.
  "05432 Musterstadt, Musterstr. 12-14",
  "RE-2026-0042",
  "2026-123456-1234",
  "Beleg 4711-0815",
  "Zeile 1234",
  "EAN 4 006381 333931",
  "ISBN 978-3-16-148410-0",
  "4711  2  1,99  3,98",
  "4711\t12\t0999",
  "0815  12.10.2026  14:05  0012",
  "2023 - 2024 - 2025 - 2026",
  "1234  5678  9012",
  "v26.12.1",
  "192.168.100.200",
  "ab12-some-file-name-here",
  "AB12-CDEF-GHIJ-KLMN",
  // IDs from Google and the app.
  "18c1234567890abc",
  "1aB2c3D4e5F6g7H8i9J0kLmNoPqRsTuVw",
].map(hyphens);

function hyphens(text: string): string {
  return text.replaceAll("~", "-");
}

describe("ordinary numbers", () => {
  it.each(ORDINARY)("keeps %s", (text) => {
    expect(scrubGoogleId(text)).toBe(text);
    expect(scrubReportText(text)).toBe(text);
    expect(findNumberShapes(text)).toBe(0);
    expect(findIbanShapes(text)).toBe(0);
  });

  it("keeps an Amazon document link and a run ID whole in a report", () => {
    for (const text of [
      "https://www.amazon.de/documents/download/3f2b1234~1234~4123~8123~1234abcd1234/invoice.pdf",
      "Run 20261102-090000-111111",
    ].map(hyphens)) {
      expect(scrubReportText(text)).toBe(text);
    }
  });

  it("keeps an amount and a date beside a number that only starts like a card", () => {
    const lead = grouped([4, 6], " ");
    expect(scrubBankIds(`${lead} 1234,50 EUR`)).toBe(`${lead} 1234,50 EUR`);
    expect(scrubBankIds(`12.10.2026 ${grouped([6, 5], " ")}`)).toBe(`12.10.2026 ${grouped([6, 5], " ")}`);
  });
});

/** Phone numbers with what can stand after them on the line, "~" for each mark. None may be read as a card. */
const PHONES = [
  // A country code, then a landline number in 4 and 6 digits, before a postcode, a year or an extension.
  "+49~9988~123456~05876",
  "+49~9988~123456~2026",
  "+49~9988~123456~1234",
  "+49~(0)9988~123456~05876",
  "+49~(0)~9988~123456~05876",
  "+49(0)9988~123456~05876",
  "(+49)~9988~123456~05876",
  "+43~5372~123456~6330",
  "+41~4466~818000~8004",
  "+353~4412~345678~2026",
  "+1~5551~234567~90210",
  "+ 49~9988~123456~05876",
  // The code joined to the area code.
  "+4144~668180~8004",
  "+4351~234567~2026",
  // Dialled with 00.
  "0049~9988~123456~05876",
  "(0049)~9988~123456~2026",
  "0049~(0)9988~123456~05876",
  "00353~4412~345678~2026",
  // In fours.
  "+49~1512~3456~7890~2026",
  "+49~1512~3456~7890~05876",
  "+4915~1234~5678~2026",
  "+49151~2345~6789~05876",
  "0151~2345~6789~2026",
  "0151~2345~6789~05876",
  "0049~1512~3456~7890",
  "0049~1512~3456~789~2026",
  "0049~1512~3456~7890~2026",
];

describe("a phone number with a postcode, a year or an extension after it", () => {
  /** Twelve digits in fours parted by plain spaces were always taken, by the oldest card rule. */
  const TAKEN_BEFORE = /\d{4}(?: \d{4}){2}/;
  const stays = (text: string): void => {
    expect(findNumberShapes(text), text).toBe(0);
    if (TAKEN_BEFORE.test(text)) return;
    expect(scrubBankIds(text), text).toBe(text);
    expect(scrubReportText(text), text).toBe(text);
  };

  it.each(PHONES)("stays: %s, whatever the mark", (shape) => {
    for (const mark of MARKS) stays(`Tel. ${shape.replaceAll("~", mark)} Musterstadt`);
  });

  it("loses no more than before when it was taken before", () => {
    expect(scrubBankIds(["Tel. 0049", "9988", "123456", "05876 Musterstadt"].join(" "))).toBe(
      "Tel. …56 05876 Musterstadt",
    );
    expect(scrubBankIds(["Tel. 00353", "4412", "345678", "2026"].join(" "))).toBe("Tel. 0…78 2026");
  });

  it("stays: any country code, area code and number", () => {
    forAll(
      { seed: 451, runs: 4000 },
      (g) => {
        const mark = g.pick(MARKS);
        const code = `${g.pick(["+", "00"])}${g.int(1, 999)}`;
        const area = `${g.pick(["", "", "(0)"])}${g.int(1000, 9999)}`;
        const after = g.pick([some(g, 5), some(g, 4), String(g.int(1990, 2039))]);
        return `Tel. ${[code, area, some(g, 6), after].join(mark)} Musterstadt`;
      },
      stays,
    );
  });

  it("hides no card that stands after it, or after another number with a plus", () => {
    for (const mark of MARKS) {
      for (const sizes of [
        [4, 6, 5],
        [4, 6, 4],
      ]) {
        const card = grouped(sizes, mark);
        for (const before of ["+49 999 1234567", "+49 9988 123456", "0999 123456", "+12.50", "RE-2026-0042", "+1234"]) {
          const scrubbed = scrubBankIds(`${before} ${card}`);
          // With plain spaces throughout, the oldest card rule takes the end of the number before it as well.
          if (mark === " ") expect(scrubbed, before).toMatch(/^\D*[\d., -]*…$/);
          else expect(scrubbed, before).toBe(`${before} …`);
        }
      }
    }
  });

  it("is still taken in fours when it is too long for a phone number", () => {
    for (const mark of MARKS.filter((m) => m !== " ")) {
      expect(scrubBankIds(["0151", "2345", "6789", "0123", "4567"].join(mark))).toBe("…");
      expect(scrubBankIds(["10151", "2345", "6789", "0123"].join(mark))).toBe("1…");
    }
  });
});

const WORDS = ["Kaufmuster", "Summe", "Danke", "Rechnung vom", "Tel.", "bis", "Karte", "für", "Seite", "am", "Nr."];
const SEPARATORS = [" ", ", ", "\n", " · ", ": ", " | "];

const some = (g: Gen, n: number): string => g.array(n, n, (h) => String(h.int(0, 9))).join("");
const two = (g: Gen, min: number, max: number): string => String(g.int(min, max)).padStart(2, "0");

/** An ordinary number of any kind, with drawn digits. */
function ordinary(g: Gen): string {
  const [day, month, year] = [two(g, 1, 28), two(g, 1, 12), String(g.int(1990, 2039))];
  const cents = g.pick([some(g, 2), "00"]);
  const [group, decimal] = g.pick([
    [",", "."],
    [".", ","],
    [" ", ","],
    ["'", "."],
    ["", "."],
    ["", ","],
  ] as const);
  const thousands = g.array(0, 2, (h) => some(h, 3));
  const amount = `${[String(g.int(1, 999)), ...thousands].join(group)}${decimal}${cents}`;
  const mark = g.pick([" ", "-", ".", "/"]);
  return g.pick([
    () => `${day}.${month}.${year}`,
    () => `${year}-${month}-${day}`,
    () => `${month}/${day}/${year}`,
    () => `${year}-${month}-${day}T${two(g, 0, 23)}:${two(g, 0, 59)}:${two(g, 0, 59)}Z`,
    () => `${two(g, 0, 23)}:${two(g, 0, 59)}`,
    () => g.pick([`€${amount}`, `${amount} €`, `${amount} EUR`, amount]),
    () => `+${g.int(1, 99)}${mark}${some(g, 3)}${mark}${some(g, 7)}`,
    () => `0${g.int(100, 999)}${mark}${some(g, 6)}`,
    () => `00${g.int(1, 9)}${g.int(0, 9)}-${some(g, 4)}-${some(g, 4)}`,
    () => `${g.pick(["302", "305", "D01"])}-${some(g, 7)}-${some(g, 7)}`,
    () => `DE${some(g, 2)}${g.pick(["ABCD", "WXYZ"])}${some(g, 5)}`,
    () => `${some(g, 5)} Musterstadt`,
    () => `Musterstr. ${g.int(1, 200)}`,
    () => `RE-${year}-${some(g, 4)}`,
    () => `#${g.int(1, 9999)}`,
  ])();
}

describe("properties", () => {
  it("leaves ordinary text as it is, whatever ordinary numbers stand between its words", () => {
    forAll(
      { seed: 448, runs: 4000 },
      (g) => g.array(1, 6, (h) => `${h.pick(WORDS)} ${ordinary(h)}${h.pick(SEPARATORS)}`).join(""),
      (text) => {
        expect(scrubGoogleId(text)).toBe(text);
        expect(findNumberShapes(text)).toBe(0);
      },
    );
  });

  it("leaves no card in ordinary text, and only the card out of it", () => {
    forAll(
      { seed: 449, runs: 4000 },
      (g) => {
        const mark = g.pick(MARKS);
        const sizes = g.pick(mark === " " ? [CARDS[0]![1], CARDS[1]![1]] : CARDS.map(([, s]) => s));
        // A card starts with 3 to 6; one that starts like a year or an international phone number isn't looked for.
        const digits = sizes.map((n, i) => (i === 0 ? String(g.int(3, 6)) + some(g, n - 1) : some(g, n)));
        const around = (): string => `${g.pick(WORDS)} ${ordinary(g)}${g.pick(SEPARATORS)}${g.pick(WORDS)}`;
        return { before: around(), card: digits.join(mark), after: around() };
      },
      ({ before, card, after }) => {
        expect(scrubGoogleId(`${before} ${card} ${after}`)).toBe(`${before} … ${after}`);
        expect(findNumberShapes(`${before} ${card} ${after}`)).toBe(1);
      },
    );
  });

  it("finds nothing more in a text it has scrubbed", () => {
    const piece = (g: Gen): string =>
      g.pick([
        () => g.pick(WORDS),
        () => g.pick(["Konto", "BLZ", "IBAN", "DE00", "DE", "Kto."]),
        () => some(g, g.int(1, 7)),
        () => ordinary(g),
      ])();
    forAll(
      { seed: 450, runs: 4000 },
      (g) => g.array(1, 12, (h) => piece(h) + h.pick([...MARKS, "\n", ": "])).join(""),
      (text) => {
        for (const scrub of [scrubBankIds, scrubGoogleId]) expect(scrub(scrub(text))).toBe(scrub(text));
      },
    );
  });
});

describe("a long text", () => {
  const LENGTH = 100_000;
  const LIMIT_MS = 100;
  const CHECKS = [
    scrubBankIds,
    scrubReportText,
    findIbanShapes,
    findNumberShapes,
    findUnsureIbanShapes,
    findLowerCaseIbanShapes,
    findGluedLabels,
    maskIban,
  ];
  const long = (unit: string): string => unit.repeat(Math.ceil(LENGTH / unit.length)).slice(0, LENGTH);

  /**
   * The checks that never read the text within the limit. It counts CPU time, so a busy Mac doesn't slow a try. Each check
   * takes a tenth of the limit or less when nothing else runs; one whose time grows with the square takes seconds.
   */
  function slow(text: string): string[] {
    return CHECKS.filter((check) => {
      for (let tries = 0; tries < 10; tries++) {
        const { ms: took } = cpuTime(() => check(text));
        if (took <= LIMIT_MS) return false;
        if (took > 20 * LIMIT_MS) return true;
      }
      return true;
    }).map((check) => check.name);
  }

  const KINDS = [
    "-",
    ".",
    " ",
    "  ",
    "\t",
    " - ",
    "sort code ",
    "1",
    "1234",
    "123456",
    "2026",
    "a",
    "A",
    "\n",
    "+",
    "Konto",
    "DE00",
    "abcd1234",
  ];

  it.each(KINDS)("is read in time: %j, alone and with each other kind", { timeout: 120_000 }, (kind) => {
    for (const other of ["", ...KINDS]) expect(slow(long(kind + other)), `${kind}${other}`).toEqual([]);
  });

  it("is read in time: a start, then one kind to the end", { timeout: 120_000 }, () => {
    for (const start of [KONTO, "Konto", "Kundenkonto", "DE", "DE00-", "+49 ", "abcd1234-", "https://www.amazon.de/"]) {
      for (const kind of KINDS) expect(slow(start + long(kind)), start + kind).toEqual([]);
    }
  });

  it("is read in time: drawn mixes, repeated and not", { timeout: 120_000 }, () => {
    forAll(
      { seed: 452, runs: 40 },
      (g) => {
        const piece = (h: Gen): string => h.pick([...KINDS, ...MARKS, "/", ":", "O", "Mai", "BIC", "€"]);
        const pieces = g.pick([g.int(3, 8), 2000]);
        return g.array(pieces, pieces, piece).join("");
      },
      (unit) => expect(slow(long(unit))).toEqual([]),
    );
  });
});

describe("the check before a scan is read", () => {
  const receipt = (line: string): string =>
    ["Musterfirma GmbH", "Vielen Dank für Ihren Einkauf", "Summe 12,00 EUR", "12.10.2026 14:05", line].join("\n");

  it("counts each new shape, and sends the text without it, never the scan", () => {
    for (const value of [
      ...MARKS.map((mark) => `Karte ${grouped([4, 4, 4, 4], mark)}`),
      ...MARKS.map((mark) => `Karte ${grouped([4, 6, 5], mark)}`),
      `an ${iban("-")}`,
      `Konto ${grouped([3, 3, 2], " ")}.`,
    ]) {
      expect(bankDetailTriggers(receipt(value)), value).toHaveLength(1);
      const route = routeScan([receipt(value)]);
      if (route.route !== "text") throw new Error(`route: ${route.route}`);
      expect(route.text).toBe(receipt(value.replace(/(?:DE00|\d).*\d/, "…")));
    }
  });

  it("reads the text as it stands, and not only with even gaps: there a number with 00 before a card dials a country", () => {
    const line = `0012  ${grouped([4, 6, 5], " ")}`;
    expect(findNumberShapes(line)).toBe(1);
    expect(routeScan([receipt(line)]).route).toBe("text");
  });

  it("sends no digit of a card before two more numbers, nor of a labelled account with uneven gaps", () => {
    const card = [4, 4, 4, 4].map((n) => "7".repeat(n));
    for (const line of [
      ...MARKS.map((mark) => `Karte ${card.join(mark)} 1226 001234`),
      ...["   ", "- ", " -", "    "].map((gap) => `Spendenkonto ${["777", "777", "777"].join(gap)}   45,00`),
      `Konto ${["777", "777", "777"].join("   ")}`,
    ]) {
      const route = routeScan([receipt(line)]);
      if (route.route !== "text") throw new Error(`route: ${route.route}, ${JSON.stringify(line)}`);
      expect(route.text, JSON.stringify(line)).not.toContain("7");
    }
  });

  it("holds what it held before: an IBAN parted by dots, and one with letters read for digits", () => {
    for (const value of [iban("."), `DEOO.${iban(".").slice(5)}`, `DEOO${NBSP}${iban(NBSP).slice(5)}`]) {
      expect(findUnsureIbanShapes(`an ${value}`), value).toBe(1);
      expect(cleanForReading(receipt(`an ${value}`)), value).toEqual({ held: "uncleaned" });
    }
  });

  it("holds an IBAN in small letters that only shows once the number glued to it is left out", () => {
    const small = ["de00", ...grouped([4, 4, 4, 4], " ").split(" ")].join(NBSP);
    expect(routeScan([receipt(`Konto ${grouped([4], "")}${small}`)])).toEqual({ route: "hold", reason: "uncleaned" });
  });

  it("holds an IBAN parted by hyphens with letters read for digits", () => {
    expect(routeScan([receipt(`an DEOO-${iban("-").slice(5)}`)])).toEqual({ route: "hold", reason: "uncleaned" });
  });

  /** A card's groups with these gaps between them, in turn. */
  const gapped = (sizes: readonly number[], gaps: readonly string[]): string =>
    gaps.reduce((text, gap) => text.replace("|", gap), grouped(sizes, "|"));
  const UNEVEN = [
    ["   ", "  ", " "],
    ["  ", " ", "  "],
    ["   ", "   ", "   "],
    ["    ", "\t", " "],
    ["- ", "- ", "- "],
    [" -", "-", "  -  "],
  ];

  it.each([
    ["nothing", [""]],
    ["a date", ["12.10.2026", "2026-10-12", "12/10/26", "12 Oct 2026"]],
    ["a time", ["14:05", "14:05:33"]],
    ["a receipt number", ["17", "123", "4711", "47110", "0815"]],
    ["a trace number", ["123456", "001234", "1234567"]],
    ["an expiry date", ["1228", "12/28", "12-28"]],
    ["an amount", ["45,00", "8.40"]],
  ])("never sends the scan of a card with uneven gaps, with %s before it or after it", (_, others) => {
    for (const sizes of [
      [4, 4, 4, 4],
      [4, 6, 5],
      [4, 6, 4],
    ]) {
      for (const gaps of UNEVEN) {
        const card = gapped(sizes, gaps);
        for (const other of others) {
          for (const gap of [" ", "  ", "   "]) {
            for (const line of [`Karte ${card}${gap}${other}`, `${other}${gap}${card}`]) {
              expect(routeScan([receipt(line)]).route, JSON.stringify(line)).not.toBe("scan");
            }
          }
        }
      }
    }
  });

  it("holds the scan of a card with uneven gaps, which the scrub leaves in", () => {
    const card = gapped([4, 4, 4, 4], ["   ", "  ", " "]);
    expect(scrubBankIds(`Karte ${card}`)).toBe(`Karte ${card}`);
    expect(routeScan([receipt(`Karte ${card}`)])).toEqual({ route: "hold", reason: "uncleaned" });
  });

  it("holds the scan of an IBAN with a space on one side of its hyphens", () => {
    for (const mark of ["- ", " -"]) {
      expect(routeScan([receipt(`an ${iban(mark)}`)]), mark).toEqual({ route: "hold", reason: "uncleaned" });
    }
  });

  it("never sends the scan of a long number in one piece, from 14 digits to 19, whatever it is", () => {
    for (const length of [14, 15, 16, 17, 18, 19]) {
      for (const line of [`Karte ${grouped([length], "")}`, `Visa${grouped([length], "")} 12/28`]) {
        const route = routeScan([receipt(line)]);
        if (route.route !== "text") throw new Error(`route: ${route.route}, ${length} digits`);
        expect(route.text).toBe(receipt(line.replace(/\d{14,}/, "…")));
      }
    }
    // A till's barcode has 13 digits, and no card has 20.
    for (const length of [13, 20]) expect(findNumberShapes(grouped([length], "")), String(length)).toBe(0);
  });

  it.each([[[8, 8]], [[6, 10]], [[8, 10, 1]]])("never sends the scan of a number in groups of %j", (sizes) => {
    for (const gap of [...MARKS, "   ", "- "]) {
      const route = routeScan([receipt(`Karte ${grouped(sizes, gap)} EUR`)]);
      if (route.route !== "text") throw new Error(`route: ${route.route}, ${named(gap)}`);
      // The first six digits, or the last one, can stay in the text.
      expect(route.text).not.toMatch(/\d{7}/);
    }
  });

  it("sends the scan of a number in groups that a till's and an invoice's rows have too", () => {
    const rows = [
      [4, 4, 6],
      [4, 5, 5],
      [4, 5, 6],
      [4, 6, 6],
      [4, 3, 3, 4],
      [4, 3, 4, 5],
    ];
    for (const sizes of rows) {
      for (const mark of ["  ", "\t", "-", "   "]) {
        expect(routeScan([receipt(grouped(sizes, mark))]), grouped(sizes, mark)).toEqual({ route: "scan" });
      }
    }
    // Five blanks or more part columns, not a number's groups.
    expect(routeScan([receipt(grouped([4, 4, 4, 4], "     "))])).toEqual({ route: "scan" });
  });

  it("holds an IBAN in wide groups that is glued to a number, as before", () => {
    for (const start of ["DE", "De"]) {
      const text = `${grouped([4, 6, 4], "-")}${iban("  ").replace("DE", start)}`;
      expect(routeScan([receipt(text)]), start).toEqual({ route: "hold", reason: "uncleaned" });
    }
  });

  it("still sends an ordinary receipt as the scan", () => {
    for (const line of [
      `Tel. ${["0151", "2345", "6789"].join(" ")}`,
      "Tel. +49 9988 123456 05876 Musterstadt",
      `USt-IdNr. DE${"0".repeat(9)} 0999-1234567`,
      "Karte **** **** **** 1234",
      "EAN 4 006381 333931  1  1,99",
      "ISBN 978-3-16-148410-0",
      "4711  2  1,99  3,98",
      "0815  12.10.2026  14:05  0012",
      "19%  10,00  1,90  11,90",
      "Bestellung 302-1234567-1234567",
    ]) {
      expect(routeScan([receipt(line)]), line).toEqual({ route: "scan" });
    }
  });
});

describe("the problem report's words", () => {
  it("still refuses an IBAN parted by dots, and takes a card in any grouping out", () => {
    expect(cleanWords(`It said ${iban(".")}`, [])).toEqual({ ok: false, refused: "bank-details" });
    expect(cleanWords(`Paid with ${grouped([4, 6, 5], "-")}.`, [])).toMatchObject({ ok: true, words: "Paid with …." });
  });

  it("still refuses an ID, an email or a link that a number in a new grouping stands in", () => {
    const card = grouped([4, 6, 5], "-");
    expect(cleanWords(`See ab-${card}-cdefgh`, [])).toEqual({ ok: false, refused: "long-id" });
    expect(cleanWords(`Write to ${card}@example.org`, [])).toEqual({ ok: false, refused: "email" });
    expect(cleanWords(`See https://example.org/${card}`, [])).toEqual({ ok: false, refused: "link" });
  });
});

describe("the log", () => {
  const entry = {
    time: new Date("2026-11-14T14:20:05.000Z"),
    offsetMinutes: 60,
    run: "20261114-152005-111111",
    person: "Demo Person",
    why: "Filed",
    change: "20261114-152005-111111-1",
    kind: "cell",
    where: "Finance sheet",
    via: "app",
    version: "0.1.0",
    column: "Details",
  } as const;
  const row = (text: string): Record<string, string> => {
    const cells = buildLogRow({ ...entry, newValue: text, newExact: { kind: "text", text } });
    return Object.fromEntries(LOG_COLUMNS.map((c, i) => [c, cells[i]!]));
  };

  it("leaves a new shape out and marks the row masked, so undo skips it", () => {
    expect(row(`Karte ${grouped([4, 6, 5], " ")}`)).toMatchObject({
      "New value": "Karte …",
      "New (exact)": "",
      Masked: "yes",
    });
  });

  it("keeps the run's own IDs and an ordinary value with its exact form", () => {
    expect(row("302-1234567-1234567")).toMatchObject({
      Run: entry.run,
      Change: entry.change,
      "New (exact)": "text:302-1234567-1234567",
      Masked: "",
    });
  });
});

describe("the real-data guard", () => {
  const planted = [
    ...MARKS.map((mark) => `card ${grouped([4, 4, 4, 4], mark)}`),
    ...MARKS.map((mark) => `card ${grouped([4, 6, 5], mark)}`),
    ...MARKS.map((mark) => `card ${grouped([4, 6, 4], mark)}`),
    `pay ${iban("-").replace("DE00", "DE12")}`,
    `Konto ${grouped([3, 3, 2], " ")}.`,
  ];

  it.each(planted)("refuses planted number %#, in code as in prose", (text) => {
    expect(shapesIn(text, { digits: false })).toEqual(["bank-id"]);
    const unified = `diff --git a/src/a.ts b/src/a.ts\n+++ b/src/a.ts\n@@ -0,0 +1 @@\n+const a = "${text}";`;
    expect(diffFindings({ unified, nameStatusZ: "M\0src/a.ts\0" }, null, { files: [], shapeFiles: [] })).toEqual([
      { kind: "bank-id", path: "src/a.ts", line: 1 },
    ]);
  });
});
