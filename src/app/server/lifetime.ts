// The app's lifetime: Quit, the idle stop and "what was fixed".
//
// - Quit: the screens' Quit button. Refused while a run is going or starting: nothing ends a run as
//   a side effect, and Stop is one click away. Refused while a click's change is being saved too. Otherwise the
//   Amazon window closes, if open, and the server stops.
// - The idle stop: the server stops by itself after 30 minutes with no request, no run going, no change being saved and
//   no Amazon window open. An open tab polls the lock every 20 seconds, so "no tab" means no request.
// - About: the version running and what the launcher's update check found at this launch (launch.sh writes
//   run/update.json before the server starts; the release holds changes.json, from CHANGES.md).
//
// The pure parts are functions; AppLifetime holds one launch's state on an injected clock and timer, and `exit` does
// the stopping (start.ts), so the tests and the sandbox stop nothing.

import type { AboutView, ReleaseNotes, UpdateFailed } from "../api";
import { formatDate } from "../../shared/dates";
import {
  UPDATE_STEPS,
  type UpdateCheck,
  type UpdateFailure,
  type UpdateStep,
} from "../../shared/problem-report/update-check";

/** Story 7: the server stops after this long with no request, no run and no Amazon window. */
export const IDLE_STOP_MS = 30 * 60_000;
/** How often the timer checks. */
export const IDLE_CHECK_MS = 60_000;

export const QUIT_WHILE_RUNNING = "A run is going. Wait for it to finish, then quit.";
/** A change the admin clicked is on its way, and no run is: there is nothing to stop, and it takes seconds. */
export const QUIT_WHILE_SAVING = "A change is being saved. Try again in a moment.";

/** run/update.json, as launch.sh writes it: the update made at this launch, none, or what failed. */
export type UpdateRecord = UpdateCheck;

/** Why the server stops. */
export type StopReason = "quit" | "idle";

export interface LifetimeOptions {
  /** Milliseconds since the epoch, as Date.now. */
  now: () => number;
  /** Stops the server: start.ts closes it, removes run/server.json and ends the process. Called at most once. */
  exit: (why: StopReason) => void;
  /** What the launcher's update check found, or null when nothing says (npm run app, a missing file). */
  update: UpdateRecord | null;
  /** The release's notes, newest first (changes.json). */
  changes: ReleaseNotes[];
  /** Calls `fn` every `ms`. start.ts passes the real timer; without one there's no idle stop (tests, the sandbox). */
  every?: (ms: number, fn: () => void) => void;
}

/** What the app is busy with, and how it closes the Amazon window: app.ts gives these from the runs and Amazon. */
export interface LifetimeHooks {
  busy: () => { runActive: boolean; amazonWindowOpen: boolean };
  closeAmazon: () => Promise<void>;
}

/** True when the server should stop by itself: 30 minutes since the last request, and nothing going on. */
export function shouldStop(s: { lastRequestAt: number; runActive: boolean; amazonWindowOpen: boolean; now: number }) {
  return !s.runActive && !s.amazonWindowOpen && s.now - s.lastRequestAt >= IDLE_STOP_MS;
}

/** One launch's lifetime. */
export class AppLifetime {
  private lastActiveAt: number;
  private stopping = false;
  private dismissed = false;
  /** Starts on their way: see whileStarting. */
  private starts = 0;
  /** Changes the admin clicked, on their way: see whileSaving. */
  private saves = 0;

  constructor(
    private readonly opts: LifetimeOptions,
    private readonly hooks: LifetimeHooks,
  ) {
    this.lastActiveAt = opts.now();
    opts.every?.(IDLE_CHECK_MS, () => this.tick());
  }

  /** A request came: the 30 minutes start again. */
  touch(): void {
    this.lastActiveAt = this.opts.now();
  }

  /**
   * The timer's check. While a run is going or the Amazon window is open the app counts as in use, so the 30
   * minutes start when that ends, not at the last request.
   */
  tick(): void {
    if (this.stopping) return;
    const now = this.opts.now();
    const busy = this.busy();
    if (busy.runActive || busy.amazonWindowOpen || this.saves > 0) this.lastActiveAt = now;
    if (shouldStop({ lastRequestAt: this.lastActiveAt, now, ...busy })) this.stop("idle");
  }

  /** POST /api/quit. */
  quit(): { status: 202 } | { status: 409; error: string } {
    if (this.stopping) return { status: 202 };
    if (this.busy().runActive) return { status: 409, error: QUIT_WHILE_RUNNING };
    if (this.saves > 0) return { status: 409, error: QUIT_WHILE_SAVING };
    this.stop("quit");
    return { status: 202 };
  }

  /**
   * A Start on its way, until it answers. A run takes the lock and only then opens the finance sheet and makes its
   * steps, each a round trip to Google, and the runs know it only after that: meanwhile Quit is refused and the idle
   * stop waits, as for a run going, so the process never ends holding a lock.
   */
  async whileStarting<T>(start: () => Promise<T>): Promise<T> {
    this.starts++;
    try {
      return await start();
    } finally {
      this.starts--;
    }
  }

  /**
   * A change the admin clicked, until it answers: Quit is refused and the idle stop waits, so the process never ends
   * between a log row and its write.
   */
  async whileSaving<T>(save: () => Promise<T>): Promise<T> {
    this.saves++;
    try {
      return await save();
    } finally {
      this.saves--;
    }
  }

  /** Whether this app's run is going or a start is on its way, from the click on: before it has the lock too. */
  runGoing(): boolean {
    return this.busy().runActive;
  }

