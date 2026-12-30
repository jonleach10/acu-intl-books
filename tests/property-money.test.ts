// Properties of money (invariant 1: integer cents): text and cents round-trip, in the sheet's €1,234.56 and in any
// Money format a program may set; sums stay exact; nothing parsed is a fraction of a cent. Fixed seeds, synthetic
// amounts.

import { describe, expect, it } from "vitest";
import { formatMoney, tryParseMoney } from "../src/shared/money";
import { formatMoneyIn, parseMoneyFormat, tryParseMoneyIn } from "../src/shared/program-format";
import { forAll, type Gen } from "./helpers/property";

const RUNS = 500;

/** Edges first, then any size up to the largest safe integer. Never -0. */
function cents(g: Gen, max = Number.MAX_SAFE_INTEGER): number {
  const edge = [0, 1, -1, 9, 10, 99, 100, 101, 999, 1000, 99_999, 100_000, 123_456, 99_999_999, max, -max];
  const n = g.pick([
    () => g.pick(edge),
    () => g.int(-1000, 1000),
    () => g.int(-10_000_000, 10_000_000),
    // Size and sign apart: int is exact only for ranges up to 2^53, and -max to max is twice that.
    () => g.int(0, max) * (g.bool() ? -1 : 1),
  ])();
  return n === 0 ? 0 : n;
}

/** Numbers from the Sheets API that are, or round to, minus zero cents. */
const NEGATIVE_ZEROS = [-0, -0.001, -0.002, -0.0049, -1e-9];

/** The sheet's text for cents, built digit by digit here rather than by formatMoney. */
function sheetText(c: number): string {
  const abs = Math.abs(c);
  const whole = String(Math.floor(abs / 100));
  const groups: string[] = [];
  for (let end = whole.length; end > 0; end -= 3) groups.unshift(whole.slice(Math.max(0, end - 3), end));
  return `${c < 0 ? "-" : ""}€${groups.join(",")}.${String(abs % 100).padStart(2, "0")}`;
}

describe("money: the sheet's €1,234.56", () => {
  it("formats then parses back to the same cents", () => {
    forAll({ seed: 101, runs: RUNS }, cents, (c) => {
      expect(tryParseMoney(formatMoney(c))).toBe(c);
    });
  });

  it("parses then formats back to the same text", () => {
    forAll(
      { seed: 102, runs: RUNS },
      (g) => sheetText(cents(g)),
      (text) => {
        expect(formatMoney(tryParseMoney(text)!)).toBe(text);
      },
    );
  });

  it("reads every other spelling it accepts as the same cents: no symbol, no grouping, the minus after the symbol, CSV quotes, one or no cent digits", () => {
    forAll(
      { seed: 103, runs: RUNS },
      (g) => cents(g, 10 ** 13),
      (c) => {
        const text = sheetText(c);
        const sign = c < 0 ? "-" : "";
        const abs = text.replace(/^-?€/, "");
        const plain = abs.replaceAll(",", "");
        const spellings = [
          `${sign}${abs}`,
          `${sign}€${plain}`,
          `${sign}${plain}`,
          `"${text}"`,
          `  ${text}  `,
          ...(sign ? [`€-${abs}`] : []),
          ...(plain.endsWith("0") ? [`${sign}€${plain.slice(0, -1)}`] : []),
          ...(plain.endsWith(".00") ? [`${sign}€${plain.slice(0, -3)}`] : []),
        ];
        for (const s of spellings) expect([s, tryParseMoney(s)]).toEqual([s, c]);
      },
    );
  });

  it("takes a number from the Sheets API as euros and cents, to the exact cent, for amounts up to €1bn", () => {
    forAll(
      { seed: 104, runs: RUNS },
      (g) => cents(g, 100_000_000_000),
      (c) => {
        expect(tryParseMoney(c / 100)).toBe(c);
      },
    );
  });

  it("sums exactly: the cents of many amounts add up to the cents of their formatted total", () => {
    forAll(
      { seed: 105, runs: RUNS },
      (g) => g.array(0, 40, (h) => cents(h, 100_000_000)),
      (amounts) => {
        const parsed = amounts.map((c) => tryParseMoney(formatMoney(c))!);
        const total = parsed.reduce((s, c) => s + c, 0);
        expect(Number.isSafeInteger(total)).toBe(true);
        expect(tryParseMoney(formatMoney(total))).toBe(amounts.reduce((s, c) => s + c, 0));
      },
    );
  });

  it("never parses text into a fraction of a cent", () => {
    forAll(
      { seed: 106, runs: RUNS },
      (g) => {
        const digits = g.array(1, 12, (h) => h.pick(["0", "1", "2", "5", "9"])).join("");
        const tail = g.pick(["", ".", ".0", ".00", ".5", ".05", ".50", ".999", ",5", ",50", ".1.2"]);
        return `${g.pick(["", "-", "€", "-€", "€-"])}${digits}${tail}`;
      },
      (text) => {
        const c = tryParseMoney(text);
        if (c !== null) expect(Number.isSafeInteger(c)).toBe(true);
        if (c !== null) expect(Object.is(c, -0)).toBe(false);
      },
    );
  });

  it("reads a zero with a minus, in every spelling it accepts, or a number that rounds to minus zero, as 0, never -0", () => {
    forAll(
      { seed: 108, runs: RUNS },
      (g): string | number => {
        const n = g.pick(["0", "0.0", "0.00", "00", "000.00", "0,000.00"]);
        return g.pick<string | number>([`-€${n}`, `€-${n}`, `-${n}`, `"-€${n}"`, ` -€${n} `, g.pick(NEGATIVE_ZEROS)]);
      },
      (input) => {
        expect(Object.is(tryParseMoney(input), 0)).toBe(true);
      },
    );
  });

  it("formats only whole cents", () => {
    forAll(
      { seed: 107, runs: 200 },
      (g) => g.int(-1_000_000, 1_000_000) + g.pick([0.5, 0.1, 0.01, 0.999]),
      (notCents) => {
        expect(() => formatMoney(notCents)).toThrow();
      },
    );
  });
});

