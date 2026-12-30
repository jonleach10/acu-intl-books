// A command-line run that no longer holds the run lock stops (architecture.md section 2.6): another run took it, as
// after a Mac slept through its own run, or Google hasn't answered for as long as the app waits. Here is what
// withCliRunLock and runLogged do about it; where each run stops is in run-stops.test.ts. Synthetic people and Macs.

import { describe, expect, it } from "vitest";
import { FakeClock } from "../src/sandbox/fakes/clock";
import { fakePorts } from "../src/sandbox/fakes/ports";
import { FakeSheets, cell, headerRow } from "../src/sandbox/fakes/sheets";
import {
  ASLEEP_MESSAGE,
  withCliRunLock,
  type CliLockOptions,
  type CliLockPorts,
  type CliRun,
} from "../src/shared/run-lock/cli";
import { LOCK_STOP_MESSAGE, REFRESH_MS, RELEASE_FAILED_MESSAGE, UNREFRESHED_MS } from "../src/shared/run-lock/lock";
import { RUN_LOCK_HEADERS, RUN_LOCK_TAB, readRecord, type LockRecord } from "../src/shared/run-lock/record";
import { LOCK_GONE_NOTE, logRun, runLogged, STOPPED_NOTE } from "../src/shared/write-path/cli";
import { DEMO_PERSON, DEMO_PROGRAM, DEMO_RUN, logRows, toolSpreadsheetIn } from "./helpers/log-rows";

const START = new Date("2026-11-14T15:30:00.000Z");
const MINUTE = 60_000;
const OTHER_RUN = "20261114-164500-bbbbbb";
const LIVE: CliLockOptions = {
  via: "CLI fill-categories",
  what: "Fill categories",
  readOnly: false,
  dateFormat: "DD.MM.YYYY",
};

/** A Mac's clock: it can sleep, when time goes on and no timer fires. */
class SleepyClock extends FakeClock {
  private slept = 0;

  sleep(ms: number): void {
    this.slept += ms;
  }

  override now(): Date {
    return new Date(super.now().getTime() + this.slept);
  }
}

function setup() {
  const sheets = new FakeSheets();
  sheets.name = "Demo tool (test copy) – settings and state";
  void sheets.addTab(RUN_LOCK_TAB, [headerRow([...RUN_LOCK_HEADERS])]);
  const clock = new SleepyClock(START);
  const said: string[] = [];
  const state = { failed: 0, answers: true };
  let interrupt = (): void => {};
  const lockSheets = new Proxy(sheets, {
    get: (target, name) => {
      if (name === "readCells" && !state.answers) return async () => Promise.reject(new Error("503"));
      const value = Reflect.get(target, name, target) as unknown;
      return typeof value === "function" ? (value.bind(target) as unknown) : value;
    },
  });
  const ports: CliLockPorts = {
    toolSheet: async () => lockSheets,
    whose: "test copy",
    whoAmI: async () => "Support S (support@example.org)",
    clock,
    thisMac: { host: "Support-Mac#sssstttt", pid: 101, processAlive: () => false },
    log: () => {},
    warn: (line) => said.push(line),
    onInterrupt: (handler) => {
      interrupt = handler;
      return () => {};
    },
    fail: () => void state.failed++,
    exit: () => {},
  };
  const record = (): LockRecord => readRecord(sheets.tab(RUN_LOCK_TAB).grid.map((r) => r.map((c) => c.text))).record;
  /** Another Mac's run takes the lock over. */
  const takeOver = (): void => {
    sheets.tab(RUN_LOCK_TAB).grid[1] = [
      OTHER_RUN,
      "Admin A",
      "app",
      "File receipts",
      "2026-11-14T16:45:00+01:00",
      "2026-11-14T16:45:00+01:00",
      "1 of 3: Filing",
      "Admin-Mac#aaaabbbb:202",
    ].map((t) => cell(t));
  };
  return { sheets, clock, said, state, ports, record, takeOver, interrupt: () => interrupt() };
}

/** A tool with 12 writes to make, a minute apart, that asks before each: how many it made. */
async function twelveWrites(run: CliRun, clock: FakeClock, before: (n: number) => void): Promise<number> {
  for (let n = 0; n < 12; n++) {
    before(n);
    await clock.advance(REFRESH_MS);
    if (run.shouldStop()) return n;
  }
  return 12;
}