  /** Whether anything of this app's is on its way: a run, a click's change or the Amazon window. */
  inUse(): boolean {
    const { runActive, amazonWindowOpen } = this.busy();
    return runActive || amazonWindowOpen || this.saves > 0;
  }

  private busy(): { runActive: boolean; amazonWindowOpen: boolean } {
    const busy = this.hooks.busy();
    return { ...busy, runActive: busy.runActive || this.starts > 0 };
  }

  /** GET /api/about. `version` is the running one: a record about another version says nothing. */
  about(version: string): AboutView {
    const update = this.opts.update;
    if (update !== null && "unreachable" in update) {
      // Dismiss is the notice's: what failed stays in Settings.
      const failed = updateFailed(update);
      return { version, update: null, unreachable: !this.dismissed, ...(failed && { failed }) };
    }
    if (update === null || this.dismissed || "none" in update || update.to !== version)
      return { version, update: null, unreachable: false };
    const { from, to } = update;
    const direction = compareVersions(to, from) >= 0 ? "up" : "back";
    return {
      version,
      update: { from, to, direction, notes: notesSince(this.opts.changes, from, to) },
      unreachable: false,
    };
  }

  /** What the launcher's update check found at this launch, for a problem report. */
  updateCheck(): UpdateRecord | null {
    return this.opts.update;
  }

  /** POST /api/about/dismiss: the notice shows once per launch. */
  dismiss(): void {
    this.dismissed = true;
  }

  private stop(why: StopReason): void {
    this.stopping = true;
    void (async () => {
      try {
        if (this.busy().amazonWindowOpen) await this.hooks.closeAmazon();
      } catch {
        // The window may already be gone; the server stops anyway.
      }
      this.opts.exit(why);
    })();
  }
}

/**
 * run/server.json's text, as start.ts writes it once the server listens. One key per line: launch.sh reads it with
 * `json_value` (launcher/runtime.sh), which matches a key only at the start of its own line.
 */
export function serverJsonText(record: { pid: number; port: number; url: string }): string {
  return `${JSON.stringify({ v: 1, ...record }, null, 2)}\n`;
}

/** run/update.json's record, or null for a missing, broken or unknown file: the screens then say nothing. */
export function parseUpdate(text: string | null): UpdateRecord | null {
  const json = parseJson(text);
  if (json === null || typeof json !== "object" || Array.isArray(json)) return null;
  const r = json as Record<string, unknown>;
  if (r.v !== 1) return null;
  const at = isTime(r.at) ? { at: r.at } : {};
  if (r.unreachable === true) {
    const failed = failureIn(r);
    return { unreachable: true, ...at, ...(failed && { failed }) };
  }
  if (r.none === true) return { none: true, ...at };
  if (isVersion(r.from) && isVersion(r.to)) return { from: r.from, to: r.to, ...at };
  return null;
}

/** What failed, or null in a file from before launch.sh said it. */
function failureIn(r: Record<string, unknown>): UpdateFailure | null {
  if (r.failed === "install" && isVersion(r.to) && isStep(r.step)) return { what: "install", to: r.to, step: r.step };
  if (r.failed === "check" && isTime(r.since) && Number.isInteger(r.curl))
    return { what: "check", curl: r.curl as number, since: r.since };
  return null;
}

const DAY_MS = 24 * 60 * 60_000;

/** What failed, as Settings needs it. The days are between two failed checks, so days with the app closed show nothing. */
function updateFailed({ at, failed }: { at?: string; failed?: UpdateFailure }): UpdateFailed | null {
  if (failed === undefined) return null;
  if (failed.what === "install") return { what: "install", to: failed.to };
  if (at === undefined) return null;
  const days = Math.floor((Date.parse(at) - Date.parse(failed.since)) / DAY_MS);
  const since = new Date(failed.since);
  const day = { year: since.getFullYear(), month: since.getMonth() + 1, day: since.getDate() };
  return { what: "check", since: formatDate(day), days };
}

/** changes.json's entries (scripts/release/notes.ts writes it), or none for a missing or broken file. */
export function parseChanges(text: string | null): ReleaseNotes[] {
  const json = parseJson(text) as { v?: unknown; entries?: unknown } | null;
  if (json === null || json.v !== 1 || !Array.isArray(json.entries)) return [];
  const entries = json.entries as unknown[];
  const ok = entries.every((e): e is ReleaseNotes => {
    const entry = e as Partial<ReleaseNotes> | null;
    return (
      entry !== null &&
      isVersion(entry.version) &&
      Array.isArray(entry.notes) &&
      entry.notes.every((n) => typeof n === "string")
    );
  });
  return ok ? (entries as ReleaseNotes[]) : [];
}

/** The releases after `from`, up to and including `to`, newest first. None when `to` isn't newer (a rollback). */
export function notesSince(entries: readonly ReleaseNotes[], from: string, to: string): ReleaseNotes[] {
  return entries.filter((e) => compareVersions(e.version, from) > 0 && compareVersions(e.version, to) <= 0);
}

/** Negative when a is older than b. Both are three numbers. As scripts/release/notes.ts, which the server can't import. */
function compareVersions(a: string, b: string): number {
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

function isVersion(v: unknown): v is string {
  return typeof v === "string" && /^\d+\.\d+\.\d+$/.test(v);
}

/** A time as launch.sh writes it, in UTC. */
function isTime(v: unknown): v is string {
  return typeof v === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(v) && !Number.isNaN(Date.parse(v));
}

function isStep(v: unknown): v is UpdateStep {
  return typeof v === "string" && Object.hasOwn(UPDATE_STEPS, v);
}

function parseJson(text: string | null): unknown {
  if (text === null) return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}
