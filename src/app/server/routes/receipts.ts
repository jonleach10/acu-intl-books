// The receipts that wait, and one receipt: its page, its pictures, its PDF, the search for its bank line, and what filing it
// there would do. These only read, and with no lock, so they answer while a run goes and while Settings need fixing.
//
// Filing it is the admin's click, a single action (file-receipt.ts), and the one route by which a receipt gets on a line.
// Setting one aside is another, in `setAsideRoute`.
//
// The screen shows a receipt as pictures the Mac draws. Its PDF is a stranger's file, and a browser would run a script in
// one, so it is only ever a download, and never opens inside the app.

import type { Context } from "hono";
import type { FoundBankLines, LineOffer, ReceiptNotFiled, ScanDetail, ScanUnread, WaitingReceipts } from "../../api";
import type { AppVariables } from "../app";
import { asideIn, fileReceipt, filingIn, setReceiptAside } from "../file-receipt";
import { pageUnread } from "../page-unread";
import type { ReceiptsAsked } from "../receipts";
import type { AppContext, AppHono, RouteModule } from "../routes";
import { storedItems } from "../stored-items";
import { told } from "../told";

export const SCAN_GONE = "This receipt isn't in the program's folders, or it isn't a PDF.";
export const NO_PAGE = "This receipt has no such page.";
export const NOT_DRAWN = "This page can't be shown here. Open the PDF instead.";
export const NOT_A_LINE = "Name the bank line by its finance sheet's year and its key.";
export const NOT_A_FILING = "Filing a receipt needs its bank line and the mark that came with it.";
export const NOT_ASIDE =
  "Setting a receipt aside needs one of the three reasons and the mark that came with the receipt.";
export const SCANS_UNREADABLE = "Couldn't read the receipts. Try again, and call support if it keeps happening.";

type AppRequest = Context<{ Variables: AppVariables }>;

export const receiptsRoutes: RouteModule = {
  name: "receipts",
  mount(app, ctx) {
    const { receipts } = ctx;
    if (receipts === null) return;
    setAsideRoute(app, ctx);

    app.get("/api/scans", (c) =>
      answer(ctx, c, "GET /api/scans", async (asked) => {
        const pile = await receipts.waiting(asked);
        ctx.problems.readWell("receipts");
        return c.json(pile satisfies WaitingReceipts);
      }),
    );

    app.get("/api/scans/:id", (c) =>
      answer(ctx, c, "GET /api/scans/:id", async (asked) => {
        const scan = await receipts.page(asked, c.req.param("id"));
        return scan && c.json(scan satisfies ScanDetail);
      }),
    );

    app.get("/api/scans/:id/pages/:n", (c) =>
      answer(ctx, c, "GET /api/scans/:id/pages/:n", async (asked) => {
        const number = /^[1-9]\d{0,3}$/.test(c.req.param("n")) ? Number(c.req.param("n")) : 0;
        const png = await receipts.picture(asked, c.req.param("id"), number);
        if (png === "none") return c.json({ error: NO_PAGE } satisfies ScanUnread, 404);
        if (png === null) return c.json({ error: NOT_DRAWN } satisfies ScanUnread, 422);
        return c.body(Uint8Array.from(png), 200, { "Content-Type": "image/png" });
      }),
    );

    app.get("/api/scans/:id/bank-lines", (c) =>
      answer(ctx, c, "GET /api/scans/:id/bank-lines", async (asked) => {
        const { q = "", taken } = c.req.query();
        const found = await receipts.lines(asked, c.req.param("id"), q, taken === "1");
        return found && c.json(found satisfies FoundBankLines);
      }),
    );

    app.get("/api/scans/:id/offer", (c) =>
      answer(ctx, c, "GET /api/scans/:id/offer", async (asked) => {
        const { year = "", key = "" } = c.req.query();
        if (!/^\d{4}$/.test(year) || key === "") return c.json({ error: NOT_A_LINE } satisfies ScanUnread, 400);
        const offer = await receipts.offer(asked, c.req.param("id"), { year: Number(year), key });
        return offer && c.json(offer satisfies LineOffer);
      }),
    );

    app.post("/api/scans/:id/file", async (c) => {
      const filing = filingIn(c.req.param("id"), await c.req.json().catch(() => null));
      if (filing === null) return c.json({ error: NOT_A_FILING } satisfies ReceiptNotFiled, 400);
      const { ask } = filing;
      const asked = askedBy(ctx, c, "POST /api/scans/:id/file");
      const forClick: Parameters<typeof fileReceipt>[2] = ({ ports, program, targets }) =>
        receipts.forClick({ ...asked, program }, ask, { ports, tool: targets.tool });
      const { status, body, changed } = await fileReceipt(ctx, filing, forClick, ctx.monthFolders);
      if (changed !== null) receipts.changed(asked, changed === "these" ? ask : null);
      if ("notYetMs" in body) c.set("beganNothing", true);
      return c.json(body, status);
    });

    app.get("/api/scans/:id/pdf", (c) =>
      answer(ctx, c, "GET /api/scans/:id/pdf", async (asked) => {
        const bytes = await receipts.pdf(asked, c.req.param("id"));
        return (
          bytes &&
          c.body(Uint8Array.from(bytes), 200, {
            "Content-Type": "application/pdf",
            "Content-Disposition": 'attachment; filename="receipt.pdf"',
          })
        );
      }),
    );
  },
};

