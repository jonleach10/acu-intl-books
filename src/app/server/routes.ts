// The app's routes, one module per feature in src/app/server/routes/, mounted by createApp in this list's order.
// A new feature adds its module and one line here, before the screens.

import type { Hono } from "hono";
import type { SpreadsheetTarget } from "../../shared/config";
import type { GivenIds } from "../../shared/given-ids";
import type { Ports } from "../../shared/ports";
import type { Program } from "../../shared/program";
import type { AppAmazon } from "./amazon";
import type { AppOptions, AppVariables } from "./app";
import type { AppClaude } from "./claude-state";
import type { LineReads, Reading } from "./kept-reads";
import type { AppLifetime } from "./lifetime";
import type { AppProblems } from "./problems";
import type { ProgramSource } from "./program-source";
import type { AppReceipts } from "./receipts";
import type { AppRuns, RunDeps } from "./runs";
import { accessRoutes } from "./routes/access";
import { amazonRoutes } from "./routes/amazon";
import { cashRoutes } from "./routes/cash";
import { cashWaitingRoutes } from "./routes/cash-waiting";
import { claudeStateRoutes } from "./routes/claude-state";
import { finishImportRoutes } from "./routes/finish-import";
import { finishedYearsRoutes } from "./routes/finished-years";
import { formsRoutes } from "./routes/forms";
import { importPreviewRoutes } from "./routes/import-preview";
import { importRoutes } from "./routes/import";
import { itemsRoutes } from "./routes/items";
import { lifetimeRoutes } from "./routes/lifetime";
import { linesRoutes } from "./routes/lines";
import { logRoutes } from "./routes/log";
import { monthsRoutes } from "./routes/months";
import { openMonthRoutes } from "./routes/open-month";
import { problemsRoutes } from "./routes/problems";
import { pwaRoutes } from "./routes/pwa";
import { receiptsRoutes } from "./routes/receipts";
import { rulesRoutes } from "./routes/rules";
import { runsRoutes } from "./routes/runs";
import { screensRoutes } from "./routes/screens";
import { settingsRoutes } from "./routes/settings";
import { setupRoutes } from "./routes/setup";
import { undoRoutes } from "./routes/undo";

/** What createApp builds once, for every route module. */
export interface AppContext {
  opts: AppOptions;
  /** One program's ports, signed in once and kept for the launch. */
  portsFor: (program: Program) => Ports;
  /** Drops a program's ports after a request fails, so the next request signs in again. */
  dropPorts: (program: Program) => void;
  /** Drops every program's, so all of them sign in again: another Google account may have signed in. */
  dropAllPorts: () => void;
  /**
   * Who is signed in to Google: `ask` asks Google, and `last` is whoever it named last in this launch, or null. A slow
   * answer still counts from when it comes.
   */
  account: { ask: (ports: Pick<Ports, "whoAmI">) => Promise<string>; last: () => string | null };
  /** The program's Settings. */
  settings: ProgramSource;
  /** ProgramSource's `sharedDriveToFix`, on the program's own ports; the pick at first run reads Settings with it too. */
  checkSharedDrive: (program: Program, tool: SpreadsheetTarget) => Promise<string | null>;
  /** The tool spreadsheet a program is on, named by its fingerprint (send-report.ts), never its ID. Null for none. */
  toolOf: (program: Program) => string | null;
  /** What opening a bank line answers from, for up to a minute. */
  lineReads: LineReads;
  /** This app's runs. */
  runs: AppRuns;
  /**
   * `forOneClick`: used for one click and then let go, so the shared drive's name is looked up once. `reading`: each
   * spreadsheet by itself answers through it, for a request that shares its reads (`lineReads`), and never for what writes.
   */
  runDeps: (program: Program, opts?: { forOneClick?: boolean; reading?: Reading }) => RunDeps;
  /** The receipts' pages; null when the app was given nothing to read receipts with on this Mac. */
  receipts: AppReceipts | null;
  /** The folders that clicks made, a month's and those for receipts set aside, kept while the app is open: Drive's search may show them late. */
  monthFolders: GivenIds;
  /** The app's Amazon sign-in. */
  amazon: AppAmazon;
  /** Claude's sign-in on this Mac. */
  claude: AppClaude;
  /** Quit, the idle stop and what this launch's update fixed. */
  lifetime: AppLifetime;
  /** What went wrong this launch, for the stuck panel and Report a Problem. */
  problems: AppProblems;
}

export type AppHono = Hono<{ Variables: AppVariables }>;

/** One feature's routes. */
export interface RouteModule {
  name: string;
  mount: (app: AppHono, ctx: AppContext) => void;
}

/**
 * Every route module, in the order the server mounts them. Access, the lifetime and Settings come first: they are
 * middleware that every request, or every /api/* request, goes through. The lifetime comes before Settings, so About
 * and Quit answer when Settings can't be read. The screens come last: they answer every address no route before them
 * took.
 */
export const ROUTES: readonly RouteModule[] = [
  accessRoutes,
  lifetimeRoutes,
  setupRoutes,
  settingsRoutes,
  problemsRoutes,
  monthsRoutes,
  finishedYearsRoutes,
  openMonthRoutes,
  itemsRoutes,
  receiptsRoutes,
  cashRoutes,
  formsRoutes,
  linesRoutes,
  cashWaitingRoutes,
  runsRoutes,
  logRoutes,
  undoRoutes,
  rulesRoutes,
  importPreviewRoutes,
  importRoutes,
  finishImportRoutes,
  amazonRoutes,
  claudeStateRoutes,
  pwaRoutes,
  screensRoutes,
];
