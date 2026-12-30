// Every request of the app that opens a finance sheet, each ready to be sent to a new launch, and the routes that open none.
// The list is held to the app's own route table by tests/app-test-copy-wall.test.ts, so a new route fails there until it is
// placed. Made-up data only.

import type {
  CashPreview,
  ItemDetail,
  LineDetail,
  LineOffer,
  MonthsView,
  RulePreview,
  ScanDetail,
  UndoPreview,
} from "../../src/app/api";
import type { AppOptions } from "../../src/app/server/app";
import { reportsInDrive } from "../../src/app/server/report-drive";
import { FakeMacText } from "../../src/sandbox/fakes/mac-text";
import type { FakePorts } from "../../src/sandbox/fakes/ports";
import { memoryScanDisk } from "../../src/sandbox/fakes/scan-disk";
import { FakeSetup } from "../../src/sandbox/fakes/setup";
import { cell } from "../../src/sandbox/fakes/sheets";
import { bankLineKey } from "../../src/shared/items/key";
import { launchFromDataFolder } from "../../src/shared/program";
import { type Built, buildApp, events, get, post, readLog, TOOL } from "./app-context";
import { csv, form, SHOP, withCookie, world as importWorld } from "./bank-import";
import { bank, BOOKS, itemOn, KIOSK, lineApp, linePath, OCTOBER } from "./line-app";
import { FOLDERS, itemOn as itemOnScan, receiptsApp } from "./receipts-app";

const [UNSURE, NO_CATEGORY] = [3, 7] as const;
const SCAN = "Scan 1.pdf";

export type On = Pick<Built, "fakes" | "toolFolder">;
export interface Launched extends Built {
  /** The ID of each spreadsheet the app opened, the tool spreadsheet's too. */
  opened: string[];
}

/** A new launch over the same Google: nothing the last one learnt is known. The installed app has no config.json. */
export function launch(
  { fakes, toolFolder }: On,
  how: "a checkout" | "the installed app" = "the installed app",
  more: Pick<AppOptions, "opensMonths"> = {},
): Launched {
  const opened: string[] = [];
  const ports: FakePorts = {
    ...fakes,
    openSheets: async (target) => {
      opened.push(target.id);
      return fakes.openSheets(target);
    },
  };
  const setup = new FakeSetup({ token: true, picked: TOOL, found: [] });
  const installed = { program: launchFromDataFolder(null), setup: { ports: setup, data: setup } };
  const built = buildApp({
    on: { fakes, toolFolder },
    ports: () => ports,
    // Without it the app has no receipts' routes.
    receiptsOnThisMac: { mac: new FakeMacText(), disk: memoryScanDisk(fakes.disk) },
    // Nor the one that sends a problem report again.
    reportsInDrive,
    ...(how === "the installed app" ? installed : {}),
    ...more,
  });
  return { ...built, opened };
}

export const json = async <T>(answer: Response | Promise<Response>): Promise<T> => {
  const res = await answer;
  if (res.status !== 200) throw new Error(`${res.status}: ${await res.text()}`);
  return (await res.json()) as T;
};

/** October with a line to work on and a fee to mark, and a run and a click behind it. */
export async function worked(): Promise<Built> {
  const built = await lineApp({
    lines: [
      bank("03.10.2026", "Example Books", "€24.90"),
      bank("12.10.2026", "Example Kiosk", "€8.40", "Travel", "Events"),
      ["15.10.2026", "Demo Bank", "€4.40", "Bank Fees", "", "", ""].map((t) => cell(t)),
    ],
    items: [
      itemOn(KIOSK, NO_CATEGORY, {
        resolved: "2026-11-01T08:40:00+01:00",
        resolvedBy: { person: "Demo Admin" },
        how: "Filed in a run",
      }),
    ],
  });
  const started = await post(built.app, "/api/runs", { kind: "mark-no-receipt" });
  await events(built.app, ((await started.json()) as { runId: string }).runId);
  return built;
}

/** A receipt that waits, for a bank line it fits. */
async function scanned(): Promise<Built> {
  const built = await receiptsApp();
  await built.items([itemOnScan(UNSURE, built.put(FOLDERS.inbox, SCAN))]);
  return built;
}

export type Send = (app: Built["app"]) => Promise<Response>;
/** Makes a request that reaches the finance sheet: `built` is as `worldOf` made it, and knows its words. */
export type Way = (built: Built) => Promise<Send>;

const pathOfScan = ({ fakes: { drive } }: Built): string =>
  `/api/scans/${drive.files.find((f) => f.name === SCAN)!.id}`;
const scanWay =
  (rest = ""): Way =>
  async (built) =>
  (to) =>
    get(to, `${pathOfScan(built)}${rest}`);
const ITS_LINE = { year: 2026, key: `row:${OCTOBER}|05.10.2026|1400|1` };
const OFFER = `/offer?year=${ITS_LINE.year}&key=${encodeURIComponent(ITS_LINE.key)}`;

