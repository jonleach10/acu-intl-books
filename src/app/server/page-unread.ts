// A read of the Receipts page, of an item, a bank line or the rules that failed: kept as a problem, told to support in the
// server's log, and named in the answer, so the page can offer Report a Problem. The months and the log have their own.

import type { Context } from "hono";
import { NoFinanceSheets } from "../../shared/finance-sheets/open";
import type { AppVariables } from "./app";
import { StoredUnread } from "./item-answers";
import type { PageRead } from "./problems";
import type { AppContext } from "./routes";
import { isFailure } from "./told";

/** `why`: what went wrong, for the page's words. The next request opens the ports again. `route` names no address. */
export function pageUnread(
  ctx: AppContext,
  c: Context<{ Variables: AppVariables }>,
  { route, read, err }: { route: string; read: PageRead; err: unknown },
): { why: unknown; problemId: string } {
  const { problems, opts } = ctx;
  const program = c.get("program");
  ctx.dropPorts(program);
  const isStored = err instanceof StoredUnread;
  const toolError = isStored ? err.cause : undefined;
  // With no list of finance sheets, or a tool spreadsheet that can't be used, it is the read of Settings that says why.
  const bySettings = err instanceof NoFinanceSheets || (isStored && toolError === undefined);
  const programError: unknown = bySettings ? c.get("programError") : undefined;
  const why = toolError ?? programError ?? err;
  const said = c.get("programProblem");
  // When Google didn't fail, it is the run panel's problem with Settings.
  const isTheirs = bySettings && said !== null && !isFailure(programError);
  const { id: problemId } = isTheirs
    ? problems.settingsFailed(said, programError, "settings", program)
    : problems.pageUnread(why, read, program);
  // storedItems has told support of the tab that it couldn't read.
  if (toolError === undefined) opts.log(`${route}: ${problems.forLog(problemId, why)}`);
  return { why, problemId };
}
