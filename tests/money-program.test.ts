// The program's money (#88 PR A, plan §4.2, §6 Money). For the current program, €1,234.56, every Money function
// equals the frozen copy of today's money.ts (tests/helpers/legacy-naming.ts) over a generated corpus. Then round
// trips for four other formats. Synthetic amounts only.

import { describe, expect, it } from "vitest";
import { formatIncomingIn, moneyOf, parseMoneyFormat, tryParseMoneyIn } from "../src/shared/program-format";
import * as current from "../src/shared/money";
import * as legacy from "./helpers/legacy-naming";

const EURO_FORMAT = parseMoneyFormat("€1,234.56")!;
const euro = moneyOf({ moneyFormat: EURO_FORMAT });

/** Cents at every digit-count boundary, both signs. */
const CENTS = (() => {
  const out = new Set<number>([0, 1, 5, 9, 10, 50, 99, 100, 101, 1235, 123456, 100_000_000_000]);
  for (let p = 1; p <= 1e12; p *= 10) for (const c of [p - 1, p, p + 1, p * 3 + 7]) out.add(c);
  return [...out].flatMap((c) => (c === 0 ? [0] : [c, -c]));
})();

/** Text a sheet, a CSV, a person or a file name might give: signs, prefixes, spaces, quotes, separators, decimals. */
const TEXTS = (() => {
  const wholes = ["", "0", "1", "12", "123", "1234", "1,234", "12,345", "1,234,567", "1,23", "1234,567", "1.234"];
  const moreWholes = ["1 234", "1'234", "007", "1,,234"];
  const fractions = ["", ".", ".5", ".50", ".505", ",50", ",5", " .50", ". 50"];
  const heads = ["", "-", "+", "€", "-€", "€-", "- €", "€ -", "-€ ", "€ ", " € ", "--", "+€", "€€", "EUR", "- ", "€- "];
  const wraps = [
    (s: string) => s,
    (s: string) => ` ${s} `,
    (s: string) => `"${s}"`,
    (s: string) => `" ${s} "`,
    (s: string) => ` "${s}" `,
    (s: string) => `"${s}`,
    (s: string) => `'${s}'`,
    (s: string) => `${s} €`,
    (s: string) => `${s}€`,
    (s: string) => `${s}-`,
  ];
  const out: string[] = [];
  for (const w of [...wholes, ...moreWholes])
    for (const f of fractions) for (const h of heads) for (const wrap of wraps) out.push(wrap(`${h}${w}${f}`));
  return [...out, "", " ", '"', '""', "€", "seventy", "1e3", "0x10", "١٢٣", "1 234.56", "\t€5\n"];
})();

const NUMBERS = [
  0,
  -0,
  1,
  -1,
  0.1,
  0.125,
  0.005,
  1.005,
  4.35,
  -4.35,
  1 / 3,
  123456.789,
  1e21,
  Number.MAX_SAFE_INTEGER,
  Number.MIN_VALUE,
  NaN,
  Infinity,
  -Infinity,
];

/**
 * The frozen copy's answer with its -0 as 0: the one way money.ts now differs from it (Q187, property finding 1), since
 * a zero with a minus ("-€0.00") or a number that rounds to minus zero is 0 cents, never -0.
 */
function noMinusZero<T>(value: T): T {
  return Object.is(value, -0) ? (0 as T) : value;
}

/** The value or the error message: so a throw is compared too. */
function outcome<T>(f: () => T): T | { threw: string } {
  try {
    return f();
  } catch (err) {
    return { threw: err instanceof Error ? err.message : String(err) };
  }
}

