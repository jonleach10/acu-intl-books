// The run panel's types: the run lock, Start, Stop and a run's events. Re-exported by src/app/api.ts.

/** GET /api/lock: whether a run holds the run lock. Read on load, every 20 seconds, and after a run ends. */
export type LockView =
  | { state: "free" }
  /**
   * A run holds it: this app's own (`ours`), another Mac's, or support's at the command line. `starting` is the kind of one
   * of this app's that is still in its check: GET /api/runs/current gives it once that is done.
   */
  | { state: "held"; ours: boolean; starting?: string; banner: string }
  /** The tool spreadsheet isn't set up, or couldn't be read: nothing may run. The server always sends its problem. */
  | { state: "unavailable"; message: string; problemId?: string };

/** How a run ended. */
export type RunOutcome = "finished" | "stopped" | "failed" | "lost-lock";

/** A run's events, as GET /api/runs/:id/events streams them. Past events are sent again on each connection. */
export type RunEvent =
  | { type: "step"; n: number; of: number; name: string }
  | { type: "line"; text: string }
  /** The step is on piece `n` of `of`, such as a "receipt". A Stop then ends the run after that one, not after the step. */
  | ({ type: "progress" } & PieceAt)
  | { type: "stopping" }
  /**
   * `message` says why it didn't finish, or for some kinds what a finished run did. `preview` is there only on a preview's
   * done event: its counts are what a run would do, not what it did.
   */
  | { type: "done"; outcome: RunOutcome; counts: Record<string, number>; message?: string; preview?: true };

/** How far a step is that goes through many of one thing. `piece` is what one is called. */
export interface PieceAt {
  n: number;
  of: number;
  piece: string;
}

/** What a screen starts through POST /api/runs. */
export type RunKind = "mark-no-receipt" | "bring-in-receipts";

/**
 * POST /api/runs's body. `amazon: "skip"` is Run Without Amazon: everything else runs, and Amazon rows wait.
 * A run that uses Amazon while it is signed out is answered 428 with an AmazonRefusal, and nothing starts.
 * `preview: true` runs the kind's preview: the same steps, reading only, under the run lock, writing nothing
 * to the finance sheet, Drive, Gmail or the log. Any other `preview` is answered 422, and nothing starts. No screen
 * sends it: it's for trying a run on the test copy before a live one.
 */
export interface StartRunBody {
  kind: RunKind;
  amazon?: "skip";
  preview?: true;
}

/** GET /api/runs/current: this app's latest run, or null. */
export interface RunView {
  runId: string;
  /**
   * Its kind: a RunKind, "undo-last-run", which the Runs screen shows, or "import-bank-file" or "finish-last-import",
   * which the Bank Import screen does. The server always sends it.
   */
  kind?: string;
  what: string;
  state: "running" | "stopping" | "done";
  /** The step it is on or ended in, and in one that says so, how far it is. */
  step: { n: number; of: number; name: string; at?: PieceAt } | null;
  outcome: RunOutcome | null;
  message: string | null;
  /**
   * The run's problem once it is done: a failed or lost-lock run's, else a step's note's; GET /api/problems/:id
   * gives its stuck view. The server always sends it.
   */
  problemId?: string | null;
  /** There only for a preview. */
  preview?: true;
}
