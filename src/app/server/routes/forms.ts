// The Missing Receipt Form's cards and its PDF, which only read, with no lock, so they answer while a run goes; and the
// admin's click that files one, a single action. What they say is forms.ts's.

import type { Context } from "hono";
import type { FormRefused, PreparedForms } from "../../api";
import type { AppVariables } from "../app";
import { AppForms, approveForm, formIn, linesIn, NOT_A_FORM, preparedForms, previewedForm } from "../forms";
import { pageUnread } from "../page-unread";
import type { RouteModule } from "../routes";
import { told } from "../told";
import { receiptsUndone } from "./receipts";
import { settingsRefusal } from "./runs";

export const NOT_LINES = "Name each bank line by its finance sheet's year and its key.";
export const FORMS_FAILED = "Couldn't work out the form. Try again, and call support if it keeps happening.";

export const formsRoutes: RouteModule = {
  name: "forms",
  mount(app, ctx) {
    const { problems, monthFolders } = ctx;
    const forms = new AppForms(monthFolders);

    /** The answer, or a 422 while Settings need fixing: the limit, the signer and the blank form are theirs. */
    const answer = async (c: Context<{ Variables: AppVariables }>, make: () => Promise<Response>) => {
      const unusable = settingsRefusal(problems, c, "settings");
      if (unusable !== null) return c.json(unusable, 422);
      try {
        const res = await make();
        problems.readWell("forms");
        return res;
      } catch (err) {
        const { why, problemId } = pageUnread(ctx, c, { route: `${c.req.method} ${c.req.path}`, read: "forms", err });
        return c.json({ error: told(why, FORMS_FAILED), problemId } satisfies FormRefused, 502);
      }
    };

    app.post("/api/forms/prepare", async (c) => {
      const lines = linesIn(await c.req.json().catch(() => null));
      if (lines === null) return c.json({ error: NOT_LINES } satisfies FormRefused, 400);
      return answer(c, async () =>
        c.json({ forms: await preparedForms(ctx, forms, c.get("program"), lines) } satisfies PreparedForms),
      );
    });

    app.post("/api/forms/preview", async (c) => {
      const ask = formIn(await c.req.json().catch(() => null));
      if (ask === null) return c.json({ error: NOT_A_FORM } satisfies FormRefused, 400);
      return answer(c, async () => {
        const made = await previewedForm(ctx, forms, c.get("program"), ask);
        if (made.ok) return c.body(Uint8Array.from(made.pdf), 200, { "Content-Type": "application/pdf" });
        const { why: error, field } = made;
        return c.json({ error, ...(field && { field }) } satisfies FormRefused, 422);
      });
    });

    app.post("/api/forms/approve", async (c) => {
      const asked: unknown = await c.req.json().catch(() => null);
      const { status, body, isChanged } = await approveForm(ctx, forms, asked);
      // A form takes its bank line, so no receipt may still be offered for it.
      if (isChanged) receiptsUndone(ctx, c, "POST /api/forms/approve");
      return c.json(body, status);
    });
  },
};
