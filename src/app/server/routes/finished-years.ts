// A finished year's months: GET /api/years/:year. It only reads and takes no lock, and it is asked only once somebody
// opens the year, so a finished year costs the Months page no request.

import { finishedSheetTarget } from "../../../shared/finance-sheets/open";
import type { FinishedYearView, Refused } from "../../api";
import { finishedYears, readFinishedYear } from "../finished-years";
import { pageUnread } from "../page-unread";
import type { RouteModule } from "../routes";
import { ownWords } from "../told";

export const yearUnread = (year: number): string =>
  `Couldn't read the finance sheet for ${year}. Try again, and call support if it keeps happening.`;
export const NOT_A_FINISHED_YEAR = "That year isn't on the list of finished years. Click Read Again.";

const ROUTE = "GET /api/years/:year";

export const finishedYearsRoutes: RouteModule = {
  name: "finished years",
  mount(app, ctx) {
    app.get("/api/years/:year", async (c) => {
      const program = c.get("program");
      const { finance, unlogged: ports } = ctx.runDeps(program);
      const { isProduction } = finance;
      const listed = finishedYears(program).find(({ year }) => String(year) === c.req.param("year"));
      if (listed === undefined) return c.json({ error: NOT_A_FINISHED_YEAR } satisfies Refused, 404);
      const target = finishedSheetTarget(program, listed.year, { production: isProduction })!;
      try {
        const sheets = await ports.openSheets(target);
        const view = await readFinishedYear(sheets, listed, { now: ports.now(), program, isProduction });
        ctx.problems.readWell("year");
        return c.json(view satisfies FinishedYearView);
      } catch (err) {
        const { problemId } = pageUnread(ctx, c, { route: ROUTE, read: "year", err });
        return c.json({ error: ownWords(err) ?? yearUnread(listed.year), problemId } satisfies Refused, 502);
      }
    });
  },
};
