// The log as a list of runs and single changes, and one entry's changes, for the Runs screen. Both only read: they
// make no log and take no lock, so they answer while a run holds it and while Settings need fixing. The list and its
// words are history.ts's.
//
// The logs are never pruned, so reading them takes longer all year. The list always reads them; a page after it and an
// opened entry that has ended are told from that same read, with no call to Google, so they agree with the list
// (NewestList).

import type { Context } from "hono";
import { groupLog, type LogGroups, type LogRow, parseLog } from "../../../shared/log/read";
import type { LogPort } from "../../../shared/log/store";
import type { Program } from "../../../shared/program";
import {
  history,
  historyChanges,
  historyLastRun,
  type HistoryOptions,
  historyPage,
} from "../../../shared/undo/history";
import type { LogRunView, LogView, Refused } from "../../api";
import type { AppVariables } from "../app";
import { logReader } from "../log-reader";
import type { AppContext, RouteModule } from "../routes";
import { runHoldingLock } from "../runs";
import { toldWhy } from "../told";

export const LOG_UNREADABLE = "Couldn't read the log. Try again, and call support if it keeps happening.";
export const OTHER_DRIVE =
  "Couldn't read the log. The Shared drive setting names a drive the tool spreadsheet isn't on. Call support.";
export const NO_TOOL_SPREADSHEET = "The log sits beside the tool spreadsheet, which isn't set up. Call support.";
export const NOT_IN_THE_LOG = "That run or change isn't in this year's or last year's log.";

type AppRequest = Context<{ Variables: AppVariables }>;

export const logRoutes: RouteModule = {
  name: "log",
  mount(app, ctx) {
    const newest = new NewestList();

    app.get("/api/log", (c) =>
      answer(ctx, c, async () => {
        const program = c.get("program");
        const before = c.req.query("before") ?? null;
        const pageOf = ({ groups, opts, logUrl }: LogRead): LogView | null => {
          const page = historyPage(history(groups, opts), before);
          return page && { state: "ready", ...page, last: historyLastRun(groups, opts), logUrl };
        };
        const kept = before === null ? null : newest.of(program);
        const earlier = kept && pageOf(kept);
        if (earlier !== null) return c.json(earlier);

        const read = () => readLogs(ctx, program);
        const logs = await (before === null ? newest.read(program, read) : read());
        if (logs === null) return c.json({ state: "unavailable", message: NO_TOOL_SPREADSHEET } satisfies LogView);
        const page = pageOf(logs);
        if (page === null) return c.json({ error: NOT_IN_THE_LOG }, 404);
        ctx.problems.readWell("log");
        return c.json(page);
      }),
    );

    app.get("/api/log/runs/:id", (c) =>
      answer(ctx, c, async () => {
        const program = c.get("program");
        const id = c.req.param("id");
        const changesIn = ({ groups, opts }: LogRead): LogRunView | null => historyChanges(groups, id, opts);
        const kept = newest.of(program);
        // A run with no ending in the list may have ended since, unseen by the lock's polls, so it is read again.
        const noEnding = kept?.groups.runs.some((r) => r.id === id && r.stopped);
        const listed = kept && !noEnding ? changesIn(kept) : null;
        if (listed !== null) return c.json(listed);

        const logs = await readLogs(ctx, program);
        if (logs === null) return c.json({ error: NO_TOOL_SPREADSHEET }, 404);
        const one = changesIn(logs);
        if (one === null) return c.json({ error: NOT_IN_THE_LOG }, 404);
        ctx.problems.readWell("log");
        return c.json(one);
      }),
    );
  },
};

/** One read of this year's and last year's logs, and the run going then: all that an answer is told from. */
interface LogRead {
  groups: LogGroups;
  opts: HistoryOptions;
  /** This year's log in Google Sheets, or last year's while this year has none. Null when neither has one. */
  logUrl: string | null;
}

/**
 * The read the newest list came from, in memory only, and one at most. Only another list's read replaces it: a read for
 * one entry, which the list doesn't hold or which had no ending in it, isn't kept, so what is told from here always
 * agrees with a list. Telling from here reads nothing, so it is no good read of the log.
 *
 * It is one program's, by the object: Settings that give other values, or another tool spreadsheet, give another program.
 */