/** A Money format example of 1234.56, from the parts programs use: a symbol before, after or none. */
function moneyExample(g: Gen): string {
  const decimal = g.pick([".", ","]);
  const group = g.pick(["", " ", "'", ...[".", ","].filter((c) => c !== decimal)]);
  const symbol = g.pick(["€", "$", "£", "CHF", "EUR", "kr", "zł", "R$", "Fr.", "'", "+", "(", "*"]);
  const place = g.pick(["before", "after", "none"] as const);
  const prefix = place === "before" ? `${symbol}${g.pick(["", " "])}` : "";
  const suffix = place === "after" ? `${g.pick(["", " "])}${symbol}` : "";
  return `${prefix}1${group}234${decimal}56${suffix}`;
}

describe("money: any program's Money format", () => {
  it("formats then parses back to the same cents", () => {
    forAll(
      { seed: 111, runs: RUNS },
      (g) => ({ example: moneyExample(g), cents: cents(g, 10 ** 13) }),
      ({ example, cents: c }) => {
        const format = parseMoneyFormat(example)!;
        expect(format).not.toBeNull();
        expect(tryParseMoneyIn(format, formatMoneyIn(format, c))).toBe(c);
      },
    );
  });

  it("formats 123456 cents as the example itself", () => {
    forAll({ seed: 112, runs: RUNS }, moneyExample, (example) => {
      expect(formatMoneyIn(parseMoneyFormat(example)!, 123_456)).toBe(example);
    });
  });

  it("reads a zero with a minus, before or after the prefix or with no symbol, or a number that rounds to minus zero, as 0, never -0", () => {
    forAll(
      { seed: 113, runs: RUNS },
      (g) => {
        const example = moneyExample(g);
        const { prefix, suffix, decimal } = parseMoneyFormat(example)!;
        const n = g.pick(["0", `0${decimal}0`, `0${decimal}00`]);
        const input = g.pick<string | number>([
          `-${prefix}${n}${suffix}`,
          `${prefix}-${n}${suffix}`,
          `-${n}`,
          g.pick(NEGATIVE_ZEROS),
        ]);
        return { example, input };
      },
      ({ example, input }) => {
        expect(Object.is(tryParseMoneyIn(parseMoneyFormat(example)!, input), 0)).toBe(true);
      },
    );
  });
});
