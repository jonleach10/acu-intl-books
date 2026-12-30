import { describe, expect, it } from "vitest";
import { fakePorts } from "../src/sandbox/fakes/ports";
import { TEST_PROGRAM } from "./helpers/program";

// The clock port over the fake clock: a run's timers fire only when a test moves time on, in time order,
// and the fixed instant fakePorts always had stays the default.

const START = new Date("2026-03-02T10:00:00.000Z");

function ports(now?: Date) {
  return fakePorts(TEST_PROGRAM, now ? { now } : {});
}

describe("the fake clock", () => {
  it("fires every due timer in time order when time moves on", async () => {
    const { clock } = ports(START);
    const fired: string[] = [];
    clock.every(60_000, () => {
      fired.push(`a ${(clock.now().getTime() - START.getTime()) / 1000}`);
    });
    clock.every(25_000, () => {
      fired.push(`b ${(clock.now().getTime() - START.getTime()) / 1000}`);
    });

    await clock.advance(120_000);

    expect(fired).toEqual(["b 25", "b 50", "a 60", "b 75", "b 100", "a 120"]);
    expect(clock.now().toISOString()).toBe("2026-03-02T10:02:00.000Z");
  });

  it("never fires a stopped timer again", async () => {
    const { clock } = ports(START);
    let calls = 0;
    const stop = clock.every(60_000, () => {
      calls += 1;
    });

    await clock.advance(60_000);
    stop();
    await clock.advance(600_000);

    expect(calls).toBe(1);
  });

  it("waits for a timer's work before firing the next, and wait moves time on", async () => {
    const { clock } = ports(START);
    const log: string[] = [];
    clock.every(1_000, async () => {
      log.push("start");
      await Promise.resolve();
      log.push("end");
    });

    await clock.wait(2_000);

    expect(log).toEqual(["start", "end", "start", "end"]);
    expect(clock.now().toISOString()).toBe("2026-03-02T10:00:02.000Z");
  });

  it("keeps the fixed instant as Ports.now, and moves it with the clock", async () => {
    const fixed = ports();
    expect(fixed.now().toISOString()).toBe("2026-01-01T00:00:00.000Z");

    const moving = ports(START);
    await moving.clock.advance(90_000);
    expect(moving.now().toISOString()).toBe("2026-03-02T10:01:30.000Z");
  });
});
