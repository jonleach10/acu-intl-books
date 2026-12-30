// The CLI's side of the write path. Every entry point that writes calls `logRun` once, inside its
// run lock, so each decides the same way whether its run is logged:
// - a dry run isn't logged: it writes nothing;
// - a run with no tool spreadsheet for its target isn't logged: production before cutover;
// - a live run that took no lock isn't logged: tool-setup's first set-up, before the Run lock tab exists.
// Otherwise the run holds the lock, so it writes `run started` and `run finished`. The entry point calls
// `start()` before the run function and `finish(summary)` after it returns, before it builds the report, so the
// report's `Log rows` counts both. A run function that throws gets no `run finished`: it stopped part-way.
//
// Pure: no googleapis, so the tests and the sandbox use it as the CLI does.

import type { SpreadsheetTarget } from "../config";
import type { Ports } from "../ports";
import type { MarkdownReport } from "../report";
import { LogStore } from "../log/store";
import type { CliRun } from "../run-lock/cli";
import { type ChangeKeys, NO_KEYS } from "./changes";
import type { RefusalReason } from "./plan";
import { type LoggedPorts, type Refused, withLog } from "./run";

export interface RunLogging {
  /** Null when this run isn't logged. */
  logged: LoggedPorts | null;
  /** The ports the run writes through: the logged ones, or the plain ones. */
  ports: Ports;
  /** The report's line when the run isn't logged, in plain words. */
  notLogged: string | null;
  /** The run lock's `stopped`: such a run gets no `run finished`, and writes nothing under another run's lock. */
  stopped?: (() => boolean) | undefined;
  /** The run lock's `told`: a run that lost the lock and wasn't told went to its end. */
  told?: (() => boolean) | undefined;
}

export interface LogRunOptions {
  /** `CLI <tool> <command>`. */
  via: string;
  /** The run's Why: the lock's `what`. */
  why: string;
  dryRun: boolean;
  /** The tool spreadsheet for the run's target; null when config.json names none. */
  toolSpreadsheet: SpreadsheetTarget | null;
  version: string;
  offsetMinutes?: (at: Date) => number;
  /** Tabs logged as one row per batch: the import's ledger. */
  summarise?: readonly string[];
}

export const NOT_LOGGED_DRY_RUN = "Dry run: nothing logged";
export const NOT_LOGGED_NO_TOOL_SPREADSHEET = "Not logged: config.json names no tool spreadsheet for this target";
export const NOT_LOGGED_NO_LOCK = "Not logged: this run took no run lock";

export function logRun(ports: Ports, run: CliRun, opts: LogRunOptions): RunLogging {
  const plain = (notLogged: string): RunLogging => ({ logged: null, ports, notLogged });
  if (opts.dryRun) return plain(NOT_LOGGED_DRY_RUN);
  if (opts.toolSpreadsheet === null) return plain(NOT_LOGGED_NO_TOOL_SPREADSHEET);
  if (run.runId === null || run.person === null) return plain(NOT_LOGGED_NO_LOCK);
  const logged = withLog(ports, {
    run: run.runId,
    person: run.person,
    via: opts.via,
    version: opts.version,
    why: opts.why,
    holdsLock: true,
    toolSpreadsheet: opts.toolSpreadsheet,
    ...(opts.offsetMinutes ? { offsetMinutes: opts.offsetMinutes } : {}),
    ...(opts.summarise ? { summarise: opts.summarise } : {}),
  });
  return { logged, ports: logged, notLogged: null, stopped: run.stopped, told: run.told };
}

/**
 * tool-setup's `Logs made`: the yearly logs a logged run made or finished; on a dry run, 1 when the year has no log yet
 * or a half-made one (found read-only, beside the tool spreadsheet), so the live run's count can be predicted;
 * otherwise 0.
 */
