// The seeded generator behind the property tests: the same seed draws the same cases on every run, and a failing
// case names its seed, its run and its own seed, so it can be drawn again alone.

import { describe, expect, it } from "vitest";
import { forAll, forAllAsync, generator } from "./helpers/property";

describe("generator", () => {
  it("draws the same values from the same seed", () => {
    const a = generator(42);
    const b = generator(42);
    const draws = (g: ReturnType<typeof generator>) => Array.from({ length: 50 }, () => g.int(-1_000_000, 1_000_000));
    expect(draws(a)).toEqual(draws(b));
  });

  it("draws different values from different seeds, and different values one after another", () => {
    const draws = (seed: number) => {
      const g = generator(seed);
      return Array.from({ length: 20 }, () => g.int(0, 1_000_000));
    };
    expect(draws(1)).not.toEqual(draws(2));
    expect(new Set(draws(1)).size).toBeGreaterThan(1);
  });

  it("keeps int within its bounds, both included, across a range wider than 32 bits", () => {
    const g = generator(7);
    const small = Array.from({ length: 2000 }, () => g.int(-3, 3));
    expect(Math.min(...small)).toBe(-3);
    expect(Math.max(...small)).toBe(3);
    expect(small.every(Number.isInteger)).toBe(true);
    const wide = Array.from({ length: 2000 }, () => g.int(0, 2 ** 40));
    expect(wide.every((n) => Number.isInteger(n) && n >= 0 && n <= 2 ** 40)).toBe(true);
    expect(wide.some((n) => n > 2 ** 33)).toBe(true);
  });

  it("picks only from the items given, and arrays have a length within the bounds", () => {
    const g = generator(3);
    for (let i = 0; i < 200; i++) {
      expect(["a", "b", "c"]).toContain(g.pick(["a", "b", "c"]));
      const arr = g.array(2, 5, (h) => h.bool());
      expect(arr.length).toBeGreaterThanOrEqual(2);
      expect(arr.length).toBeLessThanOrEqual(5);
    }
  });

  it("draws even and odd integers across the widest range it takes, 2^53 values", () => {
    const g = generator(13);
    const top = Array.from({ length: 200 }, () => g.int(0, Number.MAX_SAFE_INTEGER));
    expect(top.some((n) => n % 2 === 0)).toBe(true);
    expect(top.some((n) => n % 2 === 1)).toBe(true);
  });

  it("throws on an empty pick, a range with max below min, or a range of more than 2^53 values", () => {
    const g = generator(1);
    expect(() => g.pick([])).toThrow();
    expect(() => g.int(2, 1)).toThrow();
    expect(() => g.int(-Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER)).toThrow();
    expect(() => g.int(0, 2 ** 53)).toThrow();
  });
});

describe("forAll", () => {
  it("checks every run and passes when the property holds", () => {
    let runs = 0;
    forAll(
      { seed: 9, runs: 25 },
      (g) => g.int(0, 10),
      () => {
        runs++;
      },
    );
    expect(runs).toBe(25);
  });

  it("names the seed, the run, the case seed and the case when the property fails", () => {
    const failing = () =>
      forAll(
        { seed: 11, runs: 100 },
        (g) => g.int(0, 9),
        (n) => {
          if (n === 7) throw new Error("seven");
        },
      );
    expect(failing).toThrow(/seed 11, run \d+ \(case seed \d+\): 7\n.*seven/s);
  });

  it("draws a failing case again from its case seed alone", () => {
    let message = "";
    try {
      forAll(
        { seed: 5, runs: 100 },
        (g) => [g.int(0, 99), g.int(0, 99)],
        ([a, b]) => {
          if (a! + b! > 150) throw new Error("big");
        },
      );
    } catch (e) {
      message = (e as Error).message;
    }
    const caseSeed = Number(/case seed (\d+)/.exec(message)![1]);
    const g = generator(caseSeed);
    expect(message).toContain(JSON.stringify([g.int(0, 99), g.int(0, 99)]));
  });
});

describe("forAllAsync", () => {
  it("draws the cases forAll draws, and checks every one", async () => {
    const [sync, async]: [number[], number[]] = [[], []];
    const drawInt = (g: ReturnType<typeof generator>) => g.int(0, 1_000_000);
    forAll({ seed: 9, runs: 25 }, drawInt, (n) => void sync.push(n));
    await forAllAsync({ seed: 9, runs: 25 }, drawInt, async (n) => void async.push(n));
    expect(async).toHaveLength(25);
    expect(async).toEqual(sync);
  });

  it("fails on a check that rejects, naming the seed, the run, the case seed and the case", async () => {
    const failing = forAllAsync(
      { seed: 11, runs: 100 },
      (g) => g.int(0, 9),
      async (n) => {
        await Promise.resolve();
        if (n === 7) throw new Error("seven");
      },
    );
    await expect(failing).rejects.toThrow(/seed 11, run \d+ \(case seed \d+\): 7\n.*seven/s);
  });
});
