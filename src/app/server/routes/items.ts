// The needs-attention list beside the months' own answer. Two reads, one item and a month's closed items: they take no
// lock, so they answer while a run holds it and while Settings need fixing. And the admin's three clicks on an item,
// Label, Dismiss and Reopen, each a single action (item-actions.ts).

import type { Context } from "hono";
import { readMonth } from "../../../shared/items/line";
import type { ClosedItemsView, ItemDetail, ItemRefused, ItemSaved, Refused } from "../../api";
import type { AppVariables } from "../app";
import { actOnItem, ITEM_GONE, type ItemAction } from "../item-actions";
import { type ItemReads, readClosed, readItem, StoredUnread } from "../item-answers";
import { pageUnread } from "../page-unread";
import { receiptIn } from "../receipt-page";
import type { AppContext, RouteModule } from "../routes";
import { CELL_CHANGED } from "../single-action";
import { storedItems } from "../stored-items";
import { SHEET_UNREADABLE, sheetUnread } from "./months";
import { receiptsUndone } from "./receipts";

export { ITEM_GONE };
export const ITEMS_UNREADABLE =
  "Couldn't read the tool spreadsheet. Try again, and call support if it keeps happening.";
export const NOT_A_MONTH = 'Give the month as a year and a month, such as "2026-10".';

type AppRequest = Context<{ Variables: AppVariables }>;

export const itemsRoutes: RouteModule = {
  name: "items",
  mount(app, ctx) {
    // Before the item's own address, which would take "closed" for an ID.
    app.get("/api/items/closed", (c) =>
      answer(ctx, c, "GET /api/items/closed", async (reads) => {
        const month = readMonth(c.req.query("month") ?? "");
        if (month === null) return c.json({ error: NOT_A_MONTH }, 400);
        return c.json((await readClosed(reads, month)) satisfies ClosedItemsView);
      }),
    );

    app.get("/api/items/:id", (c) =>
      answer(ctx, c, "GET /api/items/:id", async (reads) => {
        const seen = c.get("toolSeen");
        const item = await readItem(reads, c.req.param("id"), seen.state === "seen" ? seen.itemLabels : []);
        return item === null ? c.json({ error: ITEM_GONE }, 404) : c.json(item satisfies ItemDetail);
      }),
    );

    app.post("/api/items/:id/label", async (c) => {
      const { label, seen } = await bodyOf(c);
      if (typeof label !== "string" || typeof seen !== "string") return c.json({ error: NOT_AN_ACTION }, 400);
      return act(ctx, c, { do: "label", label: label.trim(), seen });
    });

    app.post("/api/items/:id/dismiss", async (c) => {
      const { because, seen } = await bodyOf(c);
      if (typeof because !== "string" || typeof seen !== "string") return c.json({ error: NOT_AN_ACTION }, 400);
      return act(ctx, c, { do: "dismiss", because, seen });
    });

    app.post("/api/items/:id/reopen", async (c) => {
      const { seen, digest } = await bodyOf(c);
      const wrong = typeof seen !== "string" || (digest !== undefined && typeof digest !== "string");
      if (wrong) return c.json({ error: NOT_AN_ACTION }, 400);
      return act(ctx, c, { do: "reopen", seen, ...(digest === undefined ? {} : { digest }) });
    });
  },
};

export const NOT_AN_ACTION = "That isn't something the app can do to an item.";

async function bodyOf(c: AppRequest): Promise<Record<string, unknown>> {
  const body: unknown = await c.req.json().catch(() => null);
  return typeof body === "object" && body !== null ? (body as Record<string, unknown>) : {};
}

/**
 * Carries out the admin's click. When the item isn't as they saw it, the answer is a 409 with the item as it is now, null
 * when it is gone, and none when it can't be read again. The cells that changed are the sheet's own text, so they never
 * go out.
 */
async function act(ctx: AppContext, c: AppRequest, action: ItemAction): Promise<Response> {
  const id = c.req.param("id")!;
  const labels = () => {
    const seen = ctx.settings.lastRead()?.tool;
    return seen?.state === "seen" ? seen.itemLabels : [];
  };
  const result = await actOnItem(ctx, id, action);
  // Reopening an item that a change closed undoes the change, such as a form on a bank line, and only that sends a digest.
  const isSaved = result.status === 200 || ("saved" in result.body && result.body.saved === true);
  const isUndo = action.do === "reopen" && (action.digest !== undefined || receiptIn(id) !== null);
  if (isUndo && isSaved) receiptsUndone(ctx, c, "POST /api/items/:id/reopen");
  if (result.status === 200 && result.value === "saved" && result.refused.length === 0) {
    return c.json({ saved: true } satisfies ItemSaved);
  }
  if (result.status === 200 && typeof result.value === "object") {
    return c.json({ saved: true, missed: result.value.missed } satisfies ItemSaved);
  }
  if (result.status === 200 || (result.status === 409 && "changed" in result.body)) {
    const error = result.status === 200 ? CELL_CHANGED : result.body.error;
    const route = `POST /api/items/:id/${action.do}`;
    try {
      const item = await readItem(readsFor(ctx, c, route), id, labels());
      return c.json({ error, item } satisfies ItemRefused, 409);
    } catch (err) {
      // Nothing was changed, and why comes first: that the item can't be read again is support's to know.
      tellSupport(ctx, c, route, err);
      return c.json({ error } satisfies ItemRefused, 409);
    }
  }
  return c.json(result.body as ItemRefused, result.status);
}

function readsFor(ctx: AppContext, c: AppRequest, route: string): ItemReads {
  const program = c.get("program");
  const { finance, unlogged: ports } = ctx.runDeps(program);
  return {
    sheets: () => ports.openSheets(finance),
    stored: () => storedItems(ctx, c, route),
    now: ports.now(),
    program,
  };
}

/** What went wrong with reading an item again after a refusal, in the server's log. The next request opens the ports again. */
function tellSupport(ctx: AppContext, c: AppRequest, route: string, err: unknown): void {
  if (err instanceof StoredUnread) {
    // storedItems has told support of a tab it couldn't read, but not of a tool spreadsheet it never opened.
    if (c.get("toolSeen").state === "unusable") ctx.opts.log(`${route}: the tool spreadsheet can't be used`);
    return;
  }
  ctx.dropPorts(c.get("program"));
  ctx.opts.log(`${route}: ${ctx.problems.errorLine(err)}`);
}

/**
 * The answer, or a 502 in plain words when Google couldn't be read, with the problem that was kept. The log's line names
 * the route, not the address: an item's ID holds its date and amount.
 */
async function answer(
  ctx: AppContext,
  c: AppRequest,
  route: string,
  read: (reads: ItemReads) => Promise<Response>,
): Promise<Response> {
  const reads = readsFor(ctx, c, route);
  try {
    const res = await read(reads);
    ctx.problems.readWell("items");
    return res;
  } catch (err) {
    const { why, problemId } = pageUnread(ctx, c, { route, read: "items", err });
    const error = sheetUnread(why, err instanceof StoredUnread ? ITEMS_UNREADABLE : SHEET_UNREADABLE);
    return c.json({ error, problemId } satisfies Refused, 502);
  }
}
