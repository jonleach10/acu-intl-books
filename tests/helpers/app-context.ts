// The app on the fakes with its context in hand, for code no route reaches yet: the tests start a run with parameters,
// or a single action, through the same wiring a route would use. `routes` mounts test-only routes before the screens'.
// Synthetic data: demo people, Macs and IDs.

import { Hono } from "hono";
import { appContext, type AppOptions } from "../../src/app/server/app";
import { memoryAssets } from "../../src/app/server/assets";
import { type AppContext, type AppHono, ROUTES } from "../../src/app/server/routes";
import { screensRoutes } from "../../src/app/server/routes/screens";
import { fakePorts, type FakePorts } from "../../src/sandbox/fakes/ports";
import { cell, headerRow } from "../../src/sandbox/fakes/sheets";
import { parseConfig } from "../../src/shared/config";
import { type LogGroups, groupLog, parseLog } from "../../src/shared/log/read";
import { LOG_TAB } from "../../src/shared/log/format";
import { type Program, programFromConfig } from "../../src/shared/program";
import {
  type LockRecord,
  readRecord,
  RUN_LOCK_HEADERS,
  RUN_LOCK_NOTE,
  RUN_LOCK_TAB,
} from "../../src/shared/run-lock/record";
import type { CellInfo } from "../../src/shared/sheet-cells";
import { fillSettings } from "./settings";

const PORT = 4321;
const TOKEN = "made-at-launch-for-this-test";
const HEADERS = {
  host: `127.0.0.1:${PORT}`,
  cookie: `books-token=${TOKEN}`,
  origin: `http://127.0.0.1:${PORT}`,
  "content-type": "application/json",
};

export const FINANCE = "demo-test-copy";
export const TOOL = "demo-tool-test";
export const ADMIN = "Demo admin (admin@example.org)";
export const JANUARY = "(1) January 2026";

export const PROGRAM: Program = programFromConfig(
  parseConfig({
    spreadsheetId: "demo-finance-sheet",
    testSpreadsheetId: FINANCE,
    testToolSpreadsheetId: TOOL,
    sharedDriveName: "Demo drive",
    testDriveFolder: "Demo test",
    yearFolderTemplate: "{year} Demo Finances",
    monthFolderTemplate: "({n}) {month} {year} Receipts",
    vendorName: "Amazon",
    reportsDir: "/demo/reports",
  }),
);

/** A month tab's bank line: date, vendor, amount, Category, Details, Receipt. */
export function line(date: string, vendor: string, amount: string, category = "", receipt = ""): CellInfo[] {
  return [cell(date), cell(vendor), cell(amount), cell(category), cell(""), cell(receipt)];
}

export interface Built {
  ctx: AppContext;
  app: AppHono;
  fakes: FakePorts;
  /** The server's own log lines. */
  served: string[];
  toolFolder: string;
}

/** The Run lock tab as tool-setup makes it, with no run going: the record is blank, and the note is two rows under it. */
export const freeLockTab = (): CellInfo[][] => [headerRow([...RUN_LOCK_HEADERS]), [], [], [cell(RUN_LOCK_NOTE)]];

/** The fakes with a tool spreadsheet that is set up: its Run lock tab, its Settings and its Tool folder. */
export function demoFakes(now = new Date("2026-11-02T09:00:00.000Z")): { fakes: FakePorts; toolFolder: string } {
  const fakes = fakePorts(PROGRAM, { now });
  void fakes.sheet(TOOL).addTab(RUN_LOCK_TAB, freeLockTab());
  const toolFolder = fakes.drive.addPath(["2026 Demo Finances", "Demo test", "Demo tool (test copy)"]);
  fakes.drive.placeSpreadsheet(toolFolder, TOOL, "Demo tool (test copy) – settings and state");
  void fillSettings(fakes, TOOL, PROGRAM);
  return { fakes, toolFolder };
}

