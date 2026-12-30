// The CLI's run lock. Each tool's entry point wraps its run in `withCliRunLock`:
// - a live run that writes takes the lock first and releases it after, even when the run fails;
// - a dry run or a read-only tool only looks, and warns when another run holds the lock;
// - with no tool spreadsheet in config.json (production before cutover), the run takes no lock, isn't logged,
//   and says both in one stderr line.
// A refusal throws, so the entry point prints it and exits 1. The first Ctrl-C asks the run to stop after
// this step; a second exits at once and leaves the record, which goes stale in ten minutes.
// A run is told to stop, too, once it no longer holds the lock: another run took it, or Google hasn't answered for as
// long as the app's run waits. It says so once at its end. A run that stopped early, for any reason, exits 1.

import type { Clock } from "../clock";
import type { DateFormat } from "../program-format";
import type { Whose } from "../tool-spreadsheet";
import { LOCK_STOP_MESSAGE, RELEASE_FAILED_MESSAGE, readLockRecord, takeLock, type LockPorts } from "./lock";
import { RUN_LOCK_TAB, dryRunWarning, judge } from "./record";

export interface CliLockOptions {
  /** `CLI <tool> <command>`. */
  via: string;
  /** The run in plain words. */
  what: string;
  /** A dry run or a read-only tool: it looks at the lock and never takes it. */
  readOnly: boolean;
  dateFormat: DateFormat;
  /** tool-setup, which makes the Run lock tab: while the tab isn't there, it runs without the lock. */
  lockIfPresent?: boolean;
}

export interface CliLockPorts {
  /** Opens the tool spreadsheet for this target; null when config.json names none. */
  toolSheet: (() => Promise<LockPorts["sheets"]>) | null;
  /** Whose tool spreadsheet the run is for: production's with --production, else the test copy's. */
  whose: Whose;
  /** The signed-in Google account: "Name (email)". */
  whoAmI: () => Promise<string>;
  clock: Clock;
  thisMac: { host: string; pid: number; processAlive: (pid: number) => boolean };
  log: (line: string) => void;
  warn: (line: string) => void;
  /** Calls the handler on each Ctrl-C until the returned function is called. */
  onInterrupt: (handler: () => void) => () => void;
  /** Makes the run exit 1 when it ends, without ending it now: it still saves its manifest and writes its report. */
  fail: () => void;
  exit: (code: number) => void;
  randomHex?: () => string;
}

/** What a run says when it stops because its Mac slept, so that nothing refreshed the lock. */
export const ASLEEP_MESSAGE = "Couldn't keep the lock: this Mac was asleep. What this run did is kept.";

/** What the run's work gets. */
export interface CliRun {
  /** The report's "Run lock" line: taken, taken over, not configured or not taken. */
  lockLine: string;
  /**
   * True once someone pressed Ctrl-C or the run no longer holds the lock, and true from then on. A tool asks just
   * before each thing it writes, and once told, begins nothing new: it only finishes what it can't leave half done.
   * So ask it only when there is something left to do: a run told to stop counts as stopped early.
   */
  shouldStop: () => boolean;
  /** Whether the run was told to stop, or no longer holds the lock: its log then gets no `run finished`. */
  stopped?: () => boolean;
  /** Whether `shouldStop` has answered true. A run that lost the lock and was never told had made its last write. */
  told?: () => boolean;
  /** The lock's run ID, the log's `Run`; null when the run took no lock, so its writes aren't logged. */
  runId: string | null;
  /** The signed-in person who took the lock, the log's `Person`; null with no lock. */
  person: string | null;
}

/** A run that took no lock. */
function unlocked(lockLine: string): CliRun {
  return { lockLine, shouldStop: () => false, runId: null, person: null };
}

