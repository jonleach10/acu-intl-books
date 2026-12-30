// Taking, holding and releasing the run lock (ADR 0001). The record is row 2 of the tool
// spreadsheet's `Run lock` tab (record.ts). A run claims it by writing the whole row, waits two seconds and
// reads it back: if the row is still its own, it holds the lock. While it holds the lock it refreshes the
// record every minute and at each step, and stops at its next step if another run has taken it or Google
// hasn't answered for five minutes. It clears the record at the end, only if the record is still its own.

import { randomBytes } from "node:crypto";
import type { Clock } from "../clock";
import { unlessNoTab } from "../google-errors";
import { PlainError } from "../plain-error";
import type { DateFormat } from "../program-format";
import type { SheetsPorts } from "../ports";
import { SETTINGS_TAB } from "../settings";
import { type Whose, wrongToolSpreadsheet } from "../tool-spreadsheet";
import {
  FREE_RECORD,
  RUN_LOCK_TAB,
  claim,
  judge,
  localIso,
  readRecord,
  recordWrites,
  refusal,
  takeoverNote,
  type Claimant,
  type LockRecord,
  type RecordAt,
} from "./record";

/** What the lock needs: the tool spreadsheet, whose it must be, the clock, and this Mac's processes. */
export interface LockPorts {
  sheets: Pick<SheetsPorts, "overview" | "listTabs" | "readCells" | "writeCells">;
  /**
   * Whose tool spreadsheet the run is for: takeLock refuses the other one's. Null only in the installed app, which has
   * one tool spreadsheet, the one its admin picked, and takes whose it is from that spreadsheet's own Settings.
   */
  whose: Whose | null;
  clock: Clock;
  /** Whether a process on this Mac is running. */
  processAlive: (pid: number) => boolean;
  /** Six random hex digits for the run ID. */
  randomHex?: () => string;
}

/** How long a run waits after writing its claim before it reads the record back. */
export const READ_BACK_MS = 2_000;

/** How often a holder moves Refreshed on. */
export const REFRESH_MS = 60_000;

/** A holder that hasn't refreshed for this long stops at its next step (half the stale time). */
export const UNREFRESHED_MS = 5 * 60_000;

/** `lost`: another run took the lock. `unrefreshed`: Google hasn't answered for five minutes. */
export type LockStatus = "held" | "lost" | "unrefreshed";

/** What a run says when it stops because it no longer holds the lock. */
export const LOCK_STOP_MESSAGE: Record<Exclude<LockStatus, "held">, string> = {
  lost: "Another run took the lock. What this run did is kept.",
  unrefreshed: "Couldn't keep the lock: Google didn't answer. What this run did is kept.",
};

/** A lock this run holds. */
export interface HeldLock {
  runId: string;
  status(): LockStatus;
  /** Whether this Mac slept since the last refresh that landed: `unrefreshed` is then not Google's doing. */
  slept(): boolean;
  /** At a step boundary: checks the record is still ours and writes the step and Refreshed. */
  step(label: string): Promise<LockStatus>;
  /** Stops refreshing, and clears the record if it is still ours. Never throws: it runs in a `finally`. */
  release(): Promise<Release>;
  /** Stops refreshing and leaves the record to go stale: the run is exiting at once (a second Ctrl-C). */
  abandon(): void;
}

/** `left`: the record was another run's. `failed`: Google didn't answer, so the record goes stale in ten minutes. */
export type Release = "cleared" | "left" | "failed";

/** What a run says when it couldn't clear its record. */
export const RELEASE_FAILED_MESSAGE =
  "Couldn't clear the run lock: Google didn't answer. Another run can start in 10 minutes.";

export type TakeResult =
  { kind: "held"; lock: HeldLock; takeover: string | null } | { kind: "refused"; message: string; holder: LockRecord };

/**
 * Claims the lock for a new run, or says why it can't. Every locked run comes through here, so this is where a tool
 * spreadsheet that is the wrong one is refused: it throws before it reads the record or writes anything.
 */
export async function takeLock(ports: LockPorts, who: Claimant, opts: { dateFormat: DateFormat }): Promise<TakeResult> {
  const tab = await lockTab(ports);
  const before = await read(ports, tab.title);
  const now = ports.clock.now();
  const mine = claim(who, { now, offsetMinutes: -now.getTimezoneOffset(), hex: (ports.randomHex ?? randomHex)() });
  const verdict = judge(before.record, now, { runId: mine.run, host: who.host }, ports.processAlive);
  if (verdict.kind === "held")
    return { kind: "refused", message: refusal(verdict, opts.dateFormat, who.host), holder: verdict.record };

  await ports.sheets.writeCells(tab.sheetId, recordWrites(mine, before));
  await ports.clock.wait(READ_BACK_MS);
  const after = await read(ports, tab.title);
  if (after.record.run !== mine.run) return refusedAfterClaim(after.record, ports.clock.now(), who, opts.dateFormat);

  const takeover =
    verdict.kind === "stale" || verdict.kind === "dead" ? takeoverNote(verdict.record, opts.dateFormat) : null;
  return { kind: "held", lock: hold(ports, tab, mine.run), takeover };
}