describe("the current program's money, €1,234.56, equals today's money.ts", () => {
  it("formats every amount as formatMoney does, and refuses what it refuses", () => {
    expect(TEXTS.length).toBeGreaterThan(10_000);
    for (const c of [...CENTS, 1.5, NaN, Infinity])
      expect(
        outcome(() => euro.format(c)),
        String(c),
      ).toEqual(outcome(() => legacy.formatMoney(c)));
  });

  it("parses every text and number as tryParseMoney and parseMoney do", () => {
    // Over 20,000 inputs, so `expect` is called only for one that differs: it costs far more than the parsing.
    type Answer = number | { threw: string };
    const same = (a: Answer, b: Answer) =>
      Object.is(a, b) || (typeof a === "object" && typeof b === "object" && a.threw === b.threw);
    for (const input of [...TEXTS, ...NUMBERS, ...CENTS.map((c) => legacy.formatMoney(c))]) {
      const [tried, triedBefore] = [euro.tryParse(input), noMinusZero(legacy.tryParseMoney(input))];
      if (!Object.is(tried, triedBefore)) expect(tried, JSON.stringify(input)).toBe(triedBefore);
      const [now, before] = [outcome(() => euro.parse(input)), outcome(() => noMinusZero(legacy.parseMoney(input)))];
      if (!same(now, before)) expect(now, JSON.stringify(input)).toEqual(before);
    }
  });

  it("reads money in as moneyInCents does", () => {
    const texts = ["+€30.00", " +€30.00", "€30.00", "+", "", "-€1.00", "+30,00 €", "'+€1"];
    for (const text of texts)
      for (const n of [null, ...NUMBERS])
        expect(euro.moneyIn(text, n), `${text} ${n}`).toBe(noMinusZero(legacy.moneyInCents(text, n)));
  });

  it("has the receipt-name reader's amount pattern, character for character", () => {
    expect(euro.namePattern).toBe(legacy.AMOUNT);
    expect(euro.namePattern).toBe(String.raw`€\s*[\d,]*\d(?:\.\d{1,2})?`);
  });

  it("writes Amount cells with the import's number format, exactly", () => {
    expect(euro.sheetPattern).toBe('"€"#,##0.00');
  });

  it("writes money in as the sheet shows it, and reads that text back as money in", () => {
    expect(formatIncomingIn(EURO_FORMAT, 3000)).toBe("+€30.00");
    expect(formatIncomingIn(EURO_FORMAT, 123456)).toBe("+€1,234.56");
    expect(euro.moneyIn(formatIncomingIn(EURO_FORMAT, 3000), 30.00)).toBe(3000);
  });
});

/** Other programs' formats: each with what it shows for -1,234,567.89 and its Sheets and name patterns. */
const OTHERS = [
  {
    example: "1.234,56 €",
    shows: "-1.234.567,89 €",
    sheetPattern: '#,##0.00" €"',
    namePattern: String.raw`[\d.]*\d(?:,\d{1,2})?\s*€`,
  },
  {
    example: "1 234,56 XTS",
    shows: "-1 234 567,89 XTS",
    sheetPattern: '#,##0.00" XTS"',
    namePattern: String.raw`[\d ]*\d(?:,\d{1,2})?\s*XTS`,
  },
  {
    example: "1'234.56 Fr.",
    shows: "-1'234'567.89 Fr.",
    sheetPattern: '#,##0.00" Fr."',
    namePattern: String.raw`[\d']*\d(?:\.\d{1,2})?\s*Fr\.`,
  },
  { example: "1234.56", shows: "-1234567.89", sheetPattern: "0.00", namePattern: String.raw`\d*\d(?:\.\d{1,2})?` },
];

describe.each(OTHERS)("the money of a program in $example", ({ example, shows, sheetPattern, namePattern }) => {
  const money = moneyOf({ moneyFormat: parseMoneyFormat(example)! });
  const name = new RegExp(`^(?:${money.namePattern})$`);

  it("writes amounts in its format", () => {
    expect(money.format(-123_456_789)).toBe(shows);
    expect(money.format(123456)).toBe(example);
    expect(() => money.format(1.5)).toThrow("Cents must be an integer, got 1.5");
  });

  it("reads back every amount it writes, quoted or not, and numbers as the sheet gives them", () => {
    for (const c of CENTS) {
      const text = money.format(c);
      expect(money.tryParse(text), text).toBe(c);
      expect(money.parse(text), text).toBe(c);
      expect(money.tryParse(`"${text}"`), text).toBe(c);
      expect(money.tryParse(` ${text} `), text).toBe(c);
    }
    expect(money.tryParse(4.35)).toBe(435);
    expect(money.tryParse(NaN)).toBeNull();
    expect(money.moneyIn("+anything", 30.00)).toBe(3000);
    expect(money.moneyIn("30.00", 30.00)).toBeNull();
  });

  it("writes money in with a leading +, as the sheet shows it, and reads it back as money in", () => {
    const text = formatIncomingIn(parseMoneyFormat(example)!, 123456);
    expect(text).toBe(`+${example}`);
    expect(money.moneyIn(text, 1234.56)).toBe(123456);
  });

  it("refuses the current program's amounts, unless it writes them the same way", () => {
    for (const text of ["€12.35", "-€1,234.56"]) {
      expect(money.tryParse(text), text).toBeNull();
      expect(() => money.parse(text)).toThrow(`Not a valid amount: ${JSON.stringify(text)}`);
    }
    expect(euro.tryParse(money.format(123456))).toBe(example === "1234.56" ? 123456 : null);
  });

  it("has its own name and Sheets patterns, and its names' amounts match only its own", () => {
    expect(money.namePattern).toBe(namePattern);
    expect(money.sheetPattern).toBe(sheetPattern);
    for (const c of CENTS.filter((c) => c > 0)) expect(name.test(money.format(c)), money.format(c)).toBe(true);
    expect(name.test("€12.35")).toBe(false);
    expect(new RegExp(`^(?:${euro.namePattern})$`).test(money.format(1235))).toBe(false);
  });
});

