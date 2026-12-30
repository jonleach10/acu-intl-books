import { describe, expect, it } from "vitest";
import { FakeClock } from "../src/sandbox/fakes/clock";
import { FakeSheets, cell, headerRow } from "../src/sandbox/fakes/sheets";
import { withCliRunLock, type CliLockOptions, type CliLockPorts } from "../src/shared/run-lock/cli";
import { RUN_LOCK_HEADERS, RUN_LOCK_TAB, readRecord, type LockRecord } from "../src/shared/run-lock/record";

// The CLI's run lock (#53 §7.2): a live writing run takes it around its work, a dry run or a read-only tool
// only looks, and a run with no tool spreadsheet in config runs as before. Synthetic people and Macs.

const START = new Date("2026-11-14T15:30:00.000Z");
const LIVE: CliLockOptions = {
  via: "CLI fill-categories",
  what: "Fill categories",
  readOnly: false,
  dateFormat: "DD.MM.YYYY",
};

function setup(opts: { tab?: boolean; reachable?: boolean; configured?: boolean } = {}) {
  const sheets = new FakeSheets();
  sheets.name = "Demo tool (test copy) – settings and state";
  if (opts.tab ?? true) void sheets.addTab(RUN_LOCK_TAB, [headerRow([...RUN_LOCK_HEADERS])]);
  const clock = new FakeClock(START);
  const out: string[] = [];
  const err: string[] = [];
  const interrupts: (() => void)[] = [];
  const exits: number[] = [];
  const failed: true[] = [];
  const ports: CliLockPorts = {
    toolSheet:
      opts.configured === false
        ? null
        : async () => {
            if (opts.reachable === false) throw new Error("Requested entity was not found.");
            return sheets;
          },
    whose: "test copy",
    whoAmI: async () => "Support S (support@example.org)",
    clock,
    thisMac: { host: "Support-Mac#sssstttt", pid: 101, processAlive: () => false },
    log: (line) => out.push(line),
    warn: (line) => err.push(line),
    onInterrupt: (handler) => {
      interrupts.push(handler);
      return () => interrupts.splice(interrupts.indexOf(handler), 1);
    },
    fail: () => failed.push(true),
    exit: (code) => {
      exits.push(code);
    },
  };
  const record = (): LockRecord => readRecord(sheets.tab(RUN_LOCK_TAB).grid.map((r) => r.map((c) => c.text))).record;
  return { sheets, clock, out, err, interrupts, exits, failed, ports, record };
}

function plantAdmin(sheets: FakeSheets): void {
  sheets.tab(RUN_LOCK_TAB).grid[1] = [
    "20261114-162500-bbbbbb",
    "Admin A",
    "app",
    "Mark rows that need no receipt",
    "2026-11-14T16:25:00+01:00",
    "2026-11-14T16:29:00+01:00",
    "1 of 3: Marking (1) January 2026",
    "Admin-Mac#aaaabbbb:202",
  ].map((t) => cell(t));
}

