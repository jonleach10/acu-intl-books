// First run (setup.ts): the setup routes, then a gate that answers every other /api/* route with 409 until
// Google takes this Mac's sign-in and a tool spreadsheet is picked. Mounted after access and the lifetime, so About and
// Quit answer during first run, and before Settings, which can't be read before the pick. Setup writes nothing to
// Google: it lists spreadsheets and reads Settings. On this Mac it writes only the data folder's sign-in and pick, on a
// POST; a launch puts back the sign-in from before a change that broke off (kept-sign-in.ts).
// Under `npm run app` there is no first run: GET /api/setup answers ready, and nothing is held back.

import { financeSheetsTarget, joiningPorts } from "../../../shared/finance-sheets/open";
import { codeOf } from "../../../shared/problem-report/classify";
import { SETTINGS_TAB } from "../../../shared/settings";
import { whyKeepTool } from "../change-tool";
import { ProgramSource } from "../program-source";
import type { RouteModule } from "../routes";
import { AppSetup, SETUP_TEXT } from "../setup";

export const setupRoutes: RouteModule = {
  name: "setup",
  mount(app, ctx) {
    const { opts } = ctx;
    if (!opts.setup) {
      app.get("/api/setup", (c) => c.json({ step: "ready", checkout: true }));
      app.post("/api/setup/*", (c) => c.json({ error: SETUP_TEXT.notInstalled }, 409));
      return;
    }

    const open = (id: string) =>
      ctx.portsFor(opts.program).openSheets({ id, isProduction: false, label: "the tool spreadsheet to pick" });
    const setup = new AppSetup({
      ...opts.setup,
      settingsOf: (id) =>
        new ProgramSource({
          launch: opts.program,
          production: false,
          picked: () => id,
          open: (t) => open(t.id),
          // This program is only for the check: once picked, the app reads its own, so its ports aren't kept.
          sharedDriveToFix: (program, tool) =>
            ctx.checkSharedDrive(program, tool).finally(() => ctx.dropPorts(program)),
        }).read({ fresh: true }),
      hasSettingsTab: async (id) => (await (await open(id)).listTabs()).some((t) => t.title === SETTINGS_TAB),
      financeSheetShut: async (program) => {
        // Whose the spreadsheet to pick is, not the one the app is on: only a test copy's Settings name a Test folder.
        const production = program.testDriveFolder === null;
        try {
          // All the open years', since the app shows every one of them or none. The check that a test copy never opens
          // production's goes by this program's own drive and folders.
          const openDrive = () => ctx.portsFor(program).openDrive();
          const ports = { ...ctx.portsFor(opts.program), openDrive };
          const joining = joiningPorts(ports, program, { production, proved: new Set() });
          await (await joining.openSheets(financeSheetsTarget(program, { production }))).listTabs();
          return false;
        } catch (err) {
          ctx.dropPorts(opts.program);
          return codeOf(err, "failed").code === "google-no-access";
        } finally {
          // As above, this program is only for the check.
          ctx.dropPorts(program);
        }
      },
      picked: async () => {
        const { program } = await ctx.settings.read({ fresh: true });
        return { program, amazonSignedOut: (await ctx.amazon.read()).state === "signed-out" };
      },
      amazonSignIn: async () => void (await ctx.amazon.signIn(null)),
      // The app's ports kept the sign-in they tried before there was a token, or the old account's: they sign in again.
      signedIn: () => ctx.dropAllPorts(),
      whoIsSignedIn: () =>
        ctx.account.ask(ctx.portsFor(opts.program)).catch((err: unknown) => {
          ctx.dropPorts(opts.program);
          throw err;
        }),
      whyKeepTool: () => whyKeepTool(ctx),
      log: opts.log,
      errorLine: (err) => ctx.problems.errorLine(err),
    });

    app.get("/api/setup", async (c) => c.json(await setup.view()));
    app.post("/api/setup/google", async (c) => c.json(await setup.signIn(), 202));
    app.post("/api/setup/google/cancel", async (c) => c.json(await setup.cancel(), 202));
    app.post("/api/setup/google/another", async (c) => c.json(await setup.another()));
    app.get("/api/setup/tool-spreadsheets", async (c) => {
      const answer = await setup.choices();
      return answer.status === 200
        ? c.json({ choices: answer.choices })
        : c.json({ error: answer.error }, answer.status);
    });
    app.post("/api/setup/tool-spreadsheet", async (c) => {
      const answer = await setup.pick(await c.req.json().catch(() => null));
      return answer.status === 200 ? c.json(answer.view) : c.json({ error: answer.error }, answer.status);
    });
    app.post("/api/setup/tool-spreadsheet/change", async (c) => {
      const answer = await setup.change();
      return answer.status === 200 ? c.json(answer.view) : c.json({ error: answer.error }, answer.status);
    });
    app.post("/api/setup/tool-spreadsheet/keep", async (c) => c.json(await setup.keep()));
    app.post("/api/setup/amazon", async (c) => c.json(await setup.amazon(await c.req.json().catch(() => null))));

    app.use("/api/*", async (c, next) => {
      const blocked = await setup.blocked();
      if (blocked !== null) return c.json({ error: blocked }, 409);
      await next();
    });
  },
};
