// Importing the bank's file: a run, started here with the file and the digest of the preview the admin confirmed, and
// followed at GET /api/runs/:id/events as any other. Neither the file nor its name reaches the server's log.

import type { Context } from "hono";
import type { ImportRefused, Refused } from "../../api";
import type { ImportParams } from "../import-run";
import type { RouteModule } from "../routes";
import { noOtherRun } from "../runs";
import { fileIn, fileLimit, NO_FILE, TOO_BIG } from "./import-preview";
import { settingsReady } from "./runs";

export const NO_DIGEST = "An import needs the digest of the preview it confirms.";

export const importRoutes: RouteModule = {
  name: "import",
  mount(app, { opts, problems, runs, runDeps }) {
    const tooBig = (c: Context) => c.json({ error: TOO_BIG.message, preview: TOO_BIG } satisfies ImportRefused, 409);
    const free = [settingsReady(problems), noOtherRun(runDeps, opts.thisMac.host)] as const;
    app.post("/api/import", ...free, fileLimit(tooBig), async (c) => {
      const file = await fileIn(c);
      if (file === null) return c.json({ error: NO_FILE } satisfies Refused, 400);
      if (file.tooBig) return tooBig(c);
      const digest = file.form.get("digest");
      if (typeof digest !== "string") return c.json({ error: NO_DIGEST } satisfies Refused, 400);

      const params: ImportParams = { file: await file.read(), digest };
      const result = await runs.start("import-bank-file", runDeps(c.get("program")), { params });
      if (result.status === 202) return c.json({ runId: result.runId }, 202);
      if ("body" in result) {
        opts.log(`POST /api/import: refused by the import's check (${result.status})`);
        return c.json(result.body, result.status);
      }
      const { error, problemId } = result;
      const why = problemId === undefined ? `refused (${result.status})` : problems.forLog(problemId);
      opts.log(`POST /api/import: ${why}`);
      return c.json({ error, problemId } satisfies Refused, result.status);
    });
  },
};