/** Runs `body` holding the run lock, or looking at it for a read-only run. */
export async function withCliRunLock<T>(
  opts: CliLockOptions,
  ports: CliLockPorts,
  body: (run: CliRun) => Promise<T>,
): Promise<T> {
  if (ports.toolSheet === null) {
    ports.warn("No tool spreadsheet in config: this run takes no run lock and is not logged");
    return body(unlocked("not configured"));
  }
  if (opts.readOnly) {
    await warnIfHeld(opts, ports, ports.toolSheet);
    return body(unlocked("not taken (dry run or read-only)"));
  }

  let sheets: LockPorts["sheets"];
  try {
    sheets = await ports.toolSheet();
  } catch (err) {
    throw new Error(
      `Couldn't reach the tool spreadsheet to take the run lock: ${err instanceof Error ? err.message : String(err)}`,
      { cause: err },
    );
  }
  if (opts.lockIfPresent && !(await sheets.listTabs()).some((t) => t.title === RUN_LOCK_TAB)) {
    ports.warn(`The tool spreadsheet has no ${RUN_LOCK_TAB} tab yet: this run takes no run lock`);
    return body(unlocked(`not taken (no ${RUN_LOCK_TAB} tab yet)`));
  }
  const person = await ports.whoAmI();
  const taken = await takeLock(
    lockPorts(ports, sheets),
    { person, via: opts.via, what: opts.what, host: ports.thisMac.host, pid: ports.thisMac.pid },
    { dateFormat: opts.dateFormat },
  );
  if (taken.kind === "refused") throw new Error(taken.message);
  const { lock, takeover } = taken;
  if (takeover) ports.log(takeover);

  let stopAsked = false;
  const offInterrupt = ports.onInterrupt(() => {
    if (!stopAsked) {
      stopAsked = true;
      ports.log("Stopping after this step...");
      return;
    }
    // A second Ctrl-C: out at once, leaving the record to go stale.
    offInterrupt();
    lock.abandon();
    ports.exit(130);
  });
  // Both stay true: when Google answers again, a run that stopped one loop must not go on with the next.
  const seen = { lockGone: false, slept: false, told: false };
  const stopped = (): boolean => {
    if (!seen.lockGone && lock.status() !== "held") {
      seen.lockGone = true;
      seen.slept = lock.slept();
    }
    return seen.lockGone || seen.told;
  };
  const shouldStop = (): boolean => (seen.told = stopped() || stopAsked);
  try {
    const status = await lock.step(`1 of 1: ${opts.what}`);
    if (status !== "held") throw new Error(LOCK_STOP_MESSAGE[status]);
    const lockLine = takeover ? `taken over (run ${lock.runId}): ${takeover}` : `taken (run ${lock.runId})`;
    return await body({ lockLine, shouldStop, stopped, told: () => seen.told, runId: lock.runId, person });
  } finally {
    offInterrupt();
    const released = await lock.release();
    if (released === "failed") ports.warn(RELEASE_FAILED_MESSAGE);
    // A Mac that slept has only seen that its lock is old. The release has read the record, and knows whose it is.
    const lost = lock.status() === "lost" || released === "left";
    const kept = seen.slept ? ASLEEP_MESSAGE : LOCK_STOP_MESSAGE.unrefreshed;
    if (seen.lockGone) ports.warn(lost ? LOCK_STOP_MESSAGE.lost : kept);
    if (seen.lockGone || seen.told) ports.fail();
  }
}

/** A read-only run's look at the lock: one stderr line when another run holds it, nothing otherwise. */
async function warnIfHeld(
  opts: CliLockOptions,
  ports: CliLockPorts,
  open: () => Promise<LockPorts["sheets"]>,
): Promise<void> {
  try {
    const record = await readLockRecord(await open());
    if (record === null) return;
    const verdict = judge(
      record,
      ports.clock.now(),
      { runId: "", host: ports.thisMac.host },
      ports.thisMac.processAlive,
    );
    if (verdict.kind === "held") ports.warn(dryRunWarning(record, opts.dateFormat));
  } catch {
    // A read-only run goes on without the lock's word.
  }
}

function lockPorts(ports: CliLockPorts, sheets: LockPorts["sheets"]): LockPorts {
  return {
    sheets,
    whose: ports.whose,
    clock: ports.clock,
    processAlive: ports.thisMac.processAlive,
    ...(ports.randomHex ? { randomHex: ports.randomHex } : {}),
  };
}
