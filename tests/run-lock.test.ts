import { describe, expect, it } from "vitest";
import { FakeClock } from "../src/sandbox/fakes/clock";
import { FakeSheets, cell, headerRow } from "../src/sandbox/fakes/sheets";
import { takeLock, type LockPorts } from "../src/shared/run-lock/lock";
import {
  RUN_LOCK_HEADERS,
  RUN_LOCK_TAB,
  readRecord,
  type Claimant,
  type LockRecord,
} from "../src/shared/run-lock/record";

// Taking, holding and releasing the run lock (#53 §5) over a fake tool spreadsheet and the fake clock.
// People, Macs and run IDs are synthetic.

const START = new Date("2026-11-14T15:30:00.000Z");

const SUPPORT: Claimant = {
  person: "Support S",
  via: "CLI fill-categories",
  what: "Fill categories",
  host: "Support-Mac#sssstttt",
  pid: 101,
};
const ADMIN: Claimant = {
  person: "Admin A",
  via: "app",
  what: "Mark rows that need no receipt",
  host: "Admin-Mac#aaaabbbb",
  pid: 202,
};

function setup() {
  const sheets = new FakeSheets();
  sheets.name = "Demo tool (test copy) – settings and state";
  void sheets.addTab(RUN_LOCK_TAB, [headerRow([...RUN_LOCK_HEADERS])]);
  const clock = new FakeClock(START);
  let n = 0;
  const ports = (alive: number[] = []): LockPorts => ({
    sheets,
    whose: "test copy",
    clock,
    processAlive: (pid) => alive.includes(pid),
    randomHex: () => String(++n).padStart(6, "0"),
  });
  return { sheets, clock, ports };
}

/** Row 2 of the Run lock tab, by header. */
function lockRecord(sheets: FakeSheets): LockRecord {
  return readRecord(sheets.tab(RUN_LOCK_TAB).grid.map((row) => row.map((c) => c.text))).record;
}

describe("takeLock", () => {
  it("takes a free lock: the record is the run's after the read-back", async () => {
    const { sheets, ports } = setup();

    const result = await takeLock(ports(), SUPPORT, { dateFormat: "DD.MM.YYYY" });

    expect(result.kind).toBe("held");
    if (result.kind !== "held") return;
    expect(result.takeover).toBeNull();
    expect(lockRecord(sheets)).toMatchObject({
      run: result.lock.runId,
      person: "Support S",
      via: "CLI fill-categories",
      process: "Support-Mac#sssstttt:101",
    });
    expect(result.lock.runId).toMatch(/^\d{8}-\d{6}-000001$/);
  });

  it("refuses while another run holds the lock, names it, and writes nothing", async () => {
    const { sheets, ports } = setup();
    plant(sheets, adminRecord(minutesAgo(1)));

    const result = await takeLock(ports(), SUPPORT, { dateFormat: "DD.MM.YYYY" });

    expect(result).toMatchObject({ kind: "refused", holder: { run: ADMIN_RUN } });
    if (result.kind === "refused")
      expect(result.message).toMatch(
        /^A run is going on another Mac: Mark rows that need no receipt, started by Admin A \(app\)/,
      );
    expect(sheets.writes).toEqual([]);
    expect(lockRecord(sheets).run).toBe(ADMIN_RUN);
  });

  it("is refused when another run's claim lands before its read-back, and leaves that run's record", async () => {
    const { sheets, ports } = setup();
    sheets.onRead = (_title, count) => {
      if (count === 2) plant(sheets, adminRecord(minutesAgo(0)));
    };

    const result = await takeLock(ports(), SUPPORT, { dateFormat: "DD.MM.YYYY" });

    expect(result).toMatchObject({ kind: "refused", holder: { run: ADMIN_RUN } });
    expect(lockRecord(sheets).run).toBe(ADMIN_RUN);
  });

  it.each([
    ["support first", [SUPPORT, ADMIN]],
    ["admin first", [ADMIN, SUPPORT]],
  ])("lets exactly one of two runs starting together hold the lock (%s)", async (_order, [first, second]) => {
    const { sheets, ports } = setup();

    const results = await Promise.all(
      [first!, second!].map((who) => takeLock(ports(), who, { dateFormat: "DD.MM.YYYY" })),
    );

    const holders = results.filter((r) => r.kind === "held");
    expect(holders).toHaveLength(1);
    const winner = holders[0]!.kind === "held" ? holders[0]!.lock.runId : "";
    expect(lockRecord(sheets).run).toBe(winner);
    const loser = results.find((r) => r.kind === "refused");
    expect(loser).toMatchObject({ kind: "refused", holder: { run: winner } });
  });

  it("takes over a record not refreshed for 11 minutes and says so; refuses one refreshed 9 minutes ago", async () => {
    const fresh = setup();
    plant(fresh.sheets, adminRecord(minutesAgo(9)));
    expect((await takeLock(fresh.ports(), SUPPORT, { dateFormat: "DD.MM.YYYY" })).kind).toBe("refused");

    const old = setup();
    plant(old.sheets, adminRecord(minutesAgo(11)));
    const result = await takeLock(old.ports(), SUPPORT, { dateFormat: "DD.MM.YYYY" });

    expect(result.kind).toBe("held");
    if (result.kind !== "held") return;
    expect(result.takeover).toBe(
      "The last run (Mark rows that need no receipt, started by Admin A at 16:00 on 14.11.2026) stopped at 2 of 5: Marking (3) March 2026. What it did is kept.",
    );
    expect(lockRecord(old.sheets).run).toBe(result.lock.runId);
  });

  it("takes at once a record left by a run on this Mac whose process is gone, but not one whose process runs", async () => {
    const gone = setup();
    plant(gone.sheets, { ...adminRecord(minutesAgo(1)), process: "Support-Mac#sssstttt:9" });
    expect((await takeLock(gone.ports([]), SUPPORT, { dateFormat: "DD.MM.YYYY" })).kind).toBe("held");

    const running = setup();
    plant(running.sheets, { ...adminRecord(minutesAgo(1)), process: "Support-Mac#sssstttt:9" });
    expect((await takeLock(running.ports([9]), SUPPORT, { dateFormat: "DD.MM.YYYY" })).kind).toBe("refused");
  });
});

