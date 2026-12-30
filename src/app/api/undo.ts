// Undo's types: what an undo would do, and what it did. Re-exported by src/app/api.ts. Every string is ready to show but
// `digest` and the entry's `id`.

import type { LogEntryView } from "./log";

/**
 * GET /api/undo/last-run and GET /api/undo/changes/:id: what the undo puts back and what it keeps. It answers while a run
 * is going. The second is a 404 when the logs don't hold the change. A log that can't be read is a 502.
 */
export interface UndoPreview {
  /** The run, or the change, as the Runs page lists it; null when no run has changed anything. */
  entry: LogEntryView | null;
  /** Newest first: "Filed the receipt for Example Shop, 01.10.2026, €12.50, October", and "Clears Receipt". */
  undo: { what: string; effect: string }[];
  /** What it leaves as it is, and why. */
  kept: { what: string; because: string }[];
  /** Files of undone filings that it doesn't move out of the month's folder. Only there when there are any. */
  left?: LeftView[];
  /** The button: "Undo 12 Changes". Null when there's nothing to press it for. */
  confirm: string | null;
  /** Why there is no button, in a sentence; null when there is one. */
  nothing: string | null;
  /** Stands for all the preview was made from. The confirm sends it back. */
  digest: string;
}

/** What POST /api/undo/last-run and POST /api/undo/changes/:id take: the preview's `digest`. */
export interface UndoBody {
  digest: string;
}

/**
 * POST /api/undo/changes/:id, done. POST /api/undo/last-run starts a run, and answers 202 with its `runId` as
 * POST /api/runs does.
 */
export interface UndoDone {
  /** "Undid 1 change", "Undid 2 changes; kept 1". */
  summary: string;
  /** What is back whole: "Filed the receipt for Example Shop, 01.10.2026, €12.50, October". */
  undone: string[];
  /** Changed since the preview, so left as it was, and why. */
  kept: { what: string; because: string }[];
  /** What Google was asked to put back and didn't show afterwards: "Receipt, for Example Shop, 01.10.2026, …". */
  missed: string[];
  /** As in the preview, of the filings that are back whole. */
  left?: LeftView[];
}

/** "Example Shop.pdf, in (10) October 2026 Receipts", and in a sentence or two how to move it back. */
export interface LeftView {
  what: string;
  how: string;
}

/**
 * Either, not done. 409 with a `preview`: something it read has changed, and this is the undo as it stands now. 409
 * without: a run is going. 404: the logs don't hold the change. 422: Settings need fixing, or there's nothing to undo.
 */
export interface UndoRefused {
  error: string;
  preview?: UndoPreview;
  /** When it failed: the problem that was kept, as Refused has it. */
  problemId?: string;
}
