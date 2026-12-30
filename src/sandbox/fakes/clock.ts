// The fake clock: time stands still until a test or the sandbox moves it on. `advance` fires every timer
// that falls due, in time order, and waits for each one before the next, so a refresh that reads and
// writes a fake sheet has finished when `advance` resolves. `wait` moves time on by its own length.

import type { Clock, StopTimer } from "../../shared/clock";

interface Timer {
  every: number;
  due: number;
  fn: () => void | Promise<void>;
  stopped: boolean;
}

export class FakeClock implements Clock {
  private time: number;
  private readonly timers: Timer[] = [];

  constructor(start: Date) {
    this.time = start.getTime();
  }

  now(): Date {
    return new Date(this.time);
  }

  async wait(ms: number): Promise<void> {
    await this.advance(ms);
  }

  every(ms: number, fn: () => void | Promise<void>): StopTimer {
    const timer: Timer = { every: ms, due: this.time + ms, fn, stopped: false };
    this.timers.push(timer);
    return () => {
      timer.stopped = true;
    };
  }

  /** Moves time on by `ms`, firing each timer as it falls due. */
  async advance(ms: number): Promise<void> {
    const end = this.time + ms;
    for (;;) {
      const next = this.nextDue(end);
      if (!next) break;
      this.time = next.due;
      next.due += next.every;
      await next.fn();
    }
    this.time = end;
  }

  /** The live timer due soonest, no later than `end`; the one started first on a tie. */
  private nextDue(end: number): Timer | undefined {
    let soonest: Timer | undefined;
    for (const timer of this.timers) {
      if (timer.stopped || timer.due > end) continue;
      if (!soonest || timer.due < soonest.due) soonest = timer;
    }
    return soonest;
  }
}
