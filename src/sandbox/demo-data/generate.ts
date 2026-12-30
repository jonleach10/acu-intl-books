// The sandbox's demo data generator (docs/sandbox.md, Demo data): every input of a monthly cycle, made
// up, in the real formats, so the real parsers and matchers run on it. The same seed always gives the
// same bytes: a PRNG seeded by month, fixed dates, no clock, no Math.random, no locale.
//
// One generator. The `sandbox` profile plants every awkward case and lists them in `planted`.

import { sandboxProfile } from "./sandbox-profile";
import type { DemoData, DemoProfile } from "./types";

export type * from "./types";

export interface GenerateOptions {
  /** A whole number from 0. */
  seed: number;
  /** `sandbox` (the default) plants every awkward case. */
  profile?: DemoProfile;
}

const PROFILES: Record<DemoProfile, (seed: number) => Promise<DemoData>> = {
  sandbox: sandboxProfile,
};

export async function generateDemoData(opts: GenerateOptions): Promise<DemoData> {
  if (!Number.isSafeInteger(opts.seed) || opts.seed < 0)
    throw new Error(`The demo data seed must be a whole number from 0, got ${opts.seed}`);
  return PROFILES[opts.profile ?? "sandbox"](opts.seed);
}
