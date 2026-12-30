// Finishing a bank import that stopped: what it would do, and doing it. The preview only reads, takes no lock, and answers
// while a run holds it. The finish is a run, started here with the digest of the preview the admin confirmed, and followed
// at GET /api/runs/:id/events as any other. The bank file's name is masked, and never reaches the server's log.

import type { FinishPreview, FinishRefused, Refused } from "../../api";
import { FINISH_UNREAD, type FinishParams, finishPreview } from "../finish-import-run";
import type { RouteModule } from "../routes";
import { noOtherRun, otherRun } from "../runs";
import { toldWhy } from "../told";
import { CHECK_WRITE, readOnlyPorts } from "../work-ports";
import { settingsReady, settingsRefusal } from "./runs";

export const NO_FINISH_DIGEST = "Finishing the last import needs the digest of the preview it confirms.";

export const finishImportRoutes: RouteModule = {
  name: "finish-import",
  mount(app, { opts, problems, runs, runDeps, dropPorts }) {
    app.get("/api/import/unfinished", async (c) => {
      const unusable = settingsRefusal(problems, c, "settings");
      if (unusable !== null) return c.json(unusable, 422);
      const program = c.get("program");
      try {
        const deps = runDeps(program);
        const work = { ports: readOnlyPorts(deps.unlogged, CHECK_WRITE), program, targets: deps.targets() };
        const preview = await finishPreview(work, () => otherRun(deps, opts.thisMac.host));
        return c.json(preview satisfies FinishPreview);
      } catch (err) {
        dropPorts(program);
        const { id: problemId } = problems.recordError(err, {
          source: "import-preview",
          fallback: "read-failed",
          withoutText: true,
          program,
        });
        opts.log(`GET /api/import/unfinished: ${problems.forLog(problemId)}`);
        return c.json({ error: toldWhy(err, FINISH_UNREAD), problemId } satisfies Refused, 502);
      }
    });

    app.post("/api/import/finish", settingsReady(problems), noOtherRun(runDeps, opts.thisMac.host), async (c) => {
      const body: unknown = await c.req.json().catch(() => null);
      const digest = typeof body === "object" && body !== null ? (body as { digest?: unknown }).digest : undefined;
      if (typeof digest !== "string") return c.json({ error: NO_FINISH_DIGEST } satisfies Refused, 400);

      const params: FinishParams = { digest };
      const result = await runs.start("finish-last-import", runDeps(c.get("program")), { params });
      if (result.status === 202) return c.json({ runId: result.runId }, 202);
      if ("body" in result) {
        opts.log(`POST /api/import/finish: refused by its check (${result.status})`);
        return c.json(result.body as FinishRefused, result.status);
      }
      const { error, problemId } = result;
      const why = problemId === undefined ? `refused (${result.status})` : problems.forLog(problemId);
      opts.log(`POST /api/import/finish: ${why}`);
      return c.json({ error, problemId } satisfies Refused, result.status);
    });
  },
};