/**
 * The admin's click that sets a receipt aside, a single action too. It is a one-way door, and `mount` is its one caller. It
 * also has the pages offer the click.
 */
function setAsideRoute(app: AppHono, ctx: AppContext): void {
  const { receipts } = ctx;
  if (receipts === null) return;
  receipts.canSetAside = true;
  app.post("/api/scans/:id/set-aside", async (c) => {
    const click = asideIn(c.req.param("id"), await c.req.json().catch(() => null));
    if (click === null) return c.json({ error: NOT_ASIDE } satisfies ReceiptNotFiled, 400);
    const { scan } = click.ask;
    const asked = askedBy(ctx, c, "POST /api/scans/:id/set-aside");
    const forClick: Parameters<typeof setReceiptAside>[2] = ({ ports, program, targets }) =>
      receipts.forClick({ ...asked, program }, { scan }, { ports, tool: targets.tool });
    const { status, body, changed } = await setReceiptAside(ctx, click, forClick, ctx.monthFolders);
    if (changed !== null) receipts.changed(asked, changed === "these" ? { scan, line: null } : null);
    if ("notYetMs" in body) c.set("beganNothing", true);
    return c.json(body, status);
  });
}

/**
 * An undo may have taken any receipt off its bank line, and a form filed or undone changes what its line can take: no page is
 * answered from what was read before it.
 */
export function receiptsUndone(ctx: AppContext, c: AppRequest, route: string): void {
  ctx.receipts?.changed(askedBy(ctx, c, route), null);
}

export function askedBy(ctx: AppContext, c: AppRequest, route: string): ReceiptsAsked {
  return { program: c.get("program"), tool: c.get("toolSeen"), stored: () => storedItems(ctx, c, route) };
}

/** A null is a 404, and a failure a 502 in the app's own plain words, with the problem that was kept. */
async function answer(
  ctx: AppContext,
  c: AppRequest,
  route: string,
  read: (asked: ReceiptsAsked) => Promise<Response | null>,
): Promise<Response> {
  try {
    return (await read(askedBy(ctx, c, route))) ?? c.json({ error: SCAN_GONE } satisfies ScanUnread, 404);
  } catch (err) {
    const { why, problemId } = pageUnread(ctx, c, { route, read: "receipts", err });
    return c.json({ error: told(why, SCANS_UNREADABLE), problemId } satisfies ScanUnread, 502);
  }
}
