// The local app's server: Hono, built from a port factory, so the launcher builds it
// on the real ports and the tests and the sandbox on the fakes (Seam 1). A thin entry point: it calls the
// existing readers and planners and holds no business logic. Each feature's routes are a module in routes/,
// mounted in the order of the list in routes.ts.

import { Hono } from "hono";
import {
  resolveDriveTarget,
  resolveToolSpreadsheet,
  type SpreadsheetTarget,
  toolSpreadsheetFor,
} from "../../shared/config";
import { financeSheetsTarget, joiningPorts, withOpenedMonths } from "../../shared/finance-sheets/open";
import { GivenIds } from "../../shared/given-ids";
import type { PortFactory, Ports } from "../../shared/ports";
import type { Program } from "../../shared/program";
import type { SheetsReads } from "../../shared/sheets-reads";
import { VERSION } from "../../shared/version";
import { findLog, withLog } from "../../shared/write-path/run";
import type { AccessVariables, Person } from "./access";
import { AppAmazon } from "./amazon";
import type { AssetStore } from "./assets";
import { AppClaude } from "./claude-state";
import type { KeepAwake } from "./keep-awake";
import { LineReads, type Reading } from "./kept-reads";
import { AppLifetime, type LifetimeOptions } from "./lifetime";
import { AppProblems } from "./problems";
import { ProgramSource } from "./program-source";
import { AppReceipts, type ReceiptsOnThisMac } from "./receipts";
import type { ReportFiles } from "./report-files";
import { type AppContext, ROUTES } from "./routes";
import { AppRuns, otherRun, type RunKinds } from "./runs";
import { type SaveInDrive, toolFingerprint } from "./send-report";
import type { SetupOptions } from "./setup";
import { namingTwoLogs, openingDriveOnce, sharedDriveToFix } from "./tool-drive";

export type { Person };
export { SHEET_UNREADABLE } from "./routes/months";

export interface AppOptions {
  /** The token the launcher made at this launch. Every request needs it. */
  token: string;
  /** The port the server listens on, for the Host and Origin checks. */
  port: number;
  /** The person at this Mac and the program they work on. v1 configures one of each. */
  person: Person;
  program: Program;
  /** Builds a program's ports: real at launch, the fakes in tests and the sandbox. */
  ports: PortFactory;
  /**
   * Work on the finance sheets themselves rather than their test copies: `npm run app`'s flag. The installed app gives
   * false: with `setup`, the picked tool spreadsheet's own Settings decide.
   */
  production: boolean;
  /**
   * The installed app's first run: signing in to Google and picking the tool spreadsheet, kept in the data
   * folder. `program` is then launchFromDataFolder(null), and the picked tool spreadsheet replaces it. Absent under
   * `npm run app`, where config.json and the checkout's token stand in for first run.
   */
  setup?: SetupOptions;
  /**
   * Where a run keeps its files on this Mac (start.ts): the app hands it to a run's steps, and keeps the receipts' PDFs in a
   * folder in it.
   */
  workFolder: string;
  /**
   * What reads and keeps the receipts on this Mac: start.ts gives the real ones. When absent (most tests), the app has no
   * receipts' pages.
   */
  receiptsOnThisMac?: ReceiptsOnThisMac;
  /**
   * The signature's picture on this Mac, for the Missing Receipt Form; null when none is installed. start.ts gives the real
   * one. When absent (most tests), none is.
   */
  signature?: () => Promise<Uint8Array | null>;
  /**
   * This Mac's folder for the reports the admin sends to support: start.ts gives the real one. When absent (most
   * tests), Send to Support says the report couldn't be saved.
   */
  reportFiles?: ReportFiles;
  /**
   * How Send to Support saves a report in Google Drive too: start.ts gives it. When absent (most tests), reports stay on
   * this Mac and there's no Send Again.
   */
  reportsInDrive?: (app: AppContext) => SaveInDrive;
  /**
   * Lets the admin open a month of a finished year for changes: the way in to a write (door 1). When absent, the app reads
   * every month of a finished year as closed, whatever the Finance sheets tab says, and opens none.
   */
  opensMonths?: true;
  /** The folder the app's code is in, for a problem report's frames. This checkout when absent. */
  codeRoot?: string;
  /** The built screens. */
  screens: AssetStore;
  /** Where the server says what went wrong, for support. */
  log: (line: string) => void;
  /** This Mac, its name and letters, and the server's process, for the run lock's same-Mac rule. */
  thisMac: { host: string; pid: number; processAlive: (pid: number) => boolean };
  /** The kinds of run; the app's own when absent. Tests and the sandbox add one that uses Amazon. */
  runKinds?: RunKinds;
  /**
   * Quit, the idle stop and the update notice: start.ts gives the real exit and timer. When absent (most
   * tests), Quit answers but stops nothing, there's no idle stop and no update to tell.
   */
  lifetime?: LifetimeOptions;
  /** The count of Google Sheets reads that a line of filings leaves room in: this process's own when absent. */
  sheetsReads?: Pick<SheetsReads, "msUntil">;
  /** Keeps this Mac awake while a run goes: start.ts gives the real one. When absent (most tests), nothing does. */
  keepAwake?: KeepAwake;
}

