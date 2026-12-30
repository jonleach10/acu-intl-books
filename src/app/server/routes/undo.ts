// Undo: what it would do, and doing it. The two previews only read, take no lock, and answer while a run holds it. Undo
// Last Run is a run, started here and followed at GET /api/runs/:id/events as any other. Undoing one change is a single
// action. Both plan again and refuse when what they read isn't what the admin confirmed (undo.ts).

import type { Context } from "hono";
import { ITEMS_TAB } from "../../../shared/items/line";
import { CREDITS_TAB, TAGS_TAB, VENDORS_TAB } from "../../../shared/rules/tabs";
import type { Refused, UndoDone, UndoPreview, UndoRefused } from "../../api";
import type { AppVariables } from "../app";
import type { AppContext, RouteModule } from "../routes";
import { noOtherRun, runHoldingLock } from "../runs";
import { PARTLY_SAVED, singleAction } from "../single-action";
import { closeUndoneProposals } from "../take-offer";
import { toldWhy } from "../told";
import {
  checkUndo,
  NO_SUCH_CHANGE,
  type PlannedUndo,
  planTarget,
  UNDO_CHANGED,
  undoNow,
  type UndoTarget,
} from "../undo";
import { sentences } from "../work-ports";
import { LOG_UNREADABLE } from "./log";
import { receiptsUndone } from "./receipts";
import { settingsReady } from "./runs";

export const NOT_AN_UNDO = "The undo needs the digest of the preview it confirms.";
const RULE_TABS: readonly string[] = [VENDORS_TAB, CREDITS_TAB, TAGS_TAB];

type AppRequest = Context<{ Variables: AppVariables }>;

export const undoRoutes: RouteModule = {
  name: "undo",
  mount(app, ctx) {
    const { opts, problems, runs, runDeps } = ctx;

    app.get("/api/undo/last-run", (c) => preview(ctx, c, { of: "last run" }));
    app.get("/api/undo/changes/:id", (c) => preview(ctx, c, { of: "change", id: c.req.param("id") }));

    app.post("/api/undo/last-run", settingsReady(problems), noOtherRun(runDeps, opts.thisMac.host), async (c) => {
      const digest = await digestOf(c);
      if (digest === null) return c.json({ error: NOT_AN_UNDO }, 400);
      const result = await runs.start("undo-last-run", runDeps(c.get("program")), { params: { digest } });
      if (result.status === 202) return c.json({ runId: result.runId }, 202);
      if ("body" in result) {
        opts.log(`POST /api/undo/last-run: refused by the undo's check (${result.status})`);
        return c.json(result.body, result.status);
      }
      const { error, problemId } = result;
      const why = problemId === undefined ? `refused (${result.status})` : problems.forLog(problemId);
      opts.log(`POST /api/undo/last-run: ${why}`);
      return c.json({ error, problemId } satisfies Refused, result.status);
    });

    app.post("/api/undo/changes/:id", async (c) => {
      const digest = await digestOf(c);
      if (digest === null) return c.json({ error: NOT_AN_UNDO }, 400);
      const target = { of: "change", id: c.req.param("id") } as const;
      let [isOfAReceipt, isOfARule] = [false, false];
      let undone: UndoDone | null = null;
      const result = await singleAction<PlannedUndo, UndoDone | null>(ctx, {
        why: "The admin undid a change",
        click: "Undoing a change",
        // What it undoes, and so what else it looks at, only the log says. Most changes close an item, or closed one.
        opens: [ITEMS_TAB],
        inOpenMonth: true,
        check: (work) => checkUndo(work, target, digest),
        write: async (work, planned) => {
          const { steps } = planned.plan;
          // An item alone too: one that opens again puts its receipt back on the list.
          isOfAReceipt = steps.some((s) => "fileId" in s || (s.kind === "cell" && s.tab === ITEMS_TAB));
          isOfARule = steps.some(
            (s) => s.kind === "cell" && s.where === "Tool spreadsheet" && RULE_TABS.includes(s.tab),
          );
          const done = await undoNow(work, planned);
          if (work.ports.refused().length === 0) undone = done;
          // What the rule proposed goes with it. It never throws, and a proposal's cell that changed in that moment makes
          // the action's own answer a 409, so the undo that was whole by then is told as it was.
          if (isOfARule) await closeUndoneProposals(ctx, work);
          return done;
        },
      });
      const whole = undone as UndoDone | null;
      // Also after one that broke off: some of it may be back.
      if (isOfARule) ctx.receipts?.readAfresh();
      if (isOfAReceipt) receiptsUndone(ctx, c, "POST /api/undo/changes/:id");
      if (whole !== null) return c.json(whole satisfies UndoDone);
      if (result.status === 200 && result.value !== null) return c.json(result.value satisfies UndoDone);
      // Something changed in the moment since the check. Its text stays on the server: the new preview says what it needs to.
      if (result.status === 200 || (result.status === 409 && "changed" in result.body)) {
        const now = await planNow(ctx, c, target).catch(() => null);
        // Part of it is back when a cell on a second tab was the one that changed. The preview then has the rest.
        const error = sentences(UNDO_CHANGED, result.status === 409 && result.body.saved ? PARTLY_SAVED : "");
        const body: UndoRefused = { error, ...(now === null ? {} : { preview: now.preview }) };
        return c.json(body, 409);
      }
      return c.json(result.body, result.status);
    });
  },
};

async function digestOf(c: AppRequest): Promise<string | null> {
  const body: unknown = await c.req.json().catch(() => null);
  const digest = typeof body === "object" && body !== null ? (body as { digest?: unknown }).digest : undefined;
  return typeof digest === "string" ? digest : null;
}

async function planNow(ctx: AppContext, c: AppRequest, target: UndoTarget): Promise<PlannedUndo | null> {
  const program = c.get("program");
  const deps = ctx.runDeps(program);
  // The lock first, as the log's own page reads it: a run that ends in between is told as finished.
  const going = await runHoldingLock(deps, ctx.opts.thisMac.host);
  const { unlogged: ports } = deps;
  // A run never reaches a finished year, so what it would do is told without the months open for changes.
  const sheets = await ports.openSheets(target.of === "change" ? deps.withOpened : deps.finance);
  const work = { ports, sheets, program, targets: deps.targets() };
  return planTarget(work, target, going);
}

/**
 * The preview, or a 502 in plain words when Google couldn't be read, with what went wrong for support. It reads the finance
 * sheets too, and one the app won't open says so itself: the log may be fine.
 */
async function preview(ctx: AppContext, c: AppRequest, target: UndoTarget): Promise<Response> {
  try {
    const planned = await planNow(ctx, c, target);
    if (planned === null) return c.json({ error: NO_SUCH_CHANGE }, 404);
    return c.json(planned.preview satisfies UndoPreview);
  } catch (err) {
    const program = c.get("program");
    ctx.dropPorts(program);
    const { id: problemId } = ctx.problems.recordError(err, { source: "log", fallback: "log-unread", program });
    const route = target.of === "change" ? "GET /api/undo/changes/:id" : "GET /api/undo/last-run";
    ctx.opts.log(`${route}: ${ctx.problems.forLog(problemId, err)}`);
    return c.json({ error: toldWhy(err, LOG_UNREADABLE), problemId } satisfies Refused, 502);
  }
}
