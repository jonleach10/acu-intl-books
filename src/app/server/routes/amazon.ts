// Amazon sign-in. The sign-in routes write no records, so they don't go through noOtherRun: the app stays
// usable while another Mac's run holds the lock. The run Sign In Now asked for meets the same check and
// lock as Start when it starts (AppAmazon's startPending, in app.ts).

import type { Context } from "hono";
import type { AmazonRefusal, Refused } from "../../api";
import type { AmazonAnswer } from "../amazon";
import type { RouteModule } from "../routes";

export const amazonRoutes: RouteModule = {
  name: "amazon",
  mount(app, { runs, amazon }) {
    app.get("/api/amazon", async (c) => c.json(await amazon.read()));

    app.post("/api/amazon/sign-in", async (c) => {
      const body = (await c.req.json().catch(() => null)) as { then?: unknown } | null;
      const then = body?.then === undefined ? null : runs.kind(body.then);
      if (body?.then !== undefined && then === null) return c.json({ error: "Unknown kind of run" }, 400);
      return amazonAnswer(c, await amazon.signIn(then && { kind: String(body!.then), what: then.what }));
    });

    app.post("/api/amazon/sign-in/cancel", async (c) => c.json(await amazon.cancel(), 202));
  },
};

/** An Amazon route's answer as JSON: the view, a 428 with the view and the run asked for, or a refusal. */
export function amazonAnswer(c: Context, answer: AmazonAnswer, run = ""): Response {
  switch (answer.status) {
    case 202:
      return c.json(answer.view, 202);
    case 428: {
      const body: AmazonRefusal = { error: answer.error, amazon: answer.amazon, run };
      return c.json(body, 428);
    }
    default: {
      const { error, problemId } = answer;
      return c.json({ error, problemId } satisfies Refused, answer.status);
    }
  }
}