describe("parseMoneyFormat, for receipt names", () => {
  it("refuses _ and / anywhere in the format, since the amount goes into receipt file names", () => {
    for (const bad of ["€_1,234.56", "_1,234.56", "1,234.56_", "1,234.56 a/b", "/1,234.56", "1_234.56", "1/234,56"])
      expect(parseMoneyFormat(bad), bad).toBeNull();
    expect(parseMoneyFormat("€1,234.56")).not.toBeNull();
  });

  it("quotes a double quote in a format's symbol for the Sheets pattern", () => {
    expect(moneyOf({ moneyFormat: parseMoneyFormat('X"1,234.56')! }).sheetPattern).toBe('"X"\\"""#,##0.00');
  });
});

describe("tryParseMoneyIn, now tryParseMoney's algorithm for any format", () => {
  const eur = parseMoneyFormat("€1,234.56")!;
  const fr = parseMoneyFormat("1'234.56 Fr.")!;

  it("takes no space after a minus, as tryParseMoney doesn't", () => {
    for (const text of ["- 5", "- €5", "€- 5", "-  €5"]) expect(tryParseMoneyIn(eur, text), text).toBeNull();
    expect(tryParseMoneyIn(fr, "- 5.00 Fr.")).toBeNull();
    expect(tryParseMoneyIn(eur, "-€ 5")).toBe(-500);
    expect(tryParseMoneyIn(eur, "€ -5")).toBe(-500);
    expect(tryParseMoneyIn(fr, "-5.00 Fr.")).toBe(-500);
  });

  it("strips a CSV export's outer quotes", () => {
    expect(tryParseMoneyIn(eur, '"€60.00"')).toBe(6000);
    expect(tryParseMoneyIn(eur, '" €60.00 "')).toBe(6000);
    expect(tryParseMoneyIn(fr, `"1'000.00 Fr."`)).toBe(100000);
  });

  it("takes a number as the sheet gives it", () => {
    expect(tryParseMoneyIn(eur, 60)).toBe(6000);
    expect(tryParseMoneyIn(fr, 4.35)).toBe(435);
    expect(tryParseMoneyIn(fr, Infinity)).toBeNull();
  });
});

describe("money.ts, the current program's money by name", () => {
  it("keeps formatMoney, tryParseMoney, parseMoney and moneyInCents as they were, but 0 for -0", () => {
    for (const c of [...CENTS, 1.5, NaN])
      expect(
        outcome(() => current.formatMoney(c)),
        String(c),
      ).toEqual(outcome(() => legacy.formatMoney(c)));
    for (const input of [...TEXTS, ...NUMBERS]) {
      expect(current.tryParseMoney(input), JSON.stringify(input)).toBe(noMinusZero(legacy.tryParseMoney(input)));
      expect(
        outcome(() => current.parseMoney(input)),
        JSON.stringify(input),
      ).toEqual(outcome(() => noMinusZero(legacy.parseMoney(input))));
    }
    for (const text of ["+€30.00", "€30.00", " +1", ""])
      for (const n of [null, ...NUMBERS])
        expect(current.moneyInCents(text, n), `${text} ${n}`).toBe(noMinusZero(legacy.moneyInCents(text, n)));
  });

  it("is the Money of the current program's format", () => {
    expect(current.EURO_MONEY.format(123456)).toBe("€1,234.56");
    expect(current.EURO_MONEY.sheetPattern).toBe('"€"#,##0.00');
  });
});
