// Step 13: the admin signs in to Amazon in the app, on the fake session.

import type { AmazonView, LockView } from "../../app/api";
import type { SpreadsheetTarget } from "../../shared/config";
import type { Ports } from "../../shared/ports";
import type { Program } from "../../shared/program";
import { MarkdownReport } from "../../shared/report";
import { readLockRecord } from "../../shared/run-lock/lock";
import type { FakeAmazonSession } from "../fakes/amazon-session";
import { HOST, readEvents, sandboxApp, TOKEN } from "./app";

export interface AppAmazonSeam {
  /** The sign-in's states, in order, as GET /api/amazon and the sign-in route gave them. */
  states: string[];
  windowsOpened: number;
  windowsOpen: number;
  /** True when the Run lock record stayed clear at every row. */
  lockClear: boolean;
  report: MarkdownReport;
}

/**
 * The admin signs in to Amazon in the app, on the run's fake ports: the app's Amazon profile is the fake session,
 * which has no profile yet, so no browser opens. The banner shows; Sign In to Amazon opens the (fake) window on the
 * sign-in page; the admin signs in with Keep me signed in; the state is signed in. Then "Mark rows that need no
 * receipt", which doesn't use Amazon, starts with no window. The Run lock record stays clear throughout: sign-in
 * never takes the lock.
 */
export async function driveAppAmazon(
  program: Program,
  ports: Ports & { amazonSession: FakeAmazonSession },
  toolSpreadsheetId: string,
  opts: { today: string; log: (line: string) => void },
): Promise<AppAmazonSeam> {
  const session = ports.amazonSession;
  const tool: SpreadsheetTarget = {
    id: toolSpreadsheetId,
    isProduction: false,
    label: `test tool spreadsheet ${toolSpreadsheetId}`,
  };
  const app = sandboxApp({ ...program, testToolSpreadsheetId: toolSpreadsheetId }, ports, opts.log);
  const launch = await app.request(`/?token=${TOKEN}`, { headers: { host: HOST } });
  const cookie = (launch.headers.get("set-cookie") ?? "").split(";")[0]!;
  const get = (path: string) => app.request(path, { headers: { host: HOST, cookie } });
  const post = (path: string, body: unknown) =>
    app.request(path, {
      method: "POST",
      headers: { host: HOST, cookie, origin: `http://${HOST}`, "content-type": "application/json" },
      body: JSON.stringify(body),
    });

  const rows: (string | number)[][] = [];
  const states: string[] = [];
  let lockClear = true;
  let banner = "";
  const row = async (what: string, status: number | null, state: string | null): Promise<void> => {
    const record = await readLockRecord(await ports.openSheets(tool));
    const clear = record !== null && record.run === "";
    lockClear &&= clear;
    if (state !== null && states.at(-1) !== state && /^(signed|signing)/.test(state)) states.push(state);
    rows.push([
      rows.length + 1,
      what,
      status ?? "-",
      state ?? "-",
      session.windowsOpened,
      session.windowsOpen,
      clear ? "clear" : "held",
    ]);
  };
  const amazonState = async (res: Response): Promise<string> => {
    const view = (await res.json()) as AmazonView;
    if (view.state === "signed-out") banner = view.banner;
    return view.state;
  };

  const first = await get("/api/amazon");
  await row("GET /api/amazon", first.status, await amazonState(first));
  const signIn = await post("/api/amazon/sign-in", {});
  await row("POST /api/amazon/sign-in", signIn.status, await amazonState(signIn));
  const lock = await get("/api/lock");
  await row("GET /api/lock while the window is open", lock.status, ((await lock.json()) as LockView).state);
  session.finish("loaded", "persistent");
  // The app's wait for the window ends on its own, as it does between the screen's reads.
  for (let i = 0; i < 20 && session.windowsOpen > 0; i++) await new Promise((resolve) => setImmediate(resolve));
  await row("The admin signs in, with Keep me signed in", null, null);
  const after = await get("/api/amazon");
  await row("GET /api/amazon", after.status, await amazonState(after));
  const started = await post("/api/runs", { kind: "mark-no-receipt" });
  if (started.status !== 202) throw new Error(`POST /api/runs answered ${started.status}: ${await started.text()}`);
  const { runId } = (await started.json()) as { runId: string };
  const done = readEvents(await (await get(`/api/runs/${runId}/events`)).text()).find((e) => e.type === "done");
  await row("POST /api/runs (Mark rows that need no receipt)", started.status, done?.outcome ?? "no done event");

  const report = new MarkdownReport()
    .heading(1, "Sandbox: Amazon sign-in in the app")
    .paragraph(
      `${opts.today}. The app, on the run's fake ports, with a fake Amazon session that has no profile yet, so no browser opens (#69). The admin signs in in the Amazon window; the app only watches where the window goes and whether the sign-in will last. Sign-in never takes the run lock.`,
    )
    .paragraph(`The banner: ${banner}`)
    .table(["#", "What", "Status", "State", "Windows opened", "Windows open", "Run lock record"], rows);
  return { states, windowsOpened: session.windowsOpened, windowsOpen: session.windowsOpen, lockClear, report };
}
