import { REAL_WORK_MS } from "./real-work";

/**
 * The limit for a test that runs the sandbox's whole monthly cycle: the import, Amazon, the inbox, the app and the log,
 * once or twice. One cycle is that test's subject or the state it starts from, so it can't do less. It takes a fifth of a
 * second on a quiet Mac, up to 7 s with three full suites at once, and so has run past Vitest's 5 s.
 */
export const WHOLE_CYCLE = { timeout: REAL_WORK_MS };