describe("a held lock", () => {
  async function held() {
    const s = setup();
    const result = await takeLock(s.ports(), SUPPORT, { dateFormat: "DD.MM.YYYY" });
    if (result.kind !== "held") throw new Error("not held");
    return { ...s, lock: result.lock };
  }

  it("moves Refreshed on every minute", async () => {
    const { sheets, clock, lock } = await held();
    const before = lockRecord(sheets).refreshed;

    await clock.advance(60_000);

    expect(lockRecord(sheets).refreshed).not.toBe(before);
    expect(Date.parse(lockRecord(sheets).refreshed)).toBe(clock.now().getTime());
    expect(lockRecord(sheets).run).toBe(lock.runId);
    expect(lock.status()).toBe("held");
  });

  it("writes the step and Refreshed at each step", async () => {
    const { sheets, clock, lock } = await held();
    await clock.advance(10_000);

    expect(await lock.step("2 of 3: Marking (3) March 2026")).toBe("held");

    expect(lockRecord(sheets)).toMatchObject({ run: lock.runId, step: "2 of 3: Marking (3) March 2026" });
    expect(Date.parse(lockRecord(sheets).refreshed)).toBe(clock.now().getTime());
  });

  it("finds the lock lost when another run overwrote the record, and leaves that record alone", async () => {
    const { sheets, lock } = await held();
    plant(sheets, adminRecord(minutesAgo(0)));
    const writes = sheets.writes.length;

    expect(await lock.step("2 of 3")).toBe("lost");
    await lock.release();

    expect(lock.status()).toBe("lost");
    expect(sheets.writes).toHaveLength(writes);
    expect(lockRecord(sheets).run).toBe(ADMIN_RUN);
  });

  it("notices a lost lock at the minute refresh too, and stops refreshing", async () => {
    const { sheets, clock, lock } = await held();
    plant(sheets, adminRecord(minutesAgo(0)));
    const writes = sheets.writes.length;

    await clock.advance(180_000);

    expect(lock.status()).toBe("lost");
    expect(sheets.writes).toHaveLength(writes);
  });

  it("says it couldn't keep the lock once no refresh has worked for 5 minutes", async () => {
    const { sheets, clock, lock } = await held();
    sheets.throwOnTab = RUN_LOCK_TAB;

    await clock.advance(4 * 60_000);
    expect(lock.status()).toBe("held");

    await clock.advance(6 * 60_000);
    expect(lock.status()).toBe("unrefreshed");
    expect(await lock.step("2 of 3")).toBe("unrefreshed");
  });

  it("clears its own record at release, and refreshes no more", async () => {
    const { sheets, clock, lock } = await held();

    await lock.release();
    const writes = sheets.writes.length;
    await clock.advance(300_000);

    expect(lockRecord(sheets)).toEqual({
      run: "",
      person: "",
      via: "",
      what: "",
      started: "",
      refreshed: "",
      step: "",
      process: "",
    });
    expect(sheets.writes).toHaveLength(writes);
  });

  it("says when it couldn't clear its record, without throwing over the run's own outcome", async () => {
    const { sheets, lock } = await held();
    sheets.throwOnTab = RUN_LOCK_TAB;

    expect(await lock.release()).toBe("failed");
    expect(lockRecord(sheets).run).toBe(lock.runId);
  });

  it("says whether release cleared the record or left another run's", async () => {
    const mine = await held();
    expect(await mine.lock.release()).toBe("cleared");

    const theirs = await held();
    plant(theirs.sheets, adminRecord(minutesAgo(0)));
    expect(await theirs.lock.release()).toBe("left");
  });
});

const ADMIN_RUN = "20261114-160000-bbbbbb";

/** The admin's record, refreshed at the given ISO instant. */
function adminRecord(refreshed: string): LockRecord {
  return {
    run: ADMIN_RUN,
    person: "Admin A",
    via: "app",
    what: "Mark rows that need no receipt",
    started: "2026-11-14T16:00:00+01:00",
    refreshed,
    step: "2 of 5: Marking (3) March 2026",
    process: "Admin-Mac#aaaabbbb:202",
  };
}

function minutesAgo(minutes: number): string {
  return new Date(START.getTime() - minutes * 60_000).toISOString();
}

/** Puts a record in row 2, as another run's writeCells would. */
function plant(sheets: FakeSheets, record: LockRecord): void {
  const fields: (keyof LockRecord)[] = ["run", "person", "via", "what", "started", "refreshed", "step", "process"];
  sheets.tab(RUN_LOCK_TAB).grid[1] = fields.map((f) => cell(record[f]));
}
