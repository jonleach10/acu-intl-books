// The months screen's data: GET /api/months reads every month tab of the open finance sheets and the needs-attention list.
// It only reads and takes no lock.

import { financeSheetsTarget, NoFinanceSheets } from "../../../shared/finance-sheets/open";
import { PROBLEM_WORDS } from "../../../shared/problem-report/codes";
import type { MonthsView, Refused } from "../../api";
import { readMonths } from "../months";
import type { RouteModule } from "../routes";
import { recordInTool, recordsInSheets, storedItems } from "../stored-items";
import { isSignedOut, ownWords } from "../told";

export const SHEET_UNREADABLE = "Couldn't read the sheet. Try again, and call support if it keeps happening.";
/** Trying again can't help then, nor does it take support: the stuck panel says what does. */
export const SHEET_SIGNED_OUT = `Couldn't read the sheet: ${PROBLEM_WORDS["google-signed-out"].stuck}`;

/** What a page says of a sheet it couldn't read: that the sign-in is gone, when it is that, or `otherwise`. */
export const sheetUnread = (err: unknown, otherwise = SHEET_UNREADABLE): string =>
  isSignedOut(err) ? SHEET_SIGNED_OUT : otherwise;

const ROUTE = "GET /api/months";

export const monthsRoutes: RouteModule = {
  name: "months",
  mount(app, ctx) {
    const { opts, runDeps, dropPorts, lineReads, problems } = ctx;
    app.get("/api/months", async (c) => {
      const program = c.get("program");
      const reading = lineReads.forMonths(program, c.get("toolSeen"));
      const { finance, unlogged: ports } = runDeps(program, { reading });
      try {
        const stored = () => storedItems(ctx, c, ROUTE, ports);
        const { sheets } = financeSheetsTarget(program, { production: finance.isProduction });
        const record = recordInTool(ctx, c, ROUTE, ports) ?? (() => recordsInSheets(ports, sheets));
        const months = await ports.openSheets(finance);
        const view = await readMonths(months, finance, ports.now(), program, stored, record);
        problems.readWell("months");
        return c.json(view satisfies MonthsView);
      } catch (caught) {
        dropPorts(program);
        const noList = caught instanceof NoFinanceSheets;
        const programError = c.get("programError");
        // Google not giving the list says nothing is wrong with it: the sheets couldn't be read, as when it is theirs.
        const unread = noList && programError !== undefined && ownWords(programError) === null;
        const err = unread ? programError : caught;
        // Otherwise why there is no list is what the run panel says of Settings: the same problem.
        const said = noList && !unread ? c.get("programProblem") : null;
        // For the stuck panel; the error's words go only in the file Send to Support keeps.
        const { id: problemId } =
          said === null
            ? problems.recordError(err, { source: "months", fallback: "read-failed", program })
            : problems.settingsFailed(said, programError, "settings", program);
        opts.log(`${ROUTE}: ${problems.forLog(problemId)}`);
        // Also when it was the check of a test copy's sheet that met it, whose own words say to try again.
        const error = sheetUnread(err, ownWords(err) ?? SHEET_UNREADABLE);
        return c.json({ error, problemId } satisfies Refused, 502);
      }
    });
  },
};
