// Gives a whole test file more than Vitest's 5 seconds because its work is real: hundreds of drawn cases,
// every source file parsed, a bundle built and started. Such a file is quick on a quiet Mac, and runs past 5 seconds
// only when other suites share the cores. Where one test or group does the work, give the limit to that one alone, as
// bank-mask.test.ts does. Everything else keeps the 5 seconds, so a test that is slow or hangs fails soon.

import { vi } from "vitest";

/** Long enough for real work on a busy Mac. A hang still fails. */
export const REAL_WORK_MS = 30_000;

/**
 * Called once at the top of a test file, before its tests: each may take REAL_WORK_MS. `work` says what the file does
 * that takes the time. Waiting for a clock, a poll or a retry isn't work: fake the clock instead.
 */
export function waitsForRealWork(work: string): void {
  if (work.trim() === "") throw new Error("Say what this file does that takes the time.");
  vi.setConfig({ testTimeout: REAL_WORK_MS });
}