describe("a command-line run whose lock another run took", () => {
  it("stops before its next write, says why once, fails, and leaves the other run's record", async () => {
    const w = setup();

    const made = await withCliRunLock(LIVE, w.ports, (run) =>
      twelveWrites(run, w.clock, (n) => (n === 4 ? w.takeOver() : undefined)),
    );

    expect(made).toBe(4);
    expect(w.said).toEqual([LOCK_STOP_MESSAGE.lost]);
    expect(w.state.failed).toBe(1);
    expect(w.record().run).toBe(OTHER_RUN);
    expect(w.record().person).toBe("Admin A");
  });

  it("stops at once when its Mac wakes, before any refresh, and says that another run took the lock", async () => {
    const w = setup();

    const asked = await withCliRunLock(LIVE, w.ports, async (run) => {
      expect(run.shouldStop()).toBe(false);
      w.clock.sleep(11 * MINUTE);
      w.takeOver();
      return run.shouldStop();
    });

    expect(asked).toBe(true);
    expect(w.said).toEqual([LOCK_STOP_MESSAGE.lost]);
    expect(w.state.failed).toBe(1);
    expect(w.record().run).toBe(OTHER_RUN);
  });

  it("says that too when the other run has finished and cleared its record by then", async () => {
    const w = setup();

    await withCliRunLock(LIVE, w.ports, async (run) => {
      w.clock.sleep(11 * MINUTE);
      w.takeOver();
      w.sheets.tab(RUN_LOCK_TAB).grid[1] = [];
      return run.shouldStop();
    });

    expect(w.said).toEqual([LOCK_STOP_MESSAGE.lost]);
  });

  it("stops before its work when the first step finds the lock gone", async () => {
    const w = setup();
    // The claim is read back on the second read; the first step reads the record a third time.
    w.sheets.onRead = (_title, count) => (count === 3 ? w.takeOver() : undefined);
    let ran = false;

    await expect(withCliRunLock(LIVE, w.ports, async () => void (ran = true))).rejects.toThrow(LOCK_STOP_MESSAGE.lost);

    expect(ran).toBe(false);
    expect(w.said).toEqual([]);
    expect(w.record().run).toBe(OTHER_RUN);
  });

  it("says why, and passes the failure on, when its work fails after it was told to stop", async () => {
    const w = setup();

    await expect(
      withCliRunLock(LIVE, w.ports, async (run) => {
        w.takeOver();
        await w.clock.advance(REFRESH_MS);
        if (run.shouldStop()) throw new Error("Stopped after 2 of 3 tabs");
      }),
    ).rejects.toThrow("Stopped after 2 of 3 tabs");

    expect(w.said).toEqual([LOCK_STOP_MESSAGE.lost]);
  });

  it("isn't said to have stopped when it had made its last write already", async () => {
    const w = setup();

    await withCliRunLock(LIVE, w.ports, async (run) => {
      expect(run.shouldStop()).toBe(false);
      w.takeOver();
      await w.clock.advance(REFRESH_MS);
    });

    expect(w.said).toEqual([]);
    expect(w.state.failed).toBe(0);
    expect(w.record().run).toBe(OTHER_RUN);
  });
});

describe("a command-line run that Google hasn't answered", () => {
  it("goes on for as long as the app does, then stops, in the app's words", async () => {
    const w = setup();
    const asked: boolean[] = [];

    await withCliRunLock(LIVE, w.ports, async (run) => {
      w.state.answers = false;
      await w.clock.advance(UNREFRESHED_MS);
      asked.push(run.shouldStop());
      await w.clock.advance(1);
      asked.push(run.shouldStop());
    });

    expect(asked).toEqual([false, true]);
    expect(w.said).toEqual([RELEASE_FAILED_MESSAGE, LOCK_STOP_MESSAGE.unrefreshed]);
    expect(w.state.failed).toBe(1);
  });

  it("stays stopped when Google answers again, so a second loop doesn't go on, and clears its own record", async () => {
    const w = setup();

    const asked = await withCliRunLock(LIVE, w.ports, async (run) => {
      w.state.answers = false;
      await w.clock.advance(6 * MINUTE);
      const first = run.shouldStop();
      w.state.answers = true;
      await w.clock.advance(REFRESH_MS);
      return [first, run.shouldStop()];
    });

    expect(asked).toEqual([true, true]);
    expect(w.said).toEqual([LOCK_STOP_MESSAGE.unrefreshed]);
    expect(w.record().run).toBe("");
  });
});