describe("withCliRunLock: a live writing run", () => {
  it("holds the lock while its work runs, under the signed-in person's name, and clears it after", async () => {
    const { ports, record } = setup();
    let during: LockRecord | undefined;

    const result = await withCliRunLock(LIVE, ports, async (run) => {
      during = record();
      return `done, ${run.lockLine}`;
    });

    expect(during).toMatchObject({
      person: "Support S (support@example.org)",
      via: "CLI fill-categories",
      what: "Fill categories",
      step: "1 of 1: Fill categories",
    });
    expect(result).toMatch(/^done, taken \(run \d{8}-\d{6}-[0-9a-f]{6}\)$/);
    expect(record().run).toBe("");
  });

  // #52 §5.3: the log's Run and Person are the lock's.
  it("gives its work the lock's run ID and the signed-in person, for the log", async () => {
    const { ports, record } = setup();
    let lockRun = "";

    const run = await withCliRunLock(LIVE, ports, async (r) => {
      lockRun = record().run;
      return r;
    });

    expect(run.runId).toBe(lockRun);
    expect(run.person).toBe("Support S (support@example.org)");
  });

  it("releases the lock when its work fails, and passes the failure on", async () => {
    const { ports, record } = setup();

    await expect(
      withCliRunLock(LIVE, ports, async () => {
        throw new Error("Sheets is down");
      }),
    ).rejects.toThrow("Sheets is down");

    expect(record().run).toBe("");
  });

  it("is refused while another run holds the lock: the work never runs, and the record stays the other run's", async () => {
    const { sheets, ports, record } = setup();
    plantAdmin(sheets);
    let ran = false;

    await expect(withCliRunLock(LIVE, ports, async () => void (ran = true))).rejects.toThrow(
      "A run is going on another Mac: Mark rows that need no receipt, started by Admin A (app) at 16:25 on 14.11.2026. 1 of 3: Marking (1) January 2026. Try again when it finishes.",
    );

    expect(ran).toBe(false);
    expect(record().run).toBe("20261114-162500-bbbbbb");
  });

  it("is refused before any write when the tool spreadsheet named in config can't be reached", async () => {
    const { sheets, ports } = setup({ reachable: false });
    let ran = false;

    await expect(withCliRunLock(LIVE, ports, async () => void (ran = true))).rejects.toThrow(
      "Couldn't reach the tool spreadsheet to take the run lock: Requested entity was not found.",
    );

    expect(ran).toBe(false);
    expect(sheets.writes).toEqual([]);
  });

  it("is refused when the tool spreadsheet has no Run lock tab yet", async () => {
    const { ports } = setup({ tab: false });
    let ran = false;

    await expect(withCliRunLock(LIVE, ports, async () => void (ran = true))).rejects.toThrow(
      "The tool spreadsheet has no Run lock tab. Run tool-setup first.",
    );
    expect(ran).toBe(false);
  });

  it("notes a takeover of a stale record on the console and in the report line", async () => {
    const { sheets, clock, out, ports } = setup();
    plantAdmin(sheets);
    await clock.advance(11 * 60_000);

    const line = await withCliRunLock(LIVE, ports, async (run) => run.lockLine);

    expect(out).toContain(
      "The last run (Mark rows that need no receipt, started by Admin A at 16:25 on 14.11.2026) stopped at 1 of 3: Marking (1) January 2026. What it did is kept.",
    );
    expect(line).toMatch(/^taken over \(run \d{8}-\d{6}-[0-9a-f]{6}\): The last run \(Mark rows/);
  });

  it("stops after this step on the first Ctrl-C; a second exits at once and leaves the record", async () => {
    const { ports, out, exits, interrupts, record } = setup();
    let stopAsked = false;

    await withCliRunLock(LIVE, ports, async (run) => {
      interrupts.at(-1)!();
      stopAsked = run.shouldStop();
      interrupts.at(-1)!();
      expect(record().run).not.toBe("");
    });

    expect(stopAsked).toBe(true);
    expect(out).toContain("Stopping after this step...");
    expect(exits).toEqual([130]);
    expect(interrupts).toEqual([]);
  });
});

describe("withCliRunLock: without a lock to take", () => {
  it("with no tool spreadsheet in config, says so once on stderr and runs as before", async () => {
    const { err, ports } = setup({ configured: false });

    const line = await withCliRunLock(LIVE, ports, async (run) => run.lockLine);

    expect(err).toEqual(["No tool spreadsheet in config: this run takes no run lock and is not logged"]);
    expect(line).toBe("not configured");
  });

  // #52 Q8: one stderr line, and no run ID, so the run's writes aren't logged.
  it("gives the run no run ID or person, so its writes aren't logged", async () => {
    for (const [s, opts] of [
      [setup({ configured: false }), LIVE],
      [setup(), { ...LIVE, readOnly: true }],
      [setup({ tab: false }), { ...LIVE, lockIfPresent: true }],
    ] as const) {
      const run = await withCliRunLock(opts, s.ports, async (r) => r);
      expect([run.runId, run.person]).toEqual([null, null]);
    }
  });

  it("a dry run takes nothing, and warns when another run holds the lock", async () => {
    const { sheets, err, ports, record } = setup();
    plantAdmin(sheets);

    const line = await withCliRunLock({ ...LIVE, readOnly: true }, ports, async (run) => run.lockLine);

    expect(line).toBe("not taken (dry run or read-only)");
    expect(err).toEqual([
      "A run is going (Mark rows that need no receipt, Admin A, since 16:25 on 14.11.2026); this dry run reads a sheet that may change",
    ]);
    expect(sheets.writes).toEqual([]);
    expect(record().run).toBe("20261114-162500-bbbbbb");
  });

  it("a dry run with the lock free, unreachable or without its tab says nothing and runs", async () => {
    for (const s of [setup(), setup({ reachable: false }), setup({ tab: false })]) {
      const line = await withCliRunLock({ ...LIVE, readOnly: true }, s.ports, async (run) => run.lockLine);
      expect(line).toBe("not taken (dry run or read-only)");
      expect(s.err).toEqual([]);
      expect(s.sheets.writes).toEqual([]);
    }
  });
});

describe("withCliRunLock: tool-setup, which makes the Run lock tab", () => {
  const SETUP: CliLockOptions = {
    ...LIVE,
    via: "CLI tool-setup",
    what: "Set up the tool spreadsheet",
    lockIfPresent: true,
  };

  it("runs without the lock, saying so once, while the tab isn't there yet", async () => {
    const { err, ports } = setup({ tab: false });

    const line = await withCliRunLock(SETUP, ports, async (run) => run.lockLine);

    expect(line).toBe("not taken (no Run lock tab yet)");
    expect(err).toEqual(["The tool spreadsheet has no Run lock tab yet: this run takes no run lock"]);
  });

  it("takes the lock once the tab is there, and is refused while another run holds it", async () => {
    const free = setup();
    expect(await withCliRunLock(SETUP, free.ports, async (run) => run.lockLine)).toMatch(/^taken \(run /);

    const held = setup();
    plantAdmin(held.sheets);
    await expect(withCliRunLock(SETUP, held.ports, async () => "ran")).rejects.toThrow(/^A run is going/);
  });
});
