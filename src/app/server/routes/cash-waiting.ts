// The cash withdrawals that aren't on the Cash tab: what waits, which only reads, and the admin's click that adds the ones
// they chose. Both are the card's (cash-card.ts).

import type { CashWaiting, Refused } from "../../api";
import { CASH_CARD } from "../cash-card";
import { pageUnread } from "../page-unread";
import type { RouteModule } from "../routes";
import { toldWhy } from "../told";
import { CHECK_WRITE, readOnlyPorts } from "../work-ports";

const ROUTE = "GET /api/cash/withdrawals";
export const CASH_UNREAD =
  "Couldn't look for cash withdrawals that aren't on the Cash tab. Try again, and call support if it keeps happening.";

export const cashWaitingRoutes: RouteModule = {
  name: "cash-waiting",
  mount(app, ctx) {
    const card = CASH_CARD();
    app.get("/api/cash/withdrawals", async (c) => {
      try {
        const program = c.get("program");
        const deps = ctx.runDeps(program);
        const ports = readOnlyPorts(deps.unlogged, CHECK_WRITE);
        const waiting = await card.read({ ports, program, targets: deps.targets() });
        ctx.problems.readWell("withdrawals");
        return c.json(waiting satisfies CashWaiting);
      } catch (err) {
        const { why, problemId } = pageUnread(ctx, c, { route: ROUTE, read: "withdrawals", err });
        return c.json({ error: toldWhy(why, CASH_UNREAD), problemId } satisfies Refused, 502);
      }
    });

    app.post("/api/cash/withdrawals", async (c) => {
      const { status, body } = await card.add(ctx, await c.req.json().catch(() => null));
      return c.json(body, status);
    });
  },
};
