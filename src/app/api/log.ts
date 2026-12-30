// The Runs screen's types: the log as a list of runs and single changes, and one entry's changes. Re-exported by
// src/app/api.ts. Every string is ready to show; an `id`, an entry's or a change's, is the only one that isn't for showing.

/** What stands beside an entry. A run that isn't finished is Going Now or Stopped. */
export type LogTag = "Last Run" | "Undo" | "Going Now" | "Stopped" | "Changed Nothing";

/** A run, or a change the admin made on its own. */
export interface LogEntryView {
  /** For `?before=` and GET /api/log/runs/:id. */
  id: string;
  kind: "run" | "change";
  /** "Mark rows that need no receipt", or what a single change did. */
  what: string;
  /** "15.12.2026, 18:01 to 18:03", or "15.12.2026, from 18:01" while it goes. */
  when: string;
  /** "The admin (admin@example.org), in the app". */
  who: string;
  /** Set for a run from the command line, which only support uses. */
  fromCommandLine?: true;
  /** How a run ended, in words; null for a single change. */
  ended: string | null;
  tags: LogTag[];
}

/**
 * GET /api/log: the newest 20 entries of this year's and last year's logs, or with `?before=<id>` the 20 after that one
 * (404 when the logs don't hold it). A log that can't be read is a 502 with an error to show.
 */
export type LogView =
  | {
      state: "ready";
      /** Newest first; empty when neither year has a log. */
      entries: LogEntryView[];
      /** Whether there are entries after these. */
      more: boolean;
      /** The entry marked Last Run and its changes, also when it isn't on this page; null when there's none. */
      last: LogLastRunView | null;
      /** This year's log in Google Sheets, or last year's while this year has none; null when neither has one. */
      logUrl: string | null;
    }
  /** The tool spreadsheet isn't set up, so there's no log to look for. */
  | { state: "unavailable"; message: string };

export interface LogChangeView {
  /** For the undo's routes, /api/undo/changes/:id. */
  id: string;
  /** "18:01", with its date before it when that isn't the day the run began. */
  time: string;
  what: string;
  why: string;
  /** "Undone on 16.12.2026 at 09:12", "Its undo on ... didn't finish", or null while it stands. */
  undone: string | null;
  /** Why it can never be undone: it is an undo's own, or a bank import's. Null for any other, whose preview says. */
  noUndo: string | null;
  /** Set when that undo broke off: a part of the change may be back, or nothing. */
  undoUnfinished?: true;
}

/** One change, or the rest of a kind with four or more, counted: "Marked 12 more rows as needing no receipt". */
export type LogLineView =
  ({ kind: "change" } & LogChangeView) | { kind: "more"; words: string; changes: LogChangeView[] };

/** GET /api/log/runs/:id: one entry, and its changes in the order they were made. 404 when the logs don't hold it. */
export interface LogRunView {
  entry: LogEntryView;
  lines: LogLineView[];
}

/** The newest run that changed something, with its changes. */
export interface LogLastRunView extends LogRunView {
  /** How many runs that ended after it changed nothing, on this page or not. */
  nothingAfter: number;
  /** Why Undo Last Run is unavailable for it, in a sentence: it was a bank import. Null when a preview can say. */
  noUndo: string | null;
  /** Says that an undo of it stopped with changes left to put back, in two sentences; null when none did. */
  undoStopped: string | null;
}
