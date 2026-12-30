// The program's Settings on every /api/* request, and GET /api/settings, which shows them. config.json's program says
// where the tool spreadsheet is; ProgramSource reads its Settings tab.

import type { Context } from "hono";
import { VERSION } from "../../../shared/version";
import type { SettingsUnread, SettingsView } from "../../api";
import type { AppVariables } from "../app";
import { type ProgramRead, SETTINGS_NEED_FIXING } from "../program-source";
import type { AppContext, RouteModule } from "../routes";
import { settingsShown } from "../settings";
import { within } from "../within";

type AppRequest = Context<{ Variables: AppVariables }>;

/**
 * The requests that read Settings again: the months screen's read (but for the one right after a bank line's save, which
 * has just read them), each that starts a run, since a year may have been finished since the last read, and Read Again on
 * the Settings page. Every other request uses the last good read, so the screens' polls add no Sheets reads. While Settings
 * need fixing every request reads them again, so a setting support fixes counts from the run panel's next lock poll.
 */
const READ_SETTINGS_FRESH = new Set([
  "GET /api/months",
  "POST /api/runs",
  "POST /api/import",
  "POST /api/import/finish",
  "POST /api/undo/last-run",
]);

function readsFresh({ req }: AppRequest): boolean {
  const request = `${req.method} ${req.path}`;
  return READ_SETTINGS_FRESH.has(request) || (request === "GET /api/settings" && req.query("read") === "again");
}

/**
 * Report a Problem's requests, and those that follow or stop a run. They answer from what the app has in memory, so they
 * go on with what the last read said when Google takes longer than this to answer: that is when they are most needed.
 */
const NEEDS_NO_SETTINGS = /^\/api\/(support$|problems\/|runs\/)/;
export const SETTINGS_WAIT_MS = 3_000;

export const settingsRoutes: RouteModule = {
  name: "settings",
  mount(app, ctx) {
    app.use("/api/*", async (c, next) => {
      const isMonths = c.req.method === "GET" && c.req.path === "/api/months";
      const reading = ctx.settings.read({ fresh: readsFresh(c), ...(isMonths ? { forMonths: true } : {}) });
      const read = NEEDS_NO_SETTINGS.test(c.req.path)
        ? ((await within(SETTINGS_WAIT_MS, reading)) ?? ctx.settings.lastRead() ?? unread(ctx.settings.latest()))
        : await reading;
      c.set("program", read.program);
      c.set("programProblem", read.problem);
      c.set("programError", read.error);
      c.set("toolSeen", read.tool);
      c.set("settingsRead", { values: read.values, toFix: read.toFix });
      await next();
    });

    let logged: string | undefined;
    app.get("/api/settings", (c) =>
      showSettings(ctx, c, (problemId) => {
        // As GET /api/lock does: support is told when it starts, and not each time the page is opened.
        if (problemId === logged) return;
        logged = problemId;
        ctx.opts.log(`GET /api/settings: ${ctx.problems.forLog(problemId)}`);
      }),
    );
  },
};

/** Before the first read has an answer: what the launch knows. Only a request that needs no Settings gets it. */
function unread(program: ProgramRead["program"]): ProgramRead {
  return { program, problem: null, tool: { state: "none" } };
}

/** The settings as the read above found them, which is the only one: this makes none of its own. */
function showSettings(
  { opts, settings, problems, dropPorts }: AppContext,
  c: AppRequest,
  logUnread: (problemId: string) => void,
): Response {
  const program = c.get("program");
  const { values, toFix = [] } = c.get("settingsRead");
  const said = c.get("programProblem");
  // The problem the run panel's lock poll keeps for the same read, under the same ID.
  const kept = said === null ? null : problems.settingsFailed(said, c.get("programError"), "settings", program);
  if (values === undefined) {
    // Settings are read through the launch program's ports, and those keep a sign-in that failed: the next read makes new
    // ones. In the installed app `program` is another, the picked tool spreadsheet's.
    dropPorts(opts.program);
    if (kept !== null) logUnread(kept.id);
    const unread = { error: said ?? SETTINGS_NEED_FIXING, problemId: kept?.id, version: VERSION };
    return c.json(unread satisfies SettingsUnread, 502);
  }
  // The installed app goes by whether Test folder is blank.
  const sheetKnown = !opts.setup || values.testFolder !== undefined;
  const message = toFix.length > 0 ? SETTINGS_NEED_FIXING : said;
  return c.json({
    version: VERSION,
    sheet: !sheetKnown ? null : settings.production() ? "finance sheet" : "test copy",
    ...settingsShown({ values, toFix }, program),
    problem: message === null || kept === null ? null : { message, problemId: kept.id },
  } satisfies SettingsView);
}
