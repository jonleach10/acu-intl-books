// The stuck panel and Report a Problem: a problem's stuck view, who the admin calls, and the problem report's preview,
// Send to Support and Send Again. The preview reads the run's log once and writes nothing. Send to Support and Send Again
// alone write: on this Mac, the report the admin was shown, and in Google Drive when the app was given a way to
// (AppOptions.reportsInDrive), as both entry points do. No route takes the lock, so they answer while a run holds it and
// while Settings need fixing. Mounted right after Settings, so its middleware sees every /api/* request's Settings read,
// and the runs' events route answers through it.

import type { Refused, ReportPreviewBody, ReportSendAgainBody, ReportSendBody, SupportView } from "../../api";
import type { Program } from "../../../shared/program";
import type { ReportCatalogue } from "../../../shared/problem-report/report";
import { logReader } from "../log-reader";
import {
  CLICKS_AND_READS,
  type Denied,
  denyList,
  nameAndEmail,
  PROBLEM_GONE,
  previewReport,
  stuckView,
} from "../problems";
import type { RouteModule } from "../routes";
import { RUN_GONE, RUN_KINDS } from "../runs";
import { emailOnlyReports, sendAgain, type SendDeps, sendReport, unsentReports } from "../send-report";
import { within } from "../within";

/** What a preview's body must be. */
export const PREVIEW_BODY = "Send a problemId, a string or null, and words, a string, if any.";
/** What a send's body must be. */
export const SEND_BODY = "Send a previewId, a string.";
/** What a Send Again body must be. */
export const SEND_AGAIN_BODY = "Send a reportName, a string.";

/**
 * How long a preview waits for Google to say who is signed in, whose name stays out of the text: as long as for the
 * run's log, which it asks for at the same time. Google may never answer.
 */
export const WAIT_FOR_ACCOUNT_MS = 5_000;
/** How long Send to Support waits for the same, after a preview has, and then for Settings, once the report is saved. */
export const SEND_WAITS_FOR_ACCOUNT_MS = 1_000;
export const WAIT_FOR_SETTINGS_MS = 5_000;