/** The lock this run now holds: refreshed every minute until it is released or lost. */
function hold(ports: LockPorts, tab: { title: string; sheetId: number }, runId: string): HeldLock {
  let lost = false;
  let lastRefresh = ports.clock.now().getTime();
  // A refresh is tried every minute, answered or not, unless the Mac sleeps.
  let lastTry = lastRefresh;
  let asleep = false;
  const slept = (): boolean => asleep || ports.clock.now().getTime() - lastTry > 2 * REFRESH_MS;

  const status = (): LockStatus => {
    if (lost) return "lost";
    return ports.clock.now().getTime() - lastRefresh > UNREFRESHED_MS ? "unrefreshed" : "held";
  };

  /** Reads the record; if it's still ours, writes Refreshed (and the step, when given). */
  const refresh = async (step?: string): Promise<void> => {
    if (lost) return;
    asleep = slept();
    lastTry = ports.clock.now().getTime();
    try {
      const at = await read(ports, tab.title);
      if (at.record.run !== runId) {
        lost = true;
        stop();
        return;
      }
      const now = ports.clock.now();
      const refreshed = {
        ...at.record,
        refreshed: localIso(now, -now.getTimezoneOffset()),
        step: step ?? at.record.step,
      };
      const writes = recordWrites(refreshed, at).filter(
        (w) => w.col === at.columns.refreshed || (step !== undefined && w.col === at.columns.step),
      );
      await ports.sheets.writeCells(tab.sheetId, writes);
      lastRefresh = now.getTime();
      asleep = false;
    } catch {
      // Google didn't answer: the next refresh tries again, and status() says so after five minutes.
    }
  };

  const stop = ports.clock.every(REFRESH_MS, () => refresh());

  let abandoned = false;

  return {
    runId,
    status,
    slept,
    step: async (label) => {
      await refresh(label);
      return status();
    },
    abandon: () => {
      abandoned = true;
      stop();
    },
    release: async () => {
      stop();
      if (lost || abandoned) return "left";
      try {
        const at = await read(ports, tab.title);
        if (at.record.run !== runId) return "left";
        await ports.sheets.writeCells(tab.sheetId, recordWrites(FREE_RECORD, at));
        return "cleared";
      } catch {
        return "failed";
      }
    },
  };
}

/** Another run's claim landed over ours: name it, or say the lock changed hands if the row is blank now. */
function refusedAfterClaim(record: LockRecord, now: Date, who: Claimant, dateFormat: DateFormat): TakeResult {
  const verdict = judge(record, now, { runId: "", host: who.host }, () => true);
  const message =
    verdict.kind === "free"
      ? "Another run started at the same moment. Try again."
      : refusal({ record, clockAhead: verdict.kind === "held" && verdict.clockAhead }, dateFormat, who.host);
  return { kind: "refused", message, holder: record };
}

/**
 * The record as it stands, for a run that only looks; null when the tool spreadsheet has no Run lock tab. The tabs are
 * listed only when it can't be read, to tell why: a click looks twice, and Google allows so many reads a minute.
 */
export async function readLockRecord(sheets: Pick<SheetsPorts, "listTabs" | "readCells">): Promise<LockRecord | null> {
  const grid = await unlessNoTab(sheets, [RUN_LOCK_TAB], () => sheets.readCells(RUN_LOCK_TAB));
  return grid && readRecord(grid.map((row) => row.map((c) => c.text))).record;
}

/** The Run lock tab of the right tool spreadsheet: its name comes in the same read as its tabs. */
async function lockTab({ sheets, whose }: LockPorts): Promise<{ title: string; sheetId: number }> {
  const { name, tabs } = await sheets.overview();
  if (whose !== null) {
    const wrong = await wrongToolSpreadsheet(whose, name, async () =>
      tabs.some((t) => t.title === SETTINGS_TAB) ? sheets.readCells(SETTINGS_TAB) : null,
    );
    if (wrong !== null) throw new PlainError(wrong);
  }
  const tab = tabs.find((t) => t.title === RUN_LOCK_TAB);
  if (!tab) throw new PlainError(`The tool spreadsheet has no ${RUN_LOCK_TAB} tab. Run tool-setup first.`);
  return tab;
}

async function read(ports: LockPorts, title: string): Promise<RecordAt & { record: LockRecord }> {
  const grid = await ports.sheets.readCells(title);
  return readRecord(grid.map((row) => row.map((c) => c.text)));
}

function randomHex(): string {
  return randomBytes(3).toString("hex");
}