const sendFile = (to: Built["app"], path: string, digest?: string): Promise<Response> => {
  const body = form(csv(SHOP));
  if (digest !== undefined) body.set("digest", digest);
  return Promise.resolve(to.request(path, { method: "POST", headers: withCookie, body }));
};

const itemWay =
  (action: string, body: object): Way =>
  async ({ app }) => {
    const { items } = await json<MonthsView>(get(app, "/api/months"));
    const path = `/api/items/${items.open[0]!.id}`;
    const { seen } = await json<ItemDetail>(get(app, path));
    return (to) => post(to, `${path}/${action}`, { ...body, seen });
  };
const PAID_IN_CASH = { vendor: "Example Kiosk", total: "€8.88", date: "12.10.2026", whatFor: "", category: null };
const ADD_RULE = {
  do: "add",
  tab: "Vendors",
  fields: { "Bank text starts with": "EXAMPLE CAFE", Vendor: "Example Cafe", Category: "Books" },
};
const aChange = async (built: Built): Promise<string> => {
  const { rows } = await readLog(built.fakes, built.toolFolder);
  return rows.find((r) => r.change !== "")!.change;
};

/** Every request that opens a finance sheet. */
export const WAYS: Readonly<Record<string, Way>> = {
  "GET /api/months": async () => (to) => get(to, "/api/months"),
  "GET /api/items/closed": async () => (to) => get(to, "/api/items/closed?month=2026-10"),
  "GET /api/items/:id": async ({ app }) => {
    const { items } = await json<MonthsView>(get(app, "/api/months"));
    return (to) => get(to, `/api/items/${items.open[0]!.id}`);
  },
  "POST /api/items/:id/label": itemWay("label", { label: "Ask Someone" }),
  "POST /api/items/:id/dismiss": itemWay("dismiss", { because: "Nothing to do" }),
  "POST /api/items/:id/reopen": itemWay("reopen", {}),
  "GET /api/lines/:id": async () => (to) => get(to, linePath(BOOKS)),
  "POST /api/lines/:id/category": async ({ app }) => {
    const { seen } = await json<LineDetail>(get(app, linePath(BOOKS)));
    return (to) => post(to, `${linePath(BOOKS)}/category`, { category: "Books", seen });
  },
  "POST /api/lines/:id/offer": async () => (to) => post(to, `${linePath(BOOKS)}/offer`, { set: ["category"] }),
  // A new launch has no offer, but a click opens the sheets before it asks for one.
  "POST /api/offers/:id/take": async () => (to) => post(to, "/api/offers/demo/take", {}),
  "POST /api/offers/:id/stop": async () => (to) => post(to, "/api/offers/demo/stop", {}),
  "POST /api/runs": async () => (to) => post(to, "/api/runs", { kind: "mark-no-receipt" }),
  "POST /api/runs, a preview": async () => (to) => post(to, "/api/runs", { kind: "mark-no-receipt", preview: true }),
  "POST /api/runs, bringing in receipts": async () => (to) => post(to, "/api/runs", { kind: "bring-in-receipts" }),
  "GET /api/undo/last-run": async () => (to) => get(to, "/api/undo/last-run"),
  "POST /api/undo/last-run": async ({ app }) => {
    const { digest } = await json<UndoPreview>(get(app, "/api/undo/last-run"));
    return (to) => post(to, "/api/undo/last-run", { digest });
  },
  "GET /api/undo/changes/:id": async (built) => {
    const id = await aChange(built);
    return (to) => get(to, `/api/undo/changes/${id}`);
  },
  "POST /api/undo/changes/:id": async (built) => {
    const path = `/api/undo/changes/${await aChange(built)}`;
    const { digest } = await json<UndoPreview>(get(built.app, path));
    return (to) => post(to, path, { digest });
  },
  "POST /api/rules/preview": async () => (to) => post(to, "/api/rules/preview", ADD_RULE),
  "POST /api/rules/change": async ({ app }) => {
    const { digest } = await json<RulePreview>(post(app, "/api/rules/preview", ADD_RULE));
    return (to) => post(to, "/api/rules/change", { ...ADD_RULE, digest });
  },
  "POST /api/import/preview": async () => (to) => sendFile(to, "/api/import/preview"),
  "POST /api/import": async ({ app }) => {
    const { digest } = await json<{ digest: string }>(sendFile(app, "/api/import/preview"));
    return (to) => sendFile(to, "/api/import", digest);
  },
  "GET /api/import/unfinished": async () => (to) => get(to, "/api/import/unfinished"),
  "POST /api/import/finish": async () => (to) => post(to, "/api/import/finish", { digest: "no-preview" }),
  "GET /api/scans": async () => (to) => get(to, "/api/scans"),
  "GET /api/scans/:id": scanWay(),
  "GET /api/scans/:id/pages/:n": scanWay("/pages/1"),
  "GET /api/scans/:id/bank-lines": scanWay("/bank-lines?q=bakery"),
  "GET /api/scans/:id/offer": scanWay(OFFER),
  "GET /api/scans/:id/pdf": scanWay("/pdf"),
  "POST /api/scans/:id/file": async (built) => {
    const path = pathOfScan(built);
    const { offer } = await json<LineOffer>(get(built.app, `${path}${OFFER}`));
    return (to) => post(to, `${path}/file`, { line: ITS_LINE, mark: offer!.mark });
  },
  "POST /api/forms/prepare": async () => (to) =>
    post(to, "/api/forms/prepare", { lines: [{ year: 2026, key: bankLineKey(BOOKS) }] }),
  "POST /api/forms/preview": async () => (to) =>
    post(to, "/api/forms/preview", { line: { year: 2026, key: bankLineKey(BOOKS) }, items: "Books", purpose: "Demo" }),
  // With no signature on this Mac there is no form, but the click opens the sheets to look at the line first.
  "POST /api/forms/approve": async () => (to) =>
    post(to, "/api/forms/approve", {
      line: { year: 2026, key: bankLineKey(BOOKS) },
      items: "Books",
      purpose: "Demo",
      mark: "no-card",
    }),
  "POST /api/scans/:id/cash/preview": async (built) => (to) =>
    post(to, `${pathOfScan(built)}/cash/preview`, PAID_IN_CASH),
  // Its mark is of the same launch.
  "POST /api/scans/:id/cash/file": async (built) => async (to) => {
    const path = `${pathOfScan(built)}/cash`;
    const { plan } = (await (await post(to, `${path}/preview`, PAID_IN_CASH)).json()) as Partial<CashPreview>;
    return post(to, `${path}/file`, { mark: plan?.mark ?? "none", place: 0 });
  },
  "GET /api/cash/withdrawals": async () => (to) => get(to, "/api/cash/withdrawals"),
  // The digest is of no read, but the click opens the sheets to look first.
  "POST /api/cash/withdrawals": async () => (to) =>
    post(to, "/api/cash/withdrawals", { digest: "demo", lines: [{ id: "demo" }] }),
  // It writes in none, and reads the bank lines to see that the receipt is on none.
  "POST /api/scans/:id/set-aside": async (built) => {
    const path = pathOfScan(built);
    const { aside } = await json<ScanDetail>(get(built.app, path));
    return (to) => post(to, `${path}/set-aside`, { reason: "not-a-receipt", mark: aside!.mark });
  },
  // It looks for an import that stopped in the spreadsheet this Mac would leave.
  "POST /api/setup/tool-spreadsheet/change": async () => (to) => post(to, "/api/setup/tool-spreadsheet/change"),
};
export const worldOf = (way: string): Promise<Built> =>
  way.includes("/api/import") ? importWorld() : way.includes("/api/scans") ? scanned() : worked();