/** The app over those fakes. Its own process is alive, so a second start is refused and never takes over. */
export function buildApp(
  opts: Partial<AppOptions> & {
    on?: { fakes: FakePorts; toolFolder: string };
    routes?: (app: AppHono, ctx: AppContext) => void;
  } = {},
): Built {
  const { on, routes, ...app } = opts;
  const { fakes, toolFolder } = on ?? demoFakes();
  const served: string[] = [];
  const ctx = appContext({
    token: TOKEN,
    workFolder: "/demo/downloads",
    port: PORT,
    person: { name: "the admin" },
    program: PROGRAM,
    ports: () => fakes,
    production: false,
    screens: memoryAssets({ "index.html": "<div id=root></div>" }),
    log: (l) => void served.push(l),
    thisMac: { host: "Admin-Mac#aaaabbbb", pid: 4242, processAlive: (pid) => pid === 4242 },
    ...app,
  });
  const hono: AppHono = new Hono();
  for (const module of ROUTES) {
    if (module === screensRoutes) routes?.(hono, ctx);
    module.mount(hono, ctx);
  }
  return { ctx, app: hono, fakes, served, toolFolder };
}

export const get = (app: AppHono, path: string): Promise<Response> =>
  Promise.resolve(app.request(path, { headers: HEADERS }));

export const post = (app: AppHono, path: string, body: unknown = {}): Promise<Response> =>
  Promise.resolve(app.request(path, { method: "POST", headers: HEADERS, body: JSON.stringify(body) }));

/** A request by any method, with an empty body. */
export const send = (app: AppHono, method: string, path: string): Promise<Response> =>
  Promise.resolve(app.request(path, { method, headers: HEADERS, body: "{}" }));

/** A file as the request, as the screen will send a bank export. */
export const postBytes = (app: AppHono, path: string, body: Uint8Array<ArrayBuffer>): Promise<Response> =>
  Promise.resolve(app.request(path, { method: "POST", headers: { ...HEADERS, "content-type": "text/csv" }, body }));

export type Event = { type: string; [k: string]: unknown };

/** A run's events, read until it is done. */
export async function events(app: AppHono, runId: string): Promise<Event[]> {
  const text = await (await get(app, `/api/runs/${runId}/events`)).text();
  return text
    .split("\n\n")
    .map((block) => block.split("\n").find((l) => l.startsWith("data: ")))
    .filter((l): l is string => l !== undefined)
    .map((l) => JSON.parse(l.slice("data: ".length)) as Event);
}

export function lockRecord(fakes: FakePorts): LockRecord {
  const grid = fakes.sheet(TOOL).tab(RUN_LOCK_TAB).grid;
  return readRecord(grid.map((r) => r.map((c) => c.text))).record;
}

/** Support's command-line run in the lock's record, refreshed at `at`. */
export function plantSupportRun(fakes: FakePorts, at = fakes.now()): void {
  fakes.sheet(TOOL).tab(RUN_LOCK_TAB).grid[1] = [
    "20261102-095500-cccccc",
    "Support S (support@example.org)",
    "CLI fill-categories",
    "Fill categories",
    at.toISOString(),
    at.toISOString(),
    "1 of 1: Fill categories",
    "Support-Mac#sssstttt:101",
  ].map((t) => cell(t));
}

/**
 * Runs `then` when the next click looks at the lock for the `nth` time. The second look is its last: every other read of
 * the click has been answered, and nothing but the write comes after it.
 */
export function atLook(fakes: FakePorts, nth: number, then: () => void): void {
  let looks = 0;
  fakes.sheet(TOOL).onRead = (title) => {
    if (title === RUN_LOCK_TAB && ++looks === nth) then();
  };
}

/** A year's log as undo and the Runs screen read it; empty when there is no log. */
export async function readLog(fakes: FakePorts, toolFolder: string, year = 2026): Promise<LogGroups> {
  const id = await fakes.drive.findSpreadsheet(toolFolder, `Log ${year}`);
  if (id === null) return groupLog([]);
  const grid = await fakes.sheet(id).readCells(LOG_TAB);
  return groupLog(
    parseLog(
      grid.slice(1).map((r) => r.map((c) => c.text)),
      year,
    ),
  );
}

/** A promise and the call that settles it. */
export function gate(): { open: () => void; opened: Promise<void> } {
  let open = (): void => {};
  const opened = new Promise<void>((resolve) => (open = resolve));
  return { open, opened };
}
