// A seeded PRNG for the demo data: the same seed and month always give the same numbers. Integer
// arithmetic only (mulberry32), so it never depends on the clock, the locale or Math.random.

export interface Random {
  /** A number in [0, 1). */
  next(): number;
  /** An integer in [min, max], both included. */
  int(min: number, max: number): number;
  pick<T>(items: readonly T[]): T;
}

/** The generator for one month of one seed, as docs/sandbox.md says: a PRNG seeded by month. */
export function randomFor(seed: number, year: number, month: number): Random {
  if (!Number.isSafeInteger(seed) || seed < 0)
    throw new Error(`The demo data seed must be a whole number from 0, got ${seed}`);
  let state = mix(mix(seed) ^ (year * 100 + month));
  const next = (): number => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
  return {
    next,
    int: (min, max) => min + Math.floor(next() * (max - min + 1)),
    pick: (items) => {
      if (items.length === 0) throw new Error("Nothing to pick from");
      return items[Math.floor(next() * items.length)]!;
    },
  };
}

/** Spreads a seed's bits, so seeds 1 and 2 start far apart. Seeds above 2^32 fold their high bits in. */
function mix(n: number): number {
  let h = (n ^ Math.floor(n / 2 ** 32)) | 0;
  h = Math.imul(h ^ (h >>> 16), 0x45d9f3b);
  h = Math.imul(h ^ (h >>> 16), 0x45d9f3b);
  return (h ^ (h >>> 16)) | 0;
}