describe("a command-line run whose Mac slept, with no other run", () => {
  it.each([1, 4])("goes on after %i minutes", async (minutes) => {
    const w = setup();

    const asked = await withCliRunLock(LIVE, w.ports, async (run) => {
      w.clock.sleep(minutes * MINUTE);
      return run.shouldStop();
    });

    expect(asked).toBe(false);
    expect(w.said).toEqual([]);
  });

  it("stops after six, says that the Mac was asleep and not that Google didn't answer, and clears its own record", async () => {
    const w = setup();

    const asked = await withCliRunLock(LIVE, w.ports, async (run) => {
      w.clock.sleep(6 * MINUTE);
      return run.shouldStop();
    });

    expect(asked).toBe(true);
    expect(w.said).toEqual([ASLEEP_MESSAGE]);
    expect(w.state.failed).toBe(1);
    expect(w.record().run).toBe("");
  });

  it("says that too when Google doesn't answer the first refresh after it", async () => {
    const w = setup();

    await withCliRunLock(LIVE, w.ports, async (run) => {
      w.clock.sleep(6 * MINUTE);
      w.state.answers = false;
      await w.clock.advance(REFRESH_MS);
      return run.shouldStop();
    });

    expect(w.said).toEqual([RELEASE_FAILED_MESSAGE, ASLEEP_MESSAGE]);
  });

  it("blames Google again when it stops answering after a sleep the lock came through", async () => {
    const w = setup();

    await withCliRunLock(LIVE, w.ports, async (run) => {
      w.clock.sleep(3 * MINUTE);
      await w.clock.advance(REFRESH_MS);
      w.state.answers = false;
      await w.clock.advance(6 * MINUTE);
      return run.shouldStop();
    });

    expect(w.said).toEqual([RELEASE_FAILED_MESSAGE, LOCK_STOP_MESSAGE.unrefreshed]);
  });
});

describe("a command-line run that keeps its lock", () => {
  it("is never told to stop, says nothing and doesn't fail", async () => {
    const w = setup();

    const made = await withCliRunLock(LIVE, w.ports, (run) => twelveWrites(run, w.clock, () => {}));

    expect(made).toBe(12);
    expect(w.said).toEqual([]);
    expect(w.state.failed).toBe(0);
    expect(w.record().run).toBe("");
  });

  it("fails without a word on the lock when Ctrl-C stopped it part-way", async () => {
    const w = setup();

    const asked = await withCliRunLock(LIVE, w.ports, async (run) => {
      w.interrupt();
      return run.shouldStop();
    });

    expect(asked).toBe(true);
    expect(w.said).toEqual([]);
    expect(w.state.failed).toBe(1);
  });

  it("doesn't fail when Ctrl-C came after its last write", async () => {
    const w = setup();

    await withCliRunLock(LIVE, w.ports, async () => w.interrupt());

    expect(w.state.failed).toBe(0);
  });
});

describe("runLogged on a run that stopped", () => {
  const PERSON = { runId: DEMO_RUN, person: DEMO_PERSON };

  /** A logged run whose work changes nothing, on a run as withCliRunLock gives it. */
  async function logged(run: (w: ReturnType<typeof setup>, run: CliRun) => Promise<void>) {
    const w = setup();
    const fakes = fakePorts(DEMO_PROGRAM, { now: START, person: DEMO_PERSON });
    const { toolFolder, tool } = await toolSpreadsheetIn(fakes);
    const { log } = await withCliRunLock(LIVE, w.ports, (cliRun) =>
      runLogged(
        logRun(
          fakes,
          { ...cliRun, ...PERSON },
          { ...LIVE, why: LIVE.what, dryRun: false, toolSpreadsheet: tool, version: "0" },
        ),
        () => run(w, cliRun),
        () => "done",
      ),
    );
    return { w, log, kinds: (await logRows(fakes, toolFolder)).map((r) => r.Kind) };
  }

  it("writes no run finished row once another run has the lock, even after the last write, and says which it was", async () => {
    const lose = async (at: ReturnType<typeof setup>) => {
      at.takeOver();
      await at.clock.advance(REFRESH_MS);
    };
    const whole = await logged(lose);
    expect(whole.kinds).toEqual(["log made", "run started"]);
    expect(whole.log.notes).toEqual([LOCK_GONE_NOTE]);
    expect(whole.w.said).toEqual([LOCK_STOP_MESSAGE.lost]);
    expect(whole.w.state.failed).toBe(1);

    const partWay = await logged(async (at, run) => {
      await lose(at);
      expect(run.shouldStop()).toBe(true);
    });
    expect(partWay.kinds).toEqual(["log made", "run started"]);
    expect(partWay.log.notes).toEqual([STOPPED_NOTE]);
  });

  it("writes none when Ctrl-C stopped it part-way, and one when Ctrl-C came after the last write", async () => {
    const stopped = await logged(async (at, run) => {
      at.interrupt();
      expect(run.shouldStop()).toBe(true);
    });
    expect(stopped.kinds).toEqual(["log made", "run started"]);
    expect(stopped.log.notes).toEqual([STOPPED_NOTE]);

    const finished = await logged(async (at) => at.interrupt());
    expect(finished.kinds).toEqual(["log made", "run started", "run finished"]);
    expect(finished.log.notes).toEqual([]);
    expect(finished.w.state.failed).toBe(0);
  });
});
