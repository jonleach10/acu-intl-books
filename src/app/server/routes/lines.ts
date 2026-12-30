// One bank line, for its Category and Tag. The read takes no lock, so it answers while a run holds it and while Settings
// need fixing; what it says is lines.ts's, from reads kept for up to a minute (kept-reads.ts). Setting them is the admin's
// click, a single action (set-line.ts). The vendor rule a save may be worth (rule-offer.ts) is asked for once the save is
// in, and can be asked again with other fields: both only read. Taking the offer, or saying not to offer again, is a click
// of its own (take-offer.ts).

import type { LineDetail, LineRefused, Refused, RuleOfferAnswer } from "../../api";
import { LINE_CHANGED, readLine } from "../lines";
import { pageUnread } from "../page-unread";
import type { RouteModule } from "../routes";
import { askIn, columnsIn, OFFER_ENDED, RuleOffers } from "../rule-offer";
import { setLine } from "../set-line";
import { stopOffers, takeOffer } from "../take-offer";
import { CHECK_WRITE, readOnlyPorts } from "../work-ports";
import { sheetUnread } from "./months";

/** Each names the route and not the address: a line's key holds its date and amount. */
const ROUTE = "GET /api/lines/:id";
const OFFER_ROUTE = "POST /api/lines/:id/offer";

export const NO_OFFER_READ = "Couldn't work out whether a vendor rule is worth adding. The bank line itself is saved.";
export const NOT_AN_ASK = "That isn't something the app can ask of an offer.";

export const linesRoutes: RouteModule = {
  name: "lines",
  mount(app, ctx) {
    const { lineReads, problems, runDeps } = ctx;
    const offers = new RuleOffers();
    app.get("/api/lines/:id", async (c) => {
      try {
        const key = c.req.param("id");
        const [program, tool] = [c.get("program"), c.get("toolSeen")];
        const line = await readLine(runDeps(program, { reading: lineReads.forLine(program, tool, key) }), tool, key);
        problems.readWell("line");
        // What the admin may put right in the sheet and look at again, on any line.
        if (line === null || line.missing.length > 0) lineReads.drop();
        if (line === null) return c.json({ error: LINE_CHANGED, line } satisfies LineRefused, 409);
        return c.json(line satisfies LineDetail);
      } catch (err) {
        const { why, problemId } = pageUnread(ctx, c, { route: ROUTE, read: "line", err });
        return c.json({ error: sheetUnread(why), problemId } satisfies LineRefused, 502);
      }
    });

    app.post("/api/lines/:id/category", async (c) => {
      const { status, body } = await setLine(ctx, c.req.param("id"), await c.req.json().catch(() => null));
      return c.json(body, status);
    });

    // By itself, since it reads every month: a save never waits for it, and neither does the next one.
    app.post("/api/lines/:id/offer", async (c) => {
      const columns = columnsIn(await c.req.json().catch(() => null));
      if (columns === null) return c.json({ error: NOT_AN_ASK }, 400);
      const program = c.get("program");
      try {
        const deps = runDeps(program, { reading: lineReads.forOffer(program, c.get("toolSeen")) });
        const ports = readOnlyPorts(deps.unlogged, CHECK_WRITE);
        const sheets = await ports.openSheets(deps.finance);
        const work = { ports, sheets, program, targets: deps.targets() };
        const offer = await offers.openFor(work, c.req.param("id"), columns);
        problems.readWell("offer");
        return c.json(offer satisfies RuleOfferAnswer);
      } catch (err) {
        const { problemId } = pageUnread(ctx, c, { route: OFFER_ROUTE, read: "offer", err });
        return c.json({ error: NO_OFFER_READ, problemId } satisfies Refused, 502);
      }
    });

    app.post("/api/offers/:id/preview", async (c) => {
      const asked = askIn(await c.req.json().catch(() => null));
      if (asked === null) return c.json({ error: NOT_AN_ASK }, 400);
      const offer = offers.ask(c.req.param("id"), asked, runDeps(c.get("program")).unlogged.now());
      return offer === null ? c.json({ error: OFFER_ENDED }, 410) : c.json(offer satisfies RuleOfferAnswer);
    });

    // Receipts are matched by the rules, so they are read again, as after a change on the Rules screen (routes/rules.ts).
    const rulesMayHaveChanged = (status: number) => {
      if (status !== 400 && status !== 422) ctx.receipts?.readAfresh();
    };

    app.post("/api/offers/:id/take", async (c) => {
      const asked: unknown = await c.req.json().catch(() => null);
      const { status, body } = await takeOffer(ctx, offers, c.req.param("id"), asked);
      rulesMayHaveChanged(status);
      return c.json(body, status);
    });

    app.post("/api/offers/:id/stop", async (c) => {
      const asked: unknown = await c.req.json().catch(() => null);
      const { status, body } = await stopOffers(ctx, offers, c.req.param("id"), asked);
      rulesMayHaveChanged(status);
      return c.json(body, status);
    });
  },
};
