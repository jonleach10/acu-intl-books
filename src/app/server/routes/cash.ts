// Filing a receipt on the Cash tab: what it would do, which only reads, and the admin's click, a single action
// (cash-receipt.ts). They are a one-way door that a test holds.

import type { CashNotFiled, CashPreview, ScanUnread } from "../../api";
import {
  AppCash,
  cashFilingIn,
  fileCash,
  NOT_A_CASH_FILING,
  NOT_THE_CARD,
  previewCash,
  typedIn,
} from "../cash-receipt";
import { pageUnread } from "../page-unread";
import type { RouteModule } from "../routes";
import { told } from "../told";
import { askedBy, SCAN_GONE } from "./receipts";

export const CASH_UNREAD =
  "Couldn't work out where this receipt goes on the Cash tab. Try again, and call support if it keeps happening.";
const PREVIEW = "POST /api/scans/:id/cash/preview";

export const cashRoutes: RouteModule = {
  name: "cash",
  mount(app, ctx) {
    const { receipts } = ctx;
    if (receipts === null) return;
    const cash = new AppCash();
    // An app without these routes offers no receipt the Cash tab.
    receipts.canFileOnCash = true;

    app.post("/api/scans/:id/cash/preview", async (c) => {
      const typed = typedIn(await c.req.json().catch(() => null));
      if (typed === null) return c.json({ error: NOT_THE_CARD } satisfies ScanUnread, 400);
      const scan = c.req.param("id");
      const asked = askedBy(ctx, c, PREVIEW);
      try {
        const look = await receipts.cashLook(asked, scan);
        if (look === null) return c.json({ error: SCAN_GONE } satisfies ScanUnread, 404);
        const preview = await previewCash(ctx, cash, asked.program, look, scan, typed);
        ctx.problems.readWell("cash");
        return c.json(preview satisfies CashPreview);
      } catch (err) {
        const { why, problemId } = pageUnread(ctx, c, { route: PREVIEW, read: "cash", err });
        return c.json({ error: told(why, CASH_UNREAD), problemId } satisfies ScanUnread, 502);
      }
    });

    app.post("/api/scans/:id/cash/file", async (c) => {
      const filing = cashFilingIn(c.req.param("id"), await c.req.json().catch(() => null));
      if (filing === null) return c.json({ error: NOT_A_CASH_FILING } satisfies CashNotFiled, 400);
      const asked = askedBy(ctx, c, "POST /api/scans/:id/cash/file");
      const { status, body, changed } = await fileCash(ctx, cash, filing, ({ ports, program, targets }) =>
        receipts.forCashClick({ ...asked, program }, { ports, tool: targets.tool }),
      );
      if (changed !== null) receipts.changed(asked, changed === "this" ? { scan: filing.scan, line: null } : null);
      if ("notYetMs" in body) c.set("beganNothing", true);
      return c.json(body, status);
    });
  },
};
