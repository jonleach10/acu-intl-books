// A small seeded generator for property tests. No dependency: each property draws its cases from a fixed seed, so
// every run checks the same cases, and a failure names the seed, the run and the case's own seed, from which
// `generator(caseSeed)` draws that one case again.

/** Draws values from one seed. */
export interface Gen {
  /** A float in [0, 1), with 53 bits. */
  next(): number;
  /**
   * An integer in [min, max], both included, every one equally likely. At most 2^53 values (max − min below 2^53):
   * a wider range would draw only every other integer, so it throws.
   */
  int(min: number, max: number): number;
  /** True with probability `p`. */
  bool(p?: number): boolean;
  pick<T>(items: readonly T[]): T;
  /** Between `min` and `max` items, both included. */
  array<T>(min: number, max: number, item: (g: Gen) => T): T[];
}

/** mulberry32, two draws per float. */
export function generator(seed: number): Gen {
  let state = seed >>> 0;
  const next32 = (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return (t ^ (t >>> 14)) >>> 0;
  };
  const g: Gen = {
    next: () => ((next32() >>> 5) * 2 ** 26 + (next32() >>> 6)) / 2 ** 53,
    int: (min, max) => {
      if (!Number.isInteger(min) || !Number.isInteger(max) || max < min) {
        throw new Error(`int needs integers with min ≤ max, got ${min} and ${max}`);
      }
      if (max - min >= 2 ** 53) throw new Error(`int draws at most 2^53 values, got ${min} to ${max}`);
      return min + Math.floor(g.next() * (max - min + 1));
    },
    bool: (p = 0.5) => g.next() < p,
    pick: (items) => {
      if (items.length === 0) throw new Error("pick needs at least one item");
      return items[g.int(0, items.length - 1)]!;
    },
    array: (min, max, item) => Array.from({ length: g.int(min, max) }, () => item(g)),
  };
  return g;
}

export interface PropertyOptions {
  /** Fixed per property, so every run checks the same cases. */
  seed: number;
  /** How many cases to draw. */
  runs: number;
}

/** The seed of one case: from the property's seed and the run, so the case can be drawn again alone. */
export function caseSeed(seed: number, run: number): number {
  return (Math.imul(seed >>> 0, 0x9e3779b1) + run) >>> 0;
}

/**
 * Draws `runs` cases and checks each. `check` fails by throwing (an `expect` that fails, for one). The error names
 * the seed, the run, the case seed and the case as JSON, then the check's own message.
 */
export function forAll<T>(options: PropertyOptions, draw: (g: Gen) => T, check: (value: T) => void): void {
  for (let run = 0; run < options.runs; run++) {
    const seed = caseSeed(options.seed, run);
    const value = draw(generator(seed));
    try {
      check(value);
    } catch (e) {
      throw failure(options, run, seed, value, e);
    }
  }
}

/** `forAll` for a check that waits, such as one on ports that return promises. One case at a time, in order. */
export async function forAllAsync<T>(
  options: PropertyOptions,
  draw: (g: Gen) => T,
  check: (value: T) => Promise<void>,
): Promise<void> {
  for (let run = 0; run < options.runs; run++) {
    const seed = caseSeed(options.seed, run);
    const value = draw(generator(seed));
    try {
      await check(value);
    } catch (e) {
      throw failure(options, run, seed, value, e);
    }
  }
}

function failure(options: PropertyOptions, run: number, seed: number, value: unknown, e: unknown): Error {
  const why = e instanceof Error ? e.message : String(e);
  return new Error(`Property failed at seed ${options.seed}, run ${run} (case seed ${seed}): ${show(value)}\n${why}`, {
    cause: e,
  });
}

function show(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) => (Object.is(v, -0) ? "-0" : v));
}