export type AppVariables = AccessVariables;

export function createApp(opts: AppOptions): Hono<{ Variables: AppVariables }> {
  const app = new Hono<{ Variables: AppVariables }>();
  const ctx = appContext(opts);
  for (const routes of ROUTES) routes.mount(app, ctx);
  // Hono's own answer prints the error, and its text can hold a spreadsheet's ID.
  app.onError((err, c) => {
    opts.log(`A request failed: ${ctx.problems.errorLine(err)}`);
    return c.json({ error: REQUEST_FAILED }, 500);
  });
  return app;
}

/** The answer to a request that failed where no route foresaw it. */
export const REQUEST_FAILED = "Something went wrong in the app. Try again, and call support if it keeps happening.";

/**
 * What every route module shares, built once per app: the ports, the Settings, the runs, the Amazon sign-in and Claude's,
 * whose check at launch starts here. Exported for the tests of what no route reaches yet.
 */
export function appContext(opts: AppOptions): AppContext {
  // One program's ports serve every request, so it signs in once. A request that fails drops them: the real
  // ports keep a failed sign-in, and the app lives for the whole launch, so the next request signs in again.
  const portsByProgram = new Map<Program, Ports>();
  // The finance sheets Drive has said are test copies this launch, so each is asked for once.
  const proved = new Set<string>();
  // Nothing in the app gets a program's ports but these, so none opens a finance sheet round the test copy's check. The
  // finance sheets open as one below the log, so the log has the view's names: a Cash tab's with its year. Reads are shared
  // below that view, where each spreadsheet has its own ID.
  const portsFor = (program: Program, reading: Reading = (ports) => ports): Ports => {
    if (!portsByProgram.has(program)) portsByProgram.set(program, opts.ports(program));
    const ports = reading(portsByProgram.get(program)!);
    return joiningPorts(ports, program, { production: settings.production(), proved });
  };
  const dropPorts = (program: Program): void => {
    portsByProgram.delete(program);
    lineReads.drop();
  };
  let named: string | null = null;
  const account: AppContext["account"] = {
    ask: async (ports) => (named = await ports.whoAmI()),
    last: () => named,
  };
  const checkSharedDrive = async (program: Program, tool: SpreadsheetTarget): Promise<string | null> => {
    try {
      return await sharedDriveToFix(portsFor(program), tool.id);
    } catch (err) {
      dropPorts(program);
      throw err;
    }
  };

  // The program's Settings. config.json's program says where the tool spreadsheet is, or in the installed
  // app the data folder's pick.
  const setupData = opts.setup?.data;
  const settings = new ProgramSource({
    launch: opts.program,
    production: opts.production,
    opensMonths: opts.opensMonths === true,
    open: (tool) => portsFor(opts.program).openSheets(tool),
    picked: setupData && (() => setupData.readPicked()),
    sharedDriveToFix: checkSharedDrive,
  });

  const toolIdOf = (program: Program): string | null =>
    toolSpreadsheetFor(program, { production: settings.production() })?.id ?? null;
  const toolOf = (program: Program): string | null => {
    const id = toolIdOf(program);
    return id === null ? null : toolFingerprint(id);
  };

  // What went wrong this launch: the runs and the Amazon sign-in keep their problems here.
  const problems = new AppProblems({ root: opts.codeRoot, tool: (program) => toolOf(program ?? settings.latest()) });
  const runs = new AppRuns(opts.runKinds, problems, opts.log, () => receipts?.readAfresh(), opts.keepAwake);
  const lineReads = new LineReads(runs, toolIdOf);
  const runDeps: AppContext["runDeps"] = (program, { forOneClick = false, reading } = {}) => {
    const ports = forOneClick ? openingDriveOnce(portsFor(program)) : portsFor(program, reading);
    const production = settings.production();
    const finance = financeSheetsTarget(program, { production });
    return {
      lock: async () => ({
        sheets: await ports.openSheets(resolveToolSpreadsheet(program, { production })),
        whose: opts.setup ? null : production ? "production" : "test copy",
        clock: ports.clock,
        processAlive: opts.thisMac.processAlive,
      }),
      claimant: async () => ({
        person: await account.ask(ports),
        via: "app",
        what: "",
        host: opts.thisMac.host,
        pid: opts.thisMac.pid,
      }),
      logged: (run) => {
        const logged = withLog(ports, {
          run: run.runId,
          person: run.person,
          via: "app",
          version: VERSION,
          why: run.why,
          holdsLock: run.holdsLock,
          toolSpreadsheet: resolveToolSpreadsheet(program, { production }),
          ...(run.summarise === undefined ? {} : { summarise: run.summarise }),
          ...(run.log === undefined ? {} : { log: run.log }),
          ...(run.makesLog === undefined ? {} : { makesLog: run.makesLog }),
        });
        return { ...logged, start: () => namingTwoLogs(ports, () => logged.start()) };
      },
      findLog: () => namingTwoLogs(ports, () => findLog(ports, resolveToolSpreadsheet(program, { production }))),
      unlogged: ports,
      program,
      finance,
      withOpened: withOpenedMonths(program, { production }),
      targets: () => ({
        financeSheets: finance.sheets,
        tool: resolveToolSpreadsheet(program, { production }),
        drive: () => resolveDriveTarget(program, { production }),
      }),
      amazon: () => ports.openAmazon(),
      workFolder: opts.workFolder,
      receiptsOnThisMac: opts.receiptsOnThisMac ?? null,
      dateFormat: program.dateFormat,
    };
  };

  const receipts = opts.receiptsOnThisMac === undefined ? null : new AppReceipts(opts.receiptsOnThisMac, runDeps);

  // The store is the Settings'. The session stays the launch program's: there is one app Amazon profile on
  // this Mac, so a change of Settings must not make a second session on it.
  const amazon: AppAmazon = new AppAmazon({
    store: () => settings.latest().amazonStore,
    session: () => portsFor(opts.program).amazonSession,
    log: opts.log,
    problems,
    startPending: async (kind) => {
      // As Start does: Settings read again, and a run refused while they need fixing.
      const read = await settings.read({ fresh: true });
      if (read.problem !== null) {
        const { id: problemId } = problems.settingsFailed(read.problem, read.error, "start", read.program);
        return { error: read.problem, problemId };
      }
      const deps = runDeps(read.program);
      const held = await otherRun(deps, opts.thisMac.host);
      if (held !== null) return { error: held };
      // Sign In Now's run starts with no request: Quit is refused until it has (lifetime.ts, whileStarting).
      const result = await lifetime.whileStarting(() =>
        runs.start(kind, deps, { amazon: amazon.claimForRun(), onEnd: () => amazon.runEnded() }),
      );
      if (result.status === 202) return null;
      amazon.runEnded();
      return { error: result.error, ...("problemId" in result ? { problemId: result.problemId } : {}) };
    },
  });

  // The launch's one check, in the background: nothing below waits for it. It needs no Google sign-in, so it takes ports
  // of its own rather than make the program's before a request asks for them.
  const claude = new AppClaude({
    session: () => opts.ports(opts.program).claudeSession,
    supportEmail: () => settings.supportEmail(),
    problems,
    log: opts.log,
  });
  claude.check();

  const lifetime = new AppLifetime(opts.lifetime ?? { now: Date.now, exit: () => {}, update: null, changes: [] }, {
    busy: () => ({
      runActive: runs.busy(),
      amazonWindowOpen: amazon.view().state === "signing-in",
    }),
    closeAmazon: async () => void (await amazon.cancel()),
  });

  return {
    opts,
    portsFor,
    dropPorts,
    dropAllPorts: () => {
      portsByProgram.clear();
      lineReads.drop();
    },
    account,
    settings,
    checkSharedDrive,
    toolOf,
    lineReads,
    runs,
    runDeps,
    receipts,
    monthFolders: new GivenIds(),
    amazon,
    claude,
    lifetime,
    problems,
  };
}
