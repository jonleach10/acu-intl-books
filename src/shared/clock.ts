// The clock port: the time now, a pause, and a repeating timer. A run that holds the run lock refreshes it
// on a timer and pauses before it reads its claim back. The real clock is Node's; the fake one
// (src/sandbox/fakes/clock.ts) moves only when a test or the sandbox moves it.

/** Stops a timer that `every` started. */
export type StopTimer = () => void;

export interface Clock {
  now(): Date;
  /** Resolves after `ms` milliseconds. */
  wait(ms: number): Promise<void>;
  /** Calls `fn` every `ms` milliseconds until stopped. `fn` handles its own errors. */
  every(ms: number, fn: () => void | Promise<void>): StopTimer;
}

/** Node's clock. A timer never keeps the process alive on its own. */
export const realClock: Clock = {
  now: () => new Date(),
  wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  every: (ms, fn) => {
    const timer = setInterval(() => void fn(), ms);
    timer.unref();
    return () => clearInterval(timer);
  },
};