export const problemsRoutes: RouteModule = {
  name: "problems",
  mount(app, ctx) {
    const { opts, portsFor, account, settings, problems, runs } = ctx;
    const files = opts.reportFiles ?? null;
    const drive = opts.reportsInDrive?.(ctx) ?? null;
    const runKinds = Object.values(opts.runKinds ?? RUN_KINDS).map((k) => k.what);
    const catalogue: ReportCatalogue = { runs: [...runKinds, ...CLICKS_AND_READS] };

    /** The values a report must never hold, by what the app knows once Google has had this long to name the account. */
    const deny = async (program: Program, waitMs: number): Promise<Denied> => {
      // Slow, away or not signed in: the account it named last is still kept out.
      await within(waitMs, account.ask(portsFor(program))).catch(() => null);
      const signedIn = account.last();
      // Settings that can't be read now were perhaps read before: the names they gave stay out all the same.
      const whole = settings.lastWhole();
      // While one needs fixing the program names only the launch's, so the others count as they were read. Not the
      // labels: plain words, which the report's own lines may hold.
      const read = settings.lastRead()?.values;
      const values = denyList({
        programs: [
          program,
          opts.program,
          ...(whole === null ? [] : [whole]),
          ...(read === undefined ? [] : [{ ...read, itemLabels: [] }]),
        ],
        support: settings.supportAsRead(),
        token: opts.token,
        host: opts.thisMac.host,
        person: opts.person.name,
        signedIn,
      });
      const accountNamed = signedIn !== null && nameAndEmail(signedIn) !== null;
      return { values, namesKnown: accountNamed && settings.namesKnown() };
    };

    const sending = (program: Program): SendDeps => ({
      problems,
      files,
      drive,
      deny: async () => (await deny(program, SEND_WAITS_FOR_ACCOUNT_MS)).values,
      catalogue,
      // Settings read again, whatever else in them needs fixing. When they can't be, the last address they gave:
      // the report is most needed while Google can't be reached.
      settingsNow: async () => {
        const read = await within(WAIT_FOR_SETTINGS_MS, settings.read({ fresh: true }));
        return { read, supportEmail: settings.supportAsRead().email };
      },
      toolOf: (read) => ctx.toolOf(read?.program ?? settings.latest()),
      log: opts.log,
    });

    // Every Settings read: Settings that need fixing are kept as a problem.
    app.use("/api/*", async (c, next) => {
      problems.settingsRead(c.get("programProblem"));
      await next();
    });

    // A screen asking for a run this app doesn't have: the app restarted during it. An older run of this
    // launch, replaced by a later one, answers 404 too, but the app didn't restart.
    app.use("/api/runs/:id/events", async (c, next) => {
      await next();
      if (c.res.status !== 404 || runs.ranHere(c.req.param("id"))) return;
      const { id: problemId } = problems.record({ code: "app-restarted", source: "restart" });
      c.res = c.json({ error: RUN_GONE, problemId } satisfies Refused, 404);
    });

    app.get("/api/problems/:id", (c) => {
      const problem = problems.get(c.req.param("id"));
      if (problem === null) return c.json({ error: PROBLEM_GONE }, 404);
      return c.json(stuckView(problem, problems.sameAs(problem).id));
    });

    app.get("/api/support", async (c) => {
      const unsent = await unsentReports(files, opts.log);
      const problemId = problems.latest()?.id ?? null;
      const support = settings.supportAsRead();
      const view: SupportView = { ...support, problemId, unsent };
      if (drive !== null) view.sendAgain = true;
      if (drive !== null && files !== null) {
        const on = { tool: ctx.toolOf(settings.latest()), email: support.email };
        const emailOnly = await emailOnlyReports(files, unsent, on);
        if (emailOnly.length > 0) view.emailOnly = emailOnly;
      }
      return c.json(view);
    });

    app.post("/api/problems/report/preview", async (c) => {
      const body = (await c.req.json().catch(() => null)) as Partial<ReportPreviewBody> | null;
      const problemId = body?.problemId;
      const words = body?.words ?? "";
      if ((problemId !== null && typeof problemId !== "string") || typeof words !== "string")
        return c.json({ error: PREVIEW_BODY }, 400);

      const program = c.get("program");
      const ports = portsFor(program);
      const production = settings.production();
      const logs = logReader(ports, program, { production });
      const answer = await previewReport(
        {
          problems,
          catalogue,
          deny: () => deny(program, WAIT_FOR_ACCOUNT_MS),
          production,
          now: ports.clock.now(),
          updateCheck: ctx.lifetime.updateCheck(),
          findLog: logs && ((year) => logs.find(year)),
          toDrive: drive !== null,
          log: opts.log,
        },
        { problemId, words },
      );
      return answer.status === 200 ? c.json(answer.preview) : c.json({ error: answer.error }, answer.status);
    });

    app.post("/api/problems/report/send", async (c) => {
      const body = (await c.req.json().catch(() => null)) as Partial<ReportSendBody> | null;
      const previewId = body?.previewId;
      if (typeof previewId !== "string") return c.json({ error: SEND_BODY }, 400);

      const answer = await sendReport(sending(c.get("program")), previewId);
      return answer.status === 200 ? c.json(answer.sent) : c.json({ error: answer.error }, answer.status);
    });

    // Without a way to Drive a report has nowhere else to go.
    if (drive === null) return;
    app.post("/api/problems/report/send-again", async (c) => {
      const body = (await c.req.json().catch(() => null)) as Partial<ReportSendAgainBody> | null;
      const name = body?.reportName;
      if (typeof name !== "string") return c.json({ error: SEND_AGAIN_BODY }, 400);

      const answer = await sendAgain(sending(c.get("program")), name);
      return answer.status === 200 ? c.json(answer.sent) : c.json({ error: answer.error }, answer.status);
    });
  },
};
