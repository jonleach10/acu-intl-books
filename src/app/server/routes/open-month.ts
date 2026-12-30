// Opening a month of a finished year for changes and closing it again, each the admin's click (open-month.ts), and what was
// changed since it was opened, which only reads.

import { readMonth } from "../../../shared/items/line";
import { parseMonthTab } from "../../../shared/tabs";
import { changeWords } from "../../../shared/undo/words";
import type { MonthNotOpened, OpenedChanges, Refused } from "../../api";
import { monthKey } from "../month-words";
import { changesSinceOpened, halfFiled, setMonthOpen } from "../open-month";
import { pageUnread } from "../page-unread";
import type { RouteModule } from "../routes";
import { toldWhy } from "../told";
import { readGroups } from "../undo";
import { LOG_UNREADABLE } from "./log";

export const NOT_A_MONTH_TO_OPEN = "That isn't a month the app can open or close.";

export const openMonthRoutes: RouteModule = {
  name: "open month",
  mount(app, ctx) {
    for (const does of ["open", "close"] as const)
      app.post(`/api/months/:key/${does}`, async (c) => {
        const month = readMonth(c.req.param("key") ?? "");
        if (month === null) return c.json({ error: NOT_A_MONTH_TO_OPEN } satisfies MonthNotOpened, 400);
        const { status, body } = await setMonthOpen(ctx, month, does === "open");
        return c.json(body, status);
      });

    app.get("/api/months/:key/changes", async (c) => {
      const program = c.get("program");
      const key = c.req.param("key");
      const tab = program.financeSheets?.flatMap(({ opened }) => {
        const month = opened ? parseMonthTab(opened.tab) : null;
        return month !== null && monthKey(month) === key ? [opened!.tab] : [];
      })[0];
      if (tab === undefined) return c.json({ changes: [] } satisfies OpenedChanges);
      try {
        const { unlogged: ports, targets: targetsOf } = ctx.runDeps(program);
        const targets = targetsOf();
        const changes = changesSinceOpened(await readGroups(ports, program, targets), tab);
        const half = await halfFiled(changes, { ports, program, targets });
        return c.json({
          changes: changes.map((change) => changeWords(change, program)),
          ...(half === 0 ? {} : { halfFiled: half }),
        } satisfies OpenedChanges);
      } catch (err) {
        const { problemId } = pageUnread(ctx, c, { route: "GET /api/months/:key/changes", read: "year", err });
        return c.json({ error: toldWhy(err, LOG_UNREADABLE), problemId } satisfies Refused, 502);
      }
    });
  },
};
