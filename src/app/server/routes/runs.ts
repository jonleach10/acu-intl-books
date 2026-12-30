// Runs. A run writes only when the admin starts it here (invariant 12): no timer, no launch
// write, no write on a GET. GETs keep answering while any run holds the lock.

import type { Context, MiddlewareHandler } from "hono";
import type { Refused } from "../../api";
import type { AppVariables } from "../app";
import type { AppProblems } from "../problems";
import type { RouteModule } from "../routes";
import { type AmazonMode, eventStream, noOtherRun, noPreview, RUN_GONE } from "../runs";
import { amazonAnswer } from "./amazon";

/** POST /api/runs's answer to a `preview` that isn't `true`. */
export const PREVIEW_NOT_TRUE = "preview must be true when given";

export const settingsReady =
  (problems: AppProblems): MiddlewareHandler<{ Variables: AppVariables }> =>
  async (c, next) => {
    const refused = settingsRefusal(problems, c, "start");
    return refused === null ? next() : c.json(refused, 422);
  };

/** Why Settings let no run start, with its problem, or null. */
export function settingsRefusal(
  problems: AppProblems,
  c: Context<{ Variables: AppVariables }>,
  source: "start" | "settings",
): Refused | null {
  const error = c.get("programProblem");
  if (error === null) return null;
  return { error, problemId: problems.settingsFailed(error, c.get("programError"), source, c.get("program")).id };
}

export const runsRoutes: RouteModule = {
  name: "runs",
  mount(app, { opts, portsFor, runs, runDeps, amazon, problems }) {
    // While Settings need fixing, nothing may run: the run panel shows why, as it does for a tool spreadsheet
    // that isn't set up. A run that holds the lock still shows, with its banner, since the sheet is changing.
    let logged: string | undefined;
    app.get("/api/lock", async (c) => {
      const settings = settingsRefusal(problems, c, "settings");
      const lock = await runs.lockView(runDeps(c.get("program")), opts.thisMac.host, settings);
      if (lock.state !== "unavailable") {
        // Settings and the lock were both read, unless a run that holds the lock came before a setting to fix.
        if (settings === null) problems.readWell("settings");
      } else if (lock.problemId !== undefined && lock.problemId !== logged) {
        // The screens ask every 20 seconds, so support is told when it starts, and not each time.
        logged = lock.problemId;
        opts.log(`GET /api/lock: ${problems.forLog(logged)}`);
      }
      return c.json(lock);
    });

    app.get("/api/runs/current", (c) => c.json(runs.view()));

    app.post("/api/runs", settingsReady(problems), noOtherRun(runDeps, opts.thisMac.host), async (c) => {
      const body = (await c.req.json().catch(() => null)) as {
        kind?: unknown;
        amazon?: unknown;
        preview?: unknown;
      } | null;
      const kind = runs.kind(body?.kind);
      if (kind === null) return c.json({ error: "Unknown kind of run" }, 400);
      // A preview is asked for with `true` only, so a mistyped one never starts a run that writes.
      const preview = body?.preview !== undefined;
      if (preview && body?.preview !== true) return c.json({ error: PREVIEW_NOT_TRUE }, 422);
      if (preview && kind.preview === undefined) return c.json({ error: noPreview(kind) }, 422);
      // The session check comes before the lock: a run never waits for Amazon holding it.
      let mode: AmazonMode | undefined;
      if (kind.usesAmazon) {
        const before = await amazon.beforeRun(body?.amazon === "skip");
        if ("refuse" in before) return amazonAnswer(c, before.refuse, kind.what);
        mode = before.go;
      }
      const onEnd = mode?.use ? () => amazon.runEnded() : undefined;
      const result = await runs.start(String(body?.kind), runDeps(c.get("program")), { amazon: mode, onEnd, preview });
      if (result.status === 202) return c.json({ runId: result.runId }, 202);
      onEnd?.();
      if ("body" in result) {
        // The kind's own answer, for this screen only: it may name what the admin gave it.
        opts.log(`POST /api/runs: refused by the run's check (${result.status})`);
        return c.json(result.body, result.status);
      }
      const { error, problemId } = result;
      opts.log(
        `POST /api/runs: ${problemId === undefined ? `refused (${result.status})` : problems.forLog(problemId)}`,
      );
      return c.json({ error, problemId } satisfies Refused, result.status);
    });

    app.post("/api/runs/:id/stop", (c) =>
      runs.stop(c.req.param("id")) ? c.body(null, 202) : c.json({ error: RUN_GONE }, 404),
    );

    app.get("/api/runs/:id/events", (c) => {
      const run = runs.get(c.req.param("id"));
      if (!run) return c.json({ error: RUN_GONE }, 404);
      const clock = portsFor(c.get("program")).clock;
      return c.body(eventStream(run, clock), 200, { "Content-Type": "text/event-stream" });
    });
  },
};