class NewestList {
  private kept: { n: number; program: Program; read: LogRead } | null = null;
  private asked = 0;

  /** Reads for a list, and keeps the read unless a list asked for later has been read already. A failed one keeps nothing. */
  async read(program: Program, read: () => Promise<LogRead | null>): Promise<LogRead | null> {
    const n = ++this.asked;
    const logs = await read();
    if (logs !== null && n > (this.kept?.n ?? 0)) this.kept = { n, program, read: logs };
    return logs;
  }

  of(program: Program): LogRead | null {
    return this.kept?.program === program ? this.kept.read : null;
  }
}

/** The answer, or a 502 in plain words when the log couldn't be read, with what went wrong for support. */
async function answer(ctx: AppContext, c: AppRequest, read: () => Promise<Response>): Promise<Response> {
  const { problems, opts } = ctx;
  try {
    return await read();
  } catch (err) {
    const program = c.get("program");
    ctx.dropPorts(program);
    const otherDrive = err instanceof OtherDrive;
    // For the stuck panel; the error's words go only in the file Send to Support keeps.
    const { id: problemId } = otherDrive
      ? problems.record({ code: "settings-need-fixing", source: "log", settingNames: ["Shared drive"] }, program)
      : problems.recordError(err, { source: "log", fallback: "log-unread", program });
    opts.log(`${c.req.method} ${c.req.path}: ${problems.forLog(problemId, err)}`);
    return c.json({ error: otherDrive ? OTHER_DRIVE : toldWhy(err, LOG_UNREADABLE), problemId } satisfies Refused, 502);
  }
}

/** The Shared drive setting names another drive that exists, so no log can be found on it. */
class OtherDrive extends Error {
  /** What the server's log says of it. */
  override name = "OtherDrive";
  constructor() {
    super("The Shared drive setting names a drive the tool spreadsheet isn't on.");
  }
}

/** This year's and last year's logs, grouped, and the run going now. Null when there's no tool spreadsheet. */
async function readLogs({ opts, portsFor, settings, runDeps }: AppContext, program: Program): Promise<LogRead | null> {
  const ports = portsFor(program);
  const logs = logReader(ports, program, { production: settings.production() });
  if (logs === null) return null;
  const holder = () => runHoldingLock(runDeps(program), opts.thisMac.host);
  const find = (y: number) => Promise.all([logs.find(y - 1), logs.find(y)]);
  // Which files the logs are doesn't wait for the lock; their rows do. When both reads fail the lock's error is the one
  // told, so one cause stays one problem.
  const asked = ports.now().getFullYear();
  const finding = find(asked);
  finding.catch(() => {});
  // The lock before the log: a run clears it only after its last row, so one that ends between the two reads is told as
  // going, or as finished, and never as stopped.
  let going = await holder();
  // A run writes each row in the log of that row's year, so the year is the one it is once the lock has answered.
  const year = ports.now().getFullYear();
  const [lastLog, found] = await (year === asked ? finding : find(year));
  // The year's first run makes its log. One that did, and ended, while the lock was read would else be missing, or told
  // as stopped when it began in last year's log.
  const thisLog = found ?? (await logs.find(year));
  const rowsOf = async (log: LogPort | null, y: number): Promise<LogRow[]> =>
    log === null ? [] : parseLog(await log.read(), y);
  const [lastYear, thisYear] = await Promise.all([rowsOf(lastLog, year - 1), rowsOf(thisLog, year)]);
  // No log at all is what another drive looks like, too.
  if (lastLog === null && thisLog === null && !(await logs.onToolDrive())) throw new OtherDrive();
  const groups = groupLog([...lastYear, ...thisYear]);
  // Only the newest run with no ending can be going. When the lock didn't name it, it stopped, or began after the lock
  // was read: the lock says which. One that also ended by now reads Stopped until the next read. When the lock named
  // it, it may have let go since, and is told as going.
  const newest = groups.runs.findLast((r) => r.stopped);
  if (newest !== undefined && newest.id !== going) going = await holder();
  const log = thisLog ?? lastLog;
  return {
    groups,
    opts: { program, going },
    logUrl: log === null ? null : `https://docs.google.com/spreadsheets/d/${log.id}`,
  };
}
