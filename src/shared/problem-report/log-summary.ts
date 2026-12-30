// What the log says of a problem's run, as a report may give it: the run ID, the log's year,
// how many rows and how many masked, whether `run started` and `run finished` are there, and each Change row's Time,
// Change, Kind and Where. Never a row's values: no column but those four is read past the count. The log is read
// through the log's own reader (log/read.ts), a year at a time; reading it writes nothing.

import { LOG_KINDS, LOG_WHERE, type LogKind, type LogWhere } from "../log/format";
import { parseLog, type LogRow } from "../log/read";
import type { LogPort } from "../log/store";
import { MAX_LOG_ROWS, type LogSummary, type LogSummaryRow, type RunId } from "./report";

const KINDS: ReadonlySet<string> = new Set(LOG_KINDS);
const WHERE: ReadonlySet<string> = new Set(LOG_WHERE);

/**
 * The run's rows in one year's log. `rows` and `masked` count every row of the run. `shown` holds its Change rows, the
 * last 50: a run row (`run started`, `run finished`) has no Change, and the `Log:` line says whether each is there. A
 * row with a Kind or Where this version doesn't know, or a Change that isn't the run's, is counted but not shown.
 */
export function summariseLog(rows: readonly LogRow[], run: RunId, year: number): LogSummary {
  const ours = rows.filter((r) => r.run === run);
  const changes = ours.flatMap((r) => {
    const shown = summaryRow(r, run);
    return shown === null ? [] : [shown];
  });
  const shown = changes.slice(-MAX_LOG_ROWS);
  return {
    readable: true,
    run,
    year,
    rows: ours.length,
    masked: ours.filter((r) => r.masked).length,
    started: ours.some((r) => r.kind === "run started"),
    finished: ours.some((r) => r.kind === "run finished"),
    shown,
    earlier: changes.length - shown.length,
  };
}

function summaryRow(row: LogRow, run: RunId): LogSummaryRow | null {
  const prefix = `${run}-`;
  if (!row.change.startsWith(prefix)) return null;
  const n = row.change.slice(prefix.length);
  if (!/^\d{1,9}$/.test(n) || !KINDS.has(row.kind) || !WHERE.has(row.where)) return null;
  return { time: row.time, change: Number(n), kind: row.kind as LogKind, where: row.where as LogWhere };
}

/**
 * Reads the run's year's log once (the year the run ID starts with) and summarises the run. A change goes in the log of
 * the year it happened in (write-path/run.ts), so a run that crossed New Year's Eve goes on in the next year's log:
 * when the run didn't finish in its own year, that log is read too, and the summary counts both (its `year` stays the
 * run's). A year with no log gives no rows. When a log can't be read, the summary says so and keeps the run's ID, so
 * support can look later.
 */
export async function readLogSummary(find: (year: number) => Promise<LogPort | null>, run: RunId): Promise<LogSummary> {
  const year = Number(run.slice(0, 4));
  const rowsOf = async (y: number): Promise<LogRow[]> => {
    const log = await find(y);
    return log === null ? [] : parseLog(await log.read(), y);
  };
  try {
    const rows = await rowsOf(year);
    const finished = rows.some((r) => r.run === run && r.kind === "run finished");
    return summariseLog(finished ? rows : [...rows, ...(await rowsOf(year + 1))], run, year);
  } catch {
    return { readable: false, run };
  }
}
