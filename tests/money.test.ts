import { describe, expect, it } from "vitest";
import { formatMoney, parseMoney, tryParseMoney } from "../src/shared/money";

describe("parseMoney", () => {
  it.each([
    ["€12.35", 1235],
    ["€1,234.56", 123456],
    ['"€9,876.54"', 987654],
    ["12.35", 1235],
    ["€7.77", 777],
    ["€118.07", 11807],
    ["€1,000,000.00", 100000000],
    ["€5", 500],
    ["€5.5", 550],
    ["  €18.25 ", 1825],
    ["-€12.35", -1235],
    ["€-12.35", -1235],
    ["-12.35", -1235],
    ["€0.00", 0],
  ])("%s → %i cents", (input, cents) => {
    expect(parseMoney(input)).toBe(cents);
  });

  it("accepts API numbers without float drift", () => {
    expect(parseMoney(4.35)).toBe(435);
    expect(parseMoney(0.1 + 0.2)).toBe(30);
    expect(parseMoney(-118.07)).toBe(-11807);
  });

  it.each(["", "€", "abc", "€1,23.45", "€12,34", "€1.234,56", "€12.359", "--12.35", "€12.35€", "1 234.56"])(
    "rejects %j",
    (input) => {
      expect(tryParseMoney(input)).toBeNull();
      expect(() => parseMoney(input)).toThrow(/Not a valid amount/);
    },
  );

  it("rejects non-finite numbers", () => {
    expect(tryParseMoney(Number.NaN)).toBeNull();
  });
});

describe("formatMoney", () => {
  it.each([
    [1235, "€12.35"],
    [123456, "€1,234.56"],
    [987654, "€9,876.54"],
    [5, "€0.05"],
    [0, "€0.00"],
    [100000000, "€1,000,000.00"],
    [-1235, "-€12.35"],
  ])("%i → %s", (cents, text) => {
    expect(formatMoney(cents)).toBe(text);
  });

  it("round-trips", () => {
    for (const s of ["€0.01", "€999.99", "€1,000.00", "€56,789.10"]) expect(formatMoney(parseMoney(s))).toBe(s);
  });

  it("rejects fractional cents", () => {
    expect(() => formatMoney(17.5)).toThrow();
  });
});
