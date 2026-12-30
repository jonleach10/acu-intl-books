// The app's lifetime (lifetime.ts): every request the access checks let through counts for the idle stop,
// then About and Quit. Mounted after access and before Settings, so About and Quit answer even when the tool
// spreadsheet can't be read. Nothing here writes to Google: Quit and Dismiss change only this launch's state.

import { VERSION } from "../../../shared/version";
import type { RouteModule } from "../routes";

/**
 * The POSTs that only read, by their addresses: a rule offer is asked for right after a save, beside the line and the
 * months, and again while the admin types, a Missing Receipt Form is prepared and previewed, and so is a filing on the Cash
 * tab. Any other request that isn't a GET counts as a change, a new route's too.
 */
export const ONLY_READS: readonly RegExp[] = [
  /^\/api\/lines\/[^/]+\/offer$/,
  /^\/api\/offers\/[^/]+\/preview$/,
  /^\/api\/forms\/(prepare|preview)$/,
  /^\/api\/scans\/[^/]+\/cash\/preview$/,
];

export const lifetimeRoutes: RouteModule = {
  name: "lifetime",
  mount(app, { lifetime, lineReads }) {
    app.use(async (c, next) => {
      lifetime.touch();
      // Every request that may write, a new route's too, so that none has to drop what was read before it by itself.
      const { method, path } = c.req;
      const onlyReads = method === "GET" || (method === "POST" && ONLY_READS.some((at) => at.test(path)));
      const go = onlyReads ? next : () => lineReads.whileChanging(next, () => c.get("beganNothing") === true);
      // Start, from the request on (the Amazon check, the lock, the steps): Quit is refused until it answers.
      if (c.req.method === "POST" && c.req.path === "/api/runs") await lifetime.whileStarting(go);
      else await go();
    });

    app.get("/api/about", (c) => c.json(lifetime.about(VERSION)));

    app.post("/api/about/dismiss", (c) => {
      lifetime.dismiss();
      return c.body(null, 204);
    });

    app.post("/api/quit", (c) => {
      const result = lifetime.quit();
      return result.status === 202 ? c.body(null, 202) : c.json({ error: result.error }, 409);
    });
  },
};