/** It opens each finance sheet once a spreadsheet is named, to see whether the account may: a test of its own below. */
export const PICK = "POST /api/setup/tool-spreadsheet";

/** They open a finished year's sheet and no other: tests/app-finished-year.test.ts and tests/app-open-month.test.ts. */
export const OPENS_FINISHED = ["GET /api/years/:year", "POST /api/months/:key/open"];

/** Every other route: it opens no finance sheet. Amazon's sign-in can start a run once it is over, as POST /api/runs does. */
export const OPENS_NONE = [
  "POST /api/months/:key/close",
  "GET /api/months/:key/changes",
  // It asks an offer again by what was read when that opened.
  "POST /api/offers/:id/preview",
  "GET /api/about",
  "POST /api/about/dismiss",
  "GET /api/settings",
  "GET /api/problems/:id",
  "GET /api/support",
  "POST /api/problems/report/preview",
  "POST /api/problems/report/send",
  "POST /api/problems/report/send-again",
  "GET /api/lock",
  "GET /api/runs/current",
  "GET /api/runs/:id/events",
  "POST /api/runs/:id/stop",
  "GET /api/log",
  "GET /api/log/runs/:id",
  "GET /api/rules",
  "GET /api/amazon",
  "POST /api/amazon/sign-in",
  "POST /api/amazon/sign-in/cancel",
  "GET /api/claude/status",
  "POST /api/claude/check",
  "GET /manifest.webmanifest",
  "GET /*",
  // Last: the gate closes the routes above while first run isn't done.
  "GET /api/setup",
  "GET /api/setup/tool-spreadsheets",
  "POST /api/setup/tool-spreadsheet/keep",
  "POST /api/setup/amazon",
  "POST /api/setup/google",
  "POST /api/setup/google/another",
  "POST /api/setup/google/cancel",
  "POST /api/quit",
];
