// The vendor, credit and tag rules for the Rules screen, what a change to one would fill, and the change itself. The first
// two only read and take no lock, so they answer while a run holds it, and the list while Settings need fixing too. What
// the list says is rules.ts's, what a change would do is rule-plan.ts's, and making it is change-rule.ts's.

import { toolSpreadsheetFor } from "../../../shared/config";
import { readRuleTabs, RULES_NOT_SET_UP } from "../../../shared/rules/load";
import { SETTINGS_TAB } from "../../../shared/settings";
import type { Refused, RulePreview, RuleRefused, RulesView } from "../../api";
import type { RouteModule } from "../routes";
import { changeRule } from "../change-rule";
import { KeptReads } from "../kept-reads";
import { pageUnread } from "../page-unread";
import { changeIn, planChange, previewOf } from "../rule-plan";
import { areBlank, otherCreditsCategoryIn, rulesView } from "../rules";
import { isFailure, toldWhy } from "../told";
import { CHECK_WRITE, readOnlyPorts } from "../work-ports";
import { settingsRefusal } from "./runs";

export const RULES_UNREADABLE = "Couldn't read the rules. Try again, and call support if it keeps happening.";
export const NO_TOOL_SPREADSHEET = "The rules are in the tool spreadsheet, which isn't set up. Call support.";
export const NOT_A_CHANGE = "That isn't a change to a rule.";
export const PREVIEW_FAILED =
  "Couldn't work out what this change would do. Try again, and call support if it keeps happening.";

export const rulesRoutes: RouteModule = {
  name: "rules",
  mount(app, ctx) {
    const { portsFor, runDeps, settings, problems } = ctx;
    const kept = new KeptReads();
    app.get("/api/rules", async (c) => {
      const program = c.get("program");
      const unavailable = (message: string) => c.json({ state: "unavailable", message } satisfies RulesView);
      try {
        const tool = toolSpreadsheetFor(program, { production: settings.production() });
        if (tool === null) return unavailable(NO_TOOL_SPREADSHEET);
        const ports = portsFor(program);
        // Read anew, and kept for the previews that follow.
        kept.drop();
        const sheets = kept.of(await ports.openSheets(tool), tool.id, () => ports.now().getTime());
        const tabs = await sheets.listTabs();
        const read = await readRuleTabs(sheets, tabs);
        problems.readWell("rules");
        if (read === null || areBlank(read)) return unavailable(RULES_NOT_SET_UP);
        const hasSettings = tabs.some((t) => t.title === SETTINGS_TAB);
        const otherCredits = hasSettings ? otherCreditsCategoryIn(await sheets.readCells(SETTINGS_TAB)) : null;
        return c.json(rulesView(read, otherCredits, program) satisfies RulesView);
      } catch (err) {
        const { problemId } = pageUnread(ctx, c, { route: "GET /api/rules", read: "rules", err });
        return c.json({ error: toldWhy(err, RULES_UNREADABLE), problemId } satisfies Refused, 502);
      }
    });

    app.post("/api/rules/preview", async (c) => {
      const change = changeIn(await c.req.json().catch(() => null));
      if (change === null) return c.json({ error: NOT_A_CHANGE } satisfies RuleRefused, 400);
      // Without them the finance sheet and its formats would be a guess, and nothing could be saved.
      const unusable = settingsRefusal(problems, c, "settings");
      if (unusable !== null) {
        // Settings to fix are a refusal, and no problem to report from here.
        const { error } = unusable;
        return c.json((isFailure(c.get("programError")) ? unusable : { error }) satisfies RuleRefused, 422);
      }
      const program = c.get("program");
      try {
        const deps = runDeps(program);
        const ports = readOnlyPorts(deps.unlogged, CHECK_WRITE);
        const open: typeof ports.openSheets = async (target) =>
          kept.of(await ports.openSheets(target), target.id, () => ports.now().getTime());
        const work = {
          ports: { ...ports, openSheets: open },
          sheets: await open(deps.finance),
          program,
          targets: deps.targets(),
        };
        const plan = await planChange(work, change, { again: false });
        if ("refuse" in plan) return c.json(plan.refuse.body satisfies RuleRefused, plan.refuse.status);
        return c.json(previewOf(plan.go) satisfies RulePreview);
      } catch (err) {
        const { problemId } = pageUnread(ctx, c, { route: "POST /api/rules/preview", read: "rules", err });
        return c.json({ error: toldWhy(err, PREVIEW_FAILED), problemId } satisfies RuleRefused, 502);
      }
    });

    app.post("/api/rules/change", async (c) => {
      const { status, body } = await changeRule(ctx, await c.req.json().catch(() => null));
      kept.drop();
      // Also after a 502, whose write may have landed, and a 409, by which somebody else may have changed them.
      if (status !== 400 && status !== 422) ctx.receipts?.readAfresh();
      return c.json(body, status);
    });
  },
};