export async function logsMade(
  logging: RunLogging,
  opts: { dryRun: boolean; toolSpreadsheet: SpreadsheetTarget | null; year: number },
): Promise<number> {
  if (logging.logged !== null) return logging.logged.logsMade();
  const tool = opts.toolSpreadsheet;
  if (!opts.dryRun || tool === null) return 0;
  const { ports } = logging;
  const store = new LogStore(
    {
      drive: {
        parentOf: async (id) => (await ports.openDrive()).parentOf(id),
        findSpreadsheet: async (folder, name) => (await ports.openDrive()).findSpreadsheet(folder, name),
        createSpreadsheet: () => Promise.reject(new Error("A dry run makes no log")),
      },
      openSpreadsheet: (id) => ports.openSheets({ ...tool, id, label: `the log ${id}` }),
    },
    tool.id,
  );
  return (await store.wouldMake(opts.year)) ? 1 : 0;
}

export const LOG_ROWS = "Log rows";
export const REFUSED_FILLED = "Refused (filled cell)";

/** What a run's report says about its log. */
export interface LogOutcome {
  /** The Summary's `Log rows` and `Refused (filled cell)`, on a logged run only. */
  summaryRows: [string, number][];
  /** The cells the path refused, for the report's table. */
  refused: Refused[];
  /** The report's lines: why the run isn't logged, or that its `run finished` row couldn't be written. */
  notes: string[];
}

export const STOPPED_NOTE = "The run stopped before it finished, so the log has no run finished row for it";
export const LOCK_GONE_NOTE =
  "The run went to its end, but it no longer held the lock, so the log has no run finished row for it";

/**
 * An entry point's run on the path: `run started`, the body on the run's ports with its change keys, then `run
 * finished` with the body's counts in words. A body that throws, or whose words are null (a run that returns a
 * fatal stop rather than throwing, as the import does), or that the run lock stopped, gets no `run finished`: it
 * stopped part-way, or the lock went after its last change. A `run finished` that can't be appended is a note, not a
 * failure: the run's writes are made, and the entry point still saves the manifest and writes the report.
 */
export async function runLogged<T>(
  logging: RunLogging,
  body: (ports: Ports, keys: ChangeKeys) => Promise<T>,
  finished: (result: T) => string | null,
): Promise<{ result: T; log: LogOutcome }> {
  const { logged } = logging;
  if (logged === null) {
    const result = await body(logging.ports, NO_KEYS);
    return { result, log: { summaryRows: [], refused: [], notes: logging.notLogged ? [logging.notLogged] : [] } };
  }
  await logged.start();
  const result = await body(logging.ports, logged);
  const notes: string[] = [];
  const words = finished(result);
  const stopped = logging.stopped?.() ?? false;
  try {
    if (words === null || (stopped && logging.told?.() !== false)) notes.push(STOPPED_NOTE);
    else if (stopped) notes.push(LOCK_GONE_NOTE);
    else await logged.finish(words);
  } catch (err) {
    notes.push(
      `The run finished, but its run finished row couldn't be logged: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  const refused = logged.refused();
  return {
    result,
    log: {
      summaryRows: [
        [LOG_ROWS, logged.rowsLogged()],
        [REFUSED_FILLED, refused.length],
      ],
      refused,
      notes,
    },
  };
}

const REASON_WORDS: Record<RefusalReason, string> = {
  filled: "already filled",
  "changed since you looked": "changed since you looked",
};

/** The log's outcome as console lines, for a command with no report file (split, record). */
export function logLines(log: LogOutcome): string[] {
  return [
    ...log.summaryRows.map(([label, n]) => `${label}: ${n}`),
    ...log.notes,
    ...log.refused.map((r) => `Refused: ${r.where} ${r.tab} row ${r.row} ${r.column}, ${REASON_WORDS[r.reason]}`),
  ];
}

/** The report's Log section: its notes, then the refused cells, if any. */
export function addLogSection(report: MarkdownReport, log: LogOutcome): MarkdownReport {
  if (log.notes.length > 0) {
    report.heading(2, "Log");
    for (const note of log.notes) report.paragraph(note);
  }
  if (log.refused.length > 0) {
    report
      .heading(2, REFUSED_FILLED)
      .paragraph("The write path left these cells alone: each held something when the run came to write it.")
      .table(
        ["Where", "Tab", "Row", "Column", "Why"],
        log.refused.map((r) => [r.where, r.tab, r.row, r.column, REASON_WORDS[r.reason]]),
      );
  }
  return report;
}
